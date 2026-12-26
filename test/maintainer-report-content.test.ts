import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { collectRun } from "../src/maintainer-report/collect.js";
import { setConsent } from "../src/maintainer-report/consent.js";
import {
  buildReportDocuments,
  PLACEHOLDER_REPORT_ID,
} from "../src/maintainer-report/document.js";
import {
  enqueue,
  readQueue,
  readQueueState,
} from "../src/maintainer-report/queue.js";
import { recordReplaySummary } from "../src/maintainer-report/replay.js";
import { sanitizeStack } from "../src/maintainer-report/stack.js";
import {
  MAINTAINER_REPORT_MAX_BYTES,
  maintainerReportSchema,
  type ReportRun,
} from "../src/schemas/maintainer-report.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function temporary(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

const MARKERS = [
  "MARKER_SRC_7f3",
  "MARKER_URL_7f3",
  "MARKER_SEL_7f3",
  "MARKER_PATH_7f3",
  "MARKER_FLOW_7f3",
  "MARKER_STATE_7f3",
  "MARKER_VP_7f3",
  "MARKER_IMPORT_7f3",
];
const REPLAY_COUNTS = {
  total: 12,
  captured: 9,
  caught: 6,
  missed: 3,
  needsCapability: 3,
};
const RUN_START = "2026-11-28T10:00:00.000Z";

async function writeJson(path: string, value: unknown) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** A project whose every free-text place carries a unique marker. */
async function markedProject() {
  // The absolute project path itself carries a marker.
  const root = await temporary("idiom-MARKER_PATH_7f3-");
  await initProject({ project: root, yes: true, write: () => {} });
  await writeFile(
    join(root, "MARKER_SRC_7f3.tsx"),
    "export const MARKER_SRC_7f3 = 'http://MARKER_URL_7f3.test';\n",
  );
  const runDirectory = join(
    root,
    ".idiom",
    "reports",
    "2026-11-28T10-00-00-000Z-MARKER_FLOW_7f3",
  );
  await writeJson(join(runDirectory, "run.json"), {
    version: 1,
    runId: "2026-11-28T10-00-00-000Z-MARKER_FLOW_7f3",
    startedAt: RUN_START,
    flow: "MARKER_FLOW_7f3",
    server: { readyUrl: "http://MARKER_URL_7f3.test/ready" },
    source: { commit: "MARKER_SRC_7f3", dirty: false },
    declared: [{ state: "MARKER_STATE_7f3", viewport: "MARKER_VP_7f3" }],
    selected: [
      { state: "MARKER_STATE_7f3", viewport: "MARKER_VP_7f3" },
      { state: "MARKER_STATE_7f3-2", viewport: "MARKER_VP_7f3" },
    ],
    viewports: [{ name: "MARKER_VP_7f3", width: 1280, height: 800 }],
    probe: {
      policy: "once-per-state",
      fallback: false,
      intended: [{ state: "MARKER_STATE_7f3", viewport: "MARKER_VP_7f3" }],
      executed: [],
    },
    timings: {
      build: { status: "measured", ms: 100 },
      start: { status: "measured", ms: 200 },
      tuples: [],
      probe: { status: "measured", ms: 300 },
      checks: { status: "measured", ms: 50 },
    },
  });
  const finding = {
    id: "finding-1",
    fingerprint: "fp-1",
    flow: "MARKER_FLOW_7f3",
    state: "MARKER_STATE_7f3",
    viewport: "MARKER_VP_7f3",
    rule: "idiom:contrast",
    severity: "major",
    selector: ".MARKER_SEL_7f3",
    where: "MARKER_STATE_7f3/MARKER_VP_7f3",
    problem: "MARKER_SRC_7f3 at http://MARKER_URL_7f3.test",
    evidence: { screenshots: ["MARKER_PATH_7f3.png"] },
  };
  await writeJson(join(runDirectory, "findings.json"), [
    finding,
    {
      id: "finding-2",
      fingerprint: "fp-2",
      severity: "minor",
      category: "critique",
      explanation: "MARKER_SEL_7f3 looks off",
    },
    {
      id: "finding-3",
      fingerprint: "fp-3",
      rule: ".MARKER_SEL_7f3 > span",
      severity: "minor",
    },
  ]);
  await writeJson(join(runDirectory, "baseline-comparison.json"), {
    findings: [
      {
        rule: "idiom:contrast",
        severity: "major",
        selector: ".MARKER_SEL_7f3",
      },
    ],
  });
  await writeFile(
    join(root, ".idiom", "decisions.jsonl"),
    `${JSON.stringify({
      at: "2026-11-28T11:00:00.000Z",
      commit: "MARKER_SRC_7f3",
      findingId: "finding-1",
      fingerprint: "fp-1",
      decision: "accept",
      reason: "MARKER_URL_7f3 is fine",
    })}\n`,
  );
  const rating = (
    fingerprint: string,
    rule: string | undefined,
    answer: string,
  ) =>
    JSON.stringify({
      version: 1,
      finding: { id: `MARKER_SEL_7f3-${fingerprint}`, fingerprint },
      ...(rule === undefined ? {} : { rule }),
      runId: "2026-11-28T10-00-00-000Z-MARKER_FLOW_7f3",
      answer,
      at: "2026-11-28T11:30:00.000Z",
      rater: "person",
    });
  await writeFile(
    join(root, ".idiom", "ratings.jsonl"),
    `${[
      rating("fp-1", "idiom:contrast", "real"),
      rating("fp-2", undefined, "wrong"),
      rating("fp-3", ".MARKER_SEL_7f3 > span", "unsure"),
      rating("fp-4", "MARKER_STATE_7f3 rule", "real"),
    ].join("\n")}\n`,
  );
  await writeJson(join(root, ".idiom", "reports", "conditions.json"), {
    version: 1,
    conditions: [
      {
        key: "app-start:MARKER_FLOW_7f3",
        cause: "app-start",
        flows: ["MARKER_FLOW_7f3"],
        line: "http://MARKER_URL_7f3.test did not start",
        mode: "gate",
        firstSeen: "2026-11-27T10:00:00.000Z",
        lastSeen: "2026-11-28T10:00:00.000Z",
        runs: 3,
      },
    ],
  });
  await writeFile(
    join(root, ".idiom", "learned.jsonl"),
    `${JSON.stringify({
      version: 1,
      id: "learned-1",
      recordedAt: "2026-11-28T09:00:00.000Z",
      flow: "MARKER_FLOW_7f3",
      state: "MARKER_STATE_7f3",
      observation: "The save   button sits too close to the cancel link",
      kind: "observation",
      target: {
        file: "MARKER_SRC_7f3.tsx",
        selector: ".MARKER_SEL_7f3",
      },
      entry: {},
      silence: {
        reason: "within-tolerance",
        detail: "MARKER_PATH_7f3 .MARKER_SEL_7f3 measured 3px",
      },
    })}\n`,
  );
  await setConsent(root, true);
  const queue = join(await temporary("idiom-report-content-queue-"), "r");
  const collected = await collectRun({
    projectDirectory: root,
    facts: { command: "check", mode: "gate" },
    exitCode: 0,
    startedAt: Date.parse("2026-11-28T09:59:00.000Z"),
    endedAt: Date.parse("2026-11-28T10:01:00.000Z"),
    hostLoad: 0.42,
  });
  await enqueue(queue, { kind: "run", run: collected });
  await recordReplaySummary(queue, {
    name: "MARKER_IMPORT_7f3",
    at: "2026-11-28T11:00:00.000Z",
    idiomVersion: "0.0.0-test",
    ...REPLAY_COUNTS,
  });
  return { root, queue, collected };
}

/** Every key in `value` is a key the schema declares, all the way down. */
function unknownKeys(value: unknown, schema: z.ZodType, path = ""): string[] {
  let inner: z.ZodType = schema;
  while (inner instanceof z.ZodOptional || inner instanceof z.ZodNullable)
    inner = inner.unwrap() as z.ZodType;
  if (value === null || value === undefined) return [];
  if (inner instanceof z.ZodArray && Array.isArray(value))
    return value.flatMap((item, index) =>
      unknownKeys(item, inner.element as z.ZodType, `${path}[${index}]`),
    );
  if (inner instanceof z.ZodObject && typeof value === "object") {
    const shape = inner.shape as Record<string, z.ZodType>;
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, child]) =>
        shape[key] === undefined
          ? [`${path}.${key}`]
          : unknownKeys(child, shape[key], `${path}.${key}`),
    );
  }
  return [];
}

test("the report carries counts and rule ids, never project text, URLs, selectors or paths", async () => {
  const { root, queue, collected } = await markedProject();
  expect(collected).toMatchObject({
    command: "check",
    mode: "gate",
    verdict: "passed",
    states: 2,
    viewports: 1,
    probe: { intended: 1, executed: 0 },
    phases: { build: 100, start: 200, probe: 300, checks: 50 },
  });
  expect(collected.findings).toEqual([
    { rule: "critique", severity: "minor", count: 1, newVsBaseline: 0 },
    { rule: "idiom:contrast", severity: "major", count: 1, newVsBaseline: 1 },
    { rule: "other", severity: "minor", count: 1, newVsBaseline: 0 },
  ]);

  const { documents } = await buildReportDocuments({
    projectDirectory: root,
    id: "6f1d5c1e-6a9b-4c7e-9d2a-0b1c2d3e4f50",
    entries: await readQueue(queue),
    state: {},
    now: Date.parse("2026-11-28T12:00:00.000Z"),
    queueDirectory: queue,
  });
  const document = documents[0]?.report;
  expect(document).toBeDefined();
  // Replay counts and dates only: never the import's name.
  expect(document?.replay).toEqual([
    {
      at: "2026-11-28T11:00:00.000Z",
      idiomVersion: "0.0.0-test",
      ...REPLAY_COUNTS,
    },
  ]);
  expect(document?.decisions).toEqual([
    { rule: "idiom:contrast", accepted: 1, rejected: 0 },
  ]);
  expect(document?.version).toBe(3);
  // Rating totals only: non-slug rules merge into other, rule-less into critique.
  expect(document?.ratings).toEqual([
    { rule: "critique", real: 0, wrong: 1, unsure: 0 },
    { rule: "idiom:contrast", real: 1, wrong: 0, unsure: 0 },
    { rule: "other", real: 1, wrong: 0, unsure: 1 },
  ]);
  expect(document?.conditions).toEqual([{ cause: "app-start", runs: 3 }]);
  expect(document?.misses).toEqual([
    {
      observation: "The save button sits too close to the cancel link",
      silence: "within-tolerance",
      ...(document?.misses?.[0]?.coveringRule === undefined
        ? {}
        : { coveringRule: document.misses[0].coveringRule }),
    },
  ]);

  let stdout = "";
  let stderr = "";
  const fetch = vi.fn();
  const code = await run(
    ["node", "idiom", "report", "--show", "--project", root],
    {
      stdout: (message) => {
        stdout += message;
      },
      stderr: (message) => {
        stderr += message;
      },
      maintainerReport: { env: {}, fetch, queueDirectory: queue },
    },
  );
  expect(code).toBe(0);
  expect(stderr).toBe("");
  const shown = JSON.parse(stdout);
  expect(shown.runs).toHaveLength(1);
  expect(shown.ratings).toEqual(document?.ratings);
  expect(shown.replay).toEqual(document?.replay);
  for (const secret of ["fp-1", "2026-11-28T10-00-00-000Z"])
    expect(JSON.stringify(shown.ratings)).not.toContain(secret);
  for (const text of [stdout, JSON.stringify(document)])
    for (const marker of MARKERS) expect(text).not.toContain(marker);
  expect(stdout).not.toContain(root);
  expect(maintainerReportSchema.parse(shown)).toEqual(shown);
  expect(unknownKeys(shown, maintainerReportSchema)).toEqual([]);
  // --show changes nothing and calls no one.
  expect(fetch).not.toHaveBeenCalled();
  expect(await readQueueState(queue)).toEqual({});
  expect(await readQueue(queue)).toHaveLength(1);
});

test("--show with reports off prints the placeholder id, no runs, and why", async () => {
  const root = await temporary("idiom-report-show-off-");
  await initProject({ project: root, yes: true, write: () => {} });
  let stdout = "";
  let stderr = "";
  const code = await run(
    ["node", "idiom", "report", "--show", "--project", root],
    {
      stdout: (message) => {
        stdout += message;
      },
      stderr: (message) => {
        stderr += message;
      },
      maintainerReport: { env: {}, queueDirectory: join(root, "q") },
    },
  );
  expect(code).toBe(0);
  const shown = JSON.parse(stdout);
  expect(shown.project.id).toBe(PLACEHOLDER_REPORT_ID);
  expect(shown.runs).toEqual([]);
  expect(shown).not.toHaveProperty("replay");
  expect(stderr).toContain(
    "Reports to the maintainers are off (not asked); nothing is sent. Turn on: idiom report --on",
  );

  // A recorded replay shows even while reports are off.
  const at = "2026-11-28T11:00:00.000Z";
  await recordReplaySummary(join(root, "q"), {
    name: "catalog",
    at,
    idiomVersion: "0.0.0-test",
    ...REPLAY_COUNTS,
  });
  stdout = "";
  await run(["node", "idiom", "report", "--show", "--project", root], {
    stdout: (message) => {
      stdout += message;
    },
    stderr: () => {},
    maintainerReport: { env: {}, queueDirectory: join(root, "q") },
  });
  expect(JSON.parse(stdout).replay).toEqual([
    { at, idiomVersion: "0.0.0-test", ...REPLAY_COUNTS },
  ]);
});

test("unknown keys never survive the schema", () => {
  const parsed = maintainerReportSchema.parse({
    version: 1,
    generatedAt: "2026-11-28T12:00:00.000Z",
    project: { id: "6f1d5c1e-6a9b-4c7e-9d2a-0b1c2d3e4f50", name: "x" },
    client: {
      idiomVersion: "1.0.0",
      interfaceVersion: 1,
      node: "22.12.0",
      os: "darwin",
      cwd: "/Users/x",
    },
    runs: [],
    url: "http://example.test",
  });
  expect(JSON.stringify(parsed)).not.toContain("example.test");
  expect(JSON.stringify(parsed)).not.toContain("/Users/x");
  expect(parsed.project).toEqual({
    id: "6f1d5c1e-6a9b-4c7e-9d2a-0b1c2d3e4f50",
  });
});

test("sanitizeStack keeps only in-package frames, as basenames, and drops the message", () => {
  const root = "/opt/idiom-pkg";
  const error = new TypeError("boom at /Users/x/MARKER_PATH_7f3/app.js");
  error.stack = [
    "TypeError: boom at /Users/x/MARKER_PATH_7f3/app.js",
    "    at runCheck (/opt/idiom-pkg/build/cli.js:10:5)",
    "    at file:///opt/idiom-pkg/build/chunk-ABC.js:20:7",
    "    at node:internal/process/task_queues:95:5",
    "    at userCode (/Users/x/MARKER_PATH_7f3/app.js:1:1)",
    "    at dep (/opt/idiom-pkg/node_modules/zod/index.js:3:3)",
    "    at Object.<anonymous> (file:///Users/x/MARKER_PATH_7f3/other.mjs:4:4)",
  ].join("\n");
  const result = sanitizeStack(error, root);
  expect(result).toEqual({
    errorClass: "TypeError",
    stack: ["at runCheck (cli.js:10:5)", "at <anonymous> (chunk-ABC.js:20:7)"],
  });
});

test("100 entries with many rules pack into several schema-valid documents of at most 32 KiB", async () => {
  const root = await temporary("idiom-report-pack-");
  await initProject({ project: root, yes: true, write: () => {} });
  const run = (index: number): ReportRun => ({
    at: "2026-11-28T10:00:00.000Z",
    command: "nightly",
    mode: "nightly",
    exitCode: 1,
    verdict: "failed",
    wallMs: 1000 + index,
    hostLoad: null,
    findings: Array.from({ length: 60 }, (_, rule) => ({
      rule: `idiom:rule-number-${rule}`,
      severity: "minor" as const,
      count: 3,
      newVsBaseline: null,
    })),
  });
  const entries = Array.from({ length: 100 }, (_, index) => ({
    file: `entry-${String(index).padStart(15, "0")}-abcdef.json`,
    entry: { kind: "run" as const, run: run(index) },
  }));
  const { documents, invalid } = await buildReportDocuments({
    projectDirectory: root,
    id: "6f1d5c1e-6a9b-4c7e-9d2a-0b1c2d3e4f50",
    entries,
    state: {},
    now: Date.parse("2026-11-28T12:00:00.000Z"),
  });
  expect(invalid).toEqual([]);
  expect(documents.length).toBeGreaterThan(1);
  for (const document of documents) {
    expect(
      Buffer.byteLength(JSON.stringify(document.report)),
    ).toBeLessThanOrEqual(MAINTAINER_REPORT_MAX_BYTES);
    expect(maintainerReportSchema.parse(document.report)).toEqual(
      document.report,
    );
  }
  expect(documents.flatMap((document) => document.files)).toHaveLength(100);
});

test("a verify run reports both captures' timings and coverage, and the judged capture's findings", async () => {
  const root = await temporary("idiom-report-verify-");
  await initProject({ project: root, yes: true, write: () => {} });
  const verify = join(
    root,
    ".idiom",
    "reports",
    "verify-2026-11-28T10-00-00-000Z",
  );
  const capture = (state: string, ms: number) => ({
    version: 1,
    startedAt: RUN_START,
    selected: [{ state, viewport: "desktop" }],
    probe: { intended: [{ state, viewport: "desktop" }], executed: [] },
    timings: { build: { status: "measured", ms } },
  });
  await writeJson(join(verify, "current-a", "run.json"), capture("a", 100));
  await writeJson(join(verify, "current-b", "run.json"), capture("b", 50));
  const finding = { rule: "idiom:contrast", severity: "major" };
  await writeJson(join(verify, "current-a", "findings.json"), [finding]);
  await writeJson(join(verify, "current-b", "findings.json"), [finding]);
  const collected = await collectRun({
    projectDirectory: root,
    facts: { command: "verify", mode: "verify" },
    exitCode: 1,
    startedAt: Date.parse("2026-11-28T09:59:00.000Z"),
    endedAt: Date.parse("2026-11-28T10:01:00.000Z"),
    hostLoad: null,
  });
  expect(collected).toMatchObject({
    mode: "verify",
    verdict: "failed",
    phases: { build: 150 },
    states: 2,
    viewports: 1,
    probe: { intended: 2, executed: 0 },
    findings: [
      {
        rule: "idiom:contrast",
        severity: "major",
        count: 1,
        newVsBaseline: null,
      },
    ],
  });
});
