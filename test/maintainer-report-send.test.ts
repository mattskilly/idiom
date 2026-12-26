import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { type ProgramDependencies, run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { setConsent } from "../src/maintainer-report/consent.js";
import {
  enqueue,
  type QueueState,
  queuedFiles,
  readQueueState,
  writeQueueState,
} from "../src/maintainer-report/queue.js";
import {
  nextSendAt,
  sendDue,
  sendQueued,
} from "../src/maintainer-report/send.js";
import { createReportSession } from "../src/maintainer-report/session.js";
import type { ReportRun } from "../src/schemas/maintainer-report.js";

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
async function fixture(consent?: boolean) {
  const root = await temporary("idiom-report-send-");
  await initProject({ project: root, yes: true, write: () => {} });
  if (consent !== undefined) await setConsent(root, consent);
  const queue = join(await temporary("idiom-report-queue-"), "reports");
  return { root, queue };
}
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

async function command(
  argv: string[],
  root: string,
  maintainerReport: NonNullable<ProgramDependencies["maintainerReport"]>,
  extra: Partial<ProgramDependencies> = {},
) {
  let stdout = "";
  let stderr = "";
  const started = Date.now();
  const code = await run(["node", "idiom", ...argv, "--project", root], {
    stdout: (message) => {
      stdout += message;
    },
    stderr: (message) => {
      stderr += message;
    },
    maintainerReport,
    ...extra,
  });
  return { code, stdout, stderr, ms: Date.now() - started };
}

const sampleRun = (at = "2026-11-28T10:00:00.000Z"): ReportRun => ({
  at,
  command: "check",
  mode: "check",
  exitCode: 0,
  verdict: "passed",
  wallMs: 1200,
  hostLoad: 0.5,
  findings: [
    { rule: "idiom:contrast", severity: "major", count: 2, newVsBaseline: 1 },
  ],
});

test("no stored answer: nothing is queued and no network call happens", async () => {
  const { root, queue } = await fixture();
  const fetch = vi.fn();
  const result = await command(["scorecard"], root, {
    env: {},
    fetch,
    queueDirectory: queue,
  });
  expect(result.code).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
  expect(await exists(queue)).toBe(false);
});

test("consent on but IDIOM_NO_REPORT=1: nothing is queued or sent", async () => {
  const { root, queue } = await fixture(true);
  const fetch = vi.fn();
  await command(["scorecard"], root, {
    env: { IDIOM_NO_REPORT: "1" },
    fetch,
    queueDirectory: queue,
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(await exists(queue)).toBe(false);
});

test("an unreachable endpoint never changes output or exit code, and gives up within 2s", async () => {
  const off = await fixture(false);
  const baseline = await command(["scorecard"], off.root, {
    env: {},
    fetch: vi.fn(),
    queueDirectory: off.queue,
  });
  const on = await fixture(true);
  // Never answers: only the send's own deadline ends it.
  const hanging = vi.fn(
    (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      }),
  );
  const result = await command(["scorecard"], on.root, {
    env: {},
    fetch: hanging as unknown as typeof fetch,
    queueDirectory: on.queue,
  });
  expect(hanging).toHaveBeenCalled();
  expect(result.code).toBe(baseline.code);
  expect(result.stdout).toBe(baseline.stdout);
  expect(result.stderr).toBe(baseline.stderr);
  expect(result.ms - baseline.ms).toBeLessThan(2600);
  expect(await queuedFiles(on.queue)).toHaveLength(1);
  expect((await readQueueState(on.queue)).lastAttemptAt).toBeDefined();

  // A rejecting fetch is just as silent.
  const refused = await fixture(true);
  const rejected = await command(["scorecard"], refused.root, {
    env: {},
    fetch: vi.fn(async () => {
      throw new TypeError("fetch failed");
    }),
    queueDirectory: refused.queue,
  });
  expect(rejected.code).toBe(baseline.code);
  expect(rejected.stdout).toBe(baseline.stdout);
  expect(rejected.stderr).toBe(baseline.stderr);
});

test("a 202 deletes the sent entries; a second command within 24h sends nothing", async () => {
  const { root, queue } = await fixture(true);
  await enqueue(queue, { kind: "run", run: sampleRun() });
  const bodies: unknown[] = [];
  const fetch = vi.fn(
    async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response('{"ok":true}', { status: 202 });
    },
  );
  const endpoint = "https://reports.test/api/report";
  await command(["scorecard"], root, {
    env: {},
    fetch: fetch as unknown as typeof fetch,
    queueDirectory: queue,
    endpoint,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0]).toBe(endpoint);
  expect(bodies[0]).toMatchObject({
    version: 3,
    runs: [{ command: "check", exitCode: 0 }],
  });
  // The sent entry is gone; this command's own run waits for tomorrow.
  expect(await queuedFiles(queue)).toHaveLength(1);
  expect((await readQueueState(queue)).lastSentAt).toBeDefined();
  await command(["scorecard"], root, {
    env: {},
    fetch: fetch as unknown as typeof fetch,
    queueDirectory: queue,
    endpoint,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await queuedFiles(queue)).toHaveLength(2);
});

test("a crash is queued and sent at once, and the error still propagates", async () => {
  const { root, queue } = await fixture(true);
  const sent: Array<{ crash?: { errorClass: string; stack: string[] } }> = [];
  const fetch = vi.fn(
    async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 202 });
    },
  );
  const maintainerReport = {
    env: {},
    fetch: fetch as unknown as typeof fetch,
    queueDirectory: queue,
  };
  // Inside the daily window: a normal run would not send.
  await command(["scorecard"], root, maintainerReport);
  const before = fetch.mock.calls.length;
  class ExplodingWrite extends Error {}
  await expect(
    command(["scorecard"], root, maintainerReport, {
      stdout: () => {
        throw new ExplodingWrite("/Users/someone/secret/path exploded");
      },
    }),
  ).rejects.toBeInstanceOf(ExplodingWrite);
  expect(fetch.mock.calls.length).toBeGreaterThan(before);
  const crash = sent.find((body) => body.crash !== undefined)?.crash;
  expect(crash?.errorClass).toBe("ExplodingWrite");
  expect(JSON.stringify(crash)).not.toContain("secret");
  expect(JSON.stringify(crash)).not.toContain("/Users/");
});

test("the queue holds at most 100 entries, dropping the oldest, behind a gitignore", async () => {
  const queue = join(await temporary("idiom-report-cap-"), "reports");
  for (let index = 0; index < 105; index++)
    await enqueue(queue, { kind: "run", run: sampleRun() }, 1_000 + index);
  const files = await queuedFiles(queue);
  expect(files).toHaveLength(100);
  const stamps = files.map((file) => Number(file.slice(6, 21)));
  expect(Math.min(...stamps)).toBeGreaterThanOrEqual(1_005 * 100);
  expect(await readFile(join(queue, ".gitignore"), "utf8")).toBe("*\n");
  expect((await readdir(queue)).includes(".gitignore")).toBe(true);
});

const sendTo = (
  target: { root: string; queue: string },
  fetch: (url: string | URL | Request, init?: RequestInit) => Promise<Response>,
  extra: Partial<Parameters<typeof sendQueued>[0]> = {},
) =>
  sendQueued({
    projectDirectory: target.root,
    queueDirectory: target.queue,
    env: {},
    fetch: fetch as typeof globalThis.fetch,
    endpoint: "https://reports.test/api/report?project=secret-name",
    now: () => Date.parse("2026-12-10T12:00:00.000Z"),
    ...extra,
  });

test("a failed send records a fixed reason class, never a URL or payload; a later success keeps the last real failure", async () => {
  const target = await fixture(true);
  await enqueue(target.queue, { kind: "run", run: sampleRun() });
  await sendTo(target, async () => new Response("no", { status: 503 }));
  let state = await readQueueState(target.queue);
  expect(state.lastFailure).toEqual({
    at: "2026-12-10T12:00:00.000Z",
    reason: "refused 503",
  });
  const raw = await readFile(join(target.queue, "state.json"), "utf8");
  expect(raw).not.toContain("reports.test");
  expect(raw).not.toContain("secret-name");
  expect(raw).not.toContain("idiom:contrast");
  expect(await queuedFiles(target.queue)).toHaveLength(1);

  await sendTo(
    target,
    async () => {
      throw new TypeError("fetch failed https://reports.test/");
    },
    { force: true },
  );
  expect((await readQueueState(target.queue)).lastFailure?.reason).toBe(
    "network",
  );

  // Waits on the signal: only the deadline ends it.
  await sendTo(
    target,
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      }),
    { force: true, deadlineMs: 20 },
  );
  expect((await readQueueState(target.queue)).lastFailure?.reason).toBe(
    "timeout",
  );

  await sendTo(target, async () => new Response("{}", { status: 202 }), {
    force: true,
    now: () => Date.parse("2026-12-10T13:00:00.000Z"),
  });
  state = await readQueueState(target.queue);
  expect(state.lastSentAt).toBe("2026-12-10T13:00:00.000Z");
  expect(state.lastFailure).toEqual({
    at: "2026-12-10T12:00:00.000Z",
    reason: "timeout",
  });
  expect(await queuedFiles(target.queue)).toHaveLength(0);
});

test("a short command that exits mid-send leaves `aborted at exit` and keeps its entries; a quick send within the grace period goes out", async () => {
  const slow = await fixture(true);
  await enqueue(slow.queue, { kind: "run", run: sampleRun() });
  // Never settles and ignores the signal: the command ends first.
  let inFlight: () => void = () => {};
  const called = new Promise<void>((done) => {
    inFlight = done;
  });
  const session = createReportSession({
    cwd: slow.root,
    env: {},
    queueDirectory: slow.queue,
    settleMs: 20,
    fetch: (() => {
      inFlight();
      return new Promise<Response>(() => {});
    }) as typeof fetch,
  });
  session.start({ command: "scorecard" }, slow.root);
  await session.finish(0);
  // The process exits here; what a request in flight leaves on disk:
  await called;
  const state = await readQueueState(slow.queue);
  expect(state.lastFailure?.reason).toBe("aborted at exit");
  expect(state.lastAttemptAt).toBeDefined();
  expect(await queuedFiles(slow.queue)).toHaveLength(2);

  const quick = await fixture(true);
  await enqueue(quick.queue, { kind: "run", run: sampleRun() });
  const [seeded] = await queuedFiles(quick.queue);
  const graced = createReportSession({
    cwd: quick.root,
    env: {},
    queueDirectory: quick.queue,
    fetch: (async () => {
      await new Promise((done) => setTimeout(done, 50));
      return new Response("{}", { status: 202 });
    }) as typeof fetch,
  });
  graced.start({ command: "scorecard" }, quick.root);
  await graced.finish(0);
  const sent = await readQueueState(quick.queue);
  expect(sent.lastSentAt).toBeDefined();
  expect(sent.lastFailure).toBeUndefined();
  // This command's own run may or may not have gone with it.
  expect(await queuedFiles(quick.queue)).not.toContain(seeded);
});

test("the queue state drops a failure whose reason is not a known class", async () => {
  const queue = join(await temporary("idiom-report-state-"), "reports");
  for (const lastFailure of [
    { at: "2026-12-10T12:00:00.000Z", reason: "refused https://x/?a=b" },
    { at: "yesterday", reason: "timeout" },
  ]) {
    await writeQueueState(queue, { lastFailure });
    expect((await readQueueState(queue)).lastFailure).toBeUndefined();
  }
});

test("nextSendAt and sendDue agree", () => {
  const now = Date.parse("2026-12-10T12:00:00.000Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const hour = 60 * 60 * 1000;
  const cases: Array<[QueueState, boolean]> = [
    [{}, true],
    [{ lastSentAt: ago(hour) }, false],
    [{ lastSentAt: ago(48 * hour), lastAttemptAt: ago(10 * 60 * 1000) }, false],
    [{ lastSentAt: ago(48 * hour), lastAttemptAt: ago(2 * hour) }, true],
  ];
  for (const [state, due] of cases) {
    expect(sendDue(state, now)).toBe(due);
    expect(nextSendAt(state) <= now).toBe(due);
  }
});
