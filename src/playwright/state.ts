import { IdiomError } from "../errors.js";
import { type Flow, flowSchema, type WebFlow } from "../schemas/flow.js";
import type { ColorScheme, Project } from "../schemas/project.js";

/**
 * The flow id every live-page finding carries. Fingerprints include the flow,
 * so this constant is what makes a decision recorded against a live finding
 * match the same finding on the next run. Changing it orphans every recorded
 * live decision and baseline.
 */
export const LIVE_FLOW_ID = "live";

const STATE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A state id names a directory in the run and a baseline file. */
export function assertLiveStateId(id: string): void {
  if (!STATE_ID.test(id))
    throw new IdiomError(
      `invalid live state ${JSON.stringify(id)}: use letters, digits, ".", "_" and "-", starting with a letter or digit`,
    );
}

/** The synthetic flow a live state belongs to: no steps, nothing to reach. */
export function liveFlow(
  states: Array<{ id: string; url: string; mask?: string[] | undefined }>,
  colorSchemes: ColorScheme[],
): WebFlow {
  for (const state of states) assertLiveStateId(state.id);
  return flowSchema.parse({
    id: LIVE_FLOW_ID,
    title: "Live pages",
    intent: [],
    setup: [],
    states: states.map((state) => ({
      id: state.id,
      description: `Live page ${state.id}`,
      url: state.url,
      expect: {},
      mask: state.mask ?? [],
    })),
    colorSchemes,
  }) as WebFlow;
}

export function liveState(options: {
  id: string;
  url: string;
  mask?: string[] | undefined;
}): Flow["states"][number] {
  const state = liveFlow([options], ["light"]).states[0];
  if (state === undefined) throw new Error("live flow has no state");
  return state;
}

/** The test's own viewport, named by its size. */
export function liveViewport(
  size: { width: number; height: number } | null,
): Project["viewports"][number] {
  if (size === null)
    throw new IdiomError(
      "the page has no fixed viewport (viewport: null); give the test a viewport size to judge it",
    );
  return {
    name: `${size.width}x${size.height}`,
    width: size.width,
    height: size.height,
  };
}
