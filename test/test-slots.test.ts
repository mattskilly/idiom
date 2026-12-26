import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { removeTempDirectory } from "./support/temp-directory.js";
import {
  acquireSlot,
  claimWaitNotice,
  clearWaitNotice,
  readSlots,
  reclaimSlots,
  runForks,
  type SlotProbe,
  slotBudget,
  slotDirectory,
  type WaitSummary,
  waitingLine,
} from "./support/test-slots.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "idiom-test-slots-"));
});
afterEach(async () => {
  await removeTempDirectory(dir);
});

const tick = () => new Promise<void>((done) => setImmediate(done));

function probeFor(dead: Set<number>, tokens: Record<number, string> = {}) {
  return {
    isAlive: (pid: number) => !dead.has(pid),
    startToken: async (pid: number) => tokens[pid],
    sameStart: (recorded, current) =>
      !recorded || !current
        ? "unknown"
        : recorded === current
          ? "same"
          : "different",
  } satisfies SlotProbe;
}

async function hold(
  name: string,
  record: {
    token?: string;
    pid: number;
    run: number;
    at?: number;
    startToken?: string;
  },
) {
  await writeFile(
    join(dir, name),
    JSON.stringify({ token: "old", at: Date.now(), ...record }),
  );
}

const slotFiles = async () =>
  (await readdir(dir)).filter((name) => name.startsWith("slot-")).sort();

test("two suites share one budget: never more holders than slots, all finish", async () => {
  const budget = 3;
  const files = 8;
  const probe = probeFor(new Set());
  let held = 0;
  let peak = 0;
  const waits: WaitSummary[] = [];
  // Holders keep their slot until the budget is full and every other file has
  // been refused once, so reaching the budget does not race ticks against I/O.
  let opened = false;
  const barrier = async () => {
    while (!opened) {
      if (held === budget && waits.length === files - budget) opened = true;
      else await tick();
    }
  };
  const file = async (run: number, pid: number) => {
    const slot = await acquireSlot({
      dir,
      budget,
      holder: { pid, run },
      probe,
      sleep: tick,
      onWait: (summary) => waits.push(summary),
    });
    held++;
    peak = Math.max(peak, held);
    expect(held).toBeLessThanOrEqual(budget);
    await barrier();
    held--;
    slot.release();
  };
  await Promise.all([
    ...[1, 2, 3, 4].map((n) => file(100, 1000 + n)),
    ...[1, 2, 3, 4].map((n) => file(200, 2000 + n)),
  ]);
  expect(peak).toBe(budget);
  expect(await slotFiles()).toEqual([]);
  expect(waits).toHaveLength(files - budget);
  for (const summary of waits) {
    expect(summary.held).toBeLessThanOrEqual(budget);
    expect(summary.otherRuns).toBeLessThanOrEqual(1);
  }
});

describe("reclaim by process identity", () => {
  const take = (probe: SlotProbe, now = Date.now) =>
    acquireSlot({
      dir,
      budget: 1,
      holder: { pid: 9, run: 90 },
      probe,
      now,
      sleep: tick,
    });

  test.each([
    ["the holder's fork is dead", { pid: 1, run: 10 }, new Set([1])],
    ["the holder's run is dead", { pid: 1, run: 10 }, new Set([10])],
  ])("takes a slot when %s", async (_why, record, dead) => {
    await hold("slot-0", record);
    const slot = await take(probeFor(dead));
    slot.release();
    expect(await slotFiles()).toEqual([]);
  });

  test("an old record whose pid now names another process is taken; same or unknown is not", async () => {
    const old = Date.now() - 20 * 60_000;
    await hold("slot-0", { pid: 1, run: 10, at: old, startToken: "a" });
    (await take(probeFor(new Set(), { 1: "b" }))).release();

    for (const tokens of [{ 1: "a" }, {}]) {
      await hold("slot-0", { pid: 1, run: 10, at: old, startToken: "a" });
      let settled = false;
      const pending = take(probeFor(new Set(), tokens)).then((slot) => {
        settled = true;
        return slot;
      });
      for (let i = 0; i < 20; i++) await tick();
      expect(settled).toBe(false);
      await rm(join(dir, "slot-0"));
      (await pending).release();
    }
  });

  test("a reclaim with a stale read leaves a slot another waiter already refilled", async () => {
    await hold("slot-0", { pid: 1, run: 10 });
    const stale = await readSlots(dir, 1);
    await hold("slot-0", { token: "fresh", pid: 7, run: 70 });
    await reclaimSlots(dir, stale, probeFor(new Set([1])));
    expect(JSON.parse(await readFile(join(dir, "slot-0"), "utf8")).token).toBe(
      "fresh",
    );
  });
});

test("release removes only its own slot and is idempotent", async () => {
  const slot = await acquireSlot({
    dir,
    budget: 1,
    holder: { pid: 1, run: 10 },
    probe: probeFor(new Set()),
  });
  await hold("slot-0", { token: "someone-else", pid: 2, run: 20 });
  slot.release();
  expect(await slotFiles()).toEqual(["slot-0"]);
  slot.release();
  expect(await slotFiles()).toEqual(["slot-0"]);
});

test("a waiting run says so once, with who holds the slots", async () => {
  await hold("slot-0", { pid: 1, run: 10 });
  await hold("slot-1", { pid: 2, run: 20 });
  await hold("slot-2", { pid: 3, run: 90 });
  const waits: WaitSummary[] = [];
  let polls = 0;
  const pending = acquireSlot({
    dir,
    budget: 3,
    holder: { pid: 4, run: 90 },
    probe: probeFor(new Set()),
    sleep: async () => {
      polls++;
      await tick();
    },
    onWait: (summary) => waits.push(summary),
  });
  while (polls < 3) await tick();
  expect(waits).toEqual([
    { budget: 3, held: 3, heldByOthers: 2, otherRuns: 2 },
  ]);
  const line = waitingLine(waits[0] as WaitSummary);
  expect(line).not.toContain("\n");
  expect(line).toContain("3 of 3 held, 2 by 2 other runs");
  expect(line).toContain("IDIOM_TEST_SLOTS");
  await rm(join(dir, "slot-2"));
  (await pending).release();

  expect(claimWaitNotice(dir, 90)).toBe(true);
  expect(claimWaitNotice(dir, 90)).toBe(false);
  expect(claimWaitNotice(dir, 91)).toBe(true);
  clearWaitNotice(dir, 90);
  expect(claimWaitNotice(dir, 90)).toBe(true);
});

test("IDIOM_TEST_SLOTS sets the budget, 0 turns sharing off", () => {
  expect(slotBudget({}, 11)).toBe(10);
  expect(slotBudget({ IDIOM_TEST_SLOTS: "" }, 1)).toBe(1);
  expect(slotBudget({ IDIOM_TEST_SLOTS: "4" }, 11)).toBe(4);
  expect(slotBudget({ IDIOM_TEST_SLOTS: "0" }, 11)).toBe(0);
  for (const bad of ["-1", "1.5", "x"])
    expect(() => slotBudget({ IDIOM_TEST_SLOTS: bad }, 11)).toThrow(
      "IDIOM_TEST_SLOTS must be a whole number",
    );
  expect(runForks(6, 0)).toBe(6);
  expect(runForks(6, 4)).toBe(4);
  expect(runForks(6, 10)).toBe(6);
  expect(slotDirectory({ IDIOM_TEST_SLOTS_DIR: "/x/y" })).toBe("/x/y");
  expect(slotDirectory({}, "darwin", 501)).toBe("/tmp/idiom-test-slots-501");
});
