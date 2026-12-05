import { canonicalColor } from "../src/checks/shared.js";
import type { CheckTuple, ObservedElementV2 } from "../src/checks/types.js";
import type { SteerPlan } from "../src/steer/types.js";
import type { SystemTokens } from "../src/system/types.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";
import { signalElement } from "./signal-element-support.js";

/** The fixture's literal declared scales, asserted against directly. */
export const declared = {
  sizes: [12, 14, 16, 20, 24, 32, 40],
  weights: [400, 600, 700],
  spacing: [4, 8, 12, 16, 24, 32, 48],
  neutrals: ["#111827", "#374151", "#4b5563", "#6b7280", "#9ca3af"],
};

export const scales = {
  spacing: declared.spacing,
  controlHeights: [],
  radius: { control: [], card: [], panel: [], chip: [] },
  border: { divider: [], control: [] },
  roles: { control: [], card: [], panel: [], chip: [], divider: [] },
  suggestAfter: 5,
};

const sizeNames = ["xs", "sm", "base", "lg", "xl", "2xl", "3xl"];

export function fixtureTokens(
  options: { sizes?: boolean; weights?: boolean; colors?: boolean } = {},
): SystemTokens {
  const token = (name: string, value: string, kind: "color" | "other") => ({
    name,
    value,
    kind,
    resolution: { status: "available" as const },
  });
  return {
    status: "configured",
    source: "tokens.css",
    environment: {},
    tokens: [
      ...(options.sizes === false
        ? []
        : declared.sizes.map((size, index) =>
            token(
              `--text-${sizeNames[index]}`,
              size === 16 ? "1rem" : `${size}px`,
              "other",
            ),
          )),
      ...(options.weights === false
        ? []
        : declared.weights.map((weight) =>
            token(`--font-weight-${weight}`, String(weight), "other"),
          )),
      ...(options.colors === false
        ? []
        : [...declared.neutrals, "#dc2626"].map((color, index) =>
            token(`--color-${index}`, color, "color"),
          )),
      {
        name: "--text-broken",
        value: "var(--missing)",
        resolved: "18px",
        kind: "other",
        resolution: { status: "unavailable", reason: "missing" },
      },
    ],
  };
}

type TextOptions = {
  size: number | string;
  weight?: number;
  color?: string;
  heading?: number;
  ancestors?: string[];
  padding?: number | string;
};

export function text(
  selector: string,
  options: TextOptions,
): ObservedElementV2 {
  const padding =
    options.padding === undefined
      ? undefined
      : typeof options.padding === "number"
        ? `${options.padding}px`
        : options.padding;
  return signalElement(selector, {
    tag: options.heading === undefined ? "p" : `h${options.heading}`,
    text: selector,
    directText: selector,
    ancestorSelectors: options.ancestors ?? ["main"],
    ...(options.heading === undefined ? {} : { headingLevel: options.heading }),
    authoredProperties: padding === undefined ? [] : ["padding"],
    styles: {
      fontSize:
        typeof options.size === "number" ? `${options.size}px` : options.size,
      fontWeight: String(options.weight ?? 400),
      color: canonicalColor(options.color ?? "#4b5563") as string,
      paddingTop: padding ?? "0px",
      paddingRight: padding ?? "0px",
      paddingBottom: padding ?? "0px",
      paddingLeft: padding ?? "0px",
      gap: "normal",
    },
  });
}

export function box(
  selector: string,
  padding: number,
  ancestors: string[] = ["main"],
): ObservedElementV2 {
  return signalElement(selector, {
    rect: { x: 0, y: 0, width: 200, height: 100 },
    ancestorSelectors: ancestors,
    authoredProperties: ["padding"],
    styles: {
      backgroundColor: "rgba(0, 0, 0, 0)",
      paddingTop: `${padding}px`,
      paddingRight: `${padding}px`,
      paddingBottom: `${padding}px`,
      paddingLeft: `${padding}px`,
      gap: "normal",
    },
  });
}

/** White page: the dominant background every contrast is measured on. */
export function page(): ObservedElementV2 {
  return signalElement("main", {
    rect: { x: 0, y: 0, width: 1200, height: 900 },
    ancestorSelectors: [],
    authoredProperties: [],
    styles: { backgroundColor: "rgb(255, 255, 255)", gap: "normal" },
  });
}

/** Headings 32/20 at 600 in #374151, body 16/400, boxes padded 16/12/8. */
export function baseElements(): ObservedElementV2[] {
  return [
    page(),
    text("h1.title", { size: 32, weight: 600, color: "#374151", heading: 1 }),
    text("h2.subtitle", {
      size: 20,
      weight: 600,
      color: "#374151",
      heading: 2,
    }),
    text("p.lead", { size: 16 }),
    text("p.body", { size: 16 }),
    text("p.meta", { size: 16 }),
    text("p.error", { size: 14, color: "#dc2626" }),
    box("section.hero", 16),
    box("div.card", 12),
    text("p.card-text", { size: 14, ancestors: ["div.card", "main"] }),
    box("nav", 8),
  ];
}

/** Stray in-use values beside the declared scales. */
export function strayElements(): ObservedElementV2[] {
  return [
    ...baseElements(),
    box("aside.stray", 13),
    text("h3.stray", { size: 15, weight: 500, color: "#374151", heading: 3 }),
  ];
}

export function tuple(
  elements: ObservedElementV2[],
  state = "home",
  viewport = "desktop",
): CheckTuple {
  return {
    ...invariantTuple({
      ...invariantObservations(),
      elements,
      rootFontSize: 16,
    }),
    flow: "site",
    state,
    viewport,
    colorScheme: "light",
  };
}

function rewrite(
  element: ObservedElementV2,
  plan: SteerPlan,
): ObservedElementV2 {
  const styles = { ...element.styles };
  const isTextual = element.directText.trim() !== "";
  const heading = element.headingLevel !== undefined;
  for (const change of plan.changes) {
    const applies = (role: string) =>
      role === "heading" ? heading : role === "text" ? isTextual : true;
    if (!applies(change.role)) continue;
    if (
      change.dimension === "fontSize" &&
      isTextual &&
      Number.parseFloat(element.styles.fontSize) === change.from
    )
      styles.fontSize = `${change.to}px`;
    if (
      change.dimension === "fontWeight" &&
      isTextual &&
      Number(element.styles.fontWeight) === change.from
    )
      styles.fontWeight = String(change.to);
    if (
      change.dimension === "textColor" &&
      canonicalColor(element.styles.color) === change.from
    )
      styles.color = String(change.to);
    if (change.dimension === "spacing")
      for (const side of [
        "paddingTop",
        "paddingRight",
        "paddingBottom",
        "paddingLeft",
      ] as const)
        if (Number.parseFloat(element.styles[side]) === change.from)
          styles[side] = `${change.to}px`;
  }
  return { ...element, styles };
}

/** Apply a plan the way an agent would: rewrite every listed value. */
export function applyPlan(
  tuples: readonly CheckTuple[],
  plan: SteerPlan,
): CheckTuple[] {
  return tuples.map((entry) =>
    entry.observations?.version === 2
      ? {
          ...entry,
          observations: {
            ...entry.observations,
            elements: entry.observations.elements.map((element) =>
              rewrite(element, plan),
            ),
          },
        }
      : entry,
  );
}
