// Pure helpers for scripts/first-run.mjs: parse the documented getting-started
// path, build the clean child environment, read the quick-review summary,
// decide pass/fail and maintain the committed record. No I/O here beyond the
// arguments each function takes, so test/first-run.test.ts covers them offline.

import { join } from "node:path";

export const BUDGET_MS = 120_000;
export const PACKAGE_NAME = "@mattskilly/idiom";
export const RECORD_VERSION = 1;
/** The self-install's start line: proof the measured run installed the browser itself. */
export const BROWSER_INSTALL_START_LINE =
  "Installing the browser Idiom captures with (one time, ~150 MB)…";
/**
 * The self-install's end line, as Idiom has printed it since 0.26.0
 * (`browserInstalledLine` in src/capture/browser-install.ts).
 */
export const BROWSER_INSTALL_END_LINE =
  /^Browser installed \(Chromium for Playwright \S+\) in \d+(\.\d+)?s\.$/;
/** What the runner's preload prints on stderr when Idiom's own process starts. */
export const IDIOM_START_LINE = "first-run: idiom process started";
/** The recorded phases of the one line, in order; they sum to its time. */
export const PHASE_IDS = ["package-fetch", "browser-install", "review"];

const NPM_LINE = `npm install -g ${PACKAGE_NAME}`;
const SKILLS_LINE = "npx skills add mattskilly/idiom --skill idiom";
const PLAYWRIGHT_LINE = /npx playwright@(\d+\.\d+\.\d+) install chromium/;
const ONE_LINE = new RegExp(
  `^npx ${PACKAGE_NAME.replace("/", "\\/")} quick (https?:\\/\\/\\S+)$`,
);
const CI_BROWSER_LINE = /`(npx playwright@\d+\.\d+\.\d+ install chromium)`/;
const QUICK_LINE = /^idiom quick (https?:\/\/\S+)$/;
const FENCE_OPEN = /^```(sh|bash|shell)\s*$/;
const ANY_FENCE_OPEN = /^```(\w*)\s*$/;

/** Splits markdown into `## ` sections keyed by heading text. */
function sections(markdown) {
  const result = [];
  let current;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^## (.+?)\s*$/.exec(line);
    if (heading) {
      current = { heading: heading[1], lines: [] };
      result.push(current);
    } else if (current) current.lines.push(line);
  }
  return result;
}

/** Every fence in a section: its language and command lines (comments and blanks dropped). */
function fences(lines) {
  const result = [];
  let current;
  for (const line of lines) {
    const trimmed = line.trim();
    if (current === undefined) {
      const open = ANY_FENCE_OPEN.exec(trimmed);
      if (open) current = { lang: open[1], lines: [] };
    } else if (trimmed.startsWith("```")) {
      result.push(current);
      current = undefined;
    } else if (trimmed !== "" && !trimmed.startsWith("#"))
      current.lines.push(trimmed);
  }
  return result;
}

/** The command lines of the first sh fence in a section, or undefined. */
function firstShellBlock(lines) {
  return fences(lines).find((fence) => FENCE_OPEN.test(`\`\`\`${fence.lang}`))
    ?.lines;
}

function findSection(all, number, title) {
  return all.find((section) =>
    new RegExp(`^${number}\\.\\s+${title}$`).test(section.heading),
  );
}

/**
 * Reads the first-run path from site/docs/getting-started.md. "## 1. Install"
 * is one line per surface: the Claude Code `/plugin` block, the Codex block,
 * the any-agent `npx skills` line, the Terminal one line
 * (`npx @mattskilly/idiom quick <url>`) and the optional keep-the-CLI npm
 * line. A manual browser install in those blocks is drift: the browser
 * installs itself. The CI note's inline `npx playwright@… install chromium`
 * is the deliberate pre-install that CI setups use. Anything the check does
 * not recognise is reported, never skipped.
 */
export function parseGettingStarted(markdown) {
  const problems = [];
  const all = sections(markdown);
  const installSection = findSection(all, 1, "Install");
  const reviewSection = findSection(all, 2, "Review a page");
  if (!installSection) problems.push('missing section "## 1. Install"');
  if (!reviewSection) problems.push('missing section "## 2. Review a page"');

  let npmLine;
  let oneLine;
  let ciBrowserLine;
  const surfaces = [];
  if (installSection) {
    for (const fence of fences(installSection.lines)) {
      if (fence.lines.length === 0) continue;
      if (fence.lines.some((line) => PLAYWRIGHT_LINE.test(line))) {
        problems.push(
          "the install section still asks for a manual browser install",
        );
        continue;
      }
      if (fence.lang === "text") {
        if (fence.lines.every((line) => line.startsWith("/plugin ")))
          surfaces.push("claude-code");
        else
          problems.push(
            `unrecognised install block: ${JSON.stringify(fence.lines.join("; "))}`,
          );
        continue;
      }
      if (!FENCE_OPEN.test(`\`\`\`${fence.lang}`)) {
        problems.push(`unrecognised install fence language: ${fence.lang}`);
        continue;
      }
      if (fence.lines.every((line) => line.startsWith("codex "))) {
        surfaces.push("codex");
        continue;
      }
      for (const line of fence.lines) {
        const one = ONE_LINE.exec(line);
        if (line === SKILLS_LINE) surfaces.push("any-agent");
        else if (one && oneLine === undefined)
          oneLine = { line, placeholderUrl: one[1] };
        else if (line === NPM_LINE && npmLine === undefined) npmLine = line;
        else
          problems.push(`unrecognised install line: ${JSON.stringify(line)}`);
      }
    }
    if (oneLine === undefined)
      problems.push(
        `install section has no "npx ${PACKAGE_NAME} quick <url>" line`,
      );
    if (npmLine === undefined)
      problems.push(`install section has no "${NPM_LINE}" line`);
    const ci = CI_BROWSER_LINE.exec(installSection.lines.join("\n"));
    if (ci) ciBrowserLine = ci[1];
    else
      problems.push(
        'install section has no CI note with "npx playwright@<version> install chromium"',
      );
  }

  let quickLine;
  let placeholderUrl;
  if (reviewSection) {
    const block = firstShellBlock(reviewSection.lines);
    if (!block) problems.push('no sh code block under "## 2. Review a page"');
    else {
      for (const line of block) {
        const quick = QUICK_LINE.exec(line);
        if (quick && quickLine === undefined) {
          quickLine = line;
          placeholderUrl = quick[1];
        } else
          problems.push(`unrecognised review line: ${JSON.stringify(line)}`);
      }
      if (quickLine === undefined)
        problems.push('review block has no "idiom quick <url>" line');
    }
  }

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    install: { oneLine, npmLine, ciBrowserLine, surfaces },
    review: { quickLine, placeholderUrl },
  };
}

/**
 * The documented npm line, parametrised to a version or a local tarball.
 * Returns the argv to spawn.
 */
export function installCommand({ npmLine, version, tarball }) {
  if (npmLine !== NPM_LINE)
    throw new Error(`unexpected install line: ${JSON.stringify(npmLine)}`);
  if (version && tarball)
    throw new Error("pass either a version or a tarball, not both");
  if (!version && !tarball) throw new Error("pass a version or a tarball");
  const spec = tarball ?? `${PACKAGE_NAME}@${version}`;
  return ["npm", "install", "-g", spec];
}

/**
 * The documented one line, pinned to a version or a local tarball, with the
 * doc's placeholder swapped for the sample. `-y` matches npx's non-TTY
 * default; the record lists both as substitutions.
 */
export function oneLineCommand({
  line,
  placeholderUrl,
  sampleUrl,
  version,
  tarball,
}) {
  const match = ONE_LINE.exec(line ?? "");
  if (!match || match[1] !== placeholderUrl)
    throw new Error(`unexpected one line: ${JSON.stringify(line)}`);
  if (version && tarball)
    throw new Error("pass either a version or a tarball, not both");
  if (!version && !tarball) throw new Error("pass a version or a tarball");
  return tarball
    ? ["npx", "-y", `--package=${tarball}`, "idiom", "quick", sampleUrl]
    : ["npx", "-y", `${PACKAGE_NAME}@${version}`, "quick", sampleUrl];
}

/** The quick-review argv with the doc's placeholder swapped for the sample. */
export function quickCommand({ quickLine, placeholderUrl, sampleUrl }) {
  const match = QUICK_LINE.exec(quickLine ?? "");
  if (!match || match[1] !== placeholderUrl)
    throw new Error(`unexpected review line: ${JSON.stringify(quickLine)}`);
  return ["idiom", "quick", sampleUrl];
}

/**
 * A fresh child environment: nothing from the parent process except what is
 * listed here. HOME and the XDG dirs point inside the temporary root, so
 * npm, Playwright and Idiom find no existing state.
 */
export function cleanEnvironment({ root, nodeBin, lang, term }) {
  const home = join(root, "home");
  return {
    PATH: [
      join(root, "prefix", "bin"),
      nodeBin,
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ].join(":"),
    HOME: home,
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    TMPDIR: join(root, "tmp"),
    npm_config_cache: join(root, "npm-cache"),
    npm_config_prefix: join(root, "prefix"),
    npm_config_userconfig: join(home, ".npmrc"),
    LANG: lang || "en_US.UTF-8",
    TERM: term || "dumb",
  };
}

/**
 * A CommonJS preload for NODE_OPTIONS=--require. Every node process in the
 * one line's tree loads it (npx, npm, the Playwright installer); it prints
 * IDIOM_START_LINE only in the process whose entry script resolves inside
 * an installed @mattskilly/idiom package, and never throws.
 */
export function markerPreloadSource() {
  const needle = `${["", "node_modules", ...PACKAGE_NAME.split("/"), ""].join("/")}`;
  return `"use strict";
try {
  const entry = process.argv[1];
  if (entry) {
    const real = require("node:fs").realpathSync(entry).split("\\\\").join("/");
    if (real.includes(${JSON.stringify(needle)})) {
      process.stderr.write(${JSON.stringify(`${IDIOM_START_LINE}\n`)});
    }
  }
} catch {}
`;
}

/** The child environment with the marker preload added. */
export function withMarkerPreload(env, preloadPath) {
  return { ...env, NODE_OPTIONS: `--require ${JSON.stringify(preloadPath)}` };
}

/**
 * Splits the one line's time into package fetch (spawn to Idiom's process
 * start), browser self-install (its start line to its end line) and review
 * (Idiom's start to the summary, less the install). `stderrLines` are
 * `{ line, ms }` in arrival order; the first of each marker counts. The
 * integer phases sum exactly to the rounded total. A missing or out-of-order
 * marker returns a problem instead of numbers.
 */
export function splitPhases({ stderrLines, totalMs }) {
  const first = (match) =>
    stderrLines.find(({ line }) => match(line.trim()))?.ms;
  const started = first((line) => line === IDIOM_START_LINE);
  const installStart = first((line) => line === BROWSER_INSTALL_START_LINE);
  const installEnd = first((line) => BROWSER_INSTALL_END_LINE.test(line));
  const problem = (text) => ({ phases: null, problem: text });
  if (started === undefined) return problem("no Idiom process start marker");
  if (installStart === undefined && installEnd !== undefined)
    return problem("browser install end without its start");
  if (installStart !== undefined && installEnd === undefined)
    return problem("browser install start without its end");
  if (installStart !== undefined && installStart < started)
    return problem("browser install started before Idiom's process");
  if (installEnd !== undefined && installEnd < installStart)
    return problem("browser install ended before it started");
  if ([started, installStart, installEnd].some((ms) => ms > totalMs))
    return problem("a marker arrived after the summary");
  const total = Math.round(totalMs);
  const fetch = Math.round(started);
  const install =
    installStart === undefined ? 0 : Math.round(installEnd - installStart);
  return {
    phases: [
      { id: PHASE_IDS[0], ms: fetch },
      { id: PHASE_IDS[1], ms: install },
      { id: PHASE_IDS[2], ms: total - fetch - install },
    ],
    problem: null,
  };
}

const QUICK_SUMMARY =
  /^Quick review: (\d+) finding\(s\), .* — Markdown: (.+?) — HTML: /m;

/** The count and report path from `idiom quick`'s summary line. */
export function parseQuickSummary(stdoutText) {
  const match = QUICK_SUMMARY.exec(stdoutText ?? "");
  if (!match) return null;
  return { count: Number(match[1]), reportPath: match[2] };
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

/**
 * Decides the run. Docs drift first (the check could not follow the docs),
 * then the first failed step, then no finding, then the time budget.
 */
export function evaluateRun({
  steps,
  firstFinding,
  docsProblems = [],
  budgetMs = BUDGET_MS,
}) {
  const totalMs = Math.round(steps.reduce((sum, step) => sum + step.ms, 0));
  const fail = (failure) => ({ totalMs, passed: false, failure });
  if (docsProblems.length > 0)
    return fail(`docs drift: ${docsProblems.join("; ")}`);
  const failed = steps.find((step) => !step.ok);
  if (failed)
    return fail(
      `step ${failed.id} failed${failed.note ? `: ${failed.note}` : ""}`,
    );
  if (!firstFinding || firstFinding.count < 1)
    return fail("no finding appeared");
  if (totalMs > budgetMs) {
    const slowest = steps.reduce((a, b) => (b.ms > a.ms ? b : a));
    return fail(
      `total ${seconds(totalMs)} exceeds ${seconds(budgetMs)} budget (slowest step: ${slowest.id} ${seconds(slowest.ms)})`,
    );
  }
  return { totalMs, passed: true, failure: null };
}

/** Appends one run to the record file's text; creates it when missing. */
export function appendRun(existingText, run) {
  let record = { version: RECORD_VERSION, runs: [] };
  if (existingText !== undefined && existingText.trim() !== "") {
    record = JSON.parse(existingText);
    if (record?.version !== RECORD_VERSION || !Array.isArray(record.runs))
      throw new Error(
        `unsupported first-run record version: ${JSON.stringify(record?.version)}`,
      );
  }
  record.runs.push(run);
  return `${JSON.stringify(record, null, 2)}\n`;
}

/** The printed summary: one row per step, then the total and verdict. */
export function formatTable(run) {
  const width = Math.max(5, ...run.steps.map((step) => step.id.length));
  const rows = run.steps.flatMap((step) => [
    `  ${step.id.padEnd(width)}  ${seconds(step.ms).padStart(8)}  ${step.ok ? "ok" : "FAILED"}  ${step.command}`,
    ...(step.phases ?? []).map(
      (phase) => `    ${phase.id.padEnd(15)}  ${seconds(phase.ms).padStart(8)}`,
    ),
    ...(step.phasesNote ? [`    phases: not split — ${step.phasesNote}`] : []),
  ]);
  const finding = run.firstFinding
    ? `${run.firstFinding.count} finding(s); first: ${run.firstFinding.ruleId ?? "?"} — ${run.firstFinding.title ?? ""}`
    : "no finding";
  return [
    `first-run: idiom ${run.idiomVersion ?? "?"} (${run.source.kind})`,
    ...rows,
    `  ${"total".padEnd(width)}  ${seconds(run.totalMs).padStart(8)}  budget ${seconds(run.budgetMs)}`,
    `  ${finding}`,
    "  not counted: sample server start",
    run.passed ? "first-run: PASSED" : `first-run: FAILED — ${run.failure}`,
  ].join("\n");
}
