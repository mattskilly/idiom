import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { learnedNumber } from "../learn/draft.js";
import { readLearnedLog } from "../learn/misses.js";
import { atomicWrite } from "../learn/write.js";
import { type LearnedEntry, learnedEntrySchema } from "../schemas/learned.js";
import { validateProject } from "../validation.js";
import { resolveImportName } from "./learn-import.js";

export type LearnDedupeResult = {
  name: string;
  dryRun: boolean;
  removed: Array<{
    id: string;
    row: string;
    /** The record that stays: the row's lowest id. */
    kept: string;
    /** The removed record's own `--covered` mark, which goes with it. */
    covered?: string | undefined;
    /** The removed record's own draft state file, removed too. */
    proposal?: string | undefined;
  }>;
};

function parseEntry(line: string): LearnedEntry | undefined {
  try {
    return learnedEntrySchema.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}

/** The record's draft state file, when that file says it belongs to it. */
export async function ownDraft(
  projectDirectory: string,
  id: string,
): Promise<string | undefined> {
  const path = `.idiom/proposals/states/${id}.json`;
  try {
    const draft = JSON.parse(
      await readFile(join(projectDirectory, path), "utf8"),
    );
    return draft?.learned === id ? path : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Remove later records of the same row within one import, keeping the lowest
 * id. Every other log line stays byte-for-byte; import names are never merged.
 */
export async function learnDedupeCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  importName: string;
  dryRun?: boolean | undefined;
}): Promise<LearnDedupeResult> {
  const { projectDirectory } = await validateProject(options);
  const entries = await readLearnedLog(projectDirectory, { strict: true });
  const name = await resolveImportName(
    options.importName,
    entries,
    options.cwd ?? process.cwd(),
  );
  const logPath = join(projectDirectory, ".idiom", "learned.jsonl");
  const lines = (await readFile(logPath, "utf8")).split("\n");
  const byRow = new Map<
    string,
    Array<{ index: number; entry: LearnedEntry }>
  >();
  for (const [index, line] of lines.entries()) {
    const entry = parseEntry(line);
    if (entry?.import?.name !== name) continue;
    const group = byRow.get(entry.import.row) ?? [];
    group.push({ index, entry });
    byRow.set(entry.import.row, group);
  }

  const drop = new Set<number>();
  const removed: LearnDedupeResult["removed"] = [];
  for (const [row, group] of byRow) {
    group.sort((a, b) => learnedNumber(a.entry.id) - learnedNumber(b.entry.id));
    const [kept, ...later] = group;
    if (kept === undefined) continue;
    for (const { index, entry } of later) {
      drop.add(index);
      const proposal =
        entry.id === kept.entry.id
          ? undefined
          : await ownDraft(projectDirectory, entry.id);
      removed.push({
        id: entry.id,
        row,
        kept: kept.entry.id,
        ...(entry.covered === undefined ? {} : { covered: entry.covered.by }),
        ...(proposal === undefined ? {} : { proposal }),
      });
    }
  }
  removed.sort((a, b) => learnedNumber(a.id) - learnedNumber(b.id));

  if (options.dryRun !== true && drop.size > 0) {
    await atomicWrite(
      logPath,
      lines.filter((_line, index) => !drop.has(index)).join("\n"),
    );
    for (const { proposal } of removed)
      if (proposal !== undefined)
        await rm(join(projectDirectory, proposal), { force: true });
  }
  return { name, dryRun: options.dryRun === true, removed };
}

export function renderLearnDedupe(result: LearnDedupeResult): string {
  const { removed } = result;
  if (removed.length === 0) return `No duplicates in import "${result.name}".`;
  const id = Math.max(...removed.map((record) => record.id.length));
  const row = Math.max(...removed.map((record) => record.row.length));
  return [
    `${result.dryRun ? "Would remove" : "Removed"} ${removed.length} duplicate record${removed.length === 1 ? "" : "s"} from import "${result.name}", keeping the lowest id per row:`,
    ...removed.map(
      (record) =>
        `  ${record.id.padEnd(id)}  ${record.row.padEnd(row)}  kept ${record.kept}${record.covered === undefined ? "" : `  was covered by ${record.covered}`}${record.proposal === undefined ? "" : `  draft ${record.proposal}`}`,
    ),
    result.dryRun
      ? "Nothing written (--dry-run)."
      : `Commit .idiom/learned.jsonl${removed.some((record) => record.proposal !== undefined) ? " and .idiom/proposals/" : ""}.`,
  ].join("\n");
}
