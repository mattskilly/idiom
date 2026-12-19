import { expect, test } from "vitest";
import type { SummaryFinding } from "../src/baseline/summary.js";
import {
  type CheckSummary,
  renderCheckSummary,
} from "../src/commands/check.js";
import { commandArgument, reviewHint } from "../src/report/review-hint.js";
import { renderReport } from "../src/review/report.js";
import type { CheckGroup } from "../src/review/summary.js";
import { finding, group } from "./report-review-support.js";

const item: SummaryFinding = {
  id: "finding-1",
  severity: "major",
  category: "target-size",
  where: "ready/mobile",
  problem: "The target is too small.",
  fix: ["Enlarge it."],
};
const summary = (overrides: Partial<CheckSummary> = {}): CheckSummary => ({
  flow: "booking",
  runDirectory: "/project/.idiom/reports/run-1",
  reportPath: "/project/.idiom/reports/run-1/report.md",
  findings: [item],
  blocking: 1,
  ...overrides,
});
const repeated: CheckGroup = {
  ...item,
  deferred: undefined,
  id: "group-0123456789ab",
  members: [
    {
      id: item.id,
      severity: item.severity,
      where: item.where,
      coordinates: ["ready/mobile"],
    },
    {
      id: "capped-member",
      severity: "major",
      where: "empty/mobile",
      coordinates: ["empty/mobile"],
      deferred: true,
    },
  ],
  coordinates: ["ready/mobile", "empty/mobile"],
  states: ["ready", "empty"],
  viewports: ["mobile"],
  colorSchemes: [],
};

test("check offers review once at the end and preserves typed decisions across presentations", () => {
  for (const options of [{}, { ungrouped: true }, { top: 0 }]) {
    const output = renderCheckSummary(summary({ groups: [repeated] }), options);
    expect(output.match(/Review findings next to the evidence:/g)).toHaveLength(
      1,
    );
    expect(output.trimEnd().split("\n").at(-1)).toBe(reviewHint("run-1"));
    if (options.top !== 0) expect(output).toContain("Decide: idiom decide --");
  }
  const baseline = renderCheckSummary(
    summary({
      findings: [],
      preExistingFindings: [item],
      preExisting: 1,
      baseline: {
        commit: "abc123",
        recordedAt: "2026-12-01T00:00:00Z",
        path: "baseline.json",
        distance: 1,
        configHash: "hash",
        uncoveredTuples: [],
      },
    }),
  );
  expect(baseline).toContain(reviewHint("run-1"));
});

test("empty, report-only coverage, occurrence-only and acknowledged-only checks omit review", () => {
  for (const findings of [
    [],
    [{ ...item, deferred: true }],
    [{ ...item, occurrenceOnly: true }],
    [{ ...item, acknowledged: { reference: "T-1" } }],
  ])
    expect(renderCheckSummary(summary({ findings }))).not.toContain(
      "idiom report --review",
    );
});

const material = finding("finding-1");
const report = (overrides: Partial<Parameters<typeof renderReport>[0]> = {}) =>
  renderReport({
    reviewRunId: "run-1",
    flow: "booking",
    commit: "abc123",
    findings: [material],
    tuples: [],
    coverage: [],
    outcome: { kind: "deterministic-only" },
    ...overrides,
  });

test("project Markdown puts one run-specific review hint before findings, including capped groups", () => {
  const output = report({
    deferred: [finding("capped", "empty")],
    groups: [group([material, finding("capped", "empty")])],
  });
  expect(output.match(/Review findings next to the evidence:/g)).toHaveLength(
    1,
  );
  expect(output.indexOf(reviewHint("run-1", { markdown: true }))).toBeLessThan(
    output.indexOf("## Repeated findings"),
  );
  expect(output).toContain("idiom decide --finding <id>");
  const deferred = finding("deferred");
  expect(
    report({
      findings: [],
      deferred: [deferred],
      deferredDecisionTargets: new Set([deferred.id]),
    }),
  ).toContain("idiom report --review run-1");
  expect(
    report({ findings: [], groups: [group([material, deferred])] }),
  ).toContain("idiom report --review run-1");
});

test("Markdown omits review without project provenance or decidable, unacknowledged findings", () => {
  for (const overrides of [
    { reviewRunId: undefined },
    { findings: [] },
    { findings: [], deferred: [material] },
    {
      findings: [
        {
          ...material,
          acknowledgement: { reference: "T-1", at: "2026-12-01T00:00:00Z" },
        },
      ],
    },
  ])
    expect(report(overrides)).not.toContain("idiom report --review");
});

test("review commands quote shell arguments and protect Markdown code spans", () => {
  expect(commandArgument("a'b $(pwd)")).toBe("'a'\\''b $(pwd)'");
  expect(reviewHint("run-1", { project: "/watch trees/app" })).toBe(
    "Review findings next to the evidence: idiom report --review run-1 --project '/watch trees/app'",
  );
  expect(reviewHint("run`one", { markdown: true })).toContain(
    "``idiom report --review 'run`one'``",
  );
});
