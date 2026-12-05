#!/usr/bin/env node
// Rehearses docs/tester-kit.md ("Your first week with Idiom") as written, for
// the Terminal start, against a bundled sample app with a planted problem.
//
//   bun run check:partner-kit                       package.json's version from npm
//   bun run check:partner-kit --version 0.26.0      a given published version
//   bun run check:partner-kit --tarball <path>      a local npm pack tarball
//   options: --record <file> (default docs/partner-kit.json), --no-record, --keep
//
// Every command comes from the kit's own code blocks; only the package pin
// and the documented placeholders (the localhost URL, the example run
// directory) are substituted. A step the rehearsal cannot find in the doc is
// docs drift, never worked around. Steps: the Terminal quick review; the
// planted fix (standing in for the agent) and the documented rerun; rating
// the original run under a pseudo-terminal (script(1), so macOS or Linux)
// with scripted keys; `init --yes` and `report --on/--show/--off`, checking
// the shown report holds nothing from the sample. It never sends a report:
// every step but `report --show` runs with IDIOM_NO_REPORT=1, and
// `idiom report` itself never sends. The result is appended to the record.
//
// Needs network access (the npx fetch, the browser self-install). Each step
// is spawned as its own process group; on a timeout only that group, by the
// PID this script spawned, is killed. Never kill by name or pattern: parallel
// builds share this host.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { arch, cpus, release, tmpdir, totalmem } from "node:os";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  resolve,
} from "node:path";
import { parseArgs } from "node:util";
import { applyLine, isPlanted } from "./check-pipelines-lib.mjs";
import {
  cleanEnvironment,
  PACKAGE_NAME,
  parseQuickSummary,
} from "./first-run-lib.mjs";
import {
  appendRun,
  blockedBy,
  describeLeaks,
  evaluateStep,
  expectedRatings,
  findLeaks,
  forbiddenStrings,
  formatTable,
  KIT_PATH,
  keyFor,
  overallVerdict,
  parseTesterKit,
  ptyArgv,
  RATE_PROMPT_TEXT,
  STEP_IDS,
  stepCommand,
  stepEnvironment,
} from "./partner-kit-lib.mjs";
import { runInteractive, runStep, stepNote } from "./process-step.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");
const QUICK_TIMEOUT_MS = 600_000;
const STEP_TIMEOUT_MS = 300_000;
const RATE_TIMEOUT_MS = 120_000;

const { values: args } = parseArgs({
  options: {
    version: { type: "string" },
    tarball: { type: "string" },
    record: { type: "string" },
    "no-record": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
  },
  strict: true,
});
if (args.version && args.tarball) {
  console.error("partner-kit: pass --version or --tarball, not both");
  process.exit(2);
}
if (process.platform === "win32") {
  console.error(
    "partner-kit: needs script(1) for the rate step: macOS or Linux",
  );
  process.exit(2);
}

const packageJson = JSON.parse(
  await readFile(join(repositoryRoot, "package.json"), "utf8"),
);
const tarball = args.tarball ? resolve(args.tarball) : undefined;
const version = tarball ? undefined : (args.version ?? packageJson.version);
const recordPath = resolve(
  repositoryRoot,
  args.record ?? join("docs", "partner-kit.json"),
);

function toolVersion(command, env) {
  const result = spawnSync(command, ["--version"], { env, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function docsCommit() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

/** Serves `publicDir`, reading from disk per request so the fix shows at once. */
async function serve(publicDir) {
  const server = createServer(async (request, response) => {
    request.resume();
    let path = decodeURIComponent((request.url ?? "/").split("?")[0]);
    if (path.endsWith("/")) path += "index.html";
    const file = normalize(join(publicDir, path));
    if (!file.startsWith(publicDir)) {
      response.statusCode = 403;
      response.end("forbidden");
      return;
    }
    try {
      const body = await readFile(file);
      response.setHeader("content-type", TYPES[extname(file)] ?? "text/plain");
      response.end(body);
    } catch {
      response.statusCode = 404;
      response.end("not found");
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

const kitText = await readFile(join(repositoryRoot, KIT_PATH), "utf8");
const kit = parseTesterKit(kitText);

const nodeBin = dirname(process.execPath);
if (!existsSync(join(nodeBin, "npx"))) {
  console.error(
    `partner-kit: npx is not next to node in ${nodeBin}; run with a Node install that ships npm and npx`,
  );
  process.exit(2);
}

const root = await realpath(
  await mkdtemp(join(tmpdir(), "idiom-partner-kit-")),
);
const base = {
  ...cleanEnvironment({
    root,
    nodeBin,
    lang: process.env.LANG,
    term: process.env.TERM,
  }),
  GIT_TERMINAL_PROMPT: "0",
};
for (const directory of [
  base.HOME,
  base.TMPDIR,
  base.npm_config_cache,
  base.npm_config_prefix,
  join(root, "work"),
]) {
  await mkdir(directory, { recursive: true });
}
await writeFile(base.npm_config_userconfig, "");

const fixtureRoot = join(repositoryRoot, "scripts", "fixtures", "pipelines");
const regression = await readJson(join(fixtureRoot, "regression.json"));
const app = join(root, "work", "app");
// The kit's Terminal start runs from a directory without Idiom
// configuration, so the sample's own .idiom/ (used by the build setups) stays
// behind; `init --yes` creates one later, as the kit says.
await cp(join(fixtureRoot, "app"), app, {
  recursive: true,
  filter: (source) => basename(source) !== ".idiom",
});
const plantedFile = join(app, regression.file);
await writeFile(
  plantedFile,
  applyLine(
    await readFile(plantedFile, "utf8"),
    regression.line,
    regression.regression,
  ),
);
const pageHtml = await readFile(join(app, "public", "index.html"), "utf8");

const results = {};
const steps = [];
const idiomVersion = tarball
  ? (/idiom-(\d+\.\d+\.\d+[^/]*?)\.tgz$/.exec(tarball)?.[1] ?? null)
  : version;
let sample;
let exitCode = 1;
let savedDir;
let originalFindings = [];

/** Records one step: its doc line, the command run and the result. */
function record(id, outcome, extra = {}) {
  const parsed = kit.steps[id];
  const step = {
    ...outcome,
    line: parsed.drift ? parsed.drift.line : parsed.line,
    docLine: parsed.drift ? (parsed.drift.found ?? null) : parsed.docLine,
    ms: Math.round(extra.ms ?? 0),
    ...(extra.command ? { command: extra.command } : {}),
    ...(extra.substitutions ? { substitutions: extra.substitutions } : {}),
  };
  results[id] = step;
  steps.push(step);
}

const shown = (argv) =>
  (tarball
    ? argv.map((arg) => arg.replace(tarball, basename(tarball)))
    : argv
  ).join(" ");

/**
 * Runs one step when it can: drift and unmet prerequisites are recorded
 * without running. `check` turns the process result into { ok, note }.
 */
async function step(id, { run, check }) {
  const blocked = blockedBy(id, kit.steps[id], results);
  if (blocked) {
    record(
      id,
      blocked.result === "docs-drift"
        ? evaluateStep({ id, drift: blocked })
        : evaluateStep({ id, blocked: blocked.note }),
    );
    return;
  }
  const command = stepCommand(id, kit.steps[id], {
    quick: kit.steps.quick,
    sampleUrl: sample.url,
    savedDir,
    version,
    tarball,
  });
  console.log(`partner-kit: ${id} — ${command.docLine}`);
  const result = await run(command.argv);
  let verdict;
  if (result.code !== 0 || result.timedOut || result.error)
    verdict = { ok: false, note: stepNote(result) };
  else verdict = await check(result);
  record(id, evaluateStep({ id, ...verdict }), {
    ms: result.ms,
    command: shown(command.argv),
    substitutions: command.substitutions,
  });
}

const runIn = (id, timeoutMs) => (argv) =>
  runStep(id, argv, {
    env: stepEnvironment(id, base),
    cwd: app,
    timeoutMs,
  });

const findingsOf = async (summary) => {
  const path = isAbsolute(summary.reportPath)
    ? summary.reportPath
    : join(app, summary.reportPath);
  const findings = await readJson(join(dirname(path), "findings.json"));
  return Array.isArray(findings) ? findings : undefined;
};

try {
  sample = await serve(join(app, "public"));

  // Terminal start: the one-line quick review shows the planted finding.
  await step("quick", {
    run: runIn("quick", QUICK_TIMEOUT_MS),
    check: async (result) => {
      const summary = parseQuickSummary(result.stdout);
      if (!summary) return { ok: false, note: "no Quick review summary line" };
      if (summary.count < 1) return { ok: false, note: "no finding appeared" };
      const findings = await findingsOf(summary);
      if (!findings) return { ok: false, note: "no readable findings.json" };
      if (!findings.some((finding) => isPlanted(finding, regression)))
        return { ok: false, note: `no ${regression.rule} finding` };
      // What the doc says to save: the printed path minus /report.md.
      savedDir = dirname(summary.reportPath);
      originalFindings = findings;
      return { ok: true };
    },
  });

  // Review, fix, verify: the planted fix stands in for the agent, then the
  // documented rerun of the same quick URL must come back without it.
  if (results.quick?.result === "passed" && !kit.steps.verify.drift)
    await writeFile(
      plantedFile,
      applyLine(
        await readFile(plantedFile, "utf8"),
        regression.regression,
        regression.fix,
      ),
    );
  await step("verify", {
    run: runIn("verify", QUICK_TIMEOUT_MS),
    check: async (result) => {
      const summary = parseQuickSummary(result.stdout);
      if (!summary)
        return {
          ok: false,
          note: "no Quick review summary line (a missing capture or an error is not a clean verification)",
        };
      if (dirname(summary.reportPath) === savedDir)
        return { ok: false, note: "the rerun wrote over the original run" };
      const findings = await findingsOf(summary);
      if (!findings) return { ok: false, note: "no readable findings.json" };
      if (findings.some((finding) => isPlanted(finding, regression)))
        return { ok: false, note: `the ${regression.rule} finding remains` };
      return { ok: true };
    },
  });

  // Rate the original findings with scripted keys on a pseudo-terminal.
  let prompts = 0;
  let seen = "";
  await step("rate", {
    run: (argv) =>
      runInteractive("rate", ptyArgv(process.platform, argv), {
        env: stepEnvironment("rate", base),
        cwd: app,
        timeoutMs: RATE_TIMEOUT_MS,
        onOutput: (chunk, write) => {
          seen += chunk;
          const count = seen.split(RATE_PROMPT_TEXT).length - 1;
          while (prompts < count) {
            write(keyFor(prompts));
            prompts += 1;
          }
        },
      }),
    check: async () => {
      const path = join(app, kit.ratingsPath);
      let lines;
      try {
        lines = (await readFile(path, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      } catch {
        return { ok: false, note: `no readable ${kit.ratingsPath}` };
      }
      const expected = expectedRatings(originalFindings.length);
      const answers = lines.map((line) => line.answer);
      if (prompts !== originalFindings.length)
        return {
          ok: false,
          note: `${prompts} prompt(s) for ${originalFindings.length} finding(s)`,
        };
      if (JSON.stringify(answers) !== JSON.stringify(expected))
        return {
          ok: false,
          note: `ratings ${answers.join(",")} ≠ pressed ${expected.join(",")}`,
        };
      if (!lines.every((line) => line.rater === "person"))
        return { ok: false, note: 'a rating without rater "person"' };
      return { ok: true };
    },
  });

  // Optional report-back: init, then on / show / off. Never sends.
  const projectFile = join(app, ".idiom", "project.json");
  await step("init", {
    run: runIn("init", STEP_TIMEOUT_MS),
    check: async () =>
      existsSync(projectFile)
        ? { ok: true }
        : { ok: false, note: ".idiom/project.json was not written" },
  });
  await step("report-on", {
    run: runIn("report-on", STEP_TIMEOUT_MS),
    check: async () =>
      (await readJson(projectFile))?.report === true
        ? { ok: true }
        : { ok: false, note: "project.json report is not true" },
  });
  await step("report-show", {
    run: runIn("report-show", STEP_TIMEOUT_MS),
    check: async (result) => {
      if (result.stdout.trim() === "")
        return { ok: false, note: "report --show printed nothing" };
      const forbidden = forbiddenStrings({
        sampleUrl: sample.url,
        paths: [
          root,
          app,
          savedDir,
          savedDir && !isAbsolute(savedDir) ? join(app, savedDir) : undefined,
        ],
        findings: originalFindings,
        pageHtml,
      });
      const leaks = findLeaks(result.stdout, forbidden);
      return leaks.length === 0
        ? { ok: true }
        : { ok: false, note: describeLeaks(leaks) };
    },
  });
  await step("report-off", {
    run: runIn("report-off", STEP_TIMEOUT_MS),
    check: async () =>
      (await readJson(projectFile))?.report === false
        ? { ok: true }
        : { ok: false, note: "project.json report is not false" },
  });

  const decision = overallVerdict(steps);
  const run = {
    measuredAt: new Date().toISOString(),
    idiomVersion,
    source: tarball
      ? {
          kind: "tarball",
          path: basename(tarball),
          sha512: createHash("sha512")
            .update(await readFile(tarball))
            .digest("base64"),
        }
      : { kind: "npm", spec: `${PACKAGE_NAME}@${version}` },
    docsCommit: docsCommit(),
    kit: KIT_PATH,
    machine: {
      platform: process.platform,
      release: release(),
      arch: arch(),
      cpuModel: cpus()[0]?.model ?? null,
      cpuCount: cpus().length,
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      node: process.version,
      npm: toolVersion(join(nodeBin, "npm"), base),
    },
    steps: STEP_IDS.map((id) => results[id]).filter(Boolean),
    passed: decision.passed,
    failure: decision.failure,
  };

  if (!args["no-record"]) {
    const existing = existsSync(recordPath)
      ? await readFile(recordPath, "utf8")
      : undefined;
    await writeFile(recordPath, appendRun(existing, run));
    console.log(`partner-kit: recorded in ${recordPath}`);
  }
  console.log(formatTable(run));
  exitCode = run.passed ? 0 : 1;
} finally {
  await sample?.close();
  if (args.keep) console.log(`partner-kit: kept ${root}`);
  else await rm(root, { recursive: true, force: true });
}
process.exit(exitCode);
