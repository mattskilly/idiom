import { access, lstat, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { parse, type TomlTable, type TomlValue } from "smol-toml";
import {
  AUTOBUILD_1_SURFACES,
  type Autobuild1Surface,
  type AutobuildClassification,
  type AutobuildSchema,
  autobuild1OnlySurfaces,
  isAutobuild2Shared,
  noAutobuild2Form,
  SHARED_CONFIG,
} from "../autobuild/schema.js";
import { readAutobuildSchema, type StepSkill } from "../autobuild/setup.js";
import {
  AUTOBUILD_2_UPGRADE,
  type AutobuildFeatures,
  type AutobuildVersion,
  type AutobuildVersionSource,
  autobuildFeatures,
  autobuildUpgradeCommand,
  compareVersions,
  detectAutobuildVersion,
  testedAutobuild,
} from "../autobuild/version.js";
import {
  gateCommand,
  planAutobuildWiring,
  verifierCommand,
  verifierCommandFlow,
  verifierCommandForm,
  verifyStepNames,
} from "../autobuild/wiring.js";
import { ciRecipeProjects } from "../ci/gate-commands.js";
import { CI_TARGETS, type CiProvider, ciRecipePins } from "../ci/recipes.js";
import { shellQuote } from "../decisions/question.js";
import {
  findOptionalProjectDirectory,
  resolveProjectArgument,
} from "../project.js";
import { type Entry, inspect } from "../skills/paths.js";
import { readAutobuildTemplate } from "../templates.js";
import {
  codexMcpAddCommand,
  isNewer,
  updateCommand,
} from "../update/notice.js";
import { IDIOM_VERSION } from "../version.js";
import {
  AUTOBUILD_SKILL_TARGETS,
  type AutobuildSkillTarget,
  skillWriter,
} from "../wiring/autobuild-skills.js";
import {
  CLAUDE_HOOK_PATH,
  claudeHookState,
  hooksSwitchedOff,
} from "../wiring/claude-hook.js";
import { executableOnPath } from "../wiring/detect.js";
import { HOOK_COMMAND, huskyWriter } from "../wiring/hooks.js";
import { cursorWriter, instructionWriter } from "../wiring/instructions.js";
import { isDesignReviewRule } from "../wiring/landing.js";
import { markers, sectionSpan } from "../wiring/sections.js";
import type { DetectionDependencies, Writer } from "../wiring/types.js";
import { readAutobuild2Gate } from "./gate-wiring.js";

export const SURFACE_STATUSES = [
  "wired",
  "missing",
  "stale",
  "not-applicable",
] as const;
export type SurfaceStatus = (typeof SURFACE_STATUSES)[number];
export const SURFACE_IDS = [
  "autobuild-gate",
  "autobuild-verifier",
  "autobuild-landing",
  "autobuild-plan",
  "autobuild-implement",
  "autobuild-code-review",
  "autobuild-planner",
  "autobuild-coder",
  "autobuild-tester",
  "autobuild-code-reviewer",
  "github",
  "ci-gitlab",
  "ci-circleci",
  "ci-bitbucket",
  "ci-generic",
  "agents",
  "claude",
  "cursor",
  "claude-plugin",
  "claude-hook",
  "codex-mcp",
  "git-hook",
] as const;
export type SurfaceId = (typeof SURFACE_IDS)[number];
export type SurfaceEntry = {
  id: SurfaceId;
  label: string;
  status: SurfaceStatus;
  path?: string | undefined;
  detail: string;
  /** The exact command or edit that fixes it; only on missing and stale. */
  fix?: string | undefined;
};
export type SurfacesReport = {
  root: string;
  initialized: boolean;
  notice?: string | undefined;
  ms: number;
  entries: SurfaceEntry[];
  /** The Autobuild config's schema, when a config exists. */
  autobuildSchema?: AutobuildSchema | undefined;
  /** On Autobuild 2: the surfaces that exist only on Autobuild 1.x. */
  unavailable?: Array<{ id: string; reason: string }> | undefined;
  /** The installed Autobuild, when a config exists and it is found. */
  autobuild?:
    | {
        version: string;
        source: AutobuildVersionSource;
        tested: string;
        /** One line naming the gap to the newest tested release of its major. */
        advisory?: string | undefined;
      }
    | undefined;
};
export type SurfaceDependencies = {
  home?: string | undefined;
  environment?: NodeJS.ProcessEnv | undefined;
  platform?: NodeJS.Platform | undefined;
  executable?: ((path: string) => Promise<boolean>) | undefined;
  /** Test seam: the installed Autobuild version detection. */
  autobuildVersion?:
    | ((root: string) => Promise<AutobuildVersion | undefined>)
    | undefined;
};

const LABELS: Record<SurfaceId, string> = {
  "autobuild-gate": "Autobuild gate step",
  "autobuild-verifier": "Autobuild verifier step",
  "autobuild-landing": "Autobuild design-review rule",
  ...(Object.fromEntries(
    AUTOBUILD_SKILL_TARGETS.map((target) => [target.surface, target.label]),
  ) as Record<AutobuildSkillTarget["surface"], string>),
  github: "GitHub workflow",
  "ci-gitlab": "GitLab CI job",
  "ci-circleci": "CircleCI job",
  "ci-bitbucket": "Bitbucket Pipelines step",
  "ci-generic": "CI script",
  agents: "Agent instruction (AGENTS.md)",
  claude: "Agent instruction (CLAUDE.md)",
  cursor: "Agent instruction (Cursor rule)",
  "claude-plugin": "Claude Code plugin hooks",
  "claude-hook": "Claude Code project hook",
  "codex-mcp": "Codex MCP",
  "git-hook": "Git hook",
};
const WIRE = "idiom init --wire";
export const NOT_INITIALIZED_NOTICE =
  "No .idiom/project.json: Claude Code hooks and the Autobuild gate are inactive until you run idiom init.";
const WORKFLOW_READ_LIMIT = 256 * 1024;
// The Chromium step `idiom init --wire` used to write; the package's
// npm-shrinkwrap.json nests Playwright under Idiom since 0.26.1.
const HOISTED_PLAYWRIGHT_CLI = "idiom-cli/node_modules/playwright/cli.js";
const OLD_GATE_COMMAND = "idiom check --gate --fail-on major";

type Row = Omit<SurfaceEntry, "id" | "label">;
type Context = {
  root: string;
  initialized: boolean;
  home: string;
  environment: NodeJS.ProcessEnv;
  detection: DetectionDependencies;
};

function isTable(value: TomlValue | undefined): value is TomlTable {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const words = (value: string) =>
  value
    .replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "")
    .split(/[\t\n\f\r ]+/)
    .join(" ");
const runsIdiomCheck = (text: string) => /\bidiom check\b/.test(text);

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
/** The file's text, or undefined when absent or not a regular file. */
async function readOutside(path: string): Promise<string | undefined> {
  try {
    const stat = await lstat(path);
    return stat.isFile() ? await readFile(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}
async function same(left: string, right: string): Promise<boolean> {
  const real = async (path: string) => {
    try {
      return await realpath(path);
    } catch {
      return resolve(path);
    }
  };
  return (await real(left)) === (await real(right));
}

/** The root `idiom init --wire` would use: the project, else the Git worktree. */
async function surfaceRoot(start: string): Promise<{
  root: string;
  initialized: boolean;
}> {
  try {
    const project = await findOptionalProjectDirectory(start);
    if (project !== undefined) return { root: project, initialized: true };
  } catch {
    /* An unreadable ancestor reads as not initialized. */
  }
  let current = start;
  while (true) {
    if (await exists(join(current, ".git")))
      return { root: current, initialized: false };
    const parent = dirname(current);
    if (parent === current) return { root: start, initialized: false };
    current = parent;
  }
}

// ── Autobuild ────────────────────────────────────────────────────────────

type Autobuild =
  | { kind: "absent" }
  | { kind: "unreadable"; problem: string }
  | { kind: "parsed"; source: string; document: TomlTable };

async function readAutobuild(root: string, path: string): Promise<Autobuild> {
  let entry: Entry;
  try {
    entry = await inspect(root, path);
  } catch (error) {
    return { kind: "unreadable", problem: message(error) };
  }
  if (entry.kind === "absent") return { kind: "absent" };
  if (entry.kind !== "file")
    return {
      kind: "unreadable",
      problem: `${path} is not a regular file`,
    };
  try {
    return {
      kind: "parsed",
      source: entry.content,
      document: parse(entry.content),
    };
  } catch (error) {
    return {
      kind: "unreadable",
      problem: `${path} does not parse: ${message(error).split("\n")[0]}`,
    };
  }
}

/** Gate step skills idiom ships, so `idiom upgrade` can reinstall them. */
const STEP_SKILLS: ReadonlySet<string> = new Set<StepSkill>([
  "idiom-verify",
  "idiom-fix",
]);

async function autobuildGate(autobuild: Autobuild, root: string): Promise<Row> {
  const path = "autobuild.toml";
  if (autobuild.kind === "absent")
    return { status: "not-applicable", detail: "no autobuild.toml" };
  if (autobuild.kind === "unreadable")
    return {
      status: "stale",
      path,
      detail: autobuild.problem,
      fix: `fix autobuild.toml so it parses, then ${WIRE}`,
    };
  const plan = planAutobuildWiring(
    autobuild.source,
    await readAutobuildTemplate(),
  );
  const { commands, verify } = autobuild.document;
  if (plan.kind === "ready" && plan.complete) {
    const wired = isTable(verify) ? verify["idiom-check"] : undefined;
    const skill =
      isTable(wired) && typeof wired.skill === "string"
        ? wired.skill
        : "idiom-verify";
    if (STEP_SKILLS.has(skill)) {
      const file = `.agents/skills/${skill}/SKILL.md`;
      const installed = await inspect(root, file).catch(() => ({
        kind: "absent" as const,
      }));
      if (installed.kind !== "file")
        return {
          status: "stale",
          path,
          detail: `[verify.idiom-check] runs ${skill} but ${file} is not installed, so the step fails every build`,
          fix: "idiom upgrade",
        };
    }
    const paths =
      isTable(wired) &&
      Array.isArray(wired.paths) &&
      wired.paths.length &&
      wired.paths.every((glob) => typeof glob === "string")
        ? `; paths: ${wired.paths.join(", ")}`
        : "";
    return {
      status: "wired",
      path,
      detail: `[verify.idiom-check] runs ${skill} on \`${gateCommand}\`${paths}`,
    };
  }
  const command = isTable(commands) ? commands["idiom-check"] : undefined;
  const step = isTable(verify) ? verify["idiom-check"] : undefined;
  const steps = isTable(verify) ? verify.steps : undefined;
  const listed = verifyStepNames(steps)?.includes("idiom-check") === true;
  if (command === undefined && step === undefined && !listed)
    return {
      status: "missing",
      path,
      detail: "no idiom-check step in [verify]",
      fix: `${WIRE} (accept the Autobuild gate at the prompt)`,
    };
  const detail =
    step !== undefined && !listed
      ? "[verify.idiom-check] is defined but not in [verify].steps, so it never runs"
      : step === undefined && listed
        ? "idiom-check is in [verify].steps but [verify.idiom-check] is not defined"
        : step === undefined
          ? "[commands].idiom-check is set but no [verify.idiom-check] step runs it"
          : typeof command === "string" && words(command) === OLD_GATE_COMMAND
            ? `old template: \`${OLD_GATE_COMMAND}\` without --deferred warn, so busy hosts fail the build`
            : isTable(step) && step.kind === "check" && step.paths !== undefined
              ? "old template: [verify.idiom-check].paths can skip UI changes"
              : plan.kind === "manual"
                ? manualReason(plan.reason)
                : `${WIRE} would still change the gate`;
  return {
    status: "stale",
    path,
    detail,
    fix:
      plan.kind === "manual"
        ? "edit autobuild.toml by hand (idiom init --wire cannot change it safely)"
        : `${WIRE} (accept the Autobuild gate at the prompt)`,
  };
}

/**
 * The gate on Autobuild 2: one `[verify].commands` entry. `writable` is false
 * where `idiom init --wire` refuses (a personal setup, or a conflict).
 */
function autobuild2Gate(
  autobuild: Autobuild,
  path: string,
  writable: boolean,
): Row {
  if (autobuild.kind === "absent")
    return { status: "not-applicable", detail: `no ${path}` };
  if (autobuild.kind === "unreadable")
    return {
      status: "stale",
      path,
      detail: autobuild.problem,
      fix: `fix ${path} so it parses, then ${writable ? WIRE : "idiom doctor"}`,
    };
  let read: ReturnType<typeof readAutobuild2Gate>;
  try {
    read = readAutobuild2Gate(autobuild.document);
  } catch (error) {
    return {
      status: "stale",
      path,
      detail: message(error),
      fix: `edit ${path} by hand`,
    };
  }
  if (read.gate !== undefined)
    return {
      status: "wired",
      path,
      detail: `[verify].${read.single ? "command" : "commands"} runs \`${read.gate}\``,
    };
  const add = `add "${gateCommand}" to [verify].commands in ${path}`;
  return {
    status: "missing",
    path,
    detail: "no Idiom gate in [verify].commands",
    fix: writable
      ? `${WIRE}, or ${add}`
      : path === SHARED_CONFIG
        ? add
        : `${add} (${WIRE} does not write a personal setup yet)`,
  };
}

const manualReason = (reason: string) =>
  reason.replace(/^Autobuild configuration could not be edited safely: /, "");

/** Segments before the first wildcard segment; empty when the glob starts with one. */
function staticPrefix(glob: string): string {
  const segments: string[] = [];
  for (const segment of glob.split("/")) {
    if (/[*?]/.test(segment)) break;
    segments.push(segment);
  }
  return segments.join("/");
}

async function autobuildVerifier(
  autobuild: Autobuild,
  root: string,
  features: AutobuildFeatures,
): Promise<Row> {
  const path = "autobuild.toml";
  if (autobuild.kind === "absent")
    return { status: "not-applicable", detail: "no autobuild.toml" };
  if (autobuild.kind === "unreadable")
    return {
      status: "not-applicable",
      detail: "autobuild.toml could not be read",
    };
  const { commands, verify } = autobuild.document;
  const named = isTable(verify)
    ? Object.entries(verify).filter(
        (pair): pair is [string, TomlTable] =>
          pair[0] !== "steps" && isTable(pair[1]),
      )
    : [];
  const legacySkill = (
    await inspect(root, ".agents/skills/ab-verify-idiom").catch(() => ({
      kind: "absent" as const,
    }))
  ).kind;
  if (
    named.some(([, step]) => step.skill === "ab-verify-idiom") ||
    legacySkill !== "absent"
  )
    return {
      status: "stale",
      path,
      detail: "legacy ab-verify-idiom verifier (old template)",
      fix: "idiom upgrade",
    };
  const found = named.find(
    ([name, step]) =>
      name !== "idiom-check" &&
      step.kind === "agent" &&
      step.skill === "idiom-verify",
  );
  if (found === undefined)
    return {
      status: "missing",
      path,
      detail: "optional finding verifier for Idiom-originated tickets",
      fix: `${WIRE} (accept the finding verifier at the prompt)`,
    };
  const [name, step] = found;
  const steps = isTable(verify) ? verify.steps : undefined;
  if (!verifyStepNames(steps)?.includes(name))
    return {
      status: "stale",
      path,
      detail: `[verify.${name}] is defined but not in [verify].steps, so it never runs`,
      fix: `add "${name}" to [verify].steps in autobuild.toml`,
    };
  const command = isTable(commands) ? commands["idiom-verify"] : undefined;
  const form = verifierCommandForm(command);
  if (form === undefined)
    return {
      status: "stale",
      path,
      detail: `[commands].idiom-verify is not \`${verifierCommand("<flow>")}\``,
      fix: `set [commands].idiom-verify to \`${verifierCommand("<flow>")}\` in autobuild.toml`,
    };
  if (form === "legacy" && features.contextDir)
    return {
      status: "stale",
      path,
      detail:
        "[commands].idiom-verify reads `.ab/spec.md`, which Autobuild 1.1+ no longer writes",
      fix: "idiom upgrade",
    };
  const flow = verifierCommandFlow(command) ?? "";
  const manifest = await inspect(root, `.idiom/flows/${flow}.json`).catch(
    () => ({ kind: "absent" as const }),
  );
  if (manifest.kind !== "file")
    return {
      status: "stale",
      path,
      detail: `flow ${flow} does not exist, so every build skips verification`,
      fix: "set [commands].idiom-verify to an existing flow in autobuild.toml",
    };
  const globs = Array.isArray(step.paths)
    ? step.paths.filter((glob): glob is string => typeof glob === "string")
    : [];
  for (const glob of globs) {
    const prefix = staticPrefix(glob);
    if (prefix === "") continue;
    const target = await inspect(root, prefix).catch(() => ({
      kind: "absent" as const,
    }));
    if (target.kind === "absent")
      return {
        status: "stale",
        path,
        detail: `paths never match: ${glob}`,
        fix: `edit [verify.${name}].paths in autobuild.toml`,
      };
  }
  return {
    status: "wired",
    path,
    detail: `[verify.${name}] verifies flow ${flow}`,
  };
}

/** The design-review consent rule, judged against the installed Autobuild. */
function autobuildLanding(
  autobuild: Autobuild,
  features: AutobuildFeatures,
  upgrade: string | undefined,
): Row {
  const path = "autobuild.toml";
  if (autobuild.kind === "absent")
    return { status: "not-applicable", detail: "no autobuild.toml" };
  if (autobuild.kind === "unreadable")
    return {
      status: "not-applicable",
      detail: "autobuild.toml could not be read",
    };
  const { document, source } = autobuild;
  const rules = (key: "merge" | "landing") =>
    Array.isArray(document[key]) ? (document[key] as unknown[]) : [];
  const key = rules("merge").some(isDesignReviewRule)
    ? "merge"
    : rules("landing").some(isDesignReviewRule)
      ? "landing"
      : undefined;
  if (key === undefined)
    return {
      status: "missing",
      path,
      detail: "optional consent rule for tickets labelled design-review",
      fix: `${WIRE} --design-review`,
    };
  const rule = rules(key).find(isDesignReviewRule) as Record<string, unknown>;
  const scope = Array.isArray(rule.paths)
    ? ` on ${rule.paths.length} UI path${rule.paths.length === 1 ? "" : "s"}`
    : "";
  if (key === "landing" && features.mergeRules) {
    const owned = sectionSpan(source, markers("autobuild-landing"));
    const handWritten = owned
      ? rules("landing").length > 1
      : rules("landing").length > 0;
    return {
      status: "stale",
      path,
      detail:
        "design-review rule uses the deprecated [[landing]] spelling; Autobuild warns on every run",
      fix: owned && !handWritten ? "idiom upgrade" : "ab upgrade",
    };
  }
  if (key === "merge" && features.known && !features.mergeRules)
    return {
      status: "stale",
      path,
      detail:
        "design-review rule uses [[merge]], which this Autobuild does not read",
      fix: upgrade ?? autobuildUpgradeCommand("package.json"),
    };
  return {
    status: "wired",
    path,
    detail: `[[${key}]] design-review waits for consent${scope}`,
  };
}

// ── GitHub ───────────────────────────────────────────────────────────────

const PIN_PATTERNS = [
  /mattskilly\/idiom@v?(\d+\.\d+\.\d+)\b/g,
  /@mattskilly\/idiom@v?(\d+\.\d+\.\d+)\b/g,
  /mattskilly-idiom-(\d+\.\d+\.\d+)\.tgz/g,
  /version:\s*["']?v?(\d+\.\d+\.\d+)\b/g,
];
/** The first pinned Idiom version older than this one, with its offset. */
function oldPin(text: string): { pin: string; index: number } | undefined {
  for (const pattern of PIN_PATTERNS)
    for (const match of text.matchAll(pattern)) {
      const pin = match[1] ?? "";
      if (isNewer(IDIOM_VERSION, pin)) return { pin, index: match.index };
    }
  return undefined;
}
const usesIdiom = (text: string) =>
  text.includes("mattskilly/idiom@") || runsIdiomCheck(text);

async function github(root: string): Promise<Row> {
  const directory = ".github/workflows";
  const entry = await inspect(root, directory);
  if (entry.kind === "absent")
    return { status: "not-applicable", detail: "no .github/workflows" };
  if (entry.kind !== "directory")
    return {
      status: "stale",
      path: directory,
      detail: ".github/workflows is not a directory",
      fix: `check ${directory} by hand`,
    };
  const files: string[] = [];
  let stale: Row | undefined;
  const names = (await readdir(join(root, directory)))
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
  for (const name of names) {
    const path = `${directory}/${name}`;
    const stat = await lstat(join(root, path));
    if (!stat.isFile() || stat.size > WORKFLOW_READ_LIMIT) continue;
    const file = await inspect(root, path);
    if (file.kind !== "file" || !usesIdiom(file.content)) continue;
    files.push(path);
    if (stale === undefined && file.content.includes(HOISTED_PLAYWRIGHT_CLI)) {
      stale = {
        status: "stale",
        path,
        detail: `${path} installs Chromium from a Playwright path Idiom 0.26.1 and later no longer uses, so the step fails`,
        fix: file.content.includes(markers("github")[0])
          ? WIRE
          : `resolve playwright/cli.js from node_modules/@mattskilly/idiom in ${path}, or ${WIRE}`,
      };
      continue;
    }
    const old = oldPin(file.content);
    if (old === undefined || stale !== undefined) continue;
    let managed = false;
    try {
      const span = sectionSpan(file.content, markers("github"));
      managed =
        span !== undefined && old.index >= span.start && old.index < span.end;
    } catch {
      /* Malformed markers: treated as hand-written. */
    }
    stale = {
      status: "stale",
      path,
      detail: `${path} pins Idiom ${old.pin} (current ${IDIOM_VERSION})`,
      fix: managed ? WIRE : `change ${old.pin} to ${IDIOM_VERSION} in ${path}`,
    };
  }
  if (stale !== undefined) return stale;
  if (files.length === 0)
    return {
      status: "missing",
      path: `${directory}/idiom.yml`,
      detail: "no workflow runs Idiom",
      fix: WIRE,
    };
  return {
    status: "wired",
    path: files[0],
    detail: `runs in ${files.join(", ")}`,
  };
}

/**
 * `idiom init --ci` writes at the Git root; for a nested project that is
 * the nearest ancestor with `.git` (an existence check, no Git process).
 * Rows still show the file relative to the inspected project, like every
 * other surface.
 */
async function repositoryRoot(root: string): Promise<string> {
  for (let directory = root; ; directory = dirname(directory)) {
    if (await exists(join(directory, ".git"))) return directory;
    if (dirname(directory) === directory) return root;
  }
}

const posix = (path: string) => path.split(sep).join("/");
const projectName = (project: string) =>
  project === "." ? "the repository root" : project;

async function ciRecipe(
  root: string,
  base: string,
  provider: CiProvider,
): Promise<Row> {
  const { path } = CI_TARGETS[provider];
  const fix = `idiom init --ci ${provider}`;
  const shown = posix(relative(root, join(base, path)));
  const stat = await lstat(join(base, path)).catch(() => undefined);
  if (stat === undefined)
    return { status: "not-applicable", detail: `no ${shown}` };
  if (!stat.isFile())
    return {
      status: "stale",
      path: shown,
      detail: `${shown} is not a regular file`,
      fix: `check ${shown} by hand`,
    };
  if (stat.size > WORKFLOW_READ_LIMIT)
    return {
      status: "not-applicable",
      path: shown,
      detail: `${shown} is too large to read`,
    };
  const file = await inspect(base, path);
  if (file.kind !== "file")
    return { status: "not-applicable", detail: `no ${shown}` };
  let span: ReturnType<typeof sectionSpan>;
  try {
    span = sectionSpan(file.content, markers(`ci-${provider}`));
  } catch {
    span = undefined; // Malformed markers: treated as hand-written.
  }
  const projects = ciRecipeProjects(file.content);
  if (span === undefined && projects.length === 0)
    return provider === "generic"
      ? { status: "not-applicable", detail: `${shown} does not run Idiom` }
      : {
          status: "missing",
          path: shown,
          detail: `${shown} does not run Idiom`,
          fix,
        };
  const project = posix(relative(base, root)) || ".";
  if (projects.length > 0 && !projects.includes(project)) {
    const names = projects.map(projectName).join(", ");
    const gate =
      project === "."
        ? "idiom check --gate"
        : `idiom --project ${shellQuote(project)} check --gate`;
    return {
      status: "missing",
      path: shown,
      detail: `${shown} runs Idiom for ${names}, not this project (${projectName(project)})`,
      fix: span
        ? `add a job that runs \`${gate}\` to ${shown} by hand; ${fix} would replace the one for ${names}`
        : fix,
    };
  }
  // The old pin that decides the fix: one in this project's section (rerun
  // init), then a hand-written one (edit it), then one in another project's
  // section (rerun init from that project).
  const section = span ? file.content.slice(span.start, span.end) : "";
  const owners = span ? ciRecipeProjects(section) : [];
  const old = ciRecipePins(file.content).filter(({ pin }) =>
    isNewer(IDIOM_VERSION, pin),
  );
  const inSection = (index: number) =>
    span !== undefined && index >= span.start && index < span.end;
  const owner = owners[0];
  const handEdit = (pin: string) =>
    `change ${pin} to ${IDIOM_VERSION} in ${shown}`;
  const choice =
    (owners.includes(project)
      ? old.find(({ index }) => inSection(index))
      : undefined) ??
    old.find(({ index }) => !inSection(index)) ??
    old[0];
  if (choice !== undefined) {
    let pinFix: string;
    if (!inSection(choice.index) || owner === undefined)
      pinFix = handEdit(choice.pin);
    else if (owners.includes(project)) pinFix = fix;
    else {
      const ownerShown = posix(relative(root, join(base, owner))) || ".";
      pinFix = `run \`${fix}\` from ${ownerShown}; the old pin is in that project's section of ${shown}`;
    }
    return {
      status: "stale",
      path: shown,
      detail: `${shown} pins Idiom ${choice.pin} (current ${IDIOM_VERSION})`,
      fix: pinFix,
    };
  }
  return { status: "wired", path: shown, detail: `runs in ${shown}` };
}

// ── Agent instructions ───────────────────────────────────────────────────

function instructionRow(
  path: string,
  entry: Entry,
  writer: (source: string) => Writer,
  unmanagedFix: string,
): Row {
  if (entry.kind === "absent")
    return { status: "missing", path, detail: `no ${path}`, fix: WIRE };
  if (entry.kind !== "file")
    return {
      status: "stale",
      path,
      detail: `${path} is protected (${entry.kind}); init leaves it alone`,
      fix: `replace ${path} with a regular file, then ${WIRE}`,
    };
  const source = entry.content;
  if (source.includes(markers("design-qa", "html")[0])) {
    try {
      return writer(source).candidate === source
        ? { status: "wired", path, detail: "current Design QA section" }
        : {
            status: "stale",
            path,
            detail: "older Design QA section",
            fix: WIRE,
          };
    } catch (error) {
      return {
        status: "stale",
        path,
        detail: message(error),
        fix: unmanagedFix,
      };
    }
  }
  if (source.includes("idiom check") || source.includes("idiom brief triage"))
    return {
      status: "stale",
      path,
      detail: `unmanaged Idiom text; ${WIRE} adds the current section`,
      fix: unmanagedFix,
    };
  return {
    status: "missing",
    path,
    detail: "no Design QA section",
    fix: unmanagedFix,
  };
}

async function agentInstructions(
  root: string,
): Promise<Record<"agents" | "claude" | "cursor", Row>> {
  const guarded = async (path: string, row: (entry: Entry) => Row) => {
    try {
      return row(await inspect(root, path));
    } catch (error) {
      return unreadable(path, error);
    }
  };
  const agents = await guarded("AGENTS.md", (entry) =>
    instructionRow("AGENTS.md", entry, instructionWriter, WIRE),
  );
  const claude = await guarded("CLAUDE.md", (entry): Row => {
    if (entry.kind === "absent")
      return { status: "not-applicable", detail: "no CLAUDE.md" };
    if (
      entry.kind === "symlink" &&
      resolve(root, entry.target) === resolve(root, "AGENTS.md")
    )
      return {
        ...agents,
        path: "CLAUDE.md",
        detail: `alias of AGENTS.md: ${agents.detail}`,
      };
    return instructionRow("CLAUDE.md", entry, instructionWriter, WIRE);
  });
  const rule = ".cursor/rules/idiom.mdc";
  const cursor = await guarded(".cursor", (entry) =>
    entry.kind === "absent"
      ? { status: "not-applicable", detail: "no .cursor directory" }
      : { status: "missing", detail: "" },
  );
  return {
    agents,
    claude,
    cursor:
      cursor.status === "missing"
        ? await guarded(rule, (entry) =>
            instructionRow(
              rule,
              entry,
              cursorWriter,
              // init cannot adopt an unmarked rule file.
              `move ${rule} aside, then ${WIRE}`,
            ),
          )
        : cursor,
  };
}

// ── Claude Code plugin ───────────────────────────────────────────────────

export type PluginInstall = {
  key: string;
  version?: string;
  scope: string;
  installPath?: string;
};

async function readJson(path: string): Promise<unknown> {
  const text = await readOutside(path);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Unknown shapes read as not installed rather than failing doctor. */
export async function installedPlugin(
  config: string,
  root: string,
): Promise<PluginInstall | undefined> {
  const installed = await readJson(
    join(config, "plugins", "installed_plugins.json"),
  );
  if (!isObject(installed) || !isObject(installed.plugins)) return undefined;
  for (const [key, installs] of Object.entries(installed.plugins)) {
    if (key.split("@")[0] !== "idiom" || !Array.isArray(installs)) continue;
    for (const install of installs) {
      if (!isObject(install) || typeof install.scope !== "string") continue;
      const applies =
        install.scope === "user" ||
        (typeof install.projectPath === "string" &&
          (await same(install.projectPath, root)));
      if (applies)
        return {
          key,
          scope: install.scope,
          ...(typeof install.version === "string"
            ? { version: install.version }
            : {}),
          ...(typeof install.installPath === "string"
            ? { installPath: install.installPath }
            : {}),
        };
    }
  }
  return undefined;
}

async function pluginEnabled(
  config: string,
  root: string,
  key: string,
): Promise<boolean> {
  let enabled = true;
  for (const path of [
    join(config, "settings.json"),
    join(root, ".claude", "settings.json"),
    join(root, ".claude", "settings.local.json"),
  ]) {
    const settings = await readJson(path);
    const value = isObject(settings)
      ? isObject(settings.enabledPlugins)
        ? settings.enabledPlugins[key]
        : undefined
      : undefined;
    if (typeof value === "boolean") enabled = value;
  }
  return enabled;
}

async function claudePlugin(context: Context): Promise<Row> {
  const config =
    context.environment.CLAUDE_CONFIG_DIR?.trim() ||
    join(context.home, ".claude");
  const install = await installedPlugin(config, context.root);
  if (install === undefined) {
    if (
      !(await executableOnPath("claude", context.detection)) &&
      !(await exists(config))
    )
      return { status: "not-applicable", detail: "Claude Code not found" };
    return {
      status: "missing",
      detail: "the Idiom plugin is not installed for this project",
      fix: "claude plugin marketplace add mattskilly/idiom && claude plugin install idiom@idiom",
    };
  }
  if (!(await pluginEnabled(config, context.root, install.key)))
    return {
      status: "missing",
      detail: `${install.key} is installed but disabled`,
      fix: `claude plugin enable ${install.key}`,
    };
  if (!context.initialized)
    return {
      status: "missing",
      detail: "installed, but inactive: no .idiom/project.json",
      fix: "idiom init",
    };
  const project = await readJson(join(context.root, ".idiom", "project.json"));
  if (
    isObject(project) &&
    isObject(project.agent) &&
    project.agent.hooks === false
  )
    return {
      status: "missing",
      path: ".idiom/project.json",
      detail: "hooks turned off by agent.hooks: false",
      fix: "set agent.hooks to true in .idiom/project.json",
    };
  if (install.version !== undefined && isNewer(IDIOM_VERSION, install.version))
    return {
      status: "stale",
      detail: `installed ${install.version} (current ${IDIOM_VERSION})`,
      fix: updateCommand("claude-plugin", IDIOM_VERSION),
    };
  return {
    status: "wired",
    detail: `installed ${install.version ?? "(unknown version)"} (${install.scope}), enabled, agent.hooks on`,
  };
}

// ── Claude Code project hook ─────────────────────────────────────────────

async function claudeHook(context: Context): Promise<Row> {
  if (!context.initialized)
    return { status: "not-applicable", detail: "no .idiom/project.json" };
  const path = CLAUDE_HOOK_PATH;
  const entry = await inspect(context.root, path);
  if (entry.kind !== "absent" && entry.kind !== "file")
    return {
      status: "stale",
      path,
      detail: `${path} is protected (${entry.kind}); init leaves it alone`,
      fix: `replace ${path} with a regular file, then ${WIRE}`,
    };
  const state =
    entry.kind === "file" ? claudeHookState(entry.content) : "missing";
  if (await hooksSwitchedOff(context.root))
    return state === "missing"
      ? {
          status: "missing",
          path: ".idiom/project.json",
          detail: "hooks turned off by agent.hooks: false",
          fix: "set agent.hooks to true in .idiom/project.json",
        }
      : {
          status: "stale",
          path,
          detail:
            "agent.hooks is false, but Idiom's hook is still in .claude/settings.json",
          fix: `${WIRE} (removes it)`,
        };
  if (state === "missing")
    return {
      status: "missing",
      path,
      detail: "no Idiom PostToolUse hook",
      fix: WIRE,
    };
  if (state === "stale")
    return {
      status: "stale",
      path,
      detail: "older Idiom PostToolUse hook",
      fix: WIRE,
    };
  return {
    status: "wired",
    path,
    detail: "runs idiom hook post-tool-use on Edit, Write and MultiEdit",
  };
}

// ── Codex MCP ────────────────────────────────────────────────────────────

const CODEX_PINS = [
  /mattskilly-idiom-(\d+\.\d+\.\d+)\.tgz/,
  /@mattskilly\/idiom@v?(\d+\.\d+\.\d+)\b/,
];

async function codexMcp(context: Context): Promise<Row> {
  const codexHome =
    context.environment.CODEX_HOME?.trim() || join(context.home, ".codex");
  const fix = codexMcpAddCommand(IDIOM_VERSION);
  // The project file is consulted first: it overrides the user's.
  for (const [path, shown] of [
    [join(context.root, ".codex", "config.toml"), ".codex/config.toml"],
    [join(codexHome, "config.toml"), "~/.codex/config.toml"],
  ] as const) {
    const text = await readOutside(path);
    if (text === undefined) continue;
    let document: TomlTable;
    try {
      document = parse(text);
    } catch (error) {
      return {
        status: "stale",
        path: shown,
        detail: `${shown} does not parse: ${message(error).split("\n")[0]}`,
        fix: `check ${path} by hand`,
      };
    }
    const servers = document.mcp_servers;
    const server = isTable(servers) ? servers.idiom : undefined;
    if (!isTable(server)) continue;
    const parts = [
      server.command,
      ...(Array.isArray(server.args) ? server.args : []),
      server.url,
    ].filter((part): part is string => typeof part === "string");
    const joined = parts.join(" ");
    for (const pattern of CODEX_PINS) {
      const pin = pattern.exec(joined)?.[1];
      if (pin !== undefined && isNewer(IDIOM_VERSION, pin))
        return {
          status: "stale",
          path: shown,
          detail: `${shown} runs Idiom ${pin} (current ${IDIOM_VERSION})`,
          fix,
        };
    }
    return {
      status: "wired",
      path: shown,
      detail: `mcp_servers.idiom in ${shown}`,
    };
  }
  if (
    !(await executableOnPath("codex", context.detection)) &&
    !(await exists(codexHome))
  )
    return { status: "not-applicable", detail: "Codex not found" };
  return {
    status: "missing",
    detail: "no mcp_servers.idiom in Codex config",
    fix,
  };
}

// ── Git hook ─────────────────────────────────────────────────────────────

async function gitHook(root: string): Promise<Row> {
  const husky = (await inspect(root, ".husky")).kind !== "absent";
  const lefthook = await inspect(root, "lefthook.yml");
  if (!husky && lefthook.kind === "absent")
    return { status: "not-applicable", detail: "no husky or lefthook" };
  const rows: Row[] = [];
  if (husky) {
    const path = ".husky/pre-push";
    const hook = await inspect(root, path);
    if (hook.kind === "file") {
      const source = hook.content;
      const span = sectionSpan(source, markers("husky"));
      if (span !== undefined) {
        const current =
          huskyWriter(source).candidate === source ||
          source
            .slice(span.start, span.end)
            .includes(`${HOOK_COMMAND} || exit $?`);
        rows.push(
          current
            ? { status: "wired", path, detail: `pre-push runs ${HOOK_COMMAND}` }
            : {
                status: "stale",
                path,
                detail: "older Idiom pre-push block",
                fix: WIRE,
              },
        );
      } else if (runsIdiomCheck(source))
        rows.push({
          status: "wired",
          path,
          detail: "pre-push runs idiom check (hand-written)",
        });
    }
  }
  if (lefthook.kind === "file") {
    const path = "lefthook.yml";
    const source = lefthook.content;
    const span = sectionSpan(source, markers("lefthook"));
    if (span !== undefined)
      rows.push(
        source.slice(span.start, span.end).includes(HOOK_COMMAND)
          ? { status: "wired", path, detail: `pre-push runs ${HOOK_COMMAND}` }
          : {
              status: "stale",
              path,
              detail: "older Idiom pre-push command",
              fix: WIRE,
            },
      );
    else if (runsIdiomCheck(source))
      rows.push({
        status: "wired",
        path,
        detail: "pre-push runs idiom check (hand-written)",
      });
  }
  const wired = rows.find((row) => row.status === "wired");
  const stale = rows.find((row) => row.status === "stale");
  if (stale !== undefined) return stale;
  if (wired !== undefined) return wired;
  return {
    status: "missing",
    path: husky ? ".husky/pre-push" : "lefthook.yml",
    detail: "no pre-push hook runs idiom check",
    fix:
      husky && lefthook.kind !== "absent"
        ? `${WIRE} --git-hook --skip-wiring lefthook`
        : `${WIRE} --git-hook`,
  };
}

/** Skill health is independent of autobuild.toml and unrelated local prose. */
async function autobuildSkill(
  root: string,
  target: AutobuildSkillTarget,
): Promise<Row> {
  const path = target.path;
  try {
    const state = await inspect(root, path);
    if (state.kind === "absent") {
      if (
        "personalPath" in target &&
        (await inspect(root, target.personalPath)).kind !== "absent"
      )
        return {
          status: "not-applicable",
          path: target.personalPath,
          detail:
            "personal Autobuild setup (.autobuild/skills/) is not supported yet",
        };
      return {
        status: "not-applicable",
        path,
        detail: `${target.identity} not installed`,
      };
    }
    if (state.kind !== "file")
      throw new Error(`Protected ${path}: ${state.kind}`);
    const candidate = skillWriter(state.content, target).candidate;
    const span = sectionSpan(state.content, markers(target.surface, "html"));
    if (!span || candidate !== state.content)
      return {
        status: span ? "stale" : "missing",
        path,
        detail: span ? "older Idiom skill section" : "no Idiom skill section",
        fix: `${WIRE} (select and accept ${target.surface})`,
      };
    return { status: "wired", path, detail: "current Idiom skill section" };
  } catch (error) {
    return {
      status: "stale",
      path,
      detail: message(error),
      fix: `repair ${path} by hand, then run ${WIRE} and select ${target.surface}`,
    };
  }
}

// ── Report ───────────────────────────────────────────────────────────────

function unreadable(path: string, error: unknown): Row {
  return {
    status: "stale",
    path,
    detail: `could not read: ${message(error)}`,
    fix: `check ${path} by hand`,
  };
}

/**
 * Where Idiom is wired, read-only: no network, no processes, only a bounded
 * set of file reads. Each surface catches its own errors.
 */
export async function inspectSurfaces(
  options: {
    project?: string | undefined;
    cwd?: string | undefined;
    dependencies?: SurfaceDependencies | undefined;
  } = {},
): Promise<SurfacesReport> {
  const started = performance.now();
  const dependencies = options.dependencies ?? {};
  const { root, initialized } = await surfaceRoot(
    resolveProjectArgument(options.project, options.cwd),
  );
  const environment = dependencies.environment ?? process.env;
  const context: Context = {
    root,
    initialized,
    home: dependencies.home ?? homedir(),
    environment,
    detection: {
      environment,
      ...(dependencies.platform === undefined
        ? {}
        : { platform: dependencies.platform }),
      ...(dependencies.executable === undefined
        ? {}
        : { executable: dependencies.executable }),
    },
  };
  const guard = async (path: string, work: () => Promise<Row>) => {
    try {
      return await work();
    } catch (error) {
      return unreadable(path, error);
    }
  };
  const repository = await repositoryRoot(root);
  const ciGuard = (provider: CiProvider) =>
    guard(
      posix(relative(root, join(repository, CI_TARGETS[provider].path))),
      () => ciRecipe(root, repository, provider),
    );
  const present = await readAutobuildSchema(root);
  const installed =
    present.kind === "absent"
      ? undefined
      : await (
          dependencies.autobuildVersion ??
          ((directory: string) =>
            detectAutobuildVersion(directory, {
              environment,
              ...(dependencies.platform === undefined
                ? {}
                : { platform: dependencies.platform }),
              ...(dependencies.executable === undefined
                ? {}
                : { executable: dependencies.executable }),
            }))
        )(root).catch(() => undefined);
  const features = autobuildFeatures(installed?.version);
  const classification: AutobuildClassification =
    installed === undefined
      ? present
      : await readAutobuildSchema(root, installed.version);
  const config =
    classification.kind === "absent" ? SHARED_CONFIG : classification.path;
  // A conflict reads as the schema its keys are written in.
  const autobuildSchema =
    classification.kind === "absent"
      ? undefined
      : classification.kind === "conflict"
        ? classification.config
        : classification.schema;
  const two = autobuildSchema === "2.x";
  const autobuild = await readAutobuild(root, config);
  const only1 = (id: Autobuild1Surface, path = config): Row => ({
    status: "not-applicable",
    path,
    detail: noAutobuild2Form(id),
  });
  const upgrade = installed
    ? `${features.schema2 ? AUTOBUILD_2_UPGRADE : autobuildUpgradeCommand(installed.source)}, then idiom upgrade`
    : undefined;
  const tested = testedAutobuild(installed?.version);
  const [
    gate,
    verifier,
    landing,
    workflow,
    gitlab,
    circleci,
    bitbucket,
    script,
    instructions,
    plugin,
    projectHook,
    codex,
    hook,
  ] = await Promise.all([
    guard(config, async () =>
      two
        ? autobuild2Gate(autobuild, config, isAutobuild2Shared(classification))
        : autobuildGate(autobuild, root),
    ),
    guard(config, async () =>
      two
        ? only1("autobuild-verifier")
        : autobuildVerifier(autobuild, root, features),
    ),
    guard(config, async () =>
      two
        ? only1("autobuild-landing")
        : autobuildLanding(autobuild, features, upgrade),
    ),
    guard(".github/workflows", () => github(root)),
    ciGuard("gitlab"),
    ciGuard("circleci"),
    ciGuard("bitbucket"),
    ciGuard("generic"),
    agentInstructions(root),
    guard("Claude Code settings", () => claudePlugin(context)),
    guard(CLAUDE_HOOK_PATH, () => claudeHook(context)),
    guard("Codex config", () => codexMcp(context)),
    guard(".husky/pre-push", () => gitHook(root)),
  ]);
  // Wiring refuses the 1.x skill sections on 2.x, so no fix may point at it;
  // the 2.x role skills are wired there and judged by their own files.
  const skills = Object.fromEntries(
    await Promise.all(
      AUTOBUILD_SKILL_TARGETS.map(async (target) => [
        target.surface,
        two && !("personalPath" in target)
          ? only1(target.surface, target.path)
          : await autobuildSkill(root, target),
      ]),
    ),
  ) as Record<AutobuildSkillTarget["surface"], Row>;
  const rows: Record<SurfaceId, Row> = {
    ...skills,
    "autobuild-gate": gate,
    "autobuild-verifier": verifier,
    "autobuild-landing": landing,
    github: workflow,
    "ci-gitlab": gitlab,
    "ci-circleci": circleci,
    "ci-bitbucket": bitbucket,
    "ci-generic": script,
    ...instructions,
    "claude-plugin": plugin,
    "claude-hook": projectHook,
    "codex-mcp": codex,
    "git-hook": hook,
  };
  return {
    root,
    initialized,
    ...(initialized ? {} : { notice: NOT_INITIALIZED_NOTICE }),
    ...(autobuildSchema === undefined ? {} : { autobuildSchema }),
    ...(two
      ? {
          unavailable: autobuild1OnlySurfaces().map((id) => ({
            id,
            reason: noAutobuild2Form(id),
          })),
        }
      : {}),
    ...(installed
      ? {
          autobuild: {
            version: installed.version,
            source: installed.source,
            tested,
            ...(compareVersions(installed.version, tested) < 0
              ? {
                  advisory: `Autobuild ${installed.version} is older than ${tested}, the newest ${features.schema2 ? "" : "1.x "}release Idiom is tested with. Upgrade: ${upgrade}`,
                }
              : {}),
          },
        }
      : {}),
    ms: Math.round(performance.now() - started),
    entries: SURFACE_IDS.map((id) => {
      const row = rows[id];
      const fixed = row.status === "missing" || row.status === "stale";
      return {
        id,
        label: LABELS[id],
        status: row.status,
        ...(row.path === undefined ? {} : { path: row.path }),
        detail: row.detail,
        ...(fixed && row.fix !== undefined ? { fix: row.fix } : {}),
      };
    }),
  };
}

const MARK: Record<SurfaceStatus, string> = {
  wired: "✓",
  missing: "✗",
  stale: "!",
  "not-applicable": "–",
};
const WORD: Record<SurfaceStatus, string> = {
  wired: "wired",
  missing: "missing",
  stale: "stale",
  "not-applicable": "not applicable",
};

export function renderSurfaces(report: SurfacesReport): string[] {
  const status = Math.max(...Object.values(WORD).map((word) => word.length));
  const label = Math.max(...report.entries.map((entry) => entry.label.length));
  const lines = ["Where Idiom runs:"];
  if (report.notice !== undefined) lines.push(`  ! ${report.notice}`);
  if (report.autobuild?.advisory !== undefined)
    lines.push(`  ! ${report.autobuild.advisory}`);
  if (report.unavailable !== undefined)
    lines.push(
      `  – Autobuild 2: not available: ${autobuild1OnlySurfaces()
        .map((id) => AUTOBUILD_1_SURFACES[id].replace(/^The/, "the"))
        .join(", ")} (no Autobuild 2 form)`,
    );
  for (const entry of report.entries) {
    lines.push(
      `  ${MARK[entry.status]} ${WORD[entry.status].padEnd(status)}  ${entry.label.padEnd(label)}  ${entry.detail}`.trimEnd(),
    );
    if (entry.fix !== undefined)
      lines.push(`    ${"".padEnd(status)}  fix: ${entry.fix}`);
  }
  return lines;
}
