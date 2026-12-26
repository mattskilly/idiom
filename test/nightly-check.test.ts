import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { baselineRecordCommand } from "../src/commands/baseline.js";
import { checkWithReview } from "../src/commands/check.js";
import { nightlyCommand, renderNightly } from "../src/commands/nightly.js";
import { digestFlow } from "../src/digest/build.js";
import { parseFindingBlocks } from "../src/verify/spec.js";
import {
  baselineProject,
  commit,
  missing,
  storedBaselineRun,
} from "./baseline-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("nightly runs the real since-baseline check, files its new finding through ab, and still files when another flow has no baseline", async () => {
  const { project } = await baselineProject();
  directories.push(project);
  await writeFile(join(project, "autobuild.toml"), "[commands]\n");
  await writeFile(
    join(project, ".idiom/flows/booking.json"),
    JSON.stringify({
      id: "booking",
      title: "Booking",
      intent: [],
      setup: [],
      states: [
        {
          id: "editor",
          description: "Editor",
          url: "/",
          expect: { selectorPresent: ["#required"] },
        },
      ],
    }),
  );
  const sha = await commit(project, "flows");
  await storedBaselineRun(project, "initial", sha);
  await baselineRecordCommand({ project, flow: "studio", from: "initial" });
  await commit(project, "baseline");
  await storedBaselineRun(project, "later", sha, [{ mismatches: [missing()] }]);

  const bin = await mkdtemp(join(tmpdir(), "idiom-nightly-ab-"));
  directories.push(bin);
  const log = join(bin, "log.txt");
  await writeFile(log, "");
  await writeFile(
    join(bin, "ab"),
    `#!${process.execPath}
const fs = require("node:fs");
if (process.argv[2] === "--version") { process.stdout.write("ab 1.11.1\\n"); process.exit(0); }
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.AB_LOG, JSON.stringify(argv) + "\\n");
const flag = (name) => argv[argv.indexOf(name) + 1];
if (argv[1] === "states" && process.env.AB_STATES_FAIL) { process.stderr.write(process.env.AB_STATES_FAIL); process.exit(1); }
else if (argv[1] === "states") process.stdout.write(JSON.stringify([{ name: "triage", roles: ["create", "triage"], tickets: 0 }]));
else if (argv[1] === "list") process.stdout.write("[]");
else if (argv[1] === "create") {
  if (!fs.existsSync(process.env.AB_LOG + ".body")) fs.writeFileSync(process.env.AB_LOG + ".body", fs.readFileSync(flag("--body"), "utf8"));
  process.stdout.write(JSON.stringify({ revision: "1", ref: { source: "file", id: "file-1", title: argv[2] }, title: argv[2], body: "", state: flag("--state"), resolved: false, labels: flag("--labels").split(",") }));
} else process.exit(2);
`,
  );
  await chmod(join(bin, "ab"), 0o755);
  const result = await nightlyCommand({
    project,
    cwd: project,
    dependencies: {
      environment: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        AB_LOG: log,
      },
      check: (options) => checkWithReview({ ...options, from: "later" }),
    },
  });
  expect(result.flows).toEqual([
    expect.objectContaining({
      flow: "booking",
      status: "failed",
      error: expect.objectContaining({ cause: "baseline-missing" }),
    }),
    expect.objectContaining({
      flow: "studio",
      status: "checked",
      newFindings: 1,
    }),
  ]);
  expect(result.unchecked).toEqual([
    {
      flow: "booking",
      cause: "baseline-missing",
      detail: expect.stringContaining('no recorded baseline for "booking"'),
    },
  ]);
  const rendered = renderNightly(result).split("\n");
  expect(rendered[0]).toMatch(
    /^not checked: booking \(baseline-missing: no recorded baseline for "booking" /,
  );
  expect(rendered[1]).toBe("studio: 1 new finding(s)");
  expect(result.outcomes).toEqual([
    expect.objectContaining({
      kind: "created",
      ticket: "file-1",
      state: "triage",
    }),
  ]);
  const calls = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
  // The finding files first; then the two setup breaks, one ticket each:
  // booking has no baseline, and studio's expectation no longer matches.
  // Conditions reuse the resolved triage state: one `states` call.
  expect(result.filing).toEqual({ status: "filed" });
  expect(calls.map((argv) => argv[1])).toEqual([
    "states",
    "list",
    "create",
    "list",
    "create",
    "create",
  ]);
  expect(result.conditions.map((condition) => condition.key)).toEqual([
    "baseline:booking",
    expect.stringMatching(/^expectation:studio\//),
  ]);
  expect(result.conditionOutcomes.map((outcome) => outcome.kind)).toEqual([
    "created",
    "created",
  ]);
  const body = await readFile(`${log}.body`, "utf8");
  const embedded = parseFindingBlocks(body);
  expect(embedded).toHaveLength(1);
  expect(embedded[0]?.flow).toBe("studio");
  expect(body).toContain("Done when `idiom check studio --since-baseline`");
  // A stored --from run carries no run record, so it digests as partial.
  expect(result.digest).toEqual([]);
  const digest = digestFlow("studio", [
    {
      version: 1,
      flow: "studio",
      runId: "nightly-run",
      completedAt: "2026-12-01T00:00:00Z",
      commit: "abc123",
      dirty: false,
      configHash: "hash",
      scope: "full",
      reportPath: ".idiom/reports/nightly-run/report.md",
      coverage: { selected: 1, captured: ["ready/mobile"], problems: [] },
      occurrences: [
        {
          id: "finding-1",
          fingerprint: "fingerprint",
          where: "ready/mobile",
          state: "ready",
          viewport: "mobile",
          category: "target-size",
          severity: "major",
          problem: "The target is small.",
          disposition: "open",
          score: 1,
          impactReasons: [],
        },
      ],
    },
  ]);
  expect(renderNightly({ ...result, digest: [digest] })).toContain(
    "Review findings next to the evidence: idiom report --review nightly-run",
  );

  // A tracker that cannot discover states: the same checks, the same
  // unchecked entries and digest, and proposals instead of tickets.
  await writeFile(log, "");
  const fallback = await nightlyCommand({
    project,
    cwd: project,
    dependencies: {
      environment: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        AB_LOG: log,
        AB_STATES_FAIL: 'ticket source "jira" does not support state discovery',
      },
      check: (options) => checkWithReview({ ...options, from: "later" }),
    },
  });
  expect(fallback.filing).toEqual({
    status: "fallback",
    reason: expect.stringContaining("does not support state discovery"),
  });
  expect(fallback.flows.map((flow) => flow.status)).toEqual(
    result.flows.map((flow) => flow.status),
  );
  expect(fallback.unchecked).toEqual(result.unchecked);
  expect(fallback.digest).toEqual(result.digest);
  expect(fallback.outcomes.map((outcome) => outcome.kind)).toEqual(["created"]);
  const fallbackLines = renderNightly(fallback).split("\n");
  expect(fallbackLines[0]).toMatch(/^filing: autobuild tracker unusable \(/);
  expect(fallbackLines[1]).toMatch(
    /^not checked: booking \(baseline-missing: /,
  );
  expect(
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as string[])[1]),
  ).toEqual(["states"]);
}, 60_000);
