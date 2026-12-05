import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import {
  createBudget,
  readState,
  recordEdit,
  resolveContext,
  snapshot,
  turnEndDue,
} from "../plugins/claude/hooks/lib.mjs";
import {
  beginCheckRecording,
  completeCheckRecording,
} from "../src/agent/check-state.js";
import {
  runTurnEnd,
  type TurnEndDependencies,
  turnEndLine,
  turnEndReason,
} from "../src/agent/turn-end.js";
import { turnEndBlocking } from "../src/agent/turn-end-blocking.js";
import { checksConfigHash } from "../src/baseline/config-hash.js";
import type { SummaryFinding } from "../src/baseline/summary.js";
import { run } from "../src/cli.js";
import type { CheckSummary } from "../src/commands/check.js";
import type {
  ChangedCheckOptions,
  ChangedCheckResult,
} from "../src/commands/check-changed.js";
import { initProject } from "../src/commands/init.js";
import { stampAcknowledgements } from "../src/decisions/acknowledgements.js";
import { appendDecision, readAcknowledgements } from "../src/decisions/log.js";
import { RunFailure } from "../src/errors.js";
import { findingSchema } from "../src/schemas/finding.js";
import { checksConfigSchema } from "../src/schemas/project.js";

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function temporary(prefix = "idiom-turn-end-") {
  const path = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  roots.push(path);
  return path;
}
async function git(root: string, ...args: string[]) {
  return (await exec("git", args, { cwd: root })).stdout;
}
async function commitAll(root: string, message = "fixture") {
  await git(root, "add", ".");
  await git(
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    message,
  );
}
async function write(root: string, path: string, content: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

const READY = "http://127.0.0.1:3999/ready";

/** A project with one two-state flow, committed, with an edited component. */
async function fixture(turnEnd?: Record<string, unknown>) {
  const root = await temporary();
  await initProject({ project: root, yes: true });
  await write(root, ".gitignore", ".idiom/reports/\n.idiom/cache/\n");
  await write(
    root,
    ".idiom/project.json",
    JSON.stringify({
      version: 1,
      app: { name: "Turn end", framework: "nextjs" },
      server: {
        build: "node -e 0",
        start: "node -e 0",
        port: 3999,
        readyUrl: READY,
        env: {},
      },
      viewports: [{ name: "wide", width: 800, height: 600 }],
      colorSchemes: ["light"],
      checks: {
        probe: { enabled: false },
        ...(turnEnd === undefined ? {} : { turnEnd }),
      },
      capture: { settleMs: 0 },
      design: {},
      model: { provider: "anthropic", model: "unused" },
    }),
  );
  await write(
    root,
    ".idiom/flows/site.json",
    JSON.stringify({
      id: "site",
      title: "Site",
      setup: [],
      intent: [],
      states: [0, 1].map((index) => ({
        id: `s${index}`,
        description: `State ${index}`,
        url: `/r${index}`,
        expect: {},
      })),
    }),
  );
  await write(root, "src/components/Card.tsx", "export const Card = 1;");
  await git(root, "init", "-q", "-b", "main");
  await commitAll(root);
  await write(root, "src/components/Card.tsx", "export const Card = 2;");
  return root;
}

const answering = (async () => new Response("ok")) as typeof fetch;
const refusing = (async () => {
  throw new Error("ECONNREFUSED");
}) as typeof fetch;

function finding(overrides: Partial<SummaryFinding> = {}): SummaryFinding {
  return {
    id: "finding-1",
    fingerprint: "fp-1",
    severity: "major",
    category: "contrast",
    rule: "contrast",
    basis: "measured",
    basisDetails: {
      kind: "measured",
      rule: "contrast",
      summary: "Text contrast 2.9:1 against #ffffff; needs 4.5:1",
    },
    where: "s0/wide/light",
    selector: "main > p",
    problem: "Low contrast text",
    fix: ["contrast is at least 4.5:1"],
    ...overrides,
  };
}

type FlowStub = {
  flow?: string;
  findings?: SummaryFinding[];
  preExisting?: SummaryFinding[];
  timedOut?: string[];
  budgetStates?: string[];
  captureFailures?: string[];
  baselineNotApplied?: string;
};

/**
 * A ChangedCheckResult shaped the way the real check shapes it: `verdict` is
 * "deferred" whenever timed-out or budget tuples exist (check.ts), and
 * `budget` reflects the budget tuples (checkChanged).
 */
function changedResult(options: {
  flows?: FlowStub[];
  checkedStates?: number;
  selected?: number;
  files?: Array<{ path: string; kind: "route" | "import" | "non-ui" }>;
  budget?: boolean;
}): ChangedCheckResult {
  const flows = options.flows ?? [{}];
  const selected = options.selected ?? 2;
  const coordinate = (state: string) => ({
    state,
    viewport: "wide",
    colorScheme: "light" as const,
  });
  const checks = flows.map((stub) => {
    const flow = stub.flow ?? "site";
    const timedOutTuples = (stub.timedOut ?? []).map(coordinate);
    const budgetTuples = (stub.budgetStates ?? []).map(coordinate);
    const summary = {
      flow,
      runDirectory: `.idiom/reports/${flow}/run`,
      reportPath: `.idiom/reports/${flow}/run/report.md`,
      findings: [...(stub.findings ?? []), ...(stub.preExisting ?? [])],
      ...(stub.preExisting === undefined
        ? {}
        : { preExistingFindings: stub.preExisting }),
      blocking: 0,
      ...(timedOutTuples.length || budgetTuples.length
        ? { verdict: "deferred" as const }
        : {}),
      ...(timedOutTuples.length ? { timedOutTuples } : {}),
      ...(budgetTuples.length ? { budgetTuples } : {}),
      ...(stub.captureFailures === undefined
        ? {}
        : {
            captureFailures: stub.captureFailures.map((message) => ({
              ...coordinate("s0"),
              stage: "navigation",
              message,
            })),
          }),
      ...(stub.baselineNotApplied === undefined
        ? {}
        : { baselineNotApplied: stub.baselineNotApplied }),
    } as unknown as CheckSummary;
    return {
      flow,
      status: "checked" as const,
      summary,
      review: {} as never,
    };
  });
  const notReached = flows.flatMap((stub) =>
    (stub.budgetStates ?? []).map((state) => ({
      flow: stub.flow ?? "site",
      state,
    })),
  );
  const budgeted = options.budget !== false;
  return {
    selection: {
      git: {} as never,
      files: options.files ?? [
        {
          path: "src/components/Card.tsx",
          kind: "import",
          reason: "imported",
          routes: [],
          states: [],
        },
      ],
      candidates: [],
      selected: Array.from({ length: selected }, (_, index) => ({
        flow: "site",
        state: `s${index}`,
      })),
      skipped: [],
      fallbackFiles: [],
    } as unknown as ChangedCheckResult["selection"],
    checks,
    checkedStates: options.checkedStates ?? 2,
    ...(budgeted
      ? {
          budget: {
            budgetMs: 90_000,
            elapsedMs: 10,
            reached: notReached.length > 0,
            notReached,
          },
        }
      : {}),
  };
}

/** Run the real recording path a complete check uses, with its real `open`. */
async function publish(root: string, result: ChangedCheckResult) {
  const recording = await beginCheckRecording({ project: root, flow: "x" });
  const checked = result.checks.flatMap((entry) =>
    entry.status === "checked" ? [entry] : [],
  );
  await completeCheckRecording(
    recording,
    { selectedTuples: 2, successfulTuples: 2 },
    undefined,
    {
      open: turnEndBlocking(checked, "major").blocking.length,
    },
  );
}

function stubCheck(
  results: Array<
    | ChangedCheckResult
    | ((options: ChangedCheckOptions) => Promise<ChangedCheckResult>)
  >,
) {
  const calls: ChangedCheckOptions[] = [];
  const check = (async (options: ChangedCheckOptions) => {
    calls.push(options);
    const next = results.shift();
    if (next === undefined) throw new Error("unexpected check");
    return typeof next === "function" ? next(options) : next;
  }) as unknown as NonNullable<TurnEndDependencies["check"]>;
  return { check, calls };
}

async function hookState(root: string) {
  return JSON.parse(
    await readFile(join(root, ".idiom/agent-hooks/state.json"), "utf8"),
  );
}

const turnEnd = (
  root: string,
  dependencies: TurnEndDependencies,
  session = "one",
) =>
  runTurnEnd(
    { cwd: root, session },
    { fetch: answering, env: {}, ...dependencies },
  );

test("a headless turn blocks twice, rechecks the final allowed repair and closes in the same session", async () => {
  const root = await fixture({ rounds: 2 });
  const { check, calls } = stubCheck([
    changedResult({ flows: [{ findings: [finding()] }] }),
    changedResult({ flows: [{ findings: [finding()] }] }),
    async () => {
      const clean = changedResult({});
      await publish(root, clean);
      return clean;
    },
  ]);
  const failed = await turnEnd(root, { check });
  expect(failed).toMatchObject({
    status: "fail",
    block: true,
    line: "idiom: FAIL 1 of 2 states",
    round: 1,
    rounds: 2,
  });
  for (const part of [
    "Round 1 of 2.",
    "finding-1",
    "contrast",
    "main > p",
    "Text contrast 2.9:1",
    "Fixed when: contrast is at least 4.5:1",
    "Report: .idiom/reports/site/run/report.md",
    'idiom decide --finding <id> --ack "User requested ship anyway" --reason "<the user\'s words>"',
  ])
    expect(failed.reason).toContain(part);
  expect(calls[0]).toMatchObject({
    changed: true,
    reuseServer: true,
    baseCapture: false,
    budget: { ms: 90_000 },
  });
  expect(calls[0]?.flowEligible?.({ target: { kind: "web" } } as never)).toBe(
    undefined,
  );
  expect(
    calls[0]?.flowEligible?.({
      target: { kind: "web" },
      server: "production",
    } as never),
  ).toContain("needs its own build");

  await write(root, "src/components/Card.tsx", "export const Card = 3;");
  expect(await turnEnd(root, { check })).toMatchObject({
    block: true,
    round: 2,
  });
  await write(root, "src/components/Card.tsx", "export const Card = 4;");
  const passed = await turnEnd(root, { check });
  expect(passed).toMatchObject({
    status: "pass",
    block: false,
    line: "idiom: PASS 2 states",
  });
  expect((await hookState(root)).sessions.one).toBeUndefined();
  // Not due: the stub has no result left, so a call would throw.
  expect((await turnEnd(root, { check })).status).toBe("idle");
  expect(calls).toHaveLength(3);
});

test("rounds are bounded per epoch, and failing published checks never reset them", async () => {
  const root = await fixture();
  const failing = () => changedResult({ flows: [{ findings: [finding()] }] });
  const { check } = stubCheck([
    failing(),
    async () => {
      const result = failing();
      await publish(root, result);
      return result;
    },
    failing(),
    failing(),
  ]);
  for (const round of [1, 2, 3]) {
    const result = await turnEnd(root, { check });
    expect(result.block).toBe(true);
    expect(result.reason).toContain(`Round ${round} of 3.`);
    if (round === 2) expect((await hookState(root)).check.open).toBe(1);
  }
  const open = await turnEnd(root, { check });
  expect(open).toMatchObject({
    status: "open",
    block: false,
    line: "idiom: OPEN 1 finding after 3 rounds; report: .idiom/reports/site/run/report.md",
  });
  expect((await turnEnd(root, { check })).status).toBe("idle");
});

test("a busy host never blocks, even with a blocking finding or a spent budget", async () => {
  const root = await fixture();
  const { check } = stubCheck([
    changedResult({ flows: [{ findings: [finding()], timedOut: ["s0"] }] }),
    changedResult({
      flows: [{ timedOut: ["s0"], budgetStates: ["s1"] }],
      checkedStates: 1,
    }),
  ]);
  expect(await turnEnd(root, { check })).toMatchObject({
    status: "deferred",
    block: false,
    skipped: "busy-host",
    line: "idiom: DEFERRED: busy host (1 state timed out); UI changes not checked",
  });
  expect((await turnEnd(root, { check })).status).toBe("idle");
  await write(root, "src/components/Card.tsx", "export const Card = 3;");
  expect((await turnEnd(root, { check })).skipped).toBe("busy-host");
});

test("a capture error never blocks: thrown run failures, plain errors and captured failures", async () => {
  const root = await fixture();
  const { check } = stubCheck([
    async () => {
      throw new RunFailure({
        stage: "capture",
        cause: "navigation",
        headline: "capture failed for s0\nmore detail",
        hint: "check the app",
      });
    },
    async () => {
      throw new Error("boom");
    },
    changedResult({ flows: [{ captureFailures: ["page crashed"] }] }),
  ]);
  for (const line of [
    "idiom: SKIPPED: capture error: capture failed for s0",
    "idiom: SKIPPED: capture error: boom",
    "idiom: SKIPPED: capture error: page crashed",
  ]) {
    await write(root, "src/components/Card.tsx", line);
    expect(await turnEnd(root, { check })).toMatchObject({
      status: "skipped",
      block: false,
      skipped: "capture-error",
      line,
    });
    expect((await turnEnd(root, { check })).status).toBe("idle");
  }
});

test("no reachable app never blocks and never runs the check", async () => {
  const root = await fixture();
  const { check, calls } = stubCheck([]);
  expect(await turnEnd(root, { check, fetch: refusing })).toMatchObject({
    status: "skipped",
    block: false,
    skipped: "no-app",
    line: `idiom: SKIPPED: no app answering at ${READY}; UI changes not checked`,
  });
  expect(calls).toHaveLength(0);
  expect((await turnEnd(root, { check, fetch: answering })).status).toBe(
    "idle",
  );
});

test("a check that outlives the hard deadline never blocks", async () => {
  const root = await fixture();
  let aborted = false;
  const { check } = stubCheck([
    (options) =>
      new Promise<ChangedCheckResult>((_, reject) => {
        options.dependencies?.capture?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      }),
  ]);
  expect(await turnEnd(root, { check, deadlineMs: 50 })).toMatchObject({
    status: "skipped",
    block: false,
    skipped: "timeout",
    line: "idiom: SKIPPED: timeout after 0s; UI changes not checked",
  });
  expect(aborted).toBe(true);
  expect((await turnEnd(root, { check })).status).toBe("idle");
});

test("a spent budget defers without blocking, unless what was checked has a blocking finding", async () => {
  const root = await fixture();
  const { check, calls } = stubCheck([
    changedResult({ flows: [{ findings: [finding()] }] }),
    changedResult({ flows: [{ budgetStates: ["s1"] }], checkedStates: 1 }),
    changedResult({
      flows: [{ budgetStates: ["s1"], findings: [finding()] }],
      checkedStates: 1,
    }),
  ]);
  await turnEnd(root, { check });
  const budget = createBudget(5000);
  try {
    const context = await resolveContext(root, budget);
    if (!context) throw new Error("missing context");
    await recordEdit(context, "src/components/Card.tsx", budget);
  } finally {
    budget.close();
  }
  await write(root, "src/components/Card.tsx", "partial repair");
  expect(await turnEnd(root, { check })).toMatchObject({
    status: "deferred",
    block: false,
    skipped: "budget",
    line: "idiom: DEFERRED: budget (checked 1 of 2 states)",
  });
  const state = await hookState(root);
  expect(state.check).toBeUndefined();
  expect(state.pending).toHaveLength(1);
  expect(state.sessions.one.turnEnd).toMatchObject({
    rounds: 1,
    open: 1,
    settled: true,
  });
  expect((await turnEnd(root, { check })).status).toBe("idle");
  expect(calls).toHaveLength(2);
  await write(root, "src/components/Card.tsx", "export const Card = 3;");
  expect(await turnEnd(root, { check })).toMatchObject({
    round: 2,
    status: "fail",
    block: true,
    line: "idiom: FAIL 1 of 1 state; DEFERRED: budget (1 not reached)",
  });
});

test("an accept decision remains a repair judgment and continues to block", async () => {
  const root = await fixture();
  const { check } = stubCheck([
    changedResult({ flows: [{ findings: [finding()] }] }),
    async () => {
      const result = changedResult({ flows: [{ findings: [finding()] }] });
      await publish(root, result);
      return result;
    },
  ]);
  expect((await turnEnd(root, { check })).block).toBe(true);
  await appendDecision({
    projectDirectory: root,
    finding: { id: "finding-1", fingerprint: "fp-1", commit: "abc" },
    decision: "accept",
    scope: "instance",
    reason: "the user said ship it with this contrast",
  });
  expect(await turnEnd(root, { check })).toMatchObject({
    status: "fail",
    block: true,
  });
  expect((await hookState(root)).check.open).toBe(1);
});

test("a real CLI acknowledgement waives a finding and unacknowledging makes it block again", async () => {
  const root = await fixture();
  const sniff = finding({
    id: "finding-1",
    fingerprint: "fp-sniff",
    category: "automation-sniffing",
    rule: "idiom:automation-sniffing",
    problem: "/app.js:3:5 reads navigator.webdriver",
  });
  const raw = findingSchema.parse({
    id: "IDM-run-0001",
    fingerprint: "fp-sniff",
    createdAt: "2026-11-30T12:00:00.000Z",
    commit: "abc123",
    flow: "site",
    state: "s0",
    viewport: "wide",
    layer: "deterministic",
    category: "automation-sniffing",
    severity: "major",
    confidence: 1,
    rule: "idiom:automation-sniffing",
    evidence: { screenshots: [] },
    explanation: "/app.js:3:5 reads navigator.webdriver",
    acceptance: ["No page script reads navigator.webdriver"],
    verification: {
      kind: "deterministic-check",
      check: "automation-sniffing",
    },
    status: "open",
  });
  await write(root, ".idiom/reports/run/findings.json", JSON.stringify([raw]));
  const check = (async () => {
    const { findings } = await stampAcknowledgements([raw], {
      targetFor: () => ({
        id: "finding-1",
        ids: ["finding-1", raw.id],
        fingerprints: [raw.fingerprint],
      }),
      entries: await readAcknowledgements(root),
      ticketState: async () => undefined,
      now: new Date(),
    });
    const stamped = findings[0]?.acknowledgement;
    const result = changedResult({
      flows: [
        {
          findings: [
            { ...sniff, ...(stamped ? { acknowledged: stamped } : {}) },
          ],
        },
      ],
    });
    await publish(root, result);
    return result;
  }) as NonNullable<TurnEndDependencies["check"]>;
  expect(await turnEnd(root, { check })).toMatchObject({
    status: "fail",
    block: true,
  });
  const decide = (...flags: string[]) =>
    run(["node", "idiom", "decide", "--project", root, ...flags], {
      stdout: () => undefined,
      stderr: () => undefined,
      decide: {
        actor: {
          env: {},
          isDirectory: async () => false,
          exists: async () => false,
        },
      },
    });
  expect(
    await decide(
      "--finding",
      "finding-1",
      "--ack",
      "User requested ship anyway",
      "--reason",
      "Bot detection from our fraud vendor",
    ),
  ).toBe(0);
  expect(await turnEnd(root, { check })).toMatchObject({
    status: "pass",
    block: false,
    line: "idiom: PASS 2 states",
  });
  expect((await hookState(root)).check.open).toBe(0);
  expect(await decide("--finding", "finding-1", "--unack")).toBe(0);
  // A settled tree waits for another UI change after a pass.
  await write(root, "src/components/Card.tsx", "export const Card = 3;");
  expect(await turnEnd(root, { check })).toMatchObject({
    status: "fail",
    block: true,
  });
  expect((await hookState(root)).check.open).toBe(1);
});

test("pre-existing, acknowledged and unjudged findings never block", async () => {
  const root = await fixture();
  const { check } = stubCheck([
    changedResult({
      flows: [
        { preExisting: [finding()] },
        {
          flow: "other",
          findings: [
            finding({
              id: "finding-2",
              fingerprint: "fp-2",
              acknowledged: { reference: "T-1" },
            }),
          ],
        },
      ],
    }),
  ]);
  expect(await turnEnd(root, { check })).toMatchObject({
    status: "pass",
    block: false,
  });

  const unjudged = await fixture();
  const flow = stubCheck([
    async () => {
      const result = changedResult({
        flows: [
          {
            findings: [finding()],
            baselineNotApplied: "baseline not applied: no reachable baseline",
          },
        ],
      });
      await publish(unjudged, result);
      return result;
    },
  ]);
  expect(await turnEnd(unjudged, { check: flow.check })).toMatchObject({
    status: "pass",
    block: false,
    line: "idiom: PASS 2 states; unjudged: site (no baseline; idiom baseline advance site)",
  });
  const state = await hookState(unjudged);
  expect(state.check.open).toBe(0);
  expect(state.sessions.one).toBeUndefined();
  expect((await turnEnd(unjudged, { check: flow.check })).status).toBe("idle");
});

test("NOT COVERED lists the files and settles; failOn decides which severities block", async () => {
  const root = await fixture();
  const { check } = stubCheck([
    changedResult({ selected: 0, checkedStates: 0, flows: [] }),
  ]);
  expect(await turnEnd(root, { check })).toMatchObject({
    status: "not-covered",
    block: false,
    line: "idiom: NOT COVERED: src/components/Card.tsx",
  });
  expect((await turnEnd(root, { check })).status).toBe("idle");

  const minor = () =>
    changedResult({ flows: [{ findings: [finding({ severity: "minor" })] }] });
  const lenient = await fixture();
  expect(
    (await turnEnd(lenient, { check: stubCheck([minor()]).check })).status,
  ).toBe("pass");
  const strict = await fixture({ failOn: "minor" });
  expect(
    (await turnEnd(strict, { check: stubCheck([minor()]).check })).block,
  ).toBe(true);
});

test("selected states in flows the turn-end check cannot run are skipped, never NOT COVERED", async () => {
  const root = await fixture();
  const result = changedResult({ flows: [], checkedStates: 0 });
  result.checks = [
    {
      flow: "site",
      status: "not-checked",
      reason: "needs its own build; not run at turn end",
    },
  ];
  expect(
    await turnEnd(root, { check: stubCheck([result]).check }),
  ).toMatchObject({
    status: "skipped",
    block: false,
    skipped: "not-run",
    line: "idiom: SKIPPED: site: needs its own build; not run at turn end; UI changes not checked",
  });
  expect((await turnEnd(root, {})).status).toBe("idle");
});

test("states in a flow turn end cannot run are named on PASS and FAIL lines when other states were checked", async () => {
  const withNotRun = (result: ChangedCheckResult) => {
    result.checks.push({
      flow: "app",
      status: "not-checked",
      reason: "needs its own build; not run at turn end",
    });
    result.selection.selected.push({ flow: "app", state: "home" } as never);
    return result;
  };
  const pass = await fixture();
  expect(
    await turnEnd(pass, {
      check: stubCheck([withNotRun(changedResult({}))]).check,
    }),
  ).toMatchObject({
    status: "pass",
    block: false,
    line: "idiom: PASS 2 states; not run: app (needs its own build)",
  });
  const fail = await fixture();
  expect(
    await turnEnd(fail, {
      check: stubCheck([
        withNotRun(changedResult({ flows: [{ findings: [finding()] }] })),
      ]).check,
    }),
  ).toMatchObject({
    status: "fail",
    block: true,
    line: "idiom: FAIL 1 of 2 states; not run: app (needs its own build)",
  });
});

test("opt-outs and a project without flows fall back to the reminder", async () => {
  const off = await fixture({ enabled: false });
  expect((await turnEnd(off, {})).status).toBe("reminder");
  const env = await fixture();
  expect((await turnEnd(env, { env: { IDIOM_NO_TURN_END: "1" } })).status).toBe(
    "reminder",
  );
  await rm(join(env, ".idiom/flows/site.json"));
  expect((await turnEnd(env, {})).status).toBe("reminder");
});

test("checks.turnEnd is validated, bounded and excluded from the config hash", () => {
  for (const turnEnd of [
    {},
    { enabled: false },
    { budgetMs: 1000, failOn: "blocker", rounds: 8 },
  ])
    expect(checksConfigSchema.safeParse({ turnEnd }).success).toBe(true);
  for (const turnEnd of [
    { budgetMs: 999 },
    { budgetMs: 100_001 },
    { rounds: 0 },
    { rounds: 9 },
    { failOn: "never" },
    { extra: true },
  ])
    expect(checksConfigSchema.safeParse({ turnEnd }).success).toBe(false);
  expect(
    checksConfigHash(checksConfigSchema.parse({ turnEnd: { rounds: 2 } })),
  ).toBe(checksConfigHash(checksConfigSchema.parse({})));
});

test("status lines and block reasons are plural-aware, capped and single-line safe", () => {
  expect(turnEndLine({ kind: "pass", states: 1 })).toBe("idiom: PASS 1 state");
  expect(turnEndLine({ kind: "open", open: 2, rounds: 1 })).toBe(
    "idiom: OPEN 2 findings after 1 round",
  );
  expect(
    turnEndLine({
      kind: "not-covered",
      files: ["a.tsx", "b.tsx", "c.tsx", "d.tsx", "e.tsx", "f\n.tsx"],
    }),
  ).toBe("idiom: NOT COVERED: a.tsx, b.tsx, c.tsx, d.tsx, e.tsx, +1 more");
  const many = Array.from({ length: 10 }, (_, index) => ({
    id: `finding-${index}`,
    severity: "major",
    where: "s0/wide",
    measurement: "x".repeat(300),
    fixedWhen: ["done\twhen"],
  }));
  const reason = turnEndReason({
    line: "idiom: FAIL 1 of 1 state",
    round: 1,
    rounds: 3,
    findings: many,
    reportPaths: ["r1", "r2", "r3", "r4"],
  });
  expect(reason).toContain("+2 more in the report");
  expect(reason).toContain("Report: r1, r2, r3\n");
  expect(reason).not.toContain("\t");
  expect(reason.length).toBeLessThanOrEqual(4000);
  const huge = turnEndReason({
    line: "idiom: FAIL",
    round: 1,
    rounds: 3,
    findings: many.map((item) => ({
      ...item,
      fixedWhen: ["y".repeat(900)],
    })),
    reportPaths: [],
  });
  expect(huge.length).toBeLessThanOrEqual(4000);
  expect(huge).toContain(
    "Only record this acknowledgement on explicit user instruction.",
  );
  // Eight ordinary findings over the cap: whole findings drop from the end,
  // the count of dropped ones is stated, and the report path survives.
  const eight = turnEndReason({
    line: "idiom: FAIL 1 of 1 state",
    round: 1,
    rounds: 3,
    findings: Array.from({ length: 8 }, (_, index) => ({
      id: `finding-${index}`,
      rule: "contrast",
      severity: "major",
      where: "s0/wide",
      selector: "main > p",
      measurement: "m".repeat(300),
      fixedWhen: ["a".repeat(150), "b".repeat(150)],
    })),
    reportPaths: [".idiom/reports/site/run/report.md"],
  });
  expect(eight.length).toBeLessThanOrEqual(4000);
  expect(eight).toContain("Report: .idiom/reports/site/run/report.md");
  expect(eight).toContain(
    "Only record this acknowledgement on explicit user instruction.",
  );
  const listed = (eight.match(/^- finding-/gm) ?? []).length;
  expect(listed).toBeGreaterThan(0);
  expect(listed).toBeLessThan(8);
  expect(eight).toContain(`+${8 - listed} more in the report`);
  // Every listed finding keeps all three of its lines.
  expect((eight.match(/^ {2}Fixed when: /gm) ?? []).length).toBe(listed);
  const bare = turnEndReason({
    line: "idiom: FAIL",
    round: 1,
    rounds: 3,
    findings: many.map((item) => ({ ...item, fixedWhen: ["y".repeat(900)] })),
    reportPaths: ["r1"],
    bare: true,
  });
  expect(bare.length).toBeLessThanOrEqual(4000);
  expect(bare).toContain("Report: r1");
  expect(bare).toContain("No project baseline:");
});

async function bareRepository() {
  const root = await temporary("idiom-turn-end-bare-");
  await write(root, "package.json", JSON.stringify({ name: "bare" }));
  await write(root, "app/about/page.tsx", "export default () => 1;");
  await write(root, "src/components/Card.tsx", "export const Card = 1;");
  await git(root, "init", "-q", "-b", "main");
  await commitAll(root);
  return root;
}

test("with no project, a touched route is quick-checked against the dev server and state stays outside the repository", async () => {
  const root = await bareRepository();
  const data = await temporary("idiom-turn-end-data-");
  await write(root, "app/about/page.tsx", "export default () => 2;");
  const calls: Array<{ urls: string[]; probe?: boolean }> = [];
  const quickFinding = {
    id: "quick-1",
    fingerprint: "qfp-1",
    severity: "major",
    basis: "measured",
    basisDetails: {
      kind: "measured",
      rule: "contrast",
      summary: "Text contrast 2.9:1",
    },
    rule: "contrast",
    state: "about",
    viewport: "desktop",
    explanation: "Low contrast",
    verification: { params: { selector: "h1" } },
    acceptance: ["contrast is at least 4.5:1"],
  };
  const quick = (async (options: { urls: string[]; probe?: boolean }) => {
    calls.push(options);
    return {
      reportPath: join(data, "report.md"),
      findingsPath: join(data, "findings.json"),
      findings: calls.length === 1 ? [quickFinding] : [],
      captureFailures: [],
    };
  }) as unknown as NonNullable<TurnEndDependencies["quick"]>;
  const env = {
    CLAUDE_PLUGIN_DATA: data,
    IDIOM_TURN_END_ORIGIN: "http://localhost:4321",
  };
  const bare = (session = "one") =>
    runTurnEnd({ cwd: root, session }, { quick, env, fetch: answering });
  const failed = await bare();
  expect(failed).toMatchObject({
    mode: "bare",
    status: "fail",
    block: true,
    line: "idiom: FAIL 1 of 1 state",
  });
  expect(failed.reason).toContain("No project baseline");
  expect(failed.reason).toContain("idiom init");
  expect(failed.reason).not.toContain("idiom decide");
  expect(calls[0]).toMatchObject({
    urls: ["http://localhost:4321/about"],
    probe: false,
  });
  expect((await git(root, "status", "--porcelain")).trim()).toBe(
    "M app/about/page.tsx",
  );
  expect(
    (await readdir(join(data, "turn-end"))).some((name) =>
      name.endsWith(".json"),
    ),
  ).toBe(true);
  // The open finding is re-checked; a clean pass settles until the tree changes.
  expect((await bare()).status).toBe("pass");
  expect((await bare()).status).toBe("idle");

  const component = await bareRepository();
  await write(component, "src/components/Card.tsx", "export const Card = 2;");
  expect(
    (
      await runTurnEnd(
        { cwd: component, session: "one" },
        { quick, env, fetch: answering },
      )
    ).status,
  ).toBe("idle");
});

test("bare mode bounds rounds through its external state file", async () => {
  const root = await bareRepository();
  const data = await temporary("idiom-turn-end-data-");
  await write(root, "app/about/page.tsx", "export default () => 2;");
  const quick = (async () => ({
    reportPath: "report.md",
    findingsPath: "findings.json",
    findings: [
      {
        id: "quick-1",
        severity: "major",
        basis: "measured",
        state: "about",
        viewport: "desktop",
        explanation: "Low contrast",
        verification: {},
        acceptance: ["fixed"],
      },
    ],
    captureFailures: [],
  })) as unknown as NonNullable<TurnEndDependencies["quick"]>;
  const env = {
    CLAUDE_PLUGIN_DATA: data,
    IDIOM_TURN_END_ORIGIN: "http://localhost:4321",
  };
  const results = [];
  for (let index = 0; index < 4; index++)
    results.push(
      await runTurnEnd(
        { cwd: root, session: "one" },
        { quick, env, fetch: answering },
      ),
    );
  expect(results.map((result) => result.status)).toEqual([
    "fail",
    "fail",
    "fail",
    "open",
  ]);
});

test("idiom turn-end --json prints the result and exits 0", async () => {
  const root = await fixture();
  const output: string[] = [];
  const { check } = stubCheck([
    changedResult({ flows: [{ findings: [finding()] }] }),
  ]);
  const code = await run(
    ["node", "idiom", "turn-end", "--session", "one", "--json"],
    {
      cwd: root,
      stdout: (message) => output.push(message),
      stderr: () => {},
      turnEnd: { check, fetch: answering, env: {} },
    },
  );
  expect(code).toBe(0);
  const payload = JSON.parse(output.join(""));
  expect(payload).toMatchObject({
    interfaceVersion: expect.any(Number),
    status: "fail",
    block: true,
    line: "idiom: FAIL 1 of 2 states",
    mode: "project",
  });
});

async function editProject(
  root: string,
  edit: (project: Record<string, Record<string, unknown>>) => void,
) {
  const path = join(root, ".idiom/project.json");
  const project = JSON.parse(await readFile(path, "utf8"));
  edit(project);
  await writeFile(path, JSON.stringify(project));
}

test("a check loosened in the working tree is stated on every line, and never blocks", async () => {
  const root = await fixture();
  await editProject(root, (project) => {
    project.checks = { ...project.checks, centeringTolerance: 9 };
  });
  const clause =
    "; config loosened: checks.centeringTolerance 1.5 → 9 (text-centering unjudged)";
  expect(await turnEnd(root, { fetch: refusing })).toMatchObject({
    status: "skipped",
    block: false,
    line: `idiom: SKIPPED: no app answering at ${READY}; UI changes not checked${clause}`,
    loosened: [expect.objectContaining({ path: "checks.centeringTolerance" })],
  });
  const thrown = stubCheck([
    async () => {
      throw new Error("browser exploded");
    },
  ]);
  expect((await turnEnd(root, { check: thrown.check }, "two")).line).toBe(
    `idiom: SKIPPED: capture error: browser exploded${clause}`,
  );
  const { check } = stubCheck([
    changedResult({ flows: [{ findings: [finding()] }] }),
  ]);
  const failed = await turnEnd(root, { check }, "three");
  expect(failed).toMatchObject({ status: "fail", block: true });
  expect(failed.line).toBe(`idiom: FAIL 1 of 2 states${clause}`);
  expect(failed.reason).toContain(failed.line);
  expect(failed.reason).toContain(
    "You loosened a check this turn (checks.centeringTolerance 1.5 → 9). Revert it unless the user asked for it; only a person can ratify it.",
  );
  const passing = stubCheck([changedResult({})]);
  expect(await turnEnd(root, { check: passing.check }, "four")).toMatchObject({
    status: "pass",
    block: false,
    line: `idiom: PASS 2 states${clause}`,
  });
});

test("switching the loop off in the same change is stated; a loop already off says nothing", async () => {
  const off = await fixture();
  await editProject(off, (project) => {
    project.checks = { ...project.checks, turnEnd: { enabled: false } };
  });
  expect(await turnEnd(off, {})).toEqual({
    status: "reminder",
    block: false,
    line: "idiom: turn-end check is off; config loosened: checks.turnEnd.enabled true → false (turn-end unjudged)",
    loosened: [expect.objectContaining({ path: "checks.turnEnd.enabled" })],
    mode: "project",
  });
  const hooks = await fixture();
  await editProject(hooks, (project) => {
    project.agent = { hooks: false };
  });
  expect(await turnEnd(hooks, {})).toMatchObject({
    status: "reminder",
    line: "idiom: turn-end check is off; config loosened: agent.hooks true → false (turn-end unjudged)",
  });
  // Already off at the base: today's quiet result.
  const before = await fixture({ enabled: false });
  expect(await turnEnd(before, {})).toEqual({
    status: "reminder",
    block: false,
    line: "",
    mode: "project",
  });
  const quiet = await fixture();
  await editProject(quiet, (project) => {
    project.agent = { hooks: false };
  });
  await commitAll(quiet, "hooks off, committed");
  expect(await turnEnd(quiet, {})).toEqual({
    status: "idle",
    block: false,
    line: "",
    mode: "project",
  });
});

async function treeEvidence(root: string) {
  const budget = createBudget(5000);
  try {
    const context = await resolveContext(root, budget);
    if (!context) throw new Error("missing context");
    const state = await readState(context, budget);
    const tree = await snapshot(context, budget);
    return { state, digest: tree.digest };
  } finally {
    budget.close();
  }
}

test.each([1, 2])(
  "a %i-round epoch stays bounded after skips, further edits and exhaustion",
  async (rounds) => {
    const root = await fixture({ rounds });
    const fail = changedResult({ flows: [{ findings: [finding()] }] });
    const { check } = stubCheck(Array(rounds + 2).fill(fail));
    for (let index = 1; index <= rounds; index++) {
      await write(root, "src/components/Card.tsx", `edit-${index}`);
      expect(await turnEnd(root, { check })).toMatchObject({
        block: true,
        round: index,
      });
    }
    // A skipped attempt must neither spend nor reset the used rounds.
    await write(root, "src/components/Card.tsx", "offline");
    expect((await turnEnd(root, { check, fetch: refusing })).skipped).toBe(
      "no-app",
    );
    expect((await hookState(root)).sessions.one.turnEnd.rounds).toBe(rounds);
    expect((await turnEnd(root, { check })).status).toBe("idle");
    for (const edit of ["still-open", "another-edit-after-exhaustion"]) {
      await write(root, "src/components/Card.tsx", edit);
      expect(await turnEnd(root, { check })).toMatchObject({
        status: "open",
        block: false,
      });
    }
  },
);

test.each(["pass", "fail", "budget"] as const)(
  "an edit during a %s check stays due and never settles unchecked content",
  async (outcome) => {
    const root = await fixture();
    const before = await treeEvidence(root);
    const { check, calls } = stubCheck([
      async () => {
        await write(root, "src/components/Card.tsx", "edited during check");
        return changedResult({
          flows: [
            {
              ...(outcome === "fail" ? { findings: [finding()] } : {}),
              ...(outcome === "budget" ? { budgetStates: ["s1"] } : {}),
            },
          ],
        });
      },
      changedResult({}),
    ]);
    await turnEnd(root, { check });
    const after = await treeEvidence(root);
    expect(after.state.sessions.one?.turnEnd?.digest).toBe(before.digest);
    expect(after.digest).not.toBe(before.digest);
    expect(turnEndDue(after.state, after.digest, true, "one")).toBe(true);
    expect((await turnEnd(root, { check })).status).toBe("pass");
    expect(calls).toHaveLength(2);
  },
);

test("unavailable round persistence cannot cause unrecorded or repeated blocks", async () => {
  const root = await fixture();
  const { check } = stubCheck([
    async () => {
      // An actual filesystem failure after the valid pre-check snapshot.
      await mkdir(join(root, ".idiom/agent-hooks/state.json"), {
        recursive: true,
      });
      return changedResult({ flows: [{ findings: [finding()] }] });
    },
    changedResult({ flows: [{ findings: [finding()] }] }),
  ]);
  for (let attempt = 0; attempt < 2; attempt++)
    expect(await turnEnd(root, { check })).toMatchObject({
      status: "open",
      block: false,
      line: expect.stringContaining("round state unavailable"),
    });
});

test.each(["pass", "capture-error"])(
  "bare quick %s settles the pre-check digest, leaving concurrent edits due",
  async (outcome) => {
    const root = await bareRepository();
    const data = await temporary("idiom-turn-end-data-");
    await write(root, "app/about/page.tsx", "initial dirty route");
    let calls = 0;
    const quick = (async () => {
      calls++;
      if (calls === 1)
        await write(root, "app/about/page.tsx", "edit during quick");
      if (outcome === "capture-error") throw new Error("capture broke");
      return { findings: [], captureFailures: [], reportPath: "report.md" };
    }) as unknown as NonNullable<TurnEndDependencies["quick"]>;
    const dependencies = {
      quick,
      fetch: answering,
      env: {
        CLAUDE_PLUGIN_DATA: data,
        IDIOM_TURN_END_ORIGIN: "http://localhost:4321",
      },
    };
    const options = { cwd: root, session: "one" };
    expect((await runTurnEnd(options, dependencies)).status).toBe(
      outcome === "pass" ? "pass" : "skipped",
    );
    await runTurnEnd(options, dependencies);
    expect(calls).toBe(2);
    expect((await runTurnEnd(options, dependencies)).status).toBe("idle");
  },
);
