/**
 * The loading window for fixture states whose page is complete at DOM-ready.
 *
 * Every web capture with the loading-stuck check on waits out the state's
 * `loadingSettleMs` (5 s by default) on each viewport and color scheme, and a
 * static fixture page has nothing left to load in that time. 300 ms kept
 * fix-cli's findings identical while one capture went from 5.7 s to 1.0 s
 * (file-435). Product default stays 5 s; tests about the loading window
 * itself, or pages that load late, keep it (helpers take `"default"`).
 */
export const STATIC_LOADING_SETTLE_MS = 300;

/** A helper's loading-window option: a short window by default. */
export type FixtureLoadingSettle = number | "default";

/** The state fields for a helper's loading-window option. */
export function staticLoadingSettle(
  value: FixtureLoadingSettle = STATIC_LOADING_SETTLE_MS,
): { loadingSettleMs?: number } {
  return value === "default" ? {} : { loadingSettleMs: value };
}
