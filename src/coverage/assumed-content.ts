import type { CheckTuple } from "../checks/types.js";

/** Content marked `data-assumed` in one state: still needs real data. */
export type AssumedContent = { selector: string; text: string; state: string };

type AssumedTuple = Pick<CheckTuple, "state" | "observations">;

/** Items a report lists before "and N more". */
export const ASSUMED_SHOWN = 50;

/**
 * Elements marked `data-assumed` across a run, once per state and selector
 * (viewports and colour schemes collapse; the first text wins), in flow
 * state order then document order. Undefined when no capture recorded the
 * marks (older captures); [] when they were scanned and none were found.
 */
export function computeAssumedContent(
  tuples: readonly AssumedTuple[],
  stateLabels: Readonly<Record<string, string>> = {},
): AssumedContent[] | undefined {
  const order = Object.keys(stateLabels);
  const rank = (state: string) => {
    const index = order.indexOf(state);
    return index === -1 ? order.length : index;
  };
  const scanned = tuples
    .map((tuple, index) => ({ tuple, index }))
    .filter(
      ({ tuple }) =>
        tuple.observations?.version === 2 &&
        tuple.observations.assumedContent !== undefined,
    )
    .sort(
      (a, b) => rank(a.tuple.state) - rank(b.tuple.state) || a.index - b.index,
    );
  if (scanned.length === 0) return undefined;
  const seen = new Set<string>();
  const entries: AssumedContent[] = [];
  for (const { tuple } of scanned) {
    const observations = tuple.observations;
    if (observations?.version !== 2) continue;
    for (const item of observations.assumedContent ?? []) {
      const key = `${tuple.state}\0${item.selector}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        selector: item.selector,
        text: item.text,
        state: stateLabels[tuple.state] ?? tuple.state,
      });
    }
  }
  return entries;
}

/** The sentence and lines shared by the HTML and Markdown reports. */
export function assumedContentLines(entries: readonly AssumedContent[]): {
  head: string;
  items: string[];
} {
  const shown = entries
    .slice(0, ASSUMED_SHOWN)
    .map((entry) => `${entry.state}: ${entry.selector}: "${entry.text}"`);
  if (entries.length > ASSUMED_SHOWN)
    shown.push(`and ${entries.length - ASSUMED_SHOWN} more`);
  return {
    head: "Marked data-assumed: these still need real data before shipping.",
    items: shown,
  };
}
