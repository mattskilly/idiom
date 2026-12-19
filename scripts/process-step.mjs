// One timed child process per step, shared by the first-run, build-setup and
// partner-kit checks. Each step is spawned as its own process group; on a timeout only
// that group, by the PID this module spawned, is killed. Never kill by name or
// pattern: parallel builds share this host.

import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { performance } from "node:perf_hooks";

/**
 * Spawns one step in its own process group and times it. `onStdoutLine`
 * returning true stops the clock early (the process keeps running).
 * `onStdoutLine` and `onStderrLine` receive each line and the milliseconds
 * since spawn at which it arrived (first-run splits its phases on these). `stdin`
 * is written then closed; without it stdin is closed at once. `logFile` tees
 * stdout and stderr to a file (agent transcripts). `quiet` keeps the lines off
 * this process's console.
 */
export function runStep(
  id,
  argv,
  {
    env,
    cwd,
    timeoutMs,
    onStdoutLine,
    onStderrLine,
    stdin,
    logFile,
    quiet = false,
  },
) {
  return new Promise((resolveStep) => {
    const started = performance.now();
    let ms;
    let stdout = "";
    let stderr = "";
    const stderrTail = [];
    let settled = false;
    let timedOut = false;
    const log = logFile ? createWriteStream(logFile) : undefined;
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env,
      detached: true,
      stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    if (stdin !== undefined) {
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, timeoutMs);
    const stopClock = () => {
      ms ??= performance.now() - started;
    };
    const lines = (stream, onLine) => {
      let buffer = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        log?.write(chunk);
        buffer += chunk;
        const parts = buffer.split("\n");
        buffer = parts.pop() ?? "";
        const elapsed = performance.now() - started;
        for (const line of parts) onLine(line, elapsed);
      });
      stream.on("end", () => {
        if (buffer) onLine(buffer, performance.now() - started);
      });
    };
    lines(child.stdout, (line, elapsed) => {
      stdout += `${line}\n`;
      if (!quiet) console.log(`[${id}] ${line}`);
      if (onStdoutLine?.(line, elapsed)) ms ??= elapsed;
    });
    lines(child.stderr, (line, elapsed) => {
      onStderrLine?.(line, elapsed);
      stderr += `${line}\n`;
      if (!quiet) console.error(`[${id}] ${line}`);
      stderrTail.push(line);
      if (stderrTail.length > 40) stderrTail.shift();
    });
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopClock();
      const done = () =>
        resolveStep({
          ms,
          code,
          stdout,
          stderr,
          stderrTail,
          timedOut,
          timeoutMs,
          error: error?.message,
        });
      if (log) log.end(done);
      else done();
    };
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code));
  });
}

/** A short failure note: timeout, spawn error, or exit code and stderr tail. */
export function stepNote(result) {
  if (result.timedOut) return `timed out after ${result.timeoutMs / 1000}s`;
  if (result.error) return result.error;
  const tail = result.stderrTail.filter(Boolean).slice(-3).join(" | ");
  return `exit ${result.code}${tail ? `: ${tail}` : ""}`;
}

/**
 * Spawns one interactive step in its own process group with stdin piped and
 * open until it exits. `onOutput(chunk, write)` sees stdout and stderr text
 * as it arrives; `write` sends keys to stdin. On a timeout only this group,
 * by the PID this module spawned, is killed.
 */
export function runInteractive(id, argv, { env, cwd, timeoutMs, onOutput }) {
  return new Promise((resolveStep) => {
    const started = performance.now();
    let output = "";
    let settled = false;
    let timedOut = false;
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.on("error", () => {});
    const write = (text) => {
      if (!child.stdin.destroyed) child.stdin.write(text);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, timeoutMs);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        output += chunk;
        onOutput?.(chunk, write);
      });
    }
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      const lines = output.split(/\r?\n/);
      resolveStep({
        ms: performance.now() - started,
        code,
        stdout: output,
        stderr: "",
        stderrTail: lines.slice(-40),
        timedOut,
        timeoutMs,
        error: error?.message,
      });
      if (!timedOut) console.log(`[${id}] exited ${code}`);
    };
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code));
  });
}
