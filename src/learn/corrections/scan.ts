import { isAncestor, resolveCommit } from "../../attribution/git.js";
import { type GitRead, readGit } from "../../changed/git.js";
import { readCorrectionDecisions } from "../../decisions/log.js";
import type { CorrectionDecision } from "../../schemas/decision.js";
import {
  agentBlobsOffHead,
  blobAt,
  byAgent,
  firstParentHistory,
  type HistoryCommit,
  mergedCommits,
} from "./authors.js";
import { correctionSettings, projectLocation, valuesAt } from "./origin.js";
import {
  type Anchor,
  type AnchoredValue,
  type CorrectionProposal,
  correctionStatement,
  type Occurrence,
  proposalIdentity,
  type ScanMarker,
  sortOccurrences,
} from "./schema.js";
import {
  anchorsDigest,
  correctionsDirectory,
  readAnchors,
  readQueueFile,
  withCorrectionsLock,
  writeAnchors,
  writeQueue,
} from "./store.js";

/** Commits touching an anchored path read per value, past its origin. */
export const MAX_COMMITS_PER_VALUE = 200;

export type ScanResult = {
  proposals: CorrectionProposal[];
  diagnostics: string[];
};

type Values = Map<string, { category: string; value: string }>;

/**
 * Find later human corrections of anchored agent values on HEAD's
 * first-parent history, refresh the queue and return what is pending.
 * Callers hold the corrections lock.
 */
export async function scanUnlocked(options: {
  projectDirectory: string;
  directory: string;
  agentAuthors: string[];
  git: GitRead;
  /** Test seam; the bound is fixed in use. */
  maxCommitsPerValue?: number | undefined;
}): Promise<ScanResult> {
  const { git, directory } = options;
  const bound = options.maxCommitsPerValue ?? MAX_COMMITS_PER_VALUE;
  // One line per distinct note, however many values share it.
  const notes = new Set<string>();
  const diagnostics = {
    push: (line: string) => notes.add(line),
  };
  const anchors = await readAnchors(directory);
  const { repository } = await projectLocation(options.projectDirectory, git);
  const head = await resolveCommit(repository, "HEAD", git);
  const agentAuthors = normalisedAuthors(options.agentAuthors);
  const finish = async (
    proposals: CorrectionProposal[],
    diagnostics: string[],
  ): Promise<ScanResult> => {
    if (head === undefined) await writeQueue(directory, proposals);
    else
      await writeQueue(directory, proposals, {
        scanned: {
          head,
          anchors: await anchorsDigest(directory),
          agentAuthors,
        },
        diagnostics,
      });
    return { proposals, diagnostics };
  };
  if (head === undefined || anchors.length === 0) return finish([], []);
  const cache = new Map<string, Values>();
  const histories = new Map<string, HistoryCommit[]>();
  const history = async (revisions: string[]) => {
    const key = revisions.join(" ");
    let found = histories.get(key);
    if (found === undefined) {
      found = await firstParentHistory(repository, revisions, git);
      histories.set(key, found);
    }
    return found;
  };
  type Found = {
    occurrence: Occurrence;
    category: AnchoredValue["category"];
    humanSha: string;
    originSha: string;
    agentSha: string;
    landed: boolean;
    verifiedSha: string;
  };
  const found = new Map<string, Found>();
  let anchorsChanged = false;
  // One first-parent read covers every landed-origin search this scan.
  const oldest = Math.min(
    ...anchors.flatMap((anchor) =>
      anchor.values.map((value) => value.agentCommittedAt),
    ),
  );
  let landing: Promise<HistoryCommit[]> | undefined;
  const sinceOldest = () => {
    landing ??= history([`--max-age=${oldest}`, head]);
    return landing;
  };
  // Candidate verified landings, indexed by path, subject and value. Equality
  // alone is not a landing: a person can restore an earlier agent's value.
  const verified = new Map<string, AnchoredValue[]>();
  for (const anchor of anchors)
    for (const value of anchor.values) {
      const key = [value.path, value.subject, value.value].join("\0");
      verified.set(key, [...(verified.get(key) ?? []), value]);
    }
  const ancestry = new Map<string, Promise<boolean>>();
  const onHead = (sha: string) => {
    let known = ancestry.get(sha);
    if (known === undefined) {
      known = isAncestor(repository, sha, head, git);
      ancestry.set(sha, known);
    }
    return known;
  };
  const sides = new Map<string, Promise<HistoryCommit[]>>();
  /** A commit that lands another agent's change rather than a person's. */
  const landsAgentWork = async (
    commit: HistoryCommit,
    value: AnchoredValue,
    after: string,
  ) => {
    const alreadyLanded = new Set<string>();
    for (const candidate of verified.get(
      [value.path, value.subject, after].join("\0"),
    ) ?? []) {
      const origin = await originOf(candidate);
      if (origin?.sha === commit.sha) return true;
      if (origin !== undefined) alreadyLanded.add(candidate.agentSha);
    }
    const key = `${commit.sha}\0${value.path}`;
    let side = sides.get(key);
    if (side === undefined) {
      side = mergedCommits(repository, commit, value.path, git);
      sides.set(key, side);
    }
    if ((await side).some((merged) => byAgent(merged, options.agentAuthors)))
      return true;
    return landsAgentBranch(commit, value.path, alreadyLanded);
  };

  /**
   * A person's squash of an unanchored agent branch: the commit leaves the
   * file exactly as an agent commit on a branch HEAD does not contain left
   * it. Decided once per path per scan; a deleted branch is not seen.
   */
  const offHead = new Map<string, Promise<Map<string, Set<string>>>>();
  const landsAgentBranch = async (
    commit: HistoryCommit,
    path: string,
    alreadyLanded: Set<string>,
  ) => {
    if (commit.parents.length !== 1) return false;
    let blobs = offHead.get(path);
    if (blobs === undefined) {
      blobs = agentBlobsOffHead(repository, path, options.agentAuthors, git);
      offHead.set(path, blobs);
    }
    if ((await blobs).size === 0) return false;
    const blob = await blobOf(commit.sha, path);
    if (blob === undefined) return false;
    return [...((await blobs).get(blob) ?? [])].some(
      (agentSha) => !alreadyLanded.has(agentSha),
    );
  };
  const blobs = new Map<string, Promise<string | undefined>>();
  const blobOf = (revision: string, path: string) => {
    const key = `${revision}\0${path}`;
    let found = blobs.get(key);
    if (found === undefined) {
      found = blobAt(repository, revision, path, git);
      blobs.set(key, found);
    }
    return found;
  };

  const at = async (revision: string | undefined, value: AnchoredValue) => {
    const values = await valuesAt(repository, revision, value.path, git, cache);
    return values === undefined
      ? { missing: true as const }
      : { missing: false as const, value: values.get(value.subject)?.value };
  };

  /**
   * True when the commit added or removed siblings of the value's subject,
   * or moved the old value to a sibling: positional keys shifted, so a
   * different value there is not a change to this one.
   */
  const shifted = async (commit: HistoryCommit, value: AnchoredValue) => {
    const before = await valuesAt(
      repository,
      commit.parents[0],
      value.path,
      git,
      cache,
    );
    const after = await valuesAt(
      repository,
      commit.sha,
      value.path,
      git,
      cache,
    );
    if (before === undefined || after === undefined) return false;
    const shape = subjectShape(value.subject);
    if (shape === value.subject) return false;
    const siblings = (values: Values) =>
      [...values.keys()].filter((subject) => subjectShape(subject) === shape);
    const was = siblings(before);
    const now = siblings(after);
    if (was.length !== now.length) return true;
    const replacement = after.get(value.subject)?.value;
    return now.some((subject) => {
      if (subject === value.subject) return false;
      const was = before.get(subject)?.value;
      const is = after.get(subject)?.value;
      // The old value moved onto a sibling, or the new one moved off one.
      return (
        (is === value.value && was !== value.value) ||
        (replacement !== undefined && was === replacement && is !== replacement)
      );
    });
  };

  const findOrigin = async (
    value: AnchoredValue,
  ): Promise<{ sha: string; landed: boolean } | undefined> => {
    if (
      value.originSha !== undefined &&
      value.originSha !== value.agentSha &&
      (await onHead(value.originSha))
    )
      return { sha: value.originSha, landed: true };
    if (await onHead(value.agentSha))
      return { sha: value.agentSha, landed: false };
    let touched = 0;
    for (const commit of await sinceOldest()) {
      if (commit.committedAt < value.agentCommittedAt) continue;
      if (!commit.files.includes(value.path)) continue;
      if (++touched > bound) break;
      const now = await at(commit.sha, value);
      if (now.missing || now.value !== value.value) continue;
      const before = await at(commit.parents[0], value);
      if (!before.missing && before.value === value.value) continue;
      return { sha: commit.sha, landed: true };
    }
    return undefined;
  };
  const origins = new Map<
    AnchoredValue,
    Promise<{ sha: string; landed: boolean } | undefined>
  >();
  const originOf = (value: AnchoredValue) => {
    let origin = origins.get(value);
    if (origin === undefined) {
      origin = findOrigin(value);
      origins.set(value, origin);
    }
    return origin;
  };

  for (const anchor of anchors)
    for (const value of anchor.values) {
      // Old flags carry no history, so reconsider them rather than losing a
      // correction on a different branch. Consumption is shared only where
      // the consuming commit is an ancestor of the scanned HEAD.
      if (value.spent !== undefined) {
        delete value.spent;
        anchorsChanged = true;
      }
      if (value.spentAt !== undefined && (await onHead(value.spentAt)))
        continue;
      let origin: { sha: string; landed: boolean } | undefined;
      try {
        origin = await originOf(value);
      } catch (error) {
        diagnostics.push(
          `${value.path}: cannot read history (${error instanceof Error ? error.message : String(error)})`,
        );
        continue;
      }
      if (origin === undefined) {
        diagnostics.push(
          `${value.path}: the verified agent change was not found on this branch's history; nothing to learn from it here`,
        );
        continue;
      }
      if (value.originSha !== origin.sha) {
        value.originSha = origin.sha;
        value.landed = origin.landed;
        anchorsChanged = true;
      }
      let touched = 0;
      for (const commit of await history([`${origin.sha}..${head}`])) {
        if (!commit.files.includes(value.path)) continue;
        if (++touched > bound) {
          diagnostics.push(
            `${value.path}: stopped after ${bound} commits touching it; later corrections are not read`,
          );
          break;
        }
        const before = await at(commit.parents[0], value);
        if (before.missing || before.value !== value.value) continue;
        const now = await at(commit.sha, value);
        if (!now.missing && now.value === value.value) continue;
        if (
          !now.missing &&
          now.value !== undefined &&
          (await shifted(commit, value))
        ) {
          diagnostics.push(
            `${value.path}: elements were added or removed in ${commit.sha.slice(0, 7)}; values that moved are not read as corrections`,
          );
          value.spentAt = commit.sha;
          anchorsChanged = true;
          break;
        }
        // Ownership of the value ends here, whoever changed it.
        if (now.missing) {
          diagnostics.push(
            `${value.path}: removed in ${commit.sha.slice(0, 7)}; nothing to learn`,
          );
          value.spentAt = commit.sha;
          anchorsChanged = true;
        } else if (
          now.value === undefined ||
          byAgent(commit, options.agentAuthors) ||
          (await landsAgentWork(commit, value, now.value))
        ) {
          value.spentAt = commit.sha;
          anchorsChanged = true;
        } else {
          const occurrence = {
            path: value.path,
            subject: value.subject,
            before: value.value,
            after: now.value,
          };
          found.set(`${value.path}\0${value.subject}\0${commit.sha}`, {
            occurrence,
            category: value.category,
            humanSha: commit.sha,
            originSha: origin.sha,
            agentSha: value.agentSha,
            landed: origin.landed,
            verifiedSha: anchor.verifiedSha,
          });
        }
        break;
      }
    }

  // One proposal per file, substitution, correcting commit and origin.
  const groups = new Map<string, Found[]>();
  for (const item of found.values()) {
    const key = [
      item.occurrence.path,
      item.category,
      item.occurrence.before,
      item.occurrence.after,
      item.humanSha,
      item.originSha,
    ].join("\0");
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const answered = await readCorrectionDecisions(options.projectDirectory);
  const proposals: CorrectionProposal[] = [];
  for (const items of groups.values()) {
    const [first] = items;
    if (first === undefined) continue;
    const occurrences = sortOccurrences(items.map((item) => item.occurrence));
    const identity = proposalIdentity({
      category: first.category,
      occurrences,
      humanSha: first.humanSha,
      originSha: first.originSha,
    });
    const proposal: CorrectionProposal = {
      ...identity,
      category: first.category,
      statement: correctionStatement(occurrences),
      occurrences,
      humanSha: first.humanSha,
      originSha: first.originSha,
      agentSha: first.agentSha,
      landed: first.landed,
      verifiedSha: first.verifiedSha,
    };
    if (!isAnswered(proposal, answered)) proposals.push(proposal);
  }
  proposals.sort((a, b) => a.id.localeCompare(b.id));
  if (anchorsChanged) await writeAnchors(directory, anchors as Anchor[]);
  return finish(proposals, [...notes]);
}

function normalisedAuthors(agentAuthors: readonly string[]): string[] {
  return [
    ...new Set(agentAuthors.map((entry) => entry.trim().toLowerCase())),
  ].sort();
}

/**
 * The pending proposals, rescanning only when HEAD, the anchors or the
 * configured agent authors changed since the last scan; otherwise the queue
 * stands (less anything answered since) and no history is read. Callers
 * hold the corrections lock.
 */
export async function pendingUnlocked(options: {
  projectDirectory: string;
  directory: string;
  agentAuthors: string[];
  git: GitRead;
}): Promise<ScanResult> {
  const queue = await readQueueFile(options.directory);
  const marker: ScanMarker | undefined = queue.scanned;
  if (marker !== undefined) {
    const { repository } = await projectLocation(
      options.projectDirectory,
      options.git,
    );
    const head = await resolveCommit(repository, "HEAD", options.git);
    if (
      head === marker.head &&
      (await anchorsDigest(options.directory)) === marker.anchors &&
      JSON.stringify(normalisedAuthors(options.agentAuthors)) ===
        JSON.stringify(marker.agentAuthors)
    ) {
      const answered = await readCorrectionDecisions(options.projectDirectory);
      return {
        proposals: queue.proposals.filter(
          (proposal) => !isAnswered(proposal, answered),
        ),
        diagnostics: queue.diagnostics ?? [],
      };
    }
  }
  return scanUnlocked(options);
}

/** A subject with its positional indexes erased: what its siblings share. */
export function subjectShape(subject: string): string {
  return subject.replace(/\[\d+\]/g, "[]").replace(/ #\d+$/, "");
}

/** Answered by id (either way), or already remembered by an accept. */
export function isAnswered(
  proposal: CorrectionProposal,
  answered: readonly CorrectionDecision[],
): boolean {
  if (
    answered.some((record) => record.findingId === `correction:${proposal.id}`)
  )
    return true;
  return answered.some(
    (record) =>
      record.outcome === "accept" &&
      proposal.occurrences.every((occurrence) =>
        record.subject.occurrences.some(
          (covered) =>
            covered.path === occurrence.path &&
            covered.subject === occurrence.subject &&
            covered.after === occurrence.after,
        ),
      ),
  );
}

/** Scan under the corrections lock. */
export async function scanCorrections(options: {
  projectDirectory: string;
  git?: GitRead | undefined;
  maxCommitsPerValue?: number | undefined;
}): Promise<ScanResult> {
  const git = options.git ?? readGit;
  const settings = await correctionSettings(options.projectDirectory);
  const directory = await correctionsDirectory(options.projectDirectory, git);
  return withCorrectionsLock(directory, () =>
    scanUnlocked({
      projectDirectory: options.projectDirectory,
      directory,
      agentAuthors: settings.agentAuthors,
      git,
      maxCommitsPerValue: options.maxCommitsPerValue,
    }),
  );
}
