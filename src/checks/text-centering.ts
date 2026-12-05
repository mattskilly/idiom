import { defaultChecksSettings } from "../schemas/project.js";
import { paintedGate } from "./painted.js";
import {
  isBounded,
  isPainted,
  isVisuallyHidden,
  px,
  ran,
  round,
  type SignalledElement,
  signalledElements,
  unavailable,
  verify,
} from "./shared.js";
import type {
  CheckResult,
  ChecksConfig,
  CheckTuple,
  DeterministicCheck,
  FindingCandidate,
} from "./types.js";

/** Visible-only geometry when captured; older captures use the legacy signals. */
const labelOf = (element: SignalledElement) =>
  element.signals.labelInk ?? {
    text: element.text.trim(),
    lineCount: element.signals.lineCount,
    textRect: element.signals.textRect,
    inkCenterY: element.signals.inkCenterY,
  };

/**
 * A rule above or below an open label is decoration: the label belongs to
 * the content space between that rule and the opposite edge.
 */
/**
 * Ink centres come from fractional font metrics while line boxes snap to
 * device pixels, so a symmetric box can measure up to about 1.4px off. The
 * configured tolerance is raised to 1.5px, and to 8% of the font size for
 * large type, where the same rounding grows.
 */
export function centeringToleranceFor(configured: number, fontSize: number) {
  return Math.max(
    configured,
    1.5,
    Number.isFinite(fontSize) ? 0.08 * fontSize : 0,
  );
}

function measuredBox(element: SignalledElement) {
  const { rect, styles } = element;
  const top = px(styles.borderTopWidth) > 0 && isPainted(styles.borderTopColor);
  const bottom =
    px(styles.borderBottomWidth) > 0 && isPainted(styles.borderBottomColor);
  if (!isPainted(styles.backgroundColor) && top !== bottom) {
    const insetTop = px(styles.borderTopWidth) + px(styles.paddingTop);
    const insetBottom = px(styles.borderBottomWidth) + px(styles.paddingBottom);
    return {
      top: rect.y + insetTop,
      height: rect.height - insetTop - insetBottom,
      basis: "content" as const,
      ruleSide: top ? "top" : "bottom",
    };
  }
  return {
    top: rect.y,
    height: rect.height,
    basis: "border" as const,
    ruleSide: undefined,
  };
}

export type TextCenteringSkip =
  | "hidden"
  | "unbounded"
  | "excluded-tag"
  | "inline"
  | "no-label"
  | "multi-line"
  | "no-geometry"
  | "long-label"
  | "short-box"
  | "tall-box"
  | "loose-box"
  | "inner-owner"
  | "empty-content-box";

/** What text-centering did with one observed element, and why. */
export type TextCenteringVerdict =
  | { kind: "skipped"; condition: TextCenteringSkip; detail: string }
  | { kind: "unpainted"; detail: string }
  | {
      kind: "within";
      offset: number;
      tolerance: number;
      source: string;
      detail: string;
    }
  | {
      kind: "reported";
      offset: number;
      tolerance: number;
      candidateSelector: string;
    };

const EXCLUDED_TAGS = [
  "input",
  "select",
  "textarea",
  "html",
  "body",
  "img",
  "svg",
];

const isInlineDisplay = (display: string) =>
  display.startsWith("inline") &&
  display !== "inline-flex" &&
  display !== "inline-block" &&
  display !== "inline-grid";

/**
 * Single-line labels inside a filled or bordered shape (chips, buttons,
 * badges, specimen swatches) must sit on the shape's vertical centre. The
 * perceived centre of a label is the band between its ink top and its
 * baseline, so descenders do not count against it. Only painted text is
 * measured (screen-reader labels do not count), and a single glyph such as
 * + − × centres on its own ink box.
 * Open boxes with a single top or bottom rule use their content box.
 *
 * Returns the check's result and, per observed element, what the check did
 * with it, so `idiom learn` can say why a miss went unreported.
 */
export function measureTextCentering(
  tuple: CheckTuple,
  config: ChecksConfig,
): { result: CheckResult; verdicts: Map<string, TextCenteringVerdict> } {
  const id = "text-centering" as const;
  const verdicts = new Map<string, TextCenteringVerdict>();
  const observed = signalledElements(tuple);
  if ("reason" in observed)
    return { result: unavailable(id, observed.reason), verdicts };
  const gate = paintedGate(tuple, ["idiom:label-off-centre"]);
  const elements = gate.filter(
    "idiom:label-off-centre",
    observed.elements.filter(isBounded),
  );
  const painted = new Set(elements);
  const bounded = new Set(
    elements.filter(isBounded).map((element) => element.selector),
  );
  // Learned laws: a tolerance per surface, applied to labels inside it.
  const lawScopes = (config.textCentering?.scopes ?? []).flatMap((scope) => {
    const observation = tuple.observations;
    const mark = (
      observation?.version === 2 ? (observation.selectorMarks ?? []) : []
    ).find(
      (candidate) =>
        candidate.purpose === "centering-scope" &&
        candidate.selector === scope.selector,
    );
    return mark === undefined
      ? []
      : [{ ...scope, matches: new Set(mark.matches) }];
  });
  const lawFor = (element: SignalledElement) =>
    lawScopes
      .filter(
        (scope) =>
          scope.matches.has(element.selector) ||
          element.ancestorSelectors.some((selector) =>
            scope.matches.has(selector),
          ),
      )
      .reduce<(typeof lawScopes)[number] | undefined>(
        (strictest, scope) =>
          strictest === undefined || scope.tolerance < strictest.tolerance
            ? scope
            : strictest,
        undefined,
      );
  const groups = new Map<
    string,
    {
      offset: number;
      tolerance: number;
      selectors: string[];
      text: string;
      height: number;
      basis: "border" | "content";
      ruleSide: string | undefined;
      law: { name: string; selector: string } | undefined;
    }
  >();
  const skip = (
    element: SignalledElement,
    condition: TextCenteringSkip,
    detail: string,
  ) => {
    verdicts.set(element.selector, { kind: "skipped", condition, detail });
  };
  // Observation order; unpainted elements get a verdict but are never measured.
  for (const element of observed.elements) {
    if (isVisuallyHidden(element)) {
      skip(element, "hidden", "the element is visually hidden");
      continue;
    }
    if (!isBounded(element)) {
      skip(
        element,
        "unbounded",
        "its box has no fill or border, so there is no shape to centre in",
      );
      continue;
    }
    if (EXCLUDED_TAGS.includes(element.tag)) {
      skip(
        element,
        "excluded-tag",
        `<${element.tag}> elements are not measured`,
      );
      continue;
    }
    if (isInlineDisplay(element.styles.display)) {
      skip(
        element,
        "inline",
        `display: ${element.styles.display}; inline text has no box of its own`,
      );
      continue;
    }
    const label = labelOf(element);
    if (label.lineCount === 0 || label.text === "") {
      skip(element, "no-label", "no visible label text");
      continue;
    }
    if (label.lineCount !== 1 || label.text.includes("\n")) {
      const lines = Math.max(label.lineCount, label.text.split("\n").length);
      skip(
        element,
        "multi-line",
        `the label wraps to ${lines} lines; only single-line labels are measured`,
      );
      continue;
    }
    if (label.inkCenterY === undefined || label.textRect === undefined) {
      skip(element, "no-geometry", "no label geometry was captured");
      continue;
    }
    const { text } = label;
    if (text.length > 40) {
      skip(
        element,
        "long-label",
        `the label is ${text.length} characters; labels over 40 are not measured`,
      );
      continue;
    }
    const height = element.rect.height;
    if (height < 12) {
      skip(
        element,
        "short-box",
        `its ${round(height)}px box is shorter than 12px`,
      );
      continue;
    }
    if (height > 64) {
      skip(
        element,
        "tall-box",
        `its ${round(height)}px box is taller than 64px, so it reads as a container, not a control`,
      );
      continue;
    }
    if (height > label.textRect.height * 3.2) {
      skip(
        element,
        "loose-box",
        `its ${round(height)}px box is taller than 3.2× its ${round(label.textRect.height)}px text, so it reads as a container, not a control`,
      );
      continue;
    }
    // The innermost bounded box owns the label; outer cards are skipped.
    const inner = elements.find(
      (other) =>
        other !== element &&
        bounded.has(other.selector) &&
        other.ancestorSelectors.includes(element.selector) &&
        labelOf(other).text === text,
    );
    if (inner !== undefined) {
      skip(
        element,
        "inner-owner",
        `an inner box (${inner.selector}) owns the label and is measured instead`,
      );
      continue;
    }
    const box = measuredBox(element);
    if (box.height <= 0) {
      skip(
        element,
        "empty-content-box",
        "its padding and rule leave no content box to centre in",
      );
      continue;
    }
    if (!painted.has(element)) {
      const fact = element.painted;
      const reason = fact?.value === false ? fact.reason : undefined;
      const boundary = fact?.value === false ? fact.boundary : undefined;
      verdicts.set(element.selector, {
        kind: "unpainted",
        detail: `not painted: ${reason ?? "the capture marked it unpainted"}${boundary === undefined ? "" : ` (inside ${boundary})`}`,
      });
      continue;
    }
    const centre = box.top + box.height / 2;
    const offset = label.inkCenterY - centre;
    const law = lawFor(element);
    const configured = law?.tolerance ?? config.centeringTolerance;
    const fontSize = px(element.styles.fontSize);
    const tolerance = centeringToleranceFor(configured, fontSize);
    if (Math.abs(offset) <= tolerance) {
      const source =
        law !== undefined
          ? `learned law "${law.name}" in ${law.selector}`
          : config.centeringTolerance !==
              defaultChecksSettings.centeringTolerance
            ? `checks.centeringTolerance (${round(config.centeringTolerance)}px)`
            : `the default (${round(config.centeringTolerance)}px)`;
      const raised =
        tolerance > configured
          ? `, raised to ${round(tolerance)}px for ${round(fontSize)}px type`
          : "";
      verdicts.set(element.selector, {
        kind: "within",
        offset,
        tolerance,
        source: `${source}${raised}`,
        detail: `${round(Math.abs(offset))}px ${offset > 0 ? "below" : "above"} the vertical centre of its ${Math.round(box.height)}px box, within the ${round(tolerance)}px tolerance from ${source}${raised}`,
      });
      continue;
    }
    const key = [
      element.tag,
      element.styles.fontSize,
      element.styles.lineHeight,
      element.styles.paddingTop,
      element.styles.paddingBottom,
      Math.round(height),
      box.basis,
      Math.round(box.height),
      box.ruleSide,
      Math.round(offset * 2) / 2,
      law?.selector,
    ].join("|");
    const group = groups.get(key);
    if (group === undefined)
      groups.set(key, {
        offset,
        tolerance,
        selectors: [element.selector],
        text,
        height: box.height,
        basis: box.basis,
        ruleSide: box.ruleSide,
        law:
          law === undefined
            ? undefined
            : { name: law.name, selector: law.selector },
      });
    else group.selectors.push(element.selector);
    verdicts.set(element.selector, {
      kind: "reported",
      offset,
      tolerance,
      candidateSelector: key,
    });
  }
  const candidates: FindingCandidate[] = [];
  for (const [key, group] of groups) {
    const [first] = group.selectors;
    if (first === undefined) continue;
    for (const selector of group.selectors) {
      const verdict = verdicts.get(selector);
      if (verdict?.kind === "reported" && verdict.candidateSelector === key)
        verdict.candidateSelector = first;
    }
    const direction = group.offset > 0 ? "below" : "above";
    const more =
      group.selectors.length > 1
        ? ` (${group.selectors.length} elements share this geometry: ${group.selectors.slice(0, 4).join(", ")}${group.selectors.length > 4 ? ", …" : ""})`
        : "";
    const boxDescription =
      group.basis === "content"
        ? `content box inside its ${group.ruleSide} rule`
        : "box";
    const acceptanceBox = group.basis === "content" ? "content box" : "box";
    candidates.push({
      category: id,
      severity: "minor",
      rule: "idiom:label-off-centre",
      selectorHint: first,
      explanation: `The label "${group.text}" in ${first} sits ${round(Math.abs(group.offset))}px ${direction} the vertical centre of its ${Math.round(group.height)}px ${boxDescription} (tolerance ${round(group.tolerance)}px${group.law === undefined ? "" : `; law: "${group.law.name}", in ${group.law.selector}`})${more}.`,
      acceptance: [
        `The label's ink centre in ${first} is within ${round(group.tolerance)}px of the ${acceptanceBox}'s vertical centre (balance padding-top/bottom or line-height).`,
      ],
      verification: verify(id, {
        selector: first,
        tolerance: group.tolerance,
        ...(group.law === undefined ? {} : { scope: group.law.selector }),
      }),
    });
  }
  return { result: gate.result(ran(id, candidates)), verdicts };
}

export const textCenteringCheck: DeterministicCheck = {
  id: "text-centering",
  run({ tuple, config }) {
    return measureTextCentering(tuple, config).result;
  },
};
