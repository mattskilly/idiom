import type {
  ApprovedLookFingerprint,
  ApprovedLookPart,
  ApprovedLookTolerances,
  ApprovedTextFrame,
} from "./schema.js";

/** Defaults: 1px for sizes and positions, exact for weight, family and part order. */
export const approvedLookDefaults: ApprovedLookTolerances = {
  size: 1,
  fontSize: 1,
  padding: 1,
  gap: 1,
  radius: 1,
  border: 1,
  position: 1,
  fontWeight: 0,
};

/** One property of an approved control that no longer matches its approved look. */
export type LookChange = {
  property: string;
  /** The part it belongs to (`label "Two rows"`, `image 1`); absent for the control itself. */
  part?: string | undefined;
  before: string;
  after: string;
};

const round = (value: number) => Math.round(value * 2) / 2;
const pxText = (value: number) => `${round(value)}px`;
const sidesText = (values: readonly number[]) =>
  values.every((value) => round(value) === round(values[0] ?? 0))
    ? pxText(values[0] ?? 0)
    : values.map(pxText).join(" ");
// Exceeds the tolerance, with a little room for float noise.
const beyond = (before: number, after: number, tolerance: number) =>
  Math.abs(before - after) > tolerance + 1e-6;
const sidesBeyond = (
  before: readonly number[],
  after: readonly number[],
  tolerance: number,
) => before.some((value, index) => beyond(value, after[index] ?? 0, tolerance));

function partLabel(part: ApprovedLookPart, ordinal: number): string {
  return part.kind === "text" && part.text
    ? `label ${JSON.stringify(part.text)}`
    : `${part.kind} ${ordinal + 1}`;
}

/**
 * Pair approved parts with current ones even when their order changed: text
 * parts by their text (then by order among the rest), other parts by kind
 * and occurrence within that kind.
 */
function pairParts(
  before: ApprovedLookPart[],
  after: ApprovedLookPart[],
): Array<{ before: ApprovedLookPart; after: ApprovedLookPart; label: string }> {
  const used = new Set<number>();
  const pairs: Array<{
    before: ApprovedLookPart;
    after: ApprovedLookPart;
    label: string;
  }> = [];
  const ordinals = new Map<string, number>();
  const ordinalOf = (part: ApprovedLookPart) => {
    const next = ordinals.get(part.kind) ?? 0;
    ordinals.set(part.kind, next + 1);
    return next;
  };
  const unpairedText: ApprovedLookPart[] = [];
  const labels = new Map<ApprovedLookPart, string>();
  for (const part of before) labels.set(part, partLabel(part, ordinalOf(part)));
  for (const part of before) {
    if (part.kind !== "text") continue;
    const index = after.findIndex(
      (candidate, i) =>
        !used.has(i) &&
        candidate.kind === "text" &&
        candidate.text === part.text,
    );
    if (index < 0) {
      unpairedText.push(part);
      continue;
    }
    used.add(index);
    pairs.push({
      before: part,
      after: after[index] as ApprovedLookPart,
      label: labels.get(part) ?? part.kind,
    });
  }
  for (const part of unpairedText) {
    const index = after.findIndex(
      (candidate, i) => !used.has(i) && candidate.kind === "text",
    );
    if (index < 0) continue;
    used.add(index);
    pairs.push({
      before: part,
      after: after[index] as ApprovedLookPart,
      label: labels.get(part) ?? part.kind,
    });
  }
  const seen = new Map<string, number>();
  for (const part of before) {
    if (part.kind === "text") continue;
    const occurrence = seen.get(part.kind) ?? 0;
    seen.set(part.kind, occurrence + 1);
    const index = after
      .map((candidate, i) => ({ candidate, i }))
      .filter(({ candidate }) => candidate.kind === part.kind)[occurrence]?.i;
    if (index === undefined) continue;
    used.add(index);
    pairs.push({
      before: part,
      after: after[index] as ApprovedLookPart,
      label: labels.get(part) ?? part.kind,
    });
  }
  return pairs;
}

function boxChanges(
  before: {
    radius?: readonly number[] | undefined;
    border?: ApprovedLookFingerprint["border"] | undefined;
    fill?: string | undefined;
  },
  after: typeof before,
  tolerances: ApprovedLookTolerances,
  part?: string,
): LookChange[] {
  const changes: LookChange[] = [];
  const at = part === undefined ? {} : { part };
  const radiusBefore = before.radius ?? [0, 0, 0, 0];
  const radiusAfter = after.radius ?? [0, 0, 0, 0];
  if (sidesBeyond(radiusBefore, radiusAfter, tolerances.radius))
    changes.push({
      property: "border-radius",
      ...at,
      before: sidesText(radiusBefore),
      after: sidesText(radiusAfter),
    });
  const widthBefore = before.border?.width ?? [0, 0, 0, 0];
  const widthAfter = after.border?.width ?? [0, 0, 0, 0];
  // A border that appears or disappears is a change at any width.
  const drawn = (widths: readonly number[]) => widths.some((w) => w > 0);
  if (
    drawn(widthBefore) !== drawn(widthAfter) ||
    sidesBeyond(widthBefore, widthAfter, tolerances.border)
  )
    changes.push({
      property: "border-width",
      ...at,
      before: sidesText(widthBefore),
      after: sidesText(widthAfter),
    });
  // A border's style and colour only show when it has width on both sides.
  if (drawn(widthBefore) && drawn(widthAfter)) {
    if (before.border?.style !== after.border?.style)
      changes.push({
        property: "border-style",
        ...at,
        before: before.border?.style ?? "none",
        after: after.border?.style ?? "none",
      });
    if (before.border?.color !== after.border?.color)
      changes.push({
        property: "border-color",
        ...at,
        before: before.border?.color ?? "none",
        after: after.border?.color ?? "none",
      });
  }
  if ((before.fill ?? "none") !== (after.fill ?? "none"))
    changes.push({
      property: "background",
      ...at,
      before: before.fill ?? "none",
      after: after.fill ?? "none",
    });
  return changes;
}

/** A text element that draws no frame of its own. */
const NO_FRAME: Omit<ApprovedTextFrame, "rect"> = {
  radius: [0, 0, 0, 0],
  border: { width: [0, 0, 0, 0], style: "none", color: "none" },
  fill: "transparent",
  padding: [0, 0, 0, 0],
};

/** What changed in a label's own frame: drawn, removed or restyled. */
function textFrameChanges(
  before: ApprovedTextFrame | undefined,
  after: ApprovedTextFrame | undefined,
  tolerances: ApprovedLookTolerances,
  part: string,
  sized = true,
): LookChange[] {
  const a = before ?? NO_FRAME;
  const b = after ?? NO_FRAME;
  const changes = boxChanges(a, b, tolerances, part);
  if (sidesBeyond(a.padding, b.padding, tolerances.padding))
    changes.push({
      property: "padding",
      part,
      before: sidesText(a.padding),
      after: sidesText(b.padding),
    });
  // A frame that appears or goes is already named by what it draws.
  if (
    sized &&
    before &&
    after &&
    (beyond(before.rect.width, after.rect.width, tolerances.size) ||
      beyond(before.rect.height, after.rect.height, tolerances.size))
  )
    changes.push({
      property: "frame size",
      part,
      before: `${pxText(before.rect.width)} × ${pxText(before.rect.height)}`,
      after: `${pxText(after.rect.width)} × ${pxText(after.rect.height)}`,
    });
  return changes;
}

/**
 * Every property of `now` that departs from `approved` beyond the
 * tolerances. Empty when the control still looks approved.
 */
export function compareLooks(
  approved: ApprovedLookFingerprint,
  now: ApprovedLookFingerprint,
  tolerances: ApprovedLookTolerances = approvedLookDefaults,
): LookChange[] {
  const changes: LookChange[] = [];
  const kinds = (look: ApprovedLookFingerprint) =>
    look.parts.map((part) => part.kind).join(", ") || "none";
  const sameKinds = kinds(approved) === kinds(now);
  if (!sameKinds)
    changes.push({
      property: "parts",
      before: kinds(approved),
      after: kinds(now),
    });
  // Salience order: part sequence, fonts and label frames, the control's own box, then where
  // parts sit, then gaps.
  const geometry: LookChange[] = [];
  for (const pair of pairParts(approved.parts, now.parts)) {
    const at = { part: pair.label };
    const { before, after } = pair;
    changes.push(
      ...fontChanges(before.font, after.font, tolerances, pair.label),
    );
    // Version 1 approvals never recorded label frames; re-approving locks them.
    if (
      approved.version >= 2 &&
      before.kind === "text" &&
      after.kind === "text"
    )
      changes.push(
        ...textFrameChanges(before.frame, after.frame, tolerances, pair.label),
      );
    if (
      beyond(before.rect.x, after.rect.x, tolerances.position) ||
      beyond(before.rect.y, after.rect.y, tolerances.position)
    )
      geometry.push({
        property: "position",
        ...at,
        before: `${pxText(before.rect.x)}, ${pxText(before.rect.y)}`,
        after: `${pxText(after.rect.x)}, ${pxText(after.rect.y)}`,
      });
    if (
      beyond(before.rect.width, after.rect.width, tolerances.size) ||
      beyond(before.rect.height, after.rect.height, tolerances.size)
    )
      geometry.push({
        property: "size",
        ...at,
        before: `${pxText(before.rect.width)} × ${pxText(before.rect.height)}`,
        after: `${pxText(after.rect.width)} × ${pxText(after.rect.height)}`,
      });
    if (before.kind === "frame" && after.kind === "frame")
      geometry.push(...boxChanges(before, after, tolerances, pair.label));
  }
  if (beyond(approved.box.width, now.box.width, tolerances.size))
    changes.push({
      property: "width",
      before: pxText(approved.box.width),
      after: pxText(now.box.width),
    });
  if (beyond(approved.box.height, now.box.height, tolerances.size))
    changes.push({
      property: "height",
      before: pxText(approved.box.height),
      after: pxText(now.box.height),
    });
  if (sidesBeyond(approved.padding, now.padding, tolerances.padding))
    changes.push({
      property: "padding",
      before: sidesText(approved.padding),
      after: sidesText(now.padding),
    });
  changes.push(...boxChanges(approved, now, tolerances), ...geometry);
  if (sameKinds)
    approved.gaps.forEach((gap, index) => {
      const after = now.gaps[index];
      if (after === undefined || !beyond(gap, after, tolerances.gap)) return;
      const left = approved.parts[index];
      const right = approved.parts[index + 1];
      changes.push({
        property: "gap",
        part:
          left && right
            ? `${partLabel(left, ordinalIn(approved.parts, index))} → ${partLabel(right, ordinalIn(approved.parts, index + 1))}`
            : undefined,
        before: pxText(gap),
        after: pxText(after),
      });
    });
  return changes;
}

function fontChanges(
  before: ApprovedLookPart["font"],
  after: ApprovedLookPart["font"],
  tolerances: ApprovedLookTolerances,
  part: string,
): LookChange[] {
  if (!before || !after) return [];
  const changes: LookChange[] = [];
  if (before.family !== after.family)
    changes.push({
      property: "font-family",
      part,
      before: before.family,
      after: after.family,
    });
  if (beyond(before.weight, after.weight, tolerances.fontWeight))
    changes.push({
      property: "font-weight",
      part,
      before: String(before.weight),
      after: String(after.weight),
    });
  if (beyond(before.size, after.size, tolerances.fontSize))
    changes.push({
      property: "font-size",
      part,
      before: pxText(before.size),
      after: pxText(after.size),
    });
  return changes;
}

const textParts = (look: ApprovedLookFingerprint) =>
  look.parts.filter((part) => part.kind === "text");
const frameParts = (look: ApprovedLookFingerprint) =>
  look.parts.filter((part) => part.kind === "frame");

/**
 * The style a repeated copy shares with its group's representative: the
 * control's own radius, border, fill and padding; each text part's font and
 * label frame (radius, border, fill, padding), by index; each frame part's
 * radius, border and fill, by occurrence. Content, positions, sizes and part
 * counts are left out. Two looks with equal projections never differ under
 * `compareCopy`.
 */
export function styleProjection(look: ApprovedLookFingerprint): string {
  const box = (value: {
    radius?: readonly number[] | undefined;
    border?: ApprovedLookFingerprint["border"] | undefined;
    fill?: string | undefined;
  }) => ({
    radius: value.radius ?? [0, 0, 0, 0],
    border: value.border ?? NO_FRAME.border,
    fill: value.fill ?? "none",
  });
  return JSON.stringify({
    ...box(look),
    padding: look.padding,
    text: textParts(look).map((part) => ({
      font: part.font ?? null,
      frame:
        look.version >= 2
          ? {
              ...box(part.frame ?? NO_FRAME),
              padding: (part.frame ?? NO_FRAME).padding,
            }
          : null,
    })),
    frames: frameParts(look).map((part) => box(part)),
  });
}

/**
 * How a repeated copy departs from its group's approved representative, on
 * style only (see `styleProjection`): copies legitimately differ in content,
 * size and position.
 */
export function compareCopy(
  approved: ApprovedLookFingerprint,
  copy: ApprovedLookFingerprint,
  tolerances: ApprovedLookTolerances = approvedLookDefaults,
): LookChange[] {
  const changes: LookChange[] = [];
  if (sidesBeyond(approved.padding, copy.padding, tolerances.padding))
    changes.push({
      property: "padding",
      before: sidesText(approved.padding),
      after: sidesText(copy.padding),
    });
  changes.push(...boxChanges(approved, copy, tolerances));
  const approvedText = textParts(approved);
  const copyText = textParts(copy);
  approvedText.forEach((before, index) => {
    const after = copyText[index];
    if (!after) return;
    const part = `label ${index + 1}`;
    changes.push(...fontChanges(before.font, after.font, tolerances, part));
    if (approved.version >= 2)
      changes.push(
        ...textFrameChanges(before.frame, after.frame, tolerances, part, false),
      );
  });
  const copyFrames = frameParts(copy);
  frameParts(approved).forEach((before, index) => {
    const after = copyFrames[index];
    if (after)
      changes.push(
        ...boxChanges(before, after, tolerances, `frame ${index + 1}`),
      );
  });
  return changes;
}

function ordinalIn(parts: ApprovedLookPart[], index: number): number {
  const kind = parts[index]?.kind;
  return parts.slice(0, index).filter((part) => part.kind === kind).length;
}

/** `label "Two rows" font-weight 400 → 700`. */
export function formatChange(change: LookChange): string {
  return `${change.part === undefined ? "" : `${change.part} `}${change.property} ${change.before} → ${change.after}`;
}
