import type { Deadline } from "./deadline.js";
import { RUN_BUDGET_EXHAUSTED } from "./run-budget.js";

/** The not-reached reason for work the flow budget had no time left for. */
export const FLOW_PROBE_EXHAUSTED = "flow probe time exhausted";
/** A state's flow-budget share expired while its controls waited. */
export const FLOW_SHARE_EXPIRED = "flow budget share";
/** A state's own budget (no flow budget) expired. */
export const STATE_BUDGET_EXPIRED = "state budget";
/** With no flow target, the capture lifetime ended. */
export const CAPTURE_LIFETIME_EXPIRED = "capture.maxMinutes";
/** The clicks left the rest of the state's time to its held replays. */
export const HELD_REPLAY_RESERVE = "held replay reserve";
/** Nested menu items share one small budget, and it ran out. */
export const NESTED_MENU_BUDGET = "nested-menu budget";
/** An unexpected error ended the state's probe. */
export const PROBE_STOPPED_EARLY = "probe stopped early";
/**
 * Final reasons the flow ledgers give work that no round reached before the
 * time ran out: every state that shows it was offered it, and none finished.
 */
export const NOT_COMPLETED_ANY_STATE =
  "not completed in any state that shows it";
export const NESTED_NOT_REACHED_ANY_STATE =
  "nested items not reached in any state that shows it";
/** A control's assigned state ended before reaching it. */
export function assignedStateIncomplete(state: string): string {
  return `assigned state ${state} did not complete`;
}

const LOSS_REASONS = new Set([
  FLOW_PROBE_EXHAUSTED,
  RUN_BUDGET_EXHAUSTED,
  FLOW_SHARE_EXPIRED,
  STATE_BUDGET_EXPIRED,
  CAPTURE_LIFETIME_EXPIRED,
  HELD_REPLAY_RESERVE,
  NESTED_MENU_BUDGET,
  NOT_COMPLETED_ANY_STATE,
  NESTED_NOT_REACHED_ANY_STATE,
]);

/**
 * Whether a not-reached reason is coverage lost to time or budget, as
 * opposed to deliberate scoping (gate-unchanged, outside the changed
 * surface, repeated-row samples, checks.probe.maxControls, nested-menu
 * limits, unavailable controls). Accepts the row's `skipped` text as-is.
 */
export function isProbeLossReason(reason: string): boolean {
  const text = reason
    .replace(/^not reached:\s*/i, "")
    .replace(/\s*\([^()]*\)\s*$/, "")
    .trim();
  if (LOSS_REASONS.has(text)) return true;
  if (text.startsWith(`${PROBE_STOPPED_EARLY}:`)) return true;
  // The control's assigned state ran out before reaching it.
  return /^assigned state .* did not complete$/.test(text);
}

export type ProbeBudgetLease = {
  /**
   * The state deadline's allowance. With a floor, before the state's first
   * control settles, this also covers its setup (see createFlowProbeBudget).
   */
  shareMs(): number;
  /** What the state may spend in total: its grant plus refunds, capped. */
  grantMs(): number;
  start(
    deadline: Pick<Deadline, "extend"> & Partial<Pick<Deadline, "limit">>,
  ): void;
  /**
   * The state's first top-level control settled after `stateElapsedMs`, the
   * attempt itself taking `attemptMs`: the deadline comes down to the grant.
   */
  firstSettled(stateElapsedMs: number, attemptMs: number): void;
  /**
   * Whether the state may start another top-level control, with
   * `remainingTopLevel` still queued and `stateElapsedMs` spent.
   */
  mayContinue(remainingTopLevel: number, stateElapsedMs: number): boolean;
  finish(spentMs: number): void;
};

/**
 * One aggregate flow allowance, divided by assigned work, with live refunds.
 * With `deadlineAt`, no state's share runs past that monotonic time.
 *
 * With `floorMs`, every state gets time for at least one control before any
 * state takes a second:
 *
 * - **Floor-first grants.** Each state is granted an equal
 *   `min(floorMs, totalMs / states)` first; the rest is split by weight.
 * - **Setup is covered.** Until a state's first control settles, its
 *   deadline allowance is `max(grant, wallLeft − owedFloors)`, where
 *   `owedFloors` is the floors of states not started yet, per lane. A slow
 *   replay or enumeration may use spare wall time, never the floors other
 *   states still need, and never past `deadlineAt`. It can overrun the
 *   flow's target, bounded by the wall deadline.
 * - **Reconcile.** Once the first control settles, the deadline comes down
 *   to what the grant still allows.
 * - **Tight budgets yield.** Before a second or later control, the state
 *   stops when it has spent its grant, or when the flow is tight and some
 *   other unfinished state has not settled its first control. Tight means
 *   the projected remaining work (every unfinished state's queued controls
 *   at the observed per-control cost, plus the observed setup still ahead
 *   of each state that has not reached a control) exceeds `wallLeft × lanes`. A state that yields
 *   leaves its queue for later rounds to requeue.
 * - **Refunds** go first to states that have not reached a control yet.
 *
 * Without `floorMs` the budget behaves as a plain weighted split.
 */
export function createFlowProbeBudget(
  totalMs: number,
  work: Array<{
    id: string;
    count: number;
    /** Top-level controls queued (default `count`), for the tight check. */
    controls?: number | undefined;
  }>,
  limit?: { deadlineAt: number; now: () => number },
  options: { floorMs?: number | undefined; lanes?: number | undefined } = {},
): Map<string, ProbeBudgetLease> {
  const totalWork = work.reduce(
    (sum, item) => sum + Math.max(1, item.count),
    0,
  );
  const floored = (options.floorMs ?? 0) > 0 && work.length > 0;
  const lanes = Math.max(1, options.lanes ?? 1);
  const floorEach = floored
    ? Math.min(options.floorMs ?? 0, totalMs / work.length)
    : 0;
  const rest = Math.max(0, totalMs - floorEach * work.length);
  const slots = work.map((item) => ({
    ...item,
    count: Math.max(1, item.count),
    grant: floored
      ? floorEach + (rest * Math.max(1, item.count)) / totalWork
      : (totalMs * Math.max(1, item.count)) / totalWork,
    done: false,
    /** Longest share the wall-clock limit allows, fixed when the state starts. */
    cap: Number.POSITIVE_INFINITY,
    fixed: false,
    started: false,
    startedAt: 0,
    /** The state's first top-level control settled. */
    firstDone: false,
    /** The deadline still carries the setup allowance, not the grant. */
    preFirst: floored,
    /** Top-level controls still queued, as last reported. */
    queued: Math.max(1, item.controls ?? item.count),
    deadline: undefined as
      | (Pick<Deadline, "extend"> & Partial<Pick<Deadline, "limit">>)
      | undefined,
  }));
  type Slot = (typeof slots)[number];
  /** Observed maxima across states; the floor stands in before any. */
  let costEstimate: number | undefined;
  let setupEstimate: number | undefined;
  const fix = (slot: Slot) => {
    if (slot.fixed || !limit) return;
    slot.fixed = true;
    slot.cap = Math.max(0, limit.deadlineAt - limit.now());
  };
  const grantOf = (slot: Slot) => Math.min(slot.grant, slot.cap);
  const wallLeft = () =>
    limit ? Math.max(0, limit.deadlineAt - limit.now()) : undefined;
  const owedFloors = (self: Slot) =>
    slots
      .filter((other) => other !== self && !other.started && !other.done)
      .reduce((sum) => sum + floorEach, 0) / lanes;
  const tight = (self: Slot, remainingTopLevel: number) => {
    const left = wallLeft();
    if (left === undefined) return false;
    const cost = costEstimate ?? floorEach;
    const setup = setupEstimate ?? floorEach;
    let projected = Math.max(0, remainingTopLevel) * cost;
    for (const other of slots) {
      if (other === self || other.done) continue;
      projected += other.queued * cost;
      // Setup still ahead: all of it, or what a started state has left.
      if (!other.started) projected += setup;
      else if (!other.firstDone && limit)
        projected += Math.max(0, setup - (limit.now() - other.startedAt));
    }
    return projected > left * lanes;
  };
  const leases = new Map<string, ProbeBudgetLease>(
    slots.map((slot) => [
      slot.id,
      {
        shareMs: () => {
          fix(slot);
          const grant = grantOf(slot);
          if (!slot.preFirst) return grant;
          const left = wallLeft();
          if (left === undefined) return grant;
          return Math.min(slot.cap, Math.max(grant, left - owedFloors(slot)));
        },
        grantMs: () => grantOf(slot),
        start(deadline) {
          fix(slot);
          slot.started = true;
          slot.startedAt = limit?.now() ?? 0;
          slot.deadline = deadline;
        },
        firstSettled(stateElapsedMs, attemptMs) {
          if (!floored || slot.firstDone) return;
          slot.firstDone = true;
          slot.queued = Math.max(0, slot.queued - 1);
          const attempt = Math.max(0, attemptMs);
          costEstimate = Math.max(costEstimate ?? 0, attempt);
          setupEstimate = Math.max(
            setupEstimate ?? 0,
            Math.max(0, stateElapsedMs - attempt),
          );
          slot.preFirst = false;
          const remaining = grantOf(slot) - stateElapsedMs;
          // Setup overspent the grant: mayContinue ends the state cleanly.
          if (remaining > 0) slot.deadline?.limit?.(remaining);
        },
        mayContinue(remainingTopLevel, stateElapsedMs) {
          if (!floored) return true;
          slot.queued = Math.max(0, remainingTopLevel);
          if (stateElapsedMs >= grantOf(slot)) return false;
          const waiting = slots.some(
            (other) => other !== slot && !other.done && !other.firstDone,
          );
          return !(waiting && tight(slot, remainingTopLevel));
        },
        finish(spentMs) {
          if (slot.done) return;
          slot.done = true;
          const refund = Math.max(0, grantOf(slot) - spentMs);
          const remaining = slots.filter((other) => !other.done);
          // With a floor, states that have not reached a control come first.
          const waiting = floored
            ? remaining.filter((other) => !other.firstDone)
            : [];
          const recipients = waiting.length > 0 ? waiting : remaining;
          const weight = recipients.reduce(
            (sum, other) => sum + other.count,
            0,
          );
          for (const other of recipients) {
            // A state that has not started yet takes its cap when it does.
            const before = grantOf(other);
            other.grant += (refund * other.count) / weight;
            const extra = grantOf(other) - before;
            // Before its first control the deadline carries the setup
            // allowance already; the refund raises the grant only.
            if (extra > 0 && !other.preFirst) other.deadline?.extend(extra);
          }
        },
      } satisfies ProbeBudgetLease,
    ]),
  );
  return leases;
}
