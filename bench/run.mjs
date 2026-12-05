#!/usr/bin/env node
// The with-vs-without benchmark. See docs/benchmark.md.
//
//   node bench/run.mjs run [--tasks n] [--only ids] [--agent claude] [--model id]
//                          [--idiom published|local] [--run id | --out dir]
//                          [--concurrency n] [--session-minutes n]
//   node bench/run.mjs rate [--run id] [--port 4792] [--list]
//   node bench/run.mjs summary [--run id]
//   node bench/run.mjs publish [--run id]
//
// Scratch (projects, transcripts, screenshots) lives outside the repository,
// under ~/.cache/idiom-bench/<run id>/ (IDIOM_BENCH_RUNS overrides the root).
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants, createWriteStream, existsSync } from "node:fs";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import {
  AGENTS,
  applyRating,
  armIntegrity,
  blindId,
  DEFAULT_AGENT,
  DEFAULT_MODEL,
  foreignOrigins,
  hashText,
  localPluginManifest,
  pendingJobs,
  planPairs,
  RATE_PAGE,
  ratingQueue,
  renderPrompt,
  renderSummary,
  replaceGeneratedSection,
  reportOrigins,
  runFingerprint,
  SCORER,
  scoreArm,
  scoreIntegrity,
  selectTasks,
  sessionMetrics,
  summarize,
  validateTasks,
} from "./lib.mjs";

const exec = promisify(execFile);
const repo = resolve(import.meta.dirname, "..");
const bench = join(repo, "bench");
const cli = join(repo, "build/cli.js");
const runsRoot = resolve(
  process.env.IDIOM_BENCH_RUNS ?? join(homedir(), ".cache/idiom-bench"),
);
const log = (line) => process.stderr.write(`bench: ${line}\n`);
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
async function writeJsonAtomic(path, value) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, path);
}

/** Only direct child PIDs started by this runner may be signalled. */
const owned = new Set();
function stopChild(child, signal = "SIGTERM") {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  try {
    child.kill(signal);
  } catch {
    /* Already gone. */
  }
}
async function stopAndWait(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) {
    owned.delete(child);
    return;
  }
  const exited = new Promise((done) => child.once("exit", done));
  stopChild(child, "SIGTERM");
  const timer = setTimeout(() => stopChild(child, "SIGKILL"), 5000);
  await exited;
  clearTimeout(timer);
  owned.delete(child);
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, async () => {
    await Promise.all([...owned].map(stopAndWait));
    log(`stopped (${signal}); resume with the same --run`);
    process.exit(130);
  });

/** The environment both arms' sessions run with: the parent's minus agent, build and opt-out state. */
function sessionEnv(extra) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      key.startsWith("AB_") ||
      key.startsWith("CLAUDE_CODE_") ||
      [
        "CLAUDECODE",
        "CI",
        "IDIOM_NO_TURN_END",
        "IDIOM_UNATTENDED_TRACKER",
        "IDIOM_NO_BROWSER_INSTALL",
        "IDIOM_BIN",
        "IDIOM_TURN_END_ORIGIN",
      ].includes(key)
    )
      continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

/**
 * Call one tool on `idiom mcp --project <project>` over stdio and return its
 * structured result. The runner owns the server process and stops it.
 */
async function callIdiomTool(project, name, args, ms) {
  const server = spawn(process.execPath, [cli, "mcp", "--project", project], {
    cwd: project,
    env: sessionEnv({}),
    stdio: ["pipe", "pipe", "pipe"],
  });
  owned.add(server);
  const errors = [];
  server.stderr.on("data", (chunk) => errors.push(chunk));
  const waiting = new Map();
  let buffer = "";
  server.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.method !== undefined && message.id !== undefined) {
        // A request from the server (e.g. roots/list): not supported here.
        server.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } })}\n`,
        );
        continue;
      }
      waiting.get(message.id)?.(message);
    }
  });
  const exited = new Promise((done) => server.once("exit", done));
  let next = 0;
  const request = (method, params) => {
    const id = ++next;
    const answer = new Promise((done, fail) => {
      waiting.set(id, done);
      exited.then(() =>
        fail(
          new Error(
            `idiom mcp exited: ${Buffer.concat(errors).toString().trim().split("\n").at(-1) ?? ""}`,
          ),
        ),
      );
    });
    server.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
    );
    return answer;
  };
  let timer;
  try {
    const deadline = new Promise((_, fail) => {
      timer = setTimeout(
        () => fail(new Error(`${name} took over ${ms / 60000} min`)),
        ms,
      );
    });
    const call = (async () => {
      await request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "idiom-bench", version: "1" },
      });
      server.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );
      return request("tools/call", { name, arguments: args });
    })();
    const message = await Promise.race([call, deadline]);
    if (message.error) throw new Error(message.error.message);
    if (message.result?.isError)
      throw new Error(
        (message.result.content ?? [])
          .map((part) => part.text ?? "")
          .join(" ")
          .trim()
          .split("\n")
          .at(-1),
      );
    return message.result?.structuredContent;
  } finally {
    clearTimeout(timer);
    server.stdin.end();
    await stopAndWait(server);
  }
}

/**
 * Turn-end reports the hook's CLI wrote for one project since `since`. With
 * no Idiom project the CLI keeps them under the plugin's data directory,
 * keyed by the project path, for every outcome (PASS included). They are
 * moved into the run directory so the evidence stays with the run.
 */
async function collectTurnEndReports(project, since, into) {
  const tree = await realpath(project);
  const key = createHash("sha256").update(tree).digest("hex").slice(0, 16);
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const roots = [join(tmpdir(), "idiom", "turn-end", key)];
  const data = join(config, "plugins", "data");
  for (const plugin of await readdir(data).catch(() => []))
    roots.push(join(data, plugin, "turn-end", key));
  const reports = [];
  for (const root of roots) {
    const runs = join(root, "reports");
    for (const run of await readdir(runs).catch(() => [])) {
      const report = join(runs, run, "report.md");
      const info = await stat(report).catch(() => undefined);
      if (!info || info.mtimeMs < since) continue;
      const kept = join(into, run);
      await rm(kept, { recursive: true, force: true });
      await cp(join(runs, run), kept, { recursive: true });
      reports.push(join(kept, "report.md"));
    }
    await rm(root, { recursive: true, force: true });
    await rm(`${root}.json`, { force: true });
  }
  return reports;
}

async function freePort() {
  const server = createNetServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

/** Status of GET url, waiting up to `ms` for anything to answer. */
async function waitForStatus(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(Math.max(1000, end - Date.now())),
      });
      await response.body?.cancel().catch(() => {});
      return response.status;
    } catch {
      await new Promise((done) => setTimeout(done, 250));
    }
  }
  return undefined;
}

async function git(cwd, ...args) {
  return (
    await exec("git", args, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "bench",
        GIT_AUTHOR_EMAIL: "bench@localhost",
        GIT_COMMITTER_NAME: "bench",
        GIT_COMMITTER_EMAIL: "bench@localhost",
      },
      maxBuffer: 16 * 1024 * 1024,
    })
  ).stdout;
}

async function filesHash(root, ignore = new Set(["node_modules", ".next"])) {
  const parts = [];
  async function walk(dir) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      if (ignore.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else
        parts.push(
          `${relative(root, path)}\0${await readFile(path, "utf8")}\0`,
        );
    }
  }
  await walk(root);
  return hashText(parts.join(""));
}

const usage = () => {
  log(
    "usage: bench/run.mjs run [--tasks n] [--only ids] [--agent claude] [--model id] [--idiom published|local] [--run id | --out dir] [--concurrency n] [--session-minutes n] | rate [--run id] [--port n] [--list] | summary [--run id] | publish [--run id]",
  );
  process.exit(2);
};

async function latestRun() {
  const names = existsSync(runsRoot)
    ? (await readdir(runsRoot)).filter((name) =>
        existsSync(join(runsRoot, name, "bench-run.json")),
      )
    : [];
  if (names.length === 0)
    throw new Error(`no benchmark run under ${runsRoot}; run one first`);
  return join(runsRoot, names.sort().at(-1));
}
const runDirectory = async (options) =>
  options.out
    ? resolve(options.out)
    : options.run
      ? join(runsRoot, options.run)
      : latestRun();

// ---- run ----------------------------------------------------------------

const agents = {
  claude: {
    async version() {
      return (await exec("claude", ["--version"])).stdout.trim().split(" ")[0];
    },
    async preflight() {
      try {
        const { stdout } = await exec("claude", ["auth", "status"]);
        if (/not (logged|signed) in/i.test(stdout))
          throw new Error(stdout.trim());
      } catch (error) {
        throw new Error(
          `claude is not on PATH or not logged in (claude auth status): ${error instanceof Error ? error.message : error}`,
        );
      }
    },
    argv({ prompt, model, pluginDir }) {
      return [
        "-p",
        prompt,
        "--model",
        model,
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-hook-events",
        "--permission-mode",
        "bypassPermissions",
        "--setting-sources",
        "project,local",
        "--no-session-persistence",
        ...(pluginDir ? ["--plugin-dir", pluginDir] : []),
      ];
    },
    /** The two documented install lines, at project scope. */
    async install(project) {
      const env = sessionEnv({});
      await exec(
        "claude",
        [
          "plugin",
          "marketplace",
          "add",
          "mattskilly/idiom",
          "--scope",
          "project",
        ],
        { cwd: project, env },
      );
      await exec(
        "claude",
        ["plugin", "install", "idiom@idiom", "--scope", "project"],
        { cwd: project, env },
      );
      const { stdout } = await exec("claude", ["plugin", "list"], {
        cwd: project,
        env,
      });
      const block = stdout
        .split(/\n\s*\n/)
        .find((part) => /idiom@idiom/.test(part));
      return block?.match(/Version:\s*(\S+)/)?.[1];
    },
  },
};

const compareVersions = (a, b) => {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++)
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};

async function runCommand(args) {
  const { values } = parseArgs({
    args,
    options: {
      tasks: { type: "string" },
      only: { type: "string" },
      agent: { type: "string" },
      model: { type: "string" },
      idiom: { type: "string" },
      run: { type: "string" },
      out: { type: "string" },
      concurrency: { type: "string", default: "2" },
      "session-minutes": { type: "string", default: "10" },
    },
  });
  const dir = values.out
    ? resolve(values.out)
    : join(
        runsRoot,
        values.run ?? new Date().toISOString().replace(/[:.]/g, "-"),
      );
  if (relative(repo, dir) === "" || !relative(repo, dir).startsWith(".."))
    throw new Error("the run directory must be outside the repository");
  const markerPath = join(dir, "bench-run.json");
  const previousMarker = existsSync(markerPath)
    ? await readJson(markerPath)
    : undefined;
  const previousConfig =
    previousMarker?.config ??
    (existsSync(join(dir, "results.json"))
      ? (await readJson(join(dir, "results.json"))).config
      : undefined);
  values.agent ??= previousConfig?.agent ?? DEFAULT_AGENT;
  values.model ??= previousConfig?.model ?? DEFAULT_MODEL;
  values.idiom ??= previousConfig?.idiom?.mode ?? "published";
  if (!AGENTS.includes(values.agent)) {
    log(
      `unknown agent ${values.agent}; supported: ${AGENTS.join(", ")} (the turn-end check exists only as the Claude Code plugin's Stop hook)`,
    );
    process.exit(2);
  }
  if (!["published", "local"].includes(values.idiom)) {
    log("--idiom must be published or local");
    process.exit(2);
  }
  const agent = agents[values.agent];
  const concurrency = Math.max(1, Number(values.concurrency) || 2);
  const sessionMs =
    Math.max(1, Number(values["session-minutes"]) || 10) * 60000;

  // Preflight.
  if (!existsSync(cli))
    throw new Error("build/cli.js is missing: run `bun run build`");
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 12))
    throw new Error(
      `Node ${process.versions.node}: the benchmark needs Node 22.12 or later`,
    );
  await agent.preflight();
  const claudeCodeVersion = await agent.version();

  const manifest = await readJson(join(bench, "tasks.json"));
  const all = validateTasks(manifest);
  const template = await readFile(join(bench, "prompt.md"), "utf8");
  const starter = join(bench, "starter");
  const starterHash = await filesHash(starter);
  const tasksHash = await filesHash(join(bench, "tasks"));
  const pkg = await readJson(join(repo, "package.json"));
  const commit = (await git(repo, "rev-parse", "--short=12", "HEAD")).trim();
  const scorer = SCORER.description;
  const idiom =
    values.idiom === "local"
      ? { mode: "local", version: pkg.version, commit, mcp: "build/cli.js" }
      : { mode: "published" };

  // Run directory and marker.
  // cli.js is only a launcher; main.js contains the scorer implementation.
  const scorerIdentity = await filesHash(join(repo, "build"));
  const pluginIdentity =
    values.idiom === "local"
      ? await filesHash(join(repo, "plugins/claude"))
      : "published";
  const fingerprint = runFingerprint({
    agent: values.agent,
    model: values.model,
    idiom: { mode: values.idiom, pluginIdentity },
    promptHash: hashText(template),
    tasksHash: hashText(JSON.stringify(manifest)) + tasksHash,
    starterHash,
    scorer: {
      command: scorer,
      identity: scorerIdentity,
      harness: hashText(
        (await readFile(new URL("./run.mjs", import.meta.url), "utf8")) +
          (await readFile(new URL("./lib.mjs", import.meta.url), "utf8")),
      ),
    },
  });
  let marker;
  if (previousMarker) {
    marker = previousMarker;
    if (marker.fingerprint !== fingerprint)
      throw new Error(
        `run ${marker.runId} was made with a different agent, model, install mode, prompt, task suite, starter or scorer; start a new run`,
      );
    log(`resuming run ${marker.runId}`);
  } else if (values.run && !values.out) {
    throw new Error(`no run ${values.run} under ${runsRoot}`);
  } else {
    await mkdir(dir, { recursive: true });
    marker = {
      runId: values.run ?? dir.split("/").at(-1),
      salt: randomBytes(16).toString("hex"),
      fingerprint,
      startedAt: new Date().toISOString(),
    };
  }
  const tasksOption =
    values.tasks !== undefined ? Number(values.tasks) : undefined;
  const only = values.only?.split(",").filter(Boolean);
  const selected = selectTasks(
    all,
    tasksOption !== undefined || only
      ? { tasks: tasksOption, only }
      : (marker.selection ?? {}),
  );
  marker.selection = only
    ? { only: [...new Set([...(marker.selection?.only ?? []), ...only])] }
    : tasksOption !== undefined
      ? { tasks: Math.max(tasksOption, marker.selection?.tasks ?? 0) }
      : (marker.selection ?? {});
  marker.config = { agent: values.agent, model: values.model, idiom };
  await writeJsonAtomic(markerPath, marker);

  const resultsPath = join(dir, "results.json");
  const results = existsSync(resultsPath)
    ? await readJson(resultsPath)
    : { version: 1, tasks: {} };
  const warnings = [];
  Object.assign(results, {
    version: 1,
    runId: marker.runId,
    salt: marker.salt,
    fingerprint,
    startedAt: marker.startedAt,
    config: {
      agent: values.agent,
      model: values.model,
      claudeCodeVersion,
      idiom,
      scorer,
      scorerIdentity,
      pluginIdentity,
      concurrency,
      sessionMinutes: sessionMs / 60000,
      warnings,
    },
  });
  let writing = Promise.resolve();
  const save = () => {
    writing = writing.then(() => writeJsonAtomic(resultsPath, results));
    return writing;
  };

  // Local mode: one plugin copy whose MCP server is this checkout's build.
  let pluginDir;
  if (values.idiom === "local") {
    pluginDir = join(dir, "plugin-local");
    await rm(pluginDir, { recursive: true, force: true });
    await cp(join(repo, "plugins/claude"), pluginDir, { recursive: true });
    const manifestPath = join(pluginDir, ".claude-plugin/plugin.json");
    await writeFile(
      manifestPath,
      `${JSON.stringify(localPluginManifest(await readJson(manifestPath), cli), null, 2)}\n`,
    );
  } else {
    // Warm the npx cache with the plugin's own launch spec before any timed session.
    const server = (
      await readJson(join(repo, "plugins/claude/.claude-plugin/plugin.json"))
    ).mcpServers.idiom;
    log("warming the published MCP server (npx)…");
    await exec(server.command, [...server.args.slice(0, -1), "--version"], {
      env: sessionEnv({}),
    }).catch((error) => warnings.push(`npx warm-up failed: ${error.message}`));
  }

  // Starter cache: npm ci once per starter content.
  const cache = join(runsRoot, "starter-cache", starterHash);
  if (!existsSync(join(cache, "node_modules/.package-lock.json"))) {
    log("installing the starter's dependencies (once per starter)…");
    await rm(cache, { recursive: true, force: true });
    await cp(starter, cache, { recursive: true });
    await exec("npm", ["ci", "--no-audit", "--no-fund"], {
      cwd: cache,
      env: { ...process.env, CI: "1" },
      maxBuffer: 64 * 1024 * 1024,
    });
  }

  for (const sub of [
    "projects",
    "transcripts",
    "scores",
    "shots",
    "logs",
    "turn-end",
  ])
    await mkdir(join(dir, sub), { recursive: true });

  const jobs = pendingJobs(results, planPairs(selected));
  const byTask = new Map();
  for (const job of jobs)
    byTask.set(job.task, [...(byTask.get(job.task) ?? []), job]);
  log(
    `${selected.length} task(s), ${jobs.length} pending arm(s), ${concurrency} pair(s) at a time; scratch ${dir}`,
  );
  const started = Date.now();

  async function runArm(task, arm) {
    const id = blindId(marker.salt, task.id, arm);
    const project = join(dir, "projects", id);
    const record = { blindId: id, status: "failed" };
    let server;
    let session;
    try {
      // Fresh project from the cached starter.
      await rm(project, { recursive: true, force: true });
      await cp(cache, project, {
        recursive: true,
        mode: constants.COPYFILE_FICLONE,
      });
      if (task.design)
        await cp(join(bench, task.design), join(project, "DESIGN.md"));
      await git(project, "init", "-q", "-b", "main");
      await git(project, "add", "-A");
      await git(project, "commit", "-q", "-m", "starter");
      if (values.idiom === "published" && arm === "with") {
        const installed = await agent.install(project);
        if (installed && compareVersions(installed, pkg.version) < 0) {
          const warning = `published plugin ${installed} is older than this checkout (${pkg.version}); its turn-end check may be missing`;
          if (!warnings.includes(warning)) {
            warnings.push(warning);
            log(`warning: ${warning}`);
          }
        }
        idiom.version ??= installed;
        await git(project, "add", "-A");
        await git(
          project,
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          "idiom plugin",
        );
      }

      // Dev server on a free port; cleanup signals only this child PID.
      const port = await freePort();
      const url = `http://localhost:${port}`;
      const serverLog = createWriteStream(
        join(dir, "logs", `${id}.server.log`),
      );
      server = spawn(
        process.execPath,
        [
          join(project, "node_modules/next/dist/bin/next"),
          "dev",
          "-p",
          String(port),
        ],
        {
          cwd: project,
          env: { ...sessionEnv({}), NEXT_TELEMETRY_DISABLED: "1" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      owned.add(server);
      server.stdout.pipe(serverLog);
      server.stderr.pipe(serverLog);
      if ((await waitForStatus(`${url}/`, 120000)) !== 200) {
        Object.assign(record, {
          status: "broken",
          reason: "the starter did not answer 200 at /",
        });
        return record;
      }

      // The session.
      const brief = await readFile(join(bench, task.brief), "utf8");
      const prompt = renderPrompt(template, { brief, url });
      const env = sessionEnv({
        IDIOM_TURN_END_ORIGIN: url,
        ...(values.idiom === "local" ? { IDIOM_BIN: cli } : {}),
      });
      const transcriptPath = join(dir, "transcripts", `${id}.jsonl`);
      const transcript = createWriteStream(transcriptPath);
      const errors = createWriteStream(join(dir, "logs", `${id}.agent.log`));
      const sessionStart = Date.now();
      session = spawn(
        "claude",
        agent.argv({
          prompt,
          model: values.model,
          pluginDir: arm === "with" ? pluginDir : undefined,
        }),
        {
          cwd: project,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      owned.add(session);
      session.stdout.pipe(transcript);
      session.stderr.pipe(errors);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        stopChild(session, "SIGTERM");
        setTimeout(() => stopChild(session, "SIGKILL"), 5000).unref();
      }, sessionMs);
      const code = await new Promise((done) => {
        session.once("error", () => done(-1));
        session.once("exit", (exitCode) => done(exitCode));
      });
      clearTimeout(timer);
      owned.delete(session);
      await new Promise((done) => transcript.end(done));
      record.wallMs = Date.now() - sessionStart;

      const metrics = sessionMetrics(await readFile(transcriptPath, "utf8"));
      Object.assign(record, {
        turns: metrics.turns,
        ...(metrics.costUsd !== undefined ? { costUsd: metrics.costUsd } : {}),
        integrity: armIntegrity(arm, metrics.init),
        turnEnd: {
          lines: metrics.turnEnd.lines,
          blocks: metrics.turnEnd.blocks,
          origins: [],
        },
      });
      // Every turn-end check must have run against this arm's own server:
      // the reports it wrote (PASS included) and the ones its messages named.
      const kept = await collectTurnEndReports(
        project,
        sessionStart,
        join(dir, "turn-end", id),
      );
      for (const report of [...kept, ...metrics.turnEnd.reports]) {
        const markdown = await readFile(report, "utf8").catch(() => "");
        record.turnEnd.origins.push(...reportOrigins(markdown));
      }
      for (const line of metrics.turnEnd.lines) {
        const match = line.match(/no app answering at (https?:\/\/[^/\s;]+)/);
        if (match) record.turnEnd.origins.push(match[1]);
      }
      record.turnEnd.origins = [...new Set(record.turnEnd.origins)];
      const foreign = foreignOrigins(url, record.turnEnd.origins);
      if (foreign.length)
        record.integrity.problems.push(
          `turn-end checked ${foreign.join(", ")}, not ${url}`,
        );
      record.integrity.ok = record.integrity.problems.length === 0;
      if (!record.integrity.ok) {
        Object.assign(record, {
          status: "invalid",
          reason: record.integrity.problems.join("; "),
        });
        return record;
      }
      if (timedOut) {
        Object.assign(record, {
          status: "timeout",
          reason: `over ${sessionMs / 60000} min`,
        });
        return record;
      }
      if (code !== 0 || metrics.error) {
        Object.assign(record, {
          status: "failed",
          reason: metrics.error ?? `agent exited ${code}`,
        });
        return record;
      }

      // What changed.
      await git(project, "add", "-A");
      record.diffStat = (
        await git(project, "diff", "--cached", "--shortstat")
      ).trim();

      // Score: the same idiom_quick MCP call for both arms, every finding.
      if ((await waitForStatus(`${url}/`, 120000)) !== 200) {
        Object.assign(record, {
          status: "broken",
          reason: "/ did not answer 200 after the session",
        });
        return record;
      }
      const scoring = join(dir, "scores", id);
      await rm(scoring, { recursive: true, force: true });
      await mkdir(scoring, { recursive: true });
      let response;
      let findings;
      try {
        response = await callIdiomTool(
          scoring,
          SCORER.tool,
          { url: `${url}/` },
          15 * 60000,
        );
        findings = await readJson(response.reports.findings);
      } catch (error) {
        Object.assign(record, {
          status: "broken",
          reason: `scoring failed: ${error instanceof Error ? error.message : String(error)}`,
        });
        return record;
      }
      const out = response.runDirectory;
      const captures = {};
      for (const viewport of ["desktop", "mobile"])
        for (const scheme of ["light", "dark"]) {
          const key = `${viewport}/${scheme}`;
          const tuple = join(out, "page-1", key);
          captures[key] = {
            metadata: await readJson(join(tuple, "metadata.json")).catch(
              () => undefined,
            ),
            screenshot: existsSync(join(tuple, "screenshot.png")),
          };
        }
      const gaps = scoreIntegrity(captures);
      if (gaps.length) {
        Object.assign(record, {
          status: "broken",
          reason: `incomplete scoring captures: ${gaps.join(", ")}`,
        });
        return record;
      }
      record.score = scoreArm(response, findings);
      const shot = join(out, "page-1/desktop/light/screenshot.png");
      if (existsSync(shot)) await cp(shot, join(dir, "shots", `${id}.png`));
      record.status = "scored";
      return record;
    } catch (error) {
      Object.assign(record, {
        status: "failed",
        reason: (error instanceof Error ? error.message : String(error)).split(
          "\n",
        )[0],
      });
      return record;
    } finally {
      if (session) await stopAndWait(session);
      if (server) await stopAndWait(server);
    }
  }

  const queue = selected.filter((task) => byTask.has(task.id));
  let invalid = false;
  async function worker() {
    for (let task = queue.shift(); task; task = queue.shift()) {
      const current = task;
      log(
        `${current.id}: starting ${byTask
          .get(current.id)
          .map((job) => job.arm)
          .join(" + ")}`,
      );
      await Promise.all(
        byTask.get(current.id).map(async ({ arm }) => {
          const record = await runArm(current, arm);
          results.tasks[current.id] ??= { title: current.title };
          results.tasks[current.id].title = current.title;
          results.tasks[current.id][arm] = record;
          if (record.status === "invalid") invalid = true;
          log(
            `${current.id} ${record.blindId}: ${record.status}${record.reason ? ` (${record.reason})` : ""}${record.score ? `, ${record.score.problems} problem(s)` : ""}`,
          );
          await save();
        }),
      );
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  results.finishedAt = new Date().toISOString();
  await save();
  log(`done in ${((Date.now() - started) / 60000).toFixed(1)} min`);
  process.stdout.write(
    renderSummary(summarize(results, await readRatings(dir))),
  );
  log(
    `next: node bench/run.mjs rate --run ${marker.runId}, then node bench/run.mjs publish --run ${marker.runId}`,
  );
  if (invalid || summarize(results).incomplete.length) {
    log("the run has incomplete pairs; see results.json and resume with --run");
    process.exit(1);
  }
}

const readRatings = async (dir) =>
  existsSync(join(dir, "ratings.json"))
    ? readJson(join(dir, "ratings.json"))
    : { version: 1, ratings: {} };

// ---- rate / summary / publish -------------------------------------------

async function rateCommand(args) {
  const { values } = parseArgs({
    args,
    options: {
      run: { type: "string" },
      out: { type: "string" },
      port: { type: "string", default: "4792" },
      list: { type: "boolean", default: false },
    },
  });
  const dir = await runDirectory(values);
  const results = await readJson(join(dir, "results.json"));
  const ratingsPath = join(dir, "ratings.json");
  if (values.list) {
    const queue = ratingQueue(results, await readRatings(dir));
    for (const item of queue)
      process.stdout.write(`${item.task}\t${item.left}\t${item.right}\n`);
    process.stdout.write(`\n${queue.length} pair(s) to rate in ${dir}\n`);
    return;
  }
  const body = (request) =>
    new Promise((done, fail) => {
      let text = "";
      request.on("data", (chunk) => {
        text += chunk;
      });
      request.on("end", () => done(text));
      request.on("error", fail);
    });
  const port = Number(values.port);
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
    try {
      if (request.method === "GET" && url.pathname === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(RATE_PAGE);
      } else if (request.method === "GET" && url.pathname === "/queue") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify(ratingQueue(results, await readRatings(dir))),
        );
      } else if (request.method === "GET" && url.pathname === "/shot") {
        const id = url.searchParams.get("id") ?? "";
        if (
          !/^[0-9a-f]{8}$/.test(id) ||
          !existsSync(join(dir, "shots", `${id}.png`))
        ) {
          response.writeHead(404);
          response.end();
          return;
        }
        response.writeHead(200, { "content-type": "image/png" });
        response.end(await readFile(join(dir, "shots", `${id}.png`)));
      } else if (request.method === "POST" && url.pathname === "/rate") {
        const { task, choice, reason } = JSON.parse(await body(request));
        const ratings = applyRating(
          await readRatings(dir),
          results,
          task,
          choice,
          reason,
        );
        await writeJsonAtomic(ratingsPath, ratings);
        response.writeHead(204);
        response.end();
      } else {
        response.writeHead(404);
        response.end();
      }
    } catch (error) {
      response.writeHead(400, { "content-type": "text/plain" });
      response.end(error instanceof Error ? error.message : String(error));
    }
  });
  server.listen(port, "127.0.0.1", async () => {
    log(
      `${ratingQueue(results, await readRatings(dir)).length} pair(s) to rate`,
    );
    log(`open http://127.0.0.1:${port}  (Ctrl-C when done)`);
  });
}

async function summaryCommand(args) {
  const { values } = parseArgs({
    args,
    options: { run: { type: "string" }, out: { type: "string" } },
  });
  const dir = await runDirectory(values);
  const text = renderSummary(
    summarize(
      await readJson(join(dir, "results.json")),
      await readRatings(dir),
    ),
  );
  await writeFile(join(dir, "summary.md"), text);
  process.stdout.write(text);
}

/** Run-directory paths never reach committed results. */
function scrub(value, dir) {
  const text = JSON.stringify(value)
    .replaceAll(`/private${dir}`, "$RUN")
    .replaceAll(dir, "$RUN")
    .replaceAll(runsRoot, "$RUNS")
    .replaceAll(repo, "$REPO")
    .replaceAll(homedir(), "~");
  return JSON.parse(text);
}

async function publishCommand(args) {
  const { values } = parseArgs({
    args,
    options: { run: { type: "string" }, out: { type: "string" } },
  });
  const dir = await runDirectory(values);
  const results = scrub(await readJson(join(dir, "results.json")), dir);
  const ratings = await readRatings(dir);
  const target = join(repo, "docs/benchmark");
  await mkdir(target, { recursive: true });
  await writeFile(
    join(target, "results.json"),
    `${JSON.stringify(results, null, 2)}\n`,
  );
  await writeFile(
    join(target, "ratings.json"),
    `${JSON.stringify(ratings, null, 2)}\n`,
  );
  const page = join(repo, "docs/benchmark.md");
  await writeFile(
    page,
    replaceGeneratedSection(
      await readFile(page, "utf8"),
      renderSummary(summarize(results, ratings)),
    ),
  );
  log(
    `wrote docs/benchmark/results.json, docs/benchmark/ratings.json and docs/benchmark.md from ${dir}`,
  );
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === "run") await runCommand(rest);
  else if (command === "rate") await rateCommand(rest);
  else if (command === "summary") await summaryCommand(rest);
  else if (command === "publish") await publishCommand(rest);
  else usage();
} catch (error) {
  log(error instanceof Error ? error.message : String(error));
  await Promise.all([...owned].map(stopAndWait));
  process.exit(1);
}
