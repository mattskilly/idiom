import { tupleDesigns } from "../design/evidence.js";
import { unexemptedRenderProblem } from "../design/render.js";
import type { LoadedDesign } from "../design/types.js";
import { defaultChecksSettings } from "../schemas/project.js";
import {
  scanResult,
  skipped,
  unavailable,
  v2Observations,
  verify,
} from "./shared.js";
import type {
  DeterministicCheck,
  FindingCandidate,
  SiblingAffordanceObservation,
  SiblingAffordanceSibling,
} from "./types.js";

const RULE = "idiom:sibling-affordance";

/** 3 of 5 siblings pass a 0.6 share despite floating-point division. */
const EPSILON = 1e-9;

const keyOf = (name: string) => name.toLowerCase();

const countOf = (sibling: SiblingAffordanceSibling, key: string) =>
  sibling.actions.filter((action) => keyOf(action.name) === key).length;

export type SharedAction = {
  /** Display form: the first carrier's casing. */
  name: string;
  key: string;
  /** Siblings holding exactly one control with this name. */
  carriers: SiblingAffordanceSibling[];
  /** Siblings holding no control with this name. */
  missing: SiblingAffordanceSibling[];
};

/**
 * Actions carried (exactly once) by at least `minShare` of a group's
 * siblings while some sibling holds none, in first-seen order. A name held
 * twice by one sibling belongs to its inner rows, not to the sibling.
 */
export function sharedActions(
  group: Pick<SiblingAffordanceObservation, "siblings">,
  minShare: number,
): SharedAction[] {
  const seen = new Map<string, string>();
  for (const sibling of group.siblings)
    for (const action of sibling.actions)
      if (!seen.has(keyOf(action.name)))
        seen.set(keyOf(action.name), action.name);
  const found: SharedAction[] = [];
  for (const [key] of seen) {
    const carriers = group.siblings.filter((s) => countOf(s, key) === 1);
    const missing = group.siblings.filter((s) => countOf(s, key) === 0);
    if (missing.length === 0 || carriers.length < 2) continue;
    if (carriers.length / group.siblings.length < minShare - EPSILON) continue;
    const name =
      carriers[0]?.actions.find((action) => keyOf(action.name) === key)?.name ??
      seen.get(key) ??
      key;
    found.push({ name, key, carriers, missing });
  }
  return found;
}

/** Index of the last action of `kind` in a sibling, or -1. */
const lastOfKind = (sibling: SiblingAffordanceSibling, kind: string) => {
  for (let at = sibling.actions.length - 1; at >= 0; at--)
    if (sibling.actions[at]?.kind === kind) return at;
  return -1;
};

/**
 * A sibling that ends in a different action of the same kind in its place:
 * "Contact sales" where the other tiers say "Buy now". True when the action
 * is the last control of its kind in every carrier, and the sibling's own
 * last control of that kind has a name no carrier holds.
 */
export function isSubstitute(
  action: Pick<SharedAction, "key" | "carriers">,
  sibling: SiblingAffordanceSibling,
): boolean {
  const kinds = new Set<string>();
  for (const carrier of action.carriers) {
    const at = carrier.actions.findIndex((a) => keyOf(a.name) === action.key);
    const held = carrier.actions[at];
    if (held === undefined) return false;
    if (lastOfKind(carrier, held.kind) !== at) return false;
    kinds.add(held.kind);
  }
  const [kind] = [...kinds];
  if (kinds.size !== 1 || kind === undefined) return false;
  const own = sibling.actions[lastOfKind(sibling, kind)];
  if (own === undefined) return false;
  const carried = new Set(
    action.carriers.flatMap((carrier) =>
      carrier.actions.map((a) => keyOf(a.name)),
    ),
  );
  return !carried.has(keyOf(own.name));
}

/**
 * The design marks this sibling's missing action as intended: the design's
 * counterpart (by saved match pair, else by equal label in a design group
 * where the action appears) holds no control with that name.
 */
export function designLacks(
  designs: readonly LoadedDesign[],
  sibling: Pick<SiblingAffordanceSibling, "selector" | "label">,
  key: string,
): boolean {
  const label = sibling.label.trim().toLowerCase();
  for (const design of designs) {
    const observations = design.observations;
    if (observations?.version !== 2) continue;
    const groups = observations.siblingAffordances?.records;
    if (groups === undefined) continue;
    const paired = design.matches?.pairs.find(
      (pair) => pair.app === sibling.selector,
    )?.design;
    const all = groups.flatMap((group) => group.siblings);
    const byPair =
      paired === undefined
        ? undefined
        : all.find((candidate) => candidate.selector === paired);
    const counterpart =
      byPair ??
      (label === ""
        ? undefined
        : groups
            .filter((group) =>
              group.siblings.some((other) => countOf(other, key) > 0),
            )
            .flatMap((group) => group.siblings)
            .find(
              (candidate) => candidate.label.trim().toLowerCase() === label,
            ));
    if (counterpart !== undefined && countOf(counterpart, key) === 0)
      return true;
  }
  return false;
}

const named = (sibling: SiblingAffordanceSibling) =>
  sibling.label === ""
    ? sibling.selector
    : `${sibling.label} (${sibling.selector})`;

const list = (items: string[]) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** A few siblings missing the action most of their siblings carry. */
export const siblingAffordanceCheck: DeterministicCheck = {
  id: "sibling-affordance",
  run({ tuple, config }) {
    const settings =
      config.siblingAffordance ?? defaultChecksSettings.siblingAffordance;
    if (!settings.enabled) return skipped(this.id, "siblingAffordance");
    const scan = v2Observations(tuple)?.siblingAffordances;
    if (scan === undefined)
      return unavailable(
        this.id,
        "observations predate the sibling-affordance scan (recapture)",
      );
    const { minShare } = settings;
    const width = tuple.width;
    // A board that did not render says nothing about what was intended.
    const designs = tupleDesigns(tuple).filter(
      (design) =>
        !unexemptedRenderProblem(design, config.designDrift?.allowConsole),
    );
    const candidates: FindingCandidate[] = scan.records.flatMap((group) => {
      const parent = group.parent;
      const total = group.siblings.length;
      const actions = sharedActions(group, minShare).flatMap((action) => {
        const missing = action.missing.filter(
          (sibling) =>
            !isSubstitute(action, sibling) &&
            !designLacks(designs, sibling, action.key),
        );
        return missing.length === 0 ? [] : [{ ...action, missing }];
      });
      if (actions.length === 0) return [];
      const sentences = actions.map(
        ({ name, carriers, missing }) =>
          `${carriers.length} of ${total} siblings carry "${name}"; ${list(missing.map(named))} ${missing.length === 1 ? "does" : "do"} not`,
      );
      return [
        {
          category: this.id,
          severity: "minor",
          rule: RULE,
          selectorHint: parent,
          fingerprintHint: `sibling-affordance:${parent}`,
          explanation: `In ${parent} at ${width}px, ${sentences.join("; ")}.`,
          acceptance: actions.map(
            ({ name }) =>
              `Every sibling in ${parent} carries "${name}", or the design marks the ones without it as intended.`,
          ),
          verification: verify(this.id, {
            selector: parent,
            minShare,
            viewportWidth: width,
            actions: actions.map(({ name, carriers, missing }) => ({
              name,
              carriers: carriers.length,
              siblings: total,
              missing: missing.map(({ selector, label }) => ({
                selector,
                label,
              })),
            })),
          }),
        },
      ];
    });
    return scanResult(this.id, candidates, scan);
  },
};
