import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  readReplaySummaries,
  replaySnapshot,
} from "../src/maintainer-report/replay.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const counts = {
  total: 3,
  captured: 2,
  caught: 1,
  missed: 1,
  needsCapability: 1,
};

test("replay summaries: missing, corrupt and malformed entries read as nothing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-replay-summary-"));
  roots.push(directory);
  expect(await readReplaySummaries(directory)).toEqual([]);
  await writeFile(join(directory, "replay.json"), "{not json");
  expect(await readReplaySummaries(directory)).toEqual([]);
  const at = "2026-11-20T09:00:00.000Z";
  await writeFile(
    join(directory, "replay.json"),
    JSON.stringify({
      version: 1,
      imports: {
        good: { at, idiomVersion: "1.0.0", ...counts },
        negative: { at, idiomVersion: "1.0.0", ...counts, caught: -1 },
        undated: { at: "yesterday", idiomVersion: "1.0.0", ...counts },
      },
    }),
  );
  expect(await readReplaySummaries(directory)).toEqual([
    { name: "good", at, idiomVersion: "1.0.0", ...counts },
  ]);
});

test("the report's replay field drops names, puts the newest first and keeps 20", () => {
  expect(replaySnapshot([])).toBeUndefined();
  const summaries = Array.from({ length: 25 }, (_, day) => ({
    name: `import-${day}`,
    at: new Date(Date.UTC(2026, 10, day + 1)).toISOString(),
    idiomVersion: "1.0.0",
    ...counts,
  }));
  const snapshot = replaySnapshot(summaries) ?? [];
  expect(snapshot).toHaveLength(20);
  expect(snapshot[0]?.at).toBe("2026-11-25T00:00:00.000Z");
  expect(snapshot.some((entry) => "name" in entry)).toBe(false);
});
