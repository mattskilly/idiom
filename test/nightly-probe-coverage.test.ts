import { expect, test } from "vitest";
import { type NightlyResult, renderNightly } from "../src/commands/nightly.js";
import { breakingConditions } from "../src/unattended/condition.js";
import { ADVISORY_NOT_FILED } from "../src/unattended/file.js";

const result = (overrides: Partial<NightlyResult> = {}): NightlyResult => ({
  flows: [
    {
      flow: "checkout",
      status: "checked",
      newFindings: 0,
      probeCoverage: { reached: 1, candidates: 10, routesProbed: 1, routes: 3 },
    },
    { flow: "settings", status: "checked", newFindings: 2 },
  ],
  unchecked: [],
  sink: "directory",
  filing: { status: "filed" },
  severity: "major",
  labels: ["idiom"],
  outDirectory: "/tmp/nightly",
  ledgerPath: "/tmp/ledger.json",
  dryRun: false,
  belowSeverity: 0,
  outcomes: [],
  digest: [],
  conditions: [
    {
      key: "probe:checkout",
      cause: "probe",
      line: "idiom nightly: probe: checkout: probe coverage: 10% … — fix: re-run on an idle host",
      advisory: true,
    },
  ],
  conditionOutcomes: [
    { key: "probe:checkout", kind: "skipped", message: ADVISORY_NOT_FILED },
  ],
  conditionMessages: [],
  ...overrides,
});

test("nightly prints each flow's coverage line and a warning for advisory conditions", () => {
  const lines = renderNightly(result()).split("\n");
  expect(lines.slice(0, 4)).toEqual([
    "checkout: 0 new finding(s)",
    "  warning: probe coverage: 10% of candidates reached (1 of 3 routes probed at least once)",
    "settings: 2 new finding(s)",
    "warning: idiom nightly: probe: checkout: probe coverage: 10% … — fix: re-run on an idle host",
  ]);
  expect(lines).toContain(
    "condition probe:checkout: not filed (advisory; recorded for idiom doctor)",
  );
  // The exit filter leaves an advisory-only night clean.
  expect(breakingConditions(result().conditions)).toEqual([]);
});
