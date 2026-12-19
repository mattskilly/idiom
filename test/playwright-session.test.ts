import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { withFileLock } from "../src/baseline/lock.js";
import { initProject } from "../src/commands/init.js";
import {
  FOREIGN_HOST_ORPHAN_AGE_MS,
  findOrphanedLiveRuns,
  LEGACY_ORPHAN_AGE_MS,
  recoverOrphanedLiveRuns,
  recoveryLines,
  startOrphanRecovery,
} from "../src/playwright/recover.js";
import {
  beginLiveState,
  finalizeRun,
  LiveLedgerUnreadable,
  openRun,
  PROCESSES_DIRECTORY,
  RUN_LOCK_HEARTBEAT_MS,
  RUN_LOCK_STALE_MS,
  readLedger,
  readRunProcesses,
  recordRunProcesses,
} from "../src/playwright/run.js";
import {
  announcement,
  finalizeSession,
  joinSession,
  leaveSession,
  REJOIN_WINDOW_MS,
  registerRunner,
  runnerSessions,
  unregisterRunner,
} from "../src/playwright/session.js";
import {
  compareStartTokens,
  hostIdentity,
  processStartToken,
} from "../src/process-identity.js";

const cleanups: string[] = [];
afterEach(async () => {
  for (const path of cleanups.splice(0))
    await rm(path, { recursive: true, force: true });
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "idiom-pw-session-"));
  cleanups.push(root);
  const cwd = join(root, "app");
  await initProject({ project: cwd, yes: true, write: () => undefined });
  const directory = join(root, "sessions");
  return { cwd, directory };
}

const liveRuns = async (cwd: string) =>
  (await readdir(join(cwd, ".idiom", "reports"))).filter((name) =>
    name.endsWith("-live"),
  );

test("workers of one runner join one run; the last to leave is told so", async () => {
  const { cwd, directory } = await setup();
  const session = { runnerPid: 4242, cwd, directory };
  const joined = await Promise.all([1, 2, 3].map(() => joinSession(session)));
  expect(joined.map((entry) => entry.finalizer)).toEqual([
    "workers",
    "workers",
    "workers",
  ]);
  const runs = joined.map((entry) => entry.run);
  expect(new Set(runs.map((run) => run.runId)).size).toBe(1);
  expect(await liveRuns(cwd)).toHaveLength(1);
  // A different runner gets its own run.
  const { run: other } = await joinSession({ ...session, runnerPid: 4343 });
  expect(other.runId).not.toBe(runs[0]?.runId);

  expect(await leaveSession(session)).toEqual({ last: false });
  expect(await leaveSession(session)).toEqual({ last: false });
  expect(await leaveSession(session)).toEqual({ last: true });
});

test("a restarted worker rejoins within the window; a stale or missing run is replaced", async () => {
  const { cwd, directory } = await setup();
  let clock = 1_000_000;
  const session = { runnerPid: 7, cwd, directory, now: () => clock };
  const joinRun = async () => (await joinSession(session)).run;
  const first = await joinRun();
  await leaveSession(session);
  clock += REJOIN_WINDOW_MS - 1;
  expect((await joinRun()).runId).toBe(first.runId);
  await leaveSession(session);

  // A reused pid long after the run emptied opens a fresh run.
  clock += REJOIN_WINDOW_MS + 1;
  const fresh = await joinRun();
  expect(fresh.runId).not.toBe(first.runId);

  // An active session whose run directory is gone is not joined.
  await rm(fresh.runDirectory, { recursive: true, force: true });
  const replaced = await joinRun();
  expect(replaced.runId).not.toBe(fresh.runId);

  // An unreadable session file is replaced, not fatal.
  const [file] = (await readdir(directory)).filter((name) =>
    name.endsWith(".json"),
  );
  await writeFile(join(directory, file as string), "{");
  const recovered = await joinRun();
  expect(recovered.runId).not.toBe(replaced.runId);
  expect(
    JSON.parse(await readFile(join(directory, file as string), "utf8")).active,
  ).toBe(1);
});

test("under a runner marker, workers join one run the runner finalizes; a reused pid starts fresh", async () => {
  const { cwd, directory } = await setup();
  const pid = 9191;
  // Fake pids: keep every runner alive for the sweep.
  const runner = { pid, directory, isAlive: () => true };
  const { token } = registerRunner(runner);
  const session = { runnerPid: pid, cwd, directory, runnerToken: token };
  const joined = await Promise.all([1, 2, 3].map(() => joinSession(session)));
  expect(new Set(joined.map((entry) => entry.run.runId)).size).toBe(1);
  expect(joined.every((entry) => entry.finalizer === "runner")).toBe(true);
  const run = joined[0]?.run as (typeof joined)[number]["run"];

  // Another runner's session is not this runner's to finalize.
  const next = registerRunner({ ...runner, pid: pid + 1 });
  await joinSession({
    ...session,
    runnerPid: pid + 1,
    runnerToken: next.token,
  });
  const [path, ...others] = runnerSessions(runner);
  expect(others).toEqual([]);

  // A judgement that never wrote its state is reported unfinished.
  await beginLiveState(run, "settings", ["light"]);
  const finalized = await finalizeSession(path as string);
  expect(finalized?.done.unfinished).toEqual(["settings"]);
  expect(
    (await readLedger(run)).unfinished?.map((entry) => entry.state),
  ).toEqual(["settings"]);
  await readFile(join(run.runDirectory, "findings.json"));
  const left = await readdir(run.runDirectory);
  expect(left).not.toContain(".pending");
  // Finalized cleanly: its process record is gone, so it is no orphan.
  expect(left).not.toContain(".processes");
  expect(announcement(finalized as NonNullable<typeof finalized>)).toBe(
    `Idiom run ${run.runId}: 0 findings · 1 state unfinished: settings · ${join(run.runDirectory, "report.html")}`,
  );
  expect(await finalizeSession(path as string)).toBeUndefined();
  expect(runnerSessions(runner)).toEqual([]);

  // The pid reused by a later runner: the old session is never joined.
  const stale = await joinSession(session);
  const reused = registerRunner(runner);
  const fresh = await joinSession({ ...session, runnerToken: reused.token });
  expect(fresh.finalizer).toBe("runner");
  expect(fresh.run.runId).not.toBe(stale.run.runId);
  unregisterRunner(runner);
  expect(runnerSessions(runner)).toEqual([]);
  expect((await joinSession(session)).finalizer).toBe("workers");
});

test("a killed runner's marker under a reused pid is ignored and removed; the new run finalizes", async () => {
  const { cwd, directory } = await setup();
  const pid = 9292;
  const marker = join(directory, `runner-${pid}.json`);
  // The killed runner: registered, joined by a worker, never unregistered.
  const dead = registerRunner({ pid, directory, isAlive: () => true });
  const old = await joinSession({
    runnerPid: pid,
    cwd,
    directory,
    runnerToken: dead.token,
  });

  // A runner that loads tests out of process: its workers carry no token.
  registerRunner({ pid, directory, isAlive: () => true });
  const session = { runnerPid: pid, cwd, directory };
  const joined = await joinSession(session);
  expect(joined.finalizer).toBe("workers");
  expect(joined.run.runId).not.toBe(old.run.runId);
  await expect(readFile(marker)).rejects.toThrow();

  expect(await leaveSession(session)).toEqual({ last: true });
  await beginLiveState(joined.run, "settings", ["light"]);
  const done = await finalizeRun(joined.run);
  await readFile(join(joined.run.runDirectory, "findings.json"));
  expect(
    announcement({
      run: joined.run,
      done,
      tuples: (await readLedger(joined.run)).tuples.length,
    }),
  ).toBe(
    `Idiom run ${joined.run.runId}: 0 findings · 1 state unfinished: settings · ${join(joined.run.runDirectory, "report.html")}`,
  );

  // A worker carrying another runner's token is no worker of the marker's.
  registerRunner({ pid, directory, isAlive: () => true });
  const other = await joinSession({ ...session, runnerToken: "another" });
  expect(other.finalizer).toBe("workers");
  await expect(readFile(marker)).rejects.toThrow();
});

test("a starting runner sweeps the markers and sessions of runners that no longer exist", async () => {
  const { cwd, directory } = await setup();
  const [deadPid, alivePid, startingPid] = [9301, 9302, 9303];
  const dead = registerRunner({
    pid: deadPid,
    directory,
    isAlive: () => true,
  });
  await joinSession({
    runnerPid: deadPid,
    cwd,
    directory,
    runnerToken: dead.token,
  });
  const alive = registerRunner({
    pid: alivePid,
    directory,
    isAlive: () => true,
  });
  await joinSession({
    runnerPid: alivePid,
    cwd,
    directory,
    runnerToken: alive.token,
  });
  const deadSessions = (await readdir(directory)).filter(
    (name) => name.includes(`-${deadPid}.json`) && !name.startsWith("runner-"),
  );
  expect(deadSessions.length).toBeGreaterThan(0);

  registerRunner({
    pid: startingPid,
    directory,
    isAlive: (pid) => pid !== deadPid,
  });
  const names = await readdir(directory);
  expect(names.filter((name) => name.includes(`${deadPid}`))).toEqual([]);
  expect(names).toContain(`runner-${alivePid}.json`);
  expect(runnerSessions({ pid: alivePid, directory })).toHaveLength(1);
});

const runnerPid = 5151;
const workerPid = 5252;

/** An open run with an unfinished state, as a SIGKILLed runner leaves it. */
async function orphan(
  cwd: string,
  directory: string,
  record: { host?: string; startOf?: () => Promise<string | undefined> } = {},
) {
  const { run } = await joinSession({
    runnerPid,
    workerPid,
    cwd,
    directory,
    startOf: async () => "proc:boot-1:100",
    ...record,
  });
  await beginLiveState(run, "checkout", ["light"]);
  return run;
}

test("a run is recovered only once every recorded process is gone", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory);
  const records = (await readRunProcesses(run)).map((entry) => entry.record);
  expect(records).toEqual(
    [runnerPid, workerPid].map((pid) => ({
      version: 1,
      pid,
      host: hostIdentity(),
      startedAt: "proc:boot-1:100",
      token: expect.any(String),
    })),
  );
  for (const alive of [runnerPid, workerPid]) {
    const result = await recoverOrphanedLiveRuns({
      cwd,
      isAlive: (pid) => pid === alive,
      startOf: async () => "proc:boot-1:100",
    });
    expect(result).toEqual({ recovered: [], failed: [] });
    expect(await readdir(run.runDirectory)).not.toContain("findings.json");
  }

  const dead = { cwd, isAlive: () => false };
  const result = await recoverOrphanedLiveRuns(dead);
  expect(result.failed).toEqual([]);
  expect(result.recovered).toEqual([
    expect.objectContaining({
      runId: run.runId,
      reason: "stopped",
      findingCount: 0,
      unfinished: ["checkout"],
    }),
  ]);
  const left = await readdir(run.runDirectory);
  expect(left).toContain("findings.json");
  expect(left).toContain("report.html");
  expect(left).not.toContain(PROCESSES_DIRECTORY);
  expect(recoveryLines(result).out).toEqual([
    `Idiom recovered run ${run.runId}, left unfinished by a stopped test run: 0 findings · 1 state unfinished: checkout · ${join(run.runDirectory, "report.html")}`,
  ]);
  // Finalized now, so no longer a candidate.
  expect(await recoverOrphanedLiveRuns(dead)).toEqual({
    recovered: [],
    failed: [],
  });
});

test("a pid reused by another process counts as dead; an unreadable start token does not", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory);
  const scan = (startOf: () => Promise<string | undefined>) =>
    findOrphanedLiveRuns({
      projectDirectory: run.projectDirectory,
      isAlive: () => true,
      startOf,
    });
  expect(await scan(async () => "proc:boot-1:100")).toEqual([]);
  expect(await scan(async () => undefined)).toEqual([]);
  expect(await scan(async () => "ps:Mon Nov 3 10:00:00 2026")).toEqual([]);
  await recordRunProcesses(run, [runnerPid, workerPid], {
    startOf: async () => "proc::100",
  });
  expect(await scan(async () => "proc:boot-1:200")).toEqual([]);
  await recordRunProcesses(run, [runnerPid, workerPid], {
    startOf: async () => "proc:boot-1:100",
  });
  expect(await scan(async () => "proc:boot-1:200")).toEqual([
    expect.objectContaining({ runId: run.runId, reason: "stopped" }),
  ]);
});

test.each([
  ["proc:boot-1:100", "proc:boot-1:100", "same"],
  ["proc:boot-1:100", "proc:boot-1:200", "different"],
  ["proc:boot-1:100", "proc:boot-2:100", "different"],
  ["ps:Mon Nov 3 10:00:00 2026", "ps:Mon Nov 3 10:00:00 2026", "same"],
  ["ps:Mon Nov 3 10:00:00 2026", "ps:Mon Nov 3 11:00:00 2026", "different"],
  ["proc:boot-1:100", "ps:Mon Nov 3 10:00:00 2026", "unknown"],
  ["proc::100", "proc:boot-1:100", "unknown"],
  ["proc:boot-1:100", "proc::100", "unknown"],
  ["proc:boot-1:", "proc:boot-1:100", "unknown"],
  ["proc:boot-1:100", "proc:boot-1:invalid", "unknown"],
  ["ps:", "ps:Mon Nov 3 10:00:00 2026", "unknown"],
  ["ps:Mon Nov 3 10:00:00 2026", "ps: ", "unknown"],
  [undefined, "proc:boot-1:100", "unknown"],
  ["proc:boot-1:100", undefined, "unknown"],
  ["", "proc:boot-1:100", "unknown"],
  ["other:A", "other:B", "unknown"],
])("start tokens %s and %s compare as %s", (recorded, current, expected) => {
  expect(compareStartTokens(recorded, current)).toBe(expected);
});

test("a first-format record is checked by pid alone", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory);
  const records = join(run.runDirectory, PROCESSES_DIRECTORY);
  await rm(records, { recursive: true });
  await mkdir(records);
  await writeFile(join(records, String(runnerPid)), "");
  const scan = (isAlive: (pid: number) => boolean) =>
    findOrphanedLiveRuns({ projectDirectory: run.projectDirectory, isAlive });
  expect(await scan(() => true)).toEqual([]);
  expect((await scan(() => false)).map((entry) => entry.runId)).toEqual([
    run.runId,
  ]);
});

test("another host's run is never finished while it may be live, then recovered with the reason", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory, { host: "container-a" });
  const isAlive = vi.fn(() => false);
  const ledger = (await stat(join(run.runDirectory, "live-run.json"))).mtimeMs;
  const at = (now: number) => ({
    cwd,
    host: "laptop",
    isAlive,
    now: () => now,
  });
  expect(
    await recoverOrphanedLiveRuns(
      at(ledger + FOREIGN_HOST_ORPHAN_AGE_MS - 60_000),
    ),
  ).toEqual({ recovered: [], failed: [] });
  expect(await readdir(run.runDirectory)).not.toContain("findings.json");
  const result = await recoverOrphanedLiveRuns(
    at(ledger + FOREIGN_HOST_ORPHAN_AGE_MS + 60_000),
  );
  expect(result.recovered).toEqual([
    expect.objectContaining({
      runId: run.runId,
      reason: "other-host-idle",
      host: "container-a",
    }),
  ]);
  expect(recoveryLines(result).out[0]).toContain(
    "left unfinished by a test run on another host (container-a) with no activity for 6 hours: ",
  );
  // Another host's pids are never looked up here.
  expect(isAlive).not.toHaveBeenCalled();
});

test("a worker rejoining during finalize keeps its record", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory);
  let release: () => void = () => undefined;
  let held: () => void = () => undefined;
  const holding = new Promise<void>((resolve) => (held = resolve));
  const lock = withFileLock(
    join(cwd, ".idiom", ".live-finalize.lock"),
    { waitMs: 1_000, staleMs: 120_000 },
    () => {
      held();
      return new Promise<void>((resolve) => (release = resolve));
    },
  );
  await holding;
  const finalizing = finalizeRun(run);
  // Finalize removes `.pending` after its record snapshot, then waits on
  // the held lock.
  while ((await readdir(run.runDirectory)).includes(".pending"))
    await new Promise((resolve) => setTimeout(resolve, 5));
  const rejoiner = workerPid + 1;
  await joinSession({ runnerPid, workerPid: rejoiner, cwd, directory });
  release();
  await lock;
  await finalizing;
  expect(
    (await readRunProcesses(run)).map((entry) => entry.record?.pid).sort(),
  ).toEqual([runnerPid, rejoiner]);
  expect(
    (
      await findOrphanedLiveRuns({
        projectDirectory: run.projectDirectory,
        isAlive: () => false,
      })
    ).map((entry) => entry.runId),
  ).toEqual([run.runId]);
});

test("a scan during finalize leaves the run alone", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory);
  let release: () => void = () => undefined;
  let held: () => void = () => undefined;
  const holding = new Promise<void>((resolve) => (held = resolve));
  const lock = withFileLock(
    join(cwd, ".idiom", ".live-finalize.lock"),
    { waitMs: 1_000, staleMs: 120_000 },
    () => {
      held();
      return new Promise<void>((resolve) => (release = resolve));
    },
  );
  await holding;
  const finalizing = finalizeRun(run);
  try {
    while ((await readdir(run.runDirectory)).includes(".pending"))
      await new Promise((resolve) => setTimeout(resolve, 5));
    // The run lock beats, so a finalize slower than its stale bound keeps it.
    expect(
      JSON.parse(
        await readFile(join(run.runDirectory, ".live-run.lock"), "utf8"),
      ),
    ).toMatchObject({ heartbeatMs: RUN_LOCK_HEARTBEAT_MS });
    expect(RUN_LOCK_STALE_MS).toBeGreaterThanOrEqual(5 * RUN_LOCK_HEARTBEAT_MS);
    // The runner and every worker are dead; only the finalizer is alive.
    const scan = { cwd, isAlive: (pid: number) => pid === process.pid };
    expect(
      await findOrphanedLiveRuns({
        ...scan,
        projectDirectory: run.projectDirectory,
      }),
    ).toEqual([]);
    expect(await recoverOrphanedLiveRuns(scan)).toEqual({
      recovered: [],
      failed: [],
    });
  } finally {
    release();
    await lock;
    await finalizing;
  }
  const left = await readdir(run.runDirectory);
  expect(left).toContain("findings.json");
  expect(left).not.toContain(PROCESSES_DIRECTORY);
  expect(
    await findOrphanedLiveRuns({
      projectDirectory: run.projectDirectory,
      isAlive: () => false,
    }),
  ).toEqual([]);
});

test("recovery leaves a run another finalizer finished while it waited for the run lock", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory);
  let release: () => void = () => undefined;
  let held: () => void = () => undefined;
  const holding = new Promise<void>((resolve) => (held = resolve));
  // The exit-time finalizer, holding the run lock before it recorded itself.
  const lock = withFileLock(
    join(run.runDirectory, ".live-run.lock"),
    { waitMs: 1_000, staleMs: 120_000 },
    () => {
      held();
      return new Promise<void>((resolve) => (release = resolve));
    },
  );
  await holding;
  const recovering = recoverOrphanedLiveRuns({ cwd, isAlive: () => false });
  try {
    while (
      !(await readRunProcesses(run).catch(() => [])).some(
        (entry) => entry.record?.pid === process.pid,
      )
    )
      await new Promise((resolve) => setTimeout(resolve, 5));
    // It finishes: findings written, the records it saw removed.
    await writeFile(join(run.runDirectory, "findings.json"), "sentinel");
    for (const entry of await readRunProcesses(run))
      if (entry.record?.pid !== process.pid)
        await rm(join(run.runDirectory, PROCESSES_DIRECTORY, entry.name));
  } finally {
    release();
    await lock;
  }
  const result = await recovering;
  expect(result).toEqual({ recovered: [], failed: [] });
  expect(recoveryLines(result)).toEqual({ out: [], err: [] });
  expect(await readFile(join(run.runDirectory, "findings.json"), "utf8")).toBe(
    "sentinel",
  );
  const left = await readdir(run.runDirectory);
  expect(left).not.toContain("report.html");
  expect(left).not.toContain(PROCESSES_DIRECTORY);
});

test("a recovered run that judged nothing still gets its reports", async () => {
  const { cwd } = await setup();
  const exited = spawnSync(process.execPath, ["-e", ""]).pid as number;
  const plain = await openRun({ cwd, pid: exited });
  await finalizeRun(plain);
  expect(await readdir(plain.runDirectory)).not.toContain("report.html");
  const run = await openRun({ cwd, pid: exited });
  const result = await recoverOrphanedLiveRuns({ cwd });
  expect(result.recovered).toEqual([
    expect.objectContaining({
      runId: run.runId,
      reportPath: join(run.runDirectory, "report.html"),
    }),
  ]);
  expect(await readdir(run.runDirectory)).toEqual(
    expect.arrayContaining(["report.html", "report.md"]),
  );
});

test("a process's start token is stable, whatever the time zone; an exited process has none", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
  const zone = process.env.TZ;
  try {
    const pid = child.pid as number;
    const first = await processStartToken(pid);
    if (process.platform !== "win32") expect(first).toBeDefined();
    process.env.TZ = "Asia/Tokyo";
    expect(await processStartToken(pid)).toBe(first);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
    child.kill();
  }
  const exited = spawnSync(process.execPath, ["-e", ""]).pid as number;
  expect(await processStartToken(exited)).toBeUndefined();
});

test("a run whose finalize was killed before its reports is recovered", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory);
  await finalizeRun(run);
  // A finalized run is no candidate even with every pid dead.
  const projectDirectory = run.projectDirectory;
  expect(
    await findOrphanedLiveRuns({ projectDirectory, isAlive: () => false }),
  ).toEqual([]);
  // Killed after findings.json, before the report and the record removal.
  await rm(join(run.runDirectory, "report.html"));
  await recordRunProcesses(run, [runnerPid]);
  expect(
    (
      await findOrphanedLiveRuns({ projectDirectory, isAlive: () => false })
    ).map((entry) => entry.runId),
  ).toEqual([run.runId]);
  await recoverOrphanedLiveRuns({ projectDirectory, isAlive: () => false });
  expect(await readdir(run.runDirectory)).toContain("report.html");
});

test("a run from before process records is recovered once a day old", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory);
  await rm(join(run.runDirectory, PROCESSES_DIRECTORY), { recursive: true });
  const opened = Date.now();
  const scan = (now: number) =>
    findOrphanedLiveRuns({
      projectDirectory: run.projectDirectory,
      now: () => now,
    });
  expect(await scan(opened + 60_000)).toEqual([]);
  expect(
    (await scan(opened + LEGACY_ORPHAN_AGE_MS + 60_000)).map(
      (entry) => entry.runId,
    ),
  ).toEqual([run.runId]);
});

test("a run that cannot be finalized is reported beside the ones that can", async () => {
  const { cwd, directory } = await setup();
  const good = await orphan(cwd, directory);
  const session = (offset: number) =>
    joinSession({ runnerPid: runnerPid + offset, workerPid, cwd, directory });
  const { run: unreadable } = await session(1);
  await writeFile(join(unreadable.runDirectory, "live-run.json"), "{ not json");
  await expect(finalizeRun(unreadable)).rejects.toBeInstanceOf(
    LiveLedgerUnreadable,
  );
  expect(
    (await readRunProcesses(unreadable)).some(
      (entry) => entry.record?.pid === process.pid,
    ),
  ).toBe(false);
  // A readable run whose report cannot be written: a retry may finish it.
  const { run: blocked } = await session(2);
  await mkdir(join(blocked.runDirectory, "report.html", "x"), {
    recursive: true,
  });
  const scan = { cwd, isAlive: (pid: number) => pid === process.pid };
  const result = await recoverOrphanedLiveRuns(scan);
  expect(result.recovered.map((entry) => entry.runId)).toEqual([good.runId]);
  expect(result.failed).toEqual([
    expect.objectContaining({
      runId: unreadable.runId,
      ledgerUnreadable: true,
    }),
    expect.not.objectContaining({ ledgerUnreadable: true }),
  ]);
  const [unreadableLine, blockedLine] = recoveryLines(result).err;
  expect(unreadableLine).toMatch(
    new RegExp(
      `^idiom: could not recover run ${unreadable.runId}: .*; delete \\.idiom/reports/${unreadable.runId} to dismiss it$`,
    ),
  );
  expect(blockedLine).toMatch(
    new RegExp(
      `^idiom: could not recover run ${blocked.runId}: .*; Idiom retries it the next time tests start or idiom doctor or idiom report runs$`,
    ),
  );
  expect(blockedLine).not.toContain("delete");
  // A failed finalizer in this process must not hide either run on retry.
  expect((await recoverOrphanedLiveRuns(scan)).failed).toEqual(result.failed);
  expect(
    recoveryLines({ recovered: [], failed: [{ step: "lock", message: "m" }] })
      .err,
  ).toEqual([
    "idiom: could not recover unfinished runs (waiting for the recovery lock): m",
  ]);
});

test("the start hook never waits on recovery and never throws", async () => {
  const errors: string[] = [];
  const launches: unknown[] = [];
  const base = {
    cwd: "/project",
    bundle: "/bundle.js",
    writeError: (line: string) => errors.push(line),
  };
  let resolveScan: (orphans: unknown[]) => void = () => undefined;
  startOrphanRecovery({
    ...base,
    scan: () => new Promise((resolve) => (resolveScan = resolve)),
    launch: (target) => launches.push(target),
  });
  expect(launches).toEqual([]);
  resolveScan([{}]);
  await new Promise((resolve) => setImmediate(resolve));
  expect(launches).toEqual([{ cwd: "/project", bundle: "/bundle.js" }]);

  startOrphanRecovery({
    ...base,
    scan: async () => [],
    launch: (target) => launches.push(target),
  });
  startOrphanRecovery({
    ...base,
    scan: async () => {
      throw new Error("scan broke");
    },
  });
  startOrphanRecovery({
    ...base,
    scan: async () => [{}],
    launch: () => {
      throw new Error("spawn broke");
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(launches).toHaveLength(1);
  expect(errors).toEqual([
    "idiom: could not recover unfinished runs: scan broke",
    "idiom: could not recover unfinished runs: spawn broke",
  ]);
});

const foreignLock = JSON.stringify({
  token: "other",
  pid: 4242,
  hostname: "elsewhere",
  startedAt: new Date().toISOString(),
});

async function orphans(cwd: string, directory: string, count: number) {
  const runs = [];
  for (let offset = 0; offset < count; offset += 1)
    runs.push(
      (
        await joinSession({
          runnerPid: runnerPid + 10 + offset,
          workerPid,
          cwd,
          directory,
        })
      ).run,
    );
  return runs;
}

test("a recovery that finalizes several slow runs keeps its recovery lock", async () => {
  const { cwd, directory } = await setup();
  const runs = await orphans(cwd, directory, 3);
  const lockPath = join(cwd, ".idiom", ".live-recover.lock");
  let clock = Date.now();
  const beats: Array<() => Promise<void>> = [];
  const result = await recoverOrphanedLiveRuns({
    cwd,
    isAlive: () => false,
    lock: {
      now: () => clock,
      schedule: (beat) => {
        beats.push(beat);
        return () => {};
      },
    },
    finalize: async () => {
      expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({
        heartbeatMs: RUN_LOCK_HEARTBEAT_MS,
      });
      // Each finalize outlasts the finalize lock's bound; three outlast the
      // recovery lock's 300 s. The heartbeat keeps it.
      clock += 200_000;
      await (beats[0] as () => Promise<void>)();
      await expect(
        withFileLock(
          lockPath,
          { waitMs: 0, staleMs: 300_000, pollMs: 1, now: () => clock },
          async () => undefined,
        ),
      ).rejects.toThrow(/holds/);
      return {
        runDirectory: "",
        findingsPath: "",
        findingCount: 0,
        unfinished: [],
      };
    },
  });
  expect(result.failed).toEqual([]);
  expect(result.recovered.map((entry) => entry.runId).sort()).toEqual(
    runs.map((run) => run.runId).sort(),
  );
});

test("a recoverer that loses its lock stops before the next run", async () => {
  const { cwd, directory } = await setup();
  await orphans(cwd, directory, 2);
  const lockPath = join(cwd, ".idiom", ".live-recover.lock");
  const finalize = vi.fn(async () => {
    await writeFile(lockPath, foreignLock);
    return {
      runDirectory: "",
      findingsPath: "",
      findingCount: 0,
      unfinished: [],
    };
  });
  const result = await recoverOrphanedLiveRuns({
    cwd,
    isAlive: () => false,
    finalize,
  });
  expect(finalize).toHaveBeenCalledTimes(1);
  expect(result.recovered).toHaveLength(1);
  expect(result.failed).toEqual([
    {
      step: "recovery",
      message: expect.stringMatching(/was taken over by pid 4242/),
    },
  ]);
  expect(await readFile(lockPath, "utf8")).toBe(foreignLock);
});

test("a finalize that loses .live-run.lock stops before any further write", async () => {
  // Taken over at the start: the ledger rewrite is the first guarded write.
  const first = await setup();
  const early = await orphan(first.cwd, first.directory);
  const ledgerPath = join(early.runDirectory, "live-run.json");
  const ledger = await readFile(ledgerPath, "utf8");
  const earlyLock = join(early.runDirectory, ".live-run.lock");
  await expect(
    finalizeRun(early, {
      runLock: {
        schedule: () => {
          writeFileSync(earlyLock, foreignLock);
          return () => {};
        },
      },
    }),
  ).rejects.toThrow(/live-run\.lock was taken over/);
  expect(await readFile(ledgerPath, "utf8")).toBe(ledger);
  expect(await readdir(early.runDirectory)).not.toContain("findings.json");
  expect(await readFile(earlyLock, "utf8")).toBe(foreignLock);
  // Taken over mid-finalize, after the ledger step: no findings or reports.
  const second = await setup();
  const late = await orphan(second.cwd, second.directory);
  const lateLock = join(late.runDirectory, ".live-run.lock");
  await expect(
    finalizeRun(late, {
      finalizeLock: {
        schedule: () => {
          writeFileSync(lateLock, foreignLock);
          return () => {};
        },
      },
    }),
  ).rejects.toThrow(/live-run\.lock was taken over/);
  const files = await readdir(late.runDirectory);
  expect(files).not.toContain("findings.json");
  expect(files.filter((name) => name.endsWith(".html"))).toEqual([]);
  expect(await readFile(lateLock, "utf8")).toBe(foreignLock);
});

test("a finalize that loses .live-finalize.lock writes no findings", async () => {
  const { cwd, directory } = await setup();
  const run = await orphan(cwd, directory);
  const lockPath = join(cwd, ".idiom", ".live-finalize.lock");
  await expect(
    finalizeRun(run, {
      finalizeLock: {
        schedule: (_beat, ms) => {
          expect(ms).toBe(RUN_LOCK_HEARTBEAT_MS);
          // Taken over before the first guarded write.
          writeFileSync(lockPath, foreignLock);
          return () => {};
        },
      },
    }),
  ).rejects.toThrow(/live-finalize\.lock was taken over/);
  expect(await readdir(run.runDirectory)).not.toContain("findings.json");
  expect(
    (
      await findOrphanedLiveRuns({
        projectDirectory: run.projectDirectory,
        isAlive: () => false,
      })
    ).map((entry) => entry.runId),
  ).toEqual([run.runId]);
});
