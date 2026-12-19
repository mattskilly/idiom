import os from "node:os";
import {
  calibrationWorkload,
  slowdownFactor,
} from "../../src/capture/probe-slowdown.js";

export type HostReading = {
  /** A fixed single-core workload, the fastest of five runs. */
  cpuMs: number;
  /**
   * The factor quick's interaction probe scales its waits by at this load
   * average (1 below its dead-band): quick deliberately slows by up to this.
   */
  probeFactor: number;
};

export function measureHost(): HostReading {
  const cores = os.cpus().length || os.availableParallelism();
  return {
    cpuMs: calibrationWorkload({ iterations: 3_000_000, runs: 5 }),
    probeFactor: slowdownFactor({ load: os.loadavg()[0], coreCount: cores }),
  };
}

export type QuickSpeedBaseline = { quickMs: number; cpuMs: number };

/** The slower of two host readings: contention at either end counts. */
export const slowerHost = (a: HostReading, b: HostReading): HostReading => ({
  cpuMs: Math.max(a.cpuMs, b.cpuMs),
  probeFactor: Math.max(a.probeFactor, b.probeFactor),
});

/**
 * CPU ratios below this count as 1: idle readings vary by about 10%, and
 * scaling by that noise would let part of a real regression through.
 */
export const CPU_RATIO_DEADBAND = 1.5;

/**
 * The slowest `quick` may be on this host now: the baseline time times
 * `margin`, scaled up (never down) by the larger of how much slower the CPU
 * measures than at the baseline and the probe's own load factor. At an
 * equal host a run more than `margin` slower than the baseline fails.
 * Busy-core counts are deliberately not used: they read 11 cores busy while
 * quick ran at its idle speed.
 */
export function quickSpeedCeiling(
  baseline: QuickSpeedBaseline,
  now: HostReading,
  margin = 1.5,
): { ceilingMs: number; hostRatio: number } {
  const cpu =
    now.cpuMs > 0 && baseline.cpuMs > 0 ? now.cpuMs / baseline.cpuMs : 1;
  const hostRatio = Math.max(
    1,
    cpu >= CPU_RATIO_DEADBAND ? cpu : 1,
    now.probeFactor,
  );
  return { ceilingMs: baseline.quickMs * margin * hostRatio, hostRatio };
}
