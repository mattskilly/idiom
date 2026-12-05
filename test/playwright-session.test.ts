import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { initProject } from "../src/commands/init.js";
import {
  joinSession,
  leaveSession,
  REJOIN_WINDOW_MS,
} from "../src/playwright/session.js";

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
  const runs = await Promise.all([1, 2, 3].map(() => joinSession(session)));
  expect(new Set(runs.map((run) => run.runId)).size).toBe(1);
  expect(await liveRuns(cwd)).toHaveLength(1);
  // A different runner gets its own run.
  const other = await joinSession({ ...session, runnerPid: 4343 });
  expect(other.runId).not.toBe(runs[0]?.runId);

  expect(await leaveSession(session)).toEqual({ last: false });
  expect(await leaveSession(session)).toEqual({ last: false });
  expect(await leaveSession(session)).toEqual({ last: true });
});

test("a restarted worker rejoins within the window; a stale or missing run is replaced", async () => {
  const { cwd, directory } = await setup();
  let clock = 1_000_000;
  const session = { runnerPid: 7, cwd, directory, now: () => clock };
  const first = await joinSession(session);
  await leaveSession(session);
  clock += REJOIN_WINDOW_MS - 1;
  expect((await joinSession(session)).runId).toBe(first.runId);
  await leaveSession(session);

  // A reused pid long after the run emptied opens a fresh run.
  clock += REJOIN_WINDOW_MS + 1;
  const fresh = await joinSession(session);
  expect(fresh.runId).not.toBe(first.runId);

  // An active session whose run directory is gone is not joined.
  await rm(fresh.runDirectory, { recursive: true, force: true });
  const replaced = await joinSession(session);
  expect(replaced.runId).not.toBe(fresh.runId);

  // An unreadable session file is replaced, not fatal.
  const [file] = (await readdir(directory)).filter((name) =>
    name.endsWith(".json"),
  );
  await writeFile(join(directory, file as string), "{");
  const recovered = await joinSession(session);
  expect(recovered.runId).not.toBe(replaced.runId);
  expect(
    JSON.parse(await readFile(join(directory, file as string), "utf8")).active,
  ).toBe(1);
});
