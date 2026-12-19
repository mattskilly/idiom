import { matchUnrevealedSurfaces } from "../coverage/surfaces.js";
import { IdiomError } from "../errors.js";
import { findNewestCapture, loadRunTuples } from "../review/artifacts.js";
import { isWebFlow, stateChainLabel } from "../schemas/flow.js";
import type { ValidationResult } from "../validation.js";
import { COVERAGE_SUGGESTIONS } from "./coverage-gap-text.js";
import type { SurfaceFile } from "./surface.js";
import type { GateCoverageSuggestion } from "./types.js";

export {
  COVERAGE_SUGGESTIONS,
  coverageGapDetail,
  coverageGapFix,
} from "./coverage-gap-text.js";

/**
 * Unopened surfaces in each web flow's newest capture whose trigger matches
 * the changed files' tokens, ranked as `idiom coverage --states` ranks them
 * (weight, then flow order, then the flow's own rank), top three. A flow
 * whose capture cannot be read is skipped.
 */
export async function coverageSuggestions(options: {
  validated: ValidationResult;
  files: SurfaceFile[];
}): Promise<GateCoverageSuggestion[]> {
  const tokens = options.files.flatMap((file) =>
    file.tokens.filter((token) => token.kind !== "sheet"),
  );
  if (tokens.length === 0) return [];
  const found: Array<GateCoverageSuggestion & { weight: number }> = [];
  for (const { flow } of options.validated.flows) {
    if (!isWebFlow(flow)) continue;
    const directory = await findNewestCapture({
      projectDirectory: options.validated.projectDirectory,
      flow: flow.id,
    });
    if (directory === undefined) continue;
    try {
      const loaded = await loadRunTuples(options.validated, flow, directory);
      const tuples = loaded.tuples.filter(
        (tuple) => tuple.failure === undefined && tuple.mismatches.length === 0,
      );
      const labels = Object.fromEntries(
        flow.states.map((state) => [state.id, stateChainLabel(state)]),
      );
      for (const entry of matchUnrevealedSurfaces(tuples, flow, labels, tokens))
        found.push({
          flow: flow.id,
          kind: entry.kind,
          label: `${entry.label ?? entry.state} › ${entry.name || entry.selector}`,
          draft: entry.suggestion,
          ...(entry.note === undefined ? {} : { note: entry.note }),
          weight: entry.weight,
        });
    } catch (error) {
      if (!(error instanceof IdiomError)) throw error;
    }
  }
  // Stable sort: flow order, then each flow's own rank, break weight ties.
  return found
    .sort((a, b) => b.weight - a.weight)
    .slice(0, COVERAGE_SUGGESTIONS)
    .map(({ weight: _weight, ...suggestion }) => suggestion);
}
