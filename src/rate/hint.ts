import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runNamesNewestFirst } from "../maintainer-report/collect.js";
import {
  findOptionalProjectDirectory,
  resolveProjectArgument,
} from "../project.js";
import { personAtTerminal } from "./person.js";

/** Commands after which a person is offered `idiom rate`. */
const HINT_COMMANDS = new Set(["quick", "check", "review"]);
const RUNS_LOOKED_AT = 20;

export type RateHintDependencies = {
  stdinIsTTY?: boolean | undefined;
  stderrIsTTY?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  now?: (() => number) | undefined;
};

export type RateHint = {
  start(
    command: string,
    options: {
      json: boolean;
      project?: string | undefined;
      out?: string | undefined;
    },
  ): void;
  /** At most one stderr line; never throws. */
  finish(write: (message: string) => void): Promise<void>;
};

async function startedAt(directory: string): Promise<number> {
  try {
    const raw = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
    const recorded =
      typeof raw?.startedAt === "string" ? Date.parse(raw.startedAt) : NaN;
    if (Number.isFinite(recorded)) return recorded;
  } catch {}
  try {
    return (await stat(join(directory, "findings.json"))).mtimeMs;
  } catch {
    return -Infinity;
  }
}

async function hasFindings(directory: string): Promise<boolean> {
  try {
    const items = JSON.parse(
      await readFile(join(directory, "findings.json"), "utf8"),
    );
    return Array.isArray(items) && items.length > 0;
  } catch {
    return false;
  }
}

/** Whether a run this process stored, at or after `since`, has findings. */
async function storedFindings(
  directories: readonly string[],
  since: number,
): Promise<boolean> {
  for (const directory of directories) {
    if ((await startedAt(directory)) < since) continue;
    if (await hasFindings(directory)) return true;
  }
  return false;
}

/**
 * The one-line `idiom rate` suggestion after an interactive quick, check or
 * review that stored findings. Silent under --json, without terminals, in CI
 * and for agents; MCP never reaches it.
 */
export function createRateHint(
  options: { cwd?: string | undefined } & RateHintDependencies = {},
): RateHint {
  let session:
    | {
        command: string;
        since: number;
        project?: string | undefined;
        out?: string | undefined;
      }
    | undefined;
  const now = options.now ?? Date.now;
  const cwd = resolve(options.cwd ?? process.cwd());
  return {
    start(command, startOptions) {
      if (!HINT_COMMANDS.has(command) || startOptions.json) return;
      // Run names and startedAt carry millisecond precision; allow a tick.
      session = {
        command,
        since: now() - 1,
        project: startOptions.project,
        out: startOptions.out,
      };
    },
    async finish(write) {
      if (session === undefined) return;
      const { command, since, project, out } = session;
      session = undefined;
      try {
        if (
          (options.stdinIsTTY ?? process.stdin.isTTY === true) !== true ||
          (options.stderrIsTTY ?? process.stderr.isTTY === true) !== true
        )
          return;
        const start = resolveProjectArgument(project, cwd);
        const projectDirectory = await findOptionalProjectDirectory(start);
        const check = await personAtTerminal({
          stdinIsTTY: true,
          env: options.env ?? process.env,
          cwd,
          projectDirectory,
        });
        if (!check.person) return;
        let directories: string[];
        if (command === "quick") {
          if (out !== undefined) directories = [resolve(start, out)];
          else {
            // Quick runs outside a project; `rate` looks in the same place.
            if (projectDirectory !== undefined) return;
            const root = join(start, "idiom-quick-reports");
            directories = (await runNamesNewestFirst(root))
              .slice(0, RUNS_LOOKED_AT)
              .map((name) => join(root, name));
          }
        } else {
          if (projectDirectory === undefined) return;
          const root = join(projectDirectory, ".idiom", "reports");
          directories = (await runNamesNewestFirst(root))
            .slice(0, RUNS_LOOKED_AT)
            .map((name) => join(root, name));
        }
        if (!(await storedFindings(directories, since))) return;
        write(
          `Were these right? Rate them in seconds: idiom rate${command === "quick" && out !== undefined ? ` ${out}` : ""}`,
        );
      } catch {
        // A hint never changes a command's output or exit code.
      }
    },
  };
}
