/**
 * Where the build gate is wired and what command it really runs: the
 * Autobuild `idiom-check` step (on Autobuild 2, the `[verify].commands`
 * entry) and any GitHub workflow using the Idiom Action. A wired command that is not the Idiom CLI is a wrapper, probed by
 * running it with `check --gate --plan-only`.
 */
import { spawn } from "node:child_process";
import { access, lstat, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { parse, type TomlTable, type TomlValue } from "smol-toml";
import {
  autobuildKeySchema,
  PERSONAL_CONFIG,
  SHARED_CONFIG,
} from "../autobuild/schema.js";
import { verifyStepNames } from "../autobuild/wiring.js";

export type GateCommandClass = {
  resolves: "idiom-cli" | "wrapper";
  /** The command runs `check --gate` (for a wrapper: it passes them on). */
  runsGate: boolean;
  /** A wrapper's script, or its first word. */
  label?: string | undefined;
};

export type GateWiringSource = GateCommandClass & {
  source: "autobuild" | "github-action";
  /** The Autobuild config, or the workflow file. */
  path: string;
  /** Verbatim: the wired command, or the workflow's `uses:` line. */
  command: string;
  /** Autobuild: `idiom-check` is in `[verify].steps`. */
  listed?: boolean | undefined;
  /** Autobuild: `[verify.idiom-check]` is defined. */
  step?: boolean | undefined;
  /** Autobuild: `[verify.idiom-check].kind` and `.skill`. */
  stepKind?: string | undefined;
  skill?: string | undefined;
  /** Set when the command is a `[verify].commands` entry (Autobuild 2). */
  schema?: "2.x" | undefined;
};

export type GateWiring = {
  /** The directory holding the Autobuild config (or .git): where commands run. */
  root: string;
  /** An Autobuild 2 config: its path, wired or not. */
  autobuild2?: { path: string } | undefined;
  sources: GateWiringSource[];
  problems: string[];
};

export type WrapperProbe = {
  /** The probe actually run. */
  command: string;
  outcome: "accepts" | "refuses" | "timeout" | "error";
  exitCode?: number | undefined;
  /** The first non-empty line of stderr (else stdout), exactly. */
  message?: string | undefined;
  /** Its output, capped. */
  output?: string | undefined;
  ms: number;
};

const OUTPUT_LIMIT = 4096;
const WORKFLOW_READ_LIMIT = 256 * 1024;
export const WRAPPER_PROBE_TIMEOUT_MS = 60_000;

function isTable(value: TomlValue | undefined): value is TomlTable {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const tokens = (command: string) => command.trim().split(/\s+/).filter(Boolean);
const IDIOM_PACKAGE = /^@mattskilly\/idiom(@\S+)?$/;
const isIdiomName = (word: string | undefined) =>
  word === "idiom" || (word !== undefined && IDIOM_PACKAGE.test(word));

/** Words after any leading `KEY=value` assignments (and `env`). */
function program(words: string[]): string[] {
  let index = 0;
  if (words[index] === "env") index += 1;
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index] ?? "")) index += 1;
  return words.slice(index);
}

/** The arguments after the Idiom executable, or undefined when not the CLI. */
function idiomArguments(words: string[]): string[] | undefined {
  const [first, ...rest] = words;
  if (first === undefined) return undefined;
  if (isIdiomName(first) || /(^|\/)node_modules\/\.bin\/idiom$/.test(first))
    return rest;
  const runner = (args: string[]) => {
    const index = args.findIndex((word) => !word.startsWith("-"));
    if (index === -1) return undefined;
    const name = args[index] === "--" ? args[index + 1] : args[index];
    const offset = args[index] === "--" ? index + 2 : index + 1;
    return isIdiomName(name) ? args.slice(offset) : undefined;
  };
  if (first === "npx" || first === "bunx") return runner(rest);
  if (
    (first === "pnpm" || first === "yarn" || first === "npm") &&
    ["exec", "dlx"].includes(rest[0] ?? "")
  )
    return runner(rest.slice(1));
  if ((first === "pnpm" || first === "yarn") && isIdiomName(rest[0]))
    return rest.slice(1);
  if (first === "bun" && rest[0] === "x") return runner(rest.slice(1));
  if (first === "node") {
    const script = rest.find((word) => !word.startsWith("-"));
    if (
      script !== undefined &&
      (/(^|\/)build\/cli\.js$/.test(script) ||
        script.includes("node_modules/@mattskilly/idiom/"))
    )
      return rest.slice(rest.indexOf(script) + 1);
  }
  return undefined;
}

const passesGate = (args: string[]) =>
  args.includes("check") && args.includes("--gate");

/** Whether a wired gate command runs the Idiom CLI, and whether it runs the gate. */
export function classifyGateCommand(command: string): GateCommandClass {
  const words = program(tokens(command));
  const args = idiomArguments(words);
  if (args !== undefined)
    return { resolves: "idiom-cli", runsGate: passesGate(args) };
  const label =
    words.find(
      (word) => word.includes("/") || /\.(m?ts|[mc]?js|sh)$/.test(word),
    ) ?? words[0];
  return { resolves: "wrapper", runsGate: passesGate(words), label };
}

/**
 * The commands `ab verify` runs, and the one that runs the gate, if any.
 * `commands` wins over the single `command` form, as in Autobuild. Throws on a
 * shape Autobuild 2 does not read.
 */
export function readAutobuild2Gate(document: TomlTable): {
  entries: string[];
  /** The commands come from `[verify].command`. */
  single: boolean;
  gate?: string;
} {
  const { verify } = document;
  if (verify !== undefined && !isTable(verify))
    throw new Error("[verify] is not a table");
  const { commands, command } = verify ?? {};
  let entries: string[] = [];
  if (commands !== undefined) {
    if (
      !Array.isArray(commands) ||
      !commands.every((entry): entry is string => typeof entry === "string")
    )
      throw new Error("[verify].commands is not a list of shell commands");
    entries = commands;
  } else if (command !== undefined) {
    if (typeof command !== "string")
      throw new Error("[verify].command is not a shell command");
    entries = [command];
  }
  const gate = entries.find((entry) => classifyGateCommand(entry).runsGate);
  return {
    entries,
    single: commands === undefined && command !== undefined,
    ...(gate === undefined ? {} : { gate }),
  };
}

/** The wired command, asked for the gate's plan only. */
export function wrapperProbeCommand(command: string): string {
  const trimmed = command.trim();
  const words = tokens(trimmed);
  if (!words.includes("check")) return `${trimmed} check --gate --plan-only`;
  return `${trimmed}${words.includes("--gate") ? "" : " --gate"} --plan-only`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** The nearest ancestor holding an Autobuild config or .git; else the start. */
export async function gateRoot(start: string): Promise<string> {
  let current = start;
  while (true) {
    if (
      (await exists(join(current, SHARED_CONFIG))) ||
      (await exists(join(current, PERSONAL_CONFIG))) ||
      (await exists(join(current, ".git")))
    )
      return current;
    const parent = dirname(current);
    if (parent === current) return start;
    current = parent;
  }
}

const firstLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0];

function autobuild2Source(text: string, path: string) {
  const autobuild2 = { path };
  let document: TomlTable;
  try {
    document = parse(text);
  } catch (error) {
    return {
      autobuild2,
      problem: `${path} does not parse: ${firstLine(error)}`,
    };
  }
  try {
    const { gate } = readAutobuild2Gate(document);
    if (gate === undefined) return { autobuild2 };
    return {
      autobuild2,
      source: {
        source: "autobuild" as const,
        path,
        command: gate,
        ...classifyGateCommand(gate),
        schema: "2.x" as const,
      },
    };
  } catch (error) {
    return { autobuild2, problem: `${path}: ${firstLine(error)}` };
  }
}

async function autobuildSource(root: string): Promise<{
  source?: GateWiringSource;
  problem?: string;
  autobuild2?: { path: string };
}> {
  const read = (path: string) =>
    readFile(join(root, path), "utf8").catch(() => undefined);
  const shared = await read(SHARED_CONFIG);
  const text = shared ?? (await read(PERSONAL_CONFIG));
  if (text === undefined) return {};
  // Decided by location and keys: this path starts no version probe.
  if (shared === undefined || autobuildKeySchema(text) === "2.x")
    return autobuild2Source(
      text,
      shared === undefined ? PERSONAL_CONFIG : SHARED_CONFIG,
    );
  let document: TomlTable;
  try {
    document = parse(text);
  } catch (error) {
    return { problem: `autobuild.toml does not parse: ${firstLine(error)}` };
  }
  const commands = isTable(document.commands) ? document.commands : undefined;
  const verify = isTable(document.verify) ? document.verify : undefined;
  const step = isTable(verify?.["idiom-check"])
    ? (verify["idiom-check"] as TomlTable)
    : undefined;
  const listed =
    verifyStepNames(verify?.steps)?.includes("idiom-check") === true;
  // A check step names a [commands] key; the idiom-verify agent step runs
  // [commands].idiom-check itself.
  const named = typeof step?.command === "string" ? step.command : undefined;
  const command =
    named !== undefined && typeof commands?.[named] === "string"
      ? (commands[named] as string)
      : typeof commands?.["idiom-check"] === "string"
        ? (commands["idiom-check"] as string)
        : named;
  if (command === undefined && step === undefined && !listed) return {};
  if (command === undefined)
    return {
      problem:
        "autobuild.toml has an idiom-check step but no [commands].idiom-check command",
    };
  return {
    source: {
      source: "autobuild",
      path: "autobuild.toml",
      command,
      ...classifyGateCommand(command),
      listed,
      step: step !== undefined,
      ...(typeof step?.kind === "string" ? { stepKind: step.kind } : {}),
      ...(typeof step?.skill === "string" ? { skill: step.skill } : {}),
    },
  };
}

async function actionSources(root: string): Promise<GateWiringSource[]> {
  const directory = ".github/workflows";
  let names: string[];
  try {
    names = (await readdir(join(root, directory)))
      .filter((name) => /\.ya?ml$/.test(name))
      .sort();
  } catch {
    return [];
  }
  const sources: GateWiringSource[] = [];
  for (const name of names) {
    const path = `${directory}/${name}`;
    try {
      const stat = await lstat(join(root, path));
      if (!stat.isFile() || stat.size > WORKFLOW_READ_LIMIT) continue;
      const text = await readFile(join(root, path), "utf8");
      const line = text
        .split("\n")
        .find((entry) => /\buses:\s*["']?mattskilly\/idiom@/.test(entry));
      if (line === undefined) continue;
      // The Action runs `idiom check --gate` itself.
      sources.push({
        source: "github-action",
        path,
        command: line.trim().replace(/^-\s*/, ""),
        resolves: "idiom-cli",
        runsGate: true,
      });
    } catch {
      /* An unreadable workflow is not wiring. */
    }
  }
  return sources;
}

/** Every place the build gate is wired, from the repository root. */
export async function readGateWiring(start: string): Promise<GateWiring> {
  const root = await gateRoot(start);
  const autobuild = await autobuildSource(root);
  return {
    root,
    ...(autobuild.autobuild2 === undefined
      ? {}
      : { autobuild2: autobuild.autobuild2 }),
    sources: [
      ...(autobuild.source === undefined ? [] : [autobuild.source]),
      ...(await actionSources(root)),
    ],
    problems: autobuild.problem === undefined ? [] : [autobuild.problem],
  };
}

const firstNonEmpty = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);

/**
 * Run a wrapper the way Autobuild does (through `sh -c`, from the repository
 * root) asking only for the gate's plan. On timeout only the process group
 * this started is killed.
 */
export function probeWrapper(options: {
  command: string;
  cwd: string;
  timeoutMs?: number | undefined;
  environment?: NodeJS.ProcessEnv | undefined;
}): Promise<WrapperProbe> {
  const command = wrapperProbeCommand(options.command);
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (probe: Omit<WrapperProbe, "command" | "ms">) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ command, ...probe, ms: ms() });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("sh", ["-c", command], {
        cwd: options.cwd,
        env: options.environment ?? process.env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ command, outcome: "error", message: firstLine(error), ms: 0 });
      return;
    }
    const timer = setTimeout(() => {
      if (child.pid !== undefined)
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          /* Already gone. */
        }
      finish({ outcome: "timeout" });
    }, options.timeoutMs ?? WRAPPER_PROBE_TIMEOUT_MS);
    const cap = (text: string, chunk: Buffer) =>
      text.length >= OUTPUT_LIMIT
        ? text
        : (text + chunk.toString("utf8")).slice(0, OUTPUT_LIMIT);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = cap(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = cap(stderr, chunk);
    });
    child.on("error", (error) =>
      finish({ outcome: "error", message: firstLine(error) }),
    );
    child.on("close", (code, signal) => {
      const exitCode = code ?? (signal ? 1 : 0);
      if (exitCode === 0) {
        finish({ outcome: "accepts", exitCode });
        return;
      }
      const output = stderr.trim() ? stderr : stdout;
      const message = firstNonEmpty(output);
      finish({
        outcome: "refuses",
        exitCode,
        ...(message === undefined ? {} : { message }),
        ...(output.trim() ? { output: output.trimEnd() } : {}),
      });
    });
  });
}
