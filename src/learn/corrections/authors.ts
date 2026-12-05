import type { GitRead } from "../../changed/git.js";
import { type Commit, commitByPerson } from "../../integrity/git.js";

/** A commit with what correction learning needs from it. */
export type HistoryCommit = Commit & {
  parents: string[];
  /** Committer time, unix seconds. */
  committedAt: number;
  /** Repository-relative paths changed against the first parent. */
  files: string[];
};

/**
 * True when the commit reads as an agent's: an agent trailer or identity
 * (the integrity check's markers), or an author or committer name or email
 * the project configured as an agent. Case-insensitive.
 */
export function byAgent(
  commit: Omit<Commit, "sha">,
  agentAuthors: readonly string[] = [],
): boolean {
  if (!commitByPerson(commit)) return true;
  const configured = new Set(
    agentAuthors.map((entry) => entry.trim().toLowerCase()),
  );
  return [
    commit.authorName,
    commit.authorEmail,
    commit.committerName,
    commit.committerEmail,
  ].some((identity) => configured.has(identity.trim().toLowerCase()));
}

const format = "%x1e%H%x00%P%x00%ct%x00%an%x00%ae%x00%cn%x00%ce%x00%B%x1f";

/**
 * First-parent commits for `revisions` (rev-list arguments), oldest first,
 * each with the files it changed against its first parent. Merges are diffed
 * against their first parent like any other commit. No path limiting: Git's
 * history simplification would hide a merge that matches its second parent.
 */
export async function firstParentHistory(
  repository: string,
  revisions: string[],
  git: GitRead,
  maxCount = 5000,
): Promise<HistoryCommit[]> {
  const output = await git(repository, [
    "-c",
    "core.quotePath=false",
    "log",
    "--first-parent",
    "-m",
    "--name-only",
    "--no-renames",
    `--max-count=${maxCount}`,
    `--format=${format}`,
    ...revisions,
    "--",
  ]);
  return output
    .split("\x1e")
    .filter((record) => record.includes("\x1f"))
    .map(parseRecord)
    .reverse();
}

function parseRecord(record: string): HistoryCommit {
  const [header = "", names = ""] = record.split("\x1f");
  const [
    sha = "",
    parents = "",
    committedAt = "0",
    authorName = "",
    authorEmail = "",
    committerName = "",
    committerEmail = "",
    ...body
  ] = header.split("\0");
  return {
    sha: sha.trim(),
    parents: parents.trim().split(/\s+/).filter(Boolean),
    committedAt: Number.parseInt(committedAt, 10) || 0,
    authorName,
    authorEmail,
    committerName,
    committerEmail,
    body: body.join("\0"),
    files: [
      ...new Set(
        names
          .split("\n")
          .map((line) => line.trimEnd())
          .filter((line) => line !== ""),
      ),
    ],
  };
}

/** One commit by revision, with its first-parent file list. */
export async function readCommit(
  repository: string,
  revision: string,
  git: GitRead,
): Promise<HistoryCommit | undefined> {
  try {
    return (await firstParentHistory(repository, ["-1", revision], git, 1))[0];
  } catch {
    return undefined;
  }
}

/**
 * Commits in `from..to` (every parent followed) that touched `path`, newest
 * first, at most 200.
 */
export async function commitsBetween(
  repository: string,
  from: string,
  to: string,
  path: string,
  git: GitRead,
): Promise<HistoryCommit[]> {
  const output = await git(repository, [
    "-c",
    "core.quotePath=false",
    "log",
    "--name-only",
    "--no-renames",
    "--max-count=200",
    `--format=${format}`,
    `${from}..${to}`,
    "--",
    path,
  ]);
  return output
    .split("\x1e")
    .filter((record) => record.includes("\x1f"))
    .map(parseRecord);
}

/**
 * Commits a merge brought in from its other parents that touched `path`.
 * Empty for an ordinary commit.
 */
export async function mergedCommits(
  repository: string,
  merge: HistoryCommit,
  path: string,
  git: GitRead,
): Promise<HistoryCommit[]> {
  const [first] = merge.parents;
  if (first === undefined || merge.parents.length < 2) return [];
  return (await commitsBetween(repository, first, merge.sha, path, git)).filter(
    (commit) => commit.sha !== merge.sha,
  );
}

/**
 * Blob ids `path` was left at by agent commits on local or remote-tracking
 * branches that HEAD does not contain: what squashing an unlanded agent
 * branch would write. Retain the agent SHAs so a caller can exclude work
 * already landed on its history. One Git process, at most 500 commits.
 */
export async function agentBlobsOffHead(
  repository: string,
  path: string,
  agentAuthors: readonly string[],
  git: GitRead,
): Promise<Map<string, Set<string>>> {
  const output = await git(repository, [
    "-c",
    "core.quotePath=false",
    "log",
    "--branches",
    "--remotes",
    "--not",
    "HEAD",
    "--no-renames",
    "--no-abbrev",
    "--raw",
    "--max-count=500",
    `--format=${format}`,
    "--",
    path,
  ]);
  const blobs = new Map<string, Set<string>>();
  for (const record of output.split("\x1e")) {
    if (!record.includes("\x1f")) continue;
    const [, raw = ""] = record.split("\x1f");
    const commit = parseRecord(record);
    if (!byAgent(commit, agentAuthors)) continue;
    for (const line of raw.split("\n")) {
      const match = line.match(/^:\d+ \d+ [a-f0-9]+ ([a-f0-9]+) [AMT]/);
      if (match?.[1] && !/^0+$/.test(match[1])) {
        const shas = blobs.get(match[1]) ?? new Set<string>();
        shas.add(commit.sha);
        blobs.set(match[1], shas);
      }
    }
  }
  return blobs;
}

/** The blob id of `path` at `revision`, or undefined when absent. */
export async function blobAt(
  repository: string,
  revision: string,
  path: string,
  git: GitRead,
): Promise<string | undefined> {
  try {
    return (
      await git(repository, [
        "rev-parse",
        "--verify",
        "-q",
        `${revision}:${path}`,
      ])
    ).trim();
  } catch {
    return undefined;
  }
}
