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

/**
 * What a full restore in this state is expected to cost: the longest one
 * measured here; before one is measured, the state's measured reach (its
 * steps plus settle, which a restore repeats); with neither, 0. Never above
 * the restore bound (`restoreBudgetMs`).
 */
export function restoreEstimateMs(input: {
  restoreBudgetMs: number;
  longestRestoreMs?: number | undefined;
  reachMs?: number | undefined;
}): number {
  return Math.min(
    input.restoreBudgetMs,
    Math.max(0, input.longestRestoreMs ?? input.reachMs ?? 0),
  );
}

/**
 * The least state time a held replay needs to start: its restore estimate
 * (`restoreMs`), hold and settle (three delays) plus one control's timeout.
 * The replay spends its restore inside the same deadline, so a start check
 * without it let a replay start and then read "held replay timed out".
 * Below it the replay reads "not reached: probe budget".
 */
export function heldReplayStartMinMs(input: {
  delayMs: number;
  controlTimeoutMs: number;
  restoreMs: number;
}): number {
  return 3 * input.delayMs + input.controlTimeoutMs + input.restoreMs;
}

/**
 * The state time the clicks leave to the held replays (`budgetMs` is the
 * time granted for the clicks and replays, after setup): the smaller of 30%
 * of the budget and two replays' worth, but never less than the replay's
 * start minimum plus one worst-case click (`controlTimeoutMs + waitMs`).
 * The clicks check the reserve before each click, so the last click still
 * runs inside it; without the floor a slow click eats the replay's start.
 * A budget below the start minimum can't start a replay at all, so no
 * reserve is kept and the clicks use all of it.
 *
 * Worked examples (restore estimate 0; an estimate R adds R to the start
 * minimum, the floor and each replay's worth):
 *
 * Budget 40000, delay 1500, control 5000, wait 1500. The
 * start minimum is 3×1500 + 5000 = 9500; the old reserve min(0.3×40000,
 * 2×9500) = 12000 left a click only 2500 ms. Now the reserve is
 * max(12000, 9500 + 5000 + 1500) = 16000, so a click may take 6500 ms.
 *
 * Budget 8000, same timing, wait 350. 8000 < 9500, so the
 * reserve is 0. The floor would have been 9500 + 5000 + 350 = 14850,
 * stopping the clicks after the first one for a replay that still could
 * not start.
 */
export function heldReplayReserveMs(input: {
  budgetMs: number;
  delayMs: number;
  controlTimeoutMs: number;
  restoreMs: number;
  waitMs: number;
  failureFeedbackWithinMs?: number | undefined;
}): number {
  const startMin = heldReplayStartMinMs(input);
  if (input.budgetMs < startMin) return 0;
  const failureExtras =
    input.failureFeedbackWithinMs === undefined
      ? 0
      : input.failureFeedbackWithinMs + input.controlTimeoutMs;
  const proportional = Math.min(
    0.3 * input.budgetMs,
    2 * (startMin + failureExtras),
  );
  return Math.max(
    proportional,
    startMin + input.controlTimeoutMs + input.waitMs,
  );
}

/**
 * Whether the clicks stop now and leave the rest of the state's time to the
 * held replays. The reserve is sized from the time granted for the clicks
 * and replays after setup (`availableMs`), so a grant setup has already cut
 * below the replay's start minimum keeps no reserve. It applies only while
 * a replay the held phase will actually run is pending, and only while one
 * can still start: once `remainingMs` is below the start minimum the replay
 * reads "not reached: probe budget" anyway, so the clicks keep going. A
 * pending full restore before the next click (`restorePendingMs`) runs on
 * its own deadline and would eat the replay's time, so it raises the
 * threshold while it is pending. `restoreMs` is the replay's own restore
 * estimate, counted in its start minimum.
 */
export function heldReserveHolds(input: {
  /** A replay the held phase will run (not held or owned elsewhere). */
  pending: boolean;
  /** The state's grant minus the state time spent before the clicks. */
  availableMs: number;
  /** The state time left now. */
  remainingMs: number;
  /** The expected cost of a full restore before the next click, else 0. */
  restorePendingMs: number;
  /** The replay's own restore estimate (see `restoreEstimateMs`). */
  restoreMs: number;
  delayMs: number;
  controlTimeoutMs: number;
  waitMs: number;
  failureFeedbackWithinMs?: number | undefined;
}): boolean {
  if (!input.pending) return false;
  const reserve = heldReplayReserveMs({
    ...input,
    budgetMs: Math.max(0, input.availableMs),
  });
  if (reserve === 0) return false;
  if (input.remainingMs < heldReplayStartMinMs(input)) return false;
  return input.remainingMs < reserve + input.restorePendingMs;
}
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
