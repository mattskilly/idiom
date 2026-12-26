// Helpers for scripts/check-gates.mjs: one report for the seven 1.0 gates in
// docs/roadmap.md ("Toward 1.0"). Loaders read each gate's existing evidence
// (files, or the built CLI's JSON through an injected `runIdiom`); evaluators
// are pure and turn that evidence into one result per gate. Tested offline by
// test/check-gates.test.ts.
//
// Gates 1-4 read a dogfood project. Its path, name, flows, states, run ids
// and import name never reach a result: only counts, rates, dates and the
// generic source labels below do. Gates 1-4 can also read the maintainer
// reports a dogfood sends, from a local clone of the inbox repository; those
// results name report files by their path inside the inbox, whose names carry
// only the random consent id, never the inbox's own path.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SETUP_IDS } from "./check-pipelines-lib.mjs";
import { replaceGeneratedSection as replaceBetween } from "./field-test-lib.mjs";

export const RECORD_VERSION = 1;
export const STALE_DAYS = 7;
const DAY = 86_400_000;
export const FIRST_RUN_TARGET_MS = 300_000;
export const GATE_BUDGET_MS = 180_000;
export const SCORECARD_ARGS = ["scorecard", "--json", "--weeks", "3"];
export const GENERATED_START = "<!-- gates:generated:start -->";
export const GENERATED_END = "<!-- gates:generated:end -->";

export const GATES = [
  {
    gate: 1,
    name: "Catches what the director catches",
    target:
      "replay catches ≥ 60% of measured rows (rows needing a capability counted separately)",
  },
  {
    gate: 2,
    name: "Findings worth acting on",
    target:
      "≥ 80% of director-decided findings accepted, n ≥ 30, last complete week",
  },
  {
    gate: 3,
    name: "Runs in every UI build",
    target:
      "proxy: a kept build run on each of the last 7 days, no quiet unattended gate/watch failure, gate within its 3-minute budget",
  },
  {
    gate: 4,
    name: "Director catches less by eye",
    target:
      "director share falls week over week, and Idiom finds more first than the director in the last complete week",
  },
  {
    gate: 5,
    name: "Stability promise",
    target:
      "stability doc, migration guide, contract test and snapshot present; file-309 and file-310 done",
  },
  {
    gate: 6,
    name: "Works in five pipelines",
    target: "all 5 build setups passed on the latest release",
  },
  {
    gate: 7,
    name: "Easy install, no high-severity bugs",
    target:
      "first finding ≤ 5 min, npm and both plugins on the latest release, no open ticket labelled bug + high-severity (or severity:high)",
  },
];

const SOURCES = {
  1: "dogfood: idiom learn --replay",
  2: "dogfood: idiom scorecard",
  3: "dogfood: kept build runs, conditions.json; docs/gates.json gate-budget",
  4: "dogfood: idiom scorecard",
  5: "repo: docs/stability.md, migration guide, contract test, tracker",
  6: "docs/pipelines.json",
  7: "docs/first-run.json; docs/gates.json surfaces; tracker",
};

export const NOT_CONFIGURED =
  "no dogfood project configured (--project or IDIOM_GATES_PROJECT)";
export const NOT_REACHABLE = "configured dogfood project not reachable";
const CONFIGURE_NEXT =
  "set IDIOM_GATES_PROJECT or pass --project <dogfood checkout>";

/** An error whose message is safe to print: no paths, no dogfood names. */
export class EvidenceError extends Error {}

// ---------------------------------------------------------------- shared

const percent = (value) => `${Math.round(value * 100)}%`;
const target = (gate) => GATES[gate - 1].target;

function result(gate, status, value, date, next = null, extra = {}) {
  return {
    gate,
    name: GATES[gate - 1].name,
    status,
    value,
    target: target(gate),
    evidence: { source: SOURCES[gate], date: date ?? null },
    next: status === "holds" ? null : next,
    ...extra,
  };
}

const unmeasured = (gate, reason, next, extra) =>
  result(gate, "unmeasured", reason, null, next ?? reason, extra);

/** A gate with several parts: fails if any fails, holds only if all hold. */
export function combineParts(parts) {
  if (parts.some((part) => part.status === "fails")) return "fails";
  if (parts.every((part) => part.status === "holds")) return "holds";
  return "unmeasured";
}

/** Compares dotted versions numerically; prerelease suffixes are ignored. */
export function compareVersions(left, right) {
  const parts = (text) =>
    String(text)
      .split("-")[0]
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/**
 * After the verdict: evidence past its bound reads stale, keeping the verdict
 * as lastStatus. `date` bounds dogfood gates (7 days); `version` bounds
 * release-recorded gates (older than the latest release).
 */
export function applyStaleness(gateResult, bound, ctx) {
  if (gateResult.status !== "holds" && gateResult.status !== "fails")
    return gateResult;
  let why = null;
  if (bound.date !== undefined) {
    // Undated evidence (no runs at all) keeps its verdict: nothing has aged.
    const at = Date.parse(bound.date ?? "");
    if (Number.isFinite(at) && ctx.now - at > STALE_DAYS * DAY)
      why = `evidence is ${Math.floor((ctx.now - at) / DAY)} days old (bound ${STALE_DAYS})`;
  }
  if (
    bound.version !== undefined &&
    (bound.version === null ||
      compareVersions(bound.version, ctx.latestVersion) < 0)
  )
    why = `evidence is from ${bound.version ?? "an unknown version"}, latest release is ${ctx.latestVersion}`;
  if (why === null) return gateResult;
  return {
    ...gateResult,
    status: "stale",
    lastStatus: gateResult.status,
    next: `${why}; ${bound.refresh}`,
  };
}

/** Scorecard weeks that have ended by `now`, oldest first. */
export function completeWeeks(weeks, now) {
  return (Array.isArray(weeks) ? weeks : [])
    .filter((week) => {
      const end = Date.parse(week?.end ?? "");
      return Number.isFinite(end) && end <= now;
    })
    .sort((left, right) => Date.parse(left.end) - Date.parse(right.end));
}

// ---------------------------------------------------------------- loaders

/** The dogfood project, or why it cannot be read (never naming the path). */
export function resolveProject(dir) {
  if (dir === undefined || dir === null || String(dir).trim() === "")
    return { reason: NOT_CONFIGURED };
  if (!existsSync(join(dir, ".idiom", "project.json")))
    return { reason: NOT_REACHABLE };
  return { dir };
}

const readJson = (path) => {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
};

function lastRun(path) {
  const record = readJson(path);
  const runs = Array.isArray(record?.runs) ? record.runs : [];
  return runs[runs.length - 1] ?? null;
}

export const loadPipelines = (path) => lastRun(path);
export const loadFirstRun = (path) => lastRun(path);

const RUN_ID = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/;

/** The newest run-id directory under the project's reports, as ISO. */
export function newestRunAt(projectDir) {
  let newest = null;
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const match = RUN_ID.exec(entry.name);
      if (match) {
        const iso = `${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`;
        if (newest === null || iso > newest) newest = iso;
        continue;
      }
      if (entry.name.startsWith(".") && entry.name !== ".builds") continue;
      if (depth < 3) walk(join(dir, entry.name), depth + 1);
    }
  };
  walk(join(projectDir, ".idiom", "reports"), 1);
  return newest;
}

/** When each kept build run was kept (falling back to completedAt). */
export function loadKeptBuilds(projectDir) {
  const root = join(projectDir, ".idiom", "reports", ".builds");
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const dates = [];
  for (const name of names) {
    try {
      const build = JSON.parse(
        readFileSync(join(root, name, "build.json"), "utf8"),
      );
      const at = build.keptAt ?? build.completedAt;
      if (typeof at === "string" && Number.isFinite(Date.parse(at)))
        dates.push(at);
    } catch {}
  }
  return dates.sort();
}

export function loadConditions(projectDir) {
  const store = readJson(
    join(projectDir, ".idiom", "reports", "conditions.json"),
  );
  return Array.isArray(store?.conditions) ? store.conditions : [];
}

/** The newest decision time in the project's decision log, if any. */
export function newestDecisionAt(projectDir) {
  const path = join(projectDir, ".idiom", "decisions.jsonl");
  if (!existsSync(path)) return null;
  let newest = null;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const record = JSON.parse(line);
      const at = record.recordedAt ?? record.at;
      if (typeof at === "string" && Number.isFinite(Date.parse(at)))
        if (newest === null || Date.parse(at) > Date.parse(newest)) newest = at;
    } catch {}
  }
  return newest;
}

/** Tickets with their state directory, id and labels; null without a tracker. */
export function loadTickets(dir) {
  if (!dir || !existsSync(dir)) return null;
  const tickets = [];
  for (const state of readdirSync(dir, { withFileTypes: true })) {
    if (!state.isDirectory()) continue;
    for (const file of readdirSync(join(dir, state.name))) {
      if (!file.endsWith(".md")) continue;
      const text = readFileSync(join(dir, state.name, file), "utf8");
      const front = /^\+\+\+\n([\s\S]*?)\n\+\+\+/.exec(text)?.[1] ?? "";
      const id = /^id\s*=\s*"([^"]+)"/m.exec(front)?.[1] ?? file.slice(0, -3);
      const list = /^labels\s*=\s*\[([^\]]*)\]/m.exec(front)?.[1] ?? "";
      const labels = [...list.matchAll(/"([^"]*)"/g)].map((match) => match[1]);
      tickets.push({ id, state: state.name, labels });
    }
  }
  return tickets;
}

/** The replay import: the override, else the import with the most rows. */
export function chooseImport(learnedJsonlText, override) {
  if (override) return override;
  const counts = new Map();
  for (const line of (learnedJsonlText ?? "").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const name = JSON.parse(line)?.import?.name;
      if (typeof name === "string" && name !== "")
        counts.set(name, (counts.get(name) ?? 0) + 1);
    } catch {}
  }
  let best = null;
  for (const [name, count] of counts)
    if (best === null || count > best.count) best = { name, count };
  return best?.name ?? null;
}

/** The newest stored sub-measure of a kind for a gate, newest record first. */
export function latestMeasurement(gatesDoc, gate, kind, fresh = []) {
  const own = fresh.filter((entry) => entry.kind === kind);
  if (own.length > 0) return own[own.length - 1];
  const records = Array.isArray(gatesDoc?.records) ? gatesDoc.records : [];
  for (const record of [...records].reverse()) {
    const entry = record.gates?.find((item) => item.gate === gate);
    const found = (entry?.measurements ?? []).filter(
      (item) => item.kind === kind,
    );
    if (found.length > 0) return found[found.length - 1];
  }
  return null;
}

function parseCliJson(response, label) {
  try {
    return JSON.parse(response.stdout);
  } catch {
    throw new EvidenceError(
      `dogfood command failed: idiom ${label} exit ${response.status ?? "?"}`,
    );
  }
}

/** One shared scorecard call for gates 2 and 4. */
export function loadScorecard(projectDir, runIdiom) {
  const response = runIdiom(["--project", projectDir, ...SCORECARD_ARGS]);
  return parseCliJson(response, "scorecard");
}

export function loadReplay(projectDir, importName, runIdiom) {
  const response = runIdiom([
    "--project",
    projectDir,
    "learn",
    "--replay",
    importName,
    "--json",
  ]);
  return parseCliJson(response, "learn --replay");
}

// ---------------------------------------------------------------- inbox
//
// Gates 1-4 can also read the maintainer reports a dogfood sends, from a
// local clone of the inbox repository (`reports/<day>/<project-id>-<stamp>.json`).
// Only that directory is read; nothing here touches the network. The project
// id is the random consent id; results name report files relative to the
// inbox, never the inbox's own path.

export const INBOX_WINDOW_DAYS = 14;
export const NOT_IN_REPORTS = "not in maintainer reports";
const WEEK = 7 * DAY;
const ISO_WEEK = /^(\d{4})-W(\d{2})$/;

/** `2026-W49` → the ISO string of the Monday 00:00 UTC that ends it. */
export function isoWeekEnd(label) {
  const match = ISO_WEEK.exec(String(label ?? ""));
  if (!match) return null;
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (week < 1 || week > 53) return null;
  const jan4 = Date.UTC(year, 0, 4);
  const monday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY;
  const end = monday + week * WEEK;
  // Week 53 exists only when the next year's week 1 starts a week later.
  const nextJan4 = Date.UTC(year + 1, 0, 4);
  const nextMonday =
    nextJan4 - ((new Date(nextJan4).getUTCDay() + 6) % 7) * DAY;
  if (end > nextMonday) return null;
  return new Date(end).toISOString();
}

const byGenerated = (left, right) =>
  Date.parse(left.report.generatedAt) - Date.parse(right.report.generatedAt);

/**
 * The chosen project's valid reports, oldest first, or why there are none.
 * `{ reason: null }` means no inbox is configured. `validate(doc)` returns the
 * parsed report or null; invalid files are skipped and counted.
 */
export function loadInbox(dir, { validate, now, projectId } = {}) {
  if (dir === undefined || dir === null || String(dir).trim() === "")
    return { reason: null };
  const root = join(dir, "reports");
  let days;
  try {
    days = readdirSync(root, { withFileTypes: true });
  } catch {
    return { reason: "inbox not reachable" };
  }
  const all = [];
  let invalid = 0;
  for (const day of days) {
    if (!day.isDirectory()) continue;
    let names;
    try {
      names = readdirSync(join(root, day.name));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      let report = null;
      try {
        report = validate(
          JSON.parse(readFileSync(join(root, day.name, name), "utf8")),
        );
      } catch (error) {
        if (error instanceof EvidenceError) throw error;
        report = null;
      }
      if (!report) {
        invalid += 1;
        continue;
      }
      all.push({ file: `reports/${day.name}/${name}`, report });
    }
  }
  const groups = new Map();
  for (const entry of all) {
    const id = String(entry.report.project.id).toLowerCase();
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(entry);
  }
  let chosen;
  if (projectId) {
    chosen = groups.get(String(projectId).toLowerCase());
    if (!chosen)
      return { reason: "no maintainer reports for --inbox-project", invalid };
  } else {
    let best = null;
    for (const entries of groups.values()) {
      const recent = entries.filter(
        (entry) =>
          now - Date.parse(entry.report.generatedAt) <= INBOX_WINDOW_DAYS * DAY,
      ).length;
      const newest = Math.max(
        ...entries.map((entry) => Date.parse(entry.report.generatedAt)),
      );
      if (
        best === null ||
        recent > best.recent ||
        (recent === best.recent && newest > best.newest)
      )
        best = { entries, recent, newest };
    }
    if (best === null)
      return { reason: "no valid maintainer reports", invalid };
    chosen = best.entries;
  }
  return { reports: [...chosen].sort(byGenerated), invalid, total: all.length };
}

/**
 * The newest report carrying a scorecard, shaped as gates 2 and 4 read it.
 * Weeks that had not ended when that report was generated are dropped: a week
 * partial at send time must not read as complete later.
 */
export function inboxScorecard(inbox) {
  const entry = [...inbox.reports]
    .reverse()
    .find(({ report }) => Array.isArray(report.scorecard?.weeks));
  if (!entry) return { reason: "no scorecard in maintainer reports" };
  const sent = Date.parse(entry.report.generatedAt);
  const weeks = entry.report.scorecard.weeks
    .map((week) => ({ ...week, end: isoWeekEnd(week.week) }))
    .filter((week) => week.end !== null && Date.parse(week.end) <= sent)
    .map((week) => ({
      ...week,
      start: new Date(Date.parse(week.end) - WEEK).toISOString(),
    }));
  return {
    scorecard: { weeks, acceptance: { weeks } },
    date: entry.report.generatedAt,
    file: entry.file,
  };
}

const SNAPSHOT_FIELDS = [
  "decisions",
  "ratings",
  "conditions",
  "misses",
  "scorecard",
];

/** Gate 3's inputs: days with a check or verify run, and open conditions. */
export function inboxRuns(inbox) {
  const seen = new Set();
  const days = new Set();
  let newest = null;
  for (const { file, report } of inbox.reports) {
    for (const run of report.runs ?? []) {
      if (run.command !== "check" && run.command !== "verify") continue;
      const at = Date.parse(run.at);
      if (!Number.isFinite(at)) continue;
      const key = `${run.at}|${run.command}|${run.mode ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const iso = new Date(at).toISOString();
      days.add(iso.slice(0, 10));
      if (newest === null || at > newest.at) newest = { at, iso, file };
    }
  }
  const snapshot = [...inbox.reports]
    .reverse()
    .find(({ report }) =>
      SNAPSHOT_FIELDS.some((field) => report[field] !== undefined),
    );
  return {
    runDays: [...days].sort(),
    quiet: snapshot ? (snapshot.report.conditions?.length ?? 0) : null,
    date: newest?.iso ?? null,
    file: newest?.file ?? inbox.reports[inbox.reports.length - 1]?.file,
  };
}

/**
 * Gate 1's input: the newest report carrying a `learn --replay` summary and,
 * inside it, the import with the most rows (tie: the newest run), shaped as
 * `evaluateGate1` reads a local replay. Dated by the replay's own run.
 */
export function inboxReplay(inbox) {
  const entry = [...inbox.reports]
    .reverse()
    .find(
      ({ report }) => Array.isArray(report.replay) && report.replay.length > 0,
    );
  if (!entry) return { reason: "no replay in maintainer reports" };
  const chosen = [...entry.report.replay].sort(
    (left, right) =>
      right.total - left.total || Date.parse(right.at) - Date.parse(left.at),
  )[0];
  return {
    replay: {
      caught: chosen.caught,
      measured: chosen.captured,
      unmeasured: chosen.needsCapability,
      catchRate: chosen.captured === 0 ? null : chosen.caught / chosen.captured,
    },
    date: chosen.at,
    file: entry.file,
    label: `${entry.file} (replay, Idiom ${chosen.idiomVersion})`,
  };
}

/** A copy of a gate result with another evidence source and extra notes. */
export function withSource(gateResult, source, notes = []) {
  const all = [...(gateResult.notes ?? []), ...notes];
  return {
    ...gateResult,
    evidence: { ...gateResult.evidence, source },
    ...(all.length ? { notes: all } : {}),
  };
}

const addNote = (gateResult, note) => ({
  ...gateResult,
  notes: [...(gateResult.notes ?? []), note],
});

/**
 * One gate from two sources: the one with evidence, or the one with newer
 * evidence when both have some (ties and undated evidence favour the
 * project). A result has evidence when it reached a verdict or carries an
 * evidence date (gate 3 can count run days while its budget is unmeasured).
 * Neither keeps the project's unmeasured text.
 */
export function pickNewer(project, inbox, inboxReason = null) {
  const measured = (item) =>
    item.status !== "unmeasured" || Boolean(item.evidence?.date);
  if (measured(project) && measured(inbox)) {
    const time = (item) => {
      const at = Date.parse(item.evidence?.date ?? "");
      return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
    };
    return time(inbox) > time(project)
      ? addNote(inbox, "source: maintainer reports (newer than --project)")
      : addNote(project, "source: --project (newer than maintainer reports)");
  }
  if (measured(inbox)) return addNote(inbox, "source: maintainer reports");
  if (measured(project)) return project;
  const reason = inboxReason ?? inbox.value;
  return reason ? addNote(project, `maintainer reports: ${reason}`) : project;
}

// ---------------------------------------------------------------- gates

const dogfoodRefresh =
  "the dogfood has no newer runs; check --project points at a current checkout";

export function evaluateGate1(evidence, ctx) {
  if (evidence.reason)
    return unmeasured(1, evidence.reason, evidence.next ?? CONFIGURE_NEXT);
  const replay = evidence.replay ?? {};
  const { caught, measured, unmeasured: needs, catchRate } = replay;
  if (typeof measured !== "number" || measured === 0 || catchRate == null)
    return unmeasured(
      1,
      "no replayable rows",
      "capture the flows the replay names (idiom learn --replay)",
    );
  const value = `${percent(catchRate)} (${caught} of ${measured} measured; ${needs ?? 0} need a capability)`;
  const status = catchRate >= 0.6 ? "holds" : "fails";
  return applyStaleness(
    result(
      1,
      status,
      value,
      evidence.date,
      "close the misses idiom learn --replay lists",
    ),
    { date: evidence.date, refresh: dogfoodRefresh },
    ctx,
  );
}

export function evaluateGate2(evidence, ctx) {
  if (evidence.reason)
    return unmeasured(2, evidence.reason, evidence.next ?? CONFIGURE_NEXT);
  const weeks = completeWeeks(evidence.scorecard?.acceptance?.weeks, ctx.now);
  const last = weeks[weeks.length - 1];
  if (last === undefined)
    return unmeasured(
      2,
      "no complete week in the scorecard window",
      "rerun once a week of decisions is complete",
    );
  if (!last.n)
    return unmeasured(
      2,
      "no director decisions in the window",
      "have the director decide findings (idiom decide accept|reject)",
    );
  const rate = last.rate ?? last.accepted / last.n;
  let status = rate >= 0.8 ? "holds" : "fails";
  let value = `${percent(rate)} accepted at n=${last.n}`;
  let next = "find out why the director rejects findings (idiom scorecard)";
  if (last.n < 30) {
    status = "fails";
    value = `rate ${percent(rate)} at n=${last.n} (needs n ≥ 30)`;
    next = "more director decisions per week (idiom decide)";
  }
  return applyStaleness(
    result(2, status, value, evidence.date, next),
    { date: evidence.date, refresh: dogfoodRefresh },
    ctx,
  );
}

const GATE3_NOTES = [
  "not measured: which builds touched UI; watch handled each merge; baseline advanced on its own",
];

/** How many of the last 7 UTC days (today included) appear in `days`. */
export function daysCovered(days, now) {
  const seen = new Set(days);
  const today = Date.UTC(
    new Date(now).getUTCFullYear(),
    new Date(now).getUTCMonth(),
    new Date(now).getUTCDate(),
  );
  let covered = 0;
  for (let back = 0; back < 7; back += 1)
    if (seen.has(new Date(today - back * DAY).toISOString().slice(0, 10)))
      covered += 1;
  return covered;
}

/**
 * Two evidence forms: the project's `{ keptBuilds, conditions, budget }`, or
 * maintainer reports' `{ source: "inbox", runDays, quiet, date, budget }`
 * (quiet null = no snapshot in the reports).
 */
export function evaluateGate3(evidence, ctx) {
  if (evidence.reason)
    return unmeasured(3, evidence.reason, evidence.next ?? CONFIGURE_NEXT, {
      notes: GATE3_NOTES,
    });
  const inbox = evidence.source === "inbox";
  const kept = evidence.keptBuilds ?? [];
  const covered = daysCovered(
    inbox ? (evidence.runDays ?? []) : kept.map((at) => at.slice(0, 10)),
    ctx.now,
  );
  const quiet = inbox
    ? evidence.quiet
    : (evidence.conditions ?? []).filter(
        (entry) =>
          (entry.mode === "gate" || entry.mode === "watch") &&
          entry.resolvedAt === undefined &&
          entry.ticket === undefined &&
          entry.advisory !== true,
      ).length;
  const budget = evidence.budget;
  const parts = [
    { status: covered === 7 ? "holds" : "fails" },
    { status: quiet == null ? "unmeasured" : quiet === 0 ? "holds" : "fails" },
    {
      status:
        budget == null
          ? "unmeasured"
          : budget.passed && budget.wallMs <= GATE_BUDGET_MS
            ? "holds"
            : "fails",
    },
  ];
  const budgetText =
    budget == null
      ? "gate budget unmeasured"
      : `gate ${(budget.wallMs / 1000).toFixed(1)}s of 180s`;
  const value = inbox
    ? `${covered} of 7 days with a check or verify run; ${quiet == null ? `conditions ${NOT_IN_REPORTS}` : `${quiet} open unattended condition(s)`}; ${budgetText}`
    : `${covered} of 7 days with a kept build run; ${quiet} quiet unattended failure(s); ${budgetText}`;
  const status = combineParts(parts);
  const next =
    status === "unmeasured"
      ? [
          budget == null ? "run bun run check:gates --refresh 3" : null,
          quiet == null
            ? "wait for a maintainer report carrying the conditions snapshot"
            : null,
        ]
          .filter(Boolean)
          .join("; ")
      : [
          covered < 7
            ? inbox
              ? "a check or verify run every day"
              : "a kept build run every day"
            : null,
          quiet > 0
            ? inbox
              ? "ticket or resolve the open unattended conditions"
              : "ticket or resolve quiet gate/watch failures"
            : null,
          parts[2].status === "fails" ? "bring the gate under 3 minutes" : null,
        ]
          .filter(Boolean)
          .join("; ");
  const date = inbox
    ? (evidence.date ?? null)
    : (kept[kept.length - 1] ?? null);
  return applyStaleness(
    result(3, status, value, date, next, { notes: GATE3_NOTES }),
    {
      date,
      refresh: inbox
        ? "no check or verify run in maintainer reports in the last 7 days"
        : "no kept build run in the last 7 days",
    },
    ctx,
  );
}

const shareText = (week) =>
  `director share ${percent(week.directorShare)} (Idiom ${week.idiom}, director ${week.director})`;
const hasData = (week) => week.total > 0 && week.directorShare != null;

export function evaluateGate4(evidence, ctx) {
  if (evidence.reason)
    return unmeasured(4, evidence.reason, evidence.next ?? CONFIGURE_NEXT);
  const weeks = completeWeeks(evidence.scorecard?.weeks, ctx.now);
  if (weeks.length < 2)
    return unmeasured(
      4,
      `needs two complete weeks; scorecard returned ${weeks.length}`,
      "rerun when two complete weeks are in the window",
    );
  const prev = weeks[weeks.length - 2];
  const last = weeks[weeks.length - 1];
  if (!hasData(last))
    return unmeasured(
      4,
      "no findings in the last complete week",
      "record director catches and Idiom findings (idiom scorecard)",
    );
  if (!hasData(prev))
    return unmeasured(
      4,
      `only one complete week has findings; a trend needs two (last week ${shareText(last)}; previous week empty)`,
      "rerun after another complete week",
    );
  const falls = last.directorShare < prev.directorShare;
  const leads = last.idiom > last.director;
  const value = `director share ${percent(prev.directorShare)} → ${percent(last.directorShare)}; last week Idiom ${last.idiom} vs director ${last.director}`;
  return applyStaleness(
    result(
      4,
      falls && leads ? "holds" : "fails",
      value,
      evidence.date,
      "Idiom must find first what the director now catches by eye",
    ),
    { date: evidence.date, refresh: dogfoodRefresh },
    ctx,
  );
}

export function evaluateGate5(evidence) {
  const parts = [
    { status: evidence.stability ? "holds" : "fails", text: "stability doc" },
    {
      status: evidence.migrationGuide ? "holds" : "fails",
      text: evidence.migrationGuide ?? "migration guide",
    },
    {
      status: evidence.contract ? "holds" : "fails",
      text: "contract test and snapshot",
    },
  ];
  const tickets = evidence.tickets;
  const ticketText =
    tickets === null
      ? "tracker unreachable"
      : ["file-309", "file-310"]
          .map((id) => `${id} ${tickets[id] ? "done" : "open"}`)
          .join(", ");
  parts.push({
    status:
      tickets === null
        ? "unmeasured"
        : tickets["file-309"] && tickets["file-310"]
          ? "holds"
          : "fails",
  });
  const missing = parts
    .slice(0, 3)
    .filter((part) => part.status === "fails")
    .map((part) => part.text);
  const value = `${missing.length === 0 ? `present: stability.md, ${evidence.migrationGuide}, contract test` : `missing: ${missing.join(", ")}`}; ${ticketText}`;
  const status = combineParts(parts);
  return result(
    5,
    status,
    value,
    evidence.date,
    status === "unmeasured"
      ? "pass --tickets <tracker dir>"
      : "finish file-309 and file-310, keep the stability files in the repo",
  );
}

export function evaluateGate6(run, ctx) {
  if (!run || !Array.isArray(run.setups))
    return unmeasured(
      6,
      "no docs/pipelines.json record",
      "bun run check:pipelines --model-key-env",
    );
  const byId = new Map(run.setups.map((setup) => [setup.id, setup.status]));
  const notPassed = SETUP_IDS.filter((id) => byId.get(id) !== "passed");
  const passed = SETUP_IDS.length - notPassed.length;
  const value = `${passed} of ${SETUP_IDS.length} passed${notPassed.length ? ` (${notPassed.map((id) => `${id} ${byId.get(id) ?? "missing"}`).join(", ")})` : ""} on ${run.idiomVersion}`;
  const next = notPassed.length
    ? `run ${notPassed.join(", ")}: bun run check:pipelines --model-key-env${notPassed.includes("cursor") ? "; Cursor: --only cursor --cursor-result <file>" : ""}`
    : null;
  return applyStaleness(
    result(
      6,
      notPassed.length ? "fails" : "holds",
      value,
      run.measuredAt,
      next,
    ),
    {
      version: run.idiomVersion ?? null,
      refresh: "bun run check:gates --refresh 6",
    },
    ctx,
  );
}

const OPEN_EXCLUDED = new Set(["done", "closed", "rejected"]);

export function openHighBugs(tickets) {
  return tickets
    .filter(
      (ticket) =>
        !OPEN_EXCLUDED.has(ticket.state) &&
        ticket.labels.includes("bug") &&
        (ticket.labels.includes("high-severity") ||
          ticket.labels.includes("severity:high")),
    )
    .map((ticket) => ticket.id)
    .sort();
}

const reviewText = (run) => {
  const ms = reviewOnlyMs(run);
  return ms === null
    ? " (review time not split)"
    : ` (review alone ${(ms / 1000).toFixed(1)}s)`;
};

/**
 * `idiom quick`'s own time in a first-run record: the one line's `review`
 * phase (0.26.0 on, whose total also holds the npx fetch and the browser
 * self-install), else the `first-finding` step of a 0.25.1-or-earlier run
 * that timed install, browser and first finding as separate steps, else null.
 */
export function reviewOnlyMs(run) {
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  for (const step of steps) {
    const review = step?.phases?.find?.((phase) => phase.id === "review");
    if (typeof review?.ms === "number") return review.ms;
  }
  const ids = steps.map((step) => step?.id);
  const legacy = steps.find((step) => step?.id === "first-finding");
  if (ids.includes("install") && typeof legacy?.ms === "number")
    return legacy.ms;
  return null;
}

export function evaluateGate7(evidence, ctx) {
  const first = evidence.firstRun;
  const surfaces = evidence.surfaces;
  const bugs =
    evidence.tickets === null ? null : openHighBugs(evidence.tickets);
  const parts = [
    {
      status: !first
        ? "unmeasured"
        : first.passed === true && first.totalMs <= FIRST_RUN_TARGET_MS
          ? "holds"
          : "fails",
      text: !first
        ? "first run unmeasured"
        : `first finding ${first.passed ? `in ${(first.totalMs / 1000).toFixed(1)}s` : "failed"} on ${first.idiomVersion}${reviewText(first)}`,
      next: "bun run measure:first-run",
    },
    {
      status: !surfaces ? "unmeasured" : surfaces.passed ? "holds" : "fails",
      text: !surfaces
        ? "surfaces unmeasured"
        : `surfaces ${surfaces.passed ? "serve" : "do not serve"} ${surfaces.version}`,
      next: "bun run check:gates --refresh 7",
    },
    {
      status: bugs === null ? "unmeasured" : bugs.length ? "fails" : "holds",
      text:
        bugs === null
          ? "tracker unreachable"
          : bugs.length
            ? `open high-severity bugs: ${bugs.join(", ")}`
            : "no open high-severity bug",
      next:
        bugs === null
          ? "pass --tickets <tracker dir>"
          : "fix the open high-severity bugs",
    },
  ];
  const status = combineParts(parts);
  const next = parts
    .filter((part) => part.status !== "holds")
    .map((part) => part.next)
    .join("; ");
  const versions = [first?.idiomVersion, surfaces?.version].filter(Boolean);
  const oldest = versions.sort(compareVersions)[0] ?? null;
  return applyStaleness(
    result(
      7,
      status,
      parts.map((part) => part.text).join("; "),
      first?.measuredAt ?? surfaces?.measuredAt,
      next,
    ),
    { version: oldest, refresh: "bun run check:gates --refresh 7" },
    ctx,
  );
}

// ---------------------------------------------------------------- run

const safeReason = (error) =>
  error instanceof EvidenceError
    ? error.message
    : `evidence could not be read (${error?.name ?? "Error"})`;

/**
 * Loads and evaluates every gate. Any loader error makes only that gate
 * unmeasured, with a reason that names no path.
 */
export function evaluateAll(options) {
  const ctx = { now: options.now, latestVersion: options.latestVersion };
  const fresh = options.fresh ?? {};
  const project = resolveProject(options.project);
  const guard = (gate, run) => {
    try {
      return run();
    } catch (error) {
      return unmeasured(gate, safeReason(error));
    }
  };
  const dogfood = (gate, run) =>
    guard(gate, () => {
      if (project.reason) return run({ reason: project.reason });
      return run(null);
    });
  const cliMissing = options.cliAvailable === false;
  let scorecard;
  const sharedScorecard = () => {
    scorecard ??= loadScorecard(project.dir, options.runIdiom);
    return scorecard;
  };
  const noCli = { reason: "built CLI missing", next: "run bun run build" };

  const budget = () =>
    latestMeasurement(options.gatesDoc, 3, "gate-budget", fresh[3]);

  let inbox;
  try {
    inbox = loadInbox(options.inbox, {
      validate: options.validateReport,
      now: options.now,
      projectId: options.inboxProject,
    });
  } catch (error) {
    inbox = { reason: safeReason(error) };
  }
  const inboxUsed = inbox.reason !== null;
  const inboxNote = inbox.reports
    ? `maintainer reports: ${inbox.reports.length} for the chosen project, ${inbox.invalid} invalid file(s) skipped`
    : null;
  // Gates 1-4: the project result, else (or if newer) the reports' result.
  // `shape()` returns the evaluator's evidence plus the report file it names.
  const fromInbox = (gate, project, evaluator, shape) => {
    if (!inboxUsed) return project;
    const own = guard(gate, () => {
      const evidence = inbox.reason ? { reason: inbox.reason } : shape();
      const evaluated = evaluator(evidence, ctx);
      if (evidence.reason) return evaluated;
      return withSource(
        evaluated,
        `maintainer reports: ${evidence.label}`,
        inboxNote ? [inboxNote] : [],
      );
    });
    return pickNewer(project, own, inbox.reason);
  };
  const inboxCard = () => {
    const card = inboxScorecard(inbox);
    return card.reason ? card : { ...card, label: `${card.file} (scorecard)` };
  };

  const gate1 = dogfood(1, (blocked) => {
    if (blocked) return evaluateGate1(blocked, ctx);
    if (cliMissing) return evaluateGate1(noCli, ctx);
    const learned = join(project.dir, ".idiom", "learned.jsonl");
    const name = chooseImport(
      existsSync(learned) ? readFileSync(learned, "utf8") : "",
      options.replayImport,
    );
    if (name === null)
      return evaluateGate1(
        {
          reason: "nothing imported",
          next: "idiom learn --import <catalog>",
        },
        ctx,
      );
    return evaluateGate1(
      {
        replay: loadReplay(project.dir, name, options.runIdiom),
        date: newestRunAt(project.dir),
      },
      ctx,
    );
  });
  // Gate 1 reads the reports only once one carries a replay summary.
  let replayShape = null;
  if (inboxUsed && !inbox.reason) {
    try {
      replayShape = inboxReplay(inbox);
    } catch (error) {
      replayShape = { reason: safeReason(error) };
    }
  }
  const results = [
    !inboxUsed
      ? gate1
      : replayShape === null || replayShape.reason
        ? withSource(gate1, `${gate1.evidence.source} (${NOT_IN_REPORTS})`)
        : fromInbox(1, gate1, evaluateGate1, () => replayShape),
    fromInbox(
      2,
      dogfood(2, (blocked) => {
        if (blocked) return evaluateGate2(blocked, ctx);
        if (cliMissing) return evaluateGate2(noCli, ctx);
        return evaluateGate2(
          {
            scorecard: sharedScorecard(),
            date: newestDecisionAt(project.dir) ?? newestRunAt(project.dir),
          },
          ctx,
        );
      }),
      evaluateGate2,
      inboxCard,
    ),
    fromInbox(
      3,
      dogfood(3, (blocked) => {
        if (blocked) return evaluateGate3(blocked, ctx);
        return evaluateGate3(
          {
            keptBuilds: loadKeptBuilds(project.dir),
            conditions: loadConditions(project.dir),
            budget: budget(),
          },
          ctx,
        );
      }),
      evaluateGate3,
      () => {
        const runs = inboxRuns(inbox);
        return {
          ...runs,
          source: "inbox",
          budget: budget(),
          label: `${runs.file} (check/verify runs); docs/gates.json gate-budget`,
        };
      },
    ),
    fromInbox(
      4,
      dogfood(4, (blocked) => {
        if (blocked) return evaluateGate4(blocked, ctx);
        if (cliMissing) return evaluateGate4(noCli, ctx);
        return evaluateGate4(
          { scorecard: sharedScorecard(), date: newestRunAt(project.dir) },
          ctx,
        );
      }),
      evaluateGate4,
      inboxCard,
    ),
    guard(5, () => {
      const root = options.repoRoot;
      const has = (path) => existsSync(join(root, path));
      const guide = ["docs/migration-1.0.md", "docs/migrating-to-1.md"].find(
        has,
      );
      const tracker = options.ticketsDir;
      const doneDir = tracker ? join(tracker, "done") : null;
      const tickets =
        doneDir && existsSync(doneDir)
          ? Object.fromEntries(
              ["file-309", "file-310"].map((id) => [
                id,
                existsSync(join(doneDir, `${id}.md`)),
              ]),
            )
          : null;
      return evaluateGate5({
        stability: has("docs/stability.md"),
        migrationGuide: guide ?? null,
        contract:
          has("test/interface-contract.test.ts") &&
          has("test/contract/interface.json"),
        tickets,
        date:
          options.gitDate?.(
            [
              "docs/stability.md",
              guide,
              "test/interface-contract.test.ts",
              "test/contract/interface.json",
            ].filter(Boolean),
          ) ?? null,
      });
    }),
    guard(6, () =>
      evaluateGate6(
        loadPipelines(join(options.repoRoot, "docs", "pipelines.json")),
        ctx,
      ),
    ),
    guard(7, () =>
      evaluateGate7(
        {
          firstRun: loadFirstRun(
            join(options.repoRoot, "docs", "first-run.json"),
          ),
          surfaces: latestMeasurement(
            options.gatesDoc,
            7,
            "surfaces",
            fresh[7],
          ),
          tickets: loadTickets(options.ticketsDir),
        },
        ctx,
      ),
    ),
  ];
  return results;
}

// ---------------------------------------------------------------- record

export function buildRecord({ results, version, now, measurements = {} }) {
  return {
    recordedAt: new Date(now).toISOString(),
    idiomVersion: version,
    gates: results.map((item) => ({
      gate: item.gate,
      status: item.status,
      ...(item.lastStatus ? { lastStatus: item.lastStatus } : {}),
      value: item.value,
      target: item.target,
      evidence: item.evidence,
      ...(measurements[item.gate]?.length
        ? { measurements: measurements[item.gate] }
        : {}),
    })),
  };
}

export function appendRecord(existingText, record) {
  let doc = { version: RECORD_VERSION, records: [] };
  if (existingText !== undefined && existingText.trim() !== "") {
    doc = JSON.parse(existingText);
    if (doc?.version !== RECORD_VERSION || !Array.isArray(doc.records))
      throw new Error(
        `unsupported gates record version: ${JSON.stringify(doc?.version)}`,
      );
  }
  doc.records.push(record);
  return `${JSON.stringify(doc, null, 2)}\n`;
}

const STATUS_LABEL = {
  holds: "holds",
  fails: "FAILS",
  unmeasured: "unmeasured",
  stale: "STALE",
};

const statusText = (item) =>
  item.status === "stale"
    ? `${STATUS_LABEL.stale} (last ${item.lastStatus})`
    : STATUS_LABEL[item.status];

function dateText(date, now) {
  if (!date) return "no date";
  const days = Math.floor((now - Date.parse(date)) / DAY);
  return `${date.slice(0, 10)} (${days} day${days === 1 ? "" : "s"} old)`;
}

export const STALE_BOUNDS = `Stale: dogfood gates (1-4) when their newest evidence is over ${STALE_DAYS} days old; release-recorded gates (6, 7) when recorded on an older version than the latest release. Gate 5 reads HEAD and is never stale.`;

export function renderText(results, now) {
  const lines = [];
  for (const item of results) {
    lines.push(`Gate ${item.gate}  ${item.name}: ${statusText(item)}`);
    lines.push(`  value:    ${item.value}`);
    lines.push(`  target:   ${item.target}`);
    lines.push(
      `  evidence: ${item.evidence.source}, ${dateText(item.evidence.date, now)}`,
    );
    for (const note of item.notes ?? []) lines.push(`  note:     ${note}`);
    if (item.next) lines.push(`  next:     ${item.next}`);
    lines.push("");
  }
  const holding = results.filter((item) => item.status === "holds").length;
  lines.push(`${holding} of ${results.length} gates hold.`);
  lines.push(STALE_BOUNDS);
  return lines.join("\n");
}

const cell = (text) => String(text).replaceAll("|", "\\|");

export function renderTable(record) {
  const rows = record.gates.map((item) => {
    const status =
      item.status === "stale" ? `stale (last ${item.lastStatus})` : item.status;
    const date = item.evidence?.date ? item.evidence.date.slice(0, 10) : "-";
    return `| ${item.gate}. ${cell(GATES[item.gate - 1].name)} | ${status} | ${cell(item.value)} | ${cell(item.target)} | ${cell(item.evidence?.source ?? "-")} (${date}) |`;
  });
  return [
    "| Gate | Status | Value | Target | Evidence (date) |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    `Recorded ${record.recordedAt.slice(0, 10)} on ${record.idiomVersion}. Run \`bun run check:gates\` to update.`,
  ].join("\n");
}

export function replaceGeneratedSection(document, generated) {
  return replaceBetween(document, generated, {
    start: GENERATED_START,
    end: GENERATED_END,
    name: "docs/roadmap.md",
  });
}

/** Parses measure-gate's output into a gate-budget sub-measure. */
export function parseMeasureGate(stdout, status, now) {
  const block = stdout.split("Gate run")[1] ?? "";
  const match = /wall clock ([\d.]+)s \(budget/.exec(block);
  return {
    kind: "gate-budget",
    measuredAt: new Date(now).toISOString(),
    wallMs: match ? Math.round(Number(match[1]) * 1000) : null,
    passed: status === 0 && /^measure-gate: PASS$/m.test(stdout) && !!match,
  };
}
