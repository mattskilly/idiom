/**
 * A bare `idiom` and the idiom_next MCP tool: read the project's state and
 * recommend the next two or three commands. One entry point, so the CLI's
 * JSON and the tool's structuredContent are the same object.
 */
import { type Recommendation, recommend } from "./recommend.js";
import {
  collectSignals,
  type NextDependencies,
  type NextSignals,
} from "./signals.js";

export type { Recommendation } from "./recommend.js";
export type { NextDependencies, NextSignals } from "./signals.js";

export type NextReport = {
  recommendations: Recommendation[];
  signals: NextSignals;
};

export async function nextSteps(options: {
  project?: string | undefined;
  cwd: string;
  dependencies?: NextDependencies | undefined;
}): Promise<NextReport> {
  const signals = await collectSignals(options);
  return { recommendations: recommend(signals), signals };
}

/**
 * Whether argv (after the node and script entries) is a bare run: only
 * `--json`, `--project <dir>` or `--project=<dir>`, each at most once.
 * Anything else, `--help` and `help` included, is commander's.
 */
export function bareInvocation(
  args: readonly string[],
): { json: boolean; project?: string } | undefined {
  let json = false;
  let project: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--json") {
      if (json) return undefined;
      json = true;
    } else if (arg === "--project") {
      const value = args[index + 1];
      if (project !== undefined || value === undefined || value.startsWith("-"))
        return undefined;
      project = value;
      index += 1;
    } else if (arg.startsWith("--project=")) {
      const value = arg.slice("--project=".length);
      if (project !== undefined || value === "") return undefined;
      project = value;
    } else return undefined;
  }
  return project === undefined ? { json } : { json, project };
}
