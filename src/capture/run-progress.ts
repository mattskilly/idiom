import { captureTupleKey } from "./resolve.js";
import type { RunRecord } from "./run-record.js";

type Coordinate = RunRecord["selected"][number];
export type RunPhase = NonNullable<RunRecord["inProgress"]>[number]["phase"];
/** Why a selected tuple holds no final evidence in an interrupted run. */
export type UnfinishedKind =
  | "in-progress"
  | "captured-probe-incomplete"
  | "captured-incomplete"
  | "not-started";
export type UnfinishedTuple = Coordinate & {
  kind: UnfinishedKind;
  phase?: RunPhase;
};
export type RunProgress = {
  total: number;
  finished: Coordinate[];
  inProgress: Array<Coordinate & { phase: RunPhase }>;
  unfinished: UnfinishedTuple[];
};

const bare = (tuple: Coordinate): Coordinate => ({
  state: tuple.state,
  viewport: tuple.viewport,
  colorScheme: tuple.colorScheme,
});

/**
 * Which selected tuples hold the evidence a complete run would publish. A
 * checkpointed tuple counts only when it owed no further work; a record
 * written before `owedTuples` existed trusts only `finalTuples`.
 */
export function runProgress(record: RunRecord): RunProgress {
  const final = new Set(record.finalTuples?.map(captureTupleKey));
  const completed = new Set(record.completedTuples?.map(captureTupleKey));
  const owed = new Map(
    record.owedTuples?.map((tuple) => [captureTupleKey(tuple), tuple.work]),
  );
  const running = new Map(
    record.inProgress?.map((tuple) => [captureTupleKey(tuple), tuple.phase]),
  );
  const tracksOwed = record.owedTuples !== undefined;
  const progress: RunProgress = {
    total: record.selected.length,
    finished: [],
    inProgress: [],
    unfinished: [],
  };
  for (const tuple of record.selected) {
    const key = captureTupleKey(tuple);
    const phase = running.get(key);
    if (phase !== undefined)
      progress.inProgress.push({ ...bare(tuple), phase });
    const work = owed.get(key);
    if (final.has(key) || (tracksOwed && completed.has(key) && !work)) {
      progress.finished.push(bare(tuple));
      continue;
    }
    const kind: UnfinishedKind = completed.has(key)
      ? work === "probe"
        ? "captured-probe-incomplete"
        : "captured-incomplete"
      : phase !== undefined
        ? "in-progress"
        : "not-started";
    progress.unfinished.push({
      ...bare(tuple),
      kind,
      ...(phase === undefined ? {} : { phase }),
    });
  }
  return progress;
}

export function unfinishedMessage(
  kind: UnfinishedKind,
  phase?: RunPhase,
): string {
  switch (kind) {
    case "captured-probe-incomplete":
      return "captured, probe incomplete: the run stopped before this state's probe evidence was final";
    case "captured-incomplete":
      return "captured, incomplete: the run stopped before its retry or design reference finished";
    case "in-progress":
      return `in progress (${phase ?? "capture"}) when the run stopped`;
    case "not-started":
      return "not started: the run stopped first";
  }
}

/** The list a run keeps beside run.json while it is unfinished. */
export function partialReport(record: RunRecord) {
  const progress = runProgress(record);
  const of = (kind: UnfinishedKind) =>
    progress.unfinished
      .filter((tuple) => tuple.kind === kind)
      .map((tuple) => bare(tuple));
  return {
    version: 1 as const,
    incomplete: true as const,
    runId: record.runId,
    flow: record.flow,
    status: record.status,
    updatedAt: record.updatedAt,
    total: progress.total,
    finished: progress.finished,
    capturedProbeIncomplete: of("captured-probe-incomplete"),
    capturedIncomplete: of("captured-incomplete"),
    inProgress: progress.inProgress,
    notStarted: of("not-started"),
  };
}

export function tupleLabel(tuple: Coordinate): string {
  return `${tuple.state}/${tuple.viewport}${tuple.colorScheme === "dark" ? "/dark" : ""}`;
}

/** `""`, or a sentence naming the tuples in progress, for diagnostics. */
export function inProgressSentence(record: RunRecord): string {
  const running = record.inProgress ?? [];
  if (running.length === 0) return "";
  const named = running
    .slice(0, 5)
    .map((tuple) => `${tupleLabel(tuple)} (${tuple.phase})`);
  const more = running.length > 5 ? `, +${running.length - 5} more` : "";
  return ` In progress: ${named.join(", ")}${more}.`;
}

/** What a report shows about a salvaged interrupted run. */
export type ReportIncomplete = {
  cause: string;
  finished: number;
  total: number;
  inProgress: Array<Coordinate & { phase: RunPhase }>;
  unfinished: UnfinishedTuple[];
};

/** One banner sentence, then counts per unfinished kind. */
export function incompleteBanner(incomplete: ReportIncomplete): string[] {
  const running = incomplete.inProgress
    .slice(0, 5)
    .map((tuple) => `${tupleLabel(tuple)} (${tuple.phase})`);
  const more =
    incomplete.inProgress.length > 5
      ? `, +${incomplete.inProgress.length - 5} more`
      : "";
  const counts = (
    [
      ["captured-probe-incomplete", "captured, probe incomplete"],
      ["captured-incomplete", "captured, incomplete"],
      ["in-progress", "in progress"],
      ["not-started", "not started"],
    ] as const
  )
    .map(
      ([kind, label]) =>
        [
          incomplete.unfinished.filter((tuple) => tuple.kind === kind).length,
          label,
        ] as const,
    )
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`);
  return [
    `Incomplete run: ${incomplete.cause}. ${incomplete.finished} of ${incomplete.total} finished.${running.length === 0 ? "" : ` In progress: ${running.join(", ")}${more}.`}`,
    ...(counts.length === 0 ? [] : [`Not judged: ${counts.join(", ")}.`]),
  ];
}
