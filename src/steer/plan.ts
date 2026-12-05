import { authoredSpacing, pixelTolerance } from "../checks/spacing-scale.js";
import type { CheckTuple, ObservedElementV2 } from "../checks/types.js";
import {
  bodyBaseline,
  contrastAgainst,
  coordinateOf,
  dominantBackground,
  fontSizeOf,
  fontWeightOf,
  isHeading,
  isNeutral,
  isTextElement,
  neutralRamp,
  scopedElements,
  sourceLabel,
  textColorOf,
} from "./system.js";
import type {
  SteerChange,
  SteerDimension,
  SteerExhausted,
  SteerPlan,
  SteerSystem,
  SteerTarget,
  SteerVerb,
} from "./types.js";

export type Direction = 1 | -1;

/** A scale to step along: sorted steps plus optional `{multipleOf}` grids. */
export type Scale = {
  steps: number[];
  multiples?: number[];
  tolerance: number;
};

export function onScale(value: number, scale: Scale): boolean {
  return (
    scale.steps.some((step) => Math.abs(step - value) <= scale.tolerance) ||
    (scale.multiples ?? []).some(
      (m) => Math.abs(value - Math.round(value / m) * m) <= scale.tolerance,
    )
  );
}

/** The nearest step strictly beyond `value` in `direction`, if any. */
export function adjacentStep(
  value: number,
  scale: Scale,
  direction: Direction,
): number | undefined {
  const candidates = scale.steps.filter((step) =>
    direction === 1
      ? step > value + scale.tolerance
      : step < value - scale.tolerance && step > 0,
  );
  for (const m of scale.multiples ?? []) {
    const next =
      direction === 1
        ? (Math.floor((value + scale.tolerance) / m) + 1) * m
        : (Math.ceil((value - scale.tolerance) / m) - 1) * m;
    if (next > 0) candidates.push(next);
  }
  if (candidates.length === 0) return undefined;
  return direction === 1 ? Math.min(...candidates) : Math.max(...candidates);
}

/**
 * Move each distinct value one step along the scale, from the leading edge
 * (largest first when stepping up). An on-scale value moves only when its
 * step exists, respects the bound and stays strictly short of the result of
 * the neighbour processed before it, so order and hierarchy never collapse.
 * An off-scale value snaps to the nearest step in the direction and may join
 * that neighbour's result, never pass it. One call moves at most one step.
 */
export function stepGroups(
  values: readonly number[],
  scale: Scale,
  direction: Direction,
  bound: (to: number) => boolean = () => true,
): Map<number, number> {
  const ordered = [...new Set(values)].sort((a, b) =>
    direction === 1 ? b - a : a - b,
  );
  const moved = new Map<number, number>();
  let previous: number | undefined;
  for (const value of ordered) {
    const on = onScale(value, scale);
    const to = adjacentStep(value, scale, direction);
    const short =
      previous === undefined ||
      to === undefined ||
      (direction === 1
        ? on
          ? to < previous - scale.tolerance
          : to <= previous + scale.tolerance
        : on
          ? to > previous + scale.tolerance
          : to >= previous - scale.tolerance);
    if (to !== undefined && bound(to) && short) {
      moved.set(value, to);
      if (on) previous = to;
    } else if (on || previous === undefined) previous = value;
  }
  return moved;
}

function pxScale(steps: number[], multiples: number[] = []): Scale {
  return { steps, multiples, tolerance: pixelTolerance };
}

export function spacingScaleOf(system: SteerSystem): Scale {
  return pxScale(
    system.spacing.steps,
    system.spacing.source === "declared"
      ? system.spacingScale.flatMap((entry) =>
          typeof entry === "number" ? [] : [entry.multipleOf],
        )
      : [],
  );
}

/** The declared-only scale for a dimension, or undefined when nothing is declared. */
export function declaredScale(
  system: SteerSystem,
  dimension: "spacing" | "fontSize" | "fontWeight",
): Scale | undefined {
  if (dimension === "spacing")
    return system.spacing.source === "declared"
      ? spacingScaleOf(system)
      : undefined;
  const entry =
    dimension === "fontSize" ? system.fontSizes : system.fontWeights;
  if (entry.source !== "declared") return undefined;
  return dimension === "fontSize"
    ? pxScale(entry.steps)
    : { steps: entry.steps, tolerance: 0 };
}

type Occurrence = {
  tuple: CheckTuple;
  element: ObservedElementV2;
  value: number | string;
  property?: string | undefined;
};

class ChangeSet {
  #changes = new Map<string, SteerChange>();
  add(
    dimension: SteerDimension,
    role: SteerChange["role"],
    from: number | string,
    to: number | string,
    occurrence: Occurrence,
  ) {
    const key = JSON.stringify([dimension, role, from, to]);
    const change = this.#changes.get(key) ?? {
      dimension,
      role,
      from,
      to,
      count: 0,
      selectors: [],
      coordinates: [],
    };
    change.count += 1;
    if (
      change.selectors.length < 5 &&
      !change.selectors.includes(occurrence.element.selector)
    )
      change.selectors.push(occurrence.element.selector);
    const coordinate = coordinateOf(occurrence.tuple);
    if (!change.coordinates.includes(coordinate))
      change.coordinates.push(coordinate);
    if (occurrence.property !== undefined) {
      change.properties ??= [];
      if (!change.properties.includes(occurrence.property))
        change.properties.push(occurrence.property);
    }
    this.#changes.set(key, change);
  }
  dimensions(): Set<SteerDimension> {
    return new Set([...this.#changes.values()].map((c) => c.dimension));
  }
  list(): SteerChange[] {
    const order: SteerDimension[] = [
      "fontSize",
      "fontWeight",
      "textColor",
      "spacing",
    ];
    return [...this.#changes.values()].sort(
      (a, b) =>
        order.indexOf(a.dimension) - order.indexOf(b.dimension) ||
        (typeof a.from === "number" && typeof b.from === "number"
          ? b.from - a.from
          : String(a.from).localeCompare(String(b.from))),
    );
  }
}

function headingOccurrences(
  tuples: readonly CheckTuple[],
  target: SteerTarget | undefined,
  read: (element: ObservedElementV2) => number | string | undefined,
): Occurrence[] {
  return scopedElements(
    tuples,
    target,
    (element) => isTextElement(element) && isHeading(element),
  ).flatMap(({ tuple, element }) => {
    const value = read(element);
    return value === undefined ? [] : [{ tuple, element, value }];
  });
}

export function spacingOccurrences(
  tuples: readonly CheckTuple[],
  target: SteerTarget | undefined,
): Occurrence[] {
  return scopedElements(tuples, target).flatMap(({ tuple, element }) =>
    authoredSpacing(element).map(({ property, px }) => ({
      tuple,
      element,
      value: px,
      property,
    })),
  );
}

/**
 * In-use steps are only the values already there, so the largest (or
 * smallest) cannot move and order holds the rest: say what would help.
 */
const declareHint = {
  spacing: "declare a spacing scale (checks.scales.spacing) to give it steps",
  fontSize: "declare font-size tokens to give it steps",
  fontWeight: "declare font-weight tokens to give it steps",
  textColor: "declare colour tokens to give it steps",
} as const;

const describe = {
  fontSize: "heading size",
  fontWeight: "heading weight",
  textColor: "heading colour",
  spacing: "spacing",
} as const;

function stepNumeric(options: {
  changes: ChangeSet;
  exhausted: SteerExhausted[];
  dimension: "fontSize" | "fontWeight" | "spacing";
  role: SteerChange["role"];
  occurrences: Occurrence[];
  scale: Scale;
  source: "declared" | "in-use";
  direction: Direction;
  bound?: ((to: number) => boolean) | undefined;
  boundReason?: string | undefined;
}) {
  const label = sourceLabel(options.source, options.dimension);
  if (options.occurrences.length === 0) {
    options.exhausted.push({
      dimension: options.dimension,
      reason: `${describe[options.dimension]}: nothing in scope to move`,
    });
    return;
  }
  const moved = stepGroups(
    options.occurrences.map(({ value }) => value as number),
    options.scale,
    options.direction,
    options.bound,
  );
  for (const occurrence of options.occurrences) {
    const to = moved.get(occurrence.value as number);
    if (to !== undefined)
      options.changes.add(
        options.dimension,
        options.role,
        occurrence.value,
        to,
        occurrence,
      );
  }
  if (moved.size === 0)
    options.exhausted.push({
      dimension: options.dimension,
      reason: `${describe[options.dimension]}: no ${options.direction === 1 ? "larger" : "smaller"} step in ${label}${options.boundReason ? ` ${options.boundReason}` : ""}${options.source === "in-use" ? `; ${declareHint[options.dimension]}` : ""}`,
    });
}

function stepColors(options: {
  changes: ChangeSet;
  exhausted: SteerExhausted[];
  tuples: readonly CheckTuple[];
  target: SteerTarget | undefined;
  system: SteerSystem;
  direction: Direction;
}) {
  const occurrences = headingOccurrences(
    options.tuples,
    options.target,
    textColorOf,
  ).filter(({ value }) => isNeutral(value as string));
  const label = sourceLabel(options.system.textColors.source, "textColor");
  if (occurrences.length === 0) {
    options.exhausted.push({
      dimension: "textColor",
      reason: "heading colour: no neutral heading colour in scope to move",
    });
    return;
  }
  let movedAny = false;
  const byTuple = new Map<CheckTuple, Occurrence[]>();
  for (const occurrence of occurrences)
    byTuple.set(occurrence.tuple, [
      ...(byTuple.get(occurrence.tuple) ?? []),
      occurrence,
    ]);
  for (const [tuple, members] of byTuple) {
    const background = dominantBackground(tuple);
    const ramp = neutralRamp(options.system.textColors.steps, background);
    const scale: Scale = {
      steps: ramp.map(({ contrast }) => contrast),
      tolerance: 0.005,
    };
    const contrastOf = (color: string) =>
      contrastAgainst(color, background) ?? 0;
    const moved = stepGroups(
      members.map(({ value }) => contrastOf(value as string)),
      scale,
      options.direction,
      options.direction === -1 ? (to) => to >= 4.5 : undefined,
    );
    for (const occurrence of members) {
      const to = moved.get(contrastOf(occurrence.value as string));
      const color = ramp.find(
        ({ contrast }) => to !== undefined && Math.abs(contrast - to) <= 0.005,
      )?.color;
      if (color === undefined || color === occurrence.value) continue;
      movedAny = true;
      options.changes.add(
        "textColor",
        "heading",
        occurrence.value,
        color,
        occurrence,
      );
    }
  }
  if (!movedAny)
    options.exhausted.push({
      dimension: "textColor",
      reason: `heading colour: no ${options.direction === 1 ? "stronger" : "weaker"} neutral in ${label}${options.direction === -1 ? " that keeps 4.5:1 contrast" : ""}${options.system.textColors.source === "in-use" ? `; ${declareHint.textColor}` : ""}`,
    });
}

function nearestDeclared(value: number, scale: Scale): number | undefined {
  const below = adjacentStep(value, scale, -1);
  const above = adjacentStep(value, scale, 1);
  if (below === undefined) return above;
  if (above === undefined) return below;
  return value - below <= above - value ? below : above;
}

/** Occurrences in scope whose value is off a declared scale. */
export function offDeclaredOccurrences(
  tuples: readonly CheckTuple[],
  target: SteerTarget | undefined,
  system: SteerSystem,
): Array<
  Occurrence & {
    dimension: "spacing" | "fontSize" | "fontWeight";
    scale: Scale;
  }
> {
  const result: Array<
    Occurrence & {
      dimension: "spacing" | "fontSize" | "fontWeight";
      scale: Scale;
    }
  > = [];
  const spacing = declaredScale(system, "spacing");
  if (spacing !== undefined)
    for (const occurrence of spacingOccurrences(tuples, target))
      if (!onScale(occurrence.value as number, spacing))
        result.push({ ...occurrence, dimension: "spacing", scale: spacing });
  for (const dimension of ["fontSize", "fontWeight"] as const) {
    const scale = declaredScale(system, dimension);
    if (scale === undefined) continue;
    const read = dimension === "fontSize" ? fontSizeOf : fontWeightOf;
    for (const { tuple, element } of scopedElements(
      tuples,
      target,
      isTextElement,
    )) {
      const value = read(element);
      if (value !== undefined && !onScale(value, scale))
        result.push({ tuple, element, value, dimension, scale });
    }
  }
  return result;
}

function polish(
  changes: ChangeSet,
  exhausted: SteerExhausted[],
  tuples: readonly CheckTuple[],
  target: SteerTarget | undefined,
  system: SteerSystem,
) {
  const off = offDeclaredOccurrences(tuples, target, system);
  for (const occurrence of off) {
    const to = nearestDeclared(occurrence.value as number, occurrence.scale);
    if (to === undefined) continue;
    changes.add(
      occurrence.dimension,
      occurrence.dimension === "spacing" ? "spacing" : "text",
      occurrence.value,
      to,
      occurrence,
    );
  }
  for (const dimension of ["fontSize", "fontWeight", "spacing"] as const) {
    if (changes.dimensions().has(dimension)) continue;
    const name = {
      fontSize: "font size",
      fontWeight: "font weight",
      spacing: "spacing",
    }[dimension];
    exhausted.push({
      dimension,
      reason:
        declaredScale(system, dimension) === undefined
          ? `${name}: no declared scale to snap to`
          : `${name}: every value in scope is already on ${sourceLabel("declared", dimension)}`,
    });
  }
}

/** A plan for one verb on one flow: every `to` is a step of the system. */
export function planSteer(options: {
  verb: SteerVerb;
  flow: string;
  target?: SteerTarget | undefined;
  targetText?: string | undefined;
  run: string;
  tuples: readonly CheckTuple[];
  system: SteerSystem;
}): SteerPlan {
  const { verb, tuples, system, target } = options;
  const changes = new ChangeSet();
  const exhausted: SteerExhausted[] = [];
  if (verb === "bolder" || verb === "quieter") {
    const direction: Direction = verb === "bolder" ? 1 : -1;
    const body = bodyBaseline(tuples, target);
    stepNumeric({
      changes,
      exhausted,
      dimension: "fontSize",
      role: "heading",
      occurrences: headingOccurrences(tuples, target, fontSizeOf),
      scale: pxScale(system.fontSizes.steps),
      source: system.fontSizes.source,
      direction,
      ...(direction === -1 && body.size !== undefined
        ? {
            bound: (to: number) => to > (body.size as number) + pixelTolerance,
            boundReason: `above body text (${body.size}px)`,
          }
        : {}),
    });
    stepNumeric({
      changes,
      exhausted,
      dimension: "fontWeight",
      role: "heading",
      occurrences: headingOccurrences(tuples, target, fontWeightOf),
      scale: { steps: system.fontWeights.steps, tolerance: 0 },
      source: system.fontWeights.source,
      direction,
      ...(direction === -1 && body.weight !== undefined
        ? {
            bound: (to: number) => to >= (body.weight as number),
            boundReason: `at or above body weight (${body.weight})`,
          }
        : {}),
    });
    stepColors({ changes, exhausted, tuples, target, system, direction });
  } else if (verb === "airier" || verb === "denser") {
    stepNumeric({
      changes,
      exhausted,
      dimension: "spacing",
      role: "spacing",
      occurrences: spacingOccurrences(tuples, target),
      scale: spacingScaleOf(system),
      source: system.spacing.source,
      direction: verb === "airier" ? 1 : -1,
    });
  } else polish(changes, exhausted, tuples, target, system);
  return {
    verb,
    flow: options.flow,
    ...(options.targetText === undefined ? {} : { target: options.targetText }),
    run: options.run,
    changes: changes.list(),
    exhausted,
  };
}
