import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { loadRunRecord } from "../src/capture/run-record.js";
import { appendRulingDecision } from "../src/decisions/log.js";
import { rulingHealth, rulingMissingLines } from "../src/rulings/health.js";
import { appendRuling, renderRulingBlock } from "../src/rulings/law.js";
import type { RulingResolution } from "../src/schemas/ruling.js";
import { askingRun, nameRulings, ruling } from "./ruling-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function checkout(names: number[]): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "idiom-ruling-health-"));
  directories.push(directory);
  await nameRulings(directory, names);
  return directory;
}

const health = (
  directory: string,
  designSource = "# Law\n",
  primary?: string,
) =>
  rulingHealth({
    projectDirectory: directory,
    designFile: "DESIGN.md",
    designSource,
    gitTopology: async () => primary,
  });

const log = (directory: string, resolution: RulingResolution) =>
  appendRulingDecision(directory, {
    at: "2026-08-21T12:00:00.000Z",
    commit: "abc",
    findingId: resolution.id,
    fingerprint: resolution.fingerprint,
    decision: "ruling",
    actor: "human",
    reason: "Because.",
    resolution,
  });

test("a ruling is read from a block or the log, counted once, and the rest are missing", async () => {
  const directory = await checkout([1, 2, 3, 4]);
  await log(directory, ruling(1));
  await log(directory, ruling(2));
  // ruling-9 is recorded but not named: it counts nowhere.
  const design = [ruling(1), ruling(3), ruling(9)].reduce(
    appendRuling,
    "# Law\n",
  );
  const result = await health(directory, design);
  expect(result).toMatchObject({
    named: 4,
    read: 3,
    missing: ["ruling-4"],
    open: [],
    unconfirmed: [],
    fromDesignFile: 2,
    fromDecisionLog: 1,
  });
  expect(rulingMissingLines(result)).toEqual([
    "4 rulings are named in .idiom/ruling-names.json, 3 could be read (design file: DESIGN.md, decision log: 1)",
    "Missing: ruling-4",
  ]);
});

test("an unread name is open while a flow's newest run asks it, and unconfirmed when only an older run does", async () => {
  const directory = await checkout([1, 2, 3]);
  const run = await askingRun(directory, "2026-08-01-a", "booking", [1, 2]);
  expect((await loadRunRecord(run))?.flow).toBe("booking");
  // Booking's newest run dropped ruling-2; a newer run of another flow, which
  // asks nothing, does not close booking's questions.
  await askingRun(directory, "2026-08-02-a", "booking", [1]);
  await askingRun(directory, "2026-08-03-a", "account", []);
  expect(await health(directory)).toMatchObject({
    named: 1,
    open: ["ruling-1"],
    unconfirmed: ["ruling-2"],
    missing: ["ruling-3"],
  });
});

test("unfinished and unreadable runs answer nothing", async () => {
  const directory = await checkout([1, 2]);
  await askingRun(directory, "2026-08-01-a", "booking", [1], "running");
  const corrupt = await askingRun(directory, "2026-08-02-a", "booking", [2]);
  await writeFile(join(corrupt, "unruled-decisions.json"), "{");
  expect((await health(directory)).missing).toEqual(["ruling-1", "ruling-2"]);
});

test("the primary checkout's runs are read from a linked worktree", async () => {
  const primary = await checkout([1]);
  await askingRun(primary, "2026-08-01-a", "booking", [1]);
  const worktree = await checkout([1]);
  expect((await health(worktree, "", primary)).open).toEqual(["ruling-1"]);
});

test("only headings outside markers count as unmarked", async () => {
  const directory = await checkout([]);
  const design = `# Law\n\n## Recorded ruling: ruling-1\n\nFilled chips.\n\n${renderRulingBlock(ruling(2))}\n`;
  expect((await health(directory, design)).unmarkedHeadings).toEqual([
    "ruling-1",
  ]);
});

test("one ruling reads as one, and a long list names ten", async () => {
  const one = await health(await checkout([1]));
  expect(rulingMissingLines(one)[0]).toMatch(/^1 ruling is named in /);
  const many = await health(
    await checkout(Array.from({ length: 12 }, (_, index) => index + 1)),
  );
  expect(rulingMissingLines(many)[1]).toMatch(/ruling-10, and 2 more$/);
});
