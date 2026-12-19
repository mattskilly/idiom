import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { readIdentifiedDecisions } from "../src/decisions/log.js";
import {
  decisionNamer,
  readNamedIdentifiedDecisions,
} from "../src/decisions/named.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const accept = (findingId: string, fingerprint: string) => ({
  at: "2026-12-01T10:00:00.000Z",
  commit: "c",
  findingId,
  fingerprint,
  decision: "accept" as const,
  scope: "instance" as const,
  actor: "human",
  reason: "Agreed.",
});
const entry = (name: string, ...fingerprints: string[]) => ({
  name,
  fingerprints,
});
const ledger = [{ from: "finding-12", to: "finding-15", fingerprint: "x" }];
const nameOf = (
  entries: ReturnType<typeof entry>[],
  record: { decision: string; findingId: string; fingerprint: string },
) => decisionNamer({ entries, ledger })(record).findingId;

test("a decision's name resolves as written, by fingerprint owner, by ledger, else as written", () => {
  const decision = accept("finding-12", "x");
  // The checkout that minted finding-12 for x reads it as written.
  expect(nameOf([entry("finding-12", "x")], decision)).toBe("finding-12");
  // This checkout knows x by another name than the ledger's.
  expect(
    nameOf([entry("finding-12", "y"), entry("finding-16", "x")], decision),
  ).toBe("finding-16");
  expect(nameOf([entry("finding-12", "y")], decision)).toBe("finding-15");
  expect(nameOf([], accept("finding-3", "x"))).toBe("finding-3");
  // Acknowledgements map; rulings and corrections pass through.
  expect(
    nameOf([entry("finding-12", "y")], {
      decision: "acknowledge",
      findingId: "finding-12",
      fingerprint: "x",
    }),
  ).toBe("finding-15");
  for (const other of [
    { decision: "ruling", findingId: "finding-12", fingerprint: "x" },
    { decision: "correction", findingId: "correction:1", fingerprint: "x" },
  ])
    expect(nameOf([entry("finding-15", "x")], other)).toBe(other.findingId);
  // A copy: the input is never mutated.
  nameOf([entry("finding-12", "y")], decision);
  expect(decision.findingId).toBe("finding-12");
});

test("the identified reader maps records and keeps each line's identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-decision-names-"));
  directories.push(directory);
  await mkdir(join(directory, ".idiom"));
  await writeFile(
    join(directory, ".idiom", "finding-names.json"),
    `${JSON.stringify({ version: 1, next: 13, entries: [{ name: "finding-12", fingerprints: ["y"], legacyIds: [] }] })}\n`,
  );
  await writeFile(
    join(directory, ".idiom", "finding-renames.jsonl"),
    `${JSON.stringify(ledger[0])}\n`,
  );
  await writeFile(
    join(directory, ".idiom", "decisions.jsonl"),
    `${[accept("finding-12", "x"), accept("finding-12", "y")].map((line) => JSON.stringify(line)).join("\n")}\n`,
  );
  const raw = await readIdentifiedDecisions(directory);
  const named = await readNamedIdentifiedDecisions(directory);
  expect(named.map((item) => item.source)).toEqual(
    raw.map((item) => item.source),
  );
  expect(named.map((item) => item.record.findingId)).toEqual([
    "finding-15",
    "finding-12",
  ]);
});

/**
 * Raw decision-log readers hand out `findingId` as written. Outside these
 * files, every reader goes through src/decisions/named.ts, so no module
 * matches a decision to a finding by an unmapped name.
 */
const RAW_READER_ALLOWED = new Set([
  // The log itself, which defines the raw readers.
  "src/decisions/log.ts",
  // The helper that maps them.
  "src/decisions/named.ts",
  // The name fold that produces the names the helper maps through.
  "src/review/names.ts",
]);
// readRawDecisionLog stays raw on purpose: its users (reattribute,
// interaction-contract authorization) work on log lines by line hash.
const RAW_READERS =
  /\b(readDecisionLog|readDecisionLogEntries|readIdentifiedDecisions|readAcknowledgements)\b/;

test("no module outside the helper reads the decision log's names raw", async () => {
  const root = join(import.meta.dirname, "..");
  const logModule = join(root, "src", "decisions", "log.js");
  const offenders: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory()) await walk(path);
      else if (item.name.endsWith(".ts")) {
        const file = relative(root, path);
        if (RAW_READER_ALLOWED.has(file)) continue;
        const source = await readFile(path, "utf8");
        for (const [statement, target] of source.matchAll(
          /import[^;]*?from "(\.[^"]*)";/gs,
        ))
          if (
            resolve(directory, target ?? "") === logModule &&
            RAW_READERS.test(statement)
          )
            offenders.push(file);
      }
    }
  };
  await walk(join(root, "src"));
  expect(offenders).toEqual([]);
});
