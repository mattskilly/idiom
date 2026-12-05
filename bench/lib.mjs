// The with-vs-without benchmark's pure logic: pairing, blinding, resume,
// counting and the summary. No I/O beyond what callers pass in.
import { createHash } from "node:crypto";
import { replaceGeneratedSection as replaceBetween } from "../scripts/field-test-lib.mjs";

export const ARMS = ["with", "without"];
export const DEFAULT_AGENT = "claude";
export const DEFAULT_MODEL = "claude-opus-5-5";
export const AGENTS = ["claude"];
/** Statuses a resume never reruns. */
export const FINAL_STATUSES = ["scored", "broken"];
export const STATUSES = ["scored", "broken", "failed", "timeout", "invalid"];
export const SEVERITIES = ["blocker", "major", "minor", "info"];
export const GENERATED_START = "<!-- benchmark:generated:start -->";
export const GENERATED_END = "<!-- benchmark:generated:end -->";
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/** Stable JSON: object keys sorted at every depth. */
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export const hashText = (text) => sha256(text).slice(0, 16);

/** The task manifest, checked: 10 to 20 tasks, unique ids, required fields. */
export function validateTasks(json) {
  const tasks = json?.tasks;
  if (!Array.isArray(tasks)) throw new Error("tasks.json needs a tasks array");
  if (tasks.length < 10 || tasks.length > 20)
    throw new Error(`tasks.json needs 10 to 20 tasks, has ${tasks.length}`);
  const seen = new Set();
  for (const task of tasks) {
    if (typeof task?.id !== "string" || !ID.test(task.id))
      throw new Error(`task id ${JSON.stringify(task?.id)} is not kebab-case`);
    if (seen.has(task.id)) throw new Error(`duplicate task id ${task.id}`);
    seen.add(task.id);
    for (const key of ["title", "brief"])
      if (typeof task[key] !== "string" || task[key].trim() === "")
        throw new Error(`task ${task.id} needs ${key}`);
    if (task.design !== undefined && typeof task.design !== "string")
      throw new Error(`task ${task.id} design must be a path`);
  }
  return tasks;
}

/** The first `tasks` in manifest order, or the named ids. */
export function selectTasks(tasks, { tasks: count, only } = {}) {
  if (only?.length) {
    const unknown = only.filter((id) => !tasks.some((task) => task.id === id));
    if (unknown.length)
      throw new Error(
        `unknown task id(s): ${unknown.join(", ")}; known: ${tasks.map((task) => task.id).join(", ")}`,
      );
    return tasks.filter((task) => only.includes(task.id));
  }
  if (count === undefined) return tasks;
  if (!Number.isInteger(count) || count < 1)
    throw new Error("--tasks must be a positive integer");
  return tasks.slice(0, count);
}

/**
 * What a run is measured with. Covers the whole manifest, not the selection,
 * so raising --tasks on resume adds tasks to the same run.
 */
export function runFingerprint({
  agent,
  model,
  idiom,
  promptHash,
  tasksHash,
  starterHash,
  scorer,
}) {
  return hashText(
    stableJson({
      agent,
      model,
      idiom,
      promptHash,
      tasksHash,
      starterHash,
      scorer,
    }),
  );
}

/** One prompt for both arms: the template takes no arm. */
export function renderPrompt(template, { brief, url }) {
  return template
    .replaceAll("{{brief}}", brief.trim())
    .replaceAll("{{url}}", url);
}

/** Exactly one `with` and one `without` job per task. */
export function planPairs(tasks) {
  return tasks.flatMap((task) => ARMS.map((arm) => ({ task: task.id, arm })));
}

/** A name for one arm's output that does not reveal the arm. */
export function blindId(salt, task, arm) {
  return sha256(`${salt}\0${task}\0${arm}`).slice(0, 8);
}

/** Which arm is shown on the left, stable per run salt. */
export function pairOrder(salt, task) {
  return Number.parseInt(sha256(`${salt}\0order\0${task}`).slice(0, 2), 16) %
    2 ===
    0
    ? ["with", "without"]
    : ["without", "with"];
}

/** Jobs whose arm has no final record (scored or broken). */
export function pendingJobs(results, jobs) {
  return jobs.filter(
    ({ task, arm }) =>
      !FINAL_STATUSES.includes(results?.tasks?.[task]?.[arm]?.status),
  );
}

const parseLines = (lines) =>
  (typeof lines === "string" ? lines.split("\n") : lines).flatMap((line) => {
    if (line && typeof line === "object") return [line];
    try {
      return line.trim() ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });

/** Turns, timing, the init inventory and turn-end lines from Claude Code stream-json. */
export function sessionMetrics(streamLines) {
  const events = parseLines(streamLines);
  const init = events.find(
    (event) => event.type === "system" && event.subtype === "init",
  );
  const result = events.findLast((event) => event.type === "result");
  const lines = [];
  const reports = [];
  let blocks = 0;
  for (const event of events) {
    if (
      event.type !== "system" ||
      event.subtype !== "hook_response" ||
      event.hook_event !== "Stop"
    )
      continue;
    let output;
    try {
      output = JSON.parse(event.output || event.stdout || "null");
    } catch {
      continue;
    }
    if (!output || typeof output !== "object") continue;
    const text =
      output.decision === "block" ? output.reason : output.systemMessage;
    if (typeof text !== "string" || !text.startsWith("idiom:")) continue;
    if (output.decision === "block") blocks++;
    lines.push(text.split("\n")[0]);
    for (const match of text.matchAll(/^Report: (.+)$/gm))
      reports.push(match[1].trim());
  }
  return {
    turns: typeof result?.num_turns === "number" ? result.num_turns : undefined,
    durationMs:
      typeof result?.duration_ms === "number" ? result.duration_ms : undefined,
    costUsd:
      typeof result?.total_cost_usd === "number"
        ? result.total_cost_usd
        : undefined,
    resultSubtype: result?.subtype,
    error: result?.is_error
      ? String(
          result.result || result.api_error || "agent reported an error",
        ).split("\n")[0]
      : undefined,
    claudeCodeVersion: init?.claude_code_version,
    init: {
      plugins: (init?.plugins ?? []).map((plugin) =>
        typeof plugin === "string" ? plugin : (plugin.source ?? plugin.name),
      ),
      skills: init?.skills ?? [],
      mcpServers: (init?.mcp_servers ?? []).map((server) => server.name),
      tools: init?.tools ?? [],
      found: init !== undefined,
    },
    turnEnd: { lines, blocks, reports },
  };
}

const idiomNamed = (name) => /idiom/i.test(String(name));

/** The "without" arm shows no Idiom anywhere; the "with" arm loads the idiom plugin. */
export function armIntegrity(arm, init) {
  const problems = [];
  if (!init?.found) problems.push("no init event in the transcript");
  const kinds = [
    ["plugin", init?.plugins ?? []],
    ["skill", init?.skills ?? []],
    ["MCP server", init?.mcpServers ?? []],
    ["tool", init?.tools ?? []],
  ];
  if (arm === "without") {
    for (const [kind, names] of kinds)
      for (const name of names.filter(idiomNamed))
        problems.push(`${kind} ${name} loaded in the without arm`);
  } else if (
    !(init?.plugins ?? []).some((name) => /^idiom(@|$)/.test(String(name)))
  )
    problems.push("the idiom plugin did not load in the with arm");
  return { ok: problems.length === 0, problems };
}

/** A comparable score needs every fixed capture and its screenshot. */
export function scoreIntegrity(captures) {
  return ["desktop", "mobile"].flatMap((viewport) =>
    ["light", "dark"].flatMap((scheme) => {
      const key = `${viewport}/${scheme}`;
      const capture = captures[key];
      return capture?.metadata?.status === 200 &&
        !capture.metadata.failure &&
        capture.screenshot
        ? []
        : [key];
    }),
  );
}

/** The origins a turn-end report checked, from its Markdown. */
export function reportOrigins(markdown) {
  return [
    ...new Set(
      [...markdown.matchAll(/^- (https?:\/\/[^/\s]+)\/\S*$/gm)].map(
        (match) => match[1],
      ),
    ),
  ];
}

/** Origins other than the arm's own, normalised so 127.0.0.1 and localhost agree. */
export function foreignOrigins(expected, origins) {
  const normal = (origin) => {
    try {
      const url = new URL(origin);
      const host = url.hostname === "127.0.0.1" ? "localhost" : url.hostname;
      return `${url.protocol}//${host}:${url.port}`;
    } catch {
      return origin;
    }
  };
  return origins.filter((origin) => normal(origin) !== normal(expected));
}

/** The element a finding is about: its cross-capture group, else selector or explanation. */
function problemKey(finding) {
  if (finding.groupKey) return finding.groupKey;
  const target = finding.evidence?.axeNodes?.[0]?.target;
  const element = Array.isArray(target)
    ? target.join(" ")
    : (finding.selector ?? finding.explanation ?? finding.title ?? "");
  return `${finding.rule ?? finding.category}\0${element}`;
}

/**
 * A problem is one distinct rule + element across the four captures. Its
 * severity is the highest of its findings.
 */
export function countProblems(findings) {
  const problems = new Map();
  for (const finding of findings) {
    const key = problemKey(finding);
    const rule = finding.rule ?? finding.category ?? "unknown";
    const entry = problems.get(key) ?? { rule, severity: "info", findings: 0 };
    entry.findings++;
    if (
      SEVERITIES.indexOf(finding.severity) !== -1 &&
      SEVERITIES.indexOf(finding.severity) < SEVERITIES.indexOf(entry.severity)
    )
      entry.severity = finding.severity;
    problems.set(key, entry);
  }
  const byRule = {};
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const entry of problems.values()) {
    byRule[entry.rule] ??= { problems: 0, findings: 0 };
    byRule[entry.rule].problems++;
    byRule[entry.rule].findings += entry.findings;
    bySeverity[entry.severity]++;
  }
  return {
    findings: findings.length,
    problems: problems.size,
    majorPlus: bySeverity.blocker + bySeverity.major,
    byRule,
    bySeverity,
  };
}

/** The scorer: the idiom_quick MCP tool, which materializes every deterministic finding. */
export const SCORER = {
  tool: "idiom_quick",
  description:
    "idiom_quick MCP tool (build/cli.js mcp; desktop and mobile, light and dark, probe on; every deterministic finding, no top-five cap)",
};

/**
 * Score one arm from the scorer's response and the findings file it names.
 * Refuses a findings list shorter than the total the tool reported, so a
 * capped list can never become a score.
 */
export function scoreArm(structured, findings) {
  const detected = structured?.counts?.findings;
  if (!Number.isInteger(detected))
    throw new Error("scorer response carries no detected finding count");
  if (!Array.isArray(findings) || findings.length !== detected)
    throw new Error(
      `scored ${Array.isArray(findings) ? findings.length : 0} of ${detected} detected findings; the score must cover every finding`,
    );
  return { ...countProblems(findings), detected };
}

/** A pair counts only when both arms were scored. */
export function pairOutcome(task, withRecord, withoutRecord) {
  const reasons = [];
  for (const [arm, record] of [
    ["with", withRecord],
    ["without", withoutRecord],
  ])
    if (record?.status !== "scored")
      reasons.push(
        `${arm}: ${record?.status ?? "not run"}${record?.reason ? ` (${record.reason})` : ""}`,
      );
  return reasons.length === 0
    ? { task, status: "complete" }
    : { task, status: "incomplete", reason: reasons.join("; ") };
}

const completePairs = (results) =>
  Object.entries(results?.tasks ?? {}).filter(
    ([task, pair]) =>
      pairOutcome(task, pair.with, pair.without).status === "complete",
  );

/** Complete pairs not yet rated, as Left/Right blind ids. No arm anywhere. */
export function ratingQueue(results, ratings) {
  return completePairs(results)
    .filter(([task]) => ratings?.ratings?.[task] === undefined)
    .map(([task, pair]) => {
      const [left, right] = pairOrder(results.salt, task);
      return {
        task,
        title: pair.title,
        left: pair[left].blindId,
        right: pair[right].blindId,
      };
    });
}

/** The arm Idiom scored with fewer problems, or undefined on a tie. */
function idiomPick(pair) {
  const withProblems = pair.with.score.problems;
  const withoutProblems = pair.without.score.problems;
  if (withProblems === withoutProblems) return undefined;
  return withProblems < withoutProblems ? "with" : "without";
}

/**
 * Records one blind choice. `preferred` is resolved through the hidden
 * order; `rating` is right/wrong against Idiom's score (null on a tie).
 */
export function applyRating(ratings, results, task, choice, reason = "", at) {
  const pair = results?.tasks?.[task];
  if (!pair || pairOutcome(task, pair.with, pair.without).status !== "complete")
    throw new Error(`no complete pair for task ${JSON.stringify(task)}`);
  if (!["left", "right", "unsure"].includes(choice))
    throw new Error(`choice must be left, right or unsure, not ${choice}`);
  const [left, right] = pairOrder(results.salt, task);
  const preferred =
    choice === "unsure" ? "unsure" : choice === "left" ? left : right;
  const pick = idiomPick(pair);
  const rating =
    pick === undefined
      ? null
      : preferred === "unsure"
        ? "unsure"
        : preferred === pick
          ? "right"
          : "wrong";
  return {
    version: 1,
    runId: results.runId,
    ratings: {
      ...(ratings?.ratings ?? {}),
      [task]: {
        preferred,
        rating,
        ...(reason ? { reason: String(reason).slice(0, 500) } : {}),
        at: at ?? new Date().toISOString(),
      },
    },
  };
}

const median = (values) => {
  const sorted = values
    .filter((v) => typeof v === "number")
    .sort((a, b) => a - b);
  if (sorted.length === 0) return undefined;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** Totals over complete pairs, per-task rows, human rates and what was left out. */
export function summarize(results, ratings) {
  const tasks = Object.entries(results?.tasks ?? {});
  const rows = [];
  const incomplete = [];
  const totals = {
    with: { problems: 0, majorPlus: 0, findings: 0 },
    without: { problems: 0, majorPlus: 0, findings: 0 },
  };
  const rules = {};
  const wall = { with: [], without: [] };
  const turns = { with: [], without: [] };
  let turnEndRan = 0;
  let turnEndVerified = 0;
  let withSessions = 0;
  for (const [task, pair] of tasks) {
    if (pair.with && pair.with.status !== "invalid") {
      withSessions++;
      if ((pair.with.turnEnd?.lines?.length ?? 0) > 0) {
        turnEndRan++;
        if ((pair.with.turnEnd?.origins?.length ?? 0) > 0) turnEndVerified++;
      }
    }
    const outcome = pairOutcome(task, pair.with, pair.without);
    if (outcome.status !== "complete") {
      incomplete.push({ task, reason: outcome.reason });
      continue;
    }
    const row = { task, title: pair.title };
    for (const arm of ARMS) {
      const score = pair[arm].score;
      row[arm] = { problems: score.problems, majorPlus: score.majorPlus };
      totals[arm].problems += score.problems;
      totals[arm].majorPlus += score.majorPlus;
      totals[arm].findings += score.findings;
      wall[arm].push(pair[arm].wallMs);
      turns[arm].push(pair[arm].turns);
      for (const [rule, count] of Object.entries(score.byRule ?? {})) {
        rules[rule] ??= { with: 0, without: 0 };
        rules[rule][arm] += count.problems;
      }
    }
    rows.push(row);
  }
  const ruleDiffs = Object.entries(rules)
    .map(([rule, count]) => ({
      rule,
      ...count,
      difference: count.without - count.with,
    }))
    .filter((entry) => entry.difference !== 0)
    .sort(
      (a, b) =>
        Math.abs(b.difference) - Math.abs(a.difference) ||
        a.rule.localeCompare(b.rule),
    )
    .slice(0, 8);
  const preference = { with: 0, without: 0, unsure: 0 };
  const agreement = { right: 0, wrong: 0, unsure: 0, tie: 0 };
  let rated = 0;
  for (const row of rows) {
    const rating = ratings?.ratings?.[row.task];
    if (!rating) continue;
    rated++;
    preference[rating.preferred]++;
    if (rating.rating === null) agreement.tie++;
    else agreement[rating.rating]++;
  }
  return {
    runId: results?.runId,
    config: results?.config ?? {},
    startedAt: results?.startedAt,
    finishedAt: results?.finishedAt,
    pairs: rows.length,
    rows,
    totals,
    median: {
      wallMs: { with: median(wall.with), without: median(wall.without) },
      turns: { with: median(turns.with), without: median(turns.without) },
    },
    rules: ruleDiffs,
    turnEnd: { ran: turnEndRan, verified: turnEndVerified, of: withSessions },
    human: { rated, of: rows.length, preference, agreement },
    incomplete,
  };
}

const percent = (part, whole) =>
  whole === 0 ? "n/a" : `${Math.round((100 * part) / whole)}%`;
const minutes = (ms) =>
  ms === undefined ? "n/a" : `${(ms / 60000).toFixed(1)} min`;
const day = (iso) => (typeof iso === "string" ? iso.slice(0, 10) : "unknown");
const cell = (text) => String(text).replaceAll("|", "\\|");

/** The Markdown result: caveats, per-task table, totals, rules, human rates. */
export function renderSummary(summary) {
  const { config } = summary;
  const idiom = config.idiom ?? {};
  const lines = [];
  lines.push(`### Run ${summary.runId ?? "(none)"}`, "");
  lines.push(
    `- **Pairs:** ${summary.pairs} complete${summary.incomplete.length ? `, ${summary.incomplete.length} incomplete` : ""}`,
    `- **Agent:** ${config.agent ?? "unknown"} (Claude Code ${config.claudeCodeVersion ?? "unknown"}), model \`${config.model ?? "unknown"}\``,
    `- **Idiom:** ${idiom.version ?? "unknown"}${idiom.commit ? ` at \`${idiom.commit}\`` : ""}, installed \`${idiom.mode ?? "unknown"}\`${idiom.mode === "local" ? " (this checkout stands in for the next release)" : ""}`,
    `- **Dates:** ${day(summary.startedAt)} to ${day(summary.finishedAt)}`,
    `- **Scorer:** \`${config.scorer ?? "idiom quick <url>"}\`, the same for both arms`,
    `- **Turn-end check ran** in ${summary.turnEnd.ran} of ${summary.turnEnd.of} with-arm sessions; its report confirmed the arm's own server in ${summary.turnEnd.verified ?? 0} of ${summary.turnEnd.ran}`,
    "- **Counted:** every deterministic finding on the page, not only the top five a quick report leads with",
    "",
  );
  if (summary.pairs > 0) {
    lines.push(
      "| Task | Problems without | Problems with | Major+ without | Major+ with |",
      "| --- | ---: | ---: | ---: | ---: |",
    );
    for (const row of summary.rows)
      lines.push(
        `| ${cell(row.title)} | ${row.without.problems} | ${row.with.problems} | ${row.without.majorPlus} | ${row.with.majorPlus} |`,
      );
    const { with: w, without: wo } = summary.totals;
    lines.push(
      `| **Total** | **${wo.problems}** | **${w.problems}** | **${wo.majorPlus}** | **${w.majorPlus}** |`,
      "",
    );
    const delta = wo.problems - w.problems;
    const change =
      delta === 0
        ? "no change"
        : wo.problems === 0
          ? `${-delta} more with Idiom`
          : `${Math.round((100 * Math.abs(delta)) / wo.problems)}% ${delta > 0 ? "fewer" : "more"} with Idiom`;
    lines.push(
      `Design problems: **${wo.problems} without Idiom, ${w.problems} with** (${change}). Major or blocker: ${wo.majorPlus} without, ${w.majorPlus} with.`,
      "",
      `Median wall time: ${minutes(summary.median.wallMs.without)} without, ${minutes(summary.median.wallMs.with)} with. Median turns: ${summary.median.turns.without ?? "n/a"} without, ${summary.median.turns.with ?? "n/a"} with.`,
      "",
    );
    if (summary.rules.length) {
      lines.push(
        "| Rule | Without | With | Fewer with Idiom |",
        "| --- | ---: | ---: | ---: |",
      );
      for (const rule of summary.rules)
        lines.push(
          `| \`${cell(rule.rule)}\` | ${rule.without} | ${rule.with} | ${rule.difference > 0 ? "+" : ""}${rule.difference} |`,
        );
      lines.push("");
    }
  } else lines.push("No complete pairs yet.", "");
  const { human } = summary;
  if (human.rated === 0)
    lines.push(`Human rating: not yet rated: 0 of ${human.of} pairs.`, "");
  else {
    const decided = human.preference.with + human.preference.without;
    const judged = human.agreement.right + human.agreement.wrong;
    lines.push(
      `Human rating (blind, ${human.rated} of ${human.of} pairs): preferred the with-Idiom page in ${human.preference.with} of ${decided} decided pairs (${percent(human.preference.with, decided)}); unsure on ${human.preference.unsure}.`,
      "",
      `Agreement with Idiom's score: ${human.agreement.right} of ${judged} (${percent(human.agreement.right, judged)}); ${human.agreement.tie} pair(s) Idiom scored as a tie.`,
      "",
    );
  }
  if (summary.incomplete.length) {
    lines.push("Not counted:", "");
    for (const item of summary.incomplete)
      lines.push(`- \`${item.task}\`: ${item.reason}`);
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Replaces the generated section of docs/benchmark.md. */
export function replaceGeneratedSection(document, generated) {
  return replaceBetween(document, generated, {
    start: GENERATED_START,
    end: GENERATED_END,
    name: "docs/benchmark.md",
  });
}

/** The plugin manifest with only its Idiom MCP server pointed at this checkout's build. */
export function localPluginManifest(manifest, cliPath) {
  return {
    ...manifest,
    mcpServers: {
      ...manifest.mcpServers,
      idiom: { type: "stdio", command: "node", args: [cliPath, "mcp"] },
    },
  };
}

/** The blind rating page. It never names an arm. */
export const RATE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Benchmark rating</title>
<style>
:root{--bg:#fafaf9;--fg:#1c1917;--muted:#57534e;--line:#e7e5e4;--card:#fff;--pick:#1d4ed8}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--fg:#f5f5f4;--muted:#a8a29e;--line:#292524;--card:#1c1917;--pick:#93c5fd}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:1400px;margin:0 auto;padding:20px 16px 120px}
header{display:flex;justify-content:space-between;gap:12px;align-items:baseline;color:var(--muted);flex-wrap:wrap}
progress{width:100%;height:6px;margin:8px 0 20px;accent-color:var(--fg)}
h1{font-size:18px;margin:4px 0 12px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px}
@media (max-width:760px){.pair{grid-template-columns:1fr}}
figure{margin:0;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:8px}
figcaption{font-weight:600;margin-bottom:6px}
figure img{width:100%;height:auto;display:block}
.bar{position:fixed;inset:auto 0 0 0;background:var(--card);border-top:1px solid var(--line);padding:12px 16px}
.bar div{max-width:1400px;margin:0 auto;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
button{font:inherit;padding:8px 14px;border-radius:6px;border:1px solid var(--line);background:var(--bg);color:var(--fg);cursor:pointer}
button[data-c=left],button[data-c=right]{border-color:var(--pick)}
input{flex:1;min-width:180px;font:inherit;padding:8px;border-radius:6px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}
kbd{font-size:11px;border:1px solid var(--line);border-radius:3px;padding:0 4px;margin-left:4px}
</style></head><body><main>
<header><span id="pos"></span><span>Which would you ship?</span></header>
<progress id="bar" value="0" max="1"></progress>
<div id="item"></div>
</main>
<div class="bar"><div>
<button data-c="left">Left<kbd>L</kbd></button>
<button data-c="right">Right<kbd>R</kbd></button>
<button data-c="unsure">Unsure<kbd>U</kbd></button>
<input id="reason" placeholder="Why (optional, N to focus)">
<button id="skip">Skip<kbd>S</kbd></button>
</div></div>
<script>
let queue=[],index=0,total=0,done=0;
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
async function load(){queue=await (await fetch("/queue")).json();total=queue.length;index=0;show()}
function show(){
  const pos=document.getElementById("pos"),item=document.getElementById("item");
  document.getElementById("bar").max=Math.max(total,1);document.getElementById("bar").value=done;
  if(index>=queue.length){pos.textContent=done+" rated";item.innerHTML='<h1>All done.</h1><p>Next: <code>bun run bench summary</code> then <code>bun run bench publish</code>.</p>';return}
  const q=queue[index];
  pos.textContent=(done+1)+" of "+total;
  item.innerHTML='<h1>'+esc(q.title)+'</h1><div class="pair">'+
    '<figure><figcaption>Left</figcaption><img alt="Left page" src="/shot?id='+encodeURIComponent(q.left)+'"></figure>'+
    '<figure><figcaption>Right</figcaption><img alt="Right page" src="/shot?id='+encodeURIComponent(q.right)+'"></figure></div>';
  document.getElementById("reason").value="";
}
async function choose(c){
  const q=queue[index];if(!q)return;
  const reason=document.getElementById("reason").value;
  const res=await fetch("/rate",{method:"POST",body:JSON.stringify({task:q.task,choice:c,reason})});
  if(!res.ok){alert(await res.text());return}
  done++;index++;show();
}
document.querySelectorAll("[data-c]").forEach(b=>b.onclick=()=>choose(b.dataset.c));
document.getElementById("skip").onclick=()=>{index++;show()};
document.addEventListener("keydown",e=>{
  if(e.target.id==="reason"){if(e.key==="Escape")e.target.blur();return}
  const k=e.key.toLowerCase();
  if(k==="l")choose("left");else if(k==="r")choose("right");else if(k==="u")choose("unsure");
  else if(k==="s"){index++;show()}else if(k==="n"){e.preventDefault();document.getElementById("reason").focus()}
});
load();
</script></body></html>
`;
