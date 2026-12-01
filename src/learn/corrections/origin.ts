import { readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { resolveCommit } from "../../attribution/git.js";
import { type GitRead, readGit } from "../../changed/git.js";
import { fileAt } from "../../integrity/git.js";
import { byAgent, firstParentHistory, type HistoryCommit } from "./authors.js";
import { eligiblePath, extractValues } from "./extract.js";
import type { AnchoredValue } from "./schema.js";
import {
  correctionsDirectory,
  MAX_ANCHORS,
  readAnchors,
  withCorrectionsLock,
  writeAnchors,
} from "./store.js";

const MAX_AGENT_COMMITS = 50;
const MAX_VALUES = 500;

export type CorrectionSettings = {
  enabled: boolean;
  agentAuthors: string[];
  nonUi: string[];
};

/**
 * The project's `learn.corrections` settings, read straight from
 * `.idiom/project.json` so a disabled project costs one file read and no Git.
 */
export async function correctionSettings(
  projectDirectory: string,
): Promise<CorrectionSettings> {
  let raw: unknown;
  try {
    raw = JSON.parse(
      await readFile(join(projectDirectory, ".idiom", "project.json"), "utf8"),
    );
  } catch {
    return { enabled: false, agentAuthors: [], nonUi: [] };
  }
  const project = (raw ?? {}) as {
    learn?: { corrections?: { enabled?: unknown; agentAuthors?: unknown } };
    checks?: { gate?: { nonUi?: unknown } };
  };
  const corrections = project.learn?.corrections;
  const strings = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  return {
    enabled: corrections?.enabled === true,
    agentAuthors: strings(corrections?.agentAuthors),
    nonUi: strings(project.checks?.gate?.nonUi),
  };
}

/** The repository top level and the project's prefix inside it ("" at root). */
export async function projectLocation(
  projectDirectory: string,
  git: GitRead,
): Promise<{ repository: string; prefix: string }> {
  const repository = (
    await git(projectDirectory, ["rev-parse", "--show-toplevel"])
  ).trim();
  const prefix = relative(
    await realpath(repository),
    await realpath(projectDirectory),
  )
    .split(sep)
    .join("/");
  return { repository, prefix };
}

/** The project-relative path of a repository path, or undefined outside it. */
export function withinProject(
  path: string,
  prefix: string,
): string | undefined {
  if (prefix === "") return path;
  return path.startsWith(`${prefix}/`)
    ? path.slice(prefix.length + 1)
    : undefined;
}

/** Subject → value at a revision; empty when the file is absent or skipped. */
export async function valuesAt(
  repository: string,
  revision: string | undefined,
  path: string,
  git: GitRead,
  cache?: Map<string, Map<string, { category: string; value: string }>>,
): Promise<Map<string, { category: string; value: string }> | undefined> {
  if (revision === undefined) return new Map();
  const key = `${revision}\0${path}`;
  const cached = cache?.get(key);
  if (cached !== undefined) return cached;
  const text = await fileAt(repository, revision, path, git);
  let result: Map<string, { category: string; value: string }> | undefined;
  if (text === undefined) result = undefined;
  else {
    const extraction = await extractValues(path, text);
    result = new Map(
      (extraction.values ?? []).map((value) => [
        value.subject,
        { category: value.category, value: value.value },
      ]),
    );
  }
  if (result !== undefined) cache?.set(key, result);
  return result;
}

/**
 * Record the agent-made design values a passed verification vouched for.
 * Never throws: a failure comes back as a warning line for the caller to
 * print, and a verification result never depends on it.
 */
export async function recordVerifiedOrigin(options: {
  projectDirectory: string;
  source: "gate" | "verify";
  commit: string;
  base?: string | undefined;
  git?: GitRead | undefined;
  now?: Date | undefined;
}): Promise<string | undefined> {
  try {
    const settings = await correctionSettings(options.projectDirectory);
    if (!settings.enabled) return undefined;
    const git = options.git ?? readGit;
    const { repository, prefix } = await projectLocation(
      options.projectDirectory,
      git,
    );
    const verified = await resolveCommit(repository, options.commit, git);
    if (verified === undefined) return undefined;
    const base =
      options.base === undefined
        ? undefined
        : await resolveCommit(repository, options.base, git);
    let agentCommits: HistoryCommit[];
    if (base !== undefined) {
      agentCommits = (
        await firstParentHistory(
          repository,
          [`${base}..${verified}`],
          git,
          MAX_AGENT_COMMITS,
        )
      ).filter((commit) => byAgent(commit, settings.agentAuthors));
    } else {
      // Without a base: the unbroken run of agent commits ending here.
      const recent = (
        await firstParentHistory(repository, [verified], git, MAX_AGENT_COMMITS)
      ).reverse();
      agentCommits = [];
      for (const commit of recent) {
        if (!byAgent(commit, settings.agentAuthors)) break;
        agentCommits.unshift(commit);
      }
    }
    if (agentCommits.length === 0) return undefined;
    const cache = new Map<
      string,
      Map<string, { category: string; value: string }>
    >();
    const owned = new Map<string, AnchoredValue>();
    for (const commit of agentCommits) {
      for (const path of commit.files) {
        const local = withinProject(path, prefix);
        if (local === undefined || !eligiblePath(local, settings.nonUi))
          continue;
        const after = await valuesAt(repository, commit.sha, path, git, cache);
        if (after === undefined) continue;
        const before =
          (await valuesAt(repository, commit.parents[0], path, git, cache)) ??
          new Map();
        const atVerified = await valuesAt(
          repository,
          verified,
          path,
          git,
          cache,
        );
        if (atVerified === undefined) continue;
        for (const [subject, value] of after) {
          if (before.get(subject)?.value === value.value) continue;
          if (atVerified.get(subject)?.value !== value.value) continue;
          owned.set(`${path}\0${subject}`, {
            path,
            subject,
            category: value.category as AnchoredValue["category"],
            value: value.value,
            agentSha: commit.sha,
            agentCommittedAt: commit.committedAt,
          });
        }
      }
    }
    const values = [...owned.values()].slice(0, MAX_VALUES);
    if (values.length === 0) return undefined;
    const directory = await correctionsDirectory(options.projectDirectory, git);
    await withCorrectionsLock(directory, async () => {
      const anchors = await readAnchors(directory);
      await writeAnchors(
        directory,
        [
          {
            verifiedSha: verified,
            recordedAt: (options.now ?? new Date()).toISOString(),
            source: options.source,
            agentShas: agentCommits.map((commit) => commit.sha),
            values,
          },
          ...anchors.filter((anchor) => anchor.verifiedSha !== verified),
        ].slice(0, MAX_ANCHORS),
      );
    });
    return undefined;
  } catch (error) {
    return `Warning: correction learning could not record this verified change: ${error instanceof Error ? error.message : String(error)}`;
  }
}
