import { IdiomError } from "../errors.js";
import { Deadline, DeadlineExpired } from "./deadline.js";
import { formatDuration } from "./timings.js";
import type { CaptureActivity } from "./types.js";

export class CaptureInterrupted extends IdiomError {
  constructor(readonly signal: "SIGINT" | "SIGTERM") {
    super(`capture interrupted by ${signal}`);
  }
}

export type CaptureLifetime = {
  signal?: AbortSignal | undefined;
  onActivity?: ((activity: CaptureActivity) => void) | undefined;
  /** One-line notices (the browser self-install); stderr when unset. */
  onNotice?: ((line: string) => void) | undefined;
};

export type StepTiming = {
  state: string;
  viewport: string;
  colorScheme: "light" | "dark";
  step: string;
  ms: number;
};

/** What a capture.maxMinutes expiry names: the running step and the slowest so far. */
export type BudgetReport = {
  limit: "capture.maxMinutes";
  step: string;
  activity: string;
  slowest: StepTiming[];
};

export function renderSlowestSteps(steps: StepTiming[]): string {
  return steps
    .map(
      (entry) =>
        `${entry.state}/${entry.viewport}/${entry.colorScheme} ${entry.step} ${formatDuration(entry.ms)}`,
    )
    .join(", ");
}

/** Fixed maximum grace after deadline expiry, including all resource teardown. */
const CLEANUP_GRACE_MS = 5000;
export class CaptureOwnership {
  private resources = new Map<object, () => Promise<unknown>>();
  private started = new Map<object, Promise<unknown>>();
  private acquiring = new Set<Promise<unknown>>();
  activity: CaptureActivity = {
    state: "pending",
    viewport: "pending",
    colorScheme: "pending",
    step: "initialization",
  };
  controller = new AbortController();
  deadline: Deadline;
  /** Coordinates captured concurrently, named when the deadline expires. */
  private inFlight = new Map<object, string>();
  /** Per-tuple step durations, summed; the expiry message names the slowest. */
  private steps = new Map<string, StepTiming>();
  /** The activity at expiry, copied so late continuations cannot rewrite it. */
  private expiredAt: CaptureActivity | undefined;
  constructor(
    maxMinutes: number,
    private onActivity?: (activity: CaptureActivity) => void,
  ) {
    this.deadline = new Deadline(
      "capture",
      Math.min(Number.MAX_SAFE_INTEGER, maxMinutes * 60000),
      () => {
        const a = this.activity;
        this.expiredAt = { ...a };
        const current = `state ${a.state}, viewport ${a.viewport}, scheme ${a.colorScheme}, step ${a.step}`;
        return this.inFlight.size > 1
          ? `${current}; in flight: ${[...this.inFlight.values()].join(", ")}`
          : current;
      },
      { signal: this.controller.signal },
    );
  }
  get signal() {
    return this.deadline.signal;
  }
  check = () => this.deadline.check();
  stage = (step: string) => {
    this.check();
    this.activity.step = step;
    this.onActivity?.({ ...this.activity });
  };
  coordinate(
    selected: {
      state: { id: string };
      viewport: { name: string };
      colorScheme: string;
    },
    step: string,
  ) {
    this.check();
    this.activity = {
      state: selected.state.id,
      viewport: selected.viewport.name,
      colorScheme: selected.colorScheme,
      step,
    };
    this.onActivity?.({ ...this.activity });
  }
  /** Mark a coordinate in flight; the returned function ends it. */
  begin(selected: {
    state: { id: string };
    viewport: { name: string };
    colorScheme: string;
  }): () => void {
    const token = {};
    this.inFlight.set(
      token,
      `${selected.state.id}/${selected.viewport.name}/${selected.colorScheme}`,
    );
    return () => {
      this.inFlight.delete(token);
    };
  }
  /** Add a measured step of one tuple's work. */
  recordStep(
    coordinate: {
      state: string;
      viewport: string;
      colorScheme: "light" | "dark";
    },
    step: string,
    ms: number,
  ): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    const key = `${coordinate.state}\0${coordinate.viewport}\0${coordinate.colorScheme}\0${step}`;
    const entry = this.steps.get(key);
    if (entry) entry.ms += ms;
    else
      this.steps.set(key, {
        state: coordinate.state,
        viewport: coordinate.viewport,
        colorScheme: coordinate.colorScheme,
        step,
        ms,
      });
  }
  /** The n slowest recorded steps, longest first. */
  slowestSteps(n = 5): StepTiming[] {
    return [...this.steps.values()]
      .sort(
        (a, b) =>
          b.ms - a.ms ||
          `${a.state}/${a.viewport}/${a.colorScheme}/${a.step}`.localeCompare(
            `${b.state}/${b.viewport}/${b.colorScheme}/${b.step}`,
          ),
      )
      .slice(0, n)
      .map((entry) => ({ ...entry }));
  }
  /** Set once the capture deadline expired: the step running and the slowest steps. */
  budgetReport(): BudgetReport | undefined {
    const reason = this.signal.reason;
    if (!(reason instanceof DeadlineExpired) || reason.scope !== "capture")
      return undefined;
    return {
      limit: "capture.maxMinutes",
      step: (this.expiredAt ?? this.activity).step,
      activity: reason.activity,
      slowest: this.slowestSteps(5),
    };
  }
  own<T extends object>(value: T, close: (value: T) => Promise<unknown>): T {
    if (!this.resources.has(value))
      this.resources.set(value, () => close(value));
    if (this.signal.aborted) void this.close(value).catch(() => undefined);
    return value;
  }
  async acquire<T extends object>(
    pending: Promise<T>,
    close: (value: T) => Promise<unknown>,
  ): Promise<T> {
    // A launcher/workspace adapter may resolve after the caller has failed.
    const registered = pending.then((value) => this.own(value, close));
    this.acquiring.add(registered);
    void registered
      .finally(() => this.acquiring.delete(registered))
      .catch(() => undefined);
    return this.deadline.run(() => registered);
  }
  close(value: object): Promise<unknown> {
    let pending = this.started.get(value);
    if (!pending) {
      pending = Promise.resolve().then(() => this.resources.get(value)?.());
      this.started.set(value, pending);
      void pending.catch(() => undefined);
    }
    return pending;
  }
  /** Ref worktrees cannot disappear while a late acquisition still owns a process. */
  async settle() {
    await Promise.allSettled([...this.acquiring]);
    await this.cleanup();
  }
  async cleanup() {
    await Promise.all(
      [...this.resources.keys()].map((value) => this.close(value)),
    );
  }
}

function slowestSuffix(owner: CaptureOwnership): string {
  const slowest = owner.slowestSteps(3);
  return slowest.length === 0
    ? ""
    : `; slowest steps so far: ${renderSlowestSteps(slowest)}`;
}

export async function withCaptureOwnership<T>(
  maxMinutes: number,
  dependencies: CaptureLifetime | undefined,
  work: (owner: CaptureOwnership) => Promise<T>,
  options: { settle?: boolean } = {},
): Promise<T> {
  const owner = new CaptureOwnership(maxMinutes, dependencies?.onActivity);
  const parentAbort = () =>
    owner.controller.abort(dependencies?.signal?.reason);
  dependencies?.signal?.addEventListener("abort", parentAbort, { once: true });
  if (dependencies?.signal?.aborted) parentAbort();
  const sigint = () => owner.controller.abort(new CaptureInterrupted("SIGINT"));
  const sigterm = () =>
    owner.controller.abort(new CaptureInterrupted("SIGTERM"));
  // A stray rejection from abandoned browser work must end this capture
  // through the normal path, so the application server is always stopped.
  // Once an interrupt (or an earlier failure) has aborted the capture, a
  // further abort is a no-op; say so on stderr rather than dropping the error.
  const browserError = (kind: string, error: unknown) => {
    const line = String(error).split("\n")[0];
    if (owner.controller.signal.aborted) {
      process.stderr.write(
        `Ignored a browser error during interrupt: ${line}\n`,
      );
      return;
    }
    owner.controller.abort(
      new IdiomError(`capture failed on ${kind} browser error: ${line}`),
    );
  };
  const unhandled = (reason: unknown) => browserError("an unhandled", reason);
  // The same for a synchronous throw: closing a page on interrupt can race
  // Playwright's dispatch of a late message for it ("Cannot find parent
  // object page@…"), thrown from a setImmediate. Node's default would exit
  // with code 1 before the interruption is recorded.
  const uncaught = (error: unknown) => browserError("an uncaught", error);
  // Persistent, not once: a repeated signal during teardown must not fall
  // through to Node's default action and kill the process before the record
  // is sealed. Aborting is idempotent; teardown is bounded by the grace.
  process.on("SIGINT", sigint);
  process.on("SIGTERM", sigterm);
  process.on("unhandledRejection", unhandled);
  process.on("uncaughtException", uncaught);
  let failure: unknown;
  let result: T | undefined;
  let execution: Promise<T> | undefined;
  // Start cleanup at expiry, independently of the losing operation's finally.
  const abort = () => {
    void owner.cleanup().catch(() => undefined);
  };
  owner.signal.addEventListener("abort", abort, { once: true });
  try {
    result = await owner.deadline.run(() => {
      execution = work(owner);
      return execution;
    });
  } catch (error) {
    failure =
      error instanceof DeadlineExpired && error.scope === "capture"
        ? new IdiomError(
            `Capture exceeded capture.maxMinutes=${maxMinutes}: ${error.activity}${slowestSuffix(owner)}`,
          )
        : error;
  } finally {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (options.settle) {
        await execution?.catch(() => undefined);
        await owner.settle();
      }
      await Promise.race([
        owner.cleanup(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, CLEANUP_GRACE_MS);
        }),
      ]);
    } catch (error) {
      failure ??= error;
    } finally {
      clearTimeout(timer);
      owner.signal.removeEventListener("abort", abort);
      owner.deadline.dispose();
      dependencies?.signal?.removeEventListener("abort", parentAbort);
      process.off("SIGINT", sigint);
      process.off("SIGTERM", sigterm);
      process.off("unhandledRejection", unhandled);
      process.off("uncaughtException", uncaught);
    }
  }
  if (failure !== undefined) throw failure;
  if (!result) throw new IdiomError("capture ended without a result");
  return result;
}
