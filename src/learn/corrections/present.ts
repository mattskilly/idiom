import { type GitRead, readGit } from "../../changed/git.js";
import { readCorrectionDecisions } from "../../decisions/log.js";
import { correctionSettings } from "./origin.js";
import { isAnswered, pendingUnlocked } from "./scan.js";
import type { CorrectionProposal } from "./schema.js";
import {
  correctionsDirectory,
  readAnchors,
  readDelivery,
  readQueue,
  withCorrectionsLock,
  writeDelivery,
} from "./store.js";

export const BATCH_SIZE = 3;
export const BATCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type CorrectionsStatus =
  | "listed"
  | "shown"
  | "empty"
  | "throttled"
  | "disabled";

export type CorrectionsReport = {
  status: CorrectionsStatus;
  proposals: CorrectionProposal[];
  /** Pending proposals, shown or not. */
  pending: number;
  diagnostics: string[];
  /** Listing only: whether any verified origin is recorded yet. */
  anchors?: number | undefined;
};

/**
 * The unprompted daily batch: at most three proposals, at least a day after
 * the previous non-empty batch, never-shown first. An empty or throttled
 * claim spends nothing and carries no proposal text. Its only callers are the
 * interactive bare `idiom` and `learn --corrections --batch`.
 */
export async function claimBatch(options: {
  projectDirectory: string;
  now?: Date | undefined;
  git?: GitRead | undefined;
}): Promise<CorrectionsReport> {
  const settings = await correctionSettings(options.projectDirectory);
  if (!settings.enabled)
    return { status: "disabled", proposals: [], pending: 0, diagnostics: [] };
  const git = options.git ?? readGit;
  const now = options.now ?? new Date();
  const directory = await correctionsDirectory(options.projectDirectory, git);
  return withCorrectionsLock(directory, async () => {
    const delivery = await readDelivery(directory);
    // Within a day of the last batch nothing can be shown: skip the scan and
    // count the queue the last scan left, less anything answered since.
    if (
      delivery.lastBatchAt !== undefined &&
      now.getTime() - Date.parse(delivery.lastBatchAt) < BATCH_INTERVAL_MS
    ) {
      const answered = await readCorrectionDecisions(options.projectDirectory);
      const pending = (await readQueue(directory)).filter(
        (proposal) => !isAnswered(proposal, answered),
      ).length;
      return pending === 0
        ? { status: "empty", proposals: [], pending, diagnostics: [] }
        : { status: "throttled", proposals: [], pending, diagnostics: [] };
    }
    const { proposals, diagnostics } = await pendingUnlocked({
      projectDirectory: options.projectDirectory,
      directory,
      agentAuthors: settings.agentAuthors,
      git,
    });
    const pending = proposals.length;
    if (pending === 0)
      return { status: "empty", proposals: [], pending, diagnostics };
    const order = (proposal: CorrectionProposal) =>
      delivery.shownAt[proposal.id] ?? "";
    const chosen = [...proposals]
      .sort(
        (a, b) => order(a).localeCompare(order(b)) || a.id.localeCompare(b.id),
      )
      .slice(0, BATCH_SIZE);
    const stamp = now.toISOString();
    const live = new Set(proposals.map((proposal) => proposal.id));
    await writeDelivery(directory, {
      version: 1,
      lastBatchAt: stamp,
      shownAt: {
        ...Object.fromEntries(
          Object.entries(delivery.shownAt).filter(([id]) => live.has(id)),
        ),
        ...Object.fromEntries(chosen.map((proposal) => [proposal.id, stamp])),
      },
    });
    return { status: "shown", proposals: chosen, pending, diagnostics };
  });
}

/** Every pending proposal; never throttled and writes no delivery state. */
export async function listCorrections(options: {
  projectDirectory: string;
  git?: GitRead | undefined;
}): Promise<CorrectionsReport> {
  const settings = await correctionSettings(options.projectDirectory);
  const git = options.git ?? readGit;
  const directory = await correctionsDirectory(options.projectDirectory, git);
  return withCorrectionsLock(directory, async () => {
    const { proposals, diagnostics } = await pendingUnlocked({
      projectDirectory: options.projectDirectory,
      directory,
      agentAuthors: settings.agentAuthors,
      git,
    });
    return {
      status: "listed",
      proposals,
      pending: proposals.length,
      diagnostics,
      anchors: (await readAnchors(directory)).length,
    };
  });
}

const short = (sha: string) => sha.slice(0, 7);

/** One proposal as a question, with the commands that answer it. */
export function renderProposal(proposal: CorrectionProposal): string[] {
  const origin = proposal.landed
    ? `landed in ${short(proposal.originSha)} from agent commit ${short(proposal.agentSha)}`
    : `agent commit ${short(proposal.originSha)}`;
  return [
    `- ${proposal.id}: ${proposal.statement}`,
    `  You changed this in ${short(proposal.humanSha)} after ${origin} (verified at ${short(proposal.verifiedSha)}). Remember it?`,
    `  idiom learn --accept-correction ${proposal.id} --reason "<why>"`,
    `  idiom learn --decline-correction ${proposal.id} --reason "<why>"`,
  ];
}

export function renderCorrections(report: CorrectionsReport): string {
  const lines: string[] = [];
  if (report.status === "disabled")
    return 'Correction learning is off. Turn it on with "learn": { "corrections": { "enabled": true } } in .idiom/project.json.';
  if (report.status === "throttled")
    return `${report.pending} learned correction(s) pending; the next batch is due within a day. List them now with \`idiom learn --corrections\`.`;
  if (report.proposals.length === 0) {
    lines.push("No learned corrections pending.");
    if (report.status === "listed" && report.anchors === 0)
      lines.push(
        'No verified agent change is recorded yet: enable "learn": { "corrections": { "enabled": true } } in .idiom/project.json, then a passed gate or verify records one.',
      );
  } else {
    lines.push(
      report.status === "shown"
        ? `Learned from your edits (${report.proposals.length} of ${report.pending} pending):`
        : `Learned corrections pending (${report.pending}):`,
    );
    for (const proposal of report.proposals)
      lines.push(...renderProposal(proposal));
  }
  for (const diagnostic of report.diagnostics)
    lines.push(`note: ${diagnostic}`);
  return lines.join("\n");
}
