import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  appendRenameLedger,
  ledgerForCheckout,
  readRenameLedger,
  renameLedgerPath,
  renameResolver,
  trackedRenameLedgerPath,
} from "../src/review/rename-ledger.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function project(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "idiom-rename-ledger-"));
  directories.push(directory);
  return directory;
}

const record = (from: number, to: number, fingerprint = "x") => ({
  from: `finding-${from}`,
  to: `finding-${to}`,
  fingerprint,
});

test("reading skips blank, garbled and conflict-marker lines and keeps order", async () => {
  const directory = await project();
  expect(await readRenameLedger(directory)).toEqual([]);
  await mkdir(join(directory, ".idiom", "reports"), { recursive: true });
  await writeFile(
    renameLedgerPath(directory),
    [
      JSON.stringify({ ...record(2, 4), runId: "run-a" }),
      "",
      "<<<<<<< HEAD",
      "{not json",
      JSON.stringify({ from: "IDM-1", to: "finding-3", fingerprint: "y" }),
      "=======",
      JSON.stringify(record(4, 5, "z")),
      ">>>>>>> build",
    ].join("\n"),
  );
  expect(await readRenameLedger(directory)).toEqual([
    { ...record(2, 4), runId: "run-a" },
    record(4, 5, "z"),
  ]);
});

test("the resolver follows chains, lets a later swap win, and is keyed by fingerprint", () => {
  const chain = renameResolver([record(1, 2), record(2, 3)]);
  expect(chain("finding-1", "x")).toBe("finding-3");
  expect(chain("finding-2", "x")).toBe("finding-3");
  expect(chain("finding-3", "x")).toBeUndefined();
  expect(chain("finding-1", "other")).toBeUndefined();

  const swapped = renameResolver([record(1, 2), record(2, 1)]);
  expect(swapped("finding-2", "x")).toBe("finding-1");
  expect(swapped("finding-1", "x")).toBeUndefined();

  // Every line applies in order: the last rename wins.
  const back = renameResolver([record(1, 2), record(2, 1), record(1, 2)]);
  expect(back("finding-1", "x")).toBe("finding-2");
  expect(back("finding-2", "x")).toBeUndefined();
});

test("a restore replays no line twice, a genuine rename back is written, and a worktree reads each line once", async () => {
  const directory = await project();
  const r1 = { ...record(1, 2), runId: "r1" };
  const r2 = { ...record(2, 3), runId: "r2" };
  await appendRenameLedger(directory, [r1, r2]);
  await appendRenameLedger(directory, [r1, r2], { restore: true });
  expect(await readRenameLedger(directory)).toEqual([r1, r2]);
  expect(
    renameResolver(await readRenameLedger(directory))("finding-1", "x"),
  ).toBe("finding-3");

  const genuine = await project();
  await appendRenameLedger(genuine, [record(1, 2), record(2, 1)]);
  await appendRenameLedger(genuine, [record(1, 2)]);
  expect(await readRenameLedger(genuine)).toEqual([
    record(1, 2),
    record(2, 1),
    record(1, 2),
  ]);

  // A worktree whose ledger is ahead of the primary's: the primary's copy of
  // an own line must not replay after the later rename.
  const primary = await project();
  await appendRenameLedger(primary, [r1]);
  const records = await ledgerForCheckout(directory, primary);
  expect(records).toEqual([r1, r2]);
  expect(renameResolver(records)("finding-1", "x")).toBe("finding-3");
});

test("a committed ledger is read before the local one and never written", async () => {
  const directory = await project();
  const committed = trackedRenameLedgerPath(directory);
  await mkdir(join(directory, ".idiom"));
  // No final newline: an append here would have repaired it.
  const text = JSON.stringify(record(2, 4));
  await writeFile(committed, text);
  await appendRenameLedger(directory, [record(2, 4), record(4, 5)]);
  expect(await readFile(committed, "utf8")).toBe(text);
  expect(await readFile(renameLedgerPath(directory), "utf8")).toBe(
    `${JSON.stringify(record(4, 5))}\n`,
  );
  expect(await readRenameLedger(directory)).toEqual([
    record(2, 4),
    record(4, 5),
  ]);
});

test("appending skips what the ledger already resolves and repairs a missing newline", async () => {
  const directory = await project();
  await appendRenameLedger(directory, [{ ...record(2, 4), runId: "run-a" }]);
  const path = renameLedgerPath(directory);
  expect(await readFile(path, "utf8")).toBe(
    '{"from":"finding-2","to":"finding-4","fingerprint":"x","runId":"run-a"}\n',
  );
  await writeFile(path, (await readFile(path, "utf8")).trimEnd());
  await appendRenameLedger(directory, [
    { ...record(2, 4), runId: "run-b" },
    record(2, 6),
  ]);
  expect((await readFile(path, "utf8")).split("\n")).toEqual([
    '{"from":"finding-2","to":"finding-4","fingerprint":"x","runId":"run-a"}',
    '{"from":"finding-2","to":"finding-6","fingerprint":"x"}',
    "",
  ]);
});
