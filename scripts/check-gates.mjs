#!/usr/bin/env node
// One report for the seven 1.0 gates in docs/roadmap.md ("Toward 1.0").
//
//   bun run check:gates                      read every gate's latest evidence
//   bun run check:gates --json               the same as JSON
//   bun run check:gates --refresh 7          re-run a gate's measurement first
//   options: --project <dir> (or IDIOM_GATES_PROJECT), --replay-import <name>
//   (or IDIOM_GATES_REPLAY_IMPORT), --tickets <dir>, --record <file> (default
//   docs/gates.json), --roadmap <file> (default docs/roadmap.md), --no-record,
//   --inbox <dir> (or IDIOM_GATES_INBOX), --inbox-project <id>
//
// --inbox reads the maintainer reports a dogfood sends, from a local clone of
// the inbox repository (clone it yourself; this reads only the directory and
// never the network). Gates 1-4 then use those reports, or the --project
// checkout when its evidence is newer; gate 1 only once a report carries a
// learn --replay summary.
// Reports are validated with the CLI's own schema; invalid files are skipped.
//
// Per gate it prints holds, fails, unmeasured or stale, the value against the
// target, the evidence and its date, and the next step. By default it re-runs
// no measurement: gates 1, 2 and 4 read the dogfood project's stored runs
// through the built CLI's JSON, the rest read records and files. --refresh
// re-runs an existing measurement (3: scripts/measure-gate.mjs; 6:
// check:pipelines; 7: first-run, then release:verify --no-records for the
// surfaces). Each run appends a record to docs/gates.json and rewrites the
// roadmap's generated status table. Exit 0 always.
//
// The dogfood's path, name, flows and states are never printed or recorded.
// Spawned measurements are stopped only by the PIDs this script started.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as lib from "./check-gates-lib.mjs";
import { MODEL_KEYS } from "./release-verify-lib.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REFRESHABLE = new Set(["3", "6", "7"]);
const READS_CURRENT = new Set(["1", "2", "4", "5"]);
const USAGE =
  "usage: bun run check:gates [--json] [--refresh <3|6|7>]... [--project <dir>] [--replay-import <name>] [--tickets <dir>] [--record <file>] [--roadmap <file>] [--no-record] [--inbox <dir>] [--inbox-project <id>]";

process.exitCode = 0;

let options;
try {
  options = parseArgs({
    options: {
      json: { type: "boolean", default: false },
      refresh: { type: "string", multiple: true, default: [] },
      project: { type: "string" },
      "replay-import": { type: "string" },
      tickets: { type: "string" },
      record: { type: "string", default: "docs/gates.json" },
      roadmap: { type: "string", default: "docs/roadmap.md" },
      "no-record": { type: "boolean", default: false },
      inbox: { type: "string" },
      "inbox-project": { type: "string" },
    },
  }).values;
} catch (error) {
  console.error(`check:gates: ${error.message}\n${USAGE}`);
  process.exit(0);
}
const unknown = options.refresh.filter(
  (gate) => !REFRESHABLE.has(gate) && !READS_CURRENT.has(gate),
);
if (unknown.length > 0) {
  console.error(`check:gates: unknown gate ${unknown.join(", ")}\n${USAGE}`);
  process.exit(0);
}

const now = () => Date.now();
const packageJson = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
const latestVersion = packageJson.version;
const recordPath = resolve(root, options.record);
const roadmapPath = resolve(root, options.roadmap);
const log = (line) => (options.json ? console.error : console.log)(line);

function git(args) {
  const out = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return out.status === 0 ? out.stdout.trim() : null;
}

function defaultTickets() {
  const common = git([
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  return common ? join(dirname(common), ".autobuild", "tickets") : null;
}

function runNode(args, stdout = "inherit") {
  return spawnSync("node", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", stdout, options.json ? "pipe" : "inherit"],
    // Keep JSON mode's stdout clean: child output goes to stderr.
  });
}

const fresh = {};
for (const gate of [...new Set(options.refresh)]) {
  if (READS_CURRENT.has(gate)) {
    log(
      `gate ${gate}: reads current ${gate === "5" ? "repo files" : "dogfood records"} on every run; nothing to refresh`,
    );
    continue;
  }
  if (gate === "3") {
    const out = runNode([join("scripts", "measure-gate.mjs")], "pipe");
    if (out.stdout) process.stderr.write(out.stdout);
    fresh[3] = [lib.parseMeasureGate(out.stdout ?? "", out.status, now())];
  } else if (gate === "6") {
    const keys = MODEL_KEYS.some((key) => process.env[key]);
    runNode(
      [
        join("scripts", "check-pipelines.mjs"),
        ...(keys ? ["--model-key-env"] : []),
      ],
      options.json ? "pipe" : "inherit",
    );
  } else if (gate === "7") {
    const stdout = options.json ? "pipe" : "inherit";
    runNode([join("scripts", "first-run.mjs")], stdout);
    const verify = runNode(
      [join("scripts", "release-verify.mjs"), latestVersion, "--no-records"],
      stdout,
    );
    fresh[7] = [
      {
        kind: "surfaces",
        measuredAt: new Date(now()).toISOString(),
        version: latestVersion,
        passed: verify.status === 0,
      },
    ];
  }
}

let gatesDoc = null;
try {
  if (existsSync(recordPath))
    gatesDoc = JSON.parse(await readFile(recordPath, "utf8"));
} catch {
  log("check:gates: the gate record could not be read; reading without it");
}

/**
 * The CLI's own maintainer-report schema, bundled in memory from source so a
 * plain Node script validates exactly what the CLI sends. Null on failure.
 */
async function loadReportValidator() {
  try {
    const { build } = await import("esbuild");
    const bundle = await build({
      entryPoints: [join(root, "src", "schemas", "maintainer-report.ts")],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      target: "node22",
      logLevel: "silent",
    });
    const code = Buffer.from(bundle.outputFiles[0].text).toString("base64");
    const { maintainerReportSchema } = await import(
      `data:text/javascript;base64,${code}`
    );
    return (doc) => {
      const parsed = maintainerReportSchema.safeParse(doc);
      return parsed.success ? parsed.data : null;
    };
  } catch {
    return null;
  }
}

const inboxDir = options.inbox || process.env.IDIOM_GATES_INBOX || undefined;
let validateReport;
if (inboxDir) {
  validateReport = await loadReportValidator();
  if (validateReport === null) {
    log("check:gates: the report schema could not be loaded");
    validateReport = () => {
      throw new lib.EvidenceError("report schema could not be loaded");
    };
  }
}

const cli = join(root, "build", "cli.js");
const at = now();
const results = lib.evaluateAll({
  now: at,
  latestVersion,
  repoRoot: root,
  project: options.project ?? process.env.IDIOM_GATES_PROJECT ?? undefined,
  replayImport:
    options["replay-import"] ?? process.env.IDIOM_GATES_REPLAY_IMPORT,
  ticketsDir: options.tickets ?? defaultTickets(),
  gatesDoc,
  fresh,
  inbox: inboxDir ? resolve(inboxDir) : undefined,
  inboxProject: options["inbox-project"] || undefined,
  validateReport,
  cliAvailable: existsSync(cli),
  runIdiom: (args) =>
    spawnSync("node", [cli, ...args], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, IDIOM_NO_REPORT: "1" },
    }),
  gitDate: (files) =>
    git(["log", "-1", "--format=%cI", "--", ...files]) || null,
});

if (options.json)
  console.log(
    JSON.stringify(
      {
        recordedAt: new Date(at).toISOString(),
        version: latestVersion,
        gates: results,
      },
      null,
      2,
    ),
  );
else console.log(lib.renderText(results, at));

if (!options["no-record"]) {
  try {
    const record = lib.buildRecord({
      results,
      version: latestVersion,
      now: at,
      measurements: fresh,
    });
    const existing = existsSync(recordPath)
      ? await readFile(recordPath, "utf8")
      : undefined;
    await writeFile(recordPath, lib.appendRecord(existing, record));
    const roadmap = await readFile(roadmapPath, "utf8");
    await writeFile(
      roadmapPath,
      lib.replaceGeneratedSection(roadmap, lib.renderTable(record)),
    );
    log(`check:gates: recorded in ${options.record} and ${options.roadmap}`);
  } catch (error) {
    log(`check:gates: not recorded: ${error.message}`);
  }
}
process.exitCode = 0;
