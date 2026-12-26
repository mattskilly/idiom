import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defaultBranch, type GitRead, readGit } from "../changed/git.js";
import { oneLine } from "../unattended/condition.js";

const exec = promisify(execFile);

/** What a nightly run checked: its HEAD, the base and how far apart they are. */
export type CheckoutRecord = {
  /** Full SHA of HEAD. */
  head: string;
  /** The base ref's display name, e.g. "origin/main"; null when none was found. */
  base: string | null;
  /** Full SHA the counts were taken against, when the base resolved. */
  baseCommit?: string | undefined;
  /** Commits on the base not in HEAD; null when the base did not resolve. */
  behind: number | null;
  /** Commits in HEAD not on the base; null when the base did not resolve. */
  ahead: number | null;
  /** Whether `git fetch` for the base succeeded this run. */
  fetched: boolean;
  /** Why fetched is false. */
  reason?: string | undefined;
};

export type FetchBase = (
  repository: string,
  remote: string,
  branch: string,
  timeoutMs: number,
) => Promise<void>;

export const FETCH_TIMEOUT_MS = 30_000;

export const fetchBase: FetchBase = async (
  repository,
  remote,
  branch,
  timeoutMs,
) => {
  await exec("git", ["fetch", "--quiet", "--end-of-options", remote, branch], {
    cwd: repository,
    timeout: timeoutMs,
    // An unattended run never waits on a credential prompt.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
};

/**
 * Resolve the checkout nightly is about to check: HEAD, the base it should
 * match (nightly.base, else the remote HEAD), fetched first so `behind` is
 * current unless `refresh` is false. Never throws; undefined outside a Git
 * repository.
 */
export async function resolveCheckout(options: {
  directory: string;
  base?: string | undefined;
  git?: GitRead | undefined;
  fetch?: FetchBase | undefined;
  timeoutMs?: number | undefined;
  /** False counts against the refs already here and never fetches. */
  refresh?: boolean | undefined;
}): Promise<CheckoutRecord | undefined> {
  const git = options.git ?? readGit;
  const optional = async (cwd: string, args: string[]) => {
    try {
      return (await git(cwd, args)).trim();
    } catch {
      return undefined;
    }
  };
  const repository = await optional(options.directory, [
    "rev-parse",
    "--show-toplevel",
  ]);
  if (!repository) return undefined;
  const head = await optional(repository, [
    "rev-parse",
    "--verify",
    "HEAD^{commit}",
  ]);
  if (!head) return undefined;
  const remotes = new Set(
    ((await optional(repository, ["remote"])) ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
  let ref = options.base;
  if (ref === undefined) {
    let branch: string | undefined;
    try {
      branch = await defaultBranch(repository, git);
    } catch {
      branch = undefined;
    }
    // A clone without origin/HEAD (CI checkouts) has a local main that is
    // HEAD itself; origin/<branch> is the base it should match.
    if (branch?.startsWith("refs/heads/") && remotes.has("origin"))
      branch = `refs/remotes/origin/${branch.slice("refs/heads/".length)}`;
    ref = branch;
  }
  if (ref === undefined)
    return {
      head,
      base: null,
      behind: null,
      ahead: null,
      fetched: false,
      reason: "no base branch found; set nightly.base",
    };
  const base = ref.replace(/^refs\/(remotes|heads)\//, "");
  let fetched = false;
  let reason: string | undefined;
  const slash = base.indexOf("/");
  const remote = slash > 0 ? base.slice(0, slash) : undefined;
  const refresh = options.refresh !== false;
  const isLocalBranch =
    refresh &&
    (ref.startsWith("refs/heads/") ||
      (!ref.startsWith("refs/remotes/") &&
        (await optional(repository, [
          "rev-parse",
          "--verify",
          "--quiet",
          `refs/heads/${base}`,
        ])) !== undefined));
  if (!refresh) reason = undefined;
  else if (isLocalBranch)
    reason = `${base} is a local branch; nothing to fetch`;
  else if (remote === undefined || !remotes.has(remote))
    reason = `no remote named ${remote ?? base}`;
  else {
    const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
    try {
      // The default refspec moves refs/remotes/<remote>/<branch>; a custom
      // one may not, so the counts read the tracking ref either way (never
      // FETCH_HEAD, which concurrent runs share).
      await (options.fetch ?? fetchBase)(
        repository,
        remote,
        base.slice(slash + 1),
        timeoutMs,
      );
      fetched = true;
    } catch (error) {
      reason = fetchFailure(error, timeoutMs);
    }
  }
  const baseCommit = await optional(repository, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  const counts =
    baseCommit === undefined
      ? undefined
      : await optional(repository, [
          "rev-list",
          "--left-right",
          "--count",
          `HEAD...${baseCommit}`,
        ]);
  const [ahead, behind] = (counts ?? "").split(/\s+/).map(Number);
  const known =
    counts !== undefined && Number.isInteger(ahead) && Number.isInteger(behind);
  return {
    head,
    base,
    ...(baseCommit === undefined ? {} : { baseCommit }),
    behind: known ? (behind as number) : null,
    ahead: known ? (ahead as number) : null,
    fetched,
    ...(reason === undefined
      ? baseCommit === undefined
        ? { reason: `${base} does not resolve to a commit` }
        : {}
      : {
          reason:
            baseCommit === undefined
              ? `${reason}; ${base} does not resolve to a commit`
              : reason,
        }),
  };
}

function fetchFailure(error: unknown, timeoutMs: number): string {
  const failed = error as {
    killed?: boolean;
    signal?: string | null;
    stderr?: string;
    message?: string;
  };
  if (failed.killed === true || failed.signal === "SIGTERM")
    return `git fetch timed out after ${Math.round(timeoutMs / 1000)}s`;
  const line = (failed.stderr ?? "")
    .split("\n")
    .map((entry) => entry.trim())
    .find(Boolean);
  return oneLine(
    line ??
      (error instanceof Error ? error.message.split("\n")[0] : String(error)) ??
      "git fetch failed",
  );
}

/** The stale-checkout warning, or undefined when HEAD is not behind. */
export function staleWarning(
  record: CheckoutRecord | undefined,
): string | undefined {
  if (record === undefined || record.behind === null || record.behind <= 0)
    return undefined;
  return `checkout is ${record.behind} commit${record.behind === 1 ? "" : "s"} behind ${record.base}; findings may already be fixed there`;
}

/** One header line naming what was checked against what. */
export function checkoutLine(record: CheckoutRecord): string {
  const head = record.head.slice(0, 12);
  if (record.base === null)
    return `checkout: ${head}; no base (${record.reason ?? "unknown"})`;
  const against =
    record.baseCommit === undefined
      ? record.base
      : `${record.base} (${record.baseCommit.slice(0, 12)})`;
  const counts =
    record.behind === null
      ? "not compared"
      : `${record.behind} behind, ${record.ahead} ahead`;
  return `checkout: ${head} vs ${against}: ${counts}${record.fetched ? "" : `; not fetched: ${record.reason ?? "unknown"}`}`;
}
