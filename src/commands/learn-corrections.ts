import type { GitRead } from "../changed/git.js";
import type { ActorDependencies } from "../decisions/actor.js";
import {
  type CorrectionsReport,
  claimBatch,
  listCorrections,
  renderCorrections,
} from "../learn/corrections/present.js";
import { answerCorrection } from "../learn/corrections/resolve.js";
import type { CorrectionDecision } from "../schemas/decision.js";
import { loadProjectContext } from "../validation.js";

export type CorrectionsDependencies = {
  now?: (() => Date) | undefined;
  git?: GitRead | undefined;
  actor?: ActorDependencies | undefined;
};

export type CorrectionAnswerReport = {
  status: "accepted" | "declined";
  /** False when the same answer was already recorded. */
  recorded: boolean;
  id: string;
  decision: CorrectionDecision;
  path: string;
};

export type LearnCorrectionsMode =
  | { kind: "list" }
  | { kind: "batch" }
  | { kind: "accept" | "decline"; id: string; reason: string };

export async function learnCorrectionsCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  mode: LearnCorrectionsMode;
  dependencies?: CorrectionsDependencies | undefined;
}): Promise<CorrectionsReport | CorrectionAnswerReport> {
  // Validates the project file, so a malformed learn.corrections is named.
  const { projectDirectory } = await loadProjectContext(options);
  const git = options.dependencies?.git;
  const { mode } = options;
  if (mode.kind === "list") return listCorrections({ projectDirectory, git });
  if (mode.kind === "batch")
    return claimBatch({
      projectDirectory,
      git,
      now: options.dependencies?.now?.(),
    });
  const answer = await answerCorrection({
    projectDirectory,
    id: mode.id,
    outcome: mode.kind,
    reason: mode.reason,
    git,
    now: options.dependencies?.now,
    actor: options.dependencies?.actor,
  });
  return {
    status: mode.kind === "accept" ? "accepted" : "declined",
    recorded: answer.recorded,
    id: mode.id,
    decision: answer.record,
    path: answer.path,
  };
}

export function renderLearnCorrections(
  result: CorrectionsReport | CorrectionAnswerReport,
): string {
  if (!("decision" in result)) return renderCorrections(result);
  const verb = result.status === "accepted" ? "Accepted" : "Declined";
  return [
    `${result.recorded ? verb : `Already ${result.status}`} ${result.id}: ${result.decision.subject.statement} — .idiom/decisions.jsonl`,
    ...(result.status === "accepted"
      ? ["Idiom will carry this in `idiom context`."]
      : ["Idiom will not propose it again."]),
    "Commit .idiom/decisions.jsonl.",
  ].join("\n");
}
