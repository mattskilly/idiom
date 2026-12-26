/**
 * How many of a run's states were compared with a design. An exit 0 without
 * a comparison is not a match, so every check says it.
 */
import type { CheckTuple } from "../checks/types.js";
import { unmappedBoardComponents } from "../design/components.js";
import { designEvidenceProblem, tupleDesigns } from "../design/evidence.js";
import { designReferences } from "../design/references.js";
import { unexemptedRenderProblem } from "../design/render.js";
import type { AppComponents, DesignDriftConfig } from "../schemas/design.js";
import type { Flow } from "../schemas/flow.js";

export type DesignCoverage = {
  /** States this run checked. */
  states: number;
  compared: number;
  /** Every state with no design reference, in flow order; text truncates. */
  without: string[];
  /** States whose declared design was not compared, and why. */
  notCompared?: Array<{ state: string; reason: string }> | undefined;
  /** Compared states whose board names components the app mapping leaves out. */
  components?: Array<{ state: string; unmapped: string[] }> | undefined;
  /** Set when some states have a design and some have none. */
  hint?: string | undefined;
};

export const DESIGN_ADD_HINT = "idiom design add <state> <board>";
const APP_COMPONENTS_KEY = "design.appComponents";
const LISTED = 5;
const REASON_LIMIT = 160;

/** Why one tuple's design was not compared; undefined when it was. */
function tupleProblem(
  tuple: CheckTuple,
  config: DesignDriftConfig | undefined,
): string | undefined {
  const problem = designEvidenceProblem(tuple);
  if (problem !== undefined) return problem;
  const problems = tupleDesigns(tuple).map((design) =>
    unexemptedRenderProblem(design, config?.allowConsole),
  );
  // One reference that rendered is a comparison; the others are findings.
  return problems.includes(undefined)
    ? undefined
    : `not rendered (${problems[0]?.cause})`;
}

/** Distinct components, over a state's viewports, with no app mapping. */
function unmappedNames(
  tuples: CheckTuple[],
  config: DesignDriftConfig | undefined,
  appComponents: AppComponents | undefined,
): string[] {
  const names = new Set<string>();
  for (const tuple of tuples)
    for (const design of tupleDesigns(tuple))
      if (
        design.observations?.version === 2 &&
        unexemptedRenderProblem(design, config?.allowConsole) === undefined
      )
        for (const component of unmappedBoardComponents(
          design.observations,
          appComponents,
        ))
          names.add(component);
  return [...names];
}

export function computeDesignCoverage(options: {
  states: string[];
  flow: Flow;
  tuples: CheckTuple[];
  designDrift: DesignDriftConfig | undefined;
  appComponents?: AppComponents | undefined;
}): DesignCoverage {
  const without: string[] = [];
  const components: Array<{ state: string; unmapped: string[] }> = [];
  const notCompared: Array<{ state: string; reason: string }> = [];
  for (const state of options.states) {
    const declared = options.flow.states.find((entry) => entry.id === state);
    const tuples = options.tuples.filter((tuple) => tuple.state === state);
    const withDesign = tuples.filter((tuple) => tupleDesigns(tuple).length > 0);
    const notApplicable = tuples.find(
      (tuple) => tuple.designNotApplicable !== undefined,
    )?.designNotApplicable;
    if (
      withDesign.length === 0 &&
      notApplicable === undefined &&
      (declared === undefined || designReferences(declared).length === 0)
    ) {
      without.push(state);
      continue;
    }
    if (options.designDrift?.enabled === false) {
      notCompared.push({ state, reason: "design comparison disabled" });
      continue;
    }
    const problems = withDesign.map((tuple) =>
      tupleProblem(tuple, options.designDrift),
    );
    if (problems.includes(undefined)) {
      const compared = withDesign.filter(
        (_, index) => problems[index] === undefined,
      );
      const unmapped = unmappedNames(
        compared,
        options.designDrift,
        options.appComponents,
      );
      if (unmapped.length > 0) components.push({ state, unmapped });
      continue;
    }
    notCompared.push({
      state,
      reason:
        problems[0] ??
        notApplicable ??
        (tuples.length === 0
          ? "not captured"
          : (tuples.find((tuple) => tuple.failure)?.failure?.message ??
            "no design captured")),
    });
  }
  // A narrowed run may leave out the state that has the flow's design.
  const flowHasDesign =
    without.length < options.states.length ||
    options.flow.states.some((state) => designReferences(state).length > 0);
  return {
    states: options.states.length,
    compared: options.states.length - without.length - notCompared.length,
    without,
    ...(notCompared.length === 0 ? {} : { notCompared }),
    ...(components.length === 0 ? {} : { components }),
    ...(without.length > 0 && flowHasDesign ? { hint: DESIGN_ADD_HINT } : {}),
  };
}

function listed(items: string[]): string {
  return [
    ...items.slice(0, LISTED),
    ...(items.length > LISTED ? [`+${items.length - LISTED} more`] : []),
  ].join(", ");
}

function brief(reason: string): string {
  const line = reason.split(/\r?\n/)[0]?.trim() ?? "";
  return line.length > REASON_LIMIT ? `${line.slice(0, REASON_LIMIT)}…` : line;
}

/** `<n> states, <m> compared with a design`, then the states that were not. */
export function designCoverageLine(
  coverage: DesignCoverage,
  /** Markdown escapes ids and reasons and sets the command in code. */
  format: {
    text: (value: string) => string;
    code: (value: string) => string;
  } = { text: (value) => value, code: (value) => value },
): string {
  const notCompared = (coverage.notCompared ?? []).map(
    ({ state, reason }) =>
      `${format.text(state)} (${format.text(brief(reason))})`,
  );
  const components = (coverage.components ?? []).map(
    ({ state, unmapped }) =>
      `${format.text(state)} (${listed(unmapped.map(format.text))})`,
  );
  return [
    `${coverage.states} state${coverage.states === 1 ? "" : "s"}, ${coverage.compared} compared with a design`,
    ...(coverage.without.length === 0
      ? []
      : [`; without one: ${listed(coverage.without.map(format.text))}`]),
    ...(notCompared.length === 0
      ? []
      : [`; not compared: ${listed(notCompared)}`]),
    ...(coverage.hint === undefined
      ? []
      : [`. Add one: ${format.code(coverage.hint)}`]),
    ...(components.length === 0
      ? []
      : [
          `${coverage.hint === undefined ? "; b" : ". B"}oard components not compared: ${listed(components)}. Map them: ${format.code(APP_COMPONENTS_KEY)}`,
        ]),
  ].join("");
}

/** Every checked flow's coverage as one, with state ids as `<flow>/<state>`. */
export function sumDesignCoverage(
  entries: Array<{ flow: string; design: DesignCoverage | undefined }>,
): DesignCoverage | undefined {
  const present = entries.flatMap(({ flow, design }) =>
    design === undefined ? [] : [{ flow, design }],
  );
  if (present.length === 0) return undefined;
  const notCompared = present.flatMap(({ flow, design }) =>
    (design.notCompared ?? []).map(({ state, reason }) => ({
      state: `${flow}/${state}`,
      reason,
    })),
  );
  const components = present.flatMap(({ flow, design }) =>
    (design.components ?? []).map(({ state, unmapped }) => ({
      state: `${flow}/${state}`,
      unmapped,
    })),
  );
  const hint = present.find(({ design }) => design.hint)?.design.hint;
  return {
    states: present.reduce((sum, { design }) => sum + design.states, 0),
    compared: present.reduce((sum, { design }) => sum + design.compared, 0),
    without: present.flatMap(({ flow, design }) =>
      design.without.map((state) => `${flow}/${state}`),
    ),
    ...(notCompared.length === 0 ? {} : { notCompared }),
    ...(components.length === 0 ? {} : { components }),
    ...(hint === undefined ? {} : { hint }),
  };
}
