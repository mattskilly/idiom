import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { isRecordedComplete } from "../capture/run-lifecycle.js";
import { loadRunRecord } from "../capture/run-record.js";
import { reachableProjectStores } from "../report/roots.js";
import type { GitTopology } from "../verify/baseline.js";
import { readUnruledDecisions } from "./artifacts.js";
import { effectiveLaw } from "./effective.js";
import { loadRulingNames } from "./names.js";

/**
 * Whether every ruling `.idiom/ruling-names.json` names can be read here. The
 * registry names a question when a review raises it, before anyone answers, so
 * an unread name is one of three things: `open` (some flow's newest run still
 * asks it), `unconfirmed` (only an older run asks it), or `missing` (no
 * reachable run asks it, so its answer was recorded and is lost here).
 */
export type RulingHealth = {
  /** Rulings that should be readable: `read` plus `missing`. */
  named: number;
  read: number;
  missing: string[];
  open: string[];
  unconfirmed: string[];
  /** Project-relative, as configured. */
  designFile: string;
  /** Read names whose ruling is a block in the design file. */
  fromDesignFile: number;
  /** Read names only the decision log holds. */
  fromDecisionLog: number;
  /** Ids of `## Recorded ruling: <id>` headings outside block markers. */
  unmarkedHeadings: string[];
};

const LISTED_NAMES = 10;

export const RULINGS_FIX =
  "run idiom ruling import where the ruling blocks are, commit .idiom/decisions.jsonl, and bring it to this checkout";

/** Read-only: it names nothing, persists nothing and seals no run. */
export async function rulingHealth(options: {
  projectDirectory: string;
  designFile: string;
  /** The design file's text, when the caller already read it. */
  designSource?: string | undefined;
  gitTopology?: GitTopology | undefined;
}): Promise<RulingHealth> {
  const { projectDirectory, designFile, gitTopology } = options;
  const { registry } = await loadRulingNames({ projectDirectory, gitTopology });
  const source =
    options.designSource ?? (await readOptional(projectDirectory, designFile));
  const law = await effectiveLaw(source, projectDirectory);

  const resolved = new Set(law.resolutions.map((item) => item.fingerprint));
  const logged = new Set(law.fromDecisionLog.map((item) => item.fingerprint));
  const read = registry.entries.filter((entry) =>
    resolved.has(entry.fingerprint),
  );
  const unread = registry.entries.filter(
    (entry) => !resolved.has(entry.fingerprint),
  );
  const asked =
    unread.length === 0
      ? { newest: new Set<string>(), any: new Set<string>() }
      : await askedFingerprints(projectDirectory, gitTopology);

  const missing: string[] = [];
  const open: string[] = [];
  const unconfirmed: string[] = [];
  for (const { name, fingerprint } of unread)
    (asked.newest.has(fingerprint)
      ? open
      : asked.any.has(fingerprint)
        ? unconfirmed
        : missing
    ).push(name);

  const fromDecisionLog = read.filter((entry) =>
    logged.has(entry.fingerprint),
  ).length;
  return {
    named: read.length + missing.length,
    read: read.length,
    missing,
    open,
    unconfirmed,
    designFile,
    fromDesignFile: read.length - fromDecisionLog,
    fromDecisionLog,
    unmarkedHeadings: [
      ...law.prose.matchAll(/^## Recorded ruling: (\S+)[ \t]*$/gm),
    ].map((match) => match[1] as string),
  };
}

async function readOptional(
  projectDirectory: string,
  file: string,
): Promise<string> {
  try {
    return await readFile(join(projectDirectory, file), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

/** The questions complete runs ask: each flow's newest run, and any run. */
async function askedFingerprints(
  projectDirectory: string,
  gitTopology: GitTopology | undefined,
): Promise<{ newest: Set<string>; any: Set<string> }> {
  const { additionalReportRoots } = await reachableProjectStores(
    projectDirectory,
    gitTopology,
  );
  const runs = new Map<string, string>();
  for (const root of [
    join(projectDirectory, ".idiom", "reports"),
    ...additionalReportRoots,
  ]) {
    let entries: Dirent<string>[];
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries)
      if (
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        !runs.has(entry.name)
      )
        runs.set(entry.name, join(root, entry.name));
  }
  const newest = new Set<string>();
  const any = new Set<string>();
  const seenFlows = new Set<string>();
  for (const [, directory] of [...runs].sort(([a], [b]) =>
    b.localeCompare(a),
  )) {
    const run = await askedIn(directory);
    if (run === undefined) continue;
    for (const fingerprint of run.fingerprints) {
      any.add(fingerprint);
      if (!seenFlows.has(run.flow)) newest.add(fingerprint);
    }
    seenFlows.add(run.flow);
  }
  return { newest, any };
}

/** Undefined for a run that is unfinished, asked nothing, or is unreadable. */
async function askedIn(
  directory: string,
): Promise<{ flow: string; fingerprints: string[] } | undefined> {
  if (!(await isRecordedComplete(directory))) return undefined;
  try {
    await stat(join(directory, "unruled-decisions.json"));
    const flow = (await loadRunRecord(directory))?.flow ?? "";
    const decisions = await readUnruledDecisions(directory);
    return { flow, fingerprints: decisions.map((item) => item.fingerprint) };
  } catch {
    // An old, corrupt report must not break the brief.
    return undefined;
  }
}

/** At most ten names, then how many more. */
export function nameList(names: readonly string[]): string {
  const more = names.length - LISTED_NAMES;
  return `${names.slice(0, LISTED_NAMES).join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
}

/** The mismatch, then the names; empty when nothing is missing. */
export function rulingMissingLines(health: RulingHealth): string[] {
  if (health.missing.length === 0) return [];
  return [
    `${health.named} ${health.named === 1 ? "ruling is" : "rulings are"} named in .idiom/ruling-names.json, ${health.read} could be read (design file: ${health.designFile}, decision log: ${health.fromDecisionLog})`,
    `Missing: ${nameList(health.missing)}`,
  ];
}

export function rulingUnconfirmedLine(
  health: RulingHealth,
): string | undefined {
  const count = health.unconfirmed.length;
  if (count === 0) return undefined;
  return `Warning: ${count} named ruling question(s) are unconfirmed (${nameList(health.unconfirmed)}): only an older run lists them. Answer each with idiom ruling --decision <name>, or run idiom ruling import where the ruling blocks are.`;
}

export function rulingOpenLine(health: RulingHealth): string | undefined {
  if (health.open.length === 0) return undefined;
  return `Open ruling questions: ${health.open.length} (${nameList(health.open)}); answer with idiom ruling --decision <name>`;
}

export function rulingHeadingsLine(health: RulingHealth): string | undefined {
  const count = health.unmarkedHeadings.length;
  if (count === 0) return undefined;
  return `${count} ruling ${count === 1 ? "heading" : "headings"} without markers in ${health.designFile}: the block markers were removed; restore them or run idiom ruling import --from <file>`;
}

/** The `rulings` object of `idiom context --json`. */
export function rulingsJson(health: RulingHealth) {
  const { unmarkedHeadings: _unmarkedHeadings, ...rulings } = health;
  return rulings;
}
