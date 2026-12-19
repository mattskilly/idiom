#!/usr/bin/env node
// Time to first finding from a clean install, following the getting-started
// page literally.
//
//   bun run measure:first-run                       package.json's version from npm
//   bun run measure:first-run --version 0.22.0      a given published version
//   bun run measure:first-run --tarball <path>      a local npm pack tarball
//   options: --record <file> (default docs/first-run.json), --no-record, --keep
//
// It reads the Terminal one line (`npx @mattskilly/idiom quick <url>`) from
// site/docs/getting-started.md (any line it cannot follow is a docs-drift
// failure, never worked around), runs it pinned to the measured release from
// an empty temporary HOME, npm cache and prefix with an environment built
// from scratch (so no cached browser), serves a bundled sample page for the
// doc's localhost placeholder, and times one line to first finding against
// a two-minute budget. The result is appended to the record.
//
// The one line's time is also split into recorded phases: package-fetch
// (spawn to Idiom's own process start, marked by a NODE_OPTIONS preload that
// prints only inside Idiom's process), browser-install (Idiom's self-install
// start line to its end line) and review (the rest, to the summary line).
// The phases sum to the total; review alone is comparable with the
// `first-finding` step of 0.25.1 and earlier, which timed `idiom quick` with
// the browser already installed. The budget and gate 7 judge the total.
//
// Needs network access. Each step is spawned as its own process group; on a
// timeout only that group, by the PID this script spawned, is killed. Never
// kill by name or pattern: parallel builds share this host.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { arch, cpus, release, tmpdir, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  appendRun,
  BROWSER_INSTALL_START_LINE,
  BUDGET_MS,
  cleanEnvironment,
  evaluateRun,
  formatTable,
  markerPreloadSource,
  oneLineCommand,
  PACKAGE_NAME,
  parseGettingStarted,
  parseQuickSummary,
  splitPhases,
  withMarkerPreload,
} from "./first-run-lib.mjs";
import { runStep, stepNote } from "./process-step.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");
const STEP_TIMEOUT_MS = 600_000;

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
  console.error("first-run: pass --version or --tarball, not both");
  process.exit(2);
}

const packageJson = JSON.parse(
  await readFile(join(repositoryRoot, "package.json"), "utf8"),
);
const tarball = args.tarball ? resolve(args.tarball) : undefined;
const version = tarball ? undefined : (args.version ?? packageJson.version);
const recordPath = resolve(
  repositoryRoot,
  args.record ?? join("docs", "first-run.json"),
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

async function serveSample() {
  const page = await readFile(
    join(repositoryRoot, "scripts", "fixtures", "first-run", "index.html"),
  );
  const server = createServer((request, response) => {
    request.resume();
    if ((request.url ?? "/").split("?")[0] === "/") {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(page);
    } else {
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

const docsPath = join(repositoryRoot, "site", "docs", "getting-started.md");
const docs = parseGettingStarted(await readFile(docsPath, "utf8"));
const docsProblems = docs.ok ? [] : [...docs.problems];

const nodeBin = dirname(process.execPath);
for (const tool of ["npx"]) {
  if (!existsSync(join(nodeBin, tool))) {
    console.error(
      `first-run: ${tool} is not next to node in ${nodeBin}; run with a Node install that ships npm and npx`,
    );
    process.exit(2);
  }
}

const root = await mkdtemp(join(tmpdir(), "idiom-first-run-"));
const env = cleanEnvironment({
  root,
  nodeBin,
  lang: process.env.LANG,
  term: process.env.TERM,
});
for (const directory of [
  env.HOME,
  env.TMPDIR,
  env.npm_config_cache,
  env.npm_config_prefix,
  join(root, "work"),
]) {
  await mkdir(directory, { recursive: true });
}
await writeFile(env.npm_config_userconfig, "");
const markerPath = join(root, "first-run-marker.cjs");
await writeFile(markerPath, markerPreloadSource());
const work = join(root, "work");

const steps = [];
let firstFinding = null;
let idiomVersion = tarball ? null : version;
let browserCacheInsideHome = false;
let selfInstalled = false;
let sample;
let exitCode = 1;

try {
  if (docs.ok) {
    // One step: the documented Terminal one line, pinned to the release.
    sample = await serveSample();
    const argv = oneLineCommand({
      line: docs.install.oneLine.line,
      placeholderUrl: docs.install.oneLine.placeholderUrl,
      sampleUrl: sample.url,
      version,
      tarball,
    });
    const stderrLines = [];
    const result = await runStep("first-finding", argv, {
      env: withMarkerPreload(env, markerPath),
      cwd: work,
      timeoutMs: STEP_TIMEOUT_MS,
      onStdoutLine: (line) => parseQuickSummary(line) !== null,
      onStderrLine: (line, ms) => stderrLines.push({ line, ms }),
    });
    const split = splitPhases({ stderrLines, totalMs: result.ms });
    browserCacheInsideHome = [
      join(env.HOME, "Library", "Caches", "ms-playwright"),
      join(env.XDG_CACHE_HOME, "ms-playwright"),
    ].some((path) => existsSync(path));
    selfInstalled = result.stderr.includes(BROWSER_INSTALL_START_LINE);
    const summary = parseQuickSummary(result.stdout);
    const ok =
      result.code === 0 &&
      summary !== null &&
      selfInstalled &&
      browserCacheInsideHome;
    if (summary && summary.count > 0) {
      let first;
      try {
        const findings = JSON.parse(
          await readFile(
            join(dirname(summary.reportPath), "findings.json"),
            "utf8",
          ),
        );
        first = Array.isArray(findings) ? findings[0] : undefined;
      } catch {}
      firstFinding = {
        count: summary.count,
        ruleId: first?.rule ?? first?.category ?? null,
        title: first?.explanation
          ? first.explanation.split("\n")[0].slice(0, 200)
          : null,
      };
    } else if (summary) firstFinding = { count: 0, ruleId: null, title: null };
    steps.push({
      id: "first-finding",
      docLine: docs.install.oneLine.line,
      command: `${docs.install.oneLine.line} → ${
        tarball
          ? argv.join(" ").replace(tarball, basename(tarball))
          : argv.join(" ")
      }`,
      substitutions: [
        tarball
          ? "package pinned to a local tarball"
          : `package pinned to ${version}`,
        "-y (npx's non-interactive default)",
        "sample URL for the localhost placeholder",
        "NODE_OPTIONS preload marks Idiom's process start (output only)",
      ],
      ms: Math.round(result.ms),
      ...(split.phases
        ? { phases: split.phases }
        : { phasesNote: split.problem }),
      ok,
      ...(ok
        ? {}
        : {
            note:
              result.code !== 0
                ? stepNote(result)
                : summary === null
                  ? "no Quick review summary line"
                  : !selfInstalled
                    ? "the browser self-install line did not appear (was a browser already cached?)"
                    : "browser cache not inside temporary home",
          }),
    });
    if (tarball && summary)
      idiomVersion =
        /idiom-(\d+\.\d+\.\d+[^/]*?)\.tgz$/.exec(tarball)?.[1] ?? null;
  }

  const decision = evaluateRun({
    steps,
    firstFinding,
    docsProblems,
    budgetMs: BUDGET_MS,
  });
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
    machine: {
      platform: process.platform,
      release: release(),
      arch: arch(),
      cpuModel: cpus()[0]?.model ?? null,
      cpuCount: cpus().length,
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      node: process.version,
      npm: toolVersion(join(nodeBin, "npm"), env),
    },
    docsCommands: docs.ok ? [docs.install.oneLine.line] : [],
    steps,
    totalMs: decision.totalMs,
    budgetMs: BUDGET_MS,
    notCounted: ["sample server start"],
    firstFinding,
    isolation: { browserCacheInsideHome, selfInstalled },
    passed: decision.passed,
    failure: decision.failure,
  };

  if (!args["no-record"]) {
    const existing = existsSync(recordPath)
      ? await readFile(recordPath, "utf8")
      : undefined;
    await writeFile(recordPath, appendRun(existing, run));
    console.log(`first-run: recorded in ${recordPath}`);
  }
  console.log(formatTable(run));
  exitCode = run.passed ? 0 : 1;
} finally {
  await sample?.close();
  if (args.keep) console.log(`first-run: kept ${root}`);
  else await rm(root, { recursive: true, force: true });
}
process.exit(exitCode);
