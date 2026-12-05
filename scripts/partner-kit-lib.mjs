// Pure helpers for scripts/partner-kit.mjs: read the Terminal path from
// docs/tester-kit.md (each step's documented command and its doc line) and
// the GitHub-synced start (the workflow on the page it links to), build
// the argv and environment each step runs with, check `report --show` for
// leaks from the sample, decide each step and maintain the committed record.
// No I/O here beyond the arguments each function takes, so
// test/partner-kit.test.ts covers them offline.

import { parse as parseYaml } from "yaml";
import {
  IDIOM_ACTION,
  isPlanted,
  parseWorkflowJob,
} from "./check-pipelines-lib.mjs";
import { PACKAGE_NAME } from "./first-run-lib.mjs";
import { markdown } from "./github-action/common.mjs";

/** The Terminal start's steps, which parseTesterKit reads. */
export const TERMINAL_STEP_IDS = [
  "quick",
  "verify",
  "rate",
  "init",
  "report-on",
  "report-show",
  "report-off",
];
export const STEP_IDS = [...TERMINAL_STEP_IDS, "github"];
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

/** The fenced blocks of some lines: language, opening line and raw lines. */
function fences(lines) {
  const result = [];
  let current;
  for (const { text, line } of lines) {
    const trimmed = text.trim();
    if (current === undefined) {
      const open = /^```(\w*)\s*$/.exec(trimmed);
      if (open) current = { lang: open[1], line, lines: [] };
    } else if (trimmed.startsWith("```")) {
      result.push(current);
      current = undefined;
    } else current.lines.push({ text, line });
  }
  return result;
}

/** The `sh` fences of some lines: each command line with its doc line. */
function shellFences(lines) {
  return fences(lines)
    .filter((fence) => ["sh", "bash", "shell"].includes(fence.lang))
    .map((fence) =>
      fence.lines
        .map(({ text, line }) => ({ text: text.trim(), line }))
        .filter(({ text }) => text !== "" && !text.startsWith("#")),
    );
}

const drift = (expected, found, line, doc) => ({
  drift: { expected, found, line, ...(doc ? { doc } : {}) },
});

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

/** A `### <heading>` under "## Choose your start", and that `##` section. */
function startSection(all, heading) {
  const index = all.findIndex(
    (section) => section.level === 2 && section.heading === "Choose your start",
  );
  if (index === -1) return {};
  const found = all
    .slice(index + 1)
    .find(
      (section, offset, rest) =>
        section.level === 3 &&
        section.heading === heading &&
        rest.slice(0, offset).every((before) => before.level === 3),
    );
  return { start: all[index], found };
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
  const { start, found: terminal } = startSection(all, "Terminal");
  if (!terminal)
    steps.quick = drift(
      '"### Terminal" under "## Choose your start"',
      null,
      start?.line ?? 1,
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

export const GITHUB_SECTION = "GitHub-synced, no terminal";
/** The page's only variant a local pull request can run: the Action starts the app. */
export const GITHUB_VARIANT = "Start a static or dev server";
const WORKFLOW_NAME = /name it `(\.github\/workflows\/[^`]+\.ya?ml)`/;
const LINK = /\[[^\]]*\]\(([^)\s]+)\)/g;

/**
 * The repo source of a docs link: `https://idiom.build/docs/<slug>` (with an
 * optional `#…` or trailing `/`) or a relative `…/site/docs/<slug>.md`.
 */
export function docPathForLink(href) {
  const site = /^https:\/\/idiom\.build\/docs\/([a-z0-9-]+)\/?(?:#.*)?$/.exec(
    href,
  );
  if (site) return `site/docs/${site[1]}.md`;
  const relative = /^(?:\.\.?\/)*site\/docs\/([a-z0-9-]+)\.md(?:#.*)?$/.exec(
    href,
  );
  return relative ? `site/docs/${relative[1]}.md` : undefined;
}

const triggers = (on) =>
  typeof on === "string"
    ? [on]
    : Array.isArray(on)
      ? on
      : on && typeof on === "object"
        ? Object.keys(on)
        : [];
const indentOf = (text) => /^\s*/.exec(text)[0].length;

/**
 * Reads the GitHub-synced start: the kit section, the page it links to, the
 * workflow file name that page gives and its "Start a static or dev server"
 * workflow. Each problem is drift at its own line, with `doc` naming the file
 * (the kit or the linked page). `readDoc(path)` returns a repo file's text or
 * undefined; `actionInputs` are the input names in action.yml.
 */
export function parseGithubStart({ kit, readDoc, actionInputs }) {
  const all = sections(kit);
  const { start, found: section } = startSection(all, GITHUB_SECTION);
  if (!section)
    return drift(
      `"### ${GITHUB_SECTION}" under "## Choose your start"`,
      null,
      start?.line ?? 1,
      KIT_PATH,
    );
  let link;
  for (const { text, line } of section.lines) {
    for (const match of text.matchAll(LINK)) {
      const path = docPathForLink(match[1]);
      if (path) {
        link = { text: text.trim(), line, href: match[1], path };
        break;
      }
    }
    if (link) break;
  }
  if (!link)
    return drift(
      "a link to the GitHub setup page (https://idiom.build/docs/<page>)",
      section.lines.find(({ text }) => text.trim() !== "")?.text.trim() ?? null,
      section.line,
      KIT_PATH,
    );
  const page = readDoc(link.path);
  if (page === undefined)
    return drift(
      `a page at ${link.path} for the link`,
      link.href,
      link.line,
      KIT_PATH,
    );

  const pageLines = page.split(/\r?\n/);
  const at = (doc, expected, found, line) => drift(expected, found, line, doc);
  const title = pageLines.findIndex((text) => /^# /.test(text)) + 1 || 1;
  const named = pageLines.findIndex((text) => WORKFLOW_NAME.test(text));
  if (named === -1)
    return at(
      link.path,
      "the workflow file name (name it `.github/workflows/<file>.yml`)",
      null,
      title,
    );
  const workflowPath = WORKFLOW_NAME.exec(pageLines[named])[1];

  const variant = sectionBody(sections(page), GITHUB_VARIANT);
  if (!variant)
    return at(link.path, `section "## ${GITHUB_VARIANT}"`, null, title);
  const fence = fences(variant.lines).find((block) =>
    ["yaml", "yml"].includes(block.lang),
  );
  if (!fence)
    return at(
      link.path,
      `a yaml workflow under "## ${GITHUB_VARIANT}"`,
      null,
      variant.line,
    );
  const fenceLines = fence.lines;
  const firstLine = fenceLines[0]?.line ?? fence.line + 1;
  const text = fenceLines.map((entry) => entry.text).join("\n");
  const lineOf = (pattern, from = 0) =>
    fenceLines.slice(from).find((entry) => pattern.test(entry.text));

  let workflow;
  try {
    workflow = parseYaml(text);
  } catch (error) {
    return at(link.path, "a workflow that parses", error.message, firstLine);
  }
  if (!triggers(workflow?.on).includes("pull_request")) {
    const onLine = lineOf(/^on:/);
    return at(
      link.path,
      "a workflow that runs on pull_request",
      onLine?.text.trim() ?? null,
      onLine?.line ?? firstLine,
    );
  }
  const jobIds = Object.keys(workflow?.jobs ?? {});
  if (jobIds.length !== 1)
    return at(
      link.path,
      "exactly one job",
      jobIds.join(", ") || null,
      lineOf(/^jobs:/)?.line ?? firstLine,
    );
  const [jobId] = jobIds;
  const stepsLine = lineOf(/^\s+steps:/);
  const usesIndex = fenceLines.findIndex((entry) =>
    /^\s*-?\s*uses:\s*mattskilly\/idiom@/.test(entry.text),
  );
  const job = parseWorkflowJob(text, jobId);
  if (usesIndex === -1 || !job.ok) {
    const uses = fenceLines
      .filter((entry) => /uses:/.test(entry.text))
      .map((entry) => entry.text.trim());
    return at(
      link.path,
      `a ${IDIOM_ACTION.source} step in the ${jobId} job`,
      job.ok ? null : job.problems.join("; ") || uses.join("; ") || null,
      stepsLine?.line ?? firstLine,
    );
  }
  const unsupported = job.value.steps.find(
    (entry) => entry.kind === "unsupported",
  );
  if (unsupported)
    return at(
      link.path,
      "only checkout, setup-node, run and Idiom Action steps",
      unsupported.reason,
      stepsLine?.line ?? firstLine,
    );
  const action = job.value.steps.find((entry) => entry.kind === "action");
  const usesLine = fenceLines[usesIndex];

  // Each `with:` key on its own line: the lines of this step deeper than the
  // `with:` line, up to the next line no deeper than the step's own dash.
  const stepIndent = indentOf(usesLine.text);
  const inputLines = {};
  let withIndent;
  for (const entry of fenceLines.slice(usesIndex + 1)) {
    if (entry.text.trim() === "") continue;
    const indent = indentOf(entry.text);
    if (indent <= stepIndent) break;
    if (withIndent === undefined) {
      if (/^\s*with:\s*$/.test(entry.text)) withIndent = indent;
      continue;
    }
    if (indent <= withIndent) break;
    const key = /^\s+([A-Za-z0-9_-]+):/.exec(entry.text);
    if (!key) continue;
    if (!actionInputs.includes(key[1]))
      return at(
        link.path,
        `an input of the mattskilly/idiom Action (action.yml): ${actionInputs.join(", ")}`,
        entry.text.trim(),
        entry.line,
      );
    inputLines[key[1]] = entry.line;
  }
  if (
    !inputLines["start-command"] ||
    !inputLines["ready-url"] ||
    inputLines.url
  )
    return at(
      link.path,
      "start-command and ready-url, without url (the Action starts the app)",
      usesLine.text.trim(),
      usesLine.line,
    );
  const readyText = fenceLines.find(
    (entry) => entry.line === inputLines["ready-url"],
  ).text;
  let port;
  try {
    const url = new URL(String(action.with["ready-url"]));
    if (/^https?:$/.test(url.protocol) && url.port) port = Number(url.port);
  } catch {}
  if (!port)
    return at(
      link.path,
      "a ready-url with an explicit port (http://127.0.0.1:<port>/)",
      readyText.trim(),
      inputLines["ready-url"],
    );
  const startText = fenceLines.find(
    (entry) => entry.line === inputLines["start-command"],
  ).text;
  if (!new RegExp(`(?<!\\d)${port}(?!\\d)`).test(startText))
    return at(
      link.path,
      `a start-command serving the ready-url port ${port}`,
      startText.trim(),
      inputLines["start-command"],
    );
  return {
    doc: KIT_PATH,
    line: link.line,
    docLine: link.text,
    linkedDoc: link.path,
    workflowPath,
    workflow: {
      doc: link.path,
      line: firstLine,
      text,
      jobId,
      ref: action.ref,
      port,
      inputLines,
    },
  };
}

/**
 * The documented workflow with a free port for the example port, on the
 * start-command and ready-url lines only. Throws when a recorded line no
 * longer holds the port: a parser bug, not drift.
 */
export function githubWorkflowFor(parsed, { port }) {
  const { workflow } = parsed;
  const lines = workflow.text.split("\n");
  const pattern = new RegExp(`(?<!\\d)${workflow.port}(?!\\d)`, "g");
  for (const name of ["start-command", "ready-url"]) {
    const index = workflow.inputLines[name] - workflow.line;
    if (!pattern.test(lines[index] ?? ""))
      throw new Error(`${name} line has no port ${workflow.port}`);
    pattern.lastIndex = 0;
    lines[index] = lines[index].replace(pattern, String(port));
  }
  return {
    text: lines.join("\n"),
    substitutions: [
      `a free port for the example port ${workflow.port} (start-command, ready-url)`,
    ],
  };
}

/** A quick-review finding (the Action's normalized shape) that is the planted one. */
export function isPlantedQuick(finding, regression) {
  return isPlanted(finding, regression) || finding?.rule === regression.rule;
}

/** The rule column of each finding bullet in a quick comment. */
function commentRules(comment) {
  return (comment ?? "")
    .split("\n")
    .map((line) => /^- \*\*[^*]+\*\* · (\S+?): /.exec(line)?.[1])
    .filter(Boolean);
}

/**
 * Whether a rendered quick comment lists the planted rule among its findings.
 * The comment escapes Markdown (axe:color\-contrast), so the names are
 * escaped the same way before comparing.
 */
export function commentNamesPlanted(comment, regression) {
  const names = [regression.rule, ...(regression.ruleIds ?? [])].map(markdown);
  return commentRules(comment).some((rule) => names.includes(rule));
}

/**
 * "Fixed" in quick mode, which has no baseline or resolved section: the fix
 * pass completed without review errors, the comment does not call the review
 * incomplete or name the planted rule, and no planted finding remains.
 */
export function quickFixed(
  { failed, operationalErrors = [], comment, findings = [] },
  regression,
) {
  if (failed) return { ok: false, note: "the fix pass did not complete" };
  if (operationalErrors.length > 0)
    return {
      ok: false,
      note: `the fix review was incomplete: ${operationalErrors[0]}`,
    };
  if ((comment ?? "").includes("Review incomplete"))
    return {
      ok: false,
      note: "the fix review was incomplete: the comment says Review incomplete",
    };
  if (commentNamesPlanted(comment, regression))
    return {
      ok: false,
      note: `the fix comment still names ${regression.rule}`,
    };
  if (findings.some((finding) => isPlantedQuick(finding, regression)))
    return {
      ok: false,
      note: `the fix review still finds ${regression.rule}`,
    };
  return { ok: true };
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
  github: [],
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

/** The steps `--only` asks for, in STEP_IDS order; none means all. */
export function selectSteps(only) {
  if (!only?.length) return [...STEP_IDS];
  for (const id of only)
    if (!STEP_IDS.includes(id))
      throw new Error(`unknown step ${id}; one of ${STEP_IDS.join(", ")}`);
  return STEP_IDS.filter((id) => only.includes(id));
}

/** The run passes only when every selected step passed. */
export function overallVerdict(steps, selected = STEP_IDS) {
  const missing = selected.filter(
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
  const docWidth = Math.max(
    ...run.steps.map((step) => (step.doc ?? KIT_PATH).length),
  );
  const rows = run.steps.map((step) =>
    [
      step.id.padEnd(idWidth),
      RESULT_WORDS[step.result].padEnd(resultWidth),
      seconds(step.ms).padStart(7),
      `${step.doc ?? KIT_PATH}:${step.line ?? "?"}`.padEnd(docWidth + 5),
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
    `partner-kit: idiom ${run.idiomVersion ?? "?"} (${run.source.kind}), following ${KIT_PATH}${run.only ? ` (only ${run.only.join(", ")})` : ""}`,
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
