import { runSteer, type SteerDependencies } from "../steer/run.js";
import type { SteerVerb } from "../steer/types.js";

export async function steerCommand(options: {
  verb: SteerVerb;
  target?: string | undefined;
  flow?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  dependencies?: SteerDependencies | undefined;
}) {
  return runSteer(options);
}
