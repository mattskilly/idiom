import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { checkCommand } from "../src/commands/check.js";
import { runCompare } from "../src/compare/run.js";
import { runReview } from "../src/review/run.js";
import { keepInPlace } from "./kept-run-support.js";
import { storedRun, studioProject } from "./stored-run-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const prints = (findings: Array<{ fingerprint?: string | undefined }>) =>
  findings.map((finding) => finding.fingerprint).sort();

test("review/check --from, --baseline and compare read a kept run as they read a local one", async () => {
  const { project, commit } = await studioProject(directories);
  await storedRun(project, "run-a", commit, [
    { state: "editor", html: "before.html" },
  ]);
  await storedRun(project, "run-b", commit, [
    { state: "editor", html: "after.html" },
  ]);
  const flow = "studio-lab";
  const reports = join(project, ".idiom", "reports");
  const compare = (out: string) =>
    runCompare({
      flow,
      from: "run-b",
      against: "run-a",
      project,
      out: join(reports, out),
    });
  const checked = (from: string, baseline?: string) =>
    checkCommand({
      project,
      flow,
      from,
      ...(baseline === undefined ? { all: true } : { baseline }),
    });

  const localA = await checked("run-a");
  const localCompare = await compare("local");
  const localBaseline = await checked("run-b", "run-a");
  const localFindings = await readFile(
    join(reports, "run-a", "findings.json"),
    "utf8",
  );

  expect(localA.findings.length).toBeGreaterThan(0);
  expect(localCompare.newFindings.length).toBeGreaterThan(0);
  const keptA = await keepInPlace(project, "run-a");
  const keptCompare = await compare("kept");
  expect(prints(keptCompare.newFindings)).toEqual(
    prints(localCompare.newFindings),
  );
  expect(prints(keptCompare.fixedFindings)).toEqual(
    prints(localCompare.fixedFindings),
  );
  const keptBaseline = await checked("run-b", "run-a");
  expect(prints(keptBaseline.findings)).toEqual(prints(localBaseline.findings));

  // Re-reviewed in place: the kept copy is the one written.
  const keptCheck = await checked("run-a");
  expect(prints(keptCheck.findings)).toEqual(prints(localA.findings));
  const reviewed = await runReview({
    project,
    flow,
    from: "run-a",
    deterministicOnly: true,
  });
  expect(reviewed.findingsPath).toBe(join(keptA, "findings.json"));
  expect(await readFile(reviewed.findingsPath, "utf8")).toBe(localFindings);
}, 120_000);
