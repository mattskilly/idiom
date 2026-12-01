/**
 * `idiom check --stress`: which worst-case tuples a run captures. Pure; the
 * capture pipeline records them as ordinary tuples under reserved
 * `stress-…` viewport names.
 */
import { intermediateColorScheme } from "../capture/intermediate.js";
import { selectViewports } from "../capture/resolve.js";
import type { SelectedTuple } from "../capture/scope.js";
import type { SelectedViewport } from "../capture/types.js";
import { IdiomError } from "../errors.js";
import { type Flow, isWebFlow } from "../schemas/flow.js";
import {
  type ContentStressProfile,
  contentStressProfiles,
  type Project,
  resolveStressConfig,
  type StressProfile,
  stressProfiles,
} from "../schemas/project.js";

export type { ContentStressProfile, StressProfile };
export { contentStressProfiles, stressProfiles };

/**
 * How a stress tuple's worst case was produced: the project's fixture hook
 * (`data`), Idiom changing the page after the state was reached (`dom`), or
 * a derived viewport (`viewport`).
 */
export type StressInjection = "data" | "dom" | "viewport";

export type StressViewportTag = {
  profile: StressProfile;
  injection: StressInjection;
  /** The declared viewport this one derives from. */
  base: string;
};

export type StressSkip = { profile: StressProfile; reason: string };

/** Below this width a viewport is not halved for `zoom-200`. */
export const ZOOM_MIN_WIDTH = 640;
/** The `narrow` profile's width. */
export const NARROW_WIDTH = 320;

export const isStressProfile = (value: string): value is StressProfile =>
  (stressProfiles as readonly string[]).includes(value);

const isContentProfile = (
  profile: StressProfile,
): profile is ContentStressProfile =>
  (contentStressProfiles as readonly string[]).includes(profile);

export const stressViewportName = (profile: StressProfile, base: string) =>
  profile === "narrow" ? "stress-narrow" : `stress-${profile}-${base}`;

/** Viewport names of this shape are reserved for stress profiles. */
export const isStressViewportName = (name: string) => /^stress-/.test(name);

/** How the report names an injection; a viewport profile needs none. */
export function injectionLabel(injection: StressInjection): string | undefined {
  if (injection === "data") return "fixture hook";
  if (injection === "dom") return "DOM substitution";
  return undefined;
}

/** "long-text (DOM substitution)", "rtl (fixture hook)", "zoom-200". */
export function stressLabel(tag: {
  profile: StressProfile;
  injection: StressInjection;
}): string {
  const how = injectionLabel(tag.injection);
  return how === undefined ? tag.profile : `${tag.profile} (${how})`;
}

/** A finding line's suffix: "[stress: long-text, DOM substitution]". */
export function stressFindingTag(tag: {
  profile: StressProfile;
  injection: StressInjection;
}): string {
  const how = injectionLabel(tag.injection);
  return `[stress: ${tag.profile}${how === undefined ? "" : `, ${how}`}]`;
}

/**
 * The profiles this run captures, or `undefined` for none. `--stress` runs
 * the configured list (every profile by default), `--stress <profile>` that
 * one; with no flag, the configured list when `checks.stress.gate` is on.
 */
export function stressSelectionFor(
  project: Project,
  requested?: true | StressProfile | undefined,
): StressProfile[] | undefined {
  const settings = resolveStressConfig(project);
  if (requested === true) return settings.profiles;
  if (requested !== undefined) return [requested];
  return settings.gate ? settings.profiles : undefined;
}

/** Stress tuples belong in baselines only when the gate runs them. */
export const stressIsBaselined = (project: Project) =>
  project.checks.stress?.gate === true;

/** `data` when the project's fixture hook covers this flow and profile. */
export function stressInjection(
  project: Project,
  flowId: string,
  profile: StressProfile,
): StressInjection {
  if (!isContentProfile(profile)) return "viewport";
  const fixture = resolveStressConfig(project).fixture;
  if (
    fixture !== undefined &&
    (fixture.flows === undefined || fixture.flows.includes(flowId)) &&
    fixture.profiles.includes(profile)
  )
    return "data";
  return "dom";
}

/**
 * Extra capture tuples for the active profiles, in the default color scheme
 * only. Content profiles repeat each selected (state, viewport); `zoom-200`
 * halves each selected viewport at least 640 px wide, which is what CSS sees
 * at 200% browser zoom; `narrow` adds one 320 px viewport derived from the
 * flow's narrowest. Generated toggle combinations and Electron flows are not
 * stressed.
 */
export function stressCaptureTuples(options: {
  project: Project;
  flow: Flow;
  selected: readonly SelectedTuple[];
  profiles: readonly StressProfile[];
}): {
  viewports: SelectedViewport[];
  tuples: SelectedTuple[];
  skipped: StressSkip[];
} {
  const { project, flow, profiles } = options;
  const skipped: StressSkip[] = [];
  if (!isWebFlow(flow))
    return {
      viewports: [],
      tuples: [],
      skipped: profiles.map((profile) => ({
        profile,
        reason: "stress profiles run on web flows only",
      })),
    };
  const declared = selectViewports(project, flow);
  for (const viewport of [...project.viewports, ...declared])
    if (isStressViewportName(viewport.name))
      throw new IdiomError(
        `viewport name ${JSON.stringify(viewport.name)} is reserved for stress profiles; rename it`,
      );
  const colorScheme = intermediateColorScheme(project, flow);
  const base = options.selected.filter(
    (tuple) =>
      tuple.colorScheme === colorScheme &&
      tuple.viewport.intermediate !== true &&
      tuple.viewport.stress === undefined &&
      (tuple.state as { combination?: unknown }).combination === undefined,
  );
  const viewports = new Map<string, SelectedViewport>();
  const tuples: SelectedTuple[] = [];
  const add = (
    tuple: SelectedTuple,
    viewport: Omit<SelectedViewport, "stress">,
    tag: StressViewportTag,
  ) => {
    let shared = viewports.get(viewport.name);
    if (shared === undefined) {
      shared = { ...viewport, stress: tag };
      viewports.set(viewport.name, shared);
    }
    tuples.push({ ...tuple, viewport: shared });
  };
  const narrowest = [...declared].sort((a, b) => a.width - b.width)[0];
  for (const profile of profiles) {
    const before = tuples.length;
    if (isContentProfile(profile)) {
      const injection = stressInjection(project, flow.id, profile);
      for (const tuple of base)
        add(
          tuple,
          copyViewport(
            tuple.viewport,
            stressViewportName(profile, tuple.viewport.name),
          ),
          { profile, injection, base: tuple.viewport.name },
        );
      if (tuples.length === before && base.length === 0)
        skipped.push({ profile, reason: "no default-scheme tuple selected" });
      continue;
    }
    if (profile === "zoom-200") {
      for (const tuple of base) {
        if (tuple.viewport.width < ZOOM_MIN_WIDTH) continue;
        add(
          tuple,
          {
            ...copyViewport(
              tuple.viewport,
              stressViewportName(profile, tuple.viewport.name),
            ),
            width: Math.round(tuple.viewport.width / 2),
            height: Math.round(tuple.viewport.height / 2),
          },
          { profile, injection: "viewport", base: tuple.viewport.name },
        );
      }
      if (tuples.length === before)
        skipped.push({
          profile,
          reason: `no selected viewport is ${ZOOM_MIN_WIDTH}px or wider`,
        });
      continue;
    }
    // narrow
    if (narrowest === undefined) continue;
    if (narrowest.width <= NARROW_WIDTH) {
      skipped.push({
        profile,
        reason: `a declared viewport is already ${NARROW_WIDTH}px or narrower`,
      });
      continue;
    }
    for (const tuple of base) {
      if (tuple.viewport.name !== narrowest.name) continue;
      add(
        tuple,
        {
          ...copyViewport(
            narrowest,
            stressViewportName(profile, narrowest.name),
          ),
          width: NARROW_WIDTH,
        },
        { profile, injection: "viewport", base: narrowest.name },
      );
    }
    if (tuples.length === before)
      skipped.push({
        profile,
        reason: `the narrowest viewport (${narrowest.name}) is not selected`,
      });
  }
  return { viewports: [...viewports.values()], tuples, skipped };
}

function copyViewport(
  viewport: SelectedViewport,
  name: string,
): Omit<SelectedViewport, "stress"> {
  return {
    name,
    width: viewport.width,
    height: viewport.height,
    ...(viewport.touch === undefined ? {} : { touch: viewport.touch }),
  };
}

/**
 * The state's URL with the fixture hook's parameter set to the profile,
 * replacing an existing value; path, other parameters and fragment stay.
 */
export function stressNavigationUrl(
  url: string,
  param: string,
  profile: StressProfile,
): string {
  const parsed = new URL(url);
  parsed.searchParams.set(param, profile);
  return parsed.toString();
}
