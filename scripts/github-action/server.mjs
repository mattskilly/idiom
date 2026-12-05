import { execFile, spawn } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { promisify } from "node:util";
import { childEnvironment } from "./common.mjs";

const exec = promisify(execFile);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function processes() {
  const { stdout } = await exec("ps", ["-eo", "pid=,ppid=,lstart="]);
  return stdout
    .trim()
    .split("\n")
    .map((line) => {
      const [, pid, parent, birth] =
        line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/) ?? [];
      return { pid: Number(pid), parent: Number(parent), birth };
    });
}
export async function serving(url, timeoutMs = 1000, anyResponse = false) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
    });
    await response.body?.cancel();
    return anyResponse || (response.status >= 200 && response.status < 400);
  } catch {
    return false;
  }
}

/** Only the launched PID and descendants observed while their parent is owned. */
export async function startServer({
  command,
  cwd,
  url,
  env,
  log,
  signal,
  timeoutMs = 60000,
  pollMs = 100,
}) {
  if (await serving(url, 1000, true))
    throw new Error(`ready-url is already serving before launch: ${url}`);
  const child = spawn(
    "bash",
    ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", command],
    {
      cwd,
      env: childEnvironment(env),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let exited = false,
    launchError,
    output = "";
  child.on("error", (error) => {
    launchError = error;
    exited = true;
  });
  child.on("exit", () => {
    exited = true;
  });
  child.stdout.on("data", (chunk) => {
    output = (output + chunk).slice(-64000);
  });
  child.stderr.on("data", (chunk) => {
    output = (output + chunk).slice(-64000);
  });
  const owned = new Map();
  let tracking = Promise.resolve();
  const track = () => {
    tracking = tracking
      .catch(() => {})
      .then(async () => {
        const rows = await processes();
        const root = rows.find((row) => row.pid === child.pid);
        if (root && !exited && !owned.has(root.pid))
          owned.set(root.pid, root.birth);
        let added;
        do {
          added = false;
          for (const row of rows) {
            const parent = rows.find((p) => p.pid === row.parent);
            if (
              !owned.has(row.pid) &&
              parent &&
              owned.get(parent.pid) === parent.birth
            ) {
              owned.set(row.pid, row.birth);
              added = true;
            }
          }
        } while (added);
      });
    return tracking;
  };
  let timer, trackingError;
  const stop = async () => {
    clearInterval(timer);
    try {
      await track();
    } catch (error) {
      // The ChildProcess handle still proves ownership of the launched root.
      child.kill("SIGTERM");
      await pause(250);
      child.kill("SIGKILL");
      throw new Error(
        `Cannot inspect owned server descendants for cleanup: ${error.message}`,
      );
    }
    for (const sig of ["SIGTERM", "SIGKILL"]) {
      const rows = await processes();
      for (const [pid, birth] of [...owned].reverse()) {
        if (rows.some((row) => row.pid === pid && row.birth === birth)) {
          try {
            process.kill(pid, sig);
          } catch (error) {
            if (error.code !== "ESRCH") throw error;
          }
        }
      }
      if (sig === "SIGTERM") await pause(250);
    }
    if (log) await appendFile(log, `App startup diagnostics:\n${output}\n`);
  };
  try {
    await track();
    timer = setInterval(() => {
      void track().catch((error) => {
        trackingError = error;
      });
    }, 100);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      if (trackingError) throw trackingError;
      if (exited)
        throw new Error(
          `start-command exited before readiness: ${launchError?.message ?? output}`,
        );
      if (
        await serving(url, Math.min(1000, Math.max(1, deadline - Date.now())))
      ) {
        if (exited) throw new Error("start-command exited during readiness");
        return { stop, pid: child.pid };
      }
      await pause(pollMs);
    }
    throw new Error(
      `start-command readiness timed out after ${timeoutMs}ms: ${output}`,
    );
  } catch (error) {
    await stop();
    throw error;
  }
}
