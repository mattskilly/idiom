import { type GitRead, readGit } from "../changed/git.js";
import { IdiomError } from "../errors.js";
import { type GitAncestry, gitAncestry } from "./resolve.js";
import type { BaselineFile, BaselineRecord } from "./schema.js";

/** How many first-parent commits of `--onto` a rebase searches for a tree. */
export const REBASE_SEARCH_LIMIT = 10_000;

const short = (sha: string) => sha.slice(0, 12);

/** `<commit>^{tree}`, or undefined when the commit object is absent. */
export async function commitTree(
  cwd: string,
  commit: string,
  git: GitRead = readGit,
): Promise<string | undefined> {
  try {
    const tree = (
      await git(cwd, ["rev-parse", "--verify", "--quiet", `${commit}^{tree}`])
    ).trim();
    return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(tree) ? tree : undefined;
  } catch {
    return undefined;
  }
}

/** The record's tree: stored, else read from the commit while it exists. */
export async function recordTree(
  cwd: string,
  flow: string,
  record: BaselineRecord,
  git: GitRead = readGit,
): Promise<{ tree: string } | { reason: string }> {
  if (record.tree !== undefined) return { tree: record.tree };
  const tree = await commitTree(cwd, record.commit, git);
  return tree === undefined
    ? {
        reason: `no tree recorded; re-record with idiom baseline record ${flow}`,
      }
    : { tree };
}

/** Each tree in `onto`'s first-parent history, mapped to its nearest commit. */
export async function firstParentTrees(
  cwd: string,
  onto: string,
  git: GitRead = readGit,
): Promise<Map<string, string>> {
  const output = await git(cwd, [
    "log",
    "--first-parent",
    "-n",
    String(REBASE_SEARCH_LIMIT),
    "--format=%H %T",
    onto,
  ]);
  const trees = new Map<string, string>();
  for (const line of output.split("\n")) {
    const [commit, tree] = line.trim().split(" ");
    if (commit === undefined || tree === undefined) continue;
    if (!trees.has(tree)) trees.set(tree, commit);
  }
  return trees;
}

/** `rev^{commit}` as a full sha, or an error naming the rev. */
export async function resolveOnto(
  cwd: string,
  rev: string,
  git: GitRead = readGit,
): Promise<string> {
  try {
    return (
      await git(cwd, ["rev-parse", "--verify", `${rev}^{commit}`])
    ).trim();
  } catch (error) {
    throw new IdiomError(
      `cannot resolve --onto ${rev}: ${error instanceof Error ? error.message.trim() : String(error)}`,
    );
  }
}

export type RebaseOutcome =
  | { status: "reachable"; commit: string }
  | { status: "rebased"; from: string; to: string; tree: string }
  | { status: "unchanged"; commit: string; reason: string };

/**
 * Per record, in file order: already reachable from `onto`, re-anchored to
 * the nearest first-parent commit of `onto` with the same tree, or left with
 * a reason. One record per commit: a later record whose target is taken is
 * left unchanged (records are newest-first, so the newest wins).
 */
export async function planRebase(options: {
  projectDirectory: string;
  file: BaselineFile;
  onto: string;
  ontoLabel?: string | undefined;
  git?: GitRead | undefined;
  ancestry?: GitAncestry | undefined;
}): Promise<RebaseOutcome[]> {
  const git = options.git ?? readGit;
  const ancestry = options.ancestry ?? gitAncestry;
  const cwd = options.projectDirectory;
  const label = options.ontoLabel ?? short(options.onto);
  const reachable = new Set<string>();
  const candidates: BaselineRecord[] = [];
  for (const record of options.file.records) {
    const ancestor = await ancestry
      .isAncestor(cwd, record.commit, options.onto)
      .catch(() => undefined);
    if (ancestor === true) reachable.add(record.commit);
    else candidates.push(record);
  }
  const trees =
    candidates.length === 0
      ? new Map<string, string>()
      : await firstParentTrees(cwd, options.onto, git);
  const claimed = new Set(reachable);
  const outcomes = new Map<BaselineRecord, RebaseOutcome>();
  for (const record of candidates) {
    const found = await recordTree(cwd, options.file.flow, record, git);
    if ("reason" in found) {
      outcomes.set(record, {
        status: "unchanged",
        commit: record.commit,
        reason: found.reason,
      });
      continue;
    }
    const target = trees.get(found.tree);
    if (target === undefined) {
      outcomes.set(record, {
        status: "unchanged",
        commit: record.commit,
        reason: `no commit with tree ${short(found.tree)} in the last ${REBASE_SEARCH_LIMIT.toLocaleString("en-US")} first-parent commits of ${label}`,
      });
      continue;
    }
    if (claimed.has(target)) {
      outcomes.set(record, {
        status: "unchanged",
        commit: record.commit,
        reason: `a record already exists at ${short(target)}`,
      });
      continue;
    }
    claimed.add(target);
    outcomes.set(record, {
      status: "rebased",
      from: record.commit,
      to: target,
      tree: found.tree,
    });
  }
  return options.file.records.map(
    (record) =>
      outcomes.get(record) ?? { status: "reachable", commit: record.commit },
  );
}

/** The records with re-anchored ones' `commit` and `tree` replaced. */
export function applyRebase(
  file: BaselineFile,
  outcomes: readonly RebaseOutcome[],
): BaselineFile {
  return {
    ...file,
    records: file.records.map((record, index) => {
      const outcome = outcomes[index];
      if (outcome?.status !== "rebased") return record;
      const { commit: _commit, tree: _tree, ...rest } = record;
      return { commit: outcome.to, tree: outcome.tree, ...rest };
    }),
  };
}

/**
 * `idiom baseline rebase <flow> (same content at <sha>)` when an unreachable
 * record's tree matches a commit in `onto`'s first-parent history. Best
 * effort: any failure is no hint.
 */
export async function rebaseHint(options: {
  projectDirectory: string;
  file: BaselineFile | undefined;
  onto: string;
  git?: GitRead | undefined;
  ancestry?: GitAncestry | undefined;
}): Promise<string | undefined> {
  if (options.file === undefined || options.file.records.length === 0)
    return undefined;
  try {
    const first = (
      await planRebase({
        projectDirectory: options.projectDirectory,
        file: options.file,
        onto: options.onto,
        git: options.git,
        ancestry: options.ancestry,
      })
    ).find((outcome) => outcome.status === "rebased");
    return first?.status === "rebased"
      ? `idiom baseline rebase ${options.file.flow} (same content at ${short(first.to)})`
      : undefined;
  } catch {
    return undefined;
  }
}
