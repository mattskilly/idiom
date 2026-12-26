/**
 * Which commit an `idiom check` tested and how far it is from the base
 * branch, and the `--expect-base` guard that refuses a stale tree. The
 * header only reads refs already in the repository; the guard fetches.
 */
import { type GitRead, readGit } from "../changed/git.js";
import { RunFailure } from "../errors.js";
import {
  type FetchBase,
  fetchBase,
  resolveCheckout,
} from "../nightly/checkout.js";

export type TestedCommit = {
  /** Full SHA of the tested commit; null when unknown. */
  commit: string | null;
  /** First 12 characters of commit; null with it. */
  short: string | null;
  /** The base ref's display name, e.g. "origin/main"; null when none was found. */
  base: string | null;
  baseCommit?: string | undefined;
  /** Commits in the tested commit not on the base; null when not compared. */
  ahead: number | null;
  /** Commits on the base not in the tested commit; null when not compared. */
  behind: number | null;
  /** Why the commit, the base or the counts are missing; one clause. */
  note?: string | undefined;
};

export type TestedDependencies = {
  git?: GitRead | undefined;
  fetch?: FetchBase | undefined;
};

/** One line saying why `--expect-base` refuses this HEAD. */
export type ExpectBaseRefusal = { headline: string };

const short = (commit: string) => commit.slice(0, 12);
const commits = (count: number) => `${count} commit${count === 1 ? "" : "s"}`;

/** Resolve HEAD against the base, and against `expectBase` when demanded. Never throws. */
export async function resolveTested(
  options: {
    directory: string;
    expectBase?: string | undefined;
  } & TestedDependencies,
): Promise<{ tested: TestedCommit; refusal?: ExpectBaseRefusal }> {
  const { directory, expectBase } = options;
  const git = options.git ?? readGit;
  let fetchFailed = false;
  const record = await resolveCheckout({
    directory,
    base:
      expectBase === undefined
        ? undefined
        : await trackingRef(git, directory, expectBase),
    refresh: expectBase !== undefined,
    git,
    fetch: async (repository, remote, branch, timeoutMs) => {
      try {
        if (options.fetch !== undefined)
          await options.fetch(repository, remote, branch, timeoutMs);
        // The guard reads the tracking ref, so name it: a clone with a
        // narrowed refspec would fetch the branch and leave the ref stale.
        else
          await fetchBase(
            repository,
            remote,
            `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`,
            timeoutMs,
          );
      } catch (error) {
        fetchFailed = true;
        throw error;
      }
    },
  });
  if (record === undefined) {
    const note = (await read(git, directory, ["rev-parse", "--show-toplevel"]))
      ? "the Git repository has no commits"
      : "not a Git repository";
    return {
      tested: {
        commit: null,
        short: null,
        base: null,
        ahead: null,
        behind: null,
        note,
      },
      ...(expectBase === undefined
        ? {}
        : {
            refusal: {
              headline: `check: cannot confirm --expect-base ${expectBase}: ${note}`,
            },
          }),
    };
  }
  const { head, base, baseCommit, ahead, behind } = record;
  const note =
    base === null
      ? "no base branch found"
      : baseCommit === undefined
        ? `${base} does not resolve to a commit`
        : behind === null
          ? `could not be compared with ${base}`
          : undefined;
  const tested: TestedCommit = {
    commit: head,
    short: short(head),
    base,
    ...(baseCommit === undefined ? {} : { baseCommit }),
    ahead,
    behind,
    ...(note === undefined ? {} : { note }),
  };
  if (expectBase === undefined) return { tested };
  const refuse = (headline: string) => ({ tested, refusal: { headline } });
  if (baseCommit === undefined)
    return refuse(
      `check: --expect-base ${expectBase} does not resolve to a commit${fetchFailed ? ` (${record.reason})` : ""}`,
    );
  if (fetchFailed)
    return refuse(
      `check: could not fetch ${base} (${record.reason}); cannot confirm HEAD ${short(head)} contains it`,
    );
  const against = `${base} (${short(baseCommit)})`;
  if (behind === null || ahead === null)
    return refuse(
      `check: HEAD ${short(head)} could not be compared with ${against}`,
    );
  if (behind > 0)
    return refuse(
      `check: HEAD ${short(head)} is ${commits(behind)} behind ${against}, ${ahead} ahead; --expect-base requires HEAD to contain it`,
    );
  if (ahead > 0) {
    const outside = await outsideOverlay({ directory, baseCommit, head, git });
    if (outside !== undefined)
      return refuse(
        `check: HEAD ${short(head)} is ${commits(ahead)} ahead of ${against}; ${outside}`,
      );
  }
  return { tested };
}

/**
 * The remote-tracking branch behind a ref (`origin` and `origin/HEAD` name
 * one too), so the fetch refreshes what the counts read; else the ref itself.
 */
async function trackingRef(
  git: GitRead,
  directory: string,
  ref: string,
): Promise<string> {
  const full = await read(git, directory, [
    "rev-parse",
    "--symbolic-full-name",
    "--verify",
    "--quiet",
    "--end-of-options",
    ref,
  ]);
  return full?.startsWith("refs/remotes/") ? full : ref;
}

async function read(
  git: GitRead,
  directory: string,
  args: string[],
): Promise<string | undefined> {
  try {
    return (await git(directory, args)).trim();
  } catch {
    return undefined;
  }
}

/**
 * Why the commits on top of the base are not overlay commits, or undefined
 * when every one touches only the project's `.idiom/`. Merges use the
 * combined diff (`-c`): only paths the merge itself changed, so merging an
 * advanced base into the overlay branch passes. `-c` cannot see a merge that
 * kept its own side of the base's changes, so the end states are compared too.
 */
async function outsideOverlay(options: {
  directory: string;
  baseCommit: string;
  head: string;
  git: GitRead;
}): Promise<string | undefined> {
  const { directory, baseCommit, head, git } = options;
  const diff = [
    "--no-renames",
    "--no-relative",
    "--ignore-submodules=none",
    "--name-only",
  ];
  const plainPaths = ["-c", "core.quotePath=false"];
  let prefix: string;
  let log: string;
  let changed: string;
  try {
    prefix = (await git(directory, ["rev-parse", "--show-prefix"])).trim();
    log = await git(directory, [
      ...plainPaths,
      "-c",
      "log.showSignature=false",
      "log",
      "-c",
      ...diff,
      "--format=commit:%H",
      `${baseCommit}..${head}`,
      "--",
    ]);
    changed = await git(directory, [
      ...plainPaths,
      "diff",
      ...diff,
      baseCommit,
      head,
      "--",
    ]);
  } catch {
    return "the commits on top could not be read";
  }
  const overlay = `${prefix}.idiom/`;
  let commit = "";
  for (const line of log.split("\n")) {
    const opened = /^commit:([0-9a-f]{40,64})$/.exec(line)?.[1];
    if (opened !== undefined) commit = opened;
    else if (line !== "" && !line.startsWith(overlay))
      return `commit ${short(commit)} changes files outside ${overlay} (${line})`;
  }
  const path = changed
    .split("\n")
    .find((line) => line !== "" && !line.startsWith(overlay));
  return path === undefined
    ? undefined
    : `its files differ from the base outside ${overlay} (${path})`;
}

/**
 * The record for the commit a run was captured from. `--from`, `--latest`
 * and `--ref` test a commit other than HEAD: recounted against the same base
 * commit, never fetched.
 */
export async function retested(
  tested: TestedCommit,
  commit: string,
  directory: string,
  git: GitRead = readGit,
): Promise<TestedCommit> {
  if (commit === tested.commit) return tested;
  const { note: _, ...rest } = tested;
  if (!/^[0-9a-f]{40,64}$/.test(commit))
    return {
      ...rest,
      commit: null,
      short: null,
      ahead: null,
      behind: null,
      note: "the run records no commit",
    };
  const named = { ...rest, commit, short: short(commit) };
  // No base to count against: the reason it is missing still holds.
  if (tested.baseCommit === undefined)
    return { ...tested, commit, short: short(commit) };
  const counts = await read(git, directory, [
    "rev-list",
    "--left-right",
    "--count",
    `${commit}...${tested.baseCommit}`,
  ]);
  const [ahead, behind] = (counts ?? "").split(/\s+/).map(Number);
  if (counts === undefined || ahead === undefined || behind === undefined)
    return {
      ...named,
      ahead: null,
      behind: null,
      note: `not in this repository, so not compared with ${tested.base}`,
    };
  return { ...named, ahead, behind };
}

/** The tested commit in one line; `code` wraps SHAs and refs for Markdown. */
export function testedText(
  tested: TestedCommit,
  code: (part: string) => string = (part) => part,
): string {
  if (tested.short === null)
    return `commit unknown (${tested.note ?? "no commit recorded"})`;
  if (
    tested.base === null ||
    tested.baseCommit === undefined ||
    tested.behind === null
  )
    return `${code(tested.short)}; ${tested.note ?? "not compared"}`;
  return `${code(tested.short)} on ${code(tested.base)} (${code(short(tested.baseCommit))}): ${tested.behind} behind, ${tested.ahead} ahead`;
}

export function expectBaseFailure(
  refusal: ExpectBaseRefusal,
  ref: string,
): RunFailure {
  return new RunFailure({
    stage: "preflight",
    cause: "stale-tree",
    headline: refusal.headline,
    hint: `update the checkout to ${ref}, then run the check again`,
  });
}
