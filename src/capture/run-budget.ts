/**
 * The share of a `check --changed` budget the base capture may use. The head
 * capture (the changed states themselves) always keeps the rest.
 */
export const BASE_BUDGET_SHARE = 0.5;

/**
 * A wall-clock budget for a whole `check --changed` run. It only stops new
 * work from starting: a state already under way finishes, and nothing in
 * flight is aborted.
 */
export class RunBudget {
  readonly ms: number;
  readonly deadlineAt: number;
  readonly #clock: () => number;

  constructor(
    ms: number,
    clock: () => number = () => performance.now(),
    deadlineAt?: number,
  ) {
    this.ms = Math.max(0, Number.isFinite(ms) ? ms : 0);
    this.#clock = clock;
    this.deadlineAt = deadlineAt ?? clock() + this.ms;
  }

  now(): number {
    return this.#clock();
  }

  expired(): boolean {
    return this.#clock() >= this.deadlineAt;
  }

  remainingMs(): number {
    return Math.max(0, this.deadlineAt - this.#clock());
  }

  /**
   * A child budget for part of the run: it ends at `fraction` of this
   * budget's length from now, and never later than this budget does.
   */
  share(fraction: number): RunBudget {
    const length = Math.max(0, fraction) * this.ms;
    const deadline = Math.min(this.deadlineAt, this.#clock() + length);
    return new RunBudget(length, this.#clock, deadline);
  }
}

/** A run budget as one capture applies it. */
export type CaptureRunBudget = {
  budget: RunBudget;
  /**
   * The head capture always checks at least one state: the first state it
   * starts is never stopped by the budget. Base captures are not exempt.
   */
  exemptFirstState: boolean;
};

/** The reason the probe ledgers give controls a run budget cut. */
export const RUN_BUDGET_EXHAUSTED = "run budget reached";
