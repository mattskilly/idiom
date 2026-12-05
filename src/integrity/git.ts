/**
 * Small Git readers for the integrity check: a file at a commit, the
 * commits in range that touched it, and whether a commit reads as made by a
 * person. "By a person" is a runtime hint, like the decision actor: an agent
 * that strips its trailers reads as a person. Signing is out of scope.
 */
import type { GitRead } from "../changed/git.js";

export type Commit = {
  sha: string;
  authorName: string;
  authorEmail: string;
  committerName: string;
  committerEmail: string;
  body: string;
};

/** Trailer and identity patterns that mark a commit as an agent's. */
export const agentMarkers: readonly RegExp[] = [
  /^co-authored-by:.*\b(claude|codex|copilot|cursor|devin|aider|gemini|openhands|amp)\b/im,
  /Generated with \[Claude Code\]/i,
  /noreply@anthropic\.com/i,
];
export const agentIdentities =
  /\[bot\]|\bbot@|noreply@anthropic\.com|codex|cursoragent/i;

export async function fileAt(
  repository: string,
  commit: string,
  path: string,
  git: GitRead,
): Promise<string | undefined> {
  try {
    return await git(repository, ["show", `${commit}:${path}`]);
  } catch {
    return undefined;
  }
}

/** Commits in `base..HEAD` that touched `path`, newest first. */
export async function commitsTouching(
  repository: string,
  base: string,
  path: string,
  git: GitRead,
): Promise<Commit[]> {
  const output = await git(repository, [
    "log",
    "--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B%x1e",
    `${base}..HEAD`,
    "--",
    path,
  ]);
  return output
    .split("\x1e")
    .map((record) => record.replace(/^\n+/, ""))
    .filter((record) => record.trim() !== "")
    .map((record) => {
      const [
        sha = "",
        authorName = "",
        authorEmail = "",
        committerName = "",
        committerEmail = "",
        ...body
      ] = record.split("\0");
      return {
        sha,
        authorName,
        authorEmail,
        committerName,
        committerEmail,
        body: body.join("\0"),
      };
    });
}

/** False when the commit carries an agent's trailer or a bot's identity. */
export function commitByPerson(commit: Omit<Commit, "sha">): boolean {
  if (agentMarkers.some((marker) => marker.test(commit.body))) return false;
  return ![
    commit.authorName,
    commit.authorEmail,
    commit.committerName,
    commit.committerEmail,
  ].some((identity) => agentIdentities.test(identity));
}

/**
 * The commit a file's comparison starts from: the newest commit in range
 * by a person that touched it (what a person committed is theirs), else the
 * base. Always the base when every commit is presumed an agent's.
 */
export async function effectiveBase(options: {
  repository: string;
  base: string;
  path: string;
  presumeAgent: boolean;
  git: GitRead;
}): Promise<string> {
  if (options.presumeAgent) return options.base;
  const commits = await commitsTouching(
    options.repository,
    options.base,
    options.path,
    options.git,
  );
  return commits.find(commitByPerson)?.sha ?? options.base;
}
