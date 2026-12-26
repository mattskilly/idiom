import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { scorecardCommand } from "../commands/scorecard.js";
import { readNamedDecisionLog } from "../decisions/named.js";
import { INTERFACE_VERSION } from "../interface/version.js";
import { readLearnedLog } from "../learn/misses.js";
import { coveringCheck } from "../learn/silence.js";
import { ratingTotals, readRatings } from "../rate/store.js";
import {
  MAINTAINER_REPORT_MAX_BYTES,
  MAINTAINER_REPORT_VERSION,
  type MaintainerReport,
  maintainerReportSchema,
  type ReportRun,
  reportCrashSchema,
  reportRuleId,
  reportRunSchema,
} from "../schemas/maintainer-report.js";
import { conditionStorePath, openConditions } from "../unattended/store.js";
import { IDIOM_VERSION } from "../version.js";
import { runNamesNewestFirst } from "./collect.js";
import {
  type QueuedEntry,
  type QueueState,
  reportQueueDirectory,
} from "./queue.js";
import { readReplaySummaries, replaySnapshot } from "./replay.js";

/** The id `idiom report --show` prints while reports are off. */
export const PLACEHOLDER_REPORT_ID = "00000000-0000-4000-8000-000000000000";
const DAY = 86_400_000;
export const SCORECARD_EVERY_MS = 7 * DAY;
const DECISION_RUNS = 100;
const MAX_MISSES = 50;

export type ReportDocument = {
  report: MaintainerReport;
  /** Queue files this document carries; deleted once it is accepted. */
  files: string[];
  /** State to record once this document is accepted. */
  state: Partial<QueueState>;
};

export function osFamily(
  platform: NodeJS.Platform = process.platform,
): MaintainerReport["client"]["os"] {
  return platform === "darwin" || platform === "linux" || platform === "win32"
    ? platform
    : "other";
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

async function withBudget<T>(
  work: Promise<T>,
  ms: number,
): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((done) => {
    timer = setTimeout(() => done(undefined), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work.catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Accepted and rejected totals per rule, resolved against stored findings. */
async function decisionCounts(
  projectDirectory: string,
): Promise<MaintainerReport["decisions"]> {
  const decisions = await readNamedDecisionLog(projectDirectory).catch(
    () => [],
  );
  if (decisions.length === 0) return undefined;
  const rules = new Map<string, string>();
  const reports = resolve(projectDirectory, ".idiom", "reports");
  const names = await runNamesNewestFirst(reports);
  for (const name of names.slice(0, DECISION_RUNS)) {
    let items: unknown;
    try {
      items = JSON.parse(
        await readFile(join(reports, name, "findings.json"), "utf8"),
      );
    } catch {
      continue;
    }
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const rule = reportRuleId(
        typeof item?.rule === "string" ? item.rule : undefined,
      );
      for (const key of [item?.id, item?.fingerprint])
        if (typeof key === "string" && !rules.has(key)) rules.set(key, rule);
    }
  }
  const counts = new Map<string, { accepted: number; rejected: number }>();
  for (const decision of decisions) {
    const rule =
      rules.get(decision.findingId) ??
      rules.get(decision.fingerprint) ??
      "other";
    const entry = counts.get(rule) ?? { accepted: 0, rejected: 0 };
    if (decision.decision === "accept") entry.accepted += 1;
    else entry.rejected += 1;
    counts.set(rule, entry);
  }
  return [...counts]
    .sort(([left], [right]) => left.localeCompare(right))
    .slice(0, 200)
    .map(([rule, entry]) => ({ rule, ...entry }));
}

/** Person ratings as real, wrong and unsure totals per rule; no finding text. */
async function ratingCounts(
  projectDirectory: string,
): Promise<MaintainerReport["ratings"]> {
  const { ratings } = await readRatings(projectDirectory).catch(() => ({
    ratings: [],
  }));
  if (ratings.length === 0) return undefined;
  return ratingTotals(ratings, (rating) => reportRuleId(rating.rule)).slice(
    0,
    200,
  );
}

async function conditionCounts(
  projectDirectory: string,
): Promise<MaintainerReport["conditions"]> {
  try {
    const open = await openConditions(
      await conditionStorePath({ projectDirectory }),
    );
    if (open.length === 0) return undefined;
    const runs = new Map<string, number>();
    for (const entry of open)
      runs.set(entry.cause, (runs.get(entry.cause) ?? 0) + entry.runs);
    return [...runs].map(([cause, count]) => ({
      cause: cause as NonNullable<
        MaintainerReport["conditions"]
      >[number]["cause"],
      runs: count,
    }));
  } catch {
    return undefined;
  }
}

/** Misses a person recorded with `idiom learn` since the last accepted send. */
async function newMisses(
  projectDirectory: string,
  through: string | undefined,
): Promise<{
  misses: MaintainerReport["misses"];
  through?: string;
  recordedAt: string[];
}> {
  const after = through === undefined ? -Infinity : Date.parse(through);
  const entries = (await readLearnedLog(projectDirectory).catch(() => []))
    // Harvested and imported records are machine-found, not a person's miss.
    .filter(
      (entry) =>
        entry.harvest === undefined &&
        entry.import === undefined &&
        Date.parse(entry.recordedAt) > after,
    )
    .sort(
      (left, right) =>
        Date.parse(left.recordedAt) - Date.parse(right.recordedAt),
    )
    .slice(0, MAX_MISSES);
  if (entries.length === 0) return { misses: undefined, recordedAt: [] };
  const misses = entries.map((entry) => {
    const covering = coveringCheck(entry);
    return {
      observation: entry.observation.replace(/\s+/g, " ").trim().slice(0, 500),
      ...(covering === undefined
        ? {}
        : { coveringRule: reportRuleId(covering) }),
      // The reason only: the silence's detail can name selectors and paths.
      ...(entry.silence === undefined ? {} : { silence: entry.silence.reason }),
    };
  });
  const recordedAt = entries.map((entry) => entry.recordedAt);
  const last = recordedAt.at(-1);
  return last === undefined
    ? { misses, recordedAt }
    : { misses, through: last, recordedAt };
}

async function scorecardWeeks(
  projectDirectory: string,
  now: number,
  budgetMs: number,
): Promise<NonNullable<MaintainerReport["scorecard"]> | undefined> {
  const result = await withBudget(
    scorecardCommand({
      project: projectDirectory,
      weeks: "4",
      now: new Date(now),
    }),
    budgetMs,
  );
  if (result === undefined) return undefined;
  const acceptance = new Map(
    result.card.acceptance.weeks.map((week) => [week.week, week]),
  );
  return {
    // Numbers only: never the per-surface breakdown (flow names) or pairs.
    weeks: result.card.weeks
      .filter((week) => /^\d{4}-W\d{2}$/.test(week.week))
      .slice(-12)
      .map((week) => {
        const accepted = acceptance.get(week.week);
        return {
          week: week.week,
          idiom: week.idiom,
          director: week.director,
          total: week.total,
          directorShare: week.directorShare,
          accepted: accepted?.accepted ?? 0,
          rejected: accepted?.rejected ?? 0,
          acknowledged: accepted?.acknowledged ?? 0,
          n: accepted?.n ?? 0,
          rate: accepted?.rate ?? null,
        };
      }),
  };
}

/**
 * Packs queued entries and the project's snapshots into documents of at most
 * 32 KiB. The first document carries the snapshots (decisions, ratings,
 * conditions, new misses, the newest replay counts per import, and the
 * scorecard when a week has passed); each
 * crash is its own document; runs follow oldest first. Every document goes through the
 * schema, so nothing outside it can be sent.
 */
export async function buildReportDocuments(options: {
  projectDirectory: string;
  id: string;
  entries: readonly QueuedEntry[];
  state: QueueState;
  now: number;
  scorecardBudgetMs?: number | undefined;
  /** Where `replay.json` lives; default the project's report queue directory. */
  queueDirectory?: string | undefined;
}): Promise<{ documents: ReportDocument[]; invalid: string[] }> {
  const { projectDirectory, now } = options;
  const header = {
    version: MAINTAINER_REPORT_VERSION,
    generatedAt: new Date(now).toISOString(),
    project: { id: options.id },
    client: {
      idiomVersion: IDIOM_VERSION.slice(0, 40),
      interfaceVersion: INTERFACE_VERSION,
      node: process.versions.node.slice(0, 20),
      os: osFamily(),
    },
  } as const;
  const invalid: string[] = [];
  const runs: Array<{ file: string; run: ReportRun }> = [];
  const crashes: ReportDocument[] = [];
  for (const { file, entry } of options.entries) {
    const run = reportRunSchema.safeParse(entry.run);
    if (!run.success) {
      invalid.push(file);
      continue;
    }
    if (entry.kind === "crash") {
      const crash = reportCrashSchema.safeParse(entry.crash);
      if (!crash.success) {
        invalid.push(file);
        continue;
      }
      crashes.push({
        report: maintainerReportSchema.parse({
          ...header,
          runs: [run.data],
          crash: crash.data,
        }),
        files: [file],
        state: {},
      });
    } else runs.push({ file, run: run.data });
  }

  const snapshot: Partial<MaintainerReport> = {};
  const state: Partial<QueueState> = {};
  const decisions = await decisionCounts(projectDirectory);
  if (decisions !== undefined) snapshot.decisions = decisions;
  const ratings = await ratingCounts(projectDirectory);
  if (ratings !== undefined) snapshot.ratings = ratings;
  const conditions = await conditionCounts(projectDirectory);
  if (conditions !== undefined) snapshot.conditions = conditions;
  const misses = await newMisses(projectDirectory, options.state.missesThrough);
  if (misses.misses !== undefined) snapshot.misses = misses.misses;
  if (misses.through !== undefined) state.missesThrough = misses.through;
  const replay = replaySnapshot(
    await (options.queueDirectory === undefined
      ? reportQueueDirectory(projectDirectory)
      : Promise.resolve(options.queueDirectory)
    )
      .then(readReplaySummaries)
      .catch(() => []),
  );
  if (replay !== undefined) snapshot.replay = replay;
  const lastScorecard =
    options.state.lastScorecardAt === undefined
      ? -Infinity
      : Date.parse(options.state.lastScorecardAt);
  if (now - lastScorecard >= SCORECARD_EVERY_MS) {
    const scorecard = await scorecardWeeks(
      projectDirectory,
      now,
      options.scorecardBudgetMs ?? 1000,
    );
    if (scorecard !== undefined) {
      snapshot.scorecard = scorecard;
      state.lastScorecardAt = new Date(now).toISOString();
    }
  }

  // Snapshots fit one document: later misses wait for the next send.
  while (
    bytes({ ...header, runs: [], ...snapshot }) > MAINTAINER_REPORT_MAX_BYTES
  ) {
    if (snapshot.misses !== undefined && snapshot.misses.length > 1) {
      snapshot.misses = snapshot.misses.slice(0, -1);
      state.missesThrough = misses.recordedAt[snapshot.misses.length - 1];
    } else if (
      snapshot.decisions !== undefined &&
      snapshot.decisions.length > 1
    )
      snapshot.decisions = snapshot.decisions.slice(0, -1);
    else if (snapshot.ratings !== undefined && snapshot.ratings.length > 1)
      snapshot.ratings = snapshot.ratings.slice(0, -1);
    else break;
  }
  const documents: ReportDocument[] = [];
  let current: ReportDocument = {
    report: maintainerReportSchema.parse({ ...header, runs: [], ...snapshot }),
    files: [],
    state,
  };
  for (const { file, run } of runs) {
    const candidate = {
      ...current.report,
      runs: [...current.report.runs, run],
    };
    if (bytes(candidate) <= MAINTAINER_REPORT_MAX_BYTES) {
      current.report = candidate;
      current.files.push(file);
      continue;
    }
    documents.push(current);
    current = {
      report: maintainerReportSchema.parse({ ...header, runs: [run] }),
      files: [file],
      state: {},
    };
    if (bytes(current.report) > MAINTAINER_REPORT_MAX_BYTES) {
      invalid.push(file);
      current = {
        report: maintainerReportSchema.parse({ ...header, runs: [] }),
        files: [],
        state: {},
      };
    }
  }
  documents.push(current);
  return {
    // A crash goes first: it is why a forced send happens.
    documents: [
      ...crashes,
      ...documents.map((document) => ({
        ...document,
        report: maintainerReportSchema.parse(document.report),
      })),
    ],
    invalid,
  };
}
