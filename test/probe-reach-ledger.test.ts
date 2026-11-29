import { expect, test } from "vitest";
import type { ProbeCandidate } from "../src/capture/probe.js";
import {
  FLOW_PROBE_EXHAUSTED,
  isProbeLossReason,
  NESTED_NOT_REACHED_ANY_STATE,
  NOT_COMPLETED_ANY_STATE,
} from "../src/capture/probe-budget.js";
import {
  controlIdentity,
  createProbeLedger,
} from "../src/capture/probe-ledger.js";
import { mergePlannedProbe } from "../src/capture/probe-merge.js";
import type { ProbeArtifact, ProbeResult } from "../src/checks/types.js";
import { computeProbeCoverage, probeReachLine } from "../src/coverage/probe.js";

test("the ledgers' cross-round final reasons count as coverage loss", () => {
  expect(
    isProbeLossReason(`not reached: ${NOT_COMPLETED_ANY_STATE} (tried a, b)`),
  ).toBe(true);
  expect(
    isProbeLossReason(`not reached: ${NESTED_NOT_REACHED_ANY_STATE}`),
  ).toBe(true);
  expect(
    isProbeLossReason("not reached: assigned state a did not complete"),
  ).toBe(true);
});

/**
 * A loaded multi-round flow end to end: two states yield after one control
 * per round, the ledger finalizes the rest after two offers, the merge
 * restates them, and coverage must still read the real reach and warn.
 */
test("time-starved controls finalized across rounds still read as low reach", () => {
  const ledger = createProbeLedger();
  const states = ["a", "b"];
  const controls = new Map(
    states.map((state) => [
      state,
      Array.from(
        { length: 10 },
        (_, index): ProbeCandidate => ({
          path: `#${state}-${index}`,
          selector: `#${state}-${index}`,
          name: `${state} control ${index}`,
          role: "button",
          signature: `#${state}-${index}`,
          repeated: false,
        }),
      ),
    ]),
  );
  ledger.plan(
    "p",
    states.map((state) => ({ state, candidates: controls.get(state) ?? [] })),
  );
  const key = (candidate: ProbeCandidate) =>
    controlIdentity({
      role: candidate.role ?? "",
      name: candidate.name,
      region: candidate.region,
      signature: candidate.signature ?? candidate.path,
    });
  const completed = (candidate: ProbeCandidate): ProbeResult => ({
    selector: candidate.selector,
    name: candidate.name,
    effects: ["dom"],
    persistent: true,
    status: "completed",
  });
  const artifacts = new Map<string, ProbeArtifact>(
    states.map((state) => [state, { status: "ran", results: [] }]),
  );
  // Two rounds: each state reaches one more control, then yields the rest.
  for (const round of [0, 1]) {
    for (const state of states) {
      const artifact = artifacts.get(state) as ProbeArtifact;
      const queue = controls.get(state) ?? [];
      const reached = queue[round] as ProbeCandidate;
      ledger.attempt("p", key(reached), state);
      const result = completed(reached);
      ledger.record("p", key(reached), state, result, []);
      artifact.results = [
        ...artifact.results.filter((row) => row.selector !== reached.selector),
        result,
        ...queue
          .slice(round + 1)
          .filter(
            (other) =>
              !artifact.results.some((row) => row.selector === other.selector),
          )
          .map(
            (other): ProbeResult => ({
              selector: other.selector,
              name: other.name,
              effects: [],
              persistent: true,
              status: "not-reached",
              skipped: `not reached: ${FLOW_PROBE_EXHAUSTED}`,
            }),
          ),
      ];
    }
    ledger.steal("p", new Set(states));
  }
  ledger.exhaust("p", FLOW_PROBE_EXHAUSTED);
  for (const state of states)
    mergePlannedProbe({
      ledger,
      partition: "p",
      state,
      candidates: controls.get(state) ?? [],
      artifact: artifacts.get(state) as ProbeArtifact,
    });
  const finals = states.flatMap((state) =>
    (artifacts.get(state)?.results ?? [])
      .filter((row) => row.status === "not-reached")
      .map((row) => row.skipped),
  );
  // The ledger gave the starved controls its own final reason.
  expect(finals.length).toBe(16);
  expect(
    finals.every((reason) => reason?.includes(NOT_COMPLETED_ANY_STATE)),
  ).toBe(true);
  const coverage = computeProbeCoverage({
    tuples: states.map((state) => ({
      state,
      viewport: "desktop",
      colorScheme: "light" as const,
      observations: {
        version: 2,
        probe: artifacts.get(state),
      },
    })) as unknown as Parameters<typeof computeProbeCoverage>[0]["tuples"],
  });
  expect(coverage?.reach).toEqual({
    reached: 4,
    candidates: 20,
    routesProbed: 2,
    routes: 2,
  });
  expect(probeReachLine(coverage?.reach as never)).toEqual({
    line: "warning: probe coverage: 20% of candidates reached (2 of 2 routes probed at least once)",
    warning: true,
  });
});
