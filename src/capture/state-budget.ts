/** One state ran out of `capture.stateMaxMinutes`; only its work is aborted. */
export class StateBudgetExpired extends Error {
  constructor(
    readonly state: string,
    readonly limitMinutes: number,
    readonly step: string,
  ) {
    super(
      `state ${state} exceeded capture.stateMaxMinutes=${limitMinutes} during ${step}`,
    );
    this.name = "StateBudgetExpired";
  }
}

/** One active state is stopped to give V8 heap pressure a chance to subside. */
export class StateHeapExpired extends Error {
  constructor(
    readonly state: string,
    readonly step: string,
    readonly used: number,
    readonly limit: number,
    readonly threshold: number,
  ) {
    super(
      `state ${state} expired during ${step}: heap watchdog usage ${used} bytes exceeded ${threshold * 100}% of ${limit} bytes`,
    );
    this.name = "StateHeapExpired";
  }
}

export type StateExpiry = StateBudgetExpired | StateHeapExpired;

type Timers = {
  set: (callback: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};
const realTimers: Timers = {
  set: (callback, ms) =>
    setTimeout(callback, Math.max(1, Math.min(2_147_483_647, ms))),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

type Entry = {
  inFlight: number;
  /** Time already spent with work in flight, before the current span. */
  spent: number;
  /** When the current span began (inFlight > 0). */
  since: number;
  step: string;
  controller: AbortController;
  timer?: unknown;
};

/**
 * Per-state time budgets. A state's clock runs only while some of its work
 * is in flight (the union of its spans across lanes and passes), so time
 * spent queued behind other states is not charged to it. Without a time
 * limit, accounting still supports heap expiry.
 */
export class StateBudgets {
  private entries = new Map<string, Entry>();
  private readonly limitMs: number | undefined;
  constructor(
    readonly limitMinutes: number | undefined,
    private clock: () => number = () => performance.now(),
    private timers: Timers = realTimers,
  ) {
    this.limitMs =
      limitMinutes === undefined
        ? undefined
        : Math.min(Number.MAX_SAFE_INTEGER, limitMinutes * 60_000);
  }
  get enabled(): boolean {
    return this.limitMs !== undefined;
  }
  private entry(state: string): Entry {
    let entry = this.entries.get(state);
    if (entry === undefined) {
      entry = {
        inFlight: 0,
        spent: 0,
        since: 0,
        step: "capture",
        controller: new AbortController(),
      };
      this.entries.set(state, entry);
    }
    return entry;
  }
  private abort(entry: Entry, reason: StateExpiry): void {
    if (!entry.controller.signal.aborted) entry.controller.abort(reason);
  }
  private expire(state: string, entry: Entry) {
    if (this.limitMinutes !== undefined)
      this.abort(
        entry,
        new StateBudgetExpired(state, this.limitMinutes, entry.step),
      );
  }
  /** Stop one longest-running active state, allowing an earlier victim to drain first. */
  expireLongest(
    used: number,
    limit: number,
    threshold: number,
  ): StateExpiry | undefined {
    const entries = [...this.entries];
    if (
      entries.some(
        ([, entry]) => entry.inFlight > 0 && entry.controller.signal.aborted,
      )
    )
      return undefined;
    const now = this.clock();
    const spent = (entry: Entry) =>
      entry.spent + Math.max(0, now - entry.since);
    const victim = entries
      .filter(
        ([, entry]) => entry.inFlight > 0 && !entry.controller.signal.aborted,
      )
      .sort(
        ([a, x], [b, y]) =>
          spent(y) - spent(x) ||
          x.since - y.since ||
          (a < b ? -1 : a > b ? 1 : 0),
      )[0];
    if (victim === undefined) return undefined;
    const [state, entry] = victim;
    this.abort(
      entry,
      new StateHeapExpired(state, entry.step, used, limit, threshold),
    );
    return this.expired(state);
  }
  /** Start a span of the state's work; the returned function ends it. */
  begin(state: string, step: string): () => void {
    const entry = this.entry(state);
    entry.step = step;
    if (entry.inFlight === 0) {
      entry.since = this.clock();
      if (this.limitMs !== undefined && !entry.controller.signal.aborted) {
        const left = this.limitMs - entry.spent;
        if (left <= 0) this.expire(state, entry);
        else
          entry.timer = this.timers.set(() => this.expire(state, entry), left);
      }
    }
    entry.inFlight += 1;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      entry.inFlight -= 1;
      if (entry.inFlight > 0) return;
      entry.spent += Math.max(0, this.clock() - entry.since);
      if (entry.timer !== undefined) this.timers.clear(entry.timer);
      entry.timer = undefined;
    };
  }
  /** Name the step a state is in, for the expiry message. */
  step(state: string, step: string): void {
    this.entry(state).step = step;
  }
  /** Aborts when (and only when) this state's budget runs out. */
  signal(state: string): AbortSignal {
    return this.entry(state).controller.signal;
  }
  expired(state: string): StateExpiry | undefined {
    const reason = this.entries.get(state)?.controller.signal.reason;
    return reason instanceof StateBudgetExpired ||
      reason instanceof StateHeapExpired
      ? reason
      : undefined;
  }
  /** Milliseconds the state has had work in flight so far. */
  spentMs(state: string): number {
    const entry = this.entries.get(state);
    if (entry === undefined) return 0;
    return (
      entry.spent +
      (entry.inFlight > 0 ? Math.max(0, this.clock() - entry.since) : 0)
    );
  }
  dispose(): void {
    for (const entry of this.entries.values())
      if (entry.timer !== undefined) this.timers.clear(entry.timer);
  }
}
