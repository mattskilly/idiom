// `@mattskilly/idiom/playwright`: the toPassIdiom matcher and a fixture that
// groups every judgement of one `playwright test` invocation into one run.
//
// Imports the runner only through the bare `@playwright/test`, the user's
// own copy (an optional peer, external to this bundle). Never import
// `playwright/test`: a second runner copy refuses to load.
import {
  test as base,
  expect as baseExpect,
  type Page,
} from "@playwright/test";
import { judgeLivePage } from "./judge.js";
import {
  formatFailure,
  parseToPassIdiomOptions,
  shouldUpdateBaseline,
} from "./options.js";
import { finalizeRun, type LiveRun, readLedger } from "./run.js";
import { joinSession, leaveSession } from "./session.js";

export * from "@playwright/test";
export type { ToPassIdiomOptions } from "./options.js";

// Per worker process: whether the fixture is up, and this worker's run.
let fixtureActive = false;
let runPromise: Promise<LiveRun> | undefined;

const session = () => ({ runnerPid: process.ppid, cwd: process.cwd() });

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
      const run = await joined;
      const { last } = await leaveSession(session());
      if (!last) return;
      const done = await finalizeRun(run);
      if ((await readLedger(run)).tuples.length === 0) return;
      process.stdout.write(
        `Idiom run ${run.runId}: ${done.findingCount} finding${done.findingCount === 1 ? "" : "s"} · ${done.htmlReportPath ?? run.runDirectory}\n`,
      );
    },
    { scope: "worker", auto: true },
  ],
});

function isPage(value: unknown): value is Page {
  const candidate = value as Partial<Page> | null | undefined;
  return (
    typeof candidate?.url === "function" &&
    typeof candidate?.context === "function"
  );
}

export const expect = baseExpect.extend({
  async toPassIdiom(received: unknown, options: unknown) {
    if (!isPage(received))
      throw new Error("toPassIdiom expects a Playwright Page: expect(page)");
    const parsed = parseToPassIdiomOptions(options);
    if (fixtureActive) runPromise ??= joinSession(session());
    const run = runPromise === undefined ? undefined : await runPromise;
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
