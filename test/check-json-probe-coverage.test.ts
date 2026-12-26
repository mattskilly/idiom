import { expect, test } from "vitest";
import type { CheckSummary } from "../src/commands/check.js";
import type { ChangedCheckResult } from "../src/commands/check-changed.js";
import {
  aggregateProbeCoverage,
  changedCheckJson,
} from "../src/commands/check-json.js";

const summary = (probeCoverage?: CheckSummary["probeCoverage"]) =>
  ({
    flow: "f",
    reportPath: "/tmp/report.md",
    findings: [],
    blocking: 0,
    ...(probeCoverage === undefined ? {} : { probeCoverage }),
  }) as unknown as CheckSummary;

const verdictOptions = {
  failOn: "major",
  base: "/tmp",
  tested: { commit: null, short: null, base: null, ahead: null, behind: null },
} as const;

const output = (summaries: CheckSummary[]) =>
  ({
    selection: { files: [], selected: [] },
    checkedStates: summaries.length,
    checks: summaries.map((entry, index) => ({
      flow: `flow-${index}`,
      status: "checked",
      summary: entry,
    })),
  }) as unknown as ChangedCheckResult;

test("--changed --json sums probe reach over checked flows, absent when none probed", () => {
  const json = changedCheckJson(
    output([
      summary({ reached: 2, candidates: 4, routesProbed: 1, routes: 2 }),
      summary(),
      summary({ reached: 6, candidates: 6, routesProbed: 3, routes: 3 }),
    ]),
    verdictOptions,
  );
  expect(json.probeCoverage).toEqual({
    reached: 8,
    candidates: 10,
    routesProbed: 4,
    routes: 5,
  });
  expect(
    "probeCoverage" in changedCheckJson(output([summary()]), verdictOptions),
  ).toBe(false);
  expect(aggregateProbeCoverage([])).toBeUndefined();
});
