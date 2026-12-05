// Pure helpers for scripts/partner-kit.mjs: read the Terminal path from
// docs/tester-kit.md (each step's documented command and its doc line), build
// the argv and environment each step runs with, check `report --show` for
// leaks from the sample, decide each step and maintain the committed record.
// No I/O here beyond the arguments each function takes, so
// test/partner-kit.test.ts covers them offline.

import { PACKAGE_NAME } from "./first-run-lib.mjs";

export const STEP_IDS = [
  "quick",
  "verify",
  "rate",
  "init",
  "report-on",
  "report-show",
  "report-off",
];
export const RECORD_VERSION = 1;
export const KIT_PATH = "docs/tester-kit.md";
/** The rating prompt `idiom rate` writes before each key (src/rate/run.ts). */
export const RATE_PROMPT_TEXT = "Real problem?";

const NPX = `npx ${PACKAGE_NAME}`;
const PACKAGE_PATTERN = PACKAGE_NAME.replace("/", "\\/");

/** The documented shape each step's line must have; group 1 is the placeholder. */
export const SHAPES = {
  quick: new RegExp(`^npx ${PACKAGE_PATTERN} quick (https?:\\/\\/\\S+)$`),
  rate: new RegExp(`^npx ${PACKAGE_PATTERN} rate (\\S+)$`),
  init: new RegExp(`^npx ${PACKAGE_PATTERN} init --yes$`),
  "report-on": new RegExp(`^npx ${PACKAGE_PATTERN} report --on$`),
  "report-show": new RegExp(`^npx ${PACKAGE_PATTERN} report --show$`),
  "report-off": new RegExp(`^npx ${PACKAGE_PATTERN} report --off$`),
};
const VERIFY_SENTENCE = "rerun the same quick URLs";
const RATINGS_SPAN = "`.idiom/ratings.jsonl`";
/** "if the original HTML path is `<dir>/report.html`, save `<dir>`". */
const EXAMPLE = /`([^`]+)\/report\.html`[^`]*save `([^`]+)`/;

/** Splits markdown into `## ` / `### ` sections with 1-based start lines. */
function sections(markdown) {
  const result = [];
  let current;
  markdown.split(/\r?\n/).forEach((text, index) => {
    const heading = /^(#{2,3}) (.+?)\s*$/.exec(text);
    if (heading) {
      current = {
        level: heading[1].length,
        heading: heading[2],
        line: index + 1,
        lines: [],
      };
      result.push(current);
    } else if (current) current.lines.push({ text, line: index + 1 });
  });
  return result;
}

/** The section and its `###` subsections, flattened, for a `##` heading. */
function sectionBody(all, heading) {
  const start = all.findIndex(
    (section) => section.level === 2 && section.heading === heading,
  );
  if (start === -1) return undefined;
  const lines = [...all[start].lines];
  for (const next of all.slice(start + 1)) {
    if (next.level === 2) break;
    lines.push({ text: `### ${next.heading}`, line: next.line }, ...next.lines);
  }
  return { line: all[start].line, lines };
}

/** The `sh` fences of some lines: each command line with its doc line. */
function shellFences(lines) {
  const result = [];
  let current;
  for (const { text, line } of lines) {
    const trimmed = text.trim();
    if (current === undefined) {
      const open = /^```(\w*)\s*$/.exec(trimmed);
      if (open) current = { lang: open[1], lines: [] };
    } else if (trimmed.startsWith("```")) {
      if (["sh", "bash", "shell"].includes(current.lang))
        result.push(current.lines);
      current = undefined;
    } else if (trimmed !== "" && !trimmed.startsWith("#"))
      current.lines.push({ text: trimmed, line });
  }
  return result;
}

const drift = (expected, found, line) => ({ drift: { expected, found, line } });

/** Finds the step's line among `candidates`, or drift naming what was found. */
function matchStep(id, candidates, fallbackLine) {
  const shape = SHAPES[id];
  const hit = candidates.find((candidate) => shape.test(candidate.text));
  if (hit) {
    const placeholder = shape.exec(hit.text)[1];
    return {
      line: hit.line,
      docLine: hit.text,
      ...(placeholder === undefined ? {} : { placeholder }),
    };
  }
  const nearest = candidates.find((candidate) =>
    candidate.text.startsWith(NPX),
  );
  return drift(
    shape.source,
    nearest?.text ?? null,
    nearest?.line ?? fallbackLine,
  );
}

/**
 * Reads the Terminal path from the tester kit. Each step is the documented
 * line it came from and its 1-based line in the file, or docs drift: what the
 * rehearsal expected, what the doc had and where. Drift is per step, so one
 * drifted step never hides the others.
 */
export function parseTesterKit(markdown) {
  const all = sections(markdown);
  const steps = {};
  let ratingsPath;
  let savedDirExample;

  // quick: the sh fence under "## Choose your start" → "### Terminal".
  const start = all.findIndex(
    (section) => section.level === 2 && section.heading === "Choose your start",
  );
  const terminal =
    start === -1
      ? undefined
      : all
          .slice(start + 1)
          .find(
            (section, index, rest) =>
              section.level === 3 &&
              section.heading === "Terminal" &&
              rest.slice(0, index).every((before) => before.level === 3),
          );
  if (!terminal)
    steps.quick = drift(
      '"### Terminal" under "## Choose your start"',
      null,
      start === -1 ? 1 : all[start].line,
    );
  else
    steps.quick = matchStep(
      "quick",
      shellFences(terminal.lines).flat(),
      terminal.line,
    );

  // verify: the review section's "rerun the same quick URLs" step, run with
  // the quick command. The saved-directory example lives here too.
  const review = sectionBody(all, "Review, fix, and verify");
  const verifyLine = review?.lines.find(({ text }) =>
    text.includes(VERIFY_SENTENCE),
  );
  if (!verifyLine)
    steps.verify = drift(
      `a line containing "${VERIFY_SENTENCE}" under "## Review, fix, and verify"`,
      null,
      review?.line ?? 1,
    );
  else if (steps.quick.drift)
    steps.verify = drift(
      "the Terminal quick command to rerun",
      null,
      verifyLine.line,
    );
  else
    steps.verify = {
      line: verifyLine.line,
      docLine: verifyLine.text.trim(),
      placeholder: steps.quick.placeholder,
    };
  let savedDirProblem;
  if (review) {
    const example = review.lines.find(({ text }) => EXAMPLE.test(text));
    const match = example ? EXAMPLE.exec(example.text) : null;
    if (!match)
      savedDirProblem = drift(
        "an example `…/report.html` path and the `save …` directory",
        null,
        review.line,
      );
    else if (match[1] !== match[2])
      savedDirProblem = drift(
        `saved directory ${match[1]} (the HTML path minus /report.html)`,
        match[2],
        example.line,
      );
    else savedDirExample = match[2];
  }

  // rate: the sh fence under "## Rate the original findings".
  const rate = sectionBody(all, "Rate the original findings");
  if (!rate)
    steps.rate = drift('section "## Rate the original findings"', null, 1);
  else {
    steps.rate = matchStep("rate", shellFences(rate.lines).flat(), rate.line);
    const ratings = rate.lines.find(({ text }) => text.includes(RATINGS_SPAN));
    if (ratings) ratingsPath = RATINGS_SPAN.slice(1, -1);
    if (!steps.rate.drift) {
      if (savedDirProblem) steps.rate = savedDirProblem;
      else if (savedDirExample === undefined)
        steps.rate = drift("a saved-directory example", null, rate.line);
      else if (steps.rate.placeholder !== savedDirExample)
        steps.rate = drift(
          `rate ${savedDirExample} (the saved-directory example)`,
          steps.rate.docLine,
          steps.rate.line,
        );
      else if (!ratings)
        steps.rate = drift(
          `the ratings location ${RATINGS_SPAN}`,
          null,
          rate.line,
        );
    }
  }

  // init, then report --on / --show / --off: the report-back fences.
  const report = sectionBody(all, "Optional report-back");
  const reportFences = report ? shellFences(report.lines) : [];
  for (const [id, fence] of [
    ["init", reportFences[0]],
    ["report-on", reportFences[1]],
    ["report-show", reportFences[1]],
    ["report-off", reportFences[1]],
  ]) {
    steps[id] = matchStep(id, fence ?? [], report?.line ?? 1);
  }

  return { steps, ratingsPath, savedDirExample };
}

/** `npx @mattskilly/idiom …` tokens with the package pinned to the measured release. */
export function packageArgv(docTokens, { version, tarball }) {
  if (docTokens[0] !== "npx" || docTokens[1] !== PACKAGE_NAME)
    throw new Error(
      `expected a "${NPX} …" line, got ${JSON.stringify(docTokens.join(" "))}`,
    );
  if (version && tarball)
    throw new Error("pass either a version or a tarball, not both");
  if (!version && !tarball) throw new Error("pass a version or a tarball");
  const rest = docTokens.slice(2);
  return tarball
    ? ["npx", "-y", `--package=${tarball}`, "idiom", ...rest]
    : ["npx", "-y", `${PACKAGE_NAME}@${version}`, ...rest];
}

/**
 * The argv for a parsed step: the doc's own tokens, with only the package pin
 * and the documented placeholder (the localhost URL, the example run
 * directory) substituted. Verify reruns the quick command.
 */
export function stepCommand(
  id,
  step,
  { quick, sampleUrl, savedDir, version, tarball },
) {
  if (step?.drift) throw new Error(`step ${id} drifted; it cannot run`);
  const source = id === "verify" ? quick : step;
  if (!source || source.drift)
    throw new Error(`step ${id} has no command to run`);
  const tokens = source.docLine.split(/\s+/);
  const substitutions = [
    tarball
      ? "package pinned to a local tarball"
      : `package pinned to ${version}`,
    "-y (npx's non-interactive default)",
  ];
  let swapped = tokens;
  if (id === "quick" || id === "verify") {
    swapped = tokens.map((token) =>
      token === source.placeholder ? sampleUrl : token,
    );
    substitutions.push("sample URL for the localhost placeholder");
  } else if (id === "rate") {
    swapped = tokens.map((token) =>
      token === source.placeholder ? savedDir : token,
    );
    substitutions.push("the printed run directory for the example directory");
  }
  return {
    argv: packageArgv(swapped, { version, tarball }),
    docLine: source.docLine,
    substitutions,
  };
}

const quoteSh = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

/**
 * Wraps argv in the system `script(1)` so it runs on a pseudo-terminal:
 * BSD/macOS `script -q /dev/null argv…`, util-linux `script -q -e -c '…'`.
 * macOS `script` refuses a socket on stdin (Node's piped stdio), so bash
 * feeds it through an anonymous pipe from `cat`; a process substitution, so
 * nothing waits on `cat` once `script` exits.
 */
export function ptyArgv(platform, argv) {
  if (platform === "win32")
    throw new Error("the rate rehearsal needs script(1): macOS or Linux");
  const script =
    platform === "linux"
      ? ["script", "-q", "-e", "-c", argv.map(quoteSh).join(" "), "/dev/null"]
      : ["script", "-q", "/dev/null", ...argv];
  return ["bash", "-c", 'exec "$@" < <(exec cat)', "bash", ...script];
}

export const RATE_KEYS = ["y", "n", "u", "s"];
const ANSWERS = { y: "real", n: "wrong", u: "unsure" };

/** The key the rehearsal presses at the given prompt (0-based). */
export const keyFor = (promptIndex) =>
  RATE_KEYS[promptIndex % RATE_KEYS.length];

/** The answers that land for `count` findings; skips don't land. */
export function expectedRatings(count) {
  return Array.from(
    { length: count },
    (_, index) => ANSWERS[keyFor(index)],
  ).filter(Boolean);
}

/**
 * Every step but `report --show` runs with IDIOM_NO_REPORT=1, so no reported
 * command can send. `report --show` needs consent really on to print the next
 * report, and `idiom report` itself never starts a send.
 */
export function stepEnvironment(id, base) {
  if (id === "report-show") {
    const { IDIOM_NO_REPORT: _off, ...rest } = base;
    return rest;
  }
  return { ...base, IDIOM_NO_REPORT: "1" };
}

/** Text shorter than this is not treated as page text (rule ids, words). */
export const PAGE_TEXT_FLOOR = 12;
const SELECTOR_FLOOR = 3;

function selectorsIn(value, found) {
  if (Array.isArray(value)) for (const item of value) selectorsIn(item, found);
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      if (
        /^selectors?$/.test(key) &&
        typeof item === "string" &&
        item.length >= SELECTOR_FLOOR
      )
        found.add(item);
      else if (key === "selectors" && Array.isArray(item))
        for (const selector of item)
          if (typeof selector === "string" && selector.length >= SELECTOR_FLOOR)
            found.add(selector);
          else selectorsIn(selector, found);
      else selectorsIn(item, found);
    }
  return found;
}

/** The sample's text nodes: tags, scripts and styles stripped, whitespace collapsed. */
export function pageText(html) {
  return html
    .replace(/<(script|style|title)\b[\s\S]*?<\/\1>/gi, "\n")
    .split(/<[^>]*>/)
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter((text) => text.length >= PAGE_TEXT_FLOOR);
}

/**
 * What `report --show` must never contain: the sample URL, its host:port and
 * 127.0.0.1; the given paths; the run directory's name and the quick-reports
 * directory; the findings' selectors; and the page's text.
 */
export function forbiddenStrings({
  sampleUrl,
  paths = [],
  findings,
  pageHtml,
}) {
  const result = {
    url: new Set(),
    path: new Set(),
    selector: new Set(),
    text: new Set(),
  };
  if (sampleUrl) {
    const url = new URL(sampleUrl);
    result.url.add(sampleUrl.replace(/\/$/, ""));
    result.url.add(url.host);
    result.url.add("127.0.0.1");
  }
  for (const path of paths) {
    if (!path) continue;
    result.path.add(path);
    const name = path.split("/").filter(Boolean).at(-1);
    if (name && /^\d{4}-\d{2}-\d{2}T/.test(name)) result.path.add(name);
    if (path.includes("idiom-quick-reports"))
      result.path.add("idiom-quick-reports");
  }
  for (const selector of selectorsIn(findings ?? [], new Set()))
    result.selector.add(selector);
  for (const text of pageText(pageHtml ?? "")) result.text.add(text);
  return Object.fromEntries(
    Object.entries(result).map(([category, set]) => [category, [...set]]),
  );
}

/** The forbidden strings present in `text`, by category (exact substrings). */
export function findLeaks(text, forbidden) {
  const leaks = [];
  for (const [category, strings] of Object.entries(forbidden))
    for (const value of strings)
      if (text.includes(value)) leaks.push({ category, value });
  return leaks;
}

/** A short description of leaks by category, without echoing them in full. */
export function describeLeaks(leaks) {
  const counts = {};
  for (const { category } of leaks)
    counts[category] = (counts[category] ?? 0) + 1;
  return `report --show leaks ${Object.entries(counts)
    .map(([category, count]) => `${count} ${category}${count === 1 ? "" : "s"}`)
    .join(", ")}`;
}

/** Which earlier steps each step needs to have passed. */
export const PREREQUISITES = {
  quick: [],
  verify: ["quick"],
  rate: ["quick"],
  init: [],
  "report-on": ["init"],
  "report-show": ["init", "report-on"],
  "report-off": ["init"],
};

/**
 * Why a step cannot run yet: its own drift wins, then the first prerequisite
 * that did not pass. Returns undefined when it can run.
 */
export function blockedBy(id, parsed, results) {
  if (parsed?.drift) return { result: "docs-drift", ...parsed.drift };
  const missing = PREREQUISITES[id].find(
    (needed) => results[needed]?.result !== "passed",
  );
  if (missing)
    return {
      result: "not-run",
      note: `needs ${missing}, which ${results[missing]?.result === "docs-drift" ? "drifted from the docs" : results[missing]?.result === "not-run" ? "did not run" : "failed"}`,
    };
  return undefined;
}

/** One step's result: passed, failed with a note, docs drift or not run. */
export function evaluateStep({ id, drift, blocked, ok, note }) {
  if (drift)
    return {
      id,
      result: "docs-drift",
      expected: drift.expected,
      found: drift.found,
    };
  if (blocked) return { id, result: "not-run", note: blocked };
  return ok
    ? { id, result: "passed" }
    : { id, result: "failed", note: note ?? "failed" };
}

/** The run passes only when every step passed. */
export function overallVerdict(steps) {
  const missing = STEP_IDS.filter(
    (id) => !steps.some((step) => step.id === id),
  );
  if (missing.length > 0)
    return { passed: false, failure: `missing step(s): ${missing.join(", ")}` };
  const drifted = steps.filter((step) => step.result === "docs-drift");
  if (drifted.length > 0)
    return {
      passed: false,
      failure: `docs drift: ${drifted.map((step) => step.id).join(", ")}`,
    };
  const failed = steps.find((step) => step.result !== "passed");
  if (failed)
    return {
      passed: false,
      failure: `step ${failed.id} ${failed.result === "not-run" ? "did not run" : "failed"}${failed.note ? `: ${failed.note}` : ""}`,
    };
  return { passed: true, failure: null };
}

const clip = (text, max = 72) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
const seconds = (ms) => `${((ms ?? 0) / 1000).toFixed(1)}s`;
const RESULT_WORDS = {
  passed: "pass",
  failed: "FAIL",
  "docs-drift": "DOCS DRIFT",
  "not-run": "not run",
};

/** The printed step table, then notes, substitutions and the verdict. */
export function formatTable(run) {
  const idWidth = Math.max(...run.steps.map((step) => step.id.length));
  const resultWidth = Math.max(
    ...run.steps.map((step) => RESULT_WORDS[step.result].length),
  );
  const rows = run.steps.map((step) =>
    [
      step.id.padEnd(idWidth),
      RESULT_WORDS[step.result].padEnd(resultWidth),
      seconds(step.ms).padStart(7),
      `${KIT_PATH}:${step.line ?? "?"}`.padEnd(KIT_PATH.length + 5),
      clip(step.docLine ?? ""),
    ].join("  "),
  );
  const notes = run.steps.flatMap((step) => {
    if (step.result === "docs-drift")
      return [
        `  ${step.id}: docs drift — expected ${step.expected}; found ${step.found === null || step.found === undefined ? "nothing" : JSON.stringify(step.found)}`,
      ];
    if (step.note) return [`  ${step.id}: ${step.note}`];
    return [];
  });
  const substitutions = [
    ...new Set(run.steps.flatMap((step) => step.substitutions ?? [])),
  ];
  return [
    `partner-kit: idiom ${run.idiomVersion ?? "?"} (${run.source.kind}), following ${KIT_PATH}`,
    ...rows.map((row) => `  ${row}`),
    ...(notes.length > 0 ? ["notes:", ...notes] : []),
    ...(substitutions.length > 0
      ? [`substitutions: ${substitutions.join("; ")}`]
      : []),
    run.passed ? "partner-kit: PASSED" : `partner-kit: FAILED — ${run.failure}`,
  ].join("\n");
}

/** Appends one run to the record file's text; creates it when missing. */
export function appendRun(existingText, run) {
  let record = { version: RECORD_VERSION, runs: [] };
  if (existingText !== undefined && existingText.trim() !== "") {
    record = JSON.parse(existingText);
    if (record?.version !== RECORD_VERSION || !Array.isArray(record.runs))
      throw new Error(
        `unsupported partner-kit record version: ${JSON.stringify(record?.version)}`,
      );
  }
  record.runs.push(run);
  return `${JSON.stringify(record, null, 2)}\n`;
}
