import { setTimeout as delay } from "node:timers/promises";
import { type HostSample, readHost } from "./host-pressure.js";

/** Resolved default for `checks.probe.idleWaitMs`. */
export const PROBE_IDLE_WAIT_MS = 60_000;
/** Resolved default for `capture.hostPressureThreshold` (per-core load). */
export const HOST_PRESSURE_THRESHOLD = 1.5;

export type IdleWait = {
  waitedMs: number;
  /** 1-minute load average at the first sample; null where unavailable (win32). */
  loadBefore: number | null;
  /** 1-minute load average at the last sample. */
  loadAfter: number | null;
  /** Whether the last sample was at or under the threshold. */
  idle: boolean;
  threshold: number;
  coreCount: number;
};

function isIdle(sample: HostSample, threshold: number): boolean {
  // The same comparison as pressureReasons: only `>` is pressure.
  return sample.load === null || sample.load[0] / sample.coreCount <= threshold;
}

/**
 * Waits until the host's 1-minute load per core is at or under the
 * threshold, polling every `pollMs`, for at most `maxWaitMs`. Never sleeps
 * past the deadline.
 */
export async function waitForIdleHost(options: {
  threshold: number;
  maxWaitMs: number;
  pollMs?: number | undefined;
  readHost?: (() => HostSample) | undefined;
  monotonicNow?: (() => number) | undefined;
  sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
  signal?: AbortSignal | undefined;
}): Promise<IdleWait> {
  const read = options.readHost ?? readHost;
  const now = options.monotonicNow ?? (() => performance.now());
  const sleep =
    options.sleep ??
    ((ms: number, signal?: AbortSignal) =>
      delay(ms, undefined, signal === undefined ? {} : { signal }));
  const pollMs = Math.max(1, options.pollMs ?? 5000);
  options.signal?.throwIfAborted();
  const started = now();
  const first = read();
  let sample = first;
  while (!isIdle(sample, options.threshold)) {
    const remaining = options.maxWaitMs - (now() - started);
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining), options.signal);
    options.signal?.throwIfAborted();
    sample = read();
  }
  return {
    waitedMs: Math.max(0, Math.round(now() - started)),
    loadBefore: first.load?.[0] ?? null,
    loadAfter: sample.load?.[0] ?? null,
    idle: isIdle(sample, options.threshold),
    threshold: options.threshold,
    coreCount: sample.coreCount,
  };
}
