import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { CheckSummary } from "../src/commands/check.js";
import { gatedEntries, gateExit } from "../src/commands/gate-exit.js";
import { DecisionNeeded, DeferredCheck, IdiomError } from "../src/errors.js";
import { gateVerdict } from "../src/gate/render.js";
import type { GateVerdict } from "../src/gate/types.js";
import type { PendingDecision } from "../src/schemas/pending-decision.js";
import {
  conditionLine,
  conditionTitle,
  fromCoverageGap,
  fromGateComparison,
} from "../src/unattended/condition.js";
import {
  openConditions,
  readConditions,
  recordConditions,
} from "../src/unattended/store.js";

const BASE = "b".repeat(40);
const gap = {
  files: ["components/Carousel.module.css"],
  tokens: [".Carousel.track", ".Carousel.slide"],
  statesWithEvidence: 0,
  statesWithoutEvidence: ["site/a", "site/b"],
};

test("not covered wins over unjudged, and still names the flows with no baseline", () => {
  const unjudged = gateVerdict({ unjudged: [{ flow: "site", base: BASE }] });
  expect(unjudged).toMatchObject({
    kind: "unjudged",
    unjudgedFlows: ["site"],
    reason: `no baseline for site (no baseline reachable from base ${BASE.slice(0, 12)} and no base capture); their open findings are not gated`,
  });
  expect(unjudged?.line).toBe(
    `idiom check --gate: unjudged: ${unjudged?.reason} — fix: idiom baseline advance site, or wire the autobuild-baseline finalize step (idiom init --wire) so baselines stay current`,
  );
  const both = gateVerdict({
    coverageGap: gap,
    unjudged: [
      { flow: "site", base: BASE },
      { flow: "admin", base: BASE, stale: true },
    ],
  });
  expect(both).toMatchObject({
    kind: "not-covered",
    files: gap.files,
    unjudgedFlows: ["site", "admin"],
  });
  expect(both?.line).toMatch(
    /^idiom check --gate: not covered: components\/Carousel\.module\.css — no captured state renders the changed surface \(\.Carousel\.track \.Carousel\.slide\); nothing was judged; also no baseline for site .*; no usable baseline for admin \(stale: checks configuration changed, and no base capture\) — idiom baseline advance site \(each flow\) — fix: add a state that shows it/,
  );
  expect(both?.line).not.toContain("\n");
  expect(gateVerdict({ unjudged: [] })).toBeUndefined();
});

const summary = (
  findings: Array<{ id: string; severity: string }>,
  decisionNeeded: PendingDecision[] = [],
) =>
  ({
    findings: findings.map((finding) => ({ ...finding, source: "check" })),
    preExistingFindings: [],
    decisionNeeded,
  }) as unknown as CheckSummary;
const question = (key: string): PendingDecision =>
  ({
    kind: "unruled",
    key,
    fingerprint: key,
    id: `q-${key}`,
    flow: "x",
    runDirectory: "r",
    artifact: "a",
    question: "?",
    coordinates: [],
    evidence: [],
    missingCropEvidence: false,
    citations: [],
    options: [],
  }) as unknown as PendingDecision;

const unjudgedB: GateVerdict = {
  kind: "unjudged",
  reason: "no baseline for B",
  line: "idiom check --gate: unjudged: no baseline for B",
  unjudgedFlows: ["B"],
};
const notCovered: GateVerdict = {
  kind: "not-covered",
  reason: "x.css",
  line: "idiom check --gate: not covered: x.css",
  files: ["x.css"],
  unjudgedFlows: [],
};

function ladder(
  checked: Array<{ flow: string; summary: CheckSummary }>,
  verdict: GateVerdict | undefined,
  deferred: "fail" | "warn",
) {
  const lines: string[] = [];
  const filtered = gatedEntries(checked, verdict);
  const outcome = (() => {
    try {
      gateExit({
        verdict,
        ...filtered,
        failOn: "major",
        deferred,
        writeErr: (line) => lines.push(line),
      });
      return "pass";
    } catch (error) {
      if (error instanceof DeferredCheck) return "deferred";
      if (error instanceof DecisionNeeded) return "decision";
      if (error instanceof IdiomError) return "failed";
      throw error;
    }
  })();
  return { outcome, lines, gated: filtered.gated.map((entry) => entry.flow) };
}

test("the exit ladder gates findings and questions from judged flows only", () => {
  const A = { flow: "A", summary: summary([]) };
  const AMajor = {
    flow: "A",
    summary: summary([{ id: "f1", severity: "major" }]),
  };
  const BMajor = {
    flow: "B",
    summary: summary([{ id: "f2", severity: "major" }], [question("k1")]),
  };
  // B is unjudged: its major and its question never fail the gate.
  expect(ladder([A, BMajor], unjudgedB, "warn")).toEqual({
    outcome: "pass",
    lines: [
      "Warning: idiom check --gate: unjudged: no baseline for B; continuing because --deferred warn was selected.",
    ],
    gated: ["A"],
  });
  expect(ladder([A, BMajor], unjudgedB, "fail")).toMatchObject({
    outcome: "deferred",
    lines: ["idiom check --gate: unjudged: no baseline for B"],
  });
  // A judged regression still exits 1 ahead of the verdict.
  expect(ladder([AMajor, BMajor], unjudgedB, "warn").outcome).toBe("failed");
  // A judged flow's question still exits 4.
  const AAsks = { flow: "A", summary: summary([], [question("k2")]) };
  expect(ladder([AAsks, BMajor], unjudgedB, "warn").outcome).toBe("decision");
  // One question both flows raised: the judged flow raised it, so it gates.
  const AShares = { flow: "A", summary: summary([], [question("k1")]) };
  expect(ladder([AShares, BMajor], unjudgedB, "warn").outcome).toBe("decision");
  // Not covered: nothing gates, on any flow.
  expect(ladder([AMajor, AAsks], notCovered, "warn")).toMatchObject({
    outcome: "pass",
    gated: [],
  });
  expect(ladder([AMajor], notCovered, "fail").outcome).toBe("deferred");
  // No verdict: today's ladder.
  expect(ladder([A, BMajor], undefined, "warn").outcome).toBe("failed");
  expect(
    ladder(
      [A, { flow: "B", summary: summary([], [question("k3")]) }],
      undefined,
      "warn",
    ).outcome,
  ).toBe("decision");
});

test("gate conditions carry the verdict and name the advance fix", () => {
  const comparison = { mode: "none", base: BASE };
  const plain = fromGateComparison({ flow: "site", comparison });
  expect(plain).toMatchObject({ key: "baseline:site", cause: "baseline" });
  expect(plain?.verdict).toBeUndefined();
  const tagged = fromGateComparison({
    flow: "site",
    comparison,
    verdict: "unjudged",
  });
  expect(tagged).toMatchObject({
    key: "baseline:site",
    verdict: "unjudged",
    fix: "idiom baseline advance site, or wire the autobuild-baseline finalize step so baselines stay current",
  });
  expect(tagged?.what).toContain(
    "gate verdict unjudged (open findings not gated)",
  );
  expect(
    fromGateComparison({
      flow: "site",
      comparison: { ...comparison, stale: true },
      verdict: "unjudged",
    })?.what,
  ).toContain("is stale (checks configuration changed)");
  expect(
    fromGateComparison({
      flow: "site",
      comparison: { mode: "fallback", base: BASE },
      verdict: "unjudged",
    }),
  ).toBeUndefined();
  const coverage = fromCoverageGap({
    mode: "gate",
    flows: ["site"],
    files: gap.files,
    tokens: gap.tokens,
  });
  expect(coverage).toMatchObject({
    key: "coverage",
    cause: "coverage",
    verdict: "not-covered",
    subcause: "surface-not-covered",
  });
  expect(conditionLine(coverage)).toBe(
    "idiom gate: coverage: site: no captured state renders the changed surface of components/Carousel.module.css (.Carousel.track .Carousel.slide); gate verdict not covered — fix: add a state that shows it, or capture the states without one",
  );
  expect(conditionTitle(coverage)).toMatch(/^Idiom cannot review site: /);
});

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("the store keeps a condition's verdict and still reads entries without one", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-verdict-store-"));
  directories.push(directory);
  const path = join(directory, ".idiom/reports/conditions.json");
  await mkdir(join(directory, ".idiom/reports"), { recursive: true });
  // An older store: no verdict field anywhere.
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      conditions: [
        {
          key: "app-start",
          cause: "app-start",
          flows: ["site"],
          line: "idiom gate: app-start: site: x — fix: y",
          mode: "gate",
          firstSeen: "2026-11-01T00:00:00.000Z",
          lastSeen: "2026-11-01T00:00:00.000Z",
          runs: 1,
        },
      ],
    }),
  );
  expect(await readConditions(path)).toHaveLength(1);
  const baseline = fromGateComparison({
    flow: "site",
    comparison: { mode: "none", base: BASE },
    verdict: "unjudged",
  });
  if (baseline === undefined) throw new Error("expected a condition");
  await recordConditions({
    path,
    mode: "gate",
    observed: [
      baseline,
      fromCoverageGap({
        mode: "gate",
        flows: ["site"],
        files: gap.files,
        tokens: gap.tokens,
      }),
    ],
    cleared: [],
    now: new Date("2026-11-28T00:00:00.000Z"),
  });
  const open = await openConditions(path);
  expect(open).toContainEqual(
    expect.objectContaining({ key: "baseline:site", verdict: "unjudged" }),
  );
  expect(open).toContainEqual(
    expect.objectContaining({
      key: "coverage",
      cause: "coverage",
      verdict: "not-covered",
    }),
  );
  expect(
    open.find((entry) => entry.key === "app-start")?.verdict,
  ).toBeUndefined();
  // A covered gate clears the coverage condition.
  const outcome = await recordConditions({
    path,
    mode: "gate",
    observed: [],
    cleared: [{ key: "coverage" }],
    now: new Date("2026-11-29T00:00:00.000Z"),
  });
  expect(outcome.resolved.map((entry) => entry.key)).toEqual(["coverage"]);
});
