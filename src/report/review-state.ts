import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { type DecideDependencies, decideCommand } from "../commands/decide.js";
import { latestAcknowledgement } from "../decisions/acknowledgements.js";
import { acknowledgements, judgments } from "../decisions/log.js";
import { readNamedDecisionLogEntries } from "../decisions/named.js";
import { adequateReason, MIN_ACCEPT_REASON } from "../decisions/reason.js";
import { IdiomError } from "../errors.js";
import { loadReviewCatalog } from "../review/catalog.js";
import { resolveGroupMember } from "../review/group-member.js";
import { isRepeated, readGroups } from "../review/groups.js";
import { lineageDecision, reduceLifecycles } from "../review/lifecycle.js";

/** One decidable finding as the review page shows it, read from the decision log. */
export type FindingReviewState = {
  /** The lineage's canonical id, which `idiom decide` records. */
  id: string;
  decision?:
    | {
        decision: "accept" | "reject";
        scope: "instance" | "rule";
        reason?: string | undefined;
        actor: string;
        agent?: string | undefined;
        at: string;
      }
    | undefined;
  acknowledgement?:
    | {
        reference: string;
        until?: string | undefined;
        note?: string | undefined;
        state: "active" | "lapsed";
        lapse?: string | undefined;
      }
    | undefined;
};

export type GroupReviewState = {
  id: string;
  members: string[];
  /** Members with no decision, read from the log for members outside the catalog too. */
  undecided: number;
  accepted: number;
  rejected: number;
};

export type ReviewState = {
  runId: string;
  /** Keyed by every id a lineage has carried, since the report shows the id it was rendered with. */
  findings: Record<string, FindingReviewState>;
  groups: GroupReviewState[];
};

export type ReviewTarget = {
  projectDirectory: string;
  cwd?: string | undefined;
  runId: string;
  runDirectory: string;
  /** A kept build run's container, read as one more report root. */
  additionalReportRoots?: readonly string[] | undefined;
  now?: (() => Date) | undefined;
};

const canonical = (path: string) => realpath(path).catch(() => resolve(path));

/** The served run's decidable findings and repeated groups, with their current state. Writes nothing. */
export async function loadReviewState(
  target: ReviewTarget,
): Promise<ReviewState> {
  const catalog = await loadReviewCatalog({
    project: target.projectDirectory,
    additionalReportRoots: target.additionalReportRoots,
  });
  const entries = await readNamedDecisionLogEntries(
    catalog.projectDirectory,
    catalog.names,
  );
  const acknowledged = acknowledgements(entries);
  const decisions = judgments(entries);
  const lifecycles = await reduceLifecycles({
    catalog,
    decisions,
    acknowledgements: acknowledged,
    now: target.now?.() ?? new Date(),
  });
  const served = await canonical(target.runDirectory);
  const servedGroups = ((await readGroups(target.runDirectory)) ?? [])
    .filter(isRepeated)
    .map((group) => ({
      group,
      members: group.members.map((member) =>
        resolveGroupMember(catalog, member),
      ),
    }));
  const groupOccurrences = new Map(
    servedGroups.flatMap(({ members }) =>
      members.map((member) => [member.finding.id, member] as const),
    ),
  );
  const findings: Record<string, FindingReviewState> = {};
  for (const lineage of catalog.lineages) {
    let inRun = false;
    for (const occurrence of lineage.occurrences)
      if (
        occurrence.runId === target.runId &&
        (await canonical(occurrence.runDirectory)) === served
      )
        inRun = true;
    if (!inRun) continue;
    const lifecycle = lifecycles.find((item) => item.id === lineage.id);
    // Group cards must use the same captured occurrence as group writes/counts,
    // even when this lineage also appears in a newer run.
    const member = groupOccurrences.get(lineage.id);
    const decision =
      member === undefined
        ? lifecycle?.decision
        : lineageDecision(member.lineage, decisions, {
            finding: member.finding,
          });
    // An undone acknowledgement is no acknowledgement: the finding is open again.
    const acknowledgement =
      latestAcknowledgement(lineage, acknowledged)?.decision === "unacknowledge"
        ? undefined
        : lifecycle?.acknowledgement;
    const state: FindingReviewState = {
      id: lineage.id,
      ...(decision === undefined
        ? {}
        : {
            decision: {
              decision: decision.decision,
              scope: decision.scope,
              ...(decision.reason === undefined
                ? {}
                : { reason: decision.reason }),
              actor: decision.actor,
              ...(decision.agent === undefined
                ? {}
                : { agent: decision.agent }),
              at: decision.at,
            },
          }),
      ...(acknowledgement === undefined ? {} : { acknowledgement }),
    };
    for (const id of lineage.ids) findings[id] = state;
  }
  const groups = servedGroups.map(({ group, members }) => {
    // Members past the review cap are in no findings.json; `decide --group`
    // records them under their own id, fingerprint and commit.
    const outcomes = members.map((selected) => {
      return lineageDecision(selected.lineage, decisions, {
        finding: selected.finding,
      })?.decision;
    });
    return {
      id: group.id,
      members: group.members.map((member) => member.id),
      undecided: outcomes.filter((outcome) => outcome === undefined).length,
      accepted: outcomes.filter((outcome) => outcome === "accept").length,
      rejected: outcomes.filter((outcome) => outcome === "reject").length,
    };
  });
  return { runId: target.runId, findings, groups };
}

export const reviewRequestSchema = z
  .object({
    target: z.union([
      z.object({ finding: z.string().min(1) }).strict(),
      z.object({ group: z.string().min(1) }).strict(),
    ]),
    action: z.enum(["accept", "reject", "acknowledge", "unacknowledge"]),
    reason: z.string().optional(),
    reference: z.string().optional(),
  })
  .strict();

export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

/**
 * Records one page action through `decideCommand`, with exactly the flags
 * `idiom decide` would pass, so the log entry is the CLI's own. Returns the
 * fresh state.
 */
export async function applyReviewAction(
  target: ReviewTarget & {
    request: unknown;
    dependencies?: DecideDependencies | undefined;
  },
): Promise<ReviewState> {
  const parsed = reviewRequestSchema.safeParse(target.request);
  if (!parsed.success)
    throw new IdiomError(
      `invalid review request: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ")}`,
    );
  const request = parsed.data;
  const current = await loadReviewState(target);
  const judging = request.action === "accept" || request.action === "reject";
  if (request.reference !== undefined && request.action !== "acknowledge")
    throw new IdiomError("only acknowledge takes a reference");
  if (request.reason !== undefined && !judging)
    throw new IdiomError(`${request.action} takes no reason`);
  if (judging && !adequateReason(request.reason))
    throw new IdiomError(
      `${request.action === "accept" ? "Accept" : "Reject"} needs a reason of at least ${MIN_ACCEPT_REASON} characters.`,
    );
  const common = {
    project: target.projectDirectory,
    cwd: target.cwd,
    additionalReportRoots: target.additionalReportRoots,
    // A kept build run's decisions name that run's own occurrence (its
    // commit), so pruning knows the run was decided on.
    ...((target.additionalReportRoots?.length ?? 0) > 0
      ? { occurrenceRunDirectory: target.runDirectory }
      : {}),
    dependencies: target.dependencies,
  };
  if ("group" in request.target) {
    const group = request.target.group;
    if (!current.groups.some((candidate) => candidate.id === group))
      throw new IdiomError(
        `${group} is not a repeated group in run ${target.runId}`,
      );
    if (!judging)
      throw new IdiomError(
        "a group can be accepted or rejected, not acknowledged",
      );
    await decideCommand({
      ...common,
      group,
      groupRunDirectory: target.runDirectory,
      skipIdenticalGroupDecisions: true,
      ...(request.action === "accept" ? { accept: true } : { reject: true }),
      reason: request.reason,
    });
  } else {
    const finding = request.target.finding;
    if (current.findings[finding] === undefined)
      throw new IdiomError(
        `${finding} is not a finding of run ${target.runId} that can be decided here`,
      );
    if (judging) {
      const canonicalId = current.findings[finding].id;
      const group = current.groups.find((candidate) =>
        candidate.members.some(
          (id) => current.findings[id]?.id === canonicalId,
        ),
      );
      await decideCommand({
        ...common,
        ...(group === undefined
          ? { finding }
          : {
              group: group.id,
              groupRunDirectory: target.runDirectory,
              groupMember: canonicalId,
            }),
        ...(request.action === "accept" ? { accept: true } : { reject: true }),
        reason: request.reason,
      });
    } else if (request.action === "acknowledge") {
      if (!request.reference?.trim())
        throw new IdiomError(
          "Acknowledge needs a reference: a ticket id or URL.",
        );
      await decideCommand({ ...common, finding, ack: request.reference });
    } else await decideCommand({ ...common, finding, unack: true });
  }
  return loadReviewState(target);
}
