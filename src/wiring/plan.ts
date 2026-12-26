import { resolve } from "node:path";
import { parse } from "smol-toml";
import {
  autobuildRefusal,
  isAutobuild1Surface,
  isAutobuild2Shared,
  SHARED_CONFIG,
} from "../autobuild/schema.js";
import {
  prepareAutobuild,
  prepareFixStep,
  prepareOptionalVerifier,
  projectUiGlobs,
  SkillInstalls,
} from "../autobuild/setup.js";
import { autobuildFeatures } from "../autobuild/version.js";
import {
  baselineCommand,
  createAutobuildDiff,
  migrateVerifierCommand,
  planBaselineFinalize,
  verifierCommandForm,
} from "../autobuild/wiring.js";
import { planAutobuild2Gate } from "../autobuild/wiring-2.js";
import { setupRefusal } from "../errors.js";
import { scheduleFor } from "../nightly/schedule.js";
import { inspect, type Write } from "../skills/paths.js";
import {
  AUTOBUILD_2_SKILLS,
  AUTOBUILD_SKILL_TARGETS,
  AUTOBUILD_SKILLS,
  autobuildRoleSkillWriter,
  autobuildSkillWriter,
  CUSTOMIZATIONS_HEADING,
} from "./autobuild-skills.js";
import { CLAUDE_HOOK_PATH, claudeHookCandidate } from "./claude-hook.js";
import { detectWiring } from "./detect.js";
import { githubWriter } from "./github.js";
import { HOOK_COMMAND, huskyWriter, lefthookWriter } from "./hooks.js";
import { cursorWriter, instructionWriter } from "./instructions.js";
import { LANDING_REASON, landingWriter } from "./landing.js";
import { markers } from "./sections.js";
import {
  type Proposal,
  WIRING_SURFACES,
  type WiringDependencies,
  type WiringDetection,
  type WiringOptions,
  type WiringPlan,
  type WiringSelection,
  type WiringSurface,
  type Writer,
} from "./types.js";

export const FIX_STEP_REASON =
  "Fix new major UI findings inside the build at verify time (idiom-fix skill; up to 3 findings × 3 rounds; unfixed ones fail with a short summary).";

export function validateWiringOptions(options: WiringOptions): void {
  for (const id of options.skipWiring ?? [])
    if (!(WIRING_SURFACES as readonly string[]).includes(id))
      throw setupRefusal(
        "invalid-options",
        `Unknown wiring surface ${JSON.stringify(id)}`,
        `choose one of: ${WIRING_SURFACES.join(", ")}`,
      );
  const conflict = (flag: string, surface: WiringSurface) =>
    setupRefusal(
      "invalid-options",
      `${flag} conflicts with --skip-wiring ${surface}`,
      `drop ${flag} or --skip-wiring ${surface}`,
    );
  if (options.nightly && options.skipWiring?.includes("github"))
    throw conflict("--nightly", "github");
  if (options.advanceBaseline && options.skipWiring?.includes("github"))
    throw conflict("--advance-baseline", "github");
  if (options.designReview && options.skipWiring?.includes("autobuild-landing"))
    throw conflict("--design-review", "autobuild-landing");
}

const found = (detection: WiringDetection, path: string) =>
  detection.signals[path]?.detected === true;

function managed(
  detection: WiringDetection,
  path: string,
  name: string,
  format: "html" | "hash" = "hash",
): boolean {
  const entry = detection.signals[path]?.entry;
  return (
    entry?.kind === "file" && entry.content.includes(markers(name, format)[0])
  );
}

function legacyVerifier(source: string): boolean {
  try {
    const commands = parse(source).commands as
      | Record<string, unknown>
      | undefined;
    return verifierCommandForm(commands?.["idiom-verify"]) === "legacy";
  } catch {
    return false;
  }
}

/**
 * Safe instruction targets and a detected workflow start selected. Hooks,
 * nightly and the landing rule need an explicit opt-in, or an earlier managed
 * install to keep updating. The UI gate is offered at a prompt and applied by
 * `idiom init --wire --yes`; a plain scaffold `--yes` never selects it.
 * Installed phase skills follow the same rule, or refresh when already managed.
 */
export function defaultSelection(
  detection: WiringDetection,
  options: WiringOptions,
): WiringSelection {
  validateWiringOptions(options);
  // Init always links the Claude Code skill, so its hook is wired by default too.
  const selected: WiringSurface[] = ["agents", "claude-hook"];
  if (found(detection, "CLAUDE.md")) selected.push("claude");
  if (found(detection, ".cursor")) selected.push("cursor");
  if (found(detection, ".github/workflows")) selected.push("github");
  const hooks = (["husky", "lefthook"] as const).filter(
    (id) =>
      found(detection, id === "husky" ? ".husky" : "lefthook.yml") &&
      !options.skipWiring?.includes(id),
  );
  if (options.gitHook && hooks.length === 1)
    selected.push(hooks[0] as WiringSurface);
  if (managed(detection, ".husky/pre-push", "husky")) selected.push("husky");
  if (managed(detection, "lefthook.yml", "lefthook")) selected.push("lefthook");
  if (
    options.designReview ||
    managed(detection, "autobuild.toml", "autobuild-landing")
  )
    selected.push("autobuild-landing");
  if (found(detection, "autobuild.toml") && options.offerGate)
    selected.push("autobuild-gate");
  const autobuild = detection.signals["autobuild.toml"]?.entry;
  // The fix step changes what a build's verify step does, so init offers it
  // default off; it stays selected once a project runs it.
  if (
    autobuild?.kind === "file" &&
    /^\s*skill\s*=\s*"idiom-fix"/m.test(autobuild.content)
  )
    selected.push("autobuild-fix");
  // A legacy finding-verifier command keeps updating, like the other rows.
  if (autobuild?.kind === "file" && legacyVerifier(autobuild.content))
    selected.push("autobuild-verifier");
  if (
    found(detection, "autobuild.toml") &&
    (options.offerGate ||
      (autobuild?.kind === "file" &&
        /^\s*\[finalize\.idiom-baseline\]/m.test(autobuild.content)))
  )
    selected.push("autobuild-baseline");
  const conflict = detection.autobuildSchema?.kind === "conflict";
  for (const target of AUTOBUILD_SKILL_TARGETS)
    if (
      found(detection, target.path) &&
      !(conflict && "personalPath" in target) &&
      (options.offerAutobuildSkills ||
        managed(detection, target.path, target.surface, "html"))
    )
      selected.push(target.surface);
  const workflow = detection.signals[".github/workflows/idiom.yml"]?.entry;
  const nightly =
    options.nightly === true ||
    (workflow?.kind === "file" &&
      managed(detection, ".github/workflows/idiom.yml", "github") &&
      /^\s+schedule:/m.test(workflow.content));
  const advanceBaseline =
    options.advanceBaseline === true ||
    (workflow?.kind === "file" &&
      managed(detection, ".github/workflows/idiom.yml", "github") &&
      workflow.content.includes("idiom baseline advance"));
  return {
    selected: [...new Set(selected)].filter(
      (id) =>
        !options.skipWiring?.includes(id) &&
        // A refused Autobuild row can never be selected.
        !(
          isAutobuild1Surface(id) &&
          autobuildRefusal(detection.autobuildSchema, id)
        ),
    ),
    nightly,
    advanceBaseline,
  };
}

/** The gate on Autobuild 2: the config edit alone, with no skill to install. */
function autobuild2Writer(source: string, setup: string | undefined): Writer {
  const plan = planAutobuild2Gate(source, { setup });
  if (plan.kind === "manual") throw new Error(plan.reason);
  const written = `[commands].setup = ${JSON.stringify(setup)}`;
  const added = plan.setup === "added";
  const reason =
    plan.gate === "added"
      ? `Add the Idiom gate to [verify].commands${added ? ` and ${written}` : ""}.`
      : `Gate already in [verify].commands${added ? `; add ${written}` : ""}.`;
  return {
    candidate: plan.candidate,
    reason:
      plan.setup === "not-detected"
        ? `${reason} No dependency install command was detected, so [commands].setup was left unset.`
        : reason,
  };
}

/** Read-only: every surface's candidate is computed, nothing is written. */
export async function planWiring(
  root: string,
  options: WiringOptions,
  dependencies: WiringDependencies = {},
  selection?: WiringSelection,
): Promise<WiringPlan> {
  validateWiringOptions(options);
  const detection = await detectWiring(root, dependencies);
  const choices = selection ?? defaultSelection(detection, options);
  for (const id of choices.selected)
    if (!(WIRING_SURFACES as readonly string[]).includes(id))
      throw setupRefusal(
        "invalid-options",
        `Unknown selected wiring surface: ${id}`,
        `choose one of: ${WIRING_SURFACES.join(", ")}`,
      );
  const snapshots = new Map<string, string>();
  const proposals: Proposal[] = [];
  const writes = new Map<string, Write>();
  const plan: WiringPlan = { detection, proposals, writes: [], snapshots };
  const skipped = (surface: WiringSurface) =>
    options.skipWiring?.includes(surface) === true;
  const chosen = (surface: WiringSurface) =>
    !skipped(surface) && choices.selected.includes(surface);

  async function offer(
    surface: WiringSurface,
    path: string,
    available: boolean,
    reason: string,
    writer: (source: string) => Writer | Promise<Writer>,
    optional = false,
    existingOnly = false,
  ) {
    const row: Proposal = {
      surface,
      path,
      selected: chosen(surface),
      disposition: "skipped",
      reason,
    };
    proposals.push(row);
    if (skipped(surface)) {
      row.reason = "Individually skipped; left unchanged.";
      return;
    }
    // Decided before any writer runs, so a refused row reads and writes nothing.
    const schema = detection.autobuildSchema;
    const refusal = isAutobuild1Surface(surface)
      ? autobuildRefusal(schema, surface)
      : undefined;
    if (refusal) {
      Object.assign(row, refusal);
      row.selected = false;
      row.disposition = "unavailable";
      if (path === SHARED_CONFIG && schema && schema.kind !== "absent")
        row.path = schema.path;
      return;
    }
    if (!available) {
      row.disposition = "unavailable";
      return;
    }
    if (!row.selected && !existingOnly) {
      row.reason = `${optional ? "Default off; select it explicitly. " : "Not selected. "}${reason}`;
      return;
    }
    try {
      const state = await inspect(root, path, snapshots);
      if (
        (existingOnly && state.kind !== "file") ||
        (state.kind !== "absent" && state.kind !== "file")
      )
        throw new Error(`Protected ${path}: ${state.kind}`);
      const source =
        writes.get(path)?.content ??
        (state.kind === "file" ? state.content : "");
      const result = await writer(source);
      if (!row.selected) {
        row.reason = `Default off; select it explicitly. ${reason}`;
        return;
      }
      const diff = createAutobuildDiff(source, result.candidate, path);
      const extra = result.extra ?? "";
      row.reason = result.reason ?? reason;
      if (diff || extra) row.preview = diff + extra;
      row.disposition =
        !diff && !extra
          ? "unchanged"
          : state.kind === "absent" && !writes.has(path)
            ? "create"
            : "update";
      if (result.candidate !== source)
        writes.set(path, {
          path,
          content: result.candidate,
          ...(surface === "husky" && state.kind === "absent"
            ? { mode: 0o755 }
            : {}),
        });
    } catch (error) {
      row.disposition = "protected";
      row.reason =
        (error as Error).message +
        (existingOnly
          ? " Repair the path or skill by hand, then rerun idiom init --wire."
          : "");
    }
  }

  await offer(
    "agents",
    "AGENTS.md",
    true,
    "Portable Design QA instructions for coding agents.",
    instructionWriter,
  );
  const claude = detection.signals["CLAUDE.md"]?.entry;
  if (
    claude?.kind === "symlink" &&
    resolve(root, claude.target) === resolve(root, "AGENTS.md")
  ) {
    // Only this root-to-root alias is followed; AGENTS.md carries the section.
    const row: Proposal = {
      surface: "claude",
      path: "CLAUDE.md",
      selected: chosen("claude"),
      disposition: "unchanged",
      reason: "CLAUDE.md → AGENTS.md is covered by the AGENTS.md section.",
    };
    proposals.push(row);
    if (!row.selected || skipped("agents")) {
      row.disposition = "skipped";
      row.reason = "Alias left unchanged (it or AGENTS.md is skipped).";
    } else {
      await inspect(root, "CLAUDE.md", snapshots);
      const target = proposals.find((entry) => entry.surface === "agents");
      if (target?.disposition === "protected") {
        row.disposition = "protected";
        row.reason = `Alias target is protected: ${target.reason}`;
      }
    }
  } else
    await offer(
      "claude",
      "CLAUDE.md",
      found(detection, "CLAUDE.md"),
      "Existing Claude instructions receive Design QA too.",
      instructionWriter,
    );
  await offer(
    "claude-hook",
    CLAUDE_HOOK_PATH,
    true,
    "Claude Code PostToolUse hook: the design brief or floor on the first UI edit, without the plugin.",
    (source) => claudeHookCandidate(root, source),
  );
  await offer(
    "cursor",
    ".cursor/rules/idiom.mdc",
    found(detection, ".cursor"),
    "Cursor alwaysApply Design QA rule.",
    cursorWriter,
  );
  await offer(
    "github",
    ".github/workflows/idiom.yml",
    found(detection, ".github/workflows"),
    choices.advanceBaseline === true
      ? "PR comparison, full default-branch checks, and a job that advances the committed baseline on every push to the default branch."
      : "PR comparison and full default-branch checks.",
    (source) =>
      githubWriter(
        source,
        detection,
        choices.nightly,
        choices.advanceBaseline === true,
      ),
  );
  await offer(
    "husky",
    ".husky/pre-push",
    found(detection, ".husky"),
    `Pre-push: ${HOOK_COMMAND}`,
    huskyWriter,
    true,
  );
  await offer(
    "lefthook",
    "lefthook.yml",
    found(detection, "lefthook.yml"),
    `Pre-push: ${HOOK_COMMAND}`,
    lefthookWriter,
    true,
  );
  const hasAutobuild = found(detection, "autobuild.toml");
  // Integration adapters only prepare; the single final confirmation applies.
  // Every step skill they install shares one transaction.
  const installs = new SkillInstalls(root);
  let migrating = false;
  const autobuild2 = isAutobuild2Shared(detection.autobuildSchema);
  await offer(
    "autobuild-gate",
    "autobuild.toml",
    hasAutobuild,
    `The Idiom UI gate in Autobuild${autobuild2 ? "'s [verify].commands" : " verify steps"} (offered at a prompt and applied by idiom init --wire --yes).`,
    async (source) => {
      if (autobuild2) return autobuild2Writer(source, detection.setup?.command);
      const prepared = await prepareAutobuild(root, source, installs);
      if (!prepared) throw new Error("Autobuild not detected");
      for (const [path, snapshot] of prepared.snapshots)
        snapshots.set(path, snapshot);
      if (prepared.apply) {
        plan.apply = prepared.apply;
        migrating = prepared.legacyMigration === true;
      }
      return {
        candidate: prepared.candidate,
        extra: prepared.extra,
        reason: prepared.preview
          ? "Wire the Idiom UI gate into Autobuild verify steps."
          : "Gate already wired.",
      };
    },
    true,
  );
  const gate = proposals.at(-1);
  if (
    gate?.disposition === "skipped" &&
    !skipped("autobuild-gate") &&
    hasAutobuild
  ) {
    // Not offered (for example under a scaffold --yes), but an existing gate is reported.
    try {
      const entry = detection.signals[SHARED_CONFIG]?.entry;
      const prepared = autobuild2 ? undefined : await prepareAutobuild(root);
      const wired =
        autobuild2 && entry?.kind === "file"
          ? planAutobuild2Gate(entry.content, {})
          : undefined;
      if (
        (prepared && !prepared.preview) ||
        (wired?.kind === "ready" && wired.gate === "present")
      ) {
        gate.disposition = "unchanged";
        gate.reason = "Gate already wired.";
      }
    } catch {
      /* Left as offered; a selected run reports why it cannot be wired. */
    }
  }
  await offer(
    "autobuild-fix",
    "autobuild.toml",
    hasAutobuild,
    FIX_STEP_REASON,
    async (source) => {
      if (migrating)
        throw new Error(
          "The legacy verifier migration is pending; apply it, then rerun idiom init --wire.",
        );
      const prepared = await prepareFixStep(root, source, installs);
      if (!prepared) throw new Error("Autobuild not detected");
      for (const [path, snapshot] of prepared.snapshots)
        snapshots.set(path, snapshot);
      if (prepared.apply && !installs.empty) plan.apply = prepared.apply;
      return {
        candidate: prepared.candidate,
        extra: prepared.extra,
        reason: prepared.preview ? FIX_STEP_REASON : "Fix step already wired.",
      };
    },
    true,
  );
  await offer(
    "autobuild-baseline",
    "autobuild.toml",
    hasAutobuild,
    `Advance the gate's baseline as each build finalizes (${baselineCommand}; failures are recorded, never block the PR).`,
    (source) => ({ candidate: planBaselineFinalize(source).candidate }),
    true,
  );
  await offer(
    "autobuild-verifier",
    "autobuild.toml",
    hasAutobuild,
    "Optional finding verifier for Idiom-originated tickets (asks for one flow).",
    async (source) => {
      const commands = parse(source).commands as
        | Record<string, unknown>
        | undefined;
      if (commands?.["idiom-verify"] !== undefined) {
        const candidate = migrateVerifierCommand(source);
        return {
          candidate,
          reason:
            candidate === source
              ? "Existing finding-verifier flow and paths retained."
              : "Finding-verifier command now reads the spec from the build's context directory; flow and paths retained.",
        };
      }
      if (migrating)
        throw new Error(
          "The legacy verifier migration is pending; apply it, then rerun idiom init --wire.",
        );
      const messages: string[] = [];
      const prepared = await prepareOptionalVerifier({
        projectDirectory: root,
        autobuildSchema: detection.autobuildSchema,
        source,
        selected: true,
        installs,
        interactive: dependencies.interactive === true,
        ...(dependencies.confirm ? { confirm: dependencies.confirm } : {}),
        write: (message) => messages.push(message.trim()),
      });
      if (!prepared)
        throw new Error(
          messages.join(" ") ||
            "No verifier flow selected; rerun idiom init --wire at a prompt.",
        );
      for (const [path, snapshot] of prepared.snapshots)
        snapshots.set(path, snapshot);
      if (prepared.apply) plan.apply = prepared.apply;
      return {
        candidate: prepared.candidate,
        extra: prepared.extra,
        reason: ["Optional finding verifier.", ...messages].join(" "),
      };
    },
    true,
  );
  await offer(
    "autobuild-landing",
    "autobuild.toml",
    hasAutobuild,
    LANDING_REASON,
    async (source) =>
      landingWriter(source, {
        features: autobuildFeatures(detection.autobuild?.version),
        uiGlobs: await projectUiGlobs(root),
      }),
    true,
  );
  for (const target of AUTOBUILD_SKILLS)
    await offer(
      target.surface,
      target.path,
      found(detection, target.path),
      `${target.label}: short Idiom instructions (offered at a prompt and applied by idiom init --wire --yes).`,
      (source) => autobuildSkillWriter(source, target),
      true,
      true,
    );
  const schema = detection.autobuildSchema;
  for (const target of AUTOBUILD_2_SKILLS) {
    const unavailable = {
      surface: target.surface,
      selected: false,
      disposition: "unavailable",
    } as const;
    if (!skipped(target.surface) && schema?.kind === "conflict")
      proposals.push({
        ...unavailable,
        path: target.path,
        blocked: "autobuild-conflict",
        reason: `${target.label} was left unchanged: ${schema.reason}.`,
      });
    else if (
      !skipped(target.surface) &&
      !found(detection, target.path) &&
      found(detection, target.personalPath)
    )
      proposals.push({
        ...unavailable,
        path: target.personalPath,
        blocked: "autobuild-personal",
        reason: `${target.label}: a personal Autobuild setup (.autobuild/skills/) is not supported yet; add the Idiom section under ${CUSTOMIZATIONS_HEADING} by hand (docs/configuration.md#autobuild). Nothing was written.`,
      });
    else
      await offer(
        target.surface,
        target.path,
        found(detection, target.path),
        `${target.label}: short Idiom instructions under ${CUSTOMIZATIONS_HEADING} (offered at a prompt and applied by idiom init --wire --yes).`,
        (source) => autobuildRoleSkillWriter(source, target),
        true,
        true,
      );
  }
  plan.writes = [...writes.values()];
  plan.schedule = {
    cron: (
      await scheduleFor({
        kind: "cron",
        root,
        environment: dependencies.environment,
      })
    ).text,
    launchd: "idiom nightly --print-schedule launchd",
  };
  return plan;
}
