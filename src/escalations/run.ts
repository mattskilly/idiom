import { join } from "node:path";
import {
  autobuildFeatures,
  detectAutobuildVersion,
} from "../autobuild/version.js";
import { type LockOptions, withFileLock } from "../baseline/lock.js";
import {
  classifyQuestion,
  type QuestionClass,
} from "../learn/harvest-classify.js";
import type { Exec } from "../learn/harvest-sources.js";
import type { EscalationAnswer } from "../schemas/escalation-answer.js";
import {
  answerBuild,
  BLOCKED_REASON_SOURCE,
  type OpenEscalation,
  readOpenEscalations,
} from "./ab.js";
import { guidanceText, summaryParagraph } from "./guidance.js";
import {
  answerKey,
  appendEscalationAnswer,
  readEscalationAnswers,
} from "./log.js";
import { type Match, rankMatches, verdictFor } from "./match.js";
import { loadPrecedent } from "./precedent.js";

export type EscalationVerdict =
  | "decisive"
  | "open"
  | "not-design"
  | "answered-before";

export type EscalationItem = {
  build: string;
  buildStatus: string;
  id: string;
  phase: string;
  source: string;
  question: string;
  classification: QuestionClass;
  /** Matching precedent, best first, each with why it matched. */
  matches: Match[];
  verdict: EscalationVerdict;
  /** Why an escalation was left open. */
  reason?: string | undefined;
  /** One paragraph for the human, when left open. */
  summary?: string | undefined;
  /** The guidance a decisive escalation is (or would be) answered with. */
  guidance?: string | undefined;
  /** True once `ab answer` succeeded this pass. */
  answered?: boolean | undefined;
  /**
   * True once guidance was posted to the build's channel this pass
   * (Autobuild 2); the build stays blocked until its lead decides.
   */
  posted?: boolean | undefined;
};

export type EscalationPass = {
  /** The Autobuild major whose CLI was used. */
  autobuild: 1 | 2;
  items: EscalationItem[];
  /** Answered through `ab answer` this pass (Autobuild 1). */
  answered: EscalationAnswer[];
  /** Posted to the build's lead this pass (Autobuild 2). */
  posted: EscalationAnswer[];
  warnings: string[];
} & ({ status: "read" } | { status: "unavailable"; reason: string });

export type EscalationPassOptions = {
  projectDirectory: string;
  stateProjectDirectory: string;
  designFile: string;
  /** Send guidance to decisive escalations; otherwise only list. */
  answer: boolean;
  environment: NodeJS.ProcessEnv;
  exec?: Exec | undefined;
  now?: (() => Date) | undefined;
  lock?: Partial<LockOptions> | undefined;
};

export const escalationLockPath = (stateProjectDirectory: string) =>
  join(stateProjectDirectory, ".idiom", "escalations.lock");

/**
 * Only an agent can ask a design question; stall and policy raises are process.
 * An Autobuild 2 blocked reason does not say who raised it: its text decides.
 */
function classify(escalation: OpenEscalation): QuestionClass {
  const classification = classifyQuestion(escalation.question);
  return escalation.source === "agent" ||
    escalation.source === BLOCKED_REASON_SOURCE
    ? classification
    : { ...classification, design: false };
}

/**
 * One pass over the repository's open autobuild escalations: classify each,
 * match design questions against recorded precedent, and (with `answer`)
 * answer the ones precedent settles. On Autobuild 2 it reads blocked builds'
 * reasons and posts the guidance to the build's channel. Never answers a
 * non-design escalation, a paused build, a build with more than one open
 * escalation, or a build Idiom already answered; never retries, dismisses,
 * revises or aborts.
 */
export async function runEscalationPass(
  options: EscalationPassOptions,
): Promise<EscalationPass> {
  const now = options.now ?? (() => new Date());
  const pass = async (): Promise<EscalationPass> => {
    const found = await detectAutobuildVersion(options.projectDirectory, {
      environment: options.environment,
    });
    // No version found reads as 1.x, whose commands fail by name on 2.x.
    const autobuild2 = autobuildFeatures(found?.version).schema2;
    const autobuild = autobuild2 ? 2 : 1;
    const read = await readOpenEscalations({
      root: options.projectDirectory,
      environment: options.environment,
      exec: options.exec,
      autobuild2,
    });
    if (read.status === "unavailable")
      return {
        status: "unavailable",
        reason: read.reason,
        autobuild,
        items: [],
        answered: [],
        posted: [],
        warnings: [],
      };
    const warnings = read.skipped.map(
      (skip) => `escalations not read: ${skip}`,
    );
    const corpus = await loadPrecedent({
      projectDirectory: options.projectDirectory,
      stateProjectDirectory: options.stateProjectDirectory,
      designFile: options.designFile,
    });
    const history = await readEscalationAnswers(options.stateProjectDirectory);
    const answeredKeys = new Set(
      history.map((record) => answerKey(record.build, record.escalation)),
    );
    const answeredBuilds = new Set(history.map((record) => record.build));

    const items: EscalationItem[] = [];
    for (const build of read.builds) {
      for (const escalation of build.escalations) {
        const base = {
          build: build.slug,
          buildStatus: build.status,
          id: escalation.id,
          phase: escalation.phase,
          source: escalation.source,
          question: escalation.question,
        };
        const classification = classify(escalation);
        if (answeredKeys.has(answerKey(build.slug, escalation.id))) {
          items.push({
            ...base,
            classification,
            matches: [],
            verdict: "answered-before",
          });
          continue;
        }
        if (!classification.design) {
          items.push({
            ...base,
            classification,
            matches: [],
            verdict: "not-design",
          });
          continue;
        }
        const matches = rankMatches(escalation.question, corpus);
        const verdict = verdictFor(matches);
        let open: { reason: string; closest?: Match | undefined } | undefined =
          "open" in verdict
            ? { reason: verdict.open, closest: verdict.closest }
            : undefined;
        if (open === undefined && "decisive" in verdict) {
          // Precedent settles it; the build must still be safe to answer.
          const guard =
            build.status === "paused"
              ? "build is paused"
              : build.status !== "blocked"
                ? `build is ${build.status}`
                : build.escalations.length !== 1
                  ? `build has ${build.escalations.length} open escalations`
                  : answeredBuilds.has(build.slug)
                    ? autobuild2
                      ? "Idiom already posted guidance to this build"
                      : "Idiom already answered an escalation on this build"
                    : undefined;
          if (guard !== undefined)
            open = { reason: guard, closest: verdict.decisive };
        }
        if (open !== undefined) {
          items.push({
            ...base,
            classification,
            matches,
            verdict: "open",
            reason: open.reason,
            summary: summaryParagraph({
              build: build.slug,
              escalation,
              reason: open.reason,
              closest: open.closest,
            }),
          });
          continue;
        }
        const decisive = (verdict as { decisive: Match }).decisive;
        items.push({
          ...base,
          classification,
          matches,
          verdict: "decisive",
          guidance: guidanceText(decisive, { posted: autobuild2 }),
        });
      }
    }

    const answered: EscalationAnswer[] = [];
    const posted: EscalationAnswer[] = [];
    if (options.answer) {
      for (const item of items) {
        if (item.verdict !== "decisive" || item.guidance === undefined)
          continue;
        const [precedent] = item.matches;
        if (precedent === undefined) continue;
        const sent = await answerBuild({
          root: options.projectDirectory,
          environment: options.environment,
          exec: options.exec,
          autobuild2,
          slug: item.build,
          text: item.guidance,
        });
        if (sent.status === "unavailable") {
          warnings.push(sent.reason);
          item.verdict = "open";
          item.reason = sent.reason;
          item.summary = summaryParagraph({
            build: item.build,
            escalation: item,
            reason: sent.reason,
            closest: precedent,
          });
          continue;
        }
        // Recorded only after the send succeeded. `ab answer` closed the
        // escalation, so a crash here loses a history line, never causes a
        // second answer. An Autobuild 2 build stays blocked after a post, so a
        // crash here can post the same guidance once more on the next pass.
        const record: EscalationAnswer = {
          version: 1,
          at: now().toISOString(),
          build: item.build,
          escalation: item.id,
          phase: item.phase,
          question: item.question,
          guidance: item.guidance,
          precedent: {
            kind: precedent.kind,
            id: precedent.id,
            where: precedent.where,
            text: precedent.text,
            ...(precedent.stance === undefined
              ? {}
              : { stance: precedent.stance }),
            score: precedent.score,
            sharedTerms: precedent.sharedTerms,
          },
          actor: "idiom",
          ...(sent.status === "posted" ? { delivery: "posted" as const } : {}),
        };
        await appendEscalationAnswer(options.stateProjectDirectory, record);
        if (sent.status === "posted") {
          item.posted = true;
          posted.push(record);
        } else {
          item.answered = true;
          answered.push(record);
        }
      }
    }
    return { status: "read", autobuild, items, answered, posted, warnings };
  };

  if (!options.answer) return pass();
  return withFileLock(
    escalationLockPath(options.stateProjectDirectory),
    {
      waitMs: 0,
      staleMs: 10 * 60_000,
      holderLabel: "another idiom escalations pass",
      describe: "answering autobuild escalations",
      ...options.lock,
    },
    pass,
  );
}
