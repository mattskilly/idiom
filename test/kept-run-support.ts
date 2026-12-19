import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Move a project's own run into its kept-runs root as a build would leave it:
 * `.idiom/reports/.builds/<id>/<id>` beside a valid `build.json`. A project
 * with no primary checkout reads its own `.builds`. Returns the kept copy.
 */
export async function keepInPlace(
  project: string,
  runId: string,
): Promise<string> {
  const reports = join(project, ".idiom", "reports");
  const container = join(reports, ".builds", runId);
  const copy = join(container, runId);
  await mkdir(container, { recursive: true });
  await rename(join(reports, runId), copy);
  // A kept run is readable only with a report.
  await writeFile(join(copy, "report.html"), "<!doctype html>", {
    flag: "a",
  });
  await writeFile(
    join(container, "build.json"),
    `${JSON.stringify({
      version: 1,
      runId,
      commit: "abc123",
      worktree: project,
      keptAt: new Date().toISOString(),
    })}\n`,
  );
  return copy;
}
