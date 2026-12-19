// `@mattskilly/idiom/playwright`: the toPassIdiom matcher and a fixture that
// groups every judgement of one `playwright test` invocation into one run.
//
// Under `idiom init --from-playwright` and `idiom check` on a
// Playwright-sourced state, an environment variable turns on instrumented
// mode (./instrument.ts): `test.step`, `toHaveScreenshot` and `toPassIdiom`
// become checkpoints. Without it, nothing here wraps Playwright.
//
// Imports the runner only through the bare `@playwright/test`, the user's
// own copy (an optional peer, external to this bundle). Never import
// `playwright/test`: a second runner copy refuses to load.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  test as base,
  expect as baseExpect,
  mergeTests as baseMergeTests,
  type Page,
} from "@playwright/test";
import { FINALIZE_ENV, RECOVER_ENV, RUNNER_TOKEN_ENV } from "./env.js";
import {
  checkpoint,
  instrumentMode,
  instrumentStep,
  setCurrentPage,
} from "./instrument.js";
import { judgeLivePage } from "./judge.js";
import {
  formatFailure,
  parseToPassIdiomOptions,
  shouldUpdateBaseline,
} from "./options.js";
import {
  recoverOrphanedLiveRuns,
  recoveryLines,
  startOrphanRecovery,
} from "./recover.js";
import { finalizeRun, type LiveRun, readLedger } from "./run.js";
import {
  announcement,
  type Finalizer,
  finalizeSession,
  joinSession,
  leaveSession,
  registerRunner,
  runnerSessions,
  runnerWorkersAlive,
  unregisterRunner,
} from "./session.js";

export * from "@playwright/test";
export type { ToPassIdiomOptions } from "./options.js";

// Per worker process: whether the fixture is up, and this worker's run.
let fixtureActive = false;
let runPromise: Promise<{ run: LiveRun; finalizer: Finalizer }> | undefined;

const session = () => ({
  runnerPid: process.ppid,
  cwd: process.cwd(),
  runnerToken: process.env[RUNNER_TOKEN_ENV],
});

const instrumented = instrumentMode().kind !== "off";

// Instrumented only: the test's page, for checkpoints at a step's end.
const pageFixture = {
  page: async (
    {
      page,
      storageState,
      baseURL,
    }: {
      page: Page;
      storageState: unknown;
      baseURL: string | undefined;
    },
    use: (page: Page) => Promise<void>,
  ) => {
    setCurrentPage(page, { storageState: storageState !== undefined, baseURL });
    try {
      await use(page);
    } finally {
      setCurrentPage(undefined);
    }
  },
};

export const test = base.extend<
  // biome-ignore lint/complexity/noBannedTypes: Playwright's empty test-fixture slot.
  {},
  // biome-ignore lint/suspicious/noConfusingVoidType: a fixture with no value is typed void.
  { idiomRun: void }
>({
  idiomRun: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the destructuring.
    async ({}, use) => {
      fixtureActive = true;
      try {
        await use();
      } finally {
        fixtureActive = false;
      }
      const joined = runPromise;
      runPromise = undefined;
      if (joined === undefined) return;
      const { run, finalizer } = await joined;
      // The runner process finalizes at exit, after every worker.
      if (finalizer === "runner") return;
      const { last } = await leaveSession(session());
      if (!last) return;
      const done = await finalizeRun(run);
      const line = announcement({
        run,
        done,
        tuples: (await readLedger(run)).tuples.length,
      });
      if (line !== undefined) process.stdout.write(`${line}\n`);
    },
    { scope: "worker", auto: true },
  ],
  ...(instrumented ? (pageFixture as object) : {}),
});
function instrumentTest<T>(test: T): T {
  const target = test as Parameters<typeof instrumentStep>[0] & {
    extend(fixtures: object): unknown;
  };
  instrumentStep(target);
  const extend = target.extend;
  target.extend = (fixtures) => instrumentTest(extend.call(target, fixtures));
  return test;
}
if (instrumented) instrumentTest(test);

// Playwright creates a fresh test object when fixtures are composed, too.
export const mergeTests: typeof baseMergeTests = instrumented
  ? (...tests) => instrumentTest(baseMergeTests(...tests))
  : baseMergeTests;

function isPage(value: unknown): value is Page {
  const candidate = value as Partial<Page> | null | undefined;
  return (
    typeof candidate?.url === "function" &&
    typeof candidate?.context === "function"
  );
}

/** In instrumented mode a visual matcher is a checkpoint that always passes. */
async function instrumentedMatcher(
  isNot: boolean,
  kind: "toHaveScreenshot" | "toPassIdiom",
  received: unknown,
  name: string | undefined,
  record: ReturnType<typeof checkpoint>,
) {
  const locator = received as { page?: () => unknown } | null | undefined;
  const page = isPage(received)
    ? received
    : kind === "toHaveScreenshot" && typeof locator?.page === "function"
      ? locator.page()
      : undefined;
  await record(isPage(page) ? page : undefined);
  return {
    pass: !isNot,
    name: kind,
    message: () =>
      `idiom: ${kind}${name === undefined ? "" : ` ${JSON.stringify(name)}`} is a checkpoint in this run`,
  };
}

function screenshotName(args: unknown[]): string | undefined {
  const [first] = args;
  if (typeof first === "string") return first;
  if (Array.isArray(first) && first.every((part) => typeof part === "string"))
    return first.join("-");
  return undefined;
}

const instrumentedMatchers = {
  async toHaveScreenshot(
    this: { isNot: boolean },
    received: unknown,
    ...args: unknown[]
  ) {
    const name = screenshotName(args);
    const testInfo = base.info();
    return instrumentedMatcher(
      this.isNot,
      "toHaveScreenshot",
      received,
      name,
      checkpoint(testInfo, "toHaveScreenshot", testInfo.title, { name }),
    );
  },
};

export const expect = baseExpect.extend({
  ...(instrumented ? instrumentedMatchers : {}),
  async toPassIdiom(received: unknown, options: unknown) {
    if (instrumented) {
      const state =
        typeof (options as { state?: unknown } | undefined)?.state === "string"
          ? (options as { state: string }).state
          : undefined;
      const testInfo = base.info();
      return instrumentedMatcher(
        this.isNot,
        "toPassIdiom",
        received,
        state,
        checkpoint(testInfo, "toPassIdiom", testInfo.title, { name: state }),
      );
    }
    if (!isPage(received))
      throw new Error("toPassIdiom expects a Playwright Page: expect(page)");
    const parsed = parseToPassIdiomOptions(options);
    if (fixtureActive) runPromise ??= joinSession(session());
    const run = runPromise === undefined ? undefined : (await runPromise).run;
    const update = shouldUpdateBaseline(
      process.env,
      base.info().config.updateSnapshots,
    );
    const result = await judgeLivePage({
      page: received,
      ...parsed,
      run,
      update,
    });
    const runId = run?.runId ?? result.runDirectory.split(/[\\/]/).at(-1) ?? "";
    if (update)
      return {
        pass: !this.isNot,
        name: "toPassIdiom",
        message: () =>
          `Recorded Idiom's baseline for state ${JSON.stringify(parsed.state)} (run ${runId})`,
      };
    return {
      pass: result.pass,
      name: "toPassIdiom",
      message: () =>
        result.pass
          ? `expected state ${JSON.stringify(parsed.state)} to have new Idiom findings`
          : formatFailure({
              state: parsed.state,
              runId,
              findings: result.newFindings,
            }),
    };
  },
});

export default test;

const RUNNER_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Whether no worker can still write: Playwright watches SIGINT for the whole
 * task run (our own listener is the one other), and every worker that joined
 * this runner's run has exited. Other child processes (the HTML reporter's
 * `open --wait-apps`, a web server) don't count.
 */
function runIsOver(pid: number): boolean {
  return process.listenerCount("SIGINT") <= 1 && !runnerWorkersAlive({ pid });
}

// Finalizing at the runner's exit. An `exit` handler runs only synchronous
// code and finalizing is async, so the handler runs this same bundle as a
// child process with FINALIZE_ENV naming the session to finalize.
const finalizeTarget = process.env[FINALIZE_ENV];
// Recovering orphaned runs: the runner spawns this bundle with RECOVER_ENV at
// start when it finds any (./recover.ts).
const recoverTarget = process.env[RECOVER_ENV];
const runnerGuard = Symbol.for("idiom.playwright.runner");
const registry = globalThis as { [runnerGuard]?: true };
if (finalizeTarget !== undefined && finalizeTarget !== "") {
  void finalizeSession(finalizeTarget)
    .then((finalized) => {
      const line =
        finalized === undefined ? undefined : announcement(finalized);
      if (line !== undefined) process.stdout.write(`${line}\n`);
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `idiom: could not finalize the run: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
} else if (recoverTarget !== undefined && recoverTarget !== "") {
  void recoverOrphanedLiveRuns({ cwd: recoverTarget })
    .then((result) => {
      const { out, err } = recoveryLines(result);
      for (const line of out) process.stdout.write(`${line}\n`);
      for (const line of err) process.stderr.write(`${line}\n`);
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `idiom: could not recover unfinished runs: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    });
} else if (
  process.env.TEST_WORKER_INDEX === undefined &&
  !instrumented &&
  registry[runnerGuard] === undefined
) {
  // Playwright's runner process: it loads test files before forking workers.
  registry[runnerGuard] = true;
  const pid = process.pid;
  try {
    const { token } = registerRunner({ pid });
    // Workers are forked with this environment: the token proves the marker
    // is their runner's, not a killed one's under a reused pid.
    process.env[RUNNER_TOKEN_ENV] = token;
    // Finish runs an earlier, killed runner left; never waited on.
    try {
      startOrphanRecovery({
        cwd: process.cwd(),
        bundle: fileURLToPath(import.meta.url),
      });
    } catch {
      // Recovery is best-effort; this run goes on.
    }
    let finalized = false;
    const finalizeRunner = () => {
      if (finalized) return;
      finalized = true;
      try {
        const bundle = fileURLToPath(import.meta.url);
        for (const path of runnerSessions({ pid }))
          spawnSync(process.execPath, [bundle], {
            env: { ...process.env, [FINALIZE_ENV]: path },
            stdio: "inherit",
            // Matches RUN_LOCK_STALE_MS in ./run.ts; see there.
            timeout: 120_000,
          });
      } catch (error) {
        process.stderr.write(
          `idiom: could not finalize the run: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      } finally {
        try {
          unregisterRunner({ pid });
        } catch {
          // Leftover markers are harmless: their token matches no session.
        }
      }
    };
    process.on("exit", finalizeRunner);
    // A runner that never exits by itself (the HTML reporter serving its
    // report after a failure) ends by a signal, which skips `exit`. Finalize
    // on the signal once the run is over, then let the signal do what it
    // would have done without this listener.
    const onSignal = (signal: NodeJS.Signals) => {
      if (runIsOver(pid)) finalizeRunner();
      if (process.listenerCount(signal) > 1) return;
      for (const name of RUNNER_SIGNALS) process.off(name, onSignal);
      process.kill(process.pid, signal);
    };
    for (const name of RUNNER_SIGNALS) process.on(name, onSignal);
  } catch {
    // No marker: workers fall back to finalizing the run themselves.
  }
}
