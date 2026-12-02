import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tupleCoordinate, tupleCoordinateKey } from "../baseline/coordinate.js";
import type { CheckTuple } from "../checks/types.js";
import { deterministicCheckIds } from "../checks/types.js";
import type { CheckSummary } from "../commands/check.js";
import { mergePending } from "../decisions/pending.js";
import type { AppliedDecision } from "../digest/record.js";
import { digestRecordSchema } from "../digest/record.js";
import { blockingFindings, type FailOn } from "../fix/handoff/blocking.js";
import type { GateVerdict } from "../gate/types.js";
import { recordVerifiedOrigin } from "../learn/corrections/origin.js";
import type { ReportCoverage } from "../report/coverage.js";
import { loadRunTuples, readRunSource } from "../review/artifacts.js";
import type { ReviewRunResult } from "../review/run.js";
import type { PendingDecision } from "../schemas/pending-decision.js";
import { validateProject } from "../validation.js";
import { IDIOM_VERSION } from "../version.js";
import {
  legacyTupleEvidence,
  readBaselineEvidence,
} from "./baseline-evidence.js";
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
export type ReceiptChecked = {
  flow: string;
  summary: CheckSummary;
  review?: Pick<ReviewRunResult, "rulesRun" | "receiptBaseline"> | undefined;
};
export type GateReceiptOptions = {
  checked: readonly ReceiptChecked[];
  gated: readonly ReceiptChecked[];
  gatedDecisions: readonly PendingDecision[];
  verdict?: GateVerdict | undefined;
  deferredPolicy: "fail" | "warn";
  failOn: FailOn;
  failOnJudged?: boolean | undefined;
  decisionIds: ReadonlySet<string>;
  base: string;
  skippedWork: number;
  digests: Array<{ appliedDecisions?: AppliedDecision[] | undefined }>;
  now?: Date;
};
export function gateReceipt(o: GateReceiptOptions): ReceiptRecord {
  const deferred = o.checked.some((e) => e.summary.verdict === "deferred");
  // Errored states are unjudged after blockers, whatever --deferred says.
  const errored = o.checked.some(
    (e) => (e.summary.erroredStates?.length ?? 0) > 0,
  );
  const blockers = blockingFindings(o.gated, o);
  const pending = o.gatedDecisions.length;
  const allPending = mergePending(
    o.checked.flatMap((e) => e.summary.decisionNeeded ?? []),
  );
  // A loosened config binds under --deferred warn too (handleVerdict).
  const verdictBinds =
    o.verdict !== undefined &&
    (o.deferredPolicy === "fail" ||
      (o.verdict.loosened?.length ?? 0) > 0 ||
      (o.verdict.unjudgedStates?.length ?? 0) > 0);
  const exitCode =
    deferred && o.deferredPolicy === "fail"
      ? 3
      : blockers.length
        ? 1
        : errored || verdictBinds
          ? 3
          : pending && o.failOn !== "never"
            ? 4
            : 0;
  const outcome =
    exitCode === 1
      ? "failed"
      : exitCode === 4
        ? "decision-needed"
        : deferred && !errored
          ? "deferred"
          : errored || o.verdict
            ? "not-judged"
            : "passed";
  const notes = [
    ...(deferred ? ["Capture incomplete: host or budget deferral"] : []),
    ...(o.verdict ? [o.verdict.line] : []),
    ...(pending ? [`${pending} pending design question(s)`] : []),
    ...(allPending.length > pending
      ? [`${allPending.length - pending} ungated pending design question(s)`]
      : []),
    ...(blockers.length
      ? [`${blockers.length} new/open finding(s) at or above ${o.failOn}`]
      : []),
    ...((deferred || (o.verdict && !verdictBinds)) &&
    o.deferredPolicy === "warn"
      ? [
          "Continuing under the warning deferral policy; evidence remains incomplete",
        ]
      : []),
  ];
  const decisions = { accepted: 0, rejected: 0, acknowledged: 0 };
  const seen = new Set<string>();
  for (const digest of o.digests)
    for (const d of digest.appliedDecisions ?? []) {
      const key = `${d.source.line}:${d.source.sha256}`;
      if (seen.has(key)) continue;
      seen.add(key);
      decisions[
        d.decision === "accept"
          ? "accepted"
          : d.decision === "reject"
            ? "rejected"
            : "acknowledged"
      ]++;
    }
  const located = (where: string) => {
    const [state = "", viewport = "", colorScheme] = where
      .split("#")[0]!
      .split("/");
    return { state, viewport, ...(colorScheme ? { colorScheme } : {}) };
  };
  return {
    version: 1,
    kind: "gate",
    createdAt: (o.now ?? new Date()).toISOString(),
    idiomVersion: IDIOM_VERSION,
    outcome,
    outcomeReason:
      outcome === "passed" ? "All gated evidence passed" : notes.join("; "),
    flows: o.checked.map((e) => coverage(e.flow, e.summary.coverage)),
    rules: orderedRules(o.checked.flatMap((e) => e.review?.rulesRun ?? [])),
    fixed: o.gated.flatMap((e) =>
      (e.summary.fixed ?? [])
        .filter((f) => !deletedSubject(e.summary, f))
        .map((f) => ({
          id: f.fingerprint,
          rule: f.rule,
          severity: f.severity,
          ...located(f.where),
          problem: `${f.rule}: ${f.selector}`,
        })),
    ),
    open: o.checked.flatMap((e) => {
      const preExisting = new Set(
        (e.summary.preExistingFindings ?? []).map((f) => `${f.id}:${f.where}`),
      );
      const occurrences = new Map(
        [...e.summary.findings, ...(e.summary.preExistingFindings ?? [])].map(
          (f) => [`${f.id}:${f.where}`, f],
        ),
      );
      return [...occurrences.values()].map((f) => ({
        id: f.id,
        ...(f.rule ? { rule: f.rule } : {}),
        severity: f.severity,
        ...located(f.where),
        problem: `${preExisting.has(`${f.id}:${f.where}`) ? "Pre-existing: " : ""}${f.problem}`,
      }));
    }),
    notes,
    decisions,
    gate: {
      base: o.base,
      failOn: o.failOn,
      skippedWork: o.skippedWork,
      deferredPolicy: o.deferredPolicy,
      exitCode,
    },
    thumbnails: [],
  };
}
/**
 * Producer I/O stays outside the classifier. Failures are caught by the CLI.
 * Returns a warning line when correction learning could not record the
 * passed change; the receipt and the gate's result never depend on it.
 */
export async function recordGateReceipt(
  options: Omit<GateReceiptOptions, "digests"> & { projectDirectory: string },
): Promise<string | undefined> {
  if (!options.checked.length) return;
  const digests = [];
  for (const e of options.checked) {
    try {
      digests.push(
        digestRecordSchema.parse(
          JSON.parse(
            await readFile(join(e.summary.runDirectory, "digest.json"), "utf8"),
          ),
        ),
      );
    } catch {
      /* Missing digest has no honoured decisions to claim. */
    }
  }
  const record = gateReceipt({ ...options, digests });
  const images = new Map<string, Buffer>();
  let omitted = 0;
  for (const entry of options.gated) {
    const fixed = (entry.summary.fixed ?? []).filter(
      (finding) => !deletedSubject(entry.summary, finding),
    );
    if (!fixed.length) continue;
    const validated = await validateProject({
      project: options.projectDirectory,
      flow: entry.flow,
    });
    const flow = validated.flows[0]!.flow;
    const loaded = await loadRunTuples(
      validated,
      flow,
      entry.summary.runDirectory,
    );
    for (const f of fixed) {
      if (record.thumbnails.length >= 6) {
        omitted++;
        continue;
      }
      const baseline = entry.review?.receiptBaseline;
      const tuple = baseline?.tuples.find(
        (t) => tupleCoordinateKey(t) === f.where,
      );
      const evidence = tuple?.receiptEvidence
        ? await readBaselineEvidence(
            validated.stateProjectDirectory ?? validated.projectDirectory,
            tuple.receiptEvidence,
          )
        : baseline && tuple
          ? await legacyTupleEvidence({ validated, flow, baseline, tuple })
          : undefined;
      const candidate = tuple?.findings.find(
        (c) =>
          c.fingerprint === f.fingerprint || c.aliases.includes(f.fingerprint),
      );
      const crop =
        evidence?.coordinate === f.where &&
        evidence.flow === entry.flow &&
        (tuple?.receiptEvidence !== undefined ||
          evidence.configHash === baseline?.configHash) &&
        candidate
          ? evidence.entries.find((c) =>
              [c.fingerprint, ...c.aliases].some((id) =>
                [candidate.fingerprint, ...candidate.aliases].includes(id),
              ),
            )
          : undefined;
      const current = loaded.tuples.find(
        (t) => tupleCoordinateKey(tupleCoordinate(t)) === f.where,
      );
      if (!crop || !current?.screenshotPath) {
        record.notes.push(
          `Before evidence unavailable for ${f.rule} in ${f.where}`,
        );
        continue;
      }
      try {
        const before = `thumbnails/${record.thumbnails.length + 1}-before.png`,
          after = before.replace("before", "after");
        const bytes = receiptThumbnail(
          await readFile(
            join(entry.summary.runDirectory, current.screenshotPath),
          ),
          crop.rect,
          thumbnailPlacement(current),
        );
        images.set(before, Buffer.from(crop.png, "base64"));
        images.set(after, bytes);
        record.thumbnails.push({
          finding: f.rule,
          state: current.state,
          viewport: current.viewport,
          ...(current.colorSchemeAxis
            ? { colorScheme: current.colorScheme }
            : {}),
          overview: crop.overview,
          before,
          after,
        });
      } catch {
        record.notes.push(
          `Before/after evidence unavailable for ${f.rule} in ${f.where}`,
        );
      }
    }
  }
  if (omitted)
    record.notes.push(`${omitted} thumbnail pairs omitted (six-pair limit)`);
  await writeReceiptRecord(
    dirname(options.checked[0]!.summary.runDirectory),
    record,
    images,
  );
  if (record.outcome !== "passed") return undefined;
  return recordPassedGateOrigin(options);
}

/** Every checked run must report one clean commit; else no anchor. */
async function recordPassedGateOrigin(options: {
  projectDirectory: string;
  checked: readonly ReceiptChecked[];
  base: string;
}): Promise<string | undefined> {
  const sources = await Promise.all(
    options.checked.map((entry) => readRunSource(entry.summary.runDirectory)),
  );
  const commits = new Set(sources.map((source) => source?.commit));
  const [commit] = commits;
  if (
    commits.size !== 1 ||
    commit === undefined ||
    sources.some((source) => source === undefined || source.dirty)
  )
    return undefined;
  return recordVerifiedOrigin({
    projectDirectory: options.projectDirectory,
    source: "gate",
    commit,
    base: options.base,
  });
}

export { verifyReceipt } from "./verify.js";

function deletedSubject(
  summary: CheckSummary,
  finding: { where: string; selector: string; within?: string[] | undefined },
): boolean {
  return (summary.interactionContract?.comparisons ?? []).some(
    (comparison) =>
      comparison.state === finding.where.split("/")[0] &&
      comparison.removed.some(
        (removal) =>
          removal.entry.selector === finding.selector ||
          finding.within?.includes(removal.entry.selector) === true,
      ),
  );
}
