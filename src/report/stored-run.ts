import { stat } from "node:fs/promises";
import { resolveStoredRun } from "../review/artifacts.js";
import type { GitTopology } from "../verify/baseline.js";
import { type KeptRun, keptRunFor } from "./kept-runs.js";

export type StoredRun = {
  runId: string;
  runDirectory: string;
  /** Set when the run is one kept from a build worktree. */
  kept?: KeptRun | undefined;
};

/**
 * A stored run by id: this checkout's own `.idiom/reports/<runId>` when it
 * exists, else a run kept from a build worktree, else the own path (so a
 * caller's "missing run" error reads as before). Validates the id exactly as
 * `resolveStoredRun` does. `verify --against` does not use this: importing
 * `kept-runs.ts` from `verify/baseline.ts` is an import cycle, so it reads
 * the leaf `findKeptRun` itself.
 */
export async function resolveRun(
  projectDirectory: string,
  runId: string,
  options?: { gitTopology?: GitTopology | undefined },
): Promise<StoredRun> {
  const own = resolveStoredRun(projectDirectory, runId);
  const isDirectory = await stat(own).then(
    (info) => info.isDirectory(),
    () => false,
  );
  if (isDirectory) return { runId, runDirectory: own };
  const kept = await keptRunFor(projectDirectory, runId, options?.gitTopology);
  if (kept !== undefined)
    return { runId, runDirectory: kept.runDirectory, kept };
  return { runId, runDirectory: own };
}
