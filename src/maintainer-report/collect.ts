import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type HostSample, readHost } from "../capture/host-pressure.js";
import {
  type ReportMode,
  type ReportRun,
  type ReportVerdict,
  reportRuleId,
} from "../schemas/maintainer-report.js";
import { findingSeveritySchema } from "../schemas/severity.js";

/**
 * Turns one finished command into a small run entry from facts Idiom already
 * wrote: the exit code, and the `run.json`, `findings.json` and
 * `baseline-comparison.json` of runs this process stored. Never selectors,
 * text, URLs, flow or state names: only counts and rule ids.
 */

/** Stored runs read per command at most: nightly stores one per flow. */
const MAX_RUNS = 50;

/**
 * Stored run directory names, newest first, from the listing alone: no
 * run.json reads and no interrupted-run recovery, so a report never changes
 * a run's state. Readers skip runs not recorded as complete.
 */
export async function runNamesNewestFirst(reports: string): Promise<string[]> {
  try {
    return (await readdir(reports, { withFileTypes: true }))
      .filter(
        (entry) =>
          entry.isDirectory() && /^\d{4}-\d{2}-\d{2}T/.test(entry.name),
      )
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/** `idiom verify` output directories, newest first; a few are enough. */
async function verifyNamesNewestFirst(reports: string): Promise<string[]> {
  try {
    return (await readdir(reports, { withFileTypes: true }))
      .filter(
        (entry) =>
          entry.isDirectory() && /^verify-\d{4}-\d{2}-\d{2}T/.test(entry.name),
      )
      .map((entry) => entry.name)
      .sort()
      .reverse()
      .slice(0, 5);
  } catch {
    return [];
  }
}

export type CommandFacts = { command: string; mode?: ReportMode | undefined };

/** The command name from commander, never argv; a mode for the checking ones. */
export function commandFacts(
  name: string,
  options: { gate?: unknown; changed?: unknown },
): CommandFacts {
  const command = /^[a-z][a-z-]{0,30}$/.test(name) ? name : "other";
  if (command === "check") {
    if (options.gate === true) return { command, mode: "gate" };
    if (options.changed !== undefined && options.changed !== false)
      return { command, mode: "changed" };
    return { command, mode: "check" };
  }
  if (command === "nightly" || command === "watch" || command === "verify")
    return { command, mode: command };
  return { command };
}

/** One-minute load per core, two decimals; null where the OS has none. */
export function hostLoadOf(sample: HostSample = readHost()): number | null {
  if (sample.load === null) return null;
  return Math.round((sample.load[0] / sample.coreCount) * 100) / 100;
}

// The in-process verdict the gate decided but no exit code tells apart.
let verdictNote: "unjudged" | "not-covered" | undefined;

/** Called where the gate decides it could not judge the change. */
export function noteReportVerdict(kind: "unjudged" | "not-covered"): void {
  verdictNote = kind;
}
export function takeReportVerdict(): "unjudged" | "not-covered" | undefined {
  const note = verdictNote;
  verdictNote = undefined;
  return note;
}
export function resetReportVerdict(): void {
  verdictNote = undefined;
}

function verdictFor(
  mode: ReportMode | undefined,
  exitCode: number,
  note: ReportVerdict | undefined,
): ReportVerdict | undefined {
  if (note !== undefined) return note;
  if (mode === undefined) return undefined;
  if (exitCode === 0) return "passed";
  if (exitCode === 1) return "failed";
  if (exitCode === 3) return "deferred";
  return undefined;
}

type RawRun = {
  status?: unknown;
  startedAt?: unknown;
  selected?: Array<{ state?: unknown; viewport?: unknown }>;
  probe?: { intended?: unknown[]; executed?: unknown[] };
  timings?: Record<string, { ms?: unknown } | undefined>;
};

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** When a stored run started: its `run.json` `startedAt`, else the file's mtime. */
async function runStart(directory: string, raw: RawRun): Promise<number> {
  const recorded =
    typeof raw.startedAt === "string" ? Date.parse(raw.startedAt) : Number.NaN;
  if (Number.isFinite(recorded)) return recorded;
  try {
    return (await stat(join(directory, "run.json"))).mtimeMs;
  } catch {
    return 0;
  }
}

const severities = new Set<string>(findingSeveritySchema.options);
const groupKey = (rule: string, severity: string) => `${rule}\0${severity}`;

/** Counts per (rule, severity) from a findings array; nothing else is read. */
function countFindings(items: unknown): Map<string, number> | undefined {
  if (!Array.isArray(items)) return undefined;
  const counts = new Map<string, number>();
  for (const item of items) {
    const severity = (item as { severity?: unknown } | null)?.severity;
    if (typeof severity !== "string" || !severities.has(severity)) continue;
    const rule = (item as { rule?: unknown }).rule;
    const key = groupKey(
      reportRuleId(typeof rule === "string" ? rule : undefined),
      severity,
    );
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export async function collectRun(options: {
  projectDirectory: string;
  facts: CommandFacts;
  exitCode: number;
  startedAt: number;
  endedAt: number;
  hostLoad: number | null;
  verdict?: ReportVerdict | undefined;
}): Promise<ReportRun> {
  const { facts, exitCode } = options;
  const run: ReportRun = {
    at: new Date(options.startedAt).toISOString(),
    command: facts.command,
    ...(facts.mode === undefined ? {} : { mode: facts.mode }),
    exitCode: Math.min(255, Math.max(0, Math.trunc(exitCode))),
    wallMs: Math.max(0, Math.round(options.endedAt - options.startedAt)),
    hostLoad: options.hostLoad,
    findings: [],
  };
  const verdict = verdictFor(facts.mode, exitCode, options.verdict);
  if (verdict !== undefined) run.verdict = verdict;
  const reports = resolve(options.projectDirectory, ".idiom", "reports");
  const names = await runNamesNewestFirst(reports);
  const phases: Record<string, number> = {};
  const states = new Set<string>();
  const viewports = new Set<string>();
  const probe = { intended: 0, executed: 0 };
  const found = new Map<string, number>();
  const fresh = new Map<string, number>();
  let comparedAll = true;
  let stored = 0;
  /** Adds one stored capture; false when it predates this process. */
  const read = async (
    directory: string,
    withFindings: boolean,
  ): Promise<boolean> => {
    const raw = (await readJson(join(directory, "run.json"))) as
      | RawRun
      | undefined;
    if (raw === undefined || typeof raw !== "object") return true;
    if ((await runStart(directory, raw)) < options.startedAt) return false;
    if (raw.status !== undefined && raw.status !== "complete") return true;
    stored += 1;
    for (const phase of ["build", "start", "capture", "probe", "checks"]) {
      const value = raw.timings?.[phase]?.ms;
      if (typeof value === "number" && Number.isFinite(value) && value >= 0)
        phases[phase] = (phases[phase] ?? 0) + Math.round(value);
    }
    for (const tuple of raw.selected ?? []) {
      if (typeof tuple?.state === "string") states.add(tuple.state);
      if (typeof tuple?.viewport === "string") viewports.add(tuple.viewport);
    }
    probe.intended += raw.probe?.intended?.length ?? 0;
    probe.executed += raw.probe?.executed?.length ?? 0;
    if (!withFindings) return true;
    const counts = countFindings(
      await readJson(join(directory, "findings.json")),
    );
    for (const [key, value] of counts ?? [])
      found.set(key, (found.get(key) ?? 0) + value);
    const comparison = (await readJson(
      join(directory, "baseline-comparison.json"),
    )) as { findings?: unknown } | undefined;
    const newer = countFindings(comparison?.findings);
    if (newer === undefined) comparedAll = false;
    for (const [key, value] of newer ?? [])
      fresh.set(key, (fresh.get(key) ?? 0) + value);
    return true;
  };
  // Newest first: the first run older than this process ends the scan.
  for (const name of names.slice(0, MAX_RUNS))
    if (!(await read(join(reports, name), true))) break;
  // `idiom verify` nests its two captures in `verify-<iso>/current-a|b`.
  // Both count toward timings and coverage; findings come from the second,
  // the one verify judges, so a verify run is not counted twice.
  for (const name of await verifyNamesNewestFirst(reports)) {
    const root = join(reports, name);
    await read(join(root, "current-a"), false);
    await read(join(root, "current-b"), true);
  }
  if (stored === 0) return run;
  if (Object.keys(phases).length > 0) run.phases = phases;
  run.states = states.size;
  run.viewports = viewports.size;
  run.probe = probe;
  run.findings = [...found]
    .sort(([left], [right]) => left.localeCompare(right))
    .slice(0, 100)
    .map(([key, count]) => {
      const [rule = "other", severity = "info"] = key.split("\0");
      return {
        rule,
        severity: severity as ReportRun["findings"][number]["severity"],
        count,
        newVsBaseline: comparedAll
          ? Math.min(count, fresh.get(key) ?? 0)
          : null,
      };
    });
  return run;
}
