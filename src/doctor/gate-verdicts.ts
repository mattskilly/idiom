/** The `idiom doctor --gate` verdicts, in the order the first match wins. */
export const GATE_VERDICT_KINDS = [
  "ready",
  "cannot-plan",
  "wrapper-refuses",
  "not-wired",
  "server",
  "not-covered",
  "over-budget",
  "unjudged",
] as const;
export type GateVerdictKind = (typeof GATE_VERDICT_KINDS)[number];
