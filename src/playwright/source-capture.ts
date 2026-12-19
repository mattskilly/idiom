// `idiom check` on a Playwright-sourced state: run the one test that reaches
// it, up to the checkpoint, and capture the test's own page there. Every
// viewport and colour scheme of the state is captured from that one run.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTupleHandoff } from "../capture/spill.js";
import type {
  BrowserTuple,
  TupleFailure,
  TupleResult,
} from "../capture/types.js";
import type { PlaywrightSource } from "../schemas/flow.js";
import {
  type PlaywrightRunner,
  resolvePlaywright,
  runPlaywright,
} from "./discover.js";
import { BATCH_MEMBER_ALLOWANCE_MS, CAPTURE_ENV, LIST_ENV } from "./env.js";
import type { CaptureMember, CaptureRequest } from "./instrument.js";
import type { CaptureReport, TestListing } from "./reporter.js";

/** Playwright's own startup (config load, transform, browser launch) on top of the capture. */
export const SOURCE_CAPTURE_TIMEOUT_MS = 180_000;

export type SourceCaptureOptions = {
  tuple: BrowserTuple;
} & SourceCapturerOptions;

export type SourceCapturerOptions = {
  projectDirectory: string;
  /** Test listings per `<project>\0<file>`, kept for the session. */
  listings?: Map<string, Promise<TestListing>> | undefined;
  resolve?: ((projectDirectory: string) => PlaywrightRunner) | undefined;
  timeoutMs?: number | undefined;
  now?: (() => Date) | undefined;
  /** Reads IDIOM_PLAYWRIGHT_BATCH; defaults to process.env. */
  environment?: NodeJS.ProcessEnv | undefined;
};

export type SourceCapturer = {
  capture(tuple: BrowserTuple): Promise<TupleResult>;
  /** Wait for any run in flight and remove what is left on disk. */
  close(): Promise<void>;
};

export function parseSource(source: PlaywrightSource): {
  file: string;
  line: number;
} {
  return parseLocation(source.playwright);
}

function parseLocation(location: string): { file: string; line: number } {
  const at = location.lastIndexOf(":");
  return {
    file: location.slice(0, at),
    line: Number(location.slice(at + 1)),
  };
}

// A project's Playwright runs share its config, including any webServer.
// Two concurrent `playwright test` runs cannot both start that server, so
// every run against one project directory waits for the previous one.
const projectQueues = new Map<string, Promise<unknown>>();
function serialized<T>(projectDirectory: string, run: () => Promise<T>) {
  const previous = projectQueues.get(projectDirectory) ?? Promise.resolve();
  const next = previous.then(run, run);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  projectQueues.set(projectDirectory, settled);
  void settled.then(() => {
    if (projectQueues.get(projectDirectory) === settled)
      projectQueues.delete(projectDirectory);
  });
  return next;
}

/** The shared test listing's run was cancelled before it produced a listing. */
class ListingCancelled extends Error {}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** One tuple through a throwaway capturer: a run of its own. */
export async function capturePlaywrightSource(
  options: SourceCaptureOptions,
): Promise<TupleResult> {
  const { tuple, ...rest } = options;
  const capturer = createSourceCapture(rest);
  try {
    return await capturer.capture(tuple);
  } finally {
    await capturer.close();
  }
}

/** What one member of a batch ended with: its handoff on disk, or a failure. */
type Outcome = { out: string } | { result: TupleFailure };

type Member = CaptureMember & { key: string };

type Batch = {
  directory: Promise<string>;
  keys: Set<string>;
  outcomes: Map<string, Promise<Outcome>>;
  consumed: Set<string>;
  readers: number;
  settled: boolean;
  /** Replaced by a newer batch of the same state, or the session closed. */
  retired: boolean;
  removed?: Promise<void> | undefined;
  finished: Promise<void>;
};

const memberKey = (
  viewport: { name: string },
  colorScheme: string | undefined,
  tuple: BrowserTuple,
) => `${viewport.name}\0${colorScheme ?? tuple.project.capture.colorScheme}`;

const lastLines = (output: string) =>
  output.trim().split("\n").slice(-5).join(" ");

/**
 * The session's Playwright-sourced captures. The first tuple of a state to
 * arrive runs its test once for every sibling in `tuple.sourceBatch`; the
 * siblings take their results from that run instead of starting their own.
 */
export function createSourceCapture(
  options: SourceCapturerOptions,
): SourceCapturer {
  const { projectDirectory } = options;
  const now = options.now ?? (() => new Date());
  // Diagnostic: IDIOM_PLAYWRIGHT_BATCH=off runs the test once per tuple, as
  // before batching (comparisons and timing). Not a supported setting.
  const batchSetting = (options.environment ?? process.env)
    .IDIOM_PLAYWRIGHT_BATCH;
  const batching = batchSetting !== "off" && batchSetting !== "0";
  const live = new Map<string, Batch>();
  const batches = new Set<Batch>();

  const cleanup = (batch: Batch) => {
    if (
      batch.removed !== undefined ||
      !batch.settled ||
      batch.readers > 0 ||
      (!batch.retired && batch.consumed.size < batch.keys.size)
    )
      return;
    batch.removed = batch.directory.then(
      (directory) => rm(directory, { recursive: true, force: true }),
      () => undefined,
    );
    for (const [key, entry] of live) if (entry === batch) live.delete(key);
    batches.delete(batch);
  };

  const consume = async (
    batch: Batch,
    key: string,
    fail: (message: string) => TupleFailure,
  ): Promise<TupleResult> => {
    batch.consumed.add(key);
    batch.readers += 1;
    try {
      const outcome = await (batch.outcomes.get(key) as Promise<Outcome>);
      if ("result" in outcome) return outcome.result;
      return await readTupleHandoff(outcome.out);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    } finally {
      batch.readers -= 1;
      cleanup(batch);
    }
  };

  return {
    async capture(tuple) {
      const startedAt = now().toISOString();
      const source = (tuple.state as { source?: PlaywrightSource }).source;
      const fail = (message: string): TupleFailure => ({
        ok: false,
        stage: "navigation",
        message,
        console: [],
        mismatches: [],
        startedAt,
        endedAt: now().toISOString(),
      });
      if (source === undefined)
        return fail("the state has no Playwright source");
      if (tuple.stress !== undefined)
        return fail(
          "stress profiles are not supported for Playwright-sourced states",
        );
      if (tuple.signal?.aborted)
        return fail(`${source.playwright}: the capture was cancelled`);
      const key = memberKey(tuple.viewport, tuple.colorScheme, tuple);
      const stateKey = [
        tuple.state.id,
        source.playwright,
        source.testId ?? "",
        source.project ?? "",
      ].join("\0");
      const existing = live.get(stateKey);
      if (
        existing !== undefined &&
        existing.keys.has(key) &&
        !existing.consumed.has(key)
      )
        return consume(existing, key, fail);
      const own = {
        key,
        viewport: {
          width: tuple.viewport.width,
          height: tuple.viewport.height,
        },
        colorScheme: tuple.colorScheme ?? tuple.project.capture.colorScheme,
      };
      const siblings =
        batching &&
        tuple.sourceBatch?.some(
          (entry) =>
            memberKey(entry.viewport, entry.colorScheme, tuple) === key,
        )
          ? tuple.sourceBatch
          : [];
      const members = [own];
      for (const entry of siblings) {
        const sibling = memberKey(entry.viewport, entry.colorScheme, tuple);
        if (members.some((member) => member.key === sibling)) continue;
        members.push({
          key: sibling,
          viewport: {
            width: entry.viewport.width,
            height: entry.viewport.height,
          },
          colorScheme: entry.colorScheme ?? tuple.project.capture.colorScheme,
        });
      }
      // Registered before anything is awaited, so siblings arriving
      // concurrently find this batch instead of starting their own.
      const directory = mkdtemp(join(tmpdir(), "idiom-pw-capture-"));
      const resolvers = new Map<string, (outcome: Outcome) => void>();
      const outcomes = new Map<string, Promise<Outcome>>();
      for (const member of members)
        outcomes.set(
          member.key,
          new Promise<Outcome>((resolve) => resolvers.set(member.key, resolve)),
        );
      const settle = (member: { key: string }, outcome: Outcome) => {
        resolvers.get(member.key)?.(outcome);
        resolvers.delete(member.key);
      };
      const batch: Batch = {
        directory,
        keys: new Set(members.map((member) => member.key)),
        outcomes,
        consumed: new Set(),
        readers: 0,
        settled: false,
        retired: false,
        finished: Promise.resolve(),
      };
      batch.finished = runBatch({
        tuple,
        source,
        directory,
        members,
        settle,
        fail,
      })
        .catch((error: unknown) => {
          const result = fail(
            error instanceof Error ? error.message : String(error),
          );
          for (const member of members) settle(member, { result });
        })
        .finally(() => {
          batch.settled = true;
          cleanup(batch);
        });
      batches.add(batch);
      if (members.length > 1) {
        const previous = live.get(stateKey);
        live.set(stateKey, batch);
        if (previous !== undefined) {
          previous.retired = true;
          cleanup(previous);
        }
      }
      return consume(batch, key, fail);
    },
    async close() {
      await Promise.all([...batches].map((batch) => batch.finished));
      const removals: Array<Promise<void> | undefined> = [];
      for (const batch of [...batches]) {
        batch.retired = true;
        cleanup(batch);
        removals.push(batch.removed);
      }
      await Promise.all(removals);
    },
  };

  async function runBatch(context: {
    tuple: BrowserTuple;
    source: PlaywrightSource;
    directory: Promise<string>;
    members: Array<Omit<Member, "out">>;
    settle: (member: { key: string }, outcome: Outcome) => void;
    fail: (message: string) => TupleFailure;
  }): Promise<void> {
    const { tuple, source, settle, fail } = context;
    const directory = await context.directory;
    const members: Member[] = context.members.map((member, index) => ({
      ...member,
      out: join(directory, index === 0 ? "out" : `t${index}`),
    }));
    const label = source.playwright;
    const cancelled = () => fail(`${label}: the capture was cancelled`);
    const failAll = (result: TupleFailure, which: Member[] = members) => {
      for (const member of which) settle(member, { result });
    };
    const runner = (options.resolve ?? resolvePlaywright)(projectDirectory);
    const { file, line } = parseSource(source);
    const owner =
      source.test === undefined ? undefined : parseLocation(source.test);
    const testFile = owner?.file ?? file;
    // Playwright's positional file filters are regexes, even with a :line
    // selector. Escape only the literal path, preserving that selector below.
    const fileFilter = testFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const project =
      source.project === undefined ? [] : [`--project=${source.project}`];
    const key = `${source.project ?? ""}\0${testFile}`;
    let listings = 0;
    const loadListing = () => {
      const shared = options.listings?.get(key);
      if (shared !== undefined) return shared;
      listings += 1;
      const path = join(directory, `list-${listings}.json`);
      const listing = serialized(projectDirectory, () =>
        runPlaywright({
          runner,
          cwd: projectDirectory,
          args: [
            "test",
            "--list",
            fileFilter,
            ...project,
            "--repeat-each=1",
            `--reporter=${runner.reporter}`,
          ],
          env: { [LIST_ENV]: path },
          signal: tuple.signal,
          timeoutMs: options.timeoutMs ?? SOURCE_CAPTURE_TIMEOUT_MS,
        }),
      ).then(async ({ output, cancelled }) => {
        if (cancelled) throw new ListingCancelled();
        const text = await readFile(path, "utf8").catch(() => undefined);
        if (text === undefined)
          throw new Error(
            `playwright test --list ${testFile} failed: ${lastLines(output)}`,
          );
        return JSON.parse(text) as TestListing;
      });
      options.listings?.set(key, listing);
      listing.catch(() => {
        if (options.listings?.get(key) === listing)
          options.listings.delete(key);
      });
      return listing;
    };
    // The listing is shared across states, under the signal of whichever
    // asked first. When that one was cancelled and this one was not, this
    // state starts its own (the cancelled entry has removed itself).
    let tests: TestListing | undefined;
    while (tests === undefined) {
      try {
        tests = await loadListing();
      } catch (error) {
        if (!(error instanceof ListingCancelled))
          return failAll(
            fail(error instanceof Error ? error.message : String(error)),
          );
        if (tuple.signal?.aborted) return failAll(cancelled());
        // Let the cancelled listing's own cleanup run before retrying.
        await Promise.resolve();
      }
    }
    const candidates = tests.tests
      .filter(
        (test) =>
          test.file === testFile &&
          (source.testId === undefined || test.id === source.testId) &&
          (owner === undefined ? test.line <= line : test.line === owner.line),
      )
      .sort((a, b) => b.line - a.line);
    const enclosing = candidates[0];
    if (enclosing === undefined)
      return failAll(
        fail(
          owner === undefined
            ? `no test encloses ${label}; rerun idiom init --from-playwright`
            : `the owning test at ${source.test} for ${label} was not found; rerun idiom init --from-playwright`,
        ),
      );
    if (candidates.filter((test) => test.line === enclosing.line).length !== 1)
      return failAll(
        fail(
          `multiple tests own ${label}; rerun idiom init --from-playwright to record the owning test identity`,
        ),
      );
    // Verify the title filter against the listing before executing anything.
    // Distinct title paths that stringify identically must fail safely.
    if (
      tests.tests.some(
        (test) =>
          test.id !== enclosing.id &&
          test.project === enclosing.project &&
          test.file === enclosing.file &&
          test.line === enclosing.line &&
          test.grep === enclosing.grep,
      )
    )
      return failAll(fail(`the owning test title for ${label} is ambiguous`));
    const configDir = tests.configDir;
    let runs = 0;
    /** One `playwright test` run capturing `group` at the checkpoint. */
    const run = async (group: Member[]) => {
      runs += 1;
      const first = group[0] as Member;
      const requestPath = join(directory, `request-${runs}.json`);
      const request: CaptureRequest = {
        target: { file: join(configDir, file), line },
        testId: enclosing.id,
        legacyLocation: source.testId === undefined,
        state: tuple.state,
        viewport: first.viewport,
        colorScheme: first.colorScheme,
        projectDirectory,
        out: first.out,
        ...(group.length > 1
          ? {
              tuples: group.map(({ viewport, colorScheme, out }) => ({
                viewport,
                colorScheme,
                out,
              })),
            }
          : {}),
      };
      await writeFile(requestPath, JSON.stringify(request));
      const result = await serialized(projectDirectory, () =>
        runPlaywright({
          runner,
          cwd: projectDirectory,
          args: [
            "test",
            `${fileFilter}:${enclosing.line}`,
            ...project,
            `--grep=${enclosing.grep}`,
            "--workers=1",
            "--retries=0",
            "--repeat-each=1",
            `--reporter=${runner.reporter}`,
            "--update-snapshots=none",
          ],
          env: { [CAPTURE_ENV]: requestPath },
          signal: tuple.signal,
          timeoutMs:
            (options.timeoutMs ?? SOURCE_CAPTURE_TIMEOUT_MS) +
            (group.length - 1) * BATCH_MEMBER_ALLOWANCE_MS,
        }),
      );
      const report = await readFile(join(first.out, "report.json"), "utf8")
        .then((text) => JSON.parse(text) as CaptureReport)
        .catch(() => undefined);
      const done = await Promise.all(
        group.map((member) => exists(join(member.out, "done"))),
      );
      /** The run's failure for a member that has no handoff. */
      const failure = () => {
        if (result.cancelled) return cancelled();
        if (report?.error !== undefined)
          return fail(
            `${label}: the test failed before the checkpoint: ${report.error}`,
          );
        if (report === undefined || report.status === "not-run")
          return fail(
            `${label}: playwright test did not run: ${lastLines(result.output)}`,
          );
        return fail(`the test finished without reaching ${label}`);
      };
      return { cancelled: result.cancelled, report, done, failure };
    };

    tuple.onActivity?.(`playwright test ${testFile}:${enclosing.line}`);
    const first = await run(members);
    // A single member, a cancelled run, or a test that never reached the
    // checkpoint: each member ends with this run, as a run of its own would.
    if (members.length === 1 || first.cancelled || !first.done.some(Boolean)) {
      for (const [index, member] of members.entries())
        settle(
          member,
          first.done[index] ? { out: member.out } : { result: first.failure() },
        );
      return;
    }
    // The test reached the checkpoint. A clean run's handoffs stand. In a run
    // that then failed (an inner deadline such as toPass's cut the captures
    // off), only successful captures stand: the member in flight was written
    // from a page closed under it.
    const rest: Member[] = [];
    for (const [index, member] of members.entries()) {
      const captured =
        first.done[index] === true &&
        (first.report?.error === undefined || (await capturedOk(member.out)));
      if (captured) settle(member, { out: member.out });
      else rest.push(member);
    }
    // Finish the rest one at a time, each from a fresh run, exactly as the
    // per-tuple path would capture it (an older worker captures only the
    // first member, too).
    for (const [index, member] of rest.entries()) {
      if (tuple.signal?.aborted) return failAll(cancelled(), rest.slice(index));
      const alone = { ...member, out: join(directory, `r${runs}`) };
      const rerun = await run([alone]);
      settle(
        member,
        rerun.done[0] ? { out: alone.out } : { result: rerun.failure() },
      );
    }
  }
}

/** Whether a handoff's result is a successful capture (payloads unread). */
async function capturedOk(out: string): Promise<boolean> {
  try {
    const text = await readFile(join(out, "result.json"), "utf8");
    return (JSON.parse(text) as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}
