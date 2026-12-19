import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { CheckSummary } from "../src/commands/check.js";
import {
  gatedEntries,
  gateExit,
  handleVerdict,
} from "../src/commands/gate-exit.js";
import { DecisionNeeded, DeferredCheck, IdiomError } from "../src/errors.js";
import { gateVerdict } from "../src/gate/render.js";
import type { GateVerdict } from "../src/gate/types.js";
import { compareInteractions } from "../src/interaction-contract/compare.js";
import type { PendingDecision } from "../src/schemas/pending-decision.js";
import {
  conditionLine,
  conditionTitle,
  fromCoverageGap,
  fromGateComparison,
  fromInteractionContract,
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
  expect(coverage.detail).toEqual(["file: components/Carousel.module.css"]);
});

test("a coverage gap with matching unopened surfaces names their draft states, at most three", () => {
  const suggestion = (index: number) => ({
    flow: "site",
    kind: "disclosure" as const,
    label: `Home › Settings ${index}`,
    draft: {
      id: `home-settings-${index}-open`,
      description: "Home with Settings expanded",
      url: "/",
      steps: [{ action: "click" as const, selector: `#s${index}` }],
      expect: {},
    },
  });
  const one = [suggestion(1)];
  const condition = fromCoverageGap({
    mode: "gate",
    flows: ["site"],
    files: gap.files,
    tokens: gap.tokens,
    suggestions: one,
  });
  const fix = `add state "home-settings-1-open" to flow site (Home › Settings 1, disclosure): paste its draft into the flow's "states", then capture it`;
  expect(condition.fix).toBe(fix);
  expect(condition.detail).toEqual([
    "file: components/Carousel.module.css",
    `site: add to "states": ${JSON.stringify(one[0]?.draft)}`,
  ]);
  expect(
    gateVerdict({
      coverageGap: { ...gap, suggestions: one },
      unjudged: [],
    })?.line.endsWith(`— fix: ${fix}`),
  ).toBe(true);

  const four = [1, 2, 3, 4].map(suggestion);
  const many = fromCoverageGap({
    mode: "gate",
    flows: ["site"],
    files: gap.files,
    tokens: gap.tokens,
    suggestions: four,
  });
  expect(many.fix).toBe(
    `add one of these states to its flow's "states": "home-settings-1-open" to flow site (Home › Settings 1, disclosure), "home-settings-2-open" to flow site (Home › Settings 2, disclosure), "home-settings-3-open" to flow site (Home › Settings 3, disclosure); paste its draft, then capture it`,
  );
  expect(many.detail).toHaveLength(4);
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

const loosened = {
  file: ".idiom/project.json" as const,
  path: "checks.centeringTolerance",
  from: "1.5",
  to: "4",
  rules: ["text-centering"],
};

test("a loosened config is an unjudged verdict that --deferred warn does not downgrade", () => {
  const verdict = gateVerdict({ unjudged: [], loosened: [loosened] });
  expect(verdict).toMatchObject({
    kind: "unjudged",
    unjudgedFlows: [],
    loosened: [loosened],
  });
  expect(verdict?.line).toMatch(
    /^idiom check --gate: unjudged: config loosened: checks\.centeringTolerance 1\.5 → 4 \(text-centering unjudged\) — fix: revert it, or have a person commit it or run idiom decide --ratify/,
  );
  const inBuild = gateVerdict({
    unjudged: [],
    loosened: [loosened],
    presumeAgent: true,
  });
  expect(inBuild?.line).toContain(
    "lands the config change on the default branch",
  );
  expect(inBuild?.line).not.toContain("--ratify");
  const written: string[] = [];
  expect(() => handleVerdict(verdict, "warn", (m) => written.push(m))).toThrow(
    DeferredCheck,
  );
  expect(written).toEqual([verdict?.line]);
  // A baseline-only verdict still warns and continues.
  const baselineOnly = gateVerdict({
    unjudged: [{ flow: "site", base: BASE }],
  });
  const warned: string[] = [];
  expect(() =>
    handleVerdict(baselineOnly, "warn", (m) => warned.push(m)),
  ).not.toThrow();
  expect(warned[0]).toMatch(/^Warning: /);
  // Not covered names the loosening too.
  expect(
    gateVerdict({ coverageGap: gap, unjudged: [], loosened: [loosened] }),
  ).toMatchObject({ kind: "not-covered", loosened: [loosened] });
});

test("findings outrank a loosened config: exit 1 before 3", () => {
  const blocker = {
    id: "finding-1",
    fingerprint: "fp",
    severity: "blocker",
    category: "contrast",
    rule: "contrast",
    where: "s0/wide/light",
    problem: "x",
    fix: ["y"],
  };
  const summary = {
    flow: "site",
    findings: [blocker],
    blocking: 1,
  } as unknown as CheckSummary;
  expect(() =>
    gateExit({
      verdict: gateVerdict({ unjudged: [], loosened: [loosened] }),
      gated: [{ flow: "site", summary }],
      gatedDecisions: [],
      decisionIds: new Set(),
      failOn: "major",
      deferred: "warn",
      writeErr: () => undefined,
    }),
  ).toThrow(/check failed: 1 new\/open finding/);
});

test("contract unjudged states filter findings and shared question coordinates without waiving other states", () => {
  const verdict: GateVerdict = {
    kind: "unjudged",
    reason: "removed",
    line: "contract: removed",
    unjudgedFlows: [],
    unjudgedStates: [{ flow: "x", state: "removed" }],
    interactionContract: {
      version: 1,
      unjudgedStates: [{ flow: "x", state: "removed" }],
      comparisons: [
        {
          flow: "x",
          state: "removed",
          viewport: "wide",
          colorScheme: "light",
          status: "ran",
          preserved: [],
          removed: [
            {
              entry: {
                role: "button",
                name: "Save",
                selector: "#save",
                position: "body/0",
                rect: { x: 0, y: 0, width: 1, height: 1 },
              },
              authorized: false,
            },
          ],
          renamed: [],
          added: [],
        },
      ],
    },
  };
  const pending = {
    ...question("shared"),
    coordinates: [
      { state: "removed", viewport: "wide" },
      { state: "kept", viewport: "wide" },
    ],
  };
  const checked = [
    {
      flow: "x",
      summary: {
        ...summary([{ id: "bad", severity: "major" }], [pending]),
        findings: [
          { id: "bad", severity: "major", where: "kept/wide", source: "check" },
          {
            id: "gone",
            severity: "blocker",
            where: "removed/wide",
            source: "check",
          },
        ],
      } as unknown as CheckSummary,
    },
  ];
  const filtered = gatedEntries(checked, verdict);
  expect(
    filtered.gated[0]?.summary.findings.map((finding) => finding.id),
  ).toEqual(["bad"]);
  expect(filtered.gatedDecisions[0]?.coordinates).toEqual([
    { state: "kept", viewport: "wide" },
  ]);
  expect(checked[0]?.summary.findings).toHaveLength(2);
  expect(() =>
    gateExit({
      ...filtered,
      verdict,
      failOn: "major",
      deferred: "warn",
      writeErr: () => {},
    }),
  ).toThrow(IdiomError);
  expect(() =>
    gateExit({
      ...filtered,
      verdict,
      failOn: "never",
      deferred: "warn",
      writeErr: () => {},
    }),
  ).toThrow(DeferredCheck);
  // Missing before evidence is a missing baseline: --deferred warn may pass it.
  const comparison = verdict.interactionContract?.comparisons[0];
  if (!comparison) throw new Error("fixture");
  const unavailable: GateVerdict = {
    ...verdict,
    interactionContract: {
      version: 1,
      unjudgedStates: verdict.unjudgedStates ?? [],
      comparisons: [
        {
          ...comparison,
          status: "unavailable",
          reason: "no base",
          removed: [],
        },
      ],
    },
  };
  expect(() =>
    gateExit({
      ...filtered,
      verdict: unavailable,
      failOn: "never",
      deferred: "warn",
      writeErr: () => {},
    }),
  ).not.toThrow();
  // ...but the comparison still judged that state's findings.
  expect(() =>
    gateExit({
      ...gatedEntries(checked, unavailable),
      verdict: unavailable,
      failOn: "major",
      deferred: "warn",
      writeErr: () => {},
    }),
  ).toThrow(/check failed: 2 new\/open finding/);
});

test("contract conditions deduplicate and require the complete affected coordinate set to clear", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-contract-condition-"));
  const path = join(directory, "conditions.json");
  try {
    const entry = {
      role: "button" as const,
      name: "Save draft",
      selector: "#draft",
      position: "body/0",
      rect: { x: 0, y: 0, width: 20, height: 20 },
    };
    const tuple = (viewport: string, entries: (typeof entry)[]) => ({
      state: "review",
      viewport,
      interactionContract: {
        version: 1 as const,
        status: "ran" as const,
        entries,
      },
    });
    const comparison = (viewports: string[], removed: boolean) =>
      fromInteractionContract(
        compareInteractions({
          flow: "booking",
          before: viewports.map((v) => tuple(v, [entry])),
          after: viewports.map((v) => tuple(v, removed ? [] : [entry])),
          legacyColorScheme: "light",
        }),
        "gate",
      );
    const record = async (viewports: string[], removed: boolean) => {
      const { conditions, cleared } = comparison(viewports, removed);
      return recordConditions({
        path,
        mode: "gate",
        observed: conditions,
        cleared,
        now: new Date(),
      });
    };
    await record(["desktop", "mobile"], true);
    await record(["desktop"], true);
    expect(await openConditions(path)).toMatchObject([
      {
        cause: "contract",
        runs: 2,
        coordinates: ["desktop/light", "mobile/light"],
      },
    ]);
    await record(["desktop"], false);
    expect(await openConditions(path)).toHaveLength(1);
    await record(["desktop", "mobile"], false);
    expect(await openConditions(path)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an errored state exits 3 after blocking findings, even ungated and under --deferred warn", () => {
  const errored = {
    flow: "other",
    summary: {
      flow: "other",
      findings: [],
      blocking: 0,
      erroredStates: [
        {
          state: "s1",
          viewport: "wide",
          colorScheme: "light",
          message: "probe exploded",
        },
      ],
    } as unknown as CheckSummary,
  };
  const clean = {
    flow: "site",
    summary: {
      flow: "site",
      findings: [],
      blocking: 0,
    } as unknown as CheckSummary,
  };
  const lines: string[] = [];
  const exit = (gated: (typeof clean)[]) => () =>
    gateExit({
      verdict: undefined,
      gated,
      checked: [clean, errored],
      gatedDecisions: [],
      decisionIds: new Set(),
      failOn: "major",
      deferred: "warn",
      writeErr: (line) => lines.push(line),
    });
  expect(exit([clean])).toThrow(DeferredCheck);
  expect(lines.join("\n")).toContain(
    "1 state(s) errored and were not judged (other/s1/wide: probe exploded)",
  );
  const blocked = {
    ...clean,
    summary: {
      ...clean.summary,
      findings: [
        {
          id: "finding-1",
          fingerprint: "fp",
          severity: "blocker",
          category: "contrast",
          rule: "contrast",
          where: "s0/wide/light",
          problem: "x",
          fix: ["y"],
        },
      ],
      blocking: 1,
    } as unknown as CheckSummary,
  };
  expect(exit([blocked])).toThrow(IdiomError);
});
