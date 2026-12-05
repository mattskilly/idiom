import { expect, test } from "vitest";
import type { SummaryFinding } from "../src/baseline/summary.js";
import type { CheckSummary } from "../src/commands/check.js";
import type { ChangedCheckResult } from "../src/commands/check-changed.js";
import type { GateRunResult } from "../src/commands/check-gate.js";
import { checkJson } from "../src/commands/check-json.js";
import {
  checkDesignVerdict,
  gateDesignVerdict,
  gateSkipDesignVerdict,
  quickDesignVerdict,
} from "../src/commands/design-verdict.js";
import type { GateSkipResult } from "../src/gate/types.js";
import {
  type DesignVerdict,
  designVerdictContract,
} from "../src/interface/contracts.js";
import type { PendingDecision } from "../src/schemas/pending-decision.js";

const options = { failOn: "major", base: "/work/app" } as const;

function finding(
  id: string,
  extra: Partial<SummaryFinding> = {},
): SummaryFinding {
  return {
    id,
    severity: "major",
    category: "target-size",
    where: "home/mobile/light",
    problem: `${id} is too small`,
    fix: [`${id} measures at least 44×44 CSS px`],
    ...extra,
  };
}

function summary(extra: Partial<CheckSummary> = {}): CheckSummary {
  return {
    flow: "site",
    runDirectory: "/work/app/.idiom/reports/run-1",
    reportPath: "/work/app/.idiom/reports/run-1/report.md",
    findings: [],
    blocking: 0,
    ...extra,
  } as CheckSummary;
}

function question(
  kind: PendingDecision["kind"],
  findingIds: string[],
): PendingDecision {
  return {
    kind,
    key: `key-${findingIds.join("-")}`,
    fingerprint: "fp",
    id: `question-${findingIds.join("-")}`,
    findingIds,
    flow: "site",
    runDirectory: "/work/app/.idiom/reports/run-1",
    artifact: "unruled-decisions.json",
    question: "Which reference is intended?",
    coordinates: [],
    evidence: [],
    missingCropEvidence: false,
    citations: [],
    options: [],
  };
}

function changed(
  summaries: CheckSummary[],
  extra: Partial<ChangedCheckResult> = {},
): ChangedCheckResult {
  return {
    selection: {
      files: [],
      selected: [{ flow: "site", state: "home" }],
    } as unknown as ChangedCheckResult["selection"],
    checkedStates: summaries.length,
    checks: summaries.map((entry) => ({
      flow: entry.flow,
      status: "checked" as const,
      summary: entry,
      review: {} as never,
    })),
    ...extra,
  };
}

const parse = (verdict: DesignVerdict) => {
  expect(designVerdictContract.safeParse(verdict).success).toBe(true);
  return verdict;
};

test("a new major fails, and each finding maps rule, element, measurement, fix and absolute evidence", () => {
  const verdict = parse(
    checkDesignVerdict(
      summary({
        findings: [
          finding("finding-1", {
            selector: "nav > a.menu",
            basisDetails: {
              kind: "measured",
              rule: "target-size",
              summary: "28×28 CSS px; the minimum is 44×44",
            },
            screenshot: ".idiom/reports/run-1/crops/finding-1.png",
            timeline: { id: "t1", path: "/abs/timeline.json" },
          }),
          finding("finding-2", { severity: "minor" }),
        ],
      }),
      options,
    ),
  );
  expect(verdict).toMatchObject({
    version: 1,
    status: "fail",
    failOn: "major",
    blocking: 1,
  });
  expect(verdict.findings[0]).toEqual({
    id: "finding-1",
    rule: "target-size",
    severity: "major",
    blocking: true,
    flow: "site",
    where: "home/mobile/light",
    element: "nav > a.menu",
    measurement: "28×28 CSS px; the minimum is 44×44",
    fixedWhen: ["finding-1 measures at least 44×44 CSS px"],
    evidence: [
      "/work/app/.idiom/reports/run-1/crops/finding-1.png",
      "/abs/timeline.json",
    ],
  });
  expect(verdict.findings[1]).toMatchObject({
    blocking: false,
    measurement: "finding-2 is too small",
  });
});

test("pre-existing, acknowledged and reference-conflict findings never block; a pending question is unjudged", () => {
  const input = summary({
    findings: [
      finding("old"),
      finding("tracked", { acknowledged: { reference: "ABC-1" } }),
      finding("conflict"),
    ],
    preExistingFindings: [finding("old")],
    decisionNeeded: [question("reference-conflict", ["conflict"])],
  });
  const verdict = parse(checkDesignVerdict(input, options));
  expect(verdict.blocking).toBe(0);
  expect(verdict.status).toBe("unjudged");
  expect(verdict.reason).toContain("idiom decide --pending");
  // Under failOn never nothing blocks and questions do not hold the verdict.
  expect(
    checkDesignVerdict(
      summary({
        findings: [finding("x")],
        decisionNeeded: input.decisionNeeded,
      }),
      { ...options, failOn: "never" },
    ),
  ).toMatchObject({ status: "pass", blocking: 0 });
});

test("a deferred run is unjudged while the string verdict stays deferred", () => {
  const deferred = summary({
    verdict: "deferred",
    timedOutTuples: [
      { state: "home", viewport: "mobile", colorScheme: "dark" },
    ],
  });
  const json = checkJson(deferred, options);
  expect(json.verdict).toBe("deferred");
  expect(parse(json.designVerdict)).toMatchObject({ status: "unjudged" });
  expect(json.designVerdict.reason).toMatch(/deferred: 1 capture/);
});

test("the gate: unjudged flows never block, not covered names files, a skip passes unless loosened", () => {
  const gate = (verdict: GateRunResult["verdict"]) =>
    ({
      changed: changed([
        summary({ flow: "site", findings: [finding("a")] }),
        summary({ flow: "docs", findings: [finding("b")] }),
      ]),
      verdict,
    }) as GateRunResult;
  const unjudged = parse(
    gateDesignVerdict(
      gate({
        kind: "unjudged",
        reason: "docs has no usable comparison",
        line: "",
        unjudgedFlows: ["docs"],
      }),
      options,
    ),
  );
  expect(unjudged).toMatchObject({ status: "fail", blocking: 1 });
  expect(unjudged.unjudgedFlows).toEqual(["docs"]);
  expect(
    unjudged.findings.map((entry) => [entry.flow, entry.blocking]),
  ).toEqual([
    ["site", true],
    ["docs", false],
  ]);
  expect(
    parse(
      gateDesignVerdict(
        gate({
          kind: "not-covered",
          reason: "src/Card.tsx — no captured state renders it",
          line: "",
          files: ["src/Card.tsx"],
          unjudgedFlows: [],
        }),
        options,
      ),
    ),
  ).toMatchObject({
    status: "not-covered",
    blocking: 0,
    notCoveredFiles: ["src/Card.tsx"],
  });
  const skip = {
    skipped: true,
    line: "idiom check --gate: no UI change; skipped",
  } as GateSkipResult;
  expect(parse(gateSkipDesignVerdict(skip, options))).toMatchObject({
    status: "pass",
    reason: skip.line,
  });
  expect(
    gateSkipDesignVerdict(
      {
        ...skip,
        integrity: {
          loosened: [
            {
              file: ".idiom/rules.json",
              path: "rules.contrast.severity",
              from: "major",
              to: "minor",
              rules: ["contrast"],
            },
          ],
          vendored: [],
        },
      } as unknown as GateSkipResult,
      options,
    ).status,
  ).toBe("unjudged");
});

test("quick judges at major and names failed captures as unjudged", () => {
  const failing = parse(
    quickDesignVerdict({
      findings: [finding("finding-1"), finding("finding-9")],
      captureFailures: [],
      total: 4,
      base: "/work",
    }),
  );
  expect(failing).toMatchObject({
    status: "fail",
    failOn: "major",
    blocking: 2,
  });
  expect(failing.findings[0]).not.toHaveProperty("flow");
  expect(
    quickDesignVerdict({
      findings: [finding("finding-1", { severity: "minor" })],
      captureFailures: [
        {
          state: "page-1",
          viewport: "mobile",
          colorScheme: "dark",
          stage: "screenshot",
          message: "screenshot out of time",
          outOfTime: true,
        },
      ],
      total: 4,
      base: "/work",
    }),
  ).toMatchObject({
    status: "unjudged",
    reason: expect.stringContaining("1 of 4"),
  });
});

test("the gate judges a result whose selection has no selected list: every not-checked flow is unjudged", () => {
  const base = changed([summary({ flow: "site" })]);
  const withoutSelected = {
    ...base,
    selection: { files: [] } as unknown as ChangedCheckResult["selection"],
    checks: [
      ...base.checks,
      { flow: "docs", status: "not-checked", reason: "no server" },
    ] as ChangedCheckResult["checks"],
  } as ChangedCheckResult;
  const verdict = parse(
    gateDesignVerdict(
      { changed: withoutSelected, verdict: undefined } as GateRunResult,
      options,
    ),
  );
  expect(verdict.status).toBe("unjudged");
  expect(verdict.reason).toContain("docs not checked: no server");
});
