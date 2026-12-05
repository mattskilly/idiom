import { authoredSpacing, pixelTolerance } from "../checks/spacing-scale.js";
import type {
  CheckTuple,
  ObservedElementV2,
  ScalesConfig,
} from "../checks/types.js";
import { spacingOnScale } from "../system/learn/normalize.js";
import type { SystemTokens } from "../system/token-types.js";
import { offDeclaredOccurrences, spacingOccurrences } from "./plan.js";
import {
  collectSteerSystem,
  contrastAgainst,
  coordinateOf,
  dominantBackground,
  fontSizeOf,
  fontWeightOf,
  isHeading,
  isTextElement,
  scopedElements,
  textColorOf,
} from "./system.js";
import type {
  SteerDerived,
  SteerDimension,
  SteerMetric,
  SteerOffSystem,
  SteerSystem,
  SteerTarget,
  SteerVerb,
  SteerVerification,
} from "./types.js";

const epsilon = 0.001;

function mean(values: number[]): number {
  return values.length === 0
    ? 0
    : Math.round(
        (values.reduce((sum, value) => sum + value, 0) / values.length) * 1000,
      ) / 1000;
}

/** The numbers a verb's direction is judged on, over the target's scope. */
export function steerMetrics(
  verb: SteerVerb,
  tuples: readonly CheckTuple[],
  target: SteerTarget | undefined,
  system: SteerSystem,
): Array<{ name: string; value: number }> {
  if (verb === "bolder" || verb === "quieter") {
    const headings = scopedElements(
      tuples,
      target,
      (element) => isTextElement(element) && isHeading(element),
    );
    return [
      {
        name: "mean heading size (px)",
        value: mean(
          headings.flatMap(({ element }) => fontSizeOf(element) ?? []),
        ),
      },
      {
        name: "mean heading weight",
        value: mean(
          headings.flatMap(({ element }) => fontWeightOf(element) ?? []),
        ),
      },
      {
        name: "mean heading contrast",
        value: mean(
          headings.flatMap(({ tuple, element }) => {
            const color = textColorOf(element);
            return color === undefined
              ? []
              : (contrastAgainst(color, dominantBackground(tuple)) ?? []);
          }),
        ),
      },
    ];
  }
  if (verb === "airier" || verb === "denser")
    return [
      {
        name: "mean authored spacing (px)",
        value: mean(
          spacingOccurrences(tuples, target).map(
            ({ value }) => value as number,
          ),
        ),
      },
    ];
  return [
    {
      name: "values off a declared scale",
      value: offDeclaredOccurrences(tuples, target, system).length,
    },
  ];
}

function directionMet(verb: SteerVerb, metrics: SteerMetric[]): boolean {
  const rose = metrics.some(({ before, after }) => after > before + epsilon);
  const fell = metrics.some(({ before, after }) => after < before - epsilon);
  if (verb === "bolder" || verb === "airier") return rose && !fell;
  return fell && !rose;
}

type Value = {
  dimension: SteerDimension;
  value: number | string;
  property?: string | undefined;
};

function valuesOf(element: ObservedElementV2): Value[] {
  const values: Value[] = authoredSpacing(element).map(({ property, px }) => ({
    dimension: "spacing" as const,
    value: px,
    property,
  }));
  if (!isTextElement(element)) return values;
  const size = fontSizeOf(element);
  const weight = fontWeightOf(element);
  const color = textColorOf(element);
  if (size !== undefined) values.push({ dimension: "fontSize", value: size });
  if (weight !== undefined)
    values.push({ dimension: "fontWeight", value: weight });
  if (color !== undefined)
    values.push({ dimension: "textColor", value: color });
  return values;
}

function allowedBy(
  system: SteerSystem,
  scales: ScalesConfig,
): (value: Value) => boolean {
  const near = (list: number[], value: number) =>
    list.some((entry) => Math.abs(entry - value) <= pixelTolerance);
  return ({ dimension, value }) => {
    if (dimension === "textColor")
      return system.textColors.allowed.includes(value as string);
    if (dimension === "fontWeight")
      return system.fontWeights.allowed.includes(value as number);
    if (dimension === "fontSize")
      return near(system.fontSizes.allowed, value as number);
    return (
      near(system.spacing.allowed, value as number) ||
      spacingOnScale(value as number, scales.spacing)
    );
  };
}

function format(dimension: SteerDimension, value: number | string): string {
  return typeof value === "number" && dimension !== "fontWeight"
    ? `${value}px`
    : String(value);
}

const dimensionName: Record<SteerDimension, string> = {
  spacing: "spacing",
  fontSize: "font size",
  fontWeight: "font weight",
  textColor: "text colour",
};

/**
 * Judge a steer from the before run alone: recompute the system and the
 * direction baseline, then report values the after run introduced off the
 * system and whether the verb's metric moved the right way. A value that
 * scales with a changed heading's font size (em children, em padding) is
 * derived, not off-system.
 */
export function evaluateSteer(options: {
  verb: SteerVerb;
  target?: SteerTarget | undefined;
  before: readonly CheckTuple[];
  after: readonly CheckTuple[];
  scales: ScalesConfig;
  tokens: SystemTokens;
}): SteerVerification {
  const system = collectSteerSystem({
    tuples: options.before,
    scales: options.scales,
    tokens: options.tokens,
  });
  const beforeMetrics = steerMetrics(
    options.verb,
    options.before,
    options.target,
    system,
  );
  const afterMetrics = steerMetrics(
    options.verb,
    options.after,
    options.target,
    system,
  );
  const metrics = beforeMetrics.map(({ name, value }, index) => ({
    name,
    before: value,
    after: afterMetrics[index]?.value ?? 0,
  }));
  const met = directionMet(options.verb, metrics);
  const allowed = allowedBy(system, options.scales);
  const offSystem: SteerOffSystem[] = [];
  const derived: SteerDerived[] = [];
  const seen = new Set<string>();
  for (const tuple of options.after) {
    if (tuple.observations?.version !== 2) continue;
    const coordinate = coordinateOf(tuple);
    const beforeTuple = options.before.find(
      (candidate) => coordinateOf(candidate) === coordinate,
    );
    const beforeBySelector = new Map(
      (beforeTuple?.observations?.version === 2
        ? beforeTuple.observations.elements
        : []
      ).map((element) => [element.selector, element]),
    );
    // Text whose font size moved to an allowed size: what em values follow.
    const anchors = new Map<string, number>();
    for (const element of tuple.observations.elements) {
      if (!isTextElement(element)) continue;
      const after = fontSizeOf(element);
      const previous = beforeBySelector.get(element.selector);
      const before = previous === undefined ? undefined : fontSizeOf(previous);
      if (
        after === undefined ||
        before === undefined ||
        Math.abs(after - before) <= pixelTolerance ||
        !allowed({ dimension: "fontSize", value: after })
      )
        continue;
      anchors.set(element.selector, after / before);
    }
    for (const element of tuple.observations.elements)
      for (const value of valuesOf(element)) {
        if (allowed(value)) continue;
        const key = JSON.stringify([
          value.dimension,
          value.value,
          element.selector,
          coordinate,
        ]);
        if (seen.has(key)) continue;
        seen.add(key);
        const candidates =
          value.dimension === "spacing" || value.dimension === "fontSize"
            ? [
                ...(value.dimension === "spacing" ? [element.selector] : []),
                ...element.ancestorSelectors,
              ].filter((selector) => anchors.has(selector))
            : [];
        const previous = beforeBySelector.get(element.selector);
        const beforeValue =
          previous === undefined
            ? undefined
            : value.dimension === "fontSize"
              ? fontSizeOf(previous)
              : authoredSpacing(previous).find(
                  ({ property }) => property === value.property,
                )?.px;
        const anchor = candidates.find((selector) => {
          const ratio = anchors.get(selector) as number;
          return (
            beforeValue !== undefined &&
            Math.abs(beforeValue * ratio - (value.value as number)) <=
              pixelTolerance
          );
        });
        if (anchor !== undefined) {
          derived.push({
            dimension: value.dimension,
            value: value.value as number,
            selector: element.selector,
            anchor,
            ratio: Math.round((anchors.get(anchor) as number) * 1000) / 1000,
          });
          continue;
        }
        offSystem.push({
          dimension: value.dimension,
          value: value.value,
          selector: element.selector,
          coordinate,
          ...(candidates.length === 0
            ? {}
            : {
                reason:
                  previous === undefined
                    ? `${element.selector} has no counterpart in the before run`
                    : `not proportional to the size change on ${candidates[0]}`,
              }),
        });
      }
  }
  const causes = [
    ...(met
      ? []
      : [
          `direction not met for ${options.verb}: ${metrics.map(({ name, before, after }) => `${name} ${before} → ${after}`).join(", ")}`,
        ]),
    ...offSystem.map(
      (entry) =>
        `off-system ${dimensionName[entry.dimension]} ${format(entry.dimension, entry.value)} on ${entry.selector} at ${entry.coordinate}${entry.reason === undefined ? "" : ` (${entry.reason})`}`,
    ),
  ];
  return {
    verb: options.verb,
    passed: met && offSystem.length === 0,
    direction: { met, metrics },
    offSystem,
    derived,
    causes,
  };
}
