// Who a process is, for deciding whether a live run's recorded process can
// still write to it (./playwright/recover.ts), and for checking lock holders.
// A pid alone is not enough: a test run in a container records pids of another
// pid namespace, and the OS reuses pids.
// So a record carries the host it was written on and the process's start
// token, and only a record from this host is checked against the local
// process table.
import { execFile } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";

/** Whether a process exists. One owned by another user (EPERM) does. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

let ownHost: string | undefined;

/**
 * This process's host: the hostname, plus on Linux the pid namespace, since a
 * container on the host network shares the hostname but not the pids. Two
 * processes with equal identities can compare pids.
 */
export function hostIdentity(): string {
  if (ownHost !== undefined) return ownHost;
  let namespace: string | undefined;
  if (process.platform === "linux")
    try {
      namespace = readlinkSync("/proc/self/ns/pid");
    } catch {
      namespace = undefined;
    }
  ownHost = namespace === undefined ? hostname() : `${hostname()}/${namespace}`;
  return ownHost;
}

let ownToken: Promise<string | undefined> | undefined;

/**
 * A token naming when `pid` started, compared with `compareStartTokens`,
 * never `===`, on the same host. Only comparable tokens can prove pid reuse.
 * Undefined when the pid does not exist or the token cannot be read; callers
 * then treat the process as the one recorded.
 */
export function processStartToken(pid: number): Promise<string | undefined> {
  if (pid === process.pid) {
    ownToken ??= readStartToken(pid);
    return ownToken;
  }
  return readStartToken(pid);
}

export type StartComparison = "same" | "different" | "unknown";

/** Only complete tokens of the same kind can prove that a pid was reused. */
export function compareStartTokens(
  recorded: string | undefined,
  current: string | undefined,
): StartComparison {
  if (!recorded || !current) return "unknown";
  const kind = recorded.slice(0, recorded.indexOf(":"));
  if (kind !== current.slice(0, current.indexOf(":"))) return "unknown";
  if (kind === "proc") {
    const complete = /^proc:[^:]+:\d+$/;
    if (!complete.test(recorded) || !complete.test(current)) return "unknown";
  } else if (kind === "ps") {
    if (!recorded.slice(3).trim() || !current.slice(3).trim()) return "unknown";
  } else {
    return "unknown";
  }
  return recorded === current ? "same" : "different";
}

async function readStartToken(pid: number): Promise<string | undefined> {
  if (!Number.isInteger(pid) || pid <= 0 || !processAlive(pid))
    return undefined;
  const proc = await procStartToken(pid);
  if (proc !== undefined) return proc;
  if (process.platform === "win32") return undefined;
  return psStartToken(pid);
}

async function procStartToken(pid: number): Promise<string | undefined> {
  if (process.platform !== "linux") return undefined;
  let stat: string;
  try {
    stat = await readFile(`/proc/${pid}/stat`, "utf8");
  } catch {
    return undefined;
  }
  // The command name (field 2) may hold spaces and parentheses.
  const fields = stat
    .slice(stat.lastIndexOf(")") + 2)
    .trim()
    .split(/\s+/);
  // Field 22, starttime; fields after the name start at field 3.
  const startTime = fields[22 - 3];
  if (startTime === undefined || !/^\d+$/.test(startTime)) return undefined;
  let boot = "";
  try {
    boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    boot = "";
  }
  return `proc:${boot}:${startTime}`;
}

function psStartToken(pid: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(
        "ps",
        ["-o", "lstart=", "-p", String(pid)],
        {
          // Pinned, so every reader prints the same text for one process.
          env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
          timeout: 5_000,
          windowsHide: true,
        },
        (error, stdout) => {
          const text = String(stdout).trim().replace(/\s+/g, " ");
          resolve(error === null && text !== "" ? `ps:${text}` : undefined);
        },
      );
    } catch {
      resolve(undefined);
    }
  });
}
