/**
 * The order a state probes its controls in: most valuable first, so a budget
 * that runs out drops the least useful work. Lower tiers go first; within a
 * tier, the probe's own check priority, then DOM order (the sort is stable).
 *
 * Precedence: `changed` outranks everything. Otherwise `repeated` outranks
 * `primary` and `check`, so a submit or check candidate repeated down a list
 * (per-row "Book" buttons) ranks with the repeated rows, last.
 */
export const PROBE_VALUE_TIERS = [
  /** Near the gate's changed surface, or changed since the reference run. */
  "changed",
  /** A submit action: the state's primary action. */
  "primary",
  /** The probe's own singleton check candidates (ledger priority 0–2). */
  "check",
  /** Ordinary singleton controls. */
  "ordinary",
  /** Repeated rows: list items, table rows, same role+name+region ×3. */
  "repeated",
] as const;

export type ProbeValueTier = (typeof PROBE_VALUE_TIERS)[number];

type Orderable = {
  role?: string | undefined;
  name: string;
  region?: string | undefined;
  submit?: boolean | undefined;
  repeated?: boolean | undefined;
  repeatedGroup?: string | undefined;
};

export type ProbeOrderContext<T> = {
  /** Near the changed surface or changed since the reference run. */
  changed: (candidate: T) => boolean;
  /** The probe's check priority; ORDINARY_PRIORITY for ordinary controls. */
  priority: (candidate: T) => number;
  /** Extra tiebreak after priority (the planned group's "own" first). */
  tiebreak?: ((candidate: T) => number) | undefined;
};

/** Below this ledger priority a singleton is one of the probe's own checks. */
const CHECK_PRIORITY_LIMIT = 3;

/** Same role, name and region this many times reads as a repeated row. */
const REPEATED_COUNT = 3;

const actionOf = (candidate: Orderable) =>
  `${candidate.role}|${candidate.name}|${candidate.region}`;

/**
 * Whether a control reads as a repeated row among `candidates`: flagged
 * repeated, in a repeated group (unless `groups` is false), or the same
 * role, name and region three or more times.
 */
export function repeatedIn<T extends Orderable>(
  candidates: readonly T[],
  options: { groups?: boolean } = {},
): (candidate: T) => boolean {
  const counts = new Map<string, number>();
  for (const candidate of candidates)
    counts.set(actionOf(candidate), (counts.get(actionOf(candidate)) ?? 0) + 1);
  return (candidate) =>
    candidate.repeated === true ||
    (options.groups !== false && candidate.repeatedGroup !== undefined) ||
    (counts.get(actionOf(candidate)) ?? 0) >= REPEATED_COUNT;
}

/** The value tier of one control, among the controls it is ordered with. */
export function valueTier<T extends Orderable>(
  candidate: T,
  context: ProbeOrderContext<T> & { repeated: (candidate: T) => boolean },
): ProbeValueTier {
  if (context.changed(candidate)) return "changed";
  if (context.repeated(candidate)) return "repeated";
  if (candidate.submit === true) return "primary";
  if (context.priority(candidate) < CHECK_PRIORITY_LIMIT) return "check";
  return "ordinary";
}

/** Controls in value order: tier, then priority, then tiebreak, then DOM. */
export function orderByValue<T extends Orderable>(
  candidates: readonly T[],
  context: ProbeOrderContext<T>,
): T[] {
  const repeated = repeatedIn(candidates);
  const rank = new Map(
    candidates.map((candidate) => [
      candidate,
      PROBE_VALUE_TIERS.indexOf(valueTier(candidate, { ...context, repeated })),
    ]),
  );
  return [...candidates].sort(
    (a, b) =>
      (rank.get(a) ?? 0) - (rank.get(b) ?? 0) ||
      context.priority(a) - context.priority(b) ||
      (context.tiebreak?.(a) ?? 0) - (context.tiebreak?.(b) ?? 0),
  );
}
