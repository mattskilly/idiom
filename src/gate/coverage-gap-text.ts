import type { GateCoverageGap, GateCoverageSuggestion } from "./types.js";

/** Draft states a coverage gap names, at most. */
export const COVERAGE_SUGGESTIONS = 3;

/** The fix when no unopened surface matches the change. */
const NO_MATCH_FIX =
  "add a state that shows it, or capture the states without one";

function named(suggestion: GateCoverageSuggestion): string {
  return `"${suggestion.draft.id}" to flow ${suggestion.flow} (${suggestion.label}, ${suggestion.kind})`;
}

/** The fix a coverage gap carries: the draft states to paste, when any match. */
export function coverageGapFix(
  gap: Pick<GateCoverageGap, "suggestions">,
): string {
  const suggestions = (gap.suggestions ?? []).slice(0, COVERAGE_SUGGESTIONS);
  const [only] = suggestions;
  if (only === undefined) return NO_MATCH_FIX;
  if (suggestions.length === 1)
    return `add state ${named(only)}: paste its draft into the flow's "states", then capture it`;
  return `add one of these states to its flow's "states": ${suggestions.map(named).join(", ")}; paste its draft, then capture it`;
}

/** One line per suggested draft, as `idiom coverage --states` prints it. */
export function coverageGapDetail(
  gap: Pick<GateCoverageGap, "suggestions">,
): string[] {
  return (gap.suggestions ?? [])
    .slice(0, COVERAGE_SUGGESTIONS)
    .flatMap((suggestion) => [
      `${suggestion.flow}: add to "states": ${JSON.stringify(suggestion.draft)}`,
      ...(suggestion.note === undefined
        ? []
        : [`${suggestion.flow}: note: ${suggestion.note}`]),
    ]);
}
