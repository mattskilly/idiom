#!/usr/bin/env node
// The idiom-check verify step: gates idiom.build with this checkout's own
// Idiom, running the shipped recipe `idiom check --gate --fail-on major`.
//
// Exit codes: 0 (pass), 1 (findings at or above major) and 2 (setup failure)
// pass through. 3 means the review was deferred on a busy host, which says
// nothing about the change, so the step retries once and, if the retry defers
// too, passes with a warning rather than failing an unrelated build.
//
// The CLI is built out of tree (scripts/idiom-local.mjs) so a concurrent
// in-tree build cannot delete it mid-gate. Refuse pre-existing tracked .idiom/ edits before building,
// then restore only the finding-name registry the gate can rewrite: a dirty
// tracked tree blocks reconcile, but existing decisions/config must survive.
//
// --advance (the idiom-advance finalize step): with the same out-of-tree CLI,
// advance the shared base cache to the fetched default-branch tip and then to
// this build's head, so the next build's gate finds a record at its base
// whether or not this merge changed the site. Records are keyed by the
// check+capture fingerprint, so the next build reuses them when its check and
// capture code is identical. Advance writes the untracked cache and, like the
// gate, can rewrite the finding-name registry, so it shares the gate's
// clean-tree check and restores the registry afterwards: finalize refuses to
// publish a build whose worktree is dirty. An advance that another running
// advance already covers exits 0, so it is a pass and is never logged.
//
// Every non-zero exit ends with one closing line on stderr,
// `<step>: failed (exit <n>): <reason>`, quoting the CLI's own reason when it
// printed one (the child's stderr is teed, not just inherited). The finalize
// runner records only the exit code and discards the output, so the same line
// is also appended, with time, branch and head, to
// `<git common dir>/idiom/site-gate/failures.log` (untracked, shared by every
// worktree, next to the base cache). Writing that log never changes the exit.
// A tracked .idiom/ refusal names the changed files.
import { execFile, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildLocalCli, repositoryRoot } from "./idiom-local.mjs";

export const gateArguments = ["check", "--gate", "--fail-on", "major"];

const REASON_LIMIT = 300;
const TAIL_LIMIT = 16_000;

const oneLine = (text) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > REASON_LIMIT
    ? `${line.slice(0, REASON_LIMIT - 1)}…`
    : line;
};

// The CLI can print notices and a `Fix:` line after its headline, so the
// reason is the last recognised headline, else the last line that is not a
// `Fix:` hint.
export function reasonFromStderr(text) {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const headline = lines.findLast((line) =>
    /^(idiom: |Error: |FAILED )/.test(line),
  );
  const fallback = lines.findLast((line) => !line.startsWith("Fix:"));
  const reason = headline ?? fallback;
  return reason === undefined ? undefined : oneLine(reason);
}

// Tees the child's stderr so progress still streams while the tail is kept
// for the closing reason line. Resolves on close, when the tail is complete.
export const spawnStatus = (command, args, options) =>
  new Promise((done) => {
    let tail = "";
    const child = spawn(command, args, {
      cwd: repositoryRoot,
      stdio: ["inherit", "inherit", "pipe"],
      ...options,
    });
    child.stderr?.on("data", (chunk) => {
      process.stderr.write(chunk);
      tail = (tail + chunk.toString()).slice(-TAIL_LIMIT);
    });
    child.on("close", (code, signal) =>
      done({
        status: code ?? (signal ? 1 : 0),
        reason: reasonFromStderr(tail),
      }),
    );
    child.on("error", (error) =>
      done({ status: 1, reason: oneLine(String(error?.message ?? error)) }),
    );
  });

// Trimmed stdout of a git command in this checkout; "" on any failure.
const readGit = (args) =>
  new Promise((done) => {
    execFile("git", args, { cwd: repositoryRoot }, (error, stdout) =>
      done(error ? "" : String(stdout).trim()),
    );
  });

// Appends one line to <git common dir>/idiom/site-gate/failures.log. Never
// throws: the log is evidence, not part of the verdict.
export async function appendFailure(line, read = readGit) {
  try {
    const common = await read(["rev-parse", "--git-common-dir"]);
    if (!common) return;
    const directory = join(
      resolve(repositoryRoot, common),
      "idiom",
      "site-gate",
    );
    mkdirSync(directory, { recursive: true });
    appendFileSync(join(directory, "failures.log"), `${line}\n`);
  } catch {
    // An unwritable log must not change the exit code.
  }
}

async function finish(step, status, reason, { log, read, record }) {
  if (status === 0) return status;
  const why = reason ?? "no reason was recorded";
  log(`${step}: failed (exit ${status}): ${why}`);
  try {
    const branch =
      (await read(["rev-parse", "--abbrev-ref", "HEAD"])) || "unknown";
    const head = (await read(["rev-parse", "--short", "HEAD"])) || "unknown";
    await record(
      `${new Date().toISOString()} ${step} ${branch} ${head} exit ${status}: ${why}`,
    );
  } catch {
    // Logging never changes the exit code.
  }
  return status;
}

// Check the index and worktree separately: a staged change can be undone in
// the worktree while still differing in the index (and checkout uses it).
// Returns undefined when clean, else the refusal reason (already logged).
async function trackedIdiomDirty(run, read, log, step) {
  for (const args of [
    ["diff", "--quiet", "--", ".idiom"],
    ["diff", "--cached", "--quiet", "--", ".idiom"],
  ]) {
    const { status } = await run("git", args).catch(() => ({ status: 2 }));
    if (status === 0) continue;
    let reason = "could not check tracked .idiom/ changes";
    if (status === 1) {
      const what = step === "idiom-check" ? "gate" : "advance";
      const files = [
        ...new Set(
          (
            await Promise.all([
              read(["diff", "--name-only", "--", ".idiom"]),
              read(["diff", "--cached", "--name-only", "--", ".idiom"]),
            ])
          )
            .flatMap((out) => out.split("\n"))
            .map((file) => file.trim())
            .filter(Boolean),
        ),
      ];
      reason = files.length
        ? `tracked .idiom/ files have uncommitted changes: ${files.join(", ")}; commit or stash them before running the ${what}`
        : `commit or stash tracked .idiom/ changes before running the ${what}`;
    }
    log(`${step}: ${reason} (exit 2)`);
    return reason;
  }
  return undefined;
}

async function restoreRegistry(run, log, step) {
  const restore = await run("git", [
    "checkout",
    "--",
    ".idiom/finding-names.json",
  ]).catch(() => ({ status: 1 }));
  if (restore.status === 0) return true;
  log(`${step}: could not restore tracked .idiom/finding-names.json`);
  return false;
}

const RESTORE_FAILED = "could not restore tracked .idiom/finding-names.json";

const withCli = (reason, cli) => (cli ? `${reason}: ${cli}` : reason);

function gateReason({ status, reason }) {
  if (status === 1)
    return withCli(
      "the gate found findings at or above major, or the check failed",
      reason,
    );
  if (status === 2) return withCli("the gate could not run", reason);
  return withCli(`idiom check --gate exited ${status}`, reason);
}

export async function runSiteGate({
  build = buildLocalCli,
  run = spawnStatus,
  log = (line) => console.error(line),
  read = readGit,
  record = (line) => appendFailure(line, read),
} = {}) {
  const step = "idiom-check";
  const end = (status, reason) =>
    finish(step, status, reason, { log, read, record });
  const dirty = await trackedIdiomDirty(run, read, log, step);
  if (dirty) return end(2, dirty);
  let built;
  try {
    built = await build();
  } catch (error) {
    const reason = `could not build the CLI (${error?.message ?? error})`;
    log(`${step}: ${reason}`);
    return end(2, reason);
  }
  let status = 2;
  let reason;
  try {
    log(
      `idiom-check: idiom check --gate --fail-on major (this checkout's CLI, built out of tree: ${built.cli}${built.engine ? `, engine ${built.engine}` : ""})`,
    );
    const gate = () => run(process.execPath, [built.cli, ...gateArguments]);
    let result = await gate();
    if (result.status === 3) {
      log("idiom-check: review deferred (busy host, exit 3); retrying once");
      result = await gate();
      if (result.status === 3) {
        log(
          'warning: idiom-check deferred twice on a busy host; passing without a site verdict. Rerun "node scripts/idiom-local.mjs check --gate --fail-on major" on an idle host.',
        );
        result = { status: 0 };
      }
    }
    status = result.status;
    if (status !== 0) reason = gateReason(result);
  } finally {
    try {
      await built.cleanup();
    } catch {
      // A leftover temp directory is harmless.
    }
    if (!(await restoreRegistry(run, log, step))) {
      if (status === 0) {
        status = 1;
        reason = RESTORE_FAILED;
      } else reason = `${reason ?? "the gate failed"}; also ${RESTORE_FAILED}`;
    }
  }
  return end(status, reason);
}

// Order matters: advancing the main tip after this build's head would see the
// head (a descendant) as a newer record and report the tip superseded.
export const advanceRuns = [
  ["baseline", "advance", "--fetch"],
  ["baseline", "advance", "--target", "HEAD"],
];

export async function runSiteAdvance({
  build = buildLocalCli,
  run = spawnStatus,
  log = (line) => console.error(line),
  read = readGit,
  record = (line) => appendFailure(line, read),
} = {}) {
  const step = "idiom-advance";
  const end = (status, reason) =>
    finish(step, status, reason, { log, read, record });
  const dirty = await trackedIdiomDirty(run, read, log, step);
  if (dirty) return end(2, dirty);
  let built;
  try {
    built = await build();
  } catch (error) {
    const reason = `could not build the CLI (${error?.message ?? error})`;
    log(`${step}: ${reason}`);
    return end(2, reason);
  }
  let status = 0;
  const failures = [];
  try {
    for (const args of advanceRuns) {
      const command = `idiom ${args.join(" ")}`;
      log(
        `idiom-advance: ${command} (this checkout's CLI${built.engine ? `, engine ${built.engine}` : ""})`,
      );
      const result = await run(process.execPath, [built.cli, ...args]).catch(
        (error) => ({
          status: 1,
          threw: oneLine(String(error?.message ?? error)),
        }),
      );
      if (result.status === 0) continue;
      if (status === 0) status = result.status;
      failures.push(
        result.threw === undefined
          ? withCli(`${command} failed (exit ${result.status})`, result.reason)
          : `could not run ${command} (${result.threw})`,
      );
    }
  } finally {
    try {
      await built.cleanup();
    } catch {
      // A leftover temp directory is harmless.
    }
    if (!(await restoreRegistry(run, log, step))) {
      if (status === 0) status = 1;
      failures.push(
        failures.length ? `also ${RESTORE_FAILED}` : RESTORE_FAILED,
      );
    }
  }
  return end(status, failures.join("; ") || undefined);
}

if (
  process.argv[1] &&
  realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)
) {
  process.exit(
    await (process.argv.includes("--advance")
      ? runSiteAdvance()
      : runSiteGate()),
  );
}
