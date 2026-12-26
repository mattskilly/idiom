import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { IdiomError } from "../errors.js";

/**
 * The finding-rename ledger: one rename of a kept build run's finding name
 * per line, append-only, so the mapping outlives the kept run it came from.
 * New records go to the gitignored `.idiom/reports/finding-renames.jsonl`:
 * every linked-worktree check can append one, and a check leaves tracked files
 * alone. The `.idiom/finding-renames.jsonl` earlier releases committed is
 * still read, first, and never written. A leaf module: name loading and kept
 * runs both import it.
 */
export const RENAME_LEDGER_FILE = "finding-renames.jsonl";

export type RenameRecord = {
  from: string;
  to: string;
  fingerprint: string;
  runId?: string | undefined;
};

const NAME = /^finding-[1-9]\d*$/;

/** One ledger line. */
export const renameRecordSchema = z.looseObject({
  from: z.string().regex(NAME),
  to: z.string().regex(NAME),
  fingerprint: z.string().trim().min(1),
  runId: z.string().optional(),
});

/** The ledger earlier releases committed: read, never written. */
export function trackedRenameLedgerPath(projectDirectory: string): string {
  return join(projectDirectory, ".idiom", RENAME_LEDGER_FILE);
}

/** The gitignored ledger new records are appended to. */
export function renameLedgerPath(projectDirectory: string): string {
  return join(projectDirectory, ".idiom", "reports", RENAME_LEDGER_FILE);
}

async function ledgerText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw new IdiomError(
      `cannot read finding-rename ledger ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function parseLedger(text: string): RenameRecord[] {
  const records: RenameRecord[] = [];
  // A blank, garbled or merge-conflict line is skipped: the ledger only maps
  // old names, and must never refuse a command.
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = renameRecordSchema.safeParse(value);
    if (!parsed.success) continue;
    const { from, to, fingerprint, runId } = parsed.data;
    records.push({
      from,
      to,
      fingerprint,
      ...(runId === undefined ? {} : { runId }),
    });
  }
  return records;
}

/** The tracked ledger's records, then the local one's, each in file order. */
export async function readRenameLedger(
  projectDirectory: string,
): Promise<RenameRecord[]> {
  return [
    ...parseLedger(await ledgerText(trackedRenameLedgerPath(projectDirectory))),
    ...parseLedger(await ledgerText(renameLedgerPath(projectDirectory))),
  ];
}

const lineKey = (record: RenameRecord) =>
  [record.from, record.to, record.fingerprint, record.runId ?? ""].join(
    "\u0000",
  );

const warnedLedgers = new Set<string>();

/**
 * The records of each ledger file that can be read: a read error (a
 * directory, no permission) warns once per path per process and never
 * refuses a load.
 */
export async function readRenameLedgerSoftly(
  projectDirectory: string,
  warn: (line: string) => void = (line) => {
    process.stderr.write(`${line}\n`);
  },
): Promise<RenameRecord[]> {
  const records: RenameRecord[] = [];
  for (const file of [
    trackedRenameLedgerPath(projectDirectory),
    renameLedgerPath(projectDirectory),
  ])
    try {
      records.push(...parseLedger(await ledgerText(file)));
    } catch (error) {
      if (!(error instanceof IdiomError)) throw error;
      const path = resolve(file);
      if (warnedLedgers.has(path)) continue;
      warnedLedgers.add(path);
      warn(`idiom: warning: ${error.message}; finding names read without it`);
    }
  return records;
}

/**
 * The rename records a checkout reads: its own ledger, then the primary
 * checkout's (when it is a linked worktree), in file order. Both hold copies
 * of one tracked file, so a primary line this checkout's ledger already has
 * is the same rename and is dropped: replaying it would undo a later one.
 */
export async function ledgerForCheckout(
  projectDirectory: string,
  primary: string | undefined,
): Promise<RenameRecord[]> {
  const own = await readRenameLedgerSoftly(projectDirectory);
  if (primary === undefined) return own;
  const counts = new Map<string, number>();
  for (const record of own)
    counts.set(lineKey(record), (counts.get(lineKey(record)) ?? 0) + 1);
  const inherited = (await readRenameLedger(primary).catch(() => [])).filter(
    (record) => {
      const left = counts.get(lineKey(record)) ?? 0;
      if (left === 0) return true;
      counts.set(lineKey(record), left - 1);
      return false;
    },
  );
  return [...own, ...inherited];
}

const key = (id: string, fingerprint: string) => `${id}\u0000${fingerprint}`;

/**
 * The name a record's `(id, fingerprint)` was renamed to, following chains
 * (`A → B`, `B → C` resolves `A` to `C`); undefined when it was never renamed
 * or the chain comes back to `id`. Later records win, line by line: every
 * record applies in file order, so `A → B`, `B → A`, `A → B` resolves `A` to
 * `B`. Replayed duplicates are kept out at append time instead (`restore`).
 */
export function renameResolver(
  records: readonly RenameRecord[],
): (id: string, fingerprint: string) => string | undefined {
  const to = new Map<string, string>();
  for (const record of records) {
    to.set(key(record.from, record.fingerprint), record.to);
    // The fingerprint is now called `to`, so `to` is no longer an old name.
    to.delete(key(record.to, record.fingerprint));
  }
  return (id, fingerprint) => {
    const visited = new Set([id]);
    let current = id;
    for (;;) {
      const following = to.get(key(current, fingerprint));
      if (following === undefined || visited.has(following)) break;
      visited.add(following);
      current = following;
    }
    return current === id ? undefined : current;
  };
}

/**
 * Append records the ledger does not already resolve the same way, in one
 * write. Callers hold the kept-runs lock. With `restore` (replaying a kept
 * run's recorded renames), a record whose exact line is already in the
 * ledger is skipped too: replaying `A → B` after `A → B`, `B → C` must not
 * break the chain.
 */
export async function appendRenameLedger(
  projectDirectory: string,
  records: readonly RenameRecord[],
  options: { restore?: boolean | undefined } = {},
): Promise<void> {
  if (records.length === 0) return;
  const path = renameLedgerPath(projectDirectory);
  const text = await ledgerText(path);
  const known = [
    ...parseLedger(await ledgerText(trackedRenameLedgerPath(projectDirectory))),
    ...parseLedger(text),
  ];
  const added: RenameRecord[] = [];
  const lines = new Set(
    options.restore === true ? known.map(lineKey) : undefined,
  );
  for (const record of records) {
    if (record.from === record.to) continue;
    if (lines.has(lineKey(record))) continue;
    if (
      renameResolver([...known, ...added])(record.from, record.fingerprint) ===
      record.to
    )
      continue;
    added.push(record);
    if (options.restore === true) lines.add(lineKey(record));
  }
  if (added.length === 0) return;
  const written = added
    .map(({ from, to, fingerprint, runId }) =>
      JSON.stringify({
        from,
        to,
        fingerprint,
        ...(runId === undefined ? {} : { runId }),
      }),
    )
    .join("\n");
  try {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(
      path,
      `${text === "" || text.endsWith("\n") ? "" : "\n"}${written}\n`,
    );
  } catch (error) {
    throw new IdiomError(
      `cannot write finding-rename ledger ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
