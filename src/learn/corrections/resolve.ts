import { type GitRead, readGit } from "../../changed/git.js";
import {
  type ActorDependencies,
  newActor,
  resolveActor,
} from "../../decisions/actor.js";
import {
  appendCorrectionDecision,
  decisionLogPath,
  readCorrectionDecisions,
} from "../../decisions/log.js";
import { IdiomError } from "../../errors.js";
import type { CorrectionDecision } from "../../schemas/decision.js";
import { correctionSettings } from "./origin.js";
import { pendingUnlocked } from "./scan.js";
import {
  correctionsDirectory,
  readQueue,
  withCorrectionsLock,
  writeQueue,
} from "./store.js";

export type CorrectionAnswer = {
  record: CorrectionDecision;
  /** False when the same answer was already logged. */
  recorded: boolean;
  path: string;
};

/**
 * Record a person's answer to one pending proposal. The decision log is
 * written first, then the proposal leaves the queue; both under the
 * corrections lock. A repeated identical answer is a no-op; a conflicting
 * one is an error.
 */
export async function answerCorrection(options: {
  projectDirectory: string;
  id: string;
  outcome: "accept" | "decline";
  reason: string;
  git?: GitRead | undefined;
  now?: (() => Date) | undefined;
  actor?: ActorDependencies | undefined;
}): Promise<CorrectionAnswer> {
  const reason = options.reason.trim();
  if (reason === "")
    throw new IdiomError("a correction answer needs a non-blank --reason");
  const git = options.git ?? readGit;
  const directory = await correctionsDirectory(options.projectDirectory, git);
  const path = decisionLogPath(options.projectDirectory);
  return withCorrectionsLock(directory, async () => {
    const findingId = `correction:${options.id}`;
    const previous = (
      await readCorrectionDecisions(options.projectDirectory)
    ).find((record) => record.findingId === findingId);
    if (previous !== undefined) {
      if (previous.outcome !== options.outcome)
        throw new IdiomError(
          `${options.id} was already ${previous.outcome === "accept" ? "accepted" : "declined"}; a different answer would conflict`,
        );
      return { record: previous, recorded: false, path };
    }
    let queue = await readQueue(directory);
    let proposal = queue.find((item) => item.id === options.id);
    if (proposal === undefined) {
      // The shared queue describes the last checkout scanned. A sibling can
      // replace it while the person considers an answer, so reconstruct from
      // this checkout's history before rejecting the delivered id.
      const settings = await correctionSettings(options.projectDirectory);
      ({ proposals: queue } = await pendingUnlocked({
        projectDirectory: options.projectDirectory,
        directory,
        agentAuthors: settings.agentAuthors,
        git,
      }));
      proposal = queue.find((item) => item.id === options.id);
    }
    if (proposal === undefined)
      throw new IdiomError(
        `no pending correction ${options.id}; run \`idiom learn --corrections\` to list them`,
      );
    const record: CorrectionDecision = {
      at: (options.now?.() ?? new Date()).toISOString(),
      commit: proposal.humanSha,
      findingId,
      fingerprint: proposal.fingerprint,
      decision: "correction",
      outcome: options.outcome,
      subject: {
        category: proposal.category,
        statement: proposal.statement,
        occurrences: proposal.occurrences,
        evidence: {
          humanSha: proposal.humanSha,
          originSha: proposal.originSha,
          agentSha: proposal.agentSha,
          landed: proposal.landed,
          verifiedSha: proposal.verifiedSha,
        },
      },
      reason,
      ...newActor(
        await resolveActor({
          projectDirectory: options.projectDirectory,
          dependencies: options.actor,
        }),
      ),
    };
    await appendCorrectionDecision(options.projectDirectory, record);
    await writeQueue(
      directory,
      queue.filter((item) => item.id !== options.id),
    );
    return { record, recorded: true, path };
  });
}
