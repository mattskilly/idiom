import type { CheckTuple, FindingCandidate } from "../src/checks/types.js";
import {
  applySurfaceKindToDrafts,
  buildDeterministicDrafts,
} from "../src/review/findings.js";
import { type Flow, flowSchema } from "../src/schemas/flow.js";
import type { FindingSeverity } from "../src/schemas/severity.js";
import {
  resolveSurfaceKind,
  type SurfaceKind,
  surfaceKindSeverities,
} from "../src/surface-kind.js";

/** A one-state web flow, optionally declaring a surface kind. */
export function kindFlow(
  state: string,
  surfaceKind?: SurfaceKind | undefined,
  extra: Record<string, unknown> = {},
): Flow {
  return flowSchema.parse({
    id: "f",
    title: "F",
    intent: [],
    setup: [],
    target: { kind: "web" },
    ...(surfaceKind === undefined ? {} : { surfaceKind }),
    ...extra,
    states: [{ id: state, description: state, url: "/", expect: {} }],
  });
}

/**
 * Builds real deterministic drafts from a check's candidates and applies the
 * surface-kind pass under a flow declared each kind, and undeclared.
 */
export function severitiesUnderEachKind(
  tuple: CheckTuple,
  candidates: FindingCandidate[],
): Record<SurfaceKind | "undeclared", FindingSeverity[]> {
  const drafts = buildDeterministicDrafts({
    runId: "run",
    tuples: [tuple],
    entries: candidates.map((candidate) => ({
      tuple,
      candidate,
      checkOrder: 0,
    })),
  });
  const under = (kind: SurfaceKind | undefined) => {
    const flow = kindFlow(tuple.state, kind);
    return applySurfaceKindToDrafts(drafts, (state) =>
      resolveSurfaceKind(flow, state),
    ).map((draft) => draft.finding.severity);
  };
  return {
    persuade: under("persuade"),
    operate: under("operate"),
    read: under("read"),
    undeclared: under(undefined),
  };
}

/** What the table says each kind's severity should be, for one rule. */
export function expectedSeverities(
  rule: keyof typeof surfaceKindSeverities,
): Record<SurfaceKind, FindingSeverity> {
  const row = surfaceKindSeverities[rule];
  if (row === undefined) throw new Error(`no surface-kind row for ${rule}`);
  return row;
}
