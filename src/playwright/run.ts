import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  type HeldLock,
  type LockOptions,
  withFileLock,
} from "../baseline/lock.js";
import { defaultRunName } from "../capture/artifacts.js";
import { captureTupleKey, snapshotSource } from "../capture/resolve.js";
import { projectChecksConfig } from "../checks/project-config.js";
import { runDeterministicChecks } from "../checks/registry.js";
import { IdiomError } from "../errors.js";
import { hostIdentity, processStartToken } from "../process-identity.js";
import { writeReviewReports } from "../quick/run.js";
import { loadCaptureRun } from "../review/artifacts.js";
import {
  loadReviewCatalog,
  persistCatalogFindingNames,
} from "../review/catalog.js";
import {
  type FindingDraft,
  finalizeFindingSelection,
  nameFindingDrafts,
  writeFindings,
} from "../review/findings.js";
import {
  FindingNameConflict,
  FindingNamingSession,
  findingNameConflictFailure,
} from "../review/names.js";
import { findingSchema } from "../schemas/finding.js";
import { type ColorScheme, colorSchemeSchema } from "../schemas/project.js";
import { loadProjectContext } from "../validation.js";
import { LIVE_FLOW_ID } from "./state.js";

/**
 * A run many `judgeLivePage` calls write into, possibly from many processes
 * (Playwright workers). Plain strings only, so it can be passed between them.
 */
export type LiveRun = {
  runId: string;
  runDirectory: string;
  projectDirectory: string;
};

export const LEDGER_FILE = "live-run.json";
const LEDGER_LOCK = ".live-run.lock";
export const STAGING_DIRECTORY = ".staging";
/** Intent files of judgements in progress; one a stopped worker left is unfinished. */
export const PENDING_DIRECTORY = ".pending";
/**
 * One JSON record per process that may write to the run: its pid, host and
 * start token (../process-identity.ts). Finalize records itself before it
 * begins, then removes the records it saw as its last step, so a run that
 * still has one was never cleanly finalized after that process joined;
 * ./recover.ts finalizes it once no recorded process can still write.
 */
export const PROCESSES_DIRECTORY = ".processes";
const PROCESSES_LOCK = ".processes.lock";

const processRecordSchema = z
  .object({
    version: z.literal(1),
    pid: z.number().int(),
    host: z.string().min(1),
    /** The process's start token; absent when it could not be read. */
    startedAt: z.string().optional(),
    /** Fresh on every write, so a rewritten record never equals an old one. */
    token: z.string().min(1),
  })
  .strict();

export type RunProcessRecord = z.infer<typeof processRecordSchema>;

export type RunProcessEntry = {
  /** The file name in `.processes/`. */
  name: string;
  raw: string;
  /**
   * The parsed record; `{ pid, legacy: true }` for an empty file named by a
   * pid (the first record format); undefined when unreadable.
   */
  record: RunProcessRecord | { pid: number; legacy: true } | undefined;
};

/** The run's process records; empty when it has none or no directory. */
export async function readRunProcesses(
  run: Pick<LiveRun, "runDirectory">,
): Promise<RunProcessEntry[]> {
  const directory = join(run.runDirectory, PROCESSES_DIRECTORY);
  const names = await readdir(directory);
  const entries: RunProcessEntry[] = [];
  for (const name of names.sort()) {
    if (name.endsWith(".tmp")) continue;
    let raw: string;
    try {
      raw = await readFile(join(directory, name), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      entries.push({ name, raw: "", record: undefined });
      continue;
    }
    if (/^\d+$/.test(name)) {
      entries.push({ name, raw, record: { pid: Number(name), legacy: true } });
      continue;
    }
    if (!name.endsWith(".json")) continue;
    let parsed: ReturnType<typeof processRecordSchema.safeParse> | undefined;
    try {
      parsed = processRecordSchema.safeParse(JSON.parse(raw));
    } catch {
      parsed = undefined;
    }
    entries.push({
      name,
      raw,
      record: parsed?.success === true ? parsed.data : undefined,
    });
  }
  return entries;
}

/**
 * Held briefly by every record write and by finalize's removal of the records
 * it saw, so a process joining during finalize keeps its record.
 */
function withProcessesLock<T>(
  run: Pick<LiveRun, "runDirectory">,
  work: () => Promise<T>,
): Promise<T> {
  return withFileLock(
    join(run.runDirectory, PROCESSES_LOCK),
    {
      waitMs: 60_000,
      staleMs: 120_000,
      pollMs: 10,
      describe: "live run process records",
    },
    work,
  );
}

/**
 * Record processes that may write to the run (idempotent; each write is a
 * fresh record). The run directory must exist.
 */
export async function recordRunProcesses(
  run: Pick<LiveRun, "runDirectory">,
  pids: number[],
  options: {
    /** The recording host; this one by default (a test seam). */
    host?: string | undefined;
    /** Each pid's start token; read from the OS by default (a test seam). */
    startOf?: ((pid: number) => Promise<string | undefined>) | undefined;
  } = {},
): Promise<Array<{ name: string; raw: string }>> {
  const directory = join(run.runDirectory, PROCESSES_DIRECTORY);
  try {
    await mkdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const host = options.host ?? hostIdentity();
  const startOf = options.startOf ?? processStartToken;
  const hostKey = createHash("sha256").update(host).digest("hex").slice(0, 12);
  const records = await Promise.all(
    [...new Set(pids)].map(async (pid) => {
      const startedAt = await startOf(pid);
      const record: RunProcessRecord = {
        version: 1,
        pid,
        host,
        ...(startedAt === undefined ? {} : { startedAt }),
        token: randomUUID(),
      };
      return record;
    }),
  );
  return withProcessesLock(run, async () => {
    const written: Array<{ name: string; raw: string }> = [];
    for (const record of records) {
      const name = `${record.pid}-${hostKey}.json`;
      const raw = `${JSON.stringify(record)}\n`;
      const path = join(directory, name);
      const temporary = `${path}.${record.token}.tmp`;
      try {
        await writeFile(temporary, raw);
        await rename(temporary, path);
        written.push({ name, raw });
      } finally {
        await rm(temporary, { force: true });
      }
    }
    return written;
  });
}

/** The run's ledger is missing or invalid: no finalize can fix it. */
export class LiveLedgerUnreadable extends IdiomError {}

const draftSchema = z
  .object({
    finding: findingSchema,
    selectorHint: z.string(),
    stableOrder: z.number(),
    fingerprintAliases: z.array(z.string()).optional(),
    severityOverride: z.record(z.string(), z.unknown()).optional(),
    kindSeverity: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const entrySchema = z
  .object({
    state: z.string().min(1),
    url: z.string(),
    viewport: z.string().min(1),
    colorScheme: colorSchemeSchema,
    /** Run-relative tuple directory, `/`-separated. */
    directory: z.string().min(1),
    drafts: z.array(draftSchema),
  })
  .strict();

const ledgerSchema = z
  .object({
    version: z.literal(1),
    runId: z.string().min(1),
    startedAt: z.string(),
    source: z.object({ commit: z.string(), dirty: z.boolean() }).strict(),
    tuples: z.array(entrySchema),
    /** States a judgement began and never wrote: its worker stopped. */
    unfinished: z
      .array(
        z
          .object({
            state: z.string().min(1),
            startedAt: z.string(),
            /** The schemes of the state never written. */
            colorSchemes: z.array(colorSchemeSchema).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

const pendingSchema = z
  .object({
    state: z.string().min(1),
    startedAt: z.string(),
    colorSchemes: z.array(colorSchemeSchema).optional(),
  })
  .strict();

type Pending = z.infer<typeof pendingSchema>;

export type LiveLedger = z.infer<typeof ledgerSchema>;
export type LiveLedgerEntry = Omit<z.infer<typeof entrySchema>, "drafts"> & {
  drafts: FindingDraft[];
};

/**
 * A live run writes no run.json: RunLifecycle is single-owner and would mark
 * a run shared across workers interrupted. Without findings.json the run is
 * invisible to the review catalog, `decide --pending` and `rate` until
 * `finalizeRun` writes it; ./recover.ts finalizes a run whose recorded
 * processes are all gone.
 */
export async function openRun(
  options: {
    project?: string | undefined;
    cwd?: string | undefined;
    now?: Date | undefined;
    /** The opening process, recorded in the run; this process by default. */
    pid?: number | undefined;
  } = {},
): Promise<LiveRun> {
  const { projectDirectory } = await loadProjectContext({
    project: options.project,
    cwd: options.cwd,
  });
  const now = options.now ?? new Date();
  const reports = join(projectDirectory, ".idiom", "reports");
  await mkdir(reports, { recursive: true });
  const base = `${defaultRunName(now)}-live`;
  let runId = base;
  let runDirectory = join(reports, runId);
  for (let suffix = 2; ; suffix += 1) {
    try {
      await mkdir(runDirectory);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      runId = `${base}-${suffix}`;
      runDirectory = join(reports, runId);
    }
  }
  const source = await snapshotSource(projectDirectory).catch(() => ({
    commit: "unavailable (live page)",
    dirty: false,
  }));
  // Before the ledger: a run with a ledger always has a process record.
  await recordRunProcesses({ runDirectory }, [options.pid ?? process.pid]);
  const ledger: LiveLedger = {
    version: 1,
    runId,
    startedAt: now.toISOString(),
    source,
    tuples: [],
  };
  await writeLedger(runDirectory, ledger);
  return { runId, runDirectory, projectDirectory };
}

async function writeLedger(
  runDirectory: string,
  ledger: LiveLedger,
): Promise<void> {
  const path = join(runDirectory, LEDGER_FILE);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readLedger(run: LiveRun): Promise<LiveLedger> {
  const path = join(run.runDirectory, LEDGER_FILE);
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new LiveLedgerUnreadable(
      `cannot read live run ${path}: ${error instanceof Error ? error.message : String(error)}; open the run with openRun()`,
    );
  }
  const parsed = ledgerSchema.safeParse(value);
  if (!parsed.success)
    throw new LiveLedgerUnreadable(
      `invalid live run ${path}: ${parsed.error.message}`,
    );
  if (parsed.data.runId !== run.runId)
    throw new LiveLedgerUnreadable(
      `live run ${path} names run ${parsed.data.runId}`,
    );
  return parsed.data;
}

/**
 * How often a holder of the run lock refreshes it; the live finalize and
 * recover locks beat at the same rate.
 */
export const RUN_LOCK_HEARTBEAT_MS = 10_000;

/**
 * A run lock with no refresh for this long is taken over. Equal to the
 * exit-time finalize child's timeout in ./public.ts, which is safe because
 * the bound counts from the holder's last heartbeat, not from when it took
 * the lock: a finalize of any length keeps its lock while it beats.
 */
export const RUN_LOCK_STALE_MS = 120_000;

function withRunLock<T>(
  run: LiveRun,
  overrides: Partial<LockOptions> | undefined,
  work: (held: HeldLock) => Promise<T>,
): Promise<T> {
  return withFileLock(
    join(run.runDirectory, LEDGER_LOCK),
    {
      waitMs: 60_000,
      staleMs: RUN_LOCK_STALE_MS,
      heartbeatMs: RUN_LOCK_HEARTBEAT_MS,
      pollMs: 25,
      describe: "live run",
      ...overrides,
    },
    work,
  );
}

/** A guarded finalize found, under the run lock, that it should not run. */
export class LiveRunNotOrphaned extends IdiomError {}

/** A private directory one judgement stages its tuple in. */
export async function stagingDirectoryFor(run: LiveRun): Promise<string> {
  const directory = join(run.runDirectory, STAGING_DIRECTORY, randomUUID());
  await mkdir(directory, { recursive: true });
  return directory;
}

/**
 * Publish one judged tuple: move its staged state directory into the run and
 * record its drafts, under the run lock. A state and scheme is judged at
 * most once per run, since both would share one tuple directory.
 */
export async function publishLiveTuple(
  run: LiveRun,
  staging: string,
  entry: LiveLedgerEntry,
): Promise<void> {
  try {
    await withRunLock(run, undefined, async (held) => {
      const ledger = await readLedger(run);
      const overlaps = (left: string, right: string) =>
        left === right ||
        left.startsWith(`${right}/`) ||
        right.startsWith(`${left}/`);
      const clash = ledger.tuples.find(
        (tuple) =>
          tuple.state === entry.state &&
          (tuple.colorScheme === entry.colorScheme ||
            overlaps(tuple.directory, entry.directory)),
      );
      if (clash !== undefined)
        throw new IdiomError(
          `state ${JSON.stringify(entry.state)} was already judged in this run (${clash.directory}); give each judgement its own state name`,
        );
      // A publish killed between its move and its ledger write left this
      // directory; the ledger lacks it, so it is a stray, never judged.
      const segments = entry.directory.split("/");
      await rm(join(run.runDirectory, ...segments), {
        recursive: true,
        force: true,
      });
      // Move the first level of the staged tuple path the run lacks: the
      // state, or a viewport or scheme beside ones already judged.
      for (let depth = 1; depth <= segments.length; depth += 1) {
        const relative = segments.slice(0, depth);
        const target = join(run.runDirectory, ...relative);
        if (await exists(target)) continue;
        await rename(join(staging, ...relative), target);
        break;
      }
      ledger.tuples.push(ledgerSchema.shape.tuples.element.parse(entry));
      await held.assertHeld();
      await writeLedger(run.runDirectory, ledger);
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Mark a judgement of `state` in `colorSchemes` as begun. The returned
 * remover clears the mark once the judgement returns or throws; a worker that
 * stops first leaves it, and `finalizeRun` reports every scheme of the state
 * the run never wrote as unfinished.
 */
export async function beginLiveState(
  run: LiveRun,
  state: string,
  colorSchemes: ColorScheme[],
): Promise<() => Promise<void>> {
  const directory = join(run.runDirectory, PENDING_DIRECTORY);
  await mkdir(directory, { recursive: true });
  const path = join(directory, `${randomUUID()}.json`);
  const intent: Pending = {
    state,
    startedAt: new Date().toISOString(),
    colorSchemes,
  };
  await writeFile(path, `${JSON.stringify(intent)}\n`);
  return () => rm(path, { force: true }).catch(() => undefined);
}

type Unfinished = NonNullable<LiveLedger["unfinished"]>[number];

/**
 * The begun judgements the ledger lacks a tuple for: per state, the earliest
 * start and the schemes never written. Candidates are the intent files and
 * the list an earlier finalize carried in the ledger, so a repeated finalize
 * keeps naming a state until a restarted worker writes it. A worker stopped
 * after its last publish wrote every scheme, so its intent drops out.
 */
async function unfinishedStates(
  run: LiveRun,
  tuples: LiveLedger["tuples"],
  carried: Unfinished[],
): Promise<Unfinished[]> {
  const directory = join(run.runDirectory, PENDING_DIRECTORY);
  const names = await readdir(directory).catch(() => [] as string[]);
  const byState = new Map<
    string,
    { startedAt: string; colorSchemes?: Set<ColorScheme> }
  >();
  const add = ({ state, startedAt, colorSchemes }: Pending) => {
    const known = byState.get(state);
    if (known === undefined) {
      byState.set(state, {
        startedAt,
        ...(colorSchemes === undefined
          ? {}
          : { colorSchemes: new Set(colorSchemes) }),
      });
      return;
    }
    if (startedAt < known.startedAt) known.startedAt = startedAt;
    for (const scheme of colorSchemes ?? []) known.colorSchemes?.add(scheme);
  };
  for (const entry of carried) add(entry);
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    let parsed: ReturnType<typeof pendingSchema.safeParse>;
    try {
      parsed = pendingSchema.safeParse(
        JSON.parse(await readFile(join(directory, name), "utf8")),
      );
    } catch {
      continue; // An unreadable intent names no state.
    }
    if (parsed.success) add(parsed.data);
  }
  const unfinished: Unfinished[] = [];
  for (const [state, { startedAt, colorSchemes }] of byState) {
    const written = new Set(
      tuples
        .filter((tuple) => tuple.state === state)
        .map((tuple) => tuple.colorScheme),
    );
    if (colorSchemes === undefined) {
      if (written.size === 0) unfinished.push({ state, startedAt });
      continue;
    }
    const missing = [...colorSchemes]
      .filter((scheme) => !written.has(scheme))
      .sort();
    if (missing.length > 0)
      unfinished.push({ state, startedAt, colorSchemes: missing });
  }
  return unfinished.sort((left, right) =>
    left.state.localeCompare(right.state),
  );
}

/**
 * How an unfinished state is named: the state, with its missing schemes when
 * the run holds some of the state's schemes.
 */
function unfinishedLabel(entry: Unfinished, tuples: LiveLedger["tuples"]) {
  const partial =
    entry.colorSchemes !== undefined &&
    tuples.some((tuple) => tuple.state === entry.state);
  return partial
    ? `${entry.state} (${(entry.colorSchemes ?? []).join(", ")})`
    : entry.state;
}

export type FinalizedLiveRun = {
  runDirectory: string;
  findingsPath: string;
  htmlReportPath?: string | undefined;
  findingCount: number;
  /**
   * States a stopped worker began and never wrote, with the missing schemes
   * in parentheses when the state was written in others. Carried across
   * finalizes until a state is written.
   */
  unfinished: string[];
};

/**
 * Name the run's findings against the project's finding registry, as review
 * does, then write findings.json and the reports. Only now does the run
 * become visible to `idiom decide --pending` and `idiom rate`. A finalize
 * whose run lock is taken meanwhile stops before any further write and
 * rejects with `LockLost`; the run stays with its new holder.
 */
export async function finalizeRun(
  run: LiveRun,
  options: {
    /** Write the reports even for a run that judged nothing (recovery). */
    report?: "always" | undefined;
    /**
     * Called first under the run lock with this process's own record names;
     * when it resolves false, finalize throws LiveRunNotOrphaned (recovery).
     */
    proceed?: ((own: { records: string[] }) => Promise<boolean>) | undefined;
    /** Merged into the `.live-finalize.lock` options (a test seam). */
    finalizeLock?: Partial<LockOptions> | undefined;
    /** Merged into the `.live-run.lock` options (a test seam). */
    runLock?: Partial<LockOptions> | undefined;
  } = {},
): Promise<FinalizedLiveRun> {
  let alreadyRecorded = false;
  let own: Array<{ name: string; raw: string }> = [];
  try {
    const entries = await readRunProcesses(run).catch(() => []);
    alreadyRecorded = entries.some(
      ({ record }) =>
        record?.pid === process.pid &&
        "host" in record &&
        record.host === hostIdentity(),
    );
    own = await recordRunProcesses(run, [process.pid]);
  } catch {
    // Best effort: preserve finalize's existing errors if recording fails.
  }
  try {
    const context = await loadProjectContext({ project: run.projectDirectory });
    return await withRunLock(run, options.runLock, async (runHeld) => {
      if (
        options.proceed !== undefined &&
        !(await options.proceed({ records: own.map(({ name }) => name) }))
      )
        throw new LiveRunNotOrphaned(
          `live run ${run.runDirectory} is no longer orphaned`,
        );
      // First: only these records are removed at the end. A process joining
      // later keeps its record, so the run stays recoverable after it dies.
      const seen = await readRunProcesses(run).catch(() => []);
      let ledger = await readLedger(run);
      // A tuple directory the ledger lacks was moved in by a publish killed
      // before its ledger write: never judged, so it is unfinished.
      const judged = new Set(ledger.tuples.map((tuple) => tuple.directory));
      const strays: Unfinished[] = (await tupleDirectories(run.runDirectory))
        .filter((directory) => !judged.has(directory))
        .map((directory) => {
          const [state = directory, , scheme] = directory.split("/");
          const parsed = colorSchemeSchema.safeParse(scheme);
          return {
            state,
            startedAt: ledger.startedAt,
            ...(parsed.success ? { colorSchemes: [parsed.data] } : {}),
          };
        });
      const pending = await unfinishedStates(run, ledger.tuples, [
        ...(ledger.unfinished ?? []),
        ...strays,
      ]);
      // One list, recomputed on every finalize, behind the ledger, the
      // returned labels and the reports alike.
      if (pending.length > 0 || ledger.unfinished !== undefined) {
        const { unfinished: _previous, ...rest } = ledger;
        ledger = pending.length > 0 ? { ...rest, unfinished: pending } : rest;
        await runHeld.assertHeld();
        await writeLedger(run.runDirectory, ledger);
      }
      const unfinished = pending.map((entry) =>
        unfinishedLabel(entry, ledger.tuples),
      );
      // After the snapshot above and before the finalize lock below; the
      // rejoin-during-finalize test observes this order.
      await runHeld.assertHeld();
      for (const directory of [STAGING_DIRECTORY, PENDING_DIRECTORY])
        await rm(join(run.runDirectory, directory), {
          recursive: true,
          force: true,
        });
      const entries = [...ledger.tuples].sort(
        (left, right) =>
          left.state.localeCompare(right.state) ||
          left.colorScheme.localeCompare(right.colorScheme),
      );
      const ledgerDrafts = entries.flatMap(
        (entry) => entry.drafts as FindingDraft[],
      );
      const { findings, findingsPath } = await withFileLock(
        join(run.projectDirectory, ".idiom", ".live-finalize.lock"),
        {
          waitMs: 60_000,
          staleMs: 120_000,
          heartbeatMs: RUN_LOCK_HEARTBEAT_MS,
          pollMs: 50,
          describe: "live finalize",
          ...options.finalizeLock,
        },
        async (held) => {
          const catalog = await loadReviewCatalog({
            project: run.projectDirectory,
            currentRunDirectory: run.runDirectory,
          }).catch((error: unknown) => {
            if (error instanceof FindingNameConflict)
              throw findingNameConflictFailure(error);
            throw error;
          });
          const naming = new FindingNamingSession(catalog.names);
          const drafts = nameFindingDrafts(naming, ledgerDrafts);
          const selection = finalizeFindingSelection({
            runId: run.runId,
            drafts,
            maxFindings: Number.POSITIVE_INFINITY,
            catalog,
          });
          // The registry is published before any artifact cites a name from it.
          // A finalizer whose lock was taken stops before either write.
          await runHeld.assertHeld();
          await held.assertHeld();
          await persistCatalogFindingNames(catalog);
          const findings = selection.material;
          await runHeld.assertHeld();
          await held.assertHeld();
          return {
            findings,
            findingsPath: await writeFindings(run.runDirectory, findings),
          };
        },
      );
      let htmlReportPath: string | undefined;
      if (
        entries.length > 0 ||
        unfinished.length > 0 ||
        options.report === "always"
      ) {
        // Only the ledger's tuples were judged; the reports show no others.
        const loaded =
          entries.length === 0
            ? { tuples: [], commit: ledger.source.commit }
            : await loadCaptureRun({
                runDirectory: run.runDirectory,
                expectedFlow: LIVE_FLOW_ID,
              });
        const tuples = loaded.tuples.filter((tuple) =>
          judged.has(tuple.metadataPath.replace(/\/metadata\.json$/, "")),
        );
        const reviewed = runDeterministicChecks(
          tuples,
          tuples.map((tuple) =>
            captureTupleKey({
              state: tuple.state,
              viewport: tuple.viewport,
              colorScheme: tuple.colorScheme ?? "light",
            }),
          ),
          await projectChecksConfig(context),
        );
        await runHeld.assertHeld();
        ({ htmlReportPath } = await writeReviewReports(run.runDirectory, {
          flow: LIVE_FLOW_ID,
          commit: loaded.commit,
          findings,
          tuples,
          coverage: reviewed.coverage,
          captureCoverage: reviewed.captureCoverage,
          outcome: { kind: "deterministic-only" },
          unjudgedStates: unfinished,
        }));
      }
      // Last, after every report: a run that still has a process record was
      // never cleanly finalized after that process joined.
      await runHeld.assertHeld();
      await removeSeenProcesses(run, seen);
      return {
        runDirectory: run.runDirectory,
        findingsPath,
        ...(htmlReportPath === undefined ? {} : { htmlReportPath }),
        findingCount: findings.length,
        unfinished,
      };
    });
  } catch (error) {
    // A failed recoverer must not hide the run from its own next scan.
    // Keep an existing worker record, and remove only our unchanged write.
    if (!alreadyRecorded && own.length > 0)
      await removeSeenProcesses(run, own).catch(() => undefined);
    throw error;
  }
}

/**
 * Remove the records finalize saw when it began, each only while unchanged,
 * then the directory once empty.
 */
async function removeSeenProcesses(
  run: LiveRun,
  seen: Array<Pick<RunProcessEntry, "name" | "raw">>,
): Promise<void> {
  const directory = join(run.runDirectory, PROCESSES_DIRECTORY);
  await withProcessesLock(run, async () => {
    for (const { name, raw } of seen) {
      const path = join(directory, name);
      const now = await readFile(path, "utf8").catch(() => undefined);
      if (now === raw) await rm(path, { force: true });
    }
    try {
      await rmdir(directory);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST")
        throw error;
    }
  });
}

/**
 * Run-relative, `/`-separated directories holding tuple metadata, at
 * `state/viewport` or `state/viewport/scheme`, as `loadCaptureRun` walks.
 */
async function tupleDirectories(runDirectory: string): Promise<string[]> {
  const subdirectories = async (path: string) =>
    (await readdir(path, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
  const found: string[] = [];
  for (const state of await subdirectories(runDirectory))
    for (const viewport of await subdirectories(join(runDirectory, state))) {
      if (await exists(join(runDirectory, state, viewport, "metadata.json"))) {
        found.push(`${state}/${viewport}`);
        continue;
      }
      for (const scheme of await subdirectories(
        join(runDirectory, state, viewport),
      ))
        if (
          await exists(
            join(runDirectory, state, viewport, scheme, "metadata.json"),
          )
        )
          found.push(`${state}/${viewport}/${scheme}`);
    }
  return found;
}
