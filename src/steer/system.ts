import {
  canonicalColor,
  contrastRatio,
  isVisuallyHidden,
  parseCssColor,
} from "../checks/shared.js";
import { authoredSpacing, pixelTolerance } from "../checks/spacing-scale.js";
import type {
  CheckTuple,
  ObservedElementV2,
  ScalesConfig,
} from "../checks/types.js";
import { IdiomError } from "../errors.js";
import type { Flow } from "../schemas/flow.js";
import type { SystemTokens } from "../system/token-types.js";
import type { DimensionSystem, SteerSystem, SteerTarget } from "./types.js";

/** `state/viewport/colorScheme`: how plans and reports name a tuple. */
export function coordinateOf(tuple: CheckTuple): string {
  return `${tuple.state}/${tuple.viewport}/${tuple.colorScheme ?? "light"}`;
}

function pathnameOf(url: string): string | undefined {
  try {
    return new URL(url, "http://idiom.invalid").pathname;
  } catch {
    return undefined;
  }
}

function expectedPath(state: Flow["states"][number]): string | undefined {
  return "path" in state.expect ? state.expect.path : undefined;
}

const simpleSelector =
  /^(?:[a-z][a-z0-9-]*|[.#][-_a-zA-Z0-9]+|\[[-_a-zA-Z0-9:]+(?:[~|^$*]?=(?:"[^"]*"|'[^']*'|[^\]\s]+))?\])$/;

/**
 * A target as given: `/path` is a route over the flow's states, anything
 * else is one simple selector (`.card`, `#hero`, `nav`, `[data-panel]`).
 */
export function parseTarget(raw: string, flow: Flow): SteerTarget {
  const value = raw.trim();
  if (value.startsWith("/")) {
    const states = flow.states
      .filter(
        (state) =>
          (state.url !== undefined && pathnameOf(state.url) === value) ||
          expectedPath(state) === value,
      )
      .map((state) => state.id);
    if (states.length === 0)
      throw new IdiomError(
        `no state in flow ${flow.id} has the route ${value}; states: ${flow.states.map((state) => `${state.id} (${expectedPath(state) ?? state.url ?? "no url"})`).join(", ")}`,
      );
    return { kind: "route", path: value, states };
  }
  if (!simpleSelector.test(value))
    throw new IdiomError(
      `steer target ${JSON.stringify(raw)} must be a route starting with / or one simple selector such as .card, #hero, nav or [data-panel]`,
    );
  return { kind: "component", selector: value };
}

/** The simple selectors of each compound in a stored selector. */
function compoundTokens(selector: string): string[] {
  const tokens: string[] = [];
  for (const compound of selector.split(/\s*[>+~]\s*|\s+/)) {
    const parts =
      compound.match(
        /^[a-z][a-z0-9-]*|[.#](?:\\.|[-_a-zA-Z0-9])+|\[[^\]]*\]|:{1,2}[-a-zA-Z]+(?:\([^)]*\))?/g,
      ) ?? [];
    tokens.push(...parts);
  }
  return tokens;
}

function matchesSimple(selector: string, target: string): boolean {
  return compoundTokens(selector).some((token) => {
    if (token === target) return true;
    // `[data-panel]` matches `[data-panel="x"]` too.
    if (target.startsWith("[") && !target.includes("=")) {
      const name = target.slice(1, -1);
      return token.startsWith(`[${name}=`) || token === `[${name}]`;
    }
    return false;
  });
}

/** Whether a tuple's element falls in the steer's target (no target: all). */
export function inScope(
  tuple: CheckTuple,
  element: ObservedElementV2,
  target: SteerTarget | undefined,
): boolean {
  if (target === undefined) return true;
  if (target.kind === "route") return target.states.includes(tuple.state);
  return [element.selector, ...element.ancestorSelectors].some((selector) =>
    matchesSimple(selector, target.selector),
  );
}

function elementsOf(tuple: CheckTuple): ObservedElementV2[] {
  return tuple.observations?.version === 2 ? tuple.observations.elements : [];
}

/** Visible, painted text that carries its own characters. */
export function isTextElement(element: ObservedElementV2): boolean {
  return (
    element.visible &&
    element.rect.width > 0 &&
    element.rect.height > 0 &&
    element.directText.trim() !== "" &&
    !isVisuallyHidden(element)
  );
}

export function isHeading(element: ObservedElementV2): boolean {
  return (
    element.headingLevel !== undefined || element.signals?.role === "heading"
  );
}

export function textElements(tuple: CheckTuple): ObservedElementV2[] {
  return elementsOf(tuple).filter(isTextElement);
}

export function scopedElements(
  tuples: readonly CheckTuple[],
  target: SteerTarget | undefined,
  filter: (element: ObservedElementV2) => boolean = () => true,
): Array<{ tuple: CheckTuple; element: ObservedElementV2 }> {
  return tuples.flatMap((tuple) =>
    elementsOf(tuple)
      .filter((element) => filter(element) && inScope(tuple, element, target))
      .map((element) => ({ tuple, element })),
  );
}

export function fontSizeOf(element: ObservedElementV2): number | undefined {
  const value = Number.parseFloat(element.styles.fontSize);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function fontWeightOf(element: ObservedElementV2): number | undefined {
  const value = Number(element.styles.fontWeight);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function textColorOf(element: ObservedElementV2): string | undefined {
  return canonicalColor(element.styles.color);
}

function mostFrequent(values: number[]): number | undefined {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts]
    .sort(([a, left], [b, right]) => right - left || a - b)
    .map(([value]) => value)[0];
}

/** The most frequent size and weight of non-heading text (ties: the smaller). */
export function bodyBaseline(
  tuples: readonly CheckTuple[],
  target: SteerTarget | undefined,
): { size?: number | undefined; weight?: number | undefined } {
  const body = scopedElements(
    tuples,
    target,
    (element) => isTextElement(element) && !isHeading(element),
  ).map(({ element }) => element);
  return {
    size: mostFrequent(body.flatMap((element) => fontSizeOf(element) ?? [])),
    weight: mostFrequent(
      body.flatMap((element) => fontWeightOf(element) ?? []),
    ),
  };
}

/** The opaque background covering the most area; white when there is none. */
export function dominantBackground(tuple: CheckTuple): {
  r: number;
  g: number;
  b: number;
} {
  const area = new Map<string, number>();
  for (const element of elementsOf(tuple)) {
    if (!element.visible) continue;
    const color = parseCssColor(element.styles.backgroundColor);
    if (color === undefined || color.a < 1) continue;
    const key = `${color.r},${color.g},${color.b}`;
    area.set(
      key,
      (area.get(key) ?? 0) + element.rect.width * element.rect.height,
    );
  }
  const best = [...area].sort(([, a], [, b]) => b - a)[0]?.[0];
  if (best === undefined) return { r: 255, g: 255, b: 255 };
  const [r = 255, g = 255, b = 255] = best.split(",").map(Number);
  return { r, g, b };
}

/**
 * Low-chroma text colours: never an error red or a brand accent. The 48
 * channel spread admits the blue-tinted greys common palettes use for text
 * (slate-700 is 34) while a muted accent still exceeds it.
 */
export function isNeutral(color: string): boolean {
  const parsed = parseCssColor(color);
  if (parsed === undefined) return false;
  const channels = [parsed.r, parsed.g, parsed.b];
  return Math.max(...channels) - Math.min(...channels) <= 48;
}

export function contrastAgainst(
  color: string,
  background: { r: number; g: number; b: number },
): number | undefined {
  const parsed = parseCssColor(color);
  if (parsed === undefined) return undefined;
  return contrastRatio(parsed, background);
}

/** The neutral ramp for one tuple, weakest contrast first. */
export function neutralRamp(
  colors: readonly string[],
  background: { r: number; g: number; b: number },
): Array<{ color: string; contrast: number }> {
  return colors
    .filter(isNeutral)
    .flatMap((color) => {
      const contrast = contrastAgainst(color, background);
      return contrast === undefined ? [] : [{ color, contrast }];
    })
    .sort((a, b) => a.contrast - b.contrast);
}

function lengthPx(value: string, rootFontSize: number): number | undefined {
  const match = /^\s*(-?[\d.]+)(px|rem)\s*$/i.exec(value);
  if (match === null) return undefined;
  const number = Number(match[1]);
  if (!Number.isFinite(number) || number <= 0) return undefined;
  return match[2]?.toLowerCase() === "rem" ? number * rootFontSize : number;
}

const fontSizeName = /font-?size|^-*(?:text|type)-/i;

function uniqueNumbers(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.filter(
    (value, index) =>
      index === 0 ||
      Math.abs(value - (sorted[index - 1] as number)) > pixelTolerance,
  );
}

function numericDimension(
  declared: number[],
  inUse: number[],
): DimensionSystem<number> {
  const d = uniqueNumbers(declared);
  const u = uniqueNumbers(inUse);
  const isDeclared = d.length >= 2;
  return {
    declared: d,
    inUse: u,
    steps: isDeclared ? d : u,
    allowed: uniqueNumbers([...d, ...u]),
    source: isDeclared ? "declared" : "in-use",
  };
}

/**
 * The project's own values per dimension: declared (config scale, tokens)
 * and in use (the snapshot), kept apart so a plan only steps along what the
 * project declares when it declares anything.
 */
export function collectSteerSystem(options: {
  tuples: readonly CheckTuple[];
  scales: ScalesConfig;
  tokens: SystemTokens;
}): SteerSystem {
  const rootFontSize =
    options.tuples
      .map((tuple) =>
        tuple.observations?.version === 2
          ? tuple.observations.rootFontSize
          : undefined,
      )
      .find((size) => size !== undefined) ?? 16;
  const tokens =
    options.tokens.status === "configured"
      ? options.tokens.tokens.filter(
          (token) => token.resolution.status !== "unavailable",
        )
      : [];
  const tokenValue = (token: (typeof tokens)[number]) =>
    token.resolved ?? token.value;
  const declaredSpacing = [
    ...options.scales.spacing.flatMap((entry) =>
      typeof entry === "number" && entry > 0 ? [entry] : [],
    ),
    ...tokens
      .filter((token) => token.kind === "spacing")
      .flatMap((token) => lengthPx(tokenValue(token), rootFontSize) ?? []),
  ];
  const declaredSizes = tokens
    .filter((token) => fontSizeName.test(token.name))
    .flatMap((token) => lengthPx(tokenValue(token), rootFontSize) ?? []);
  const declaredWeights = tokens
    .filter((token) => /weight/i.test(token.name))
    .flatMap((token) => {
      const value = Number(tokenValue(token).trim());
      return Number.isInteger(value) && value >= 100 && value <= 900
        ? [value]
        : [];
    });
  const declaredColors = [
    ...new Set(
      tokens
        .filter((token) => token.kind === "color")
        .flatMap((token) => canonicalColor(tokenValue(token)) ?? []),
    ),
  ];
  const text = options.tuples.flatMap(textElements);
  const spacingInUse = options.tuples.flatMap((tuple) =>
    elementsOf(tuple).flatMap((element) =>
      authoredSpacing(element).map(({ px }) => px),
    ),
  );
  const colorsInUse = [
    ...new Set(text.flatMap((element) => textColorOf(element) ?? [])),
  ];
  const spacing = numericDimension(declaredSpacing, spacingInUse);
  const multiples = options.scales.spacing.some(
    (entry) => typeof entry !== "number",
  );
  if (multiples && spacing.source === "in-use") {
    // A `{multipleOf}` entry declares a whole scale on its own.
    spacing.steps = spacing.declared;
    spacing.source = "declared";
  }
  const colorDeclared = declaredColors.length >= 2;
  return {
    spacing,
    fontSizes: numericDimension(
      declaredSizes,
      text.flatMap((element) => fontSizeOf(element) ?? []),
    ),
    fontWeights: numericDimension(
      declaredWeights,
      text.flatMap((element) => fontWeightOf(element) ?? []),
    ),
    textColors: {
      declared: declaredColors,
      inUse: colorsInUse,
      steps: colorDeclared ? declaredColors : colorsInUse,
      allowed: [...new Set([...declaredColors, ...colorsInUse])],
      source: colorDeclared ? "declared" : "in-use",
    },
    spacingScale: options.scales.spacing,
  };
}

export function sourceLabel(
  source: "declared" | "in-use",
  dimension: "spacing" | "fontSize" | "fontWeight" | "textColor",
): string {
  const noun = {
    spacing: "spacing scale",
    fontSize: "type scale",
    fontWeight: "font weights",
    textColor: "text colours",
  }[dimension];
  const inUse = {
    spacing: "the spacing this flow already uses",
    fontSize: "the sizes this flow already uses",
    fontWeight: "the weights this flow already uses",
    textColor: "the text colours this flow already uses",
  }[dimension];
  return source === "declared" ? `your declared ${noun}` : inUse;
}
