import { isVisuallyHidden, parseCssColor } from "../checks/shared.js";
import type {
  ChecksConfig,
  FindingCandidate,
  ObservationArtifactV2,
  ObservedElementV2,
  RadiusRole,
} from "../checks/types.js";
import {
  componentToleranceDefault,
  type DesignDriftConfig,
  designDriftConfigSchema,
} from "../schemas/design.js";
import type { DesignDriftEvidence } from "../schemas/finding.js";
import { appSignature, compareComponent, signatureText } from "./components.js";
import { compareControlFacts, controlFactLabels } from "./control-compare.js";
import { readWords, renderedText } from "./inventory.js";
import { boardComponent } from "./markers.js";
import {
  contentElements,
  flatControlPair,
  foldText,
  isFigma,
  matchElements,
  nodeKey,
  normalizeText,
} from "./match.js";
import {
  controlVariants,
  pairLabel,
  regionLabel,
  selectedItems,
  siblingOrders,
} from "./structure.js";
import type { DesignMatches, DesignPair } from "./types.js";

export function numericAllowance(
  value: number,
  tolerance: {
    ratio: number;
    px: number;
    mode?: "tighter" | "looser" | undefined;
  },
): number {
  return (tolerance.mode === "tighter" ? Math.min : Math.max)(
    Math.abs(value) * tolerance.ratio,
    tolerance.px,
  );
}
export type Policy =
  | "size"
  | "position"
  | "gap"
  | "radius"
  | "borderWidth"
  | "fontSize"
  | "lineHeight";
const numberValue = (value: string | number): number | undefined =>
  typeof value === "number"
    ? value
    : /^[-+]?(?:\d*\.)?\d+(?:px)?$/i.test(value.trim())
      ? Number.parseFloat(value)
      : undefined;
export function normalizeFamily(value: string): string {
  return value
    .split(",")
    .map((name) =>
      name
        .trim()
        .replace(/^["']|["']$/g, "")
        .toLowerCase(),
    )
    .join(",");
}
export function designColor(value: string) {
  const hex = /^#([a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.exec(value.trim());
  if (!hex?.[1]) return parseCssColor(value);
  const expanded =
    hex[1].length <= 4 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
  return {
    r: Number.parseInt(expanded.slice(0, 2), 16),
    g: Number.parseInt(expanded.slice(2, 4), 16),
    b: Number.parseInt(expanded.slice(4, 6), 16),
    a:
      expanded.length === 8
        ? Number.parseInt(expanded.slice(6, 8), 16) / 255
        : 1,
  };
}
export function normalizeColor(value: string): string {
  const color = designColor(value);
  return color
    ? JSON.stringify(
        [color.r, color.g, color.b, color.a * 255].map(
          (n) => Math.round(n * 10000) / 10000,
        ),
      )
    : value.trim().toLowerCase();
}
export function crossesStep(
  design: number,
  app: number,
  scale: number[],
): boolean {
  const ordered = [...new Set(scale)].sort((a, b) => a - b);
  const next =
    app > design
      ? ordered.find((v) => v > design)
      : ordered.filter((v) => v < design).at(-1);
  return (
    next !== undefined && Math.abs(app - design) >= Math.abs(next - design)
  );
}
function scaleFor(
  property: string,
  d: ObservedElementV2,
  a: ObservedElementV2,
  design: ObservationArtifactV2,
  app: ObservationArtifactV2,
  config: ChecksConfig,
  dv: number,
  av: number,
): number[] {
  if (/^(gap|position)/.test(property)) {
    const values: number[] = [];
    for (const entry of config.scales.spacing) {
      if (typeof entry === "number") values.push(entry);
      else {
        // Only the adjacent steps near the measured range are needed.
        const lo = Math.floor(Math.min(dv, av) / entry.multipleOf),
          hi = Math.ceil(Math.max(dv, av) / entry.multipleOf);
        values.push(
          Math.max(0, lo - 1) * entry.multipleOf,
          lo * entry.multipleOf,
          (lo + 1) * entry.multipleOf,
          hi * entry.multipleOf,
          (hi + 1) * entry.multipleOf,
        );
      }
    }
    return values;
  }
  if (property === "height" && d.interactive)
    return config.scales.controlHeights;
  if (/Radius$/.test(property)) {
    const roles: RadiusRole[] = ["chip", "control", "card", "panel"];
    const role =
      roles.find((role) =>
        [design, app].some((obs) =>
          obs.selectorMarks?.some(
            (mark) =>
              mark.purpose === `scale-${role}` &&
              mark.matches.includes(obs === design ? d.selector : a.selector),
          ),
        ),
      ) ?? (d.interactive ? "control" : undefined);
    return role
      ? config.scales.radius[role].map((v) =>
          v === "full" ? Math.min(d.rect.width, d.rect.height) / 2 : v,
        )
      : [];
  }
  return [];
}

/** One compared property of one matched pair, whether or not it drifted. */
export type Comparison = {
  /** App element, property and app neighbour: the same key across references. */
  key: string;
  pair: DesignPair;
  property: string;
  designValue: string | number;
  appValue: string | number;
  kind: "numeric" | "color" | "string";
  policy?: Policy | undefined;
  basis?: number | undefined;
  allowance?: number | undefined;
  within: boolean;
  /** The fingerprint hint a drift candidate for this comparison carries. */
  hint: string;
  neighbour?: DesignDriftEvidence["neighbour"] | undefined;
  layerPath?: string | undefined;
  link?: string | undefined;
  /** The drift candidate this comparison emitted; absent when within tolerance. */
  candidate?: FindingCandidate | undefined;
};

/** Tolerance allowance for a numeric design value under a property policy. */
export function policyAllowance(
  config: ChecksConfig,
  policy: Policy,
  basis: number,
): number {
  const settings: DesignDriftConfig =
    config.designDrift ?? designDriftConfigSchema.parse({});
  const tolerance = {
    ...componentToleranceDefault,
    ...settings.tolerance,
    ...settings[policy],
  };
  return numericAllowance(basis, {
    ratio: tolerance.ratio ?? componentToleranceDefault.ratio,
    px: tolerance.px ?? componentToleranceDefault.px,
    mode: tolerance.mode ?? componentToleranceDefault.mode,
  });
}

/** Whether two design values for the same comparison agree within its policy. */
export function designValuesAgree(
  first: Comparison,
  second: Comparison,
  config: ChecksConfig,
): boolean {
  const settings: DesignDriftConfig =
    config.designDrift ?? designDriftConfigSchema.parse({});
  if (first.kind === "color") {
    const a = designColor(String(first.designValue)),
      b = designColor(String(second.designValue));
    if (!a || !b)
      return (
        normalizeColor(String(first.designValue)) ===
        normalizeColor(String(second.designValue))
      );
    return (
      Math.max(
        Math.abs(a.r - b.r),
        Math.abs(a.g - b.g),
        Math.abs(a.b - b.b),
        Math.abs(a.a - b.a) * 255,
      ) <= settings.color
    );
  }
  if (first.kind === "numeric") {
    const a = numberValue(first.designValue),
      b = numberValue(second.designValue);
    if (a !== undefined && b !== undefined) {
      if (first.property === "fontWeight")
        return Math.abs(a - b) <= settings.fontWeight;
      if (first.policy)
        return (
          Math.abs(a - b) <=
          policyAllowance(config, first.policy, first.basis ?? a)
        );
    }
  }
  // References that both match the build's component do not disagree about
  // it, even where one declares roles the other leaves out.
  if (first.property === "variant")
    return (
      first.within === second.within &&
      (first.within || first.designValue === second.designValue)
    );
  if (first.property === "fontFamily")
    return (
      normalizeFamily(String(first.designValue)).split(",")[0] ===
      normalizeFamily(String(second.designValue)).split(",")[0]
    );
  // The app half differs per reference too: each lists its own extras.
  if (first.property === "text-inventory")
    return (
      first.within === second.within &&
      first.designValue === second.designValue &&
      first.appValue === second.appValue
    );
  if (first.property === "text" || first.property.startsWith("control-facts."))
    return (
      // Both already read as the build does, however each side splits its text.
      (first.within && second.within) ||
      normalizeText(String(first.designValue)) ===
        normalizeText(String(second.designValue))
    );
  return String(first.designValue) === String(second.designValue);
}

const variableKey = (property: string) =>
  property.startsWith("gap.")
    ? "gap"
    : /^border(?:Top|Right|Bottom|Left)Color$/.test(property)
      ? "borderColor"
      : /^border(?:Top|Right|Bottom|Left)Width$/.test(property)
        ? "borderWidth"
        : property;

export function measureDrift(
  design: ObservationArtifactV2,
  app: ObservationArtifactV2,
  config: ChecksConfig,
  /** Validated saved matches; recomputed only when absent. */
  saved?: DesignMatches,
): FindingCandidate[] {
  return measureComparisons(design, app, config, saved).candidates;
}

/** Every compared property per pair; reconciling several references needs agreements too. */
export function comparePairs(
  design: ObservationArtifactV2,
  app: ObservationArtifactV2,
  config: ChecksConfig,
  saved?: DesignMatches,
): Comparison[] {
  return measureComparisons(design, app, config, saved).comparisons;
}

export function measureComparisons(
  design: ObservationArtifactV2,
  app: ObservationArtifactV2,
  config: ChecksConfig,
  saved?: DesignMatches,
): { candidates: FindingCandidate[]; comparisons: Comparison[] } {
  const comparisons: Comparison[] = [];
  const settings: DesignDriftConfig =
    config.designDrift ?? designDriftConfigSchema.parse({});
  const matches = saved ?? matchElements(design, app),
    candidates: FindingCandidate[] = [];
  const pairById = new Map(matches.pairs.map((p) => [p.id, p])),
    siblingsOf = new Map<string, DesignPair[]>();
  for (const p of matches.pairs)
    if (p.parent)
      siblingsOf.set(p.parent, [...(siblingsOf.get(p.parent) ?? []), p]);
  const ds = contentElements(design).filter((e) => !isVisuallyHidden(e)),
    as = contentElements(app).filter((e) => !isVisuallyHidden(e));
  const dmap = new Map(ds.map((e) => [e.selector, e])),
    amap = new Map(as.map((e) => [e.selector, e]));
  const emit = (
    pair: DesignPair,
    property: string,
    dv: string | number | null,
    av: string | number | null,
    allowance?: number,
    dn?: string | number,
    an?: string | number,
    neighbour?: DesignDriftEvidence["neighbour"],
    options: {
      major?: boolean;
      explanation?: string;
      fix?: string;
      acceptance?: string;
      /** The fingerprint hint, when it isn't the property's own. */
      hint?: string;
    } = {},
  ) => {
    const missing = property === "missing",
      extra = property === "extra";
    const figma = extra ? undefined : dmap.get(pair.design);
    const layerPath = figma?.attributes["data-figma-path"],
      link = figma?.attributes["data-figma-link"];
    let variable: string | undefined;
    try {
      // Item spacing belongs to the auto-layout parent, not the child.
      const owner = property.startsWith("gap.")
        ? dmap.get((pair.parent && pairById.get(pair.parent)?.design) ?? "")
        : figma;
      const names = JSON.parse(
        owner?.attributes["data-figma-variables"] ?? "{}",
      ) as Record<string, string>;
      variable = names[variableKey(property)];
    } catch {}
    const fix = missing
      ? `Restore the design content/control at ${layerPath ? `Figma layer ${JSON.stringify(layerPath)}` : pair.design}.`
      : extra
        ? `Remove or reconsider the extra element ${pair.app}.`
        : property.startsWith("gap.")
          ? `Adjust the ${property.endsWith("x") ? "horizontal" : "vertical"} edge gap between ${pair.app} and ${neighbour?.appSelector ?? "its matched sibling"} to ${dv}px using parent spacing or child margins.`
          : property.startsWith("position.")
            ? `Adjust ${pair.app}'s ${property.endsWith("x") ? "horizontal" : "vertical"} offset from its matched parent to ${dv}px.`
            : property === "text"
              ? `Replace the owned text of ${pair.app} with ${JSON.stringify(dv)}.`
              : `Set ${property} on ${pair.app} to the design value ${JSON.stringify(dv)}.`;
    const evidence: DesignDriftEvidence = {
      version: 1,
      pairId: pair.id,
      method: missing || extra ? "unmatched" : pair.method,
      property,
      designValue: dv,
      appValue: av,
      designSelector: extra ? null : pair.design,
      appSelector: missing ? null : pair.app,
      ...(dn === undefined ? {} : { designNormalized: dn }),
      ...(an === undefined ? {} : { appNormalized: an }),
      ...(allowance === undefined ? {} : { allowance }),
      ...(neighbour ? { neighbour } : {}),
      ...(layerPath ? { designLayerPath: layerPath } : {}),
      ...(link ? { designLink: link } : {}),
      ...(variable ? { designVariable: variable } : {}),
    };
    const parent = pair.parent ? pairById.get(pair.parent) : undefined;
    if (parent) {
      evidence.designContext = parent.design;
      evidence.appContext = parent.app;
    }
    const designLabel = layerPath
      ? `Figma ${JSON.stringify(layerPath)}${variable ? ` (${variable})` : ""}`
      : "design";
    const candidate: FindingCandidate = {
      allowRemoval: extra,
      category: "design-drift",
      severity: options.major ? "major" : "minor",
      rule: "idiom:design-drift",
      selectorHint: missing ? (parent?.app ?? "body") : pair.app,
      fingerprintHint:
        options.hint ??
        `${pair.id}:${property}${neighbour ? `:${neighbour.pairId}` : ""}`,
      explanation:
        options.explanation ??
        `${property}: ${designLabel} ${JSON.stringify(dv)}; app ${JSON.stringify(av)}${allowance === undefined ? "" : ` (allowance ${allowance})`}. Match: ${evidence.method}.${link ? ` Figma node: ${link}` : ""}`,
      fix: `${options.fix ?? fix} Or accept this departure through a normal decision.`,
      designDrift: evidence,
      acceptance: [
        options.acceptance ??
          `${property} agrees with the intended design within tolerance, or the departure is accepted.`,
      ],
      verification: {
        check: "design-drift",
        params: {
          selector: missing ? (parent?.app ?? "body") : pair.app,
          pairId: pair.id,
          property,
        },
      },
    };
    candidates.push(candidate);
    return candidate;
  };
  const record = (
    pair: DesignPair,
    d: ObservedElementV2,
    property: string,
    dv: string | number,
    av: string | number,
    kind: Comparison["kind"],
    neighbour: DesignDriftEvidence["neighbour"] | undefined,
    extra: {
      policy?: Policy;
      basis?: number;
      allowance?: number;
      within: boolean;
    },
  ): Comparison => {
    const layerPath = d.attributes["data-figma-path"],
      link = d.attributes["data-figma-link"];
    const record: Comparison = {
      key: `${pair.app}\0${property}\0${neighbour?.appSelector ?? ""}`,
      pair,
      property,
      designValue: dv,
      appValue: av,
      kind,
      ...extra,
      hint: `${pair.id}:${property}${neighbour ? `:${neighbour.pairId}` : ""}`,
      ...(neighbour ? { neighbour } : {}),
      ...(layerPath ? { layerPath } : {}),
      ...(link ? { link } : {}),
    };
    comparisons.push(record);
    return record;
  };
  type ColorProperty =
    | "backgroundColor"
    | "borderTopColor"
    | "borderRightColor"
    | "borderBottomColor"
    | "borderLeftColor"
    | "color"
    | "fill"
    | "stroke";
  /** Colour delta against the tolerance; `property` names the finding. */
  const compareColor = (
    pair: DesignPair,
    d: ObservedElementV2,
    a: ObservedElementV2,
    style: ColorProperty,
    property: string,
  ) => {
    const dv = d.styles[style],
      av = a.styles[style];
    const dn = normalizeColor(dv),
      an = normalizeColor(av);
    const dc = designColor(dv),
      ac = designColor(av);
    const delta =
      dc && ac
        ? Math.max(
            Math.abs(dc.r - ac.r),
            Math.abs(dc.g - ac.g),
            Math.abs(dc.b - ac.b),
            Math.abs(dc.a - ac.a) * 255,
          )
        : undefined;
    const result = record(pair, d, property, dv, av, "color", undefined, {
      allowance: settings.color,
      within: delta !== undefined ? delta <= settings.color : dn === an,
    });
    if (!result.within)
      result.candidate = emit(pair, property, dv, av, settings.color, dn, an);
  };
  // Group views: sibling order, component variant and the selected item.
  const structure = { matches, dmap, amap, colorTolerance: settings.color };
  const orders = siblingOrders(structure),
    variants = controlVariants(structure),
    selections = selectedItems(structure);
  // Labels and region text, for HTML designs: Figma layers have no roles, so
  // their text and missing or extra layers are reported one by one.
  const reading = ds.some(isFigma) ? undefined : readWords(structure);
  /** Pair id → the order axis along which it was displaced. */
  const displaced = new Map<string, "x" | "y">();
  for (const order of orders)
    for (const id of order.displaced) displaced.set(id, order.axis);
  const tracks = new Set(
      variants
        .filter((v) => v.trackOnMatchedContainer)
        .map((v) => v.subject.id),
    ),
    wrappers = {
      Design: new Set(
        variants.flatMap((v) =>
          v.wrapper?.side === "design" ? [v.wrapper.selector] : [],
        ),
      ),
      App: new Set(
        variants.flatMap((v) =>
          v.wrapper?.side === "app" ? [v.wrapper.selector] : [],
        ),
      ),
    };
  /** Selected on both sides: its text colour is design even without owned text. */
  const selectedBoth = new Set<string>(),
    /** Selected on one side only: fill and text compare between the selected items. */
    selectedOneSide = new Set<string>();
  for (const s of selections)
    if (s.design.id === s.app.id) selectedBoth.add(s.design.id);
    else {
      selectedOneSide.add(s.design.id);
      selectedOneSide.add(s.app.id);
    }
  for (const pair of matches.pairs) {
    const d = dmap.get(pair.design),
      a = amap.get(pair.app);
    if (!d || !a) continue;
    const comparison = (
      property: string,
      dv: string | number,
      av: string | number,
      kind: Comparison["kind"],
      neighbour: DesignDriftEvidence["neighbour"] | undefined,
      extra: {
        policy?: Policy;
        basis?: number;
        allowance?: number;
        within: boolean;
      },
    ) => record(pair, d, property, dv, av, kind, neighbour, extra);
    const colour = (property: ColorProperty) =>
      compareColor(pair, d, a, property, property);
    const compare = (
      property: string,
      dv: string | number | undefined,
      av: string | number | undefined,
      policy?: Policy,
      basis?: number,
      neighbour?: DesignDriftEvidence["neighbour"],
    ) => {
      if (dv === undefined || av === undefined) return;
      const dn = numberValue(dv),
        an = numberValue(av);
      if (dn !== undefined && an !== undefined && policy) {
        const allowance = policyAllowance(config, policy, basis ?? dn);
        const record = comparison(property, dv, av, "numeric", neighbour, {
          policy,
          basis: basis ?? dn,
          allowance,
          within: Math.abs(dn - an) <= allowance,
        });
        if (!record.within)
          record.candidate = emit(
            pair,
            property,
            dv,
            av,
            allowance,
            dn,
            an,
            neighbour,
            {
              major: crossesStep(
                dn,
                an,
                scaleFor(property, d, a, design, app, config, dn, an),
              ),
            },
          );
      } else {
        const record = comparison(property, dv, av, "string", neighbour, {
          within: String(dv) === String(av),
        });
        if (!record.within)
          record.candidate = emit(
            pair,
            property,
            dv,
            av,
            undefined,
            undefined,
            undefined,
            neighbour,
          );
      }
    };
    // A Figma root spans the viewport and takes the artboard height, so root
    // geometry would only report the viewport snap; root styles still compare.
    if (!(pair.method === "root" && isFigma(d))) {
      compare("width", d.rect.width, a.rect.width, "size");
      compare("height", d.rect.height, a.rect.height, "size");
    }
    const parent = pair.parent ? pairById.get(pair.parent) : undefined,
      dp = parent && dmap.get(parent.design),
      ap = parent && amap.get(parent.app);
    // A displaced item's offset along the order axis is the order finding.
    const moved = displaced.get(pair.id);
    if (dp && ap) {
      if (moved !== "x")
        compare(
          "position.x",
          d.rect.x - dp.rect.x,
          a.rect.x - ap.rect.x,
          "position",
          d.rect.width,
        );
      if (moved !== "y")
        compare(
          "position.y",
          d.rect.y - dp.rect.y,
          a.rect.y - ap.rect.y,
          "position",
          d.rect.height,
        );
    }
    // A container drawn as a track on one side only is the variant finding;
    // its fill, border and corners are part of that track.
    const track = tracks.has(pair.id);
    if (!track)
      for (const property of [
        "borderTopLeftRadius",
        "borderTopRightRadius",
        "borderBottomRightRadius",
        "borderBottomLeftRadius",
      ] as const)
        compare(property, d.styles[property], a.styles[property], "radius");
    if (!track)
      for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
        compare(
          `border${side}Width`,
          d.styles[`border${side}Width`],
          a.styles[`border${side}Width`],
          "borderWidth",
        );
        compare(
          `border${side}Style`,
          d.styles[`border${side}Style`],
          a.styles[`border${side}Style`],
        );
      }
    // Typography is meaningful only where the element owns rendered text.
    if (
      normalizeText(d.directText) ||
      normalizeText(a.directText) ||
      d.interactive
    ) {
      compare("fontSize", d.styles.fontSize, a.styles.fontSize, "fontSize");
      compare(
        "lineHeight",
        d.styles.lineHeight,
        a.styles.lineHeight,
        "lineHeight",
      );
      const dw = numberValue(d.styles.fontWeight),
        aw = numberValue(a.styles.fontWeight);
      if (dw !== undefined && aw !== undefined) {
        const record = comparison(
          "fontWeight",
          d.styles.fontWeight,
          a.styles.fontWeight,
          "numeric",
          undefined,
          {
            allowance: settings.fontWeight,
            within: Math.abs(dw - aw) <= settings.fontWeight,
          },
        );
        if (!record.within)
          record.candidate = emit(
            pair,
            "fontWeight",
            d.styles.fontWeight,
            a.styles.fontWeight,
            settings.fontWeight,
            dw,
            aw,
          );
      } else compare("fontWeight", d.styles.fontWeight, a.styles.fontWeight);
      // Figma names one family; the app's stack is compared by its first entry.
      const df = normalizeFamily(d.styles.fontFamily),
        af = isFigma(d)
          ? (normalizeFamily(a.styles.fontFamily).split(",")[0] ?? "")
          : normalizeFamily(a.styles.fontFamily);
      const family = comparison(
        "fontFamily",
        d.styles.fontFamily,
        a.styles.fontFamily,
        "string",
        undefined,
        { within: df === af },
      );
      if (!family.within)
        family.candidate = emit(
          pair,
          "fontFamily",
          d.styles.fontFamily,
          a.styles.fontFamily,
          undefined,
          df,
          af,
        );
    }
    // A different selected item on each side compares the two selected
    // items instead (below); the same selected item compares its text colour.
    const selection = selectedOneSide.has(pair.id);
    const colors: ColorProperty[] = [
      ...(track || selection ? [] : ["backgroundColor" as const]),
      ...(track
        ? []
        : ([
            "borderTopColor",
            "borderRightColor",
            "borderBottomColor",
            "borderLeftColor",
          ] as const)),
      ...((d.directText || a.directText || selectedBoth.has(pair.id)) &&
      !selection
        ? ["color" as const]
        : []),
      ...(["svg", "path", "circle", "rect", "line", "polygon", "g"].includes(
        d.tag,
      )
        ? ["fill" as const, "stroke" as const]
        : []),
    ];
    for (const property of colors) {
      if (
        property.startsWith("border") &&
        numberValue(
          d.styles[property.replace("Color", "Width") as "borderTopWidth"],
        ) === 0 &&
        numberValue(
          a.styles[property.replace("Color", "Width") as "borderTopWidth"],
        ) === 0
      )
        continue;
      colour(property);
    }
    const renamed = reading?.differences.get(pair.id);
    if (renamed && !renamed.suppressed) {
      const { design: dv, app: av, kind } = renamed;
      // Keyed and fingerprinted as this pair's text, so references meet and
      // decisions made on its text finding still apply.
      const label = comparison("text", dv, av, "string", undefined, {
        within: false,
      });
      const values = `design ${JSON.stringify(dv)}; app ${JSON.stringify(av)}`;
      label.candidate = emit(
        pair,
        kind,
        dv,
        av,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          hint: label.hint,
          major: renamed.major,
          explanation:
            kind === "label-case"
              ? `label-case: ${values} (capitals only). Match: ${pair.method}.`
              : `label-text: ${d.signals?.role || d.tag}: ${values}. Match: ${pair.method}.`,
          fix: `Set the label of ${pair.app} to ${JSON.stringify(dv)}.`,
          acceptance:
            "The label reads as in the design, or the departure is accepted.",
        },
      );
    } else if (!renamed) {
      // A flat box or its control may hold the label in a nested element, so
      // this pair is read by the words each side shows.
      const flat = reading && flatControlPair(a, d);
      const dt = flat ? reading.visibleText("design", d) : d.directText,
        at = flat ? reading.visibleText("app", a) : a.directText;
      const text = comparison("text", dt, at, "string", undefined, {
        within: flat
          ? dt === at
          : reading
            ? renderedText(d) === renderedText(a)
            : normalizeText(d.directText) === normalizeText(a.directText),
      });
      if (!text.within)
        text.candidate = emit(
          pair,
          "text",
          dt,
          at,
          undefined,
          normalizeText(dt),
          normalizeText(at),
        );
    }
    if (parent) {
      const siblings = siblingsOf.get(parent.id) ?? [];
      const index = siblings.indexOf(pair),
        next = siblings[index + 1];
      const nd = next && dmap.get(next.design),
        na = next && amap.get(next.app);
      if (next && nd && na) {
        for (const axis of ["x", "y"] as const) {
          const length = axis === "x" ? "width" : "height",
            cross = axis === "x" ? "y" : "x",
            crossLength = axis === "x" ? "height" : "width";
          const direction = (
            first: ObservedElementV2,
            second: ObservedElementV2,
          ) => {
            if (
              Math.min(
                first.rect[cross] + first.rect[crossLength],
                second.rect[cross] + second.rect[crossLength],
              ) <= Math.max(first.rect[cross], second.rect[cross])
            )
              return 0;
            return second.rect[axis] >= first.rect[axis] + first.rect[length]
              ? 1
              : first.rect[axis] >= second.rect[axis] + second.rect[length]
                ? -1
                : 0;
          };
          const dir = direction(d, nd);
          if (
            displaced.get(pair.id) === axis ||
            displaced.get(next.id) === axis
          )
            continue;
          if (dir && dir === direction(a, na)) {
            const gap = (
              first: ObservedElementV2,
              second: ObservedElementV2,
            ) =>
              dir === 1
                ? second.rect[axis] - first.rect[axis] - first.rect[length]
                : first.rect[axis] - second.rect[axis] - second.rect[length];
            compare(`gap.${axis}`, gap(d, nd), gap(a, na), "gap", undefined, {
              pairId: next.id,
              designSelector: next.design,
              appSelector: next.app,
            });
          }
        }
      }
    }
  }
  for (const order of orders) {
    const d = dmap.get(order.parent.design);
    if (!d) continue;
    // Labelled from the app side, so every reference names the same items.
    const labels = (sequence: DesignPair[]) =>
      sequence.map((p) => pairLabel(amap.get(p.app), undefined)).join(", ");
    const dv = labels(order.design),
      av = labels(order.app);
    const result = record(
      order.parent,
      d,
      "order",
      dv,
      av,
      "string",
      undefined,
      {
        within: order.displaced.size === 0,
      },
    );
    if (result.within) continue;
    const region = regionLabel(order.parent, structure);
    result.candidate = emit(
      order.parent,
      "order",
      dv,
      av,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        major: true,
        explanation: `order: ${region}: design ${dv}; app ${av}. Match: ${order.parent.method}.`,
        fix: `Reorder the items in ${order.parent.app} to the design order: ${dv}.`,
        acceptance: `The items in ${region} follow the design order, or the departure is accepted.`,
      },
    );
  }
  for (const variant of variants) {
    const d = dmap.get(variant.subject.design);
    if (!d) continue;
    // Recorded for every compared component, so several references meet
    // under one key; the finding names only what differs.
    const result = record(
      variant.subject,
      d,
      "variant",
      variant.designComponent,
      variant.appComponent,
      "string",
      undefined,
      { within: !variant.differs },
    );
    if (result.within) continue;
    const { designSummary: dv, appSummary: av } = variant;
    result.candidate = emit(
      variant.subject,
      "variant",
      dv,
      av,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        major: true,
        explanation: `variant: ${variant.label}: design ${dv}; app ${av}. Match: ${variant.subject.method}.`,
        fix: `Rebuild ${variant.subject.app} as the design's component (${dv}).`,
        acceptance: `${variant.label} is the design's kind of component, or the departure is accepted.`,
      },
    );
  }
  // The component a board's source names, against the app's mark for it.
  for (const pair of matches.pairs) {
    const d = dmap.get(pair.design),
      a = amap.get(pair.app);
    const board = d && boardComponent(d);
    const mapped = board && appSignature(config.appComponents, board);
    if (!d || !a || !mapped) continue;
    // An older capture never looked for this mark, so its absence says nothing.
    if (!app.componentSignatures?.includes(mapped.key)) continue;
    const { designValue, appValue, within, major } = compareComponent(
      board,
      a,
      mapped,
    );
    const result = record(
      pair,
      d,
      "component",
      designValue,
      appValue,
      "string",
      undefined,
      { within },
    );
    if (within) continue;
    const { signature } = mapped;
    const stated = (["variant", "size"] as const).flatMap((part) =>
      board[part] === undefined
        ? []
        : [
            `${part} ${board[part]}${signature[part] === undefined ? "" : ` (\`${signature[part]}\`)`}`,
          ],
    );
    result.candidate = emit(
      pair,
      "component",
      designValue,
      appValue,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        major,
        explanation: `component: board: ${designValue}; build: ${appValue}. Match: ${pair.method}.`,
        fix: `Render ${pair.app} with the app's ${board.name} component (${signatureText(signature)})${stated.length ? `, ${stated.join(", ")}` : ""}.`,
        acceptance: `${pair.app} is the design's component, variant and size, or the departure is accepted.`,
      },
    );
  }
  // The icon, tooltip and accessible name of each control the board draws.
  for (const pair of design.controlFacts && app.controlFacts
    ? matches.pairs
    : []) {
    const d = dmap.get(pair.design),
      a = amap.get(pair.app);
    if (!d?.control || !a?.control) continue;
    const names = [d.control.name, a.control.name].map(foldText);
    const says = (dv: string, av: string) =>
      foldText(dv) === names[0] && foldText(av) === names[1];
    // A name made of words the page shows changes because those words did,
    // here or in the heading or label that names the control.
    const shown = !d.attributes["aria-label"] && !a.attributes["aria-label"];
    const nameReported =
      reading?.differences.has(pair.id) ||
      (shown &&
        (says(renderedText(d), renderedText(a)) ||
          [...(reading?.differences.values() ?? [])].some((x) =>
            says(x.design, x.app),
          )));
    for (const { fact, designValue, appValue, within } of compareControlFacts(
      d.control,
      a.control,
      { nameReported },
    )) {
      const result = record(
        pair,
        d,
        `control-facts.${fact}`,
        designValue,
        appValue,
        "string",
        undefined,
        { within },
      );
      if (within) continue;
      const label = controlFactLabels[fact],
        name = d.control.name || a.control.name;
      result.candidate = emit(
        pair,
        "control-facts",
        designValue,
        appValue,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          hint: result.hint,
          explanation: `control-facts: ${d.signals?.role || d.tag}${name ? ` ${JSON.stringify(name)}` : ""}: ${label}: board ${JSON.stringify(designValue)}; app ${JSON.stringify(appValue)}. Match: ${pair.method}.`,
          fix: {
            icon: `Use the board's icon (${designValue}) in ${pair.app}.`,
            "icon-size": `Draw the icon in ${pair.app} at ${designValue} px.`,
            tooltip: `Set the tooltip of ${pair.app} to ${JSON.stringify(designValue)}.`,
            name: `Set the accessible name of ${pair.app} to ${JSON.stringify(designValue)}.`,
          }[fact],
          acceptance: `The control's ${label} matches the board, or the departure is accepted.`,
        },
      );
    }
  }
  for (const selection of selections) {
    if (selection.design.id === selection.app.id) continue;
    const d = dmap.get(selection.design.design),
      a = amap.get(selection.app.app);
    if (!d || !a) continue;
    // Crops show the two selected items side by side.
    const pair = { ...selection.app, design: selection.design.design };
    compareColor(pair, d, a, "backgroundColor", "selected.backgroundColor");
    compareColor(pair, d, a, "color", "selected.color");
  }
  for (const region of reading?.regions ?? []) {
    const d = dmap.get(region.pair.design);
    if (!d) continue;
    // Recorded even when both sides show the same, so references meet here.
    const result = record(
      region.pair,
      d,
      "text-inventory",
      region.design,
      region.app,
      "string",
      undefined,
      { within: !region.design && !region.app },
    );
    if (result.within) continue;
    const { label, designSummary: dv, appSummary: av } = region;
    const shown = [
      ...(dv ? [`design shows, app doesn't: ${dv}`] : []),
      ...(av ? [`app shows, design doesn't: ${av}`] : []),
    ].join("; ");
    result.candidate = emit(
      region.pair,
      "text-inventory",
      dv,
      av,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        major: region.major,
        explanation: `text-inventory: ${label}: ${shown}. Match: ${region.pair.method}.`,
        fix: [
          ...(dv ? [`Add what the design shows to ${region.pair.app}.`] : []),
          ...(av
            ? [
                `Remove or reconsider what the design doesn't show in ${region.pair.app}.`,
              ]
            : []),
        ].join(" "),
        acceptance: `${label} shows the design's text and controls, or the departure is accepted.`,
      },
    );
  }
  const majorRoles = new Set([
    "button",
    "link",
    "textbox",
    "checkbox",
    "radio",
    "combobox",
    "slider",
    "tab",
    "switch",
    "spinbutton",
    "searchbox",
    "listbox",
    "option",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "scrollbar",
    "treeitem",
    "main",
    "heading",
  ]);
  for (const side of ["Design", "App"] as const) {
    const unmatched = new Set(
        side === "Design" ? matches.unmatchedDesign : matches.unmatchedApp,
      ),
      map = side === "Design" ? dmap : amap,
      byPath = new Map([...map.values()].map((e) => [e.structuralPath, e])),
      paired = new Map(
        matches.pairs.map((p) => [side === "Design" ? p.design : p.app, p]),
      );
    const anchors = new Map<string, number>();
    for (const e of map.values()) {
      const key = nodeKey(e) ?? e.attributes["data-idiom-name"];
      if (key) anchors.set(key, (anchors.get(key) ?? 0) + 1);
    }
    const ancestorsOf = (element: ObservedElementV2) => {
      const found = new Set<ObservedElementV2>();
      for (const selector of element.ancestorSelectors) {
        const node = map.get(selector);
        if (node && node !== element) found.add(node);
      }
      const parts = element.structuralPath.split("/");
      for (let i = 1; i < parts.length; i++) {
        const node = byPath.get(parts.slice(0, i).join("/"));
        if (node && node !== element) found.add(node);
      }
      return [...found];
    };
    const descendants = new Map<string, ObservedElementV2[]>();
    for (const e of map.values())
      for (const ancestor of ancestorsOf(e))
        if (unmatched.has(ancestor.selector))
          descendants.set(ancestor.selector, [
            ...(descendants.get(ancestor.selector) ?? []),
            e,
          ]);
    for (const selector of unmatched) {
      // A wrapper already named as a track belongs to the variant finding.
      if (wrappers[side].has(selector)) continue;
      const element = map.get(selector);
      if (
        !element ||
        ancestorsOf(element).some((parent) => unmatched.has(parent.selector))
      )
        continue;
      // Severity follows what is actually absent: content whose counterpart was
      // matched elsewhere (a wrapper difference) does not make the gap major.
      const absent = [element, ...(descendants.get(selector) ?? [])].filter(
        (e) => unmatched.has(e.selector),
      );
      // Its text is in the region's inventory, which reports it once.
      if (reading?.covers(side === "Design" ? "design" : "app", absent))
        continue;
      const major =
        side === "Design" &&
        absent.some(
          (e) =>
            e.interactive ||
            e.headingLevel ||
            majorRoles.has(e.signals?.role ?? "") ||
            e.signals?.paint?.primaryAction ||
            e.tag === "main" ||
            ((normalizeText(e.directText) ||
              ["img", "svg", "canvas", "video", "picture"].includes(e.tag)) &&
              e.ancestorSelectors.some((ancestor) => {
                const node = dmap.get(ancestor);
                return node?.tag === "main" || node?.signals?.role === "main";
              })),
        );
      const parent = ancestorsOf(element)
        .filter((node) => paired.has(node.selector))
        .sort(
          (x, y) =>
            y.structuralPath.split("/").length -
            x.structuralPath.split("/").length,
        )
        .map((node) => paired.get(node.selector))[0];
      const anchor = nodeKey(element) ?? element.attributes["data-idiom-name"];
      const unique = anchor && anchors.get(anchor) === 1;
      const pair: DesignPair = {
        id: `unmatched:${side}:${unique ? anchor : `${anchor ?? "path"}:${element.structuralPath}`}`,
        design: selector,
        app: selector,
        method: "parent-position",
        parent: parent?.id ?? null,
      };
      emit(
        pair,
        side === "Design" ? "missing" : "extra",
        side === "Design"
          ? element.directText || element.signals?.name || element.tag
          : null,
        side === "App"
          ? element.directText || element.signals?.name || element.tag
          : null,
        undefined,
        undefined,
        undefined,
        undefined,
        { major },
      );
    }
  }
  return { candidates, comparisons };
}
