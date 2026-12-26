import { deterministicCheckIds } from "../checks/types.js";

/**
 * Which way a numeric check setting moves to let more through. Paths are
 * dotted from the project root; `[]` marks an array entry and `*` a record
 * value. A sync test requires every numeric leaf of `checksConfigSchema` to
 * be here or in `notThresholds`, so a new setting cannot be forgotten.
 */
export const checkThresholds: Record<
  string,
  { looser: "higher" | "lower"; rules?: string[] }
> = {
  "checks.minGap": { looser: "lower", rules: ["adjacent-gap"] },
  // An indicator no larger than this is exempt from the gap rule.
  "checks.adjacentGap.indicatorMax": { looser: "higher" },
  "checks.centeringTolerance": { looser: "higher", rules: ["text-centering"] },
  "checks.components[].tolerance.ratio": {
    looser: "higher",
    rules: ["component-size"],
  },
  "checks.components[].tolerance.px": {
    looser: "higher",
    rules: ["component-size"],
  },
  "checks.spacingTargets[].tolerance.ratio": {
    looser: "higher",
    rules: ["spacing-target"],
  },
  "checks.spacingTargets[].tolerance.px": {
    looser: "higher",
    rules: ["spacing-target"],
  },
  // The smallest colour difference a selected item must show.
  "checks.selectedState.minColorDelta": { looser: "lower" },
  // Fewer blocking rounds before turn end gives up.
  "checks.turnEnd.rounds": { looser: "lower", rules: ["turn-end"] },
  "checks.motion.maxMs": { looser: "higher" },
  // A snap smaller than this does not count.
  "checks.motion.minExtentPx": { looser: "higher" },
  "checks.designDrift.tolerance.ratio": { looser: "higher" },
  "checks.designDrift.tolerance.px": { looser: "higher" },
  "checks.designDrift.size.ratio": { looser: "higher" },
  "checks.designDrift.size.px": { looser: "higher" },
  "checks.designDrift.position.ratio": { looser: "higher" },
  "checks.designDrift.position.px": { looser: "higher" },
  "checks.designDrift.gap.ratio": { looser: "higher" },
  "checks.designDrift.gap.px": { looser: "higher" },
  "checks.designDrift.radius.ratio": { looser: "higher" },
  "checks.designDrift.radius.px": { looser: "higher" },
  "checks.designDrift.borderWidth.ratio": { looser: "higher" },
  "checks.designDrift.borderWidth.px": { looser: "higher" },
  "checks.designDrift.fontSize.ratio": { looser: "higher" },
  "checks.designDrift.fontSize.px": { looser: "higher" },
  "checks.designDrift.lineHeight.ratio": { looser: "higher" },
  "checks.designDrift.lineHeight.px": { looser: "higher" },
  "checks.designDrift.fontWeight": { looser: "higher" },
  "checks.designDrift.color": { looser: "higher" },
  // The luminance difference a frame must reach.
  "checks.frame.minLuminanceDelta": { looser: "lower" },
  "checks.targetSize.fine": { looser: "lower" },
  "checks.targetSize.coarse": { looser: "lower" },
  // Below this width the larger coarse minimum applies.
  "checks.targetSize.narrowBelow": { looser: "lower" },
  "checks.primaryRegion.minShare": { looser: "lower" },
  "checks.primaryRegion.minShare.*": { looser: "lower" },
  "checks.progressWithinMs": {
    looser: "higher",
    rules: ["progress-affordance", "loading-state-missing"],
  },
  "checks.failure.feedbackWithinMs": {
    looser: "higher",
    rules: ["error-state-missing"],
  },
  "checks.bandEdges.tolerance": { looser: "higher" },
  // A band shallower than this is not reported.
  "checks.mediaFill.bandThreshold": { looser: "higher" },
  "checks.mediaFill.tolerance": { looser: "higher" },
  "checks.lineLength.max": { looser: "higher" },
  // A word longer than this is not an orphan.
  "checks.orphanWord.maxChars": { looser: "lower" },
  "checks.controlGap.min": { looser: "lower" },
  "checks.controlGap.scopes[].min": { looser: "lower" },
  "checks.textCentering.scopes[].tolerance": { looser: "higher" },
  "checks.invariants[].tolerance": {
    looser: "higher",
    rules: ["layout-invariants"],
  },
  // Text at and above this size may track tight.
  "checks.negativeSpacing.displaySize": { looser: "lower" },
  // The tightest exempt letter-spacing (negative em).
  "checks.negativeSpacing.displayTracking": { looser: "lower" },
  "checks.toolbarLayout.centreTolerance": { looser: "higher" },
  "checks.toolbarLayout.scopes[].tolerance": { looser: "higher" },
  "checks.rowAlign.tolerance": { looser: "higher" },
  "checks.oversizedControl.maxHeight": { looser: "higher" },
  "checks.siblingAffordance.minShare": { looser: "higher" },
  "checks.approvedLook.tolerances.size": { looser: "higher" },
  "checks.approvedLook.tolerances.fontSize": { looser: "higher" },
  "checks.approvedLook.tolerances.padding": { looser: "higher" },
  "checks.approvedLook.tolerances.gap": { looser: "higher" },
  "checks.approvedLook.tolerances.radius": { looser: "higher" },
  "checks.approvedLook.tolerances.border": { looser: "higher" },
  "checks.approvedLook.tolerances.position": { looser: "higher" },
  "checks.approvedLook.tolerances.fontWeight": { looser: "higher" },
  "checks.images.distortionTolerance": {
    looser: "higher",
    rules: ["image-distortion"],
  },
  "checks.layoutShift.max": { looser: "higher" },
  // A shift smaller than this is ignored.
  "checks.interactionShift.minDistance": { looser: "higher" },
  // A repeated-component change smaller than this share of the container asks nothing.
  "checks.gate.repeatedChange.minAreaRatio": { looser: "higher" },
};

/** Numeric settings that are budgets, design values or probe limits, not pass/fail lines. */
export const notThresholds: readonly string[] = [
  // Which text counts as a compound control's token: classification, not a bar.
  "checks.compoundControls.tokenMax",
  "checks.compoundControls.minInset",
  // Declared design values the checks compare against.
  "checks.components[].width",
  "checks.components[].height",
  "checks.spacingTargets[].gap",
  "checks.motion.durations[]",
  "checks.fieldGroups.inner",
  "checks.fieldGroups.between",
  "checks.scales.spacing[]",
  "checks.scales.spacing[].multipleOf",
  "checks.scales.controlHeights[]",
  "checks.scales.radius.control[]",
  "checks.scales.radius.card[]",
  "checks.scales.radius.panel[]",
  "checks.scales.radius.chip[]",
  "checks.invariants[].width",
  "checks.invariants[].width.min",
  "checks.invariants[].width.max",
  "checks.invariants[].height",
  "checks.invariants[].height.min",
  "checks.invariants[].height.max",
  "checks.invariants[].offset",
  // When a repeated value becomes a question: asks, never passes or fails.
  "checks.scales.suggestAfter",
  // Probe, gate, turn-end and link budgets.
  "checks.probe.maxControls",
  "checks.probe.waitMs",
  "checks.probe.controlTimeoutMs",
  "checks.probe.stateTimeoutMs",
  "checks.probe.flowBudgetMs",
  "checks.probe.idleWaitMs",
  "checks.probe.maxRevealed",
  "checks.gate.budgetMs",
  "checks.turnEnd.budgetMs",
  "checks.links.timeoutMs",
  "checks.links.budgetMs",
  "checks.links.concurrency",
  // How long the probe holds a response, and which status it injects.
  "checks.loading.delayMs",
  "checks.failure.status",
];

const ruleOverrides: Record<string, string[]> = {
  fonts: ["font-loading"],
  links: ["broken-link"],
  images: ["image-distortion", "broken-image"],
  probe: ["probe checks"],
  turnEnd: ["turn-end"],
  minGap: ["adjacent-gap"],
  centeringTolerance: ["text-centering"],
  components: ["component-size"],
  spacingTargets: ["spacing-target"],
  scales: ["scale-conformance"],
  invariants: ["layout-invariants"],
  naming: ["cross-surface-naming"],
  alarm: ["alarm-at-rest"],
  collections: ["collection-actions"],
  copy: ["copy-lint"],
  fieldGroups: ["field-group"],
  progressWithinMs: ["progress-affordance"],
};

const kebab = (key: string) =>
  key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const checkIds = new Set<string>(deterministicCheckIds);

/** The check ids a `checks.<key>` setting governs, or the setting itself when none matches. */
export function rulesForCheckKey(key: string): string[] {
  const override = ruleOverrides[key];
  if (override !== undefined) return override;
  const id = kebab(key);
  return checkIds.has(id) ? [id] : [`checks.${key}`];
}

/** The rules a threshold path governs. */
export function rulesForThreshold(path: string): string[] {
  const entry = checkThresholds[path];
  if (entry?.rules !== undefined) return entry.rules;
  return rulesForCheckKey(path.split(".")[1]?.replace(/\[\]$/, "") ?? path);
}
