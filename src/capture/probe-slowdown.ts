import type { Page } from "playwright";
import { type HostSample, readHost } from "./host-pressure.js";

/** The most the probe's per-control waits are ever scaled by. */
export const MAX_PROBE_SLOWDOWN = 4;
/**
 * Below this measured slowdown the factor is exactly 1: it absorbs the
 * noise between Node's and the page's engines on an idle host, so idle runs
 * keep today's waits exactly.
 */
export const PROBE_SLOWDOWN_DEADBAND = 1.5;
/** The workload's size: a few milliseconds on an idle machine. */
const CALIBRATION_ITERATIONS = 3_000_000;
const CALIBRATION_RUNS = 3;
/** The longest the in-page calibration may take; past it the page counts as maximally slow. */
const CALIBRATION_CAP_MS = 2000;

/**
 * A fixed CPU workload: one warm-up run, then the fastest of `runs` timed
 * runs, in milliseconds by the running engine's own clock. Self-contained,
 * because `page.evaluate` serialises it.
 */
export function calibrationWorkload(args: {
  iterations: number;
  runs: number;
}): number {
  // No nested functions: a bundler's name helpers would not exist in the page.
  let x = 2463534242;
  let fastest = Number.POSITIVE_INFINITY;
  for (let run = 0; run <= args.runs; run += 1) {
    const started = performance.now();
    for (let i = 0; i < args.iterations; i += 1) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
    }
    // Run 0 is the warm-up.
    if (run > 0) fastest = Math.min(fastest, performance.now() - started);
  }
  // The sink keeps the loop from being optimised away.
  return x === 0.5 ? -1 : fastest;
}

const ratio = (
  numerator: number | undefined,
  denominator: number | undefined,
) =>
  numerator !== undefined &&
  denominator !== undefined &&
  Number.isFinite(numerator) &&
  Number.isFinite(denominator) &&
  numerator > 0 &&
  denominator > 0
    ? numerator / denominator
    : 1;

/**
 * How much slower the probe should expect the page to run: the larger of the
 * page's calibration against Node's (renderer throttling) and host load per
 * core (oversubscription slows every process alike). Exactly 1 below the
 * dead-band; otherwise rounded to one decimal and capped at 4.
 */
export function slowdownFactor(inputs: {
  pageMs?: number | undefined;
  referenceMs?: number | undefined;
  load?: number | null | undefined;
  coreCount?: number | undefined;
}): number {
  const raw = Math.max(
    ratio(inputs.pageMs, inputs.referenceMs),
    ratio(inputs.load ?? undefined, inputs.coreCount),
  );
  if (!(raw >= PROBE_SLOWDOWN_DEADBAND)) return 1;
  return Math.min(MAX_PROBE_SLOWDOWN, Math.round(raw * 10) / 10);
}

/** The probe's per-control waits scaled by `factor`; factor 1 is today's values exactly. */
export function scaledProbeTimings(
  base: { controlTimeoutMs: number; waitMs: number },
  factor: number,
): { controlTimeoutMs: number; waitMs: number; settleWaitMs: number } {
  const settle = Math.min(base.waitMs, 150);
  if (!(factor > 1))
    return {
      controlTimeoutMs: base.controlTimeoutMs,
      waitMs: base.waitMs,
      settleWaitMs: settle,
    };
  return {
    controlTimeoutMs: Math.round(base.controlTimeoutMs * factor),
    waitMs: Math.round(base.waitMs * factor),
    settleWaitMs: Math.round(settle * factor),
  };
}

/** "×3.1", as the coverage lines show a factor. */
export const formatSlowdown = (factor: number) => `×${factor}`;

/** Node's reference timing: the fastest seen, so a spike does not stick. */
let nodeReferenceMs: number | undefined;
function nodeReference(): number {
  const measured = calibrationWorkload({
    iterations: CALIBRATION_ITERATIONS,
    runs: CALIBRATION_RUNS,
  });
  if (measured > 0)
    nodeReferenceMs = Math.min(nodeReferenceMs ?? measured, measured);
  return nodeReferenceMs ?? measured;
}

/**
 * Measure the page's slowdown factor once, before probing a state. Never
 * throws: a page that cannot be measured counts as 1, one too busy to finish
 * the calibration within the cap counts as the maximum.
 */
export async function measureProbeSlowdown(
  page: Pick<Page, "evaluate">,
  deps: {
    signal?: AbortSignal | undefined;
    host?: (() => HostSample) | undefined;
    reference?: (() => number) | undefined;
    calibrationCapMs?: number | undefined;
  } = {},
): Promise<number> {
  if (deps.signal?.aborted) return 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const pageMs = await Promise.race<number | undefined>([
    page
      .evaluate(calibrationWorkload, {
        iterations: CALIBRATION_ITERATIONS,
        runs: CALIBRATION_RUNS,
      })
      .catch(() => undefined),
    new Promise<number>((resolve) => {
      timer = setTimeout(
        () => resolve(Number.POSITIVE_INFINITY),
        deps.calibrationCapMs ?? CALIBRATION_CAP_MS,
      );
    }),
    new Promise<undefined>((resolve) => {
      onAbort = () => resolve(undefined);
      deps.signal?.addEventListener("abort", onAbort, { once: true });
    }),
  ]).finally(() => {
    clearTimeout(timer);
    if (onAbort) deps.signal?.removeEventListener("abort", onAbort);
  });
  if (deps.signal?.aborted) return 1;
  if (pageMs === Number.POSITIVE_INFINITY) return MAX_PROBE_SLOWDOWN;
  try {
    const host = (deps.host ?? readHost)();
    return slowdownFactor({
      pageMs,
      referenceMs:
        pageMs === undefined ? undefined : (deps.reference ?? nodeReference)(),
      load: host.load?.[0],
      coreCount: host.coreCount,
    });
  } catch {
    return 1;
  }
}
