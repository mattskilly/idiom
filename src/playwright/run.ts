import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { withFileLock } from "../baseline/lock.js";
import { defaultRunName } from "../capture/artifacts.js";
import { captureTupleKey, snapshotSource } from "../capture/resolve.js";
import { projectChecksConfig } from "../checks/project-config.js";
import { runDeterministicChecks } from "../checks/registry.js";
import { IdiomError } from "../errors.js";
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
import { colorSchemeSchema } from "../schemas/project.js";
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
  })
  .strict();

export type LiveLedger = z.infer<typeof ledgerSchema>;
export type LiveLedgerEntry = Omit<z.infer<typeof entrySchema>, "drafts"> & {
  drafts: FindingDraft[];
};

/**
 * A live run writes no run.json: RunLifecycle is single-owner and would mark
 * a run shared across workers interrupted. Without findings.json the run is
 * invisible to the review catalog, `decide --pending` and `rate` until
 * `finalizeRun` writes it.
 */
export async function openRun(
  options: {
    project?: string | undefined;
    cwd?: string | undefined;
    now?: Date | undefined;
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
    throw new IdiomError(
      `cannot read live run ${path}: ${error instanceof Error ? error.message : String(error)}; open the run with openRun()`,
    );
  }
  const parsed = ledgerSchema.safeParse(value);
  if (!parsed.success)
    throw new IdiomError(`invalid live run ${path}: ${parsed.error.message}`);
  if (parsed.data.runId !== run.runId)
    throw new IdiomError(`live run ${path} names run ${parsed.data.runId}`);
  return parsed.data;
}

function withRunLock<T>(run: LiveRun, work: () => Promise<T>): Promise<T> {
  return withFileLock(
    join(run.runDirectory, LEDGER_LOCK),
    { waitMs: 60_000, staleMs: 120_000, pollMs: 25, describe: "live run" },
    work,
  );
}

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
    await withRunLock(run, async () => {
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
      // Move the first level of the staged tuple path the run lacks: the
      // state, or a viewport or scheme beside ones already judged.
      const segments = entry.directory.split("/");
      for (let depth = 1; depth <= segments.length; depth += 1) {
        const relative = segments.slice(0, depth);
        const target = join(run.runDirectory, ...relative);
        if (await exists(target)) continue;
        await rename(join(staging, ...relative), target);
        break;
      }
      ledger.tuples.push(ledgerSchema.shape.tuples.element.parse(entry));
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

export type FinalizedLiveRun = {
  runDirectory: string;
  findingsPath: string;
  htmlReportPath?: string | undefined;
  findingCount: number;
};

/**
 * Name the run's findings against the project's finding registry, as review
 * does, then write findings.json and the reports. Only now does the run
 * become visible to `idiom decide --pending` and `idiom rate`.
 */
export async function finalizeRun(run: LiveRun): Promise<FinalizedLiveRun> {
  const context = await loadProjectContext({ project: run.projectDirectory });
  return withRunLock(run, async () => {
    await rm(join(run.runDirectory, STAGING_DIRECTORY), {
      recursive: true,
      force: true,
    });
    const ledger = await readLedger(run);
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
        pollMs: 50,
        describe: "live finalize",
      },
      async () => {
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
        await persistCatalogFindingNames(catalog);
        const findings = selection.material;
        return {
          findings,
          findingsPath: await writeFindings(run.runDirectory, findings),
        };
      },
    );
    if (entries.length === 0)
      return {
        runDirectory: run.runDirectory,
        findingsPath,
        findingCount: 0,
      };
    const loaded = await loadCaptureRun({
      runDirectory: run.runDirectory,
      expectedFlow: LIVE_FLOW_ID,
    });
    const reviewed = runDeterministicChecks(
      loaded.tuples,
      loaded.tuples.map((tuple) =>
        captureTupleKey({
          state: tuple.state,
          viewport: tuple.viewport,
          colorScheme: tuple.colorScheme ?? "light",
        }),
      ),
      await projectChecksConfig(context),
    );
    const { htmlReportPath } = await writeReviewReports(run.runDirectory, {
      flow: LIVE_FLOW_ID,
      commit: loaded.commit,
      findings,
      tuples: loaded.tuples,
      coverage: reviewed.coverage,
      captureCoverage: reviewed.captureCoverage,
      outcome: { kind: "deterministic-only" },
    });
    return {
      runDirectory: run.runDirectory,
      findingsPath,
      htmlReportPath,
      findingCount: findings.length,
    };
  });
}
