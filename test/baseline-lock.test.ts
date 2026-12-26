import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { type HeldLock, LockLost, withFileLock } from "../src/baseline/lock.js";
import { hostIdentity } from "../src/process-identity.js";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "idiom-lock-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const fast = { waitMs: 5_000, staleMs: 60_000, pollMs: 5 };

test("two holders of one lock never overlap", async () => {
  const path = join(directory, "a.lock");
  const events: string[] = [];
  const hold = (name: string) =>
    withFileLock(path, fast, async () => {
      events.push(`enter ${name}`);
      await new Promise((done) => setTimeout(done, 30));
      events.push(`exit ${name}`);
    });
  await Promise.all([hold("one"), hold("two")]);
  expect(events).toHaveLength(4);
  for (let index = 0; index < 4; index += 2) {
    const name = events[index]?.split(" ")[1];
    expect(events[index + 1]).toBe(`exit ${name}`);
  }
  await expect(readFile(path)).rejects.toThrow();
});

test("a lock held by a dead process on this host is taken over", async () => {
  const path = join(directory, "a.lock");
  await writeFile(
    path,
    JSON.stringify({
      token: "dead",
      pid: 999_999,
      hostname: hostname(),
      host: hostIdentity(),
      startedAt: new Date().toISOString(),
    }),
  );
  const result = await withFileLock(
    path,
    { ...fast, waitMs: 0, isAlive: () => false },
    async () => {
      expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
        hostname: hostname(),
        host: hostIdentity(),
      });
      return "ran";
    },
  );
  expect(result).toBe("ran");
});

test("a holder from another pid namespace on this hostname is alive until the stale limit", async () => {
  const path = join(directory, "a.lock");
  const started = Date.now();
  await writeFile(
    path,
    JSON.stringify({
      token: "container",
      pid: 999_999,
      hostname: hostname(),
      host: `${hostname()}/pid:[1]`,
      startedAt: new Date(started).toISOString(),
    }),
  );
  const options = {
    ...fast,
    waitMs: 0,
    host: `${hostname()}/pid:[2]`,
    isAlive: () => false,
  };
  await expect(
    withFileLock(path, { ...options, now: () => started }, async () => "ran"),
  ).rejects.toThrow("holds");
  expect(
    await withFileLock(
      path,
      { ...options, now: () => started + fast.staleMs + 1 },
      async () => "ran",
    ),
  ).toBe("ran");
});

test.each([undefined, 42])(
  "a holder without a valid host identity (%s) is checked by hostname",
  async (host) => {
    const path = join(directory, "a.lock");
    await writeFile(
      path,
      JSON.stringify({
        token: "legacy",
        pid: 999_999,
        hostname: hostname(),
        host,
        startedAt: new Date().toISOString(),
      }),
    );
    const options = { ...fast, waitMs: 0, isAlive: () => false };
    await expect(
      withFileLock(
        path,
        { ...options, host: `${hostname()}/pid:[2]` },
        async () => "ran",
      ),
    ).rejects.toThrow("holds");
    expect(
      await withFileLock(
        path,
        { ...options, host: hostname() },
        async () => "ran",
      ),
    ).toBe("ran");
  },
);

test("a live holder past the wait fails loudly, naming it", async () => {
  const path = join(directory, "advance.lock");
  await writeFile(
    path,
    JSON.stringify({
      token: "live",
      pid: 4242,
      hostname: "build-host",
      startedAt: new Date().toISOString(),
      description: "target refs/remotes/origin/main",
    }),
  );
  await expect(
    withFileLock(
      path,
      {
        ...fast,
        waitMs: 20,
        holderLabel: "another baseline advance",
      },
      async () => "ran",
    ),
  ).rejects.toThrow(
    /another baseline advance holds .*advance\.lock \(pid 4242 on build-host, target refs\/remotes\/origin\/main, since .*\); waited 20 ms/,
  );
});

test("a holder older than the stale limit is taken over even when alive", async () => {
  const path = join(directory, "a.lock");
  await writeFile(
    path,
    JSON.stringify({
      token: "old",
      pid: process.pid,
      hostname: hostname(),
      startedAt: new Date(Date.now() - 10_000).toISOString(),
    }),
  );
  expect(
    await withFileLock(
      path,
      { ...fast, waitMs: 0, staleMs: 1_000 },
      async () => "ran",
    ),
  ).toBe("ran");
});

test("release leaves a lock whose token changed (it was taken over)", async () => {
  const path = join(directory, "a.lock");
  const other = JSON.stringify({
    token: "someone-else",
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
  });
  await withFileLock(path, fast, async () => {
    await writeFile(path, other);
  });
  expect(await readFile(path, "utf8")).toBe(other);
});

/** A lock held open by `work` until `release` is called, with its beat captured. */
function holdBeating(
  path: string,
  options: {
    now: () => number;
    staleMs: number;
    heartbeatMs: number;
    onLost?: (holder: string) => void;
  },
) {
  let beat: (() => Promise<void>) | undefined;
  let held: HeldLock | undefined;
  let release: () => void = () => {};
  let cancelled = false;
  let done: Promise<void> | undefined;
  const entered = new Promise<void>((ready) => {
    done = withFileLock(
      path,
      {
        ...fast,
        ...options,
        schedule: (run) => {
          beat = run;
          return () => {
            cancelled = true;
          };
        },
      },
      (lock) => {
        held = lock;
        ready();
        return new Promise<void>((done) => {
          release = done;
        });
      },
    );
  });
  return {
    entered,
    held: () => held as HeldLock,
    beat: () => (beat as () => Promise<void>)(),
    release: () => release(),
    /** Settles once release has removed the file. */
    done: () => done as Promise<void>,
    cancelled: () => cancelled,
  };
}

test("a beating holder keeps its lock past staleMs; a silent one loses it", async () => {
  const path = join(directory, "a.lock");
  let clock = Date.now();
  const now = () => clock;
  const holder = holdBeating(path, { now, staleMs: 1_000, heartbeatMs: 100 });
  await holder.entered;
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
    heartbeatMs: 100,
  });
  const contend = () =>
    withFileLock(path, { ...fast, now, staleMs: 1_000, waitMs: 0 }, async () =>
      JSON.parse(await readFile(path, "utf8")),
    );
  for (let step = 0; step < 30; step += 1) {
    clock += 100;
    await holder.beat();
  }
  await expect(contend()).rejects.toThrow(/holds/);
  clock += 1_001;
  const taken = await contend();
  expect(taken.heartbeatMs).toBeUndefined();
  // A beat after the takeover leaves the new holder's file alone.
  await writeFile(path, '{"token":"new"}');
  await holder.beat();
  expect(await readFile(path, "utf8")).toBe('{"token":"new"}');
  expect(holder.cancelled()).toBe(true);
  holder.release();
});

test("an unverifiable holder is taken over once its heartbeat is older than unverifiedStaleMs", async () => {
  const path = join(directory, "a.lock");
  const write = async (extra: object, ageMs: number) => {
    await writeFile(
      path,
      JSON.stringify({
        token: "other",
        pid: 4242,
        hostname: "elsewhere",
        host: "elsewhere/pid:[other]",
        startedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
        ...extra,
      }),
    );
    const at = new Date(Date.now() - ageMs);
    await utimes(path, at, at);
  };
  const takeovers: string[] = [];
  const attempt = () =>
    withFileLock(
      path,
      {
        ...fast,
        waitMs: 0,
        staleMs: Number.MAX_SAFE_INTEGER,
        unverifiedStaleMs: 10 * 60_000,
        onTakeover: (holder, reason) => takeovers.push(`${reason}: ${holder}`),
      },
      async () => "ran",
    );
  // Fresh heartbeat: kept.
  await write({ heartbeatMs: 30_000 }, 1_000);
  await expect(attempt()).rejects.toThrow(/holds/);
  // No heartbeat recorded (an older version): kept however old.
  await write({}, 60 * 60_000);
  await expect(attempt()).rejects.toThrow(/holds/);
  expect(takeovers).toEqual([]);
  // Heartbeat silent past the bound: taken over, once, naming the holder.
  await write({ heartbeatMs: 30_000 }, 11 * 60_000);
  await expect(attempt()).resolves.toBe("ran");
  expect(takeovers).toHaveLength(1);
  expect(takeovers[0]).toMatch(/^silent: pid 4242 on elsewhere/);
});

test("a provably live beating holder is never aged out; a malformed lock is, by unverifiedStaleMs", async () => {
  const path = join(directory, "a.lock");
  const old = new Date(Date.now() - 60 * 60_000);
  await writeFile(
    path,
    JSON.stringify({
      token: "live",
      pid: process.pid,
      hostname: hostname(),
      host: hostIdentity(),
      startedAt: old.toISOString(),
      heartbeatMs: 30_000,
    }),
  );
  await utimes(path, old, old);
  const options = {
    ...fast,
    waitMs: 0,
    staleMs: Number.MAX_SAFE_INTEGER,
    unverifiedStaleMs: 10 * 60_000,
    isAlive: () => true,
  };
  await expect(withFileLock(path, options, async () => "ran")).rejects.toThrow(
    /holds/,
  );
  await writeFile(path, "{not json");
  await utimes(path, old, old);
  await expect(withFileLock(path, options, async () => "ran")).resolves.toBe(
    "ran",
  );
});

const foreignHolder = JSON.stringify({
  token: "other",
  pid: 4242,
  hostname: "elsewhere",
  startedAt: new Date().toISOString(),
});

test("a beat that finds a foreign token reports the loss once and aborts the holder's signal", async () => {
  const path = join(directory, "a.lock");
  const lost: string[] = [];
  const holder = holdBeating(path, {
    now: Date.now,
    staleMs: 1_000,
    heartbeatMs: 100,
    onLost: (by) => lost.push(by),
  });
  await holder.entered;
  await writeFile(path, foreignHolder);
  await holder.beat();
  await holder.beat();
  expect(lost).toHaveLength(1);
  expect(lost[0]).toMatch(/^pid 4242 on elsewhere/);
  expect(holder.held().signal.aborted).toBe(true);
  expect(holder.held().signal.reason).toBeInstanceOf(LockLost);
  expect(holder.cancelled()).toBe(true);
  expect(await readFile(path, "utf8")).toBe(foreignHolder);
  holder.release();
});

test("a removed lock file is a loss", async () => {
  const path = join(directory, "a.lock");
  const lost: string[] = [];
  const holder = holdBeating(path, {
    now: Date.now,
    staleMs: 1_000,
    heartbeatMs: 100,
    onLost: (by) => lost.push(by),
  });
  await holder.entered;
  await rm(path);
  await holder.beat();
  expect(lost).toEqual([expect.stringMatching(/removed/)]);
  holder.release();
});

test("a beat in flight at release, or landing after it, never reports a loss", async () => {
  const path = join(directory, "a.lock");
  const lost: string[] = [];
  const holder = holdBeating(path, {
    now: Date.now,
    staleMs: 1_000,
    heartbeatMs: 100,
    onLost: (by) => lost.push(by),
  });
  await holder.entered;
  holder.release();
  // Started before release's finally runs: its read may land after the rm
  // and see no file. The released flag, set first, keeps it quiet either way.
  const inFlight = holder.beat();
  await holder.done();
  await inFlight;
  await expect(readFile(path, "utf8")).rejects.toThrow(/ENOENT/);
  await holder.beat();
  expect(lost).toEqual([]);
  expect(holder.held().signal.aborted).toBe(false);
});

test("assertHeld resolves while held and throws LockLost once taken, without a heartbeat", async () => {
  const path = join(directory, "a.lock");
  const lost: string[] = [];
  await withFileLock(
    path,
    { ...fast, onLost: (by) => lost.push(by) },
    async (held) => {
      await held.assertHeld();
      await writeFile(path, foreignHolder);
      await expect(held.assertHeld()).rejects.toBeInstanceOf(LockLost);
      await expect(held.assertHeld()).rejects.toThrow(
        /a\.lock was taken over by pid 4242/,
      );
      expect(held.signal.aborted).toBe(true);
    },
  );
  expect(lost).toHaveLength(1);
  expect(await readFile(path, "utf8")).toBe(foreignHolder);
});

test("a waiter reads the live holder's data, and a throw abandons the wait", async () => {
  const path = join(directory, "a.lock");
  let ran = false;
  await withFileLock(path, { ...fast, data: { commit: "abc" } }, async () => {
    const before = await readFile(path, "utf8");
    const { token } = JSON.parse(before);
    await expect(
      withFileLock(
        path,
        {
          ...fast,
          waitMs: 0,
          whileWaiting: (holder) => {
            expect(holder).toMatchObject({
              token,
              pid: process.pid,
              data: { commit: "abc" },
            });
            throw new Error("nothing left to do");
          },
        },
        async () => {
          ran = true;
        },
      ),
    ).rejects.toThrow("nothing left to do");
    expect(await readFile(path, "utf8")).toBe(before);
  });
  expect(ran).toBe(false);
});

test("whileWaiting is not called for a malformed lock file", async () => {
  const path = join(directory, "a.lock");
  await writeFile(path, "{not json");
  let calls = 0;
  await expect(
    withFileLock(
      path,
      {
        ...fast,
        waitMs: 20,
        whileWaiting: () => {
          calls += 1;
        },
      },
      async () => "ran",
    ),
  ).rejects.toThrow(/an unreadable holder\); waited 20 ms/);
  expect(calls).toBe(0);
});

test("update replaces the data under the same token, and never a new holder's file", async () => {
  const path = join(directory, "a.lock");
  await withFileLock(path, { ...fast, data: 1 }, async (held) => {
    const before = JSON.parse(await readFile(path, "utf8"));
    await held.update(2);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      ...before,
      data: 2,
    });
  });
  expect(await readdir(directory)).toEqual([]);
  await withFileLock(path, fast, async (held) => {
    await writeFile(path, foreignHolder);
    await expect(held.update(3)).rejects.toBeInstanceOf(LockLost);
  });
  expect(await readFile(path, "utf8")).toBe(foreignHolder);
});
