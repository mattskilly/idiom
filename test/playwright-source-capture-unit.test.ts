import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { BrowserTuple } from "../src/capture/types.js";
import { runPlaywright } from "../src/playwright/discover.js";
import {
  capturePlaywrightSource,
  createSourceCapture,
} from "../src/playwright/source-capture.js";

// A stand-in for `playwright test` whose config has a webServer: a run that
// overlaps another cannot start the server, runs no test and reports not-run.
const fakeCli = `import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const list = process.env.IDIOM_PLAYWRIGHT_LIST;
if (list) {
  writeFileSync(list, JSON.stringify({ configDir: process.cwd(), tests: [
    { id: "t1", file: "tests/shop.spec.mjs", line: 2, title: "cart", project: "", grep: "cart" },
  ] }));
  process.exit(0);
}
const request = JSON.parse(readFileSync(process.env.IDIOM_PLAYWRIGHT_CAPTURE, "utf8"));
mkdirSync(request.out, { recursive: true });
const lock = join(process.cwd(), "server.lock");
try { mkdirSync(lock); } catch {
  console.log("Error: Process from config.webServer was not able to start. Exit code: 1");
  writeFileSync(join(request.out, "report.json"), JSON.stringify({ status: "not-run" }));
  process.exit(1);
}
await new Promise((resolve) => setTimeout(resolve, 300));
writeFileSync(join(request.out, "report.json"), JSON.stringify({ status: "passed" }));
rmdirSync(lock);
`;

const tuple = (viewport: string, signal?: AbortSignal) =>
  ({
    state: {
      id: "cart",
      url: "/gallery",
      source: { playwright: "tests/shop.spec.mjs:5" },
    },
    viewport: { name: viewport, width: 800, height: 600 },
    colorScheme: "light",
    project: { capture: { colorScheme: "light" } },
    navigationUrl: "/gallery",
    signal,
  }) as unknown as BrowserTuple;

test("one project's sourced captures never overlap, and a run that executed no test says why", async () => {
  const root = await mkdtemp(join(tmpdir(), "idiom-source-capture-"));
  try {
    const cli = join(root, "cli.mjs");
    await writeFile(cli, fakeCli);
    const resolve = () => ({ cli, reporter: "list" });
    const capture = (viewport: string) =>
      capturePlaywrightSource({
        tuple: tuple(viewport),
        projectDirectory: root,
        listings: new Map(),
        resolve,
      });
    // Two viewports of one state, started together: both reach the test.
    const results = await Promise.all([capture("desktop"), capture("mobile")]);
    for (const result of results)
      expect(result).toMatchObject({
        ok: false,
        message: "the test finished without reaching tests/shop.spec.mjs:5",
      });
    // Held by someone else: no test runs, and the runner's output is reported.
    await mkdir(join(root, "server.lock"));
    expect(await capture("desktop")).toMatchObject({
      ok: false,
      message: expect.stringMatching(
        /playwright test did not run: .*config\.webServer was not able to start/,
      ),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Lists like the one above; a capture run logs its start and runs long.
const slowCli = `import { appendFileSync, writeFileSync } from "node:fs";
const list = process.env.IDIOM_PLAYWRIGHT_LIST;
if (list) {
  writeFileSync(list, JSON.stringify({ configDir: process.cwd(), tests: [
    { id: "t1", file: "tests/shop.spec.mjs", line: 2, title: "cart", project: "", grep: "cart" },
  ] }));
  process.exit(0);
}
appendFileSync("starts.log", "start\\n");
await new Promise((resolve) => setTimeout(resolve, 5000));
`;

test("a run whose signal is already aborted starts no process", async () => {
  const root = await mkdtemp(join(tmpdir(), "idiom-source-capture-"));
  try {
    const cli = join(root, "cli.mjs");
    const marker = join(root, "started");
    await writeFile(
      cli,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "");`,
    );
    const result = await runPlaywright({
      runner: { cli, reporter: "list" },
      args: [],
      cwd: root,
      env: {},
      signal: AbortSignal.abort(),
    });
    expect(result).toEqual({ code: null, output: "", cancelled: true });
    await expect(readFile(marker)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("cancelling a capture starts none of the queued Playwright runs", async () => {
  const root = await mkdtemp(join(tmpdir(), "idiom-source-capture-"));
  try {
    const cli = join(root, "cli.mjs");
    await writeFile(cli, slowCli);
    const resolve = () => ({ cli, reporter: "list" });
    const controller = new AbortController();
    const listings = new Map();
    const starts = () =>
      readFile(join(root, "starts.log"), "utf8").then(
        (text) => text.split("\n").filter(Boolean).length,
        () => 0,
      );
    const results = Promise.all(
      ["desktop", "tablet", "mobile"].map((viewport) =>
        capturePlaywrightSource({
          tuple: tuple(viewport, controller.signal),
          projectDirectory: root,
          listings,
          resolve,
        }),
      ),
    );
    while ((await starts()) === 0)
      await new Promise((resolve) => setTimeout(resolve, 20));
    const abortedAt = Date.now();
    controller.abort();
    const settled = await results;
    expect(Date.now() - abortedAt).toBeLessThan(2000);
    expect(await starts()).toBe(1);
    for (const result of settled)
      expect(result).toMatchObject({
        ok: false,
        message: "tests/shop.spec.mjs:5: the capture was cancelled",
      });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

// A batch-aware stand-in: `mode.json` in the project says how a capture run
// behaves. Every capture run logs how many members it was asked for.
const batchCli = `import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const list = process.env.IDIOM_PLAYWRIGHT_LIST;
if (list) {
  writeFileSync(list, JSON.stringify({ configDir: process.cwd(), tests: [
    { id: "t1", file: "tests/shop.spec.mjs", line: 2, title: "cart", project: "", grep: "cart" },
  ] }));
  process.exit(0);
}
const { mode, failAlone } = JSON.parse(readFileSync("mode.json", "utf8"));
const request = JSON.parse(readFileSync(process.env.IDIOM_PLAYWRIGHT_CAPTURE, "utf8"));
const top = { viewport: request.viewport, colorScheme: request.colorScheme, out: request.out };
const members = mode === "old" ? [top] : request.tuples ?? [top];
appendFileSync("starts.log", members.length + "\\n");
const name = (m) => m.viewport.width + "x" + m.viewport.height + " " + m.colorScheme;
const write = (m, ok) => {
  mkdirSync(m.out, { recursive: true });
  writeFileSync(join(m.out, "result.json"), JSON.stringify({ ok, message: (ok ? "" : "page closed ") + name(m) }));
  writeFileSync(join(m.out, "done"), "");
};
const report = (value, code) => {
  mkdirSync(request.out, { recursive: true });
  writeFileSync(join(request.out, "report.json"), JSON.stringify(value));
  process.exit(code);
};
if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 5000));
if (mode === "not-run") { console.log("Error: no browser"); report({ status: "not-run" }, 1); }
if (mode === "error") report({ status: "failed", error: "login broke" }, 1);
if (members.length > 1 && mode.startsWith("cut")) {
  if (mode === "cut-first-failed") write(members[0], false);
  else write(members[0], true);
  if (mode === "cut-in-flight") write(members[1], false);
  report({ status: "failed", error: "toPass timed out" }, 1);
}
if (members.length === 1 && failAlone === name(members[0]))
  report({ status: "failed", error: "still broken" }, 1);
for (const m of members) write(m, true);
report({ status: "skipped" }, 0);
`;

const viewports = {
  desktop: { name: "desktop", width: 800, height: 600 },
  mobile: { name: "mobile", width: 390, height: 844 },
};
const batch = [
  { viewport: viewports.desktop, colorScheme: "light" },
  { viewport: viewports.desktop, colorScheme: "dark" },
  { viewport: viewports.mobile, colorScheme: "light" },
  { viewport: viewports.mobile, colorScheme: "dark" },
] as const;
const batchTuple = (
  member: (typeof batch)[number],
  options: { state?: string; signal?: AbortSignal } = {},
) =>
  ({
    state: {
      id: options.state ?? "cart",
      url: "/gallery",
      source: { playwright: "tests/shop.spec.mjs:5" },
    },
    viewport: member.viewport,
    colorScheme: member.colorScheme,
    project: { capture: { colorScheme: "light" } },
    navigationUrl: "/gallery",
    signal: options.signal,
    sourceBatch: batch,
  }) as unknown as BrowserTuple;
const memberName = (member: (typeof batch)[number]) =>
  `${member.viewport.width}x${member.viewport.height} ${member.colorScheme}`;

async function withBatchProject(
  mode: string,
  body: (context: {
    capturer: ReturnType<typeof createSourceCapture>;
    runs: () => Promise<number[]>;
    setMode: (mode: string, failAlone?: string) => Promise<void>;
  }) => Promise<void>,
  environment: NodeJS.ProcessEnv = {},
) {
  const root = await mkdtemp(join(tmpdir(), "idiom-source-batch-"));
  const capturer = createSourceCapture({
    projectDirectory: root,
    listings: new Map(),
    resolve: () => ({ cli: join(root, "cli.mjs"), reporter: "list" }),
    environment,
  });
  try {
    await writeFile(join(root, "cli.mjs"), batchCli);
    const setMode = (mode: string, failAlone?: string) =>
      writeFile(join(root, "mode.json"), JSON.stringify({ mode, failAlone }));
    await setMode(mode);
    const runs = () =>
      readFile(join(root, "starts.log"), "utf8").then(
        (text) => text.split("\n").filter(Boolean).map(Number),
        () => [],
      );
    await body({ capturer, runs, setMode });
  } finally {
    await capturer.close();
    await rm(root, { recursive: true, force: true });
  }
}

const captureAll = (
  capturer: ReturnType<typeof createSourceCapture>,
  options?: { state?: string; signal?: AbortSignal },
) =>
  Promise.all(
    batch.map((member) => capturer.capture(batchTuple(member, options))),
  );

test("a sourced state's tuples come from one test run, each with its own capture", async () => {
  await withBatchProject("ok", async ({ capturer, runs }) => {
    const [first, ...others] = batch;
    const lead = await capturer.capture(batchTuple(first));
    // Siblings that arrive after the batch finished start nothing.
    const later = await Promise.all(
      others.map((member) => capturer.capture(batchTuple(member))),
    );
    expect(await runs()).toEqual([4]);
    for (const [index, result] of [lead, ...later].entries())
      expect(result).toEqual({
        ok: true,
        message: memberName(batch[index] as (typeof batch)[number]),
      });
  });
});

test("a failed run fails every tuple of its state with the runner's output, and the next state still runs", async () => {
  for (const [mode, message] of [
    ["not-run", /playwright test did not run: .*no browser/],
    ["error", /the test failed before the checkpoint: login broke/],
  ] as const)
    await withBatchProject(mode, async ({ capturer, runs, setMode }) => {
      for (const result of await captureAll(capturer))
        expect(result).toMatchObject({ ok: false, message });
      expect(await runs()).toEqual([4]);
      await setMode("ok");
      const next = await captureAll(capturer, { state: "checkout" });
      expect(next.every((result) => result.ok)).toBe(true);
      expect(await runs()).toEqual([4, 4]);
    });
});

test("cancelling stops the state's single run and cancels all of its tuples", async () => {
  await withBatchProject("slow", async ({ capturer, runs }) => {
    const controller = new AbortController();
    const results = captureAll(capturer, { signal: controller.signal });
    while ((await runs()).length === 0)
      await new Promise((resolve) => setTimeout(resolve, 20));
    const abortedAt = Date.now();
    controller.abort();
    const settled = await results;
    expect(Date.now() - abortedAt).toBeLessThan(2000);
    expect(await runs()).toEqual([4]);
    for (const result of settled)
      expect(result).toMatchObject({
        ok: false,
        message: "tests/shop.spec.mjs:5: the capture was cancelled",
      });
  });
}, 20_000);

test("tuples a batch did not capture are rerun one at a time", async () => {
  const expectCaptured = (results: Awaited<ReturnType<typeof captureAll>>) =>
    results.forEach((result, index) => {
      expect(result).toEqual({
        ok: true,
        message: memberName(batch[index] as (typeof batch)[number]),
      });
    });
  // An older installed worker captures only the request's top-level tuple.
  await withBatchProject("old", async ({ capturer, runs }) => {
    expectCaptured(await captureAll(capturer));
    expect(await runs()).toEqual([1, 1, 1, 1]);
  });
  // Cut off after the first capture; the member in flight wrote a
  // closed-page failure that must not stand.
  for (const mode of ["cut", "cut-in-flight"])
    await withBatchProject(mode, async ({ capturer, runs }) => {
      expectCaptured(await captureAll(capturer));
      expect(await runs()).toEqual([4, 1, 1, 1]);
    });
  // Nothing in the batch succeeded: every tuple reruns alone.
  await withBatchProject("cut-first-failed", async ({ capturer, runs }) => {
    expectCaptured(await captureAll(capturer));
    expect(await runs()).toEqual([4, 1, 1, 1, 1]);
  });
  // A tuple that fails on its own run reports that run's failure.
  await withBatchProject("cut", async ({ capturer, setMode }) => {
    await setMode("cut", memberName(batch[2]));
    const results = await captureAll(capturer);
    expect(results[2]).toMatchObject({
      ok: false,
      message: expect.stringMatching(/before the checkpoint: still broken/),
    });
    expect(results.filter((result) => result.ok)).toHaveLength(3);
  });
});

test("IDIOM_PLAYWRIGHT_BATCH=off runs the test once per tuple", async () => {
  await withBatchProject(
    "ok",
    async ({ capturer, runs }) => {
      expect((await captureAll(capturer)).every((r) => r.ok)).toBe(true);
      expect(await runs()).toEqual([1, 1, 1, 1]);
    },
    { IDIOM_PLAYWRIGHT_BATCH: "off" },
  );
});
