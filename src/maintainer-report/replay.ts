import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type ReportReplay,
  reportReplaySchema,
} from "../schemas/maintainer-report.js";
import { IDIOM_VERSION } from "../version.js";
import { ensureDirectory, writeAtomic } from "./queue.js";

/**
 * The newest `idiom learn --replay` result per import, as counts only, in the
 * report queue directory (the primary checkout's gitignored
 * `.idiom/cache/reports/`). Reports carry these counts without the import's
 * name; nothing here holds row text, selectors, URLs or screenshots.
 */
export const REPLAY_SUMMARY_FILE = "replay.json";
const MAX_REPORTED = 20;

export type ReplaySummary = ReportReplay & { name: string };

/** A replay result's counts: captured = caught + missed; the rest need a capability. */
export function summarizeReplay(
  result: {
    name: string;
    total: number;
    measured: number;
    caught: number;
    missed: number;
    unmeasured: number;
  },
  now: Date,
): ReplaySummary {
  return {
    name: result.name,
    at: now.toISOString(),
    idiomVersion: IDIOM_VERSION.slice(0, 40),
    total: result.total,
    captured: result.measured,
    caught: result.caught,
    missed: result.missed,
    needsCapability: result.unmeasured,
  };
}

/** Summaries on disk, keyed by import name; malformed entries are dropped. */
export async function readReplaySummaries(
  directory: string,
): Promise<ReplaySummary[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(
      await readFile(join(directory, REPLAY_SUMMARY_FILE), "utf8"),
    );
  } catch {
    return [];
  }
  const imports = (raw as { imports?: unknown } | null)?.imports;
  if (imports === null || typeof imports !== "object") return [];
  const summaries: ReplaySummary[] = [];
  for (const [name, entry] of Object.entries(imports)) {
    const parsed = reportReplaySchema.safeParse(entry);
    if (parsed.success) summaries.push({ name, ...parsed.data });
  }
  return summaries;
}

/** Records one summary, replacing that import's previous one. Never throws. */
export async function recordReplaySummary(
  directory: string,
  summary: ReplaySummary,
): Promise<void> {
  try {
    const imports: Record<string, ReportReplay> = {};
    for (const { name, ...entry } of await readReplaySummaries(directory))
      imports[name] = entry;
    const { name, ...entry } = summary;
    imports[name] = entry;
    await ensureDirectory(directory);
    await writeAtomic(
      join(directory, REPLAY_SUMMARY_FILE),
      `${JSON.stringify({ version: 1, imports }, null, 2)}\n`,
    );
  } catch {}
}

/** The report's `replay` field: no names, newest first, at most 20. */
export function replaySnapshot(
  summaries: readonly ReplaySummary[],
): ReportReplay[] | undefined {
  if (summaries.length === 0) return undefined;
  return [...summaries]
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
    .slice(0, MAX_REPORTED)
    .map(({ name: _name, ...entry }) => entry);
}
