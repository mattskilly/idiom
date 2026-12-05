import {
  runTurnEnd,
  type TurnEndDependencies,
  type TurnEndResult,
} from "../agent/turn-end.js";
import { IdiomError } from "../errors.js";

/** `idiom turn-end`: one result for the Stop hook; never throws once the session is valid. */
export async function turnEndCommand(options: {
  session: string;
  project?: string | undefined;
  cwd?: string | undefined;
  dependencies?: TurnEndDependencies | undefined;
}): Promise<TurnEndResult> {
  if (options.session.length < 1 || options.session.length > 256)
    throw new IdiomError("--session must be 1 to 256 characters");
  return runTurnEnd(
    {
      cwd: options.cwd ?? process.cwd(),
      project: options.project,
      session: options.session,
    },
    options.dependencies,
  );
}

/** Without --json: the block reason, else the status line. */
export function renderTurnEnd(result: TurnEndResult): string | undefined {
  if (result.status === "idle") return undefined;
  if (result.status === "reminder")
    return result.line || "idiom: turn-end check is off for this project";
  return result.reason ?? result.line;
}
