import { isIntermediateViewportName } from "../capture/intermediate.js";
import { defaultChecksSettings } from "../schemas/project.js";
import { isStressViewportName } from "../stress/select.js";
import { a11yLabelCheck } from "./a11y-label.js";
import { a11yTreeChangeCheck } from "./a11y-tree-change.js";
import { adjacentGapCheck } from "./adjacent-gap.js";
import { alarmAtRestCheck } from "./alarm-at-rest.js";
import { approvedLookCheck } from "./approved-look.js";
import { automationSniffingCheck } from "./automation-sniffing.js";
import { bandEdgesCheck } from "./band-edges.js";
import { briefMismatchCheck } from "./brief-mismatch.js";
import { brokenImageCheck } from "./broken-image.js";
import { brokenLinkCheck } from "./broken-link.js";
import { browserDefaultStyleCheck } from "./browser-default-style.js";
import type { CheckUnit, CheckWatch } from "./check-watch.js";
import { clippedTextCheck } from "./clipped-text.js";
import { collectionActionsCheck } from "./collection-actions.js";
import { componentContentCheck } from "./component-content.js";
import { componentSizeCheck } from "./component-size.js";
import { compoundControlCheck } from "./compound-control.js";
import { consoleErrorCheck } from "./console-error.js";
import { contrastCheck } from "./contrast.js";
import { controlAnatomyCheck } from "./control-anatomy.js";
import { controlGapCheck } from "./control-gap.js";
import { copyLintCheck } from "./copy-lint.js";
import { crampedPaddingCheck } from "./cramped-padding.js";
import { crossSurfaceNamingCheck } from "./cross-surface-naming.js";
import { deadAffordanceCheck } from "./dead-affordance.js";
import { deadControlCheck } from "./dead-control.js";
import { designDriftCheck } from "./design-drift.js";
import { detachedFlyoutCheck } from "./detached-flyout.js";
import { dialogShellCheck } from "./dialog-shell.js";
import { disabledHighlightCheck } from "./disabled-highlight.js";
import { disclosureAffordanceCheck } from "./disclosure-affordance.js";
import { disguisedControlCheck } from "./disguised-control.js";
import { focusReturnCheck, popoverDismissalCheck } from "./dismissal.js";
import { duplicateEntryCheck } from "./duplicate-entry.js";
import { edgeTextCheck } from "./edge-text.js";
import { elementOverlapCheck } from "./element-overlap.js";
import { emptyFrameCheck } from "./empty-frame.js";
import { emptyStateCheck } from "./empty-state.js";
import { errorTextCheck } from "./error-text.js";
import { errorStateMissingCheck, retryBlockedCheck } from "./failure-state.js";
import { fieldGroupCheck } from "./field-group.js";
import { focusObscuredCheck } from "./focus-obscured.js";
import { focusVisibleCheck } from "./focus-visible.js";
import { fontLoadingCheck } from "./font-loading.js";
import { frameCheck } from "./frame.js";
import { freshStateCheck } from "./fresh-state.js";
import { glyphIconCheck } from "./glyph-icon.js";
import { glyphOverIconCheck } from "./glyph-over-icon.js";
import { groupInvariantsCheck } from "./group-invariants.js";
import { headingRhythmCheck } from "./heading-rhythm.js";
import { headingStructureCheck } from "./heading-structure.js";
import { hiddenAtRestCheck } from "./hidden-at-rest.js";
import { iconMeaningCheck } from "./icon-meaning.js";
import { imageDistortionCheck } from "./image-distortion.js";
import { interactionShiftCheck } from "./interaction-shift.js";
import { inventedContentCheck } from "./invented-content.js";
import { keyboardTrapCheck } from "./keyboard-trap.js";
import { layoutInvariantsCheck } from "./layout-invariants.js";
import { layoutShiftCheck } from "./layout-shift.js";
import { lineLengthCheck } from "./line-length.js";
import { livenessCheck } from "./liveness.js";
import {
  doubleSubmitCheck,
  loadingStateMissingCheck,
} from "./loading-state.js";
import { loadingStuckCheck } from "./loading-stuck.js";
import { luminanceParityCheck } from "./luminance-parity.js";
import { mediaFillCheck } from "./media-fill.js";
import { mirroredControlCheck } from "./mirrored-control.js";
import {
  missingColorSchemeCandidates,
  missingStateCheck,
} from "./missing-state.js";
import { motionCheck } from "./motion.js";
import { nativeControlCheck } from "./native-control.js";
import { nativeScrollbarCheck } from "./native-scrollbar.js";
import { negativeSpacingCheck } from "./negative-spacing.js";
import { nestedBorderCheck } from "./nested-border.js";
import { numericAlignCheck } from "./numeric-align.js";
import { openerCannotCloseCheck } from "./opener-cannot-close.js";
import { orphanWordCheck } from "./orphan-word.js";
import { overflowClipCheck } from "./overflow-clip.js";
import { oversizedControlCheck } from "./oversized-control.js";
import { pageContentCheck } from "./page-content.js";
import { parentSelectionCheck } from "./parent-selection.js";
import { primaryRegionCheck } from "./primary-region.js";
import { progressAffordanceCheck } from "./progress-affordance.js";
import { publishedBudgetCheck } from "./published-budget.js";
import { raggedRowCheck } from "./ragged-row.js";
import { repeatedRowOrnamentCheck } from "./repeated-row-ornament.js";
import { responsiveBreakCheck } from "./responsive-break.js";
import {
  revealedAncestor,
  revealedIgnoredRules,
  revealedKey,
  revealedTuples,
  scopeRevealedCandidate,
} from "./revealed.js";
import { rowAlignCheck } from "./row-align.js";
import { scaleConformanceCheck } from "./scale-conformance.js";
import { selectedStateCheck } from "./selected-state.js";
import { selectionOutlineCheck } from "./selection-outline.js";
import { notApplicable } from "./shared.js";
import { shellVisibilityCheck } from "./shell-visibility.js";
import { siblingAffordanceCheck } from "./sibling-affordance.js";
import { siblingChromeCheck } from "./sibling-chrome.js";
import { spacingRhythmCheck } from "./spacing-rhythm.js";
import { spacingTargetCheck } from "./spacing-target.js";
import { stateJumpCheck } from "./state-jump.js";
import { targetSizeCheck } from "./target-size.js";
import { textCenteringCheck } from "./text-centering.js";
import { textOcclusionCheck } from "./text-occlusion.js";
import {
  scopeTextSettingCandidate,
  textSettingChecks,
  textSettingTuples,
} from "./text-settings.js";
import { tokenDriftCheck } from "./token-drift.js";
import { toolbarLayoutCheck } from "./toolbar-layout.js";
import { touchReachabilityCheck } from "./touch-reachability.js";
import { typeLegibilityCheck } from "./type-legibility.js";
import type {
  CheckCoverage,
  ChecksConfig,
  CheckTuple,
  DeterministicCheck,
  DeterministicCheckId,
  FindingCandidate,
} from "./types.js";
import { deterministicCheckIds, ERRORED_STAGE } from "./types.js";
import { unexplainedControlCheck } from "./unexplained-control.js";
import { unusedTokenCheck } from "./unused-token.js";
import { visualBlankCheck } from "./visual-blank.js";
import { wordBreakCheck } from "./word-break.js";

export const deterministicChecks: DeterministicCheck[] = [
  overflowClipCheck,
  responsiveBreakCheck,
  contrastCheck,
  a11yLabelCheck,
  targetSizeCheck,
  headingStructureCheck,
  tokenDriftCheck,
  consoleErrorCheck,
  missingStateCheck,
];

/**
 * Page-level checks an isolated story cannot meaningfully fail: page title
 * and outline, landmarks and the app shell, first-screen layout, and the
 * page's primary-action prominence. Story tuples report them not applicable.
 */
export const PAGE_LEVEL_CHECKS: ReadonlySet<DeterministicCheckId> =
  new Set<DeterministicCheckId>([
    "heading-structure",
    "primary-region",
    "shell-visibility",
    "band-edges",
    "frame",
    "page-content",
    "published-budget",
  ]);
export const STORY_NOT_APPLICABLE =
  "page-level check; not applicable to an isolated story";

function runTupleCheck(
  check: DeterministicCheck,
  input: Parameters<DeterministicCheck["run"]>[0],
): ReturnType<DeterministicCheck["run"]> {
  return input.tuple.story !== undefined && PAGE_LEVEL_CHECKS.has(check.id)
    ? notApplicable(check.id, STORY_NOT_APPLICABLE)
    : check.run(input);
}

/**
 * Checks added in 0.3 run after the original ten so existing finding order
 * (and therefore existing finding names) is unchanged for prior captures.
 */
export const signalChecks: DeterministicCheck[] = [
  unexplainedControlCheck,
  textCenteringCheck,
  adjacentGapCheck,
  deadAffordanceCheck,
  deadControlCheck,
  duplicateEntryCheck,
  componentSizeCheck,
  copyLintCheck,
  glyphIconCheck,
  errorTextCheck,
  nativeControlCheck,
  layoutInvariantsCheck,
  groupInvariantsCheck,
  selectedStateCheck,
  dialogShellCheck,
  disguisedControlCheck,
  freshStateCheck,
  mirroredControlCheck,
  motionCheck,
  elementOverlapCheck,
  clippedTextCheck,
  fieldGroupCheck,
  scaleConformanceCheck,
  controlAnatomyCheck,
  luminanceParityCheck,
  frameCheck,
  primaryRegionCheck,
  alarmAtRestCheck,
  crossSurfaceNamingCheck,
  publishedBudgetCheck,
  emptyStateCheck,
  progressAffordanceCheck,
  pageContentCheck,
  bandEdgesCheck,
  wordBreakCheck,
  shellVisibilityCheck,
  compoundControlCheck,
  siblingChromeCheck,
  touchReachabilityCheck,
  livenessCheck,
  mediaFillCheck,
  visualBlankCheck,
  loadingStuckCheck,
  collectionActionsCheck,
  fontLoadingCheck,
  brokenLinkCheck,
  focusVisibleCheck,
  keyboardTrapCheck,
  focusObscuredCheck,
  lineLengthCheck,
  orphanWordCheck,
  imageDistortionCheck,
  brokenImageCheck,
  layoutShiftCheck,
  interactionShiftCheck,
  designDriftCheck,
  loadingStateMissingCheck,
  doubleSubmitCheck,
  errorStateMissingCheck,
  retryBlockedCheck,
  nestedBorderCheck,
  parentSelectionCheck,
  selectionOutlineCheck,
  disabledHighlightCheck,
  briefMismatchCheck,
  popoverDismissalCheck,
  focusReturnCheck,
  spacingTargetCheck,
  detachedFlyoutCheck,
  disclosureAffordanceCheck,
  openerCannotCloseCheck,
  iconMeaningCheck,
  emptyFrameCheck,
  repeatedRowOrnamentCheck,
  glyphOverIconCheck,
  nativeScrollbarCheck,
  automationSniffingCheck,
  browserDefaultStyleCheck,
  unusedTokenCheck,
  hiddenAtRestCheck,
  edgeTextCheck,
  crampedPaddingCheck,
  headingRhythmCheck,
  typeLegibilityCheck,
  numericAlignCheck,
  raggedRowCheck,
  textOcclusionCheck,
  stateJumpCheck,
  controlGapCheck,
  negativeSpacingCheck,
  toolbarLayoutCheck,
  inventedContentCheck,
  componentContentCheck,
  a11yTreeChangeCheck,
  rowAlignCheck,
  oversizedControlCheck,
  approvedLookCheck,
  siblingAffordanceCheck,
];

/** Revealed-state checks that judge a reveal against its state's design. */
const REVEALED_KEEPS_DESIGN = new Set<string>(["sibling-affordance"]);

/**
 * Checks run on revealed states (probe-opened disclosures and one-step mode
 * switches): geometry, gaps, overlaps and native controls.
 */
export const revealedStateChecks: DeterministicCheck[] = [
  adjacentGapCheck,
  elementOverlapCheck,
  nativeControlCheck,
  clippedTextCheck,
  overflowClipCheck,
  selectionOutlineCheck,
  rowAlignCheck,
  oversizedControlCheck,
  siblingAffordanceCheck,
];

/**
 * Checks run at intermediate widths (intermediateWidths): per-tuple layout
 * checks only. Each reads its own tuple and config, never the run's other
 * tuples, so intermediates stay out of every cross-tuple comparison.
 * element-overlap reads `narrowViewport`, which is passed from the tuple's
 * own width against the narrowest declared one rather than from `tuples`.
 */
export const intermediateWidthChecks: DeterministicCheck[] = [
  toolbarLayoutCheck,
  overflowClipCheck,
  clippedTextCheck,
  elementOverlapCheck,
  textOcclusionCheck,
  wordBreakCheck,
];

/**
 * Checks run on a stress profile's tuple (`idiom check --stress`): the
 * per-tuple layout, contrast and shift checks, each reading only its own
 * tuple. A stress tuple stays out of every cross-tuple comparison.
 */
export const stressChecks: DeterministicCheck[] = [
  overflowClipCheck,
  clippedTextCheck,
  elementOverlapCheck,
  textOcclusionCheck,
  responsiveBreakCheck,
  toolbarLayoutCheck,
  wordBreakCheck,
  contrastCheck,
  layoutShiftCheck,
];

export function checksConfigFrom(
  settings: Partial<typeof defaultChecksSettings> = defaultChecksSettings,
): ChecksConfig {
  const merged = { ...defaultChecksSettings, ...settings };
  return {
    visualBlank: {
      ...merged.visualBlank,
      swatchSelectors: [...merged.visualBlank.swatchSelectors],
    },
    loadingStuck: { ...merged.loadingStuck },
    fonts: { ...merged.fonts },
    links: { ...merged.links, ignore: [...merged.links.ignore] },
    focusVisible: {
      enabled: merged.focusVisible.enabled,
      ignore: [...merged.focusVisible.ignore],
    },
    keyboardTrap: {
      enabled: merged.keyboardTrap.enabled,
      ignore: [...merged.keyboardTrap.ignore],
    },
    focusObscured: {
      enabled: merged.focusObscured.enabled,
      ignore: [...merged.focusObscured.ignore],
    },
    lineLength: { ...merged.lineLength },
    orphanWord: { ...merged.orphanWord },
    nestedBorder: { ...merged.nestedBorder },
    emptyFrame: {
      enabled: merged.emptyFrame.enabled,
      ignore: [...merged.emptyFrame.ignore],
    },
    repeatedRowOrnament: { ...merged.repeatedRowOrnament },
    glyphOverIcon: { ...merged.glyphOverIcon },
    nativeScrollbar: { ...merged.nativeScrollbar },
    automationSniffing: { ...merged.automationSniffing },
    browserDefaultStyle: { ...merged.browserDefaultStyle },
    unusedToken: { ...merged.unusedToken },
    hiddenAtRest: { ...merged.hiddenAtRest },
    edgeText: { ...merged.edgeText },
    crampedPadding: { ...merged.crampedPadding },
    headingRhythm: { ...merged.headingRhythm },
    typeLegibility: { ...merged.typeLegibility },
    numericAlign: { ...merged.numericAlign },
    raggedRow: { ...merged.raggedRow },
    rowAlign: { ...merged.rowAlign },
    oversizedControl: { ...merged.oversizedControl },
    siblingAffordance: { ...merged.siblingAffordance },
    approvedLook: {
      enabled: merged.approvedLook.enabled,
      tolerances: { ...merged.approvedLook.tolerances },
    },
    textOcclusion: { ...merged.textOcclusion },
    a11yTree: {
      enabled: merged.a11yTree.enabled,
      ignore: [...merged.a11yTree.ignore],
    },
    controlGap: { ...merged.controlGap },
    ...(merged.textCentering === undefined
      ? {}
      : { textCentering: merged.textCentering }),
    negativeSpacing: {
      enabled: merged.negativeSpacing.enabled,
      scope: merged.negativeSpacing.scope,
    },
    toolbarLayout: {
      enabled: merged.toolbarLayout.enabled,
      centreTolerance: merged.toolbarLayout.centreTolerance,
      ...(merged.toolbarLayout.scopes === undefined
        ? {}
        : { scopes: merged.toolbarLayout.scopes }),
    },
    inventedContent: { ...merged.inventedContent },
    ...(merged.componentContent?.scopes === undefined
      ? {}
      : { componentContent: { scopes: merged.componentContent.scopes } }),
    images: { ...merged.images },
    layoutShift: { ...merged.layoutShift },
    interactionShift: { ...merged.interactionShift },
    designDrift: merged.designDrift,
    shellVisibility: merged.shellVisibility,
    ...(merged.compoundControls === undefined
      ? {}
      : { compoundControls: { ...merged.compoundControls } }),
    siblingChrome: { regions: [...merged.siblingChrome.regions] },
    duplicateEntry: {
      navigation: merged.duplicateEntry?.navigation ?? "pathname",
    },
    touchReachability: merged.touchReachability,
    liveness: merged.liveness,
    mediaFill: {
      auto: merged.mediaFill.auto,
      bandThreshold: merged.mediaFill.bandThreshold,
      tolerance: merged.mediaFill.tolerance,
      ignore: [...merged.mediaFill.ignore],
    },
    collections: merged.collections.map(({ selector, name, actions }) => ({
      selector,
      ...(name === undefined ? {} : { name }),
      actions: [...actions],
    })),
    explanation: merged.explanation,
    ...(merged.bandEdges === undefined
      ? {}
      : { bandEdges: { ...merged.bandEdges } }),
    ...(merged.wordBreak === undefined
      ? {}
      : { wordBreak: { ...merged.wordBreak } }),
    motion: merged.motion,
    luminanceParity: merged.luminanceParity,
    frame: merged.frame,
    minGap: merged.minGap,
    adjacentGap: { indicatorMax: merged.adjacentGap.indicatorMax },
    centeringTolerance: merged.centeringTolerance,
    copy: merged.copy,
    glyphAllow: merged.glyphAllow,
    errorPatterns: merged.errorPatterns,
    selectedState: merged.selectedState,
    disguisedControl: {
      placeholderPatterns: merged.disguisedControl.placeholderPatterns,
    },
    freshState: {
      historyNames: merged.freshState.historyNames,
      unsavedPatterns: merged.freshState.unsavedPatterns,
    },
    mirrored: merged.mirrored.map(({ name, a, b, axis }) => ({
      name,
      a,
      b,
      axis,
    })),
    fieldGroups: {
      inner: merged.fieldGroups.inner,
      between: merged.fieldGroups.between,
    },
    scales: {
      spacing: [...merged.scales.spacing],
      controlHeights: [...merged.scales.controlHeights],
      radius: {
        control: [...merged.scales.radius.control],
        card: [...merged.scales.radius.card],
        panel: [...merged.scales.radius.panel],
        chip: [...merged.scales.radius.chip],
      },
      border: {
        divider: [...merged.scales.border.divider],
        control: [...merged.scales.border.control],
      },
      roles: {
        control: [...merged.scales.roles.control],
        card: [...merged.scales.roles.card],
        panel: [...merged.scales.roles.panel],
        chip: [...merged.scales.roles.chip],
        divider: [...merged.scales.roles.divider],
      },
      suggestAfter: merged.scales.suggestAfter,
    },
    ...(merged.targetSize === undefined
      ? {}
      : { targetSize: { ...merged.targetSize } }),
    ...(merged.primaryRegion === undefined
      ? {}
      : {
          primaryRegion: {
            selector: merged.primaryRegion.selector,
            minShare:
              typeof merged.primaryRegion.minShare === "number"
                ? merged.primaryRegion.minShare
                : { ...merged.primaryRegion.minShare },
          },
        }),
    alarm: {
      colors: [...merged.alarm.colors],
      brand: [...merged.alarm.brand],
    },
    naming: { surfaces: { ...merged.naming.surfaces } },
    progressWithinMs: merged.progressWithinMs,
    loading: { delayMs: merged.loading.delayMs },
    failure: { ...merged.failure },
    emptyState: {
      regions: merged.emptyState.regions.map(({ selector, items }) => ({
        selector,
        items,
      })),
      auto: merged.emptyState.auto,
      ignore: [...merged.emptyState.ignore],
    },
    ...(merged.page === undefined
      ? {}
      : {
          page: {
            ctaSelectors: [...merged.page.ctaSelectors],
            placeholderPatterns: [...merged.page.placeholderPatterns],
            claimsAllow: [...merged.page.claimsAllow],
          },
        }),
  };
}

export function minimumCapturedWidth(tuples: CheckTuple[]): number | undefined {
  return tuples.length === 0
    ? undefined
    : Math.min(...tuples.map((tuple) => tuple.width));
}

export type DeterministicChecksResult = {
  candidates: Array<{
    tuple: CheckTuple;
    candidate: FindingCandidate;
    checkOrder: number;
  }>;
  coverage: Array<{ tuple: CheckTuple; coverage: CheckCoverage }>;
  captureCoverage: CheckCoverage[];
  narrowWidth?: number | undefined;
  /** Per-tuple check time, keyed `state\0viewport\0scheme`; with `clock` only. */
  tupleMs?: Map<string, number> | undefined;
};

export function runDeterministicChecks(
  allTuples: CheckTuple[],
  allExpectedTupleKeys?: readonly string[],
  config: ChecksConfig = checksConfigFrom(),
  /** Measures each tuple's per-tuple checks into `tupleMs` when given. */
  clock?: () => number,
): DeterministicChecksResult {
  const units = deterministicCheckUnits(
    allTuples,
    allExpectedTupleKeys,
    config,
    clock,
    new Set(),
  );
  for (;;) {
    const next = units.next();
    if (next.done) return next.value;
  }
}

/**
 * The deterministic checks one unit at a time: one tuple's work in a
 * per-tuple pass, or one whole-run pass. Tuples in `skip` are passed over by
 * every later per-tuple pass and by the whole-run spacing pass.
 */
export function* deterministicCheckUnits(
  allTuples: CheckTuple[],
  allExpectedTupleKeys: readonly string[] | undefined,
  config: ChecksConfig,
  clock: (() => number) | undefined,
  skip: ReadonlySet<CheckTuple>,
): Generator<CheckUnit, DeterministicChecksResult, void> {
  // Intermediate widths run only the per-tuple layout set, after the
  // declared tuples; every other pass sees the declared tuples alone.
  const intermediate = allTuples.filter(
    (tuple) => tuple.intermediateWidth === true,
  );
  // Stress profiles likewise: their own set, after everything else.
  const stress = allTuples.filter((tuple) => tuple.stress !== undefined);
  const tuples =
    intermediate.length === 0 && stress.length === 0
      ? allTuples
      : allTuples.filter(
          (tuple) =>
            tuple.intermediateWidth !== true && tuple.stress === undefined,
        );
  // A failed intermediate or stress capture still has an expected key; the
  // reserved viewport names drop it as well.
  const expectedTupleKeys = allExpectedTupleKeys?.filter((key) => {
    const viewport = key.split("\0")[1] ?? "";
    return (
      !isIntermediateViewportName(viewport) && !isStressViewportName(viewport)
    );
  });
  const narrowWidth = minimumCapturedWidth(tuples);
  const captureCoverage =
    tuples.length === 0
      ? deterministicCheckIds.map((check) => ({
          check,
          status: "unavailable" as const,
          reason: "the capture has no viewport tuples",
        }))
      : [];
  const candidates: DeterministicChecksResult["candidates"] = [];
  const coverage: DeterministicChecksResult["coverage"] = [];
  const tupleMs = clock === undefined ? undefined : new Map<string, number>();
  for (const tuple of tuples) {
    if (skip.has(tuple)) continue;
    const started = clock?.();
    for (const [checkOrder, check] of deterministicChecks.entries()) {
      const result = runTupleCheck(check, {
        tuple,
        narrowViewport: tuple.width === narrowWidth,
        config,
        tuples,
      });
      coverage.push({ tuple, coverage: result.coverage });
      candidates.push(
        ...result.candidates.map((candidate) => ({
          tuple,
          candidate,
          checkOrder,
        })),
      );
    }
    if (tupleMs !== undefined && started !== undefined && clock !== undefined)
      tupleMs.set(
        `${tuple.state}\0${tuple.viewport}\0${tuple.colorScheme ?? "light"}`,
        Math.max(0, clock() - started),
      );
    yield { kind: "tuple", tuple, pass: "deterministic" };
  }
  const runUnit = (
    check: DeterministicCheckId,
    candidatesFrom: number,
    coverageFrom: number,
  ): CheckUnit => ({
    kind: "run",
    check,
    candidates: [candidatesFrom, candidates.length],
    coverage: [coverageFrom, coverage.length],
  });
  let candidatesFrom = candidates.length;
  let coverageFrom = coverage.length;
  const spacing = spacingRhythmCheck.run(
    skip.size === 0 ? tuples : tuples.filter((tuple) => !skip.has(tuple)),
  );
  coverage.push(...spacing.coverage);
  candidates.push(
    ...spacing.candidates.map(({ tuple, candidate }) => ({
      tuple,
      candidate,
      checkOrder: deterministicChecks.length,
    })),
  );
  yield runUnit(spacingRhythmCheck.id, candidatesFrom, coverageFrom);
  candidatesFrom = candidates.length;
  coverageFrom = coverage.length;
  candidates.push(...missingColorSchemeCandidates(tuples, expectedTupleKeys));
  yield runUnit("missing-state", candidatesFrom, coverageFrom);
  for (const tuple of tuples) {
    if (skip.has(tuple)) continue;
    for (const [order, check] of signalChecks.entries()) {
      const result = runTupleCheck(check, {
        tuple,
        narrowViewport: tuple.width === narrowWidth,
        config,
        tuples,
      });
      coverage.push({ tuple, coverage: result.coverage });
      candidates.push(
        ...result.candidates.map((candidate) => ({
          tuple,
          candidate,
          checkOrder: deterministicChecks.length + 1 + order,
        })),
      );
    }
    yield { kind: "tuple", tuple, pass: "signal" };
  }
  // Revealed states report only what the reveal introduced, attributed to
  // the tuple that opened them so flow, state and baseline lookups hold.
  const orderOf = (check: DeterministicCheck) => {
    const base = deterministicChecks.indexOf(check);
    return base >= 0
      ? base
      : deterministicChecks.length + 1 + signalChecks.indexOf(check);
  };
  for (const tuple of tuples) {
    if (skip.has(tuple)) continue;
    const revealed = revealedTuples(tuple).sort(
      (a, b) =>
        a.revealed.name.split(" › ").length -
        b.revealed.name.split(" › ").length,
    );
    if (revealed.length === 0) {
      yield { kind: "tuple", tuple, pass: "revealed" };
      continue;
    }
    const parentKeys = new Set(
      candidates
        .filter((entry) => entry.tuple === tuple)
        .map((entry) => revealedKey(entry.candidate)),
    );
    const seen = new Map<string, Set<string>>();
    for (const { revealed: state, tuple: synthetic } of revealed) {
      const keys = new Set<string>();
      seen.set(state.name, keys);
      for (const check of revealedStateChecks) {
        if (tuple.story !== undefined && PAGE_LEVEL_CHECKS.has(check.id))
          continue;
        // sibling-affordance reads the state's design for intended
        // exceptions; a reveal is the same page, so it keeps that design.
        const judged = REVEALED_KEEPS_DESIGN.has(check.id)
          ? { ...synthetic, design: tuple.design, designs: tuple.designs }
          : synthetic;
        const result = check.run({
          tuple: judged,
          narrowViewport: tuple.width === narrowWidth,
          config,
          tuples: [judged],
        });
        for (const candidate of result.candidates) {
          if (revealedIgnoredRules.has(candidate.rule)) continue;
          const key = revealedKey(candidate);
          keys.add(key);
          if (parentKeys.has(key)) continue;
          if (
            [...seen].some(
              ([name, earlier]) =>
                revealedAncestor(name, state.name) && earlier.has(key),
            )
          )
            continue;
          candidates.push({
            tuple,
            candidate: scopeRevealedCandidate(tuple, state, candidate),
            checkOrder: orderOf(check),
          });
        }
      }
    }
    yield { kind: "tuple", tuple, pass: "revealed" };
  }
  for (const tuple of intermediate) {
    if (skip.has(tuple)) continue;
    for (const check of intermediateWidthChecks) {
      const result = runTupleCheck(check, {
        tuple,
        narrowViewport: narrowWidth !== undefined && tuple.width <= narrowWidth,
        config,
        tuples: [tuple],
      });
      coverage.push({ tuple, coverage: result.coverage });
      candidates.push(
        ...result.candidates.map((candidate) => ({
          tuple,
          candidate,
          checkOrder: orderOf(check),
        })),
      );
    }
    yield { kind: "tuple", tuple, pass: "intermediate" };
  }
  // A stress tuple reports what its profile caused: a finding its base tuple
  // (same state and scheme, the viewport it derives from) already has is
  // dropped. Without the base tuple in the run, every finding stays.
  const baseKey = (
    state: string,
    viewport: string,
    scheme: string | undefined,
    rule: string,
    selector: string,
  ) => `${state}\0${viewport}\0${scheme ?? "light"}\0${rule}\0${selector}`;
  const present = new Set(
    candidates.map(({ tuple, candidate }) =>
      baseKey(
        tuple.state,
        tuple.viewport,
        tuple.colorScheme,
        candidate.rule,
        candidate.selectorHint,
      ),
    ),
  );
  for (const tuple of stress) {
    const tag = tuple.stress;
    if (tag === undefined || skip.has(tuple)) continue;
    for (const check of stressChecks) {
      // DOM substitution itself moves content after load; its shift is not
      // the page's. `rtl` is applied before the app's scripts and stays.
      if (
        check === layoutShiftCheck &&
        tag.injection === "dom" &&
        tag.profile !== "rtl"
      ) {
        coverage.push({
          tuple,
          coverage: {
            check: check.id,
            status: "skipped" as const,
            reason: "layout shift is not judged under DOM substitution",
          },
        });
        continue;
      }
      const result = check.run({
        tuple,
        narrowViewport: narrowWidth !== undefined && tuple.width <= narrowWidth,
        config,
        tuples: [tuple],
      });
      coverage.push({ tuple, coverage: result.coverage });
      for (const candidate of result.candidates) {
        if (
          present.has(
            baseKey(
              tuple.state,
              tag.base,
              tuple.colorScheme,
              candidate.rule,
              candidate.selectorHint,
            ),
          )
        )
          continue;
        candidates.push({ tuple, candidate, checkOrder: orderOf(check) });
      }
    }
    yield { kind: "tuple", tuple, pass: "stress" };
  }
  // Text settings report only what the setting broke: a key the tuple
  // already produced at default settings, in any pass, is dropped. Last,
  // so existing finding order is unchanged.
  for (const tuple of tuples) {
    if (skip.has(tuple)) continue;
    const settings = textSettingTuples(tuple);
    if (settings.length > 0) {
      const parentKeys = new Set(
        candidates
          .filter((entry) => entry.tuple === tuple)
          .map((entry) => revealedKey(entry.candidate)),
      );
      for (const { setting, tuple: synthetic } of settings)
        for (const check of textSettingChecks) {
          if (tuple.story !== undefined && PAGE_LEVEL_CHECKS.has(check.id))
            continue;
          const result = check.run({
            tuple: synthetic,
            narrowViewport: tuple.width === narrowWidth,
            config,
            tuples: [synthetic],
          });
          for (const candidate of result.candidates) {
            if (parentKeys.has(revealedKey(candidate))) continue;
            candidates.push({
              tuple,
              candidate: scopeTextSettingCandidate(setting, candidate),
              checkOrder: orderOf(check),
            });
          }
        }
    }
    yield { kind: "tuple", tuple, pass: "text-settings" };
  }
  return {
    candidates,
    coverage,
    captureCoverage,
    ...(narrowWidth === undefined ? {} : { narrowWidth }),
    ...(tupleMs === undefined ? {} : { tupleMs }),
  };
}

/**
 * The deterministic checks with a turn of the event loop between units, so
 * the heap watchdog can run. A trip on a tuple's unit errors that tuple's
 * state: its candidates and coverage are dropped, later passes skip it and
 * later comparisons see it failed. A trip on a whole-run pass drops that
 * pass's candidates and marks its coverage unavailable. Tuples compared
 * against an errored state before its trip keep what they found.
 */
export async function runDeterministicChecksBounded(
  allTuples: CheckTuple[],
  allExpectedTupleKeys: readonly string[] | undefined,
  config: ChecksConfig,
  clock: (() => number) | undefined,
  options: {
    watch?: CheckWatch | undefined;
    /** Called after each unit, before its trip is read. */
    onUnit?: ((unit: CheckUnit) => void | Promise<void>) | undefined;
  } = {},
): Promise<
  DeterministicChecksResult & {
    erroredStates: Array<{ state: string; message: string }>;
  }
> {
  const skip = new Set<CheckTuple>();
  const errored = new Map<string, string>();
  const stoppedRuns: Array<{
    unit: Extract<CheckUnit, { kind: "run" }>;
    message: string;
  }> = [];
  const units = deterministicCheckUnits(
    allTuples,
    allExpectedTupleKeys,
    config,
    clock,
    skip,
  );
  let result: DeterministicChecksResult;
  for (;;) {
    const next = units.next();
    if (next.done) {
      result = next.value;
      break;
    }
    const unit = next.value;
    options.watch?.begin(unit);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await options.onUnit?.(unit);
    const trip = options.watch?.takeTrip();
    if (trip === undefined) continue;
    if (trip.unit.kind === "run") {
      stoppedRuns.push({ unit: trip.unit, message: trip.message });
      continue;
    }
    const state = trip.unit.tuple.state;
    if (errored.has(state)) continue;
    errored.set(state, trip.message);
    for (const tuple of allTuples)
      if (tuple.state === state) {
        skip.add(tuple);
        tuple.failure = {
          stage: ERRORED_STAGE,
          message: trip.message,
          errored: true,
        };
      }
  }
  if (errored.size === 0 && stoppedRuns.length === 0)
    return { ...result, erroredStates: [] };
  const droppedCandidates = new Set<number>();
  const replacedCoverage = new Map<number, string>();
  for (const { unit, message } of stoppedRuns) {
    for (let at = unit.candidates[0]; at < unit.candidates[1]; at++)
      droppedCandidates.add(at);
    for (let at = unit.coverage[0]; at < unit.coverage[1]; at++)
      replacedCoverage.set(at, message);
  }
  const kept = (tuple: CheckTuple) => !errored.has(tuple.state);
  return {
    ...result,
    candidates: result.candidates.filter(
      (entry, at) => kept(entry.tuple) && !droppedCandidates.has(at),
    ),
    coverage: result.coverage.flatMap((entry, at) => {
      if (!kept(entry.tuple)) return [];
      const message = replacedCoverage.get(at);
      return message === undefined
        ? [entry]
        : [
            {
              tuple: entry.tuple,
              coverage: {
                check: entry.coverage.check,
                status: "unavailable" as const,
                reason: `not evaluated: ${message}`,
              },
            },
          ];
    }),
    ...(result.tupleMs === undefined
      ? {}
      : {
          tupleMs: new Map(
            [...result.tupleMs].filter(
              ([key]) => !errored.has(key.split("\0")[0] ?? ""),
            ),
          ),
        }),
    erroredStates: [...errored].map(([state, message]) => ({
      state,
      message,
    })),
  };
}
