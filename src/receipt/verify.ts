import { join } from "node:path";
import type { CheckTuple } from "../checks/types.js";
import { deterministicCheckIds } from "../checks/types.js";
import { recordVerifiedOrigin } from "../learn/corrections/origin.js";
import type { ReportCoverage } from "../report/coverage.js";
import { readRunSource } from "../review/artifacts.js";
import type { Finding } from "../schemas/finding.js";
import type { VerificationEvaluation } from "../verify/evaluate.js";
import { IDIOM_VERSION } from "../version.js";
import { type ReceiptRecord, writeReceiptRecord } from "./record.js";
import { receiptThumbnail, thumbnailPlacement } from "./thumbnails.js";

const orderedRules = (rules: string[]) =>
  deterministicCheckIds.filter((id) => rules.includes(id));
function coverage(
  flow: string,
  c?: ReportCoverage,
): ReceiptRecord["flows"][number] {
  return {
    flow,
    states: c?.states ?? [],
    viewports: c?.viewports.map((v) => v.name) ?? [],
    colorSchemes: c?.colorSchemes ?? [],
    tuples: {
      covered: c?.successfulTuples ?? 0,
      selected: c?.selectedTuples ?? 0,
    },
  };
}
function fromFinding(f: Finding): ReceiptRecord["fixed"][number] {
  return {
    id: f.id,
    ...(f.rule ? { rule: f.rule } : {}),
    severity: f.severity,
    state: f.state,
    viewport: f.viewport,
    ...(f.colorScheme ? { colorScheme: f.colorScheme } : {}),
    problem: f.explanation,
  };
}
export function verifyReceipt(options: {
  flow: string;
  unjudged?: boolean | undefined;
  interactionContract?:
    | import("../interaction-contract/schema.js").InteractionContract
    | undefined;
  reportCoverage?: ReportCoverage | undefined;
  evaluation?: VerificationEvaluation | undefined;
  noFindings?: boolean;
  diagnostic?: string | undefined;
  commit?: string | undefined;
  now?: Date | undefined;
  passed?: boolean | undefined;
}): ReceiptRecord {
  const ordinaryFailure =
    (options.evaluation?.newBlockers.length ?? 0) > 0 ||
    options.evaluation?.findings.some(
      (verdict) => verdict.status === "reproduced",
    );
  const outcome = ordinaryFailure
    ? "failed"
    : options.unjudged
      ? "not-judged"
      : options.passed === false
        ? "failed"
        : options.noFindings
          ? "no-findings"
          : options.evaluation?.passed
            ? "passed"
            : "failed";
  const fixed = (options.evaluation?.findings ?? [])
    .filter(
      (v) =>
        v.status === "fixed" &&
        !options.interactionContract?.unjudgedStates.some(
          (state) => state.state === v.finding.state,
        ),
    )
    .map((v) => fromFinding(v.finding));
  const open = (options.evaluation?.findings ?? [])
    .filter((v) => v.status !== "fixed" && v.removalAuthorization === undefined)
    .map((v) => fromFinding(v.finding));
  const notes = [
    ...(options.noFindings ? ["No embedded findings"] : []),
    ...(options.diagnostic ? [options.diagnostic] : []),
    ...(options.evaluation?.newBlockers ?? []),
    ...(options.evaluation?.findings ?? []).flatMap((verdict) =>
      verdict.removalAuthorization
        ? [`${verdict.finding.id}: ${verdict.reason}`]
        : [],
    ),
  ];
  return {
    version: 1,
    kind: "verify",
    createdAt: (options.now ?? new Date()).toISOString(),
    idiomVersion: IDIOM_VERSION,
    ...(options.commit ? { commit: options.commit } : {}),
    outcome,
    outcomeReason:
      outcome === "no-findings"
        ? "No embedded findings to verify"
        : outcome === "passed"
          ? `${fixed.length} findings fixed; no new blockers`
          : (options.diagnostic ??
            "Verification did not prove every finding fixed without new blockers"),
    flows: [coverage(options.flow, options.reportCoverage)],
    rules: orderedRules(options.evaluation?.rulesRun ?? []),
    fixed,
    open,
    notes,
    thumbnails: [],
  };
}
export async function recordVerifyReceipt(
  options: Parameters<typeof verifyReceipt>[0] & {
    projectDirectory: string;
    /** The two calibration runs; a passed, clean, agreeing pair anchors corrections. */
    runDirectories?: readonly string[] | undefined;
    sources?: Array<{
      before: Buffer;
      after: Buffer;
      beforeTuple: CheckTuple;
      afterTuple: CheckTuple;
    }>;
  },
) {
  try {
    const record = verifyReceipt(options),
      images = new Map<string, Buffer>();
    let omitted = 0;
    for (const v of options.evaluation?.findings ?? []) {
      if (
        v.status !== "fixed" ||
        options.interactionContract?.unjudgedStates.some(
          (state) => state.state === v.finding.state,
        )
      )
        continue;
      if (record.thumbnails.length >= 6) {
        omitted++;
        continue;
      }
      const f = v.finding;
      const source = options.sources?.find(
        (s) =>
          s.afterTuple.state === f.state &&
          s.afterTuple.viewport === f.viewport &&
          (f.colorScheme === undefined ||
            s.afterTuple.colorScheme === f.colorScheme),
      );
      if (!source) {
        record.notes.push(
          `Before/after evidence unavailable for ${f.rule ?? f.id} in ${f.state}/${f.viewport}`,
        );
        continue;
      }
      try {
        const { findingRect } = await import("./thumbnails.js");
        const rect = findingRect(f, source.beforeTuple);
        const before = `thumbnails/${record.thumbnails.length + 1}-before.png`,
          after = before.replace("before", "after");
        const beforeBytes = receiptThumbnail(
          source.before,
          rect,
          thumbnailPlacement(source.beforeTuple),
        );
        const afterBytes = receiptThumbnail(
          source.after,
          rect,
          thumbnailPlacement(source.afterTuple),
        );
        images.set(before, beforeBytes);
        images.set(after, afterBytes);
        record.thumbnails.push({
          finding: f.rule ?? f.id,
          state: f.state,
          viewport: f.viewport,
          ...(f.colorScheme ? { colorScheme: f.colorScheme } : {}),
          overview: !rect,
          before,
          after,
        });
      } catch {
        record.notes.push(
          `Before/after evidence unavailable for ${f.rule ?? f.id} in ${f.state}/${f.viewport}`,
        );
      }
    }
    if (omitted)
      record.notes.push(`${omitted} thumbnail pairs omitted (six-pair limit)`);
    await writeReceiptRecord(
      join(options.projectDirectory, ".idiom", "reports"),
      record,
      images,
      options.now,
    );
    if (record.outcome !== "passed" || options.commit === undefined)
      return undefined;
    const runs = await Promise.all(
      (options.runDirectories ?? []).map((directory) =>
        readRunSource(directory),
      ),
    );
    if (
      runs.length === 0 ||
      runs.some(
        (run) =>
          run === undefined || run.dirty || run.commit !== options.commit,
      )
    )
      return undefined;
    return recordVerifiedOrigin({
      projectDirectory: options.projectDirectory,
      source: "verify",
      commit: options.commit,
      now: options.now,
    });
  } catch (error) {
    return `Warning: receipt could not be recorded: ${error instanceof Error ? error.message : String(error)}`;
  }
}
