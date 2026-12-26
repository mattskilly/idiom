import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
// Types only: names.ts and verify/baseline.ts reach git, and decision readers
// sit on unit-test paths that must not spawn a process.
import type { FindingNamesState } from "../review/names.js";
import {
  ledgerForCheckout,
  type RenameRecord,
  renameResolver,
} from "../review/rename-ledger.js";
import type { Decision, OrdinaryDecision } from "../schemas/decision.js";
import type { IdentifiedDecision } from "./attribution.js";
// The raw readers, used here alone (and by review/names.ts, which folds the
// names this module maps through).
import { judgments, readIdentifiedDecisions } from "./log.js";

/**
 * The decision log as its readers see it: every finding decision under the
 * name this checkout gives the finding it was made on. This is the only
 * place a decision's `findingId` is read against finding names; every other
 * module reads decisions through it. `review/names.ts` alone reads the raw
 * log, to fold the names this module maps through.
 *
 * A decision made in a build worktree under a build-local `finding-N` keeps
 * that name in the log after it merges, while this checkout may give
 * `finding-N` to another finding. Its name resolves, in order:
 * 1. as written, when this checkout's names give it to the decision's own
 *    fingerprint (the checkout that minted it reads its decisions as written);
 * 2. the name this checkout gives the fingerprint, when another name holds it;
 * 3. the rename ledger's mapping of `(findingId, fingerprint)`;
 * 4. as written.
 */

export type DecisionNames = {
  entries: ReadonlyArray<{ name: string; fingerprints: readonly string[] }>;
  ledger: readonly RenameRecord[];
};

const MAPPED = new Set(["accept", "reject", "acknowledge", "unacknowledge"]);
const FINDING_NAME = /^finding-[1-9]\d*$/;

type Named = { decision: string; findingId: string; fingerprint: string };

const mappable = (entry: Named) =>
  MAPPED.has(entry.decision) && FINDING_NAME.test(entry.findingId);

/** Maps one entry's `findingId` (a copy; never mutates). */
export function decisionNamer(
  names: DecisionNames,
): <T extends Named>(entry: T) => T {
  const nameOf = new Map<string, string>();
  const fingerprintsOf = new Map<string, Set<string>>();
  for (const entry of names.entries) {
    fingerprintsOf.set(entry.name, new Set(entry.fingerprints));
    for (const fingerprint of entry.fingerprints)
      nameOf.set(fingerprint, entry.name);
  }
  const ledger = renameResolver(names.ledger);
  return (entry) => {
    if (!mappable(entry)) return entry;
    const { findingId, fingerprint } = entry;
    if (fingerprintsOf.get(findingId)?.has(fingerprint) === true) return entry;
    const name = nameOf.get(fingerprint) ?? ledger(findingId, fingerprint);
    return name === undefined || name === findingId
      ? entry
      : { ...entry, findingId: name };
  };
}

/**
 * The primary checkout when `projectDirectory` is in a linked worktree, read
 * from Git's files (`.git` → `gitdir` → `commondir`) rather than by running
 * git; undefined otherwise or when the layout is not a plain worktree.
 */
async function primaryFor(
  projectDirectory: string,
): Promise<string | undefined> {
  let current = resolve(projectDirectory);
  for (;;) {
    const dotGit = join(current, ".git");
    const found = await stat(dotGit).catch(() => undefined);
    if (found !== undefined) {
      if (found.isDirectory()) return undefined;
      try {
        const gitdir = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, "utf8"));
        if (gitdir?.[1] === undefined) return undefined;
        const linked = resolve(current, gitdir[1].trim());
        const common = resolve(
          linked,
          (await readFile(join(linked, "commondir"), "utf8")).trim(),
        );
        if (basename(common) !== ".git") return undefined;
        const primary = dirname(common);
        return primary === current ? undefined : primary;
      } catch {
        return undefined;
      }
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

const registryEntries = z.object({
  entries: z.array(
    z.looseObject({ name: z.string(), fingerprints: z.array(z.string()) }),
  ),
});

/** One registry file, read raw: none when missing or malformed. */
async function rawEntries(path: string): Promise<DecisionNames["entries"]> {
  try {
    const parsed = registryEntries.safeParse(
      JSON.parse(await readFile(path, "utf8")),
    );
    return parsed.success ? parsed.data.entries : [];
  } catch {
    return [];
  }
}

/**
 * This checkout's registry, then the names its checks keep under
 * `.idiom/reports/` (`findingNamesOverlayPath`) that do not conflict with it.
 */
async function ownEntries(
  projectDirectory: string,
): Promise<DecisionNames["entries"]> {
  const directory = join(projectDirectory, ".idiom");
  const entries = (await rawEntries(join(directory, "finding-names.json"))).map(
    (entry) => ({ ...entry, fingerprints: [...entry.fingerprints] }),
  );
  for (const entry of await rawEntries(
    join(directory, "reports", "finding-names.json"),
  )) {
    const matches = entries.filter(
      (known) =>
        known.name === entry.name ||
        known.fingerprints.some((item) => entry.fingerprints.includes(item)),
    );
    const [match] = matches;
    if (match === undefined)
      entries.push({ ...entry, fingerprints: [...entry.fingerprints] });
    else if (
      matches.length === 1 &&
      match.name === entry.name &&
      match.fingerprints.some((item) => entry.fingerprints.includes(item))
    )
      match.fingerprints = [
        ...new Set([...match.fingerprints, ...entry.fingerprints]),
      ];
  }
  return entries;
}

/** The names to map through: the caller's loaded names, else a cheap read. */
export async function decisionNamesFor(
  projectDirectory: string,
  names?: FindingNamesState | undefined,
): Promise<DecisionNames> {
  if (names !== undefined)
    return {
      entries: names.registry.entries,
      ledger: names.renameLedger ?? [],
    };
  return {
    entries: await ownEntries(projectDirectory),
    ledger: await ledgerForCheckout(
      projectDirectory,
      await primaryFor(projectDirectory),
    ),
  };
}

/** `readIdentifiedDecisions`, each record named; line identities untouched. */
export async function readNamedIdentifiedDecisions(
  projectDirectory: string,
  names?: FindingNamesState | undefined,
): Promise<IdentifiedDecision[]> {
  const identified = await readIdentifiedDecisions(projectDirectory);
  if (!identified.some((entry) => mappable(entry.record))) return identified;
  const name = decisionNamer(await decisionNamesFor(projectDirectory, names));
  return identified.map((entry) => ({ ...entry, record: name(entry.record) }));
}

/** Every finding decision, acknowledgement and ruling, named, in log order. */
export async function readNamedDecisionLogEntries(
  projectDirectory: string,
  names?: FindingNamesState | undefined,
): Promise<OrdinaryDecision[]> {
  return (await readNamedIdentifiedDecisions(projectDirectory, names)).map(
    (entry) => entry.record,
  );
}

/** Judgments only (accept/reject), named. */
export async function readNamedDecisionLog(
  projectDirectory: string,
  names?: FindingNamesState | undefined,
): Promise<Decision[]> {
  return judgments(await readNamedDecisionLogEntries(projectDirectory, names));
}
