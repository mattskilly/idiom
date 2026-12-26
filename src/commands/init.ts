import {
  lstat,
  mkdir,
  readFile,
  readlink,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { stdin, stdout } from "node:process";
import {
  type FirstBaselineDependencies,
  type FirstBaselineOutcome,
  firstBaselineLines,
  recordFirstBaselines,
} from "../autobuild/first-baseline.js";
import { isAutobuild2 } from "../autobuild/schema.js";
import { autobuild2GateAddition } from "../autobuild/wiring-2.js";
import { parseProductComparables } from "../brief/comparables.js";
import type { BriefInstructionOutcome } from "../brief/instruction.js";
import { sanitizeCritiqueDiagnostic } from "../critique/claude-code.js";
import { setupRefusal } from "../errors.js";
import {
  type GenerateFlow,
  type Generation,
  generateSiteFlow,
  type SurfaceKindsProposal,
} from "../flows/generate.js";
import { resolveProjectArgument } from "../project.js";
import type { BriefReference } from "../schemas/project.js";
import { projectViewportSuggestion } from "../setup/viewports.js";
import { skillIdentity } from "../skills/merge.js";
import { applyWrites, type Entry, inspect } from "../skills/paths.js";
import { seedPristine } from "../skills/pristine.js";
import type { SkillName, UpgradeReport } from "../skills/types.js";
import { type UpgradeDependencies, upgradeSkills } from "../skills/upgrade.js";
import { proposeStorybookFlow } from "../storybook/detect.js";
import { discoverSources } from "../system/learn/discover.js";
import { applySystemDraft } from "../system/learn/draft.js";
import {
  prepareSystemLearning,
  printSystemProposal,
  type SystemLearningDependencies,
} from "../system/learn/run.js";
import {
  idiomSkillFileNames,
  readAutobuildTemplate,
  readIdiomSkillFile,
  readTemplate,
  templateNames,
} from "../templates.js";
import { validateProjectConfiguration } from "../validation.js";
import { IDIOM_VERSION } from "../version.js";
import { renderSkillSections } from "./upgrade.js";

export {
  type Confirmation,
  defaultConfirmation,
  type InitConfirmationRequest,
} from "../confirmation.js";

import { type Confirmation, defaultConfirmation } from "../confirmation.js";
import { DESIGN_QA_LINES } from "../wiring/instructions.js";
import { validateWiringOptions } from "../wiring/plan.js";
import { runWiring, wiringSummaryLines } from "../wiring/run.js";
import type {
  WiringDependencies,
  WiringOptions,
  WiringReport,
} from "../wiring/types.js";
export type AutobuildInitOutcome =
  import("../autobuild/setup.js").AutobuildSetupOutcome;

export type InitResult = {
  projectDirectory: string;
  created: string[];
  replaced: string[];
  unchanged: string[];
  skipped: string[];
  skillWarnings?: string[];
  /** Existing, differing managed skills, upgraded in place without a model. */
  skillUpgrade?: UpgradeReport;
  /** Projection of the autobuild-gate wiring row, kept for MCP and scripts. */
  autobuild: AutobuildInitOutcome;
  /** Projection of the Design QA rows for AGENTS.md and CLAUDE.md. */
  briefInstruction: BriefInstructionOutcome[];
  /** The single detected-then-confirmed wiring plan and its outcome. */
  wiring?: WiringReport;
  /** Wiring-only (--wire) or preview-only (--dry-run) runs skip scaffolding. */
  mode?: "wire" | "dry-run";
  /** --wire --yes wired the gate: its first baseline, recorded or named as the next step. */
  firstBaseline?: FirstBaselineOutcome;
  /** Comparable products copied from PRODUCT.md into brief.references. */
  seededComparables?: number;
  /** Viewports skip from phone to desktop: suggest a tablet width. */
  viewportSuggestion?: string;
  systemLearning: {
    kind:
      | "not-detected"
      | "available-noninteractive"
      | "declined"
      | "applied"
      | "no-changes";
  };
  /** `init --flows` found `.storybook/` and proposed a components flow. */
  storybook?:
    | {
        kind: "generated" | "unchanged" | "preserved";
        path: string;
        mode: "staticDir" | "url";
        note: string;
      }
    | undefined;
  flows:
    | { kind: "not-requested" | "declined" }
    | (Generation & {
        kind: "generated" | "unchanged" | "preserved" | "no-routes";
        /** Whether the proposed surface kinds were written or declined. */
        surfaceKindsOutcome?: "written" | "declined" | undefined;
      });
};

/** The proposal `init --flows` shows before writing surface kinds. */
export function surfaceKindProposalText(
  proposal: SurfaceKindsProposal,
  path: string,
): string {
  return [
    `Proposed surface kinds for ${path} (flow: ${proposal.flow}):`,
    ...proposal.states.map(
      (state) => `  ${state.route} → ${state.kind} (${state.reason})`,
    ),
    "",
  ].join("\n");
}

const directoryNames = [
  join(".idiom", "flows"),
  join(".idiom", "references"),
  join(".idiom", "anti-references"),
  join(".idiom", "reports"),
];

const canonicalSkillPath = join(".agents", "skills", "idiom");
const canonicalSkillFile = join(canonicalSkillPath, "SKILL.md");
const claudeSkillPath = join(".claude", "skills", "idiom");
const claudeSkillTarget = "../../.agents/skills/idiom";
async function entryExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function regularFile(path: string): Promise<string | undefined> {
  try {
    const entry = await lstat(path);
    if (!entry.isFile() || entry.isSymbolicLink()) return undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return readFile(path, "utf8");
}

/** A managed support file's entry, or undefined when an ancestor such as a
 * symlinked `references` directory makes it protected. */
async function supportEntry(
  directory: string,
  name: string,
): Promise<Entry | undefined> {
  try {
    return await inspect(directory, name);
  } catch {
    return undefined;
  }
}

/** Absent skills are created and exact ones recorded; an existing idiom skill
 * that differs is deferred to the upgrade engine, never written here. */
async function installSkills(
  projectDirectory: string,
  result: InitResult,
  deferred: SkillName[],
): Promise<void> {
  try {
    await inspect(projectDirectory, canonicalSkillFile);
  } catch {
    result.skipped.push(canonicalSkillFile);
    return;
  }
  const canonicalDirectory = join(projectDirectory, canonicalSkillPath);
  let canonicalOwned = false;

  if (!(await entryExists(canonicalDirectory))) {
    await mkdir(canonicalDirectory, { recursive: true });
    for (const name of idiomSkillFileNames) {
      // Task references are nested; applyWrites creates their parents without
      // following a symlinked ancestor.
      await applyWrites(canonicalDirectory, [
        { path: name, content: await readIdiomSkillFile(name) },
      ]);
      result.created.push(join(canonicalSkillPath, name));
    }
    canonicalOwned = true;
  } else {
    const directoryEntry = await lstat(canonicalDirectory);
    if (directoryEntry.isDirectory() && !directoryEntry.isSymbolicLink()) {
      const main = await regularFile(
        join(projectDirectory, canonicalSkillFile),
      );
      if (main !== undefined && skillIdentity(main) === "idiom") {
        let differs = main !== (await readIdiomSkillFile("SKILL.md"));
        for (const name of idiomSkillFileNames) {
          if (differs || name === "SKILL.md") continue;
          const support = await supportEntry(canonicalDirectory, name);
          if (
            support === undefined ||
            (support.kind !== "absent" &&
              !(
                support.kind === "file" &&
                support.content === (await readIdiomSkillFile(name))
              ))
          )
            differs = true;
        }
        if (differs) {
          deferred.push("idiom");
          return;
        }
        canonicalOwned = true;
      }
    }
    (canonicalOwned ? result.unchanged : result.skipped).push(
      canonicalSkillFile,
    );
    // Only a directory whose SKILL.md is ours may receive the other managed
    // files; a foreign skill directory is reported and left completely alone.
    if (canonicalOwned) {
      for (const name of idiomSkillFileNames) {
        if (name === "SKILL.md") continue;
        const relativePath = join(canonicalSkillPath, name);
        const template = await readIdiomSkillFile(name);
        const support = await supportEntry(canonicalDirectory, name);
        if (support?.kind === "absent") {
          await applyWrites(canonicalDirectory, [
            { path: name, content: template },
          ]);
          result.created.push(relativePath);
        } else if (support?.kind === "file" && support.content === template) {
          result.unchanged.push(relativePath);
        } else {
          result.skipped.push(relativePath);
        }
      }
    }
  }

  if (!canonicalOwned) return;

  try {
    await inspect(projectDirectory, claudeSkillPath);
  } catch {
    result.skipped.push(claudeSkillPath);
    return;
  }
  const claudeEntry = join(projectDirectory, claudeSkillPath);
  if (!(await entryExists(claudeEntry))) {
    await mkdir(dirname(claudeEntry), { recursive: true });
    await symlink(claudeSkillTarget, claudeEntry, "dir");
    result.created.push(claudeSkillPath);
    return;
  }

  const entry = await lstat(claudeEntry);
  if (
    entry.isSymbolicLink() &&
    (await readlink(claudeEntry)) === claudeSkillTarget
  )
    result.unchanged.push(claudeSkillPath);
  else result.skipped.push(claudeSkillPath);
}

function recordOnce(collection: string[], path: string): void {
  if (!collection.includes(path)) collection.push(path);
}
async function entrySnapshot(path: string): Promise<string> {
  try {
    const value = await lstat(path);
    if (value.isSymbolicLink()) return `symlink:${await readlink(path)}`;
    if (value.isFile())
      return `file:${(await readFile(path)).toString("base64")}`;
    if (value.isDirectory()) return "directory";
    return "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw error;
  }
}
async function atomicReplaceConfig(
  path: string,
  expected: string,
  content: string,
): Promise<void> {
  if ((await readFile(path, "utf8")) !== expected)
    throw setupRefusal(
      "changed-after-confirmation",
      `${path} changed after confirmation`,
      "rerun idiom init --flows to review the current file",
    );
  await applyWrites(dirname(path), [{ path: basename(path), content }]);
}

/** Comparable products listed in an existing, user-written PRODUCT.md. */
async function productComparables(
  projectDirectory: string,
): Promise<BriefReference[]> {
  const path = join(projectDirectory, "PRODUCT.md");
  try {
    if (!(await lstat(path)).isFile()) return [];
    return parseProductComparables(await readFile(path, "utf8")).references;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The scaffold's empty `"references": []`, filled from PRODUCT.md. */
export function seedBriefReferences(
  content: string,
  references: BriefReference[],
): string {
  if (references.length === 0) return content;
  const indented = JSON.stringify(references, null, 2).replace(/\n/g, "\n    ");
  return content.replace('"references": []', () => `"references": ${indented}`);
}

async function desiredFiles(
  projectDirectory: string,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const name of templateNames) {
    let content = await readTemplate(name);
    if (name === "project.json") {
      content = content.replace('"__IDIOM_APP_NAME__"', () =>
        JSON.stringify(basename(projectDirectory)),
      );
      content = seedBriefReferences(
        content,
        await productComparables(projectDirectory),
      );
    }
    const destination =
      name === "PRODUCT.md" || name === "DESIGN.md"
        ? name
        : join(".idiom", name);
    files.set(destination, content);
  }
  files.set(join(".idiom", ".gitignore"), "reports/\n/agent-hooks/\n");
  return files;
}

function seededFrom(result: InitResult, content: string): void {
  const count = (JSON.parse(content) as { brief?: { references?: unknown[] } })
    .brief?.references?.length;
  if (count !== undefined && count > 0) result.seededComparables = count;
}

export async function initProject(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  yes?: boolean | undefined;
  systemLearningDependencies?: SystemLearningDependencies | undefined;
  flows?: boolean | undefined;
  surface?: string | undefined;
  generateFlows?: GenerateFlow | undefined;
  /** Test seam for the in-place upgrade of existing, differing skills. */
  skillUpgrade?: UpgradeDependencies | undefined;
  confirm?: Confirmation | undefined;
  write?: ((message: string) => void) | undefined;
  /** Detection, skips and opt-ins for the single wiring plan. */
  wiring?: WiringOptions | undefined;
  /** "report-only" detects and previews but never applies (MCP). */
  wiringApplication?: "allow" | "report-only" | undefined;
  /** Test seams: selection, PATH/Git lookups and the safe-write hook. */
  wiringDependencies?: WiringDependencies | undefined;
  /** Test seam for the gate's first baseline under --wire --yes. */
  firstBaseline?: FirstBaselineDependencies | undefined;
}): Promise<InitResult> {
  const projectDirectory = resolveProjectArgument(options.project, options.cwd);
  const result: InitResult = {
    projectDirectory,
    created: [],
    replaced: [],
    unchanged: [],
    skipped: [],
    autobuild: { kind: "not-detected" },
    briefInstruction: [],
    systemLearning: { kind: "not-detected" },
    flows: { kind: "not-requested" },
  };
  const confirm = options.confirm ?? defaultConfirmation;
  const write =
    options.write ??
    ((message: string) => {
      stdout.write(message);
    });
  const wiringOptions = options.wiring ?? {};
  // A flag conflict is refused before anything is written.
  validateWiringOptions(wiringOptions);
  const wire = async () => {
    result.wiring = await runWiring(
      projectDirectory,
      {
        ...wiringOptions,
        yes: options.yes,
        application: options.wiringApplication,
        offerAutobuild:
          wiringOptions.wire === true || wiringOptions.dryRun === true,
        // Recorded before the wiring writes, while HEAD may still be clean.
        beforeApply: async (plan) => {
          if (
            wiringOptions.wire === true &&
            plan.proposals.some(
              (row) =>
                row.surface === "autobuild-gate" &&
                row.selected &&
                (row.disposition === "create" || row.disposition === "update"),
            )
          ) {
            const outcome = await recordFirstBaselines(
              projectDirectory,
              options.firstBaseline,
            );
            if (outcome !== undefined) result.firstBaseline = outcome;
          }
        },
      },
      {
        ...options.wiringDependencies,
        ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
        interactive:
          options.yes !== true &&
          (options.confirm !== undefined || stdin.isTTY === true),
      },
      write,
    );
    result.autobuild = await autobuildProjection(
      result.wiring,
      options.yes !== true,
    );
    if (
      result.autobuild.kind === "applied" &&
      !result.replaced.includes("autobuild.toml")
    )
      result.replaced.push("autobuild.toml");
    result.briefInstruction = briefProjection(result.wiring);
  };
  if (wiringOptions.dryRun) {
    // Nothing is created: not even the project directory or scaffold.
    result.mode = "dry-run";
    await wire();
    return withViewportSuggestion(result);
  }
  if (wiringOptions.wire) {
    let project: Entry;
    try {
      project = await inspect(projectDirectory, ".idiom/project.json");
    } catch (error) {
      // inspect's own protected-path refusal has no errno code; real I/O
      // failures keep their stack.
      if (!(error instanceof Error) || "code" in error) throw error;
      throw setupRefusal(
        "protected-path",
        `idiom init --wire cannot read .idiom/project.json: ${error.message}`,
        "make .idiom a regular directory, then rerun idiom init --wire",
      );
    }
    if (project.kind !== "file")
      throw setupRefusal(
        "no-project",
        "idiom init --wire needs an initialized project (.idiom/project.json)",
        "run idiom init first, then rerun idiom init --wire",
      );
    result.mode = "wire";
    await wire();
    return withViewportSuggestion(result);
  }
  await mkdir(projectDirectory, { recursive: true });
  for (const directory of directoryNames) {
    await mkdir(join(projectDirectory, directory), { recursive: true });
  }

  for (const [relativePath, content] of await desiredFiles(projectDirectory)) {
    const file = join(projectDirectory, relativePath);
    let existing: string | undefined;
    try {
      existing = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    if (existing === undefined) {
      await writeFile(file, content, "utf8");
      result.created.push(relativePath);
      if (relativePath === join(".idiom", "project.json"))
        seededFrom(result, content);
    } else if (existing === content) {
      result.unchanged.push(relativePath);
    } else if (options.yes === true) {
      result.skipped.push(relativePath);
    } else if (
      await confirm({
        kind: "replace-scaffold-file",
        path: relativePath,
        prompt: `${relativePath} already exists and differs. Replace it? [y/N] `,
      })
    ) {
      await writeFile(file, content, "utf8");
      result.replaced.push(relativePath);
      if (relativePath === join(".idiom", "project.json"))
        seededFrom(result, content);
    } else {
      result.skipped.push(relativePath);
    }
  }
  const deferred: SkillName[] = [];
  await installSkills(projectDirectory, result, deferred);
  try {
    const files: Record<string, string> = {};
    for (const name of idiomSkillFileNames)
      files[name] = await readIdiomSkillFile(name);
    if (
      !result.skipped.includes(canonicalSkillFile) &&
      !deferred.includes("idiom")
    )
      await seedPristine(projectDirectory, "idiom", files, IDIOM_VERSION);
  } catch (error) {
    result.skillWarnings ??= [];
    recordOnce(
      result.skillWarnings,
      `Pristine records for idiom could not be seeded: ${sanitizeCritiqueDiagnostic(error)}`,
    );
  }
  const sources = await discoverSources(projectDirectory);
  if (sources.length) {
    if (options.yes || (!options.confirm && !stdin.isTTY)) {
      result.systemLearning = { kind: "available-noninteractive" };
      write(
        "Design-token sources detected. Run idiom system --learn to preview and confirm rules.\n",
      );
    } else if (
      !(await confirm({
        kind: "offer-system-learning",
        path: ".idiom/project.json",
        prompt:
          "Design-token sources detected. Learn the design system from code? [y/N] ",
      }))
    )
      result.systemLearning = { kind: "declined" };
    else {
      const prepared = await prepareSystemLearning(
        projectDirectory,
        options.systemLearningDependencies,
      );
      printSystemProposal(prepared, write);
      if (!prepared.draft.diff) result.systemLearning = { kind: "no-changes" };
      else if (
        await confirm({
          kind: "apply-system-learning",
          path: ".idiom/project.json",
          prompt: "Apply this learning? [y/N] ",
          diff: prepared.draft.diff,
        })
      ) {
        await applySystemDraft(
          join(projectDirectory, ".idiom", "project.json"),
          prepared.draft,
        );
        result.systemLearning = { kind: "applied" };
        write(
          "Applied design-token learning. Recapture before checking new rules.\n",
        );
      } else result.systemLearning = { kind: "declined" };
    }
  }
  const requested =
    options.flows === true ||
    (options.yes !== true &&
      (options.confirm !== undefined || stdin.isTTY === true) &&
      (await confirm({
        kind: "offer-flow-generation",
        path: ".idiom/flows/site.json",
        prompt:
          "Generate a site flow by discovering routes in the configured running local app? [y/N] ",
      })));
  if (requested) {
    const { project } = await validateProjectConfiguration({
      project: projectDirectory,
    });
    const storybook = await proposeStorybookFlow(projectDirectory, {
      surface:
        options.surface ??
        (project.surfaces.length === 1 ? project.surfaces[0]?.id : undefined),
    });
    if (storybook !== undefined) {
      const relativePath = ".idiom/flows/components.json";
      const file = join(projectDirectory, relativePath);
      const snapshot = await entrySnapshot(file);
      let kind: "generated" | "unchanged" | "preserved";
      if (snapshot === "absent") {
        for (const directory of [".idiom", ".idiom/flows"]) {
          const entry = await lstat(join(projectDirectory, directory));
          if (!entry.isDirectory() || entry.isSymbolicLink())
            throw setupRefusal(
              "protected-path",
              `${directory} must be a regular directory for flow generation`,
              "replace it with a regular directory (not a symlink), then rerun idiom init --flows",
            );
        }
        await writeFile(file, storybook.content, {
          encoding: "utf8",
          flag: "wx",
        });
        result.created.push(relativePath);
        kind = "generated";
      } else if (
        snapshot.startsWith("file:") &&
        (await readFile(file, "utf8")) === storybook.content
      ) {
        result.unchanged.push(relativePath);
        kind = "unchanged";
      } else {
        result.skipped.push(relativePath);
        kind = "preserved";
      }
      result.storybook = {
        kind,
        path: relativePath,
        mode: storybook.mode,
        note: storybook.note,
      };
    }
    const generated = await (options.generateFlows ?? generateSiteFlow)({
      directory: projectDirectory,
      project,
      surface: options.surface,
    });
    let kind: "generated" | "unchanged" | "preserved" | "no-routes" =
      "no-routes";
    let surfaceKinds: "written" | "declined" | undefined;
    if (generated.content !== undefined) {
      const relativePath = ".idiom/flows/site.json";
      for (const directory of [".idiom", ".idiom/flows"]) {
        const entry = await lstat(join(projectDirectory, directory));
        if (!entry.isDirectory() || entry.isSymbolicLink())
          throw setupRefusal(
            "protected-path",
            `${directory} must be a regular directory for flow generation`,
            "replace it with a regular directory (not a symlink), then rerun idiom init --flows",
          );
      }
      const file = join(projectDirectory, relativePath);
      const snapshot = await entrySnapshot(file);
      const current = snapshot.startsWith("file:")
        ? await readFile(file, "utf8")
        : undefined;
      // The proposed surface kinds: shown, then confirmed when interactive,
      // only for a file this run actually writes. A file that already equals
      // either variant is left alone, unasked; a preserved file gets neither
      // the question nor a claim that kinds were written.
      const plain = generated.content;
      const proposal = generated.surfaceKinds;
      const interactive =
        options.yes !== true &&
        (options.confirm !== undefined || stdin.isTTY === true);
      const chooseContent = async (): Promise<string> => {
        if (proposal === undefined) return plain;
        write(surfaceKindProposalText(proposal, relativePath));
        const accepted = interactive
          ? await confirm({
              kind: "apply-surface-kinds",
              path: relativePath,
              prompt: `Write these surface kinds to ${relativePath}? [y/N] `,
            })
          : true;
        if (!interactive)
          write(
            `Edit surfaceKind in ${relativePath} to change any of these.\n`,
          );
        surfaceKinds = accepted ? "written" : "declined";
        return accepted ? proposal.content : plain;
      };
      if (snapshot === "absent") {
        const content = await chooseContent();
        await writeFile(file, content, {
          encoding: "utf8",
          flag: "wx",
        });
        result.created.push(relativePath);
        kind = "generated";
      } else if (!snapshot.startsWith("file:")) {
        result.skipped.push(relativePath);
        kind = "preserved";
      } else {
        const existing = current ?? (await readFile(file, "utf8"));
        if (
          existing === plain ||
          (proposal !== undefined && existing === proposal.content)
        ) {
          result.unchanged.push(relativePath);
          kind = "unchanged";
        } else if (
          options.yes !== true &&
          (await confirm({
            kind: "replace-scaffold-file",
            path: relativePath,
            prompt: `${relativePath} already exists and differs. Replace it? [y/N] `,
          }))
        ) {
          const content = await chooseContent();
          if ((await entrySnapshot(file)) !== snapshot)
            throw setupRefusal(
              "changed-after-confirmation",
              `${relativePath} changed after confirmation`,
              "rerun idiom init --flows to review the current file",
            );
          await atomicReplaceConfig(file, existing, content);
          result.replaced.push(relativePath);
          kind = "generated";
        } else {
          result.skipped.push(relativePath);
          kind = "preserved";
        }
      }
    }
    result.flows = {
      ...generated,
      kind,
      ...(surfaceKinds === undefined
        ? {}
        : { surfaceKindsOutcome: surfaceKinds }),
    };
  } else if (options.yes !== true) result.flows = { kind: "declined" };
  await wire();
  // After wiring, so a gate wired (or a verifier migrated) in this run has its
  // verifier skill upgraded by the same rules as idiom upgrade.
  if (
    result.autobuild.kind === "applied" ||
    result.autobuild.kind === "already-wired"
  ) {
    for (const skill of ["idiom-verify", "idiom-fix"] as const)
      try {
        if (
          (await inspect(projectDirectory, `.agents/skills/${skill}/SKILL.md`))
            .kind === "file"
        )
          deferred.push(skill);
      } catch {
        /* Setup already reports protected step-skill paths; retain that diagnostic. */
      }
  }
  if (deferred.length)
    try {
      // Same decision as idiom upgrade, minus the model: overlaps are left
      // untouched and reported, never replaced.
      result.skillUpgrade = await upgradeSkills(
        { projectDirectory, agent: false, skills: deferred },
        options.skillUpgrade ?? {},
      );
    } catch (error) {
      result.skillWarnings ??= [];
      recordOnce(
        result.skillWarnings,
        `Existing skills could not be upgraded: ${sanitizeCritiqueDiagnostic(error)}`,
      );
    }
  return withViewportSuggestion(result);
}

/** Reads the project file as it now stands; the scaffold when it is absent. */
async function withViewportSuggestion(result: InitResult): Promise<InitResult> {
  const suggestion = await projectViewportSuggestion(
    result.projectDirectory,
    (await desiredFiles(result.projectDirectory)).get(
      join(".idiom", "project.json"),
    ),
  ).catch(() => undefined);
  if (suggestion !== undefined) result.viewportSuggestion = suggestion;
  return result;
}

/** The gate row in the older outcome shape that MCP and scripts read. */
async function autobuildProjection(
  report: WiringReport,
  offered: boolean,
): Promise<AutobuildInitOutcome> {
  const row = report.proposals.find(
    (entry) => entry.surface === "autobuild-gate",
  );
  if (row === undefined) return { kind: "not-detected" };
  if (row.disposition === "unavailable")
    return row.blocked === undefined
      ? { kind: "not-detected" }
      : { kind: "unavailable", reason: row.reason };
  const diff = row.preview === undefined ? {} : { diff: row.preview };
  if (row.disposition === "protected")
    return {
      kind: "manual",
      reason: row.reason,
      addition: isAutobuild2(report.detection.autobuildSchema)
        ? autobuild2GateAddition
        : await readAutobuildTemplate(),
    };
  if (row.disposition === "unchanged") return { kind: "already-wired" };
  // Deselected at a prompt is a decline; under --yes it stays an offer.
  if (row.disposition === "skipped")
    return {
      kind:
        offered && (report.mode === "applied" || report.mode === "declined")
          ? "declined"
          : "available-noninteractive",
    };
  if (report.mode === "applied") return { kind: "applied", ...diff };
  if (report.mode === "declined") return { kind: "declined", ...diff };
  return { kind: "available-noninteractive", ...diff };
}

/** The Design QA rows in the older brief-instruction outcome shape. */
function briefProjection(report: WiringReport): BriefInstructionOutcome[] {
  const lines = [...DESIGN_QA_LINES];
  const outcomes: BriefInstructionOutcome[] = [];
  for (const row of report.proposals) {
    if (row.surface !== "agents" && row.surface !== "claude") continue;
    if (row.disposition === "unavailable" || row.disposition === "skipped")
      continue;
    if (row.disposition === "protected")
      outcomes.push({ kind: "unsafe", path: row.path, reason: row.reason });
    else if (row.disposition === "unchanged")
      outcomes.push({ kind: "present", path: row.path });
    else if (report.mode === "applied")
      outcomes.push({ kind: "added", path: row.path });
    else if (report.mode === "declined")
      outcomes.push({ kind: "declined", path: row.path });
    else outcomes.push({ kind: "available", path: row.path, lines });
  }
  return outcomes;
}

/** The last line of every init summary: the readiness check that marks setup done. */
export const INIT_NEXT_LINE = "Next: idiom init --validate";

/** The last line of a --wire run with no terminal that left wiring unapplied. */
export const INIT_WIRE_HINT_LINE =
  "Apply the offered wiring without a prompt: idiom init --wire --yes";

/** The human summary `idiom init` prints after scaffolding; MCP reuses it. */
export function initSummaryLines(result: InitResult): string[] {
  const lines: string[] = [];
  lines.push(
    `Initialized ${result.projectDirectory}: ${result.created.length} created, ${result.replaced.length} replaced, ${result.unchanged.length} unchanged, ${result.skipped.length} preserved`,
  );
  if ("stateCount" in result.flows) {
    const outcome = result.flows;
    lines.push(
      outcome.kind === "no-routes"
        ? "No discoverable routes; no site flow written."
        : `Site flow ${outcome.kind}: .idiom/flows/site.json (${outcome.routeCount} routes, ${outcome.stateCount} candidate states, ${outcome.setup.length} ${outcome.storageState ? "signed-in" : "setup-required"} routes).`,
    );
    for (const note of [
      ...outcome.warnings,
      ...outcome.todos,
      ...outcome.setup,
    ])
      lines.push(note);
    if (outcome.storageState !== undefined) {
      lines.push(
        `Signed-in routes use the Playwright storage state ${outcome.storageState.path} (declared in ${outcome.storageState.config}) through target.storageState.`,
        "Create or refresh it with your Playwright auth setup: npx playwright test --project setup",
      );
      if (outcome.storageState.loginUrl !== undefined)
        lines.push(
          `A capture that lands on ${outcome.storageState.loginUrl} errors as signed out instead of being judged.`,
        );
    }
    if (outcome.content !== undefined && outcome.stateCount === 0)
      lines.push("TODO-only flow: no concrete states are ready to capture.");
    if (outcome.surfaceKindsOutcome === "written")
      lines.push(
        `Surface kinds written (flow: ${outcome.surfaceKinds?.flow ?? "operate"}); edit surfaceKind to change them.`,
      );
    else if (outcome.surfaceKindsOutcome === "declined")
      lines.push("Surface kinds declined; the flow uses the default kind.");
  }
  if (result.storybook !== undefined)
    lines.push(
      `Storybook flow ${result.storybook.kind}: ${result.storybook.path} (${result.storybook.mode}). ${result.storybook.note}`,
    );
  if (result.seededComparables !== undefined)
    lines.push(
      `Seeded ${result.seededComparables} comparable product(s) from PRODUCT.md into brief.references.`,
    );
  for (const file of result.skipped) lines.push(`Preserved existing ${file}`);
  for (const warning of result.skillWarnings ?? []) lines.push(warning);
  if (result.skillUpgrade) {
    lines.push(
      "Existing skills upgraded in place (same rules as idiom upgrade):",
      ...renderSkillSections(result.skillUpgrade),
    );
    for (const conflict of result.skillUpgrade.discoveryConflicts)
      lines.push(`protected: ${conflict.path} — ${conflict.reason}`);
    if (result.skillUpgrade.files.some((file) => file.action === "conflicted"))
      lines.push(
        "Conflicted skill files were left untouched; run idiom upgrade to resolve them (see the conflict above).",
      );
  }
  if (result.autobuild.kind === "available-noninteractive")
    lines.push(
      "Autobuild verification is available; apply it with idiom init --wire --yes, or rerun idiom init in a terminal to review it.",
    );
  else if (result.autobuild.kind === "declined")
    lines.push("Autobuild wiring declined; no Autobuild files changed.");
  else if (result.autobuild.kind === "applied")
    lines.push("Wired Idiom verification into Autobuild.");
  else if (result.autobuild.kind === "already-wired")
    lines.push("Autobuild verification is already wired; no changes needed.");
  else if (result.autobuild.kind === "manual") {
    lines.push(
      `Autobuild wiring made no changes: ${result.autobuild.reason} Ordinary Idiom initialization still completed.`,
    );
    lines.push("Make this addition by hand:");
    lines.push(result.autobuild.addition);
  }
  if (result.wiring) lines.push(...wiringSummaryLines(result.wiring));
  lines.push(...firstBaselineLines(result.firstBaseline));
  if (result.viewportSuggestion !== undefined)
    lines.push(result.viewportSuggestion);
  if (result.mode === undefined) lines.push(INIT_NEXT_LINE);
  else
    lines.push(
      result.mode === "dry-run"
        ? "Dry run: nothing was created or changed."
        : "Wiring only: scaffold, skills and app setup were not touched. Rerun idiom init --wire to update wiring.",
    );
  if (
    result.mode === "wire" &&
    result.wiring?.mode === "available" &&
    result.wiring.proposals.some(
      (row) =>
        row.selected &&
        (row.disposition === "create" || row.disposition === "update"),
    )
  )
    lines.push(INIT_WIRE_HINT_LINE);
  return lines;
}
