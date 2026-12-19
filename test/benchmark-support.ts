import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AxeBuilder } from "@axe-core/playwright";
import type { Browser, BrowserContext, Page } from "playwright";
import { PNG } from "pngjs";
import { type BriefCheck, briefSelectorsFor } from "../src/brief/assertions.js";
import {
  ExplanationCollector,
  mergeExplanations,
} from "../src/capture/explanations.js";
import { sweepFocusVisible } from "../src/capture/focus.js";
import type { LinkChecker } from "../src/capture/links.js";
import { sampleMediaFrames } from "../src/capture/media-bands.js";
import { mergeMotion } from "../src/capture/motion.js";
import { measureNativeScrollbars } from "../src/capture/native-scrollbars.js";
import { probeControls } from "../src/capture/probe.js";
import { createProbeLedger } from "../src/capture/probe-ledger.js";
import {
  dismissalProbeOptions,
  revealedObserver,
  revealedProbeOptions,
} from "../src/capture/revealed.js";
import { ScrollbarController } from "../src/capture/scrollbars.js";
import {
  mergeTimelines,
  TimelineCollector,
  withTimelineIds,
} from "../src/capture/timeline.js";
import {
  inferDesignComponents,
  inferredComponentInputs,
  mergeInferredComponents,
} from "../src/checks/design-components.js";
import { observePage, type TokenDeclarations } from "../src/checks/observe.js";
import {
  checksConfigFrom,
  runDeterministicChecks,
} from "../src/checks/registry.js";
import type {
  ActionTimelineArtifact,
  ChecksConfig,
  CheckTuple,
  FindingCandidate,
  ObservationArtifact,
} from "../src/checks/types.js";
import { buildDeterministicDrafts } from "../src/review/findings.js";
import {
  effectiveInvariants,
  type InvariantInput,
  invariantSchema,
} from "../src/schemas/invariant.js";
import type { ColorScheme } from "../src/schemas/project.js";
import {
  briefMarks,
  checkMarks,
  checksConfigSchema,
  chromeDefaultsOptions,
  emptyOkMarks,
  hiddenOkMarks,
  jumpOkMarks,
  legibilityOptions,
  revealedLegibilityOptions,
} from "../src/schemas/project.js";

const directory = fileURLToPath(
  new URL("fixtures/benchmark/", import.meta.url),
);

export async function fixture(name: string): Promise<string> {
  const css = await readFile(join(directory, "chrome.css"), "utf8");
  return (await readFile(join(directory, name), "utf8")).replace(
    "/*CSS*/",
    css,
  );
}

export type ReviewedFixture = Array<{
  candidate: FindingCandidate;
  state: string;
}>;

export type ReviewOptions = {
  shell?: string;
  state?: string;
  invariants?: InvariantInput[];
  colorScheme?: ColorScheme;
  colorSchemes?: readonly ColorScheme[];
  focus?: string;
  probe?: boolean;
  reducedMotion?: boolean;
  fresh?: boolean;
  checks?: unknown;
  /** DESIGN.md text; stated component sizes are inferred as capture does. */
  design?: string;
  /** Page review brief text; merged into checks.page after parsing. */
  brief?: string;
  /** Run axe as capture does instead of recording no violations. */
  axe?: boolean;
  onObservations?: (observations: ObservationArtifact) => void;
  viewport?: { width: number; height: number };
  /** Treat the tuple as a published page (the published-budget check runs). */
  published?: CheckTuple["published"];
  /** Record `<img>` observations, as capture does for published flows. */
  images?: boolean;
  /** Navigate to this URL instead of setting the fixture HTML as content. */
  url?: string;
  /** Wait this long after load, as capture's settle does. */
  settleMs?: number;
  /** The flow's `explicitDismiss`, passed to the dismissal probe. */
  explicitDismiss?: string[];
  /** Run the keyboard focus sweep (also on whenever `probe` is true). */
  focusSweep?: boolean;
  /** Check observed links with this checker, as web capture does. */
  links?: LinkChecker;
  /**
   * Serve the fixture at http://idiom.test/ and navigate to it, so a load
   * timeline is recorded (an init script needs a real navigation).
   */
  serve?: boolean;
  /** Extra routes for a served fixture, such as delayed endpoints. */
  routes?: (page: Page) => Promise<void>;
  /** Install context-wide fixture routes/init scripts before any page exists. */
  prepareContext?: (context: BrowserContext) => Promise<void>;
  /** Ask design-system questions, as a project run does. */
  scaleQuestions?: ChecksConfig["scaleQuestions"];
  /** Decided design briefs: their selectors are marked and brief-mismatch judges them. */
  decidedBriefs?: BriefCheck[];
  /** The state's `intentionallyEmpty` selectors, marked as capture does. */
  intentionallyEmpty?: string[];
  /** The state's `intentionallyHidden` selectors, marked as capture does. */
  intentionallyHidden?: string[];
  /** Design tokens (`loadTokenDeclarations`); not configured by default. */
  tokens?: TokenDeclarations;
  /**
   * Measure native scrollbars after observing, as web capture does. Needs a
   * browser launched with `scrollbarLaunchOptions`.
   */
  scrollbars?: boolean;
};

/**
 * Observe a fixture the way capture does (signals, declared components, the
 * optional focus and interaction probe), then run every deterministic check.
 */
export async function reviewFixture(
  browser: Browser,
  html: string,
  options: ReviewOptions = {},
): Promise<ReviewedFixture> {
  const { state, focus, url, ...shared } = options;
  return (
    await reviewStates(
      browser,
      [
        {
          state: state ?? "editor",
          html,
          ...(focus === undefined ? {} : { focus }),
          ...(url === undefined ? {} : { url }),
        },
      ],
      shared,
    )
  ).findings;
}

/**
 * Observe several states with the same settings and run the deterministic
 * checks once over all of them, as a multi-state capture would.
 */
export async function reviewStates(
  browser: Browser,
  states: Array<{
    state: string;
    html: string;
    focus?: string;
    siblings?: string;
    url?: string;
    /** The state this one is reached from (sets `CheckTuple.from`). */
    from?: string;
    /** Click this selector after loading, then wait `checks.probe.waitMs`. */
    click?: string;
    /** The state's `intendedChanges` selectors, marked as capture does. */
    intendedChanges?: string[];
  }>,
  options: Omit<ReviewOptions, "state" | "focus"> = {},
): Promise<{
  findings: ReviewedFixture;
  tuples: CheckTuple[];
  config: ChecksConfig;
}> {
  const settings = checksConfigSchema.parse(options.checks ?? {});
  const inferredComponents = inferredComponentInputs(
    options.design === undefined
      ? []
      : mergeInferredComponents(
          settings.components,
          inferDesignComponents(options.design, "DESIGN.md"),
        ),
  );
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const tuples: CheckTuple[] = [];
  // One flow-scoped ledger, as a real capture run has: a control probed at an
  // earlier state is reused at later ones.
  const probeLedger = createProbeLedger();
  for (const {
    state,
    html,
    focus,
    siblings,
    url,
    from,
    click,
    intendedChanges,
  } of states) {
    for (const colorScheme of options.colorSchemes ?? [options.colorScheme]) {
      const context = await browser.newContext({
        viewport,
        reducedMotion:
          options.reducedMotion === false ? "no-preference" : "reduce",
        ...(colorScheme === undefined ? {} : { colorScheme }),
        permissions: ["clipboard-read", "clipboard-write"],
        ...(options.prepareContext ? { serviceWorkers: "block" as const } : {}),
      });
      // Scheme pairs need distinct artifacts; single-scheme paths are unchanged.
      const tupleDirectory =
        options.colorSchemes === undefined
          ? `${state}/desktop`
          : `${state}/desktop/${colorScheme}`;
      const served = options.serve === true || options.routes !== undefined;
      try {
        await options.prepareContext?.(context);
        const page = await context.newPage();
        if (served) {
          await page.route("http://idiom.test/", (route) =>
            route.fulfill({ contentType: "text/html", body: html }),
          );
          await options.routes?.(page);
        }
        const load = async (activePage: Page = page) => {
          if (served) await activePage.goto("http://idiom.test/");
          else if (url === undefined) await activePage.setContent(html);
          else await activePage.goto(url);
          if (options.settleMs !== undefined)
            await activePage.waitForTimeout(options.settleMs);
        };
        // A served fixture records its load as capture does.
        const loadTimeline = served ? new TimelineCollector(page) : undefined;
        await loadTimeline?.beginLoad({
          source: "load",
          kind: "navigation",
          name: "/",
        });
        await load();
        await loadTimeline?.finishLoad();
        if (click !== undefined) {
          await page.locator(click).click();
          await page.waitForTimeout(settings.probe.waitMs);
        }
        const documentUrl = served ? page.url() : undefined;
        let probeTimelines: ActionTimelineArtifact | undefined;
        const explanations =
          settings.explanation === "visible"
            ? new ExplanationCollector(page, "capture", settings.probe.waitMs)
            : undefined;
        if (focus !== undefined) {
          const window = await explanations?.start();
          try {
            await page.locator(focus).focus();
            await window?.finish();
          } finally {
            await window?.dispose();
          }
        }
        const scrollbarController =
          options.scrollbars === true
            ? await ScrollbarController.create(page)
            : undefined;
        let observations = await observePage(
          page,
          options.tokens ?? { status: "not-configured" },
          undefined,
          [],
          {
            shell: options.shell,
            floatingOverlays: settings.shellVisibility?.floatingOverlays,
            components: settings.components,
            spacingTargets: settings.spacingTargets,
            inferredComponents,
            invariants: effectiveInvariants(
              {
                id: "studio-lab",
                invariants: (options.invariants ?? []).map((value) =>
                  invariantSchema.parse(value),
                ),
              },
              { id: state },
            ),
            fresh: options.fresh,
            marks: [
              ...checkMarks(settings),
              ...briefMarks(
                briefSelectorsFor(
                  options.decidedBriefs ?? [],
                  "studio-lab",
                  state,
                ),
              ),
              ...emptyOkMarks(options.intentionallyEmpty),
              ...hiddenOkMarks({
                intentionallyHidden: options.intentionallyHidden,
              }),
              ...jumpOkMarks(intendedChanges),
            ],
            frameOrnaments: {
              emptyFrame: settings.emptyFrame.enabled,
              rowOrnament: settings.repeatedRowOrnament.enabled,
              glyphOverIcon: settings.glyphOverIcon.enabled,
            },
            chromeDefaults: chromeDefaultsOptions(settings),
            legibility: legibilityOptions(settings),
            textOcclusion: settings.textOcclusion.enabled,
            ...(options.images === true ? { images: true } : {}),
            emptyState: settings.emptyState,
            mediaFill: settings.mediaFill,
            ...(settings.collections.length === 0
              ? {}
              : {
                  collections: settings.collections.map(({ selector }) => ({
                    selector,
                  })),
                }),
            bandEdges: settings.bandEdges?.enabled === true,
            wordBreak: settings.wordBreak?.enabled === true,
            fonts: true,
            lineLength: true,
            orphanWord: true,
            imageRenders: true,
            layoutShift: true,
            links: options.links !== undefined,
          },
        );
        if (scrollbarController && observations.version === 2)
          observations = {
            ...observations,
            nativeScrollbars: (
              await measureNativeScrollbars(page, scrollbarController)
            ).scan,
          };
        if (
          observations.version === 2 &&
          observations.links !== undefined &&
          options.links !== undefined
        )
          observations = {
            ...observations,
            links: await options.links.check(observations.links.records),
          };
        if (
          observations.version === 2 &&
          observations.mediaFrames !== undefined &&
          observations.mediaFrames.length > 0
        ) {
          const screenshot = await page.screenshot({ fullPage: true });
          observations = {
            ...observations,
            mediaFill: { tolerance: settings.mediaFill.tolerance },
            mediaFrames: sampleMediaFrames(
              observations.mediaFrames,
              () => PNG.sync.read(screenshot),
              viewport.width,
              settings.mediaFill.tolerance,
            ),
          };
        }
        if (observations.version === 2 && explanations)
          observations = {
            ...observations,
            explanations: explanations.evidence(),
          };
        if (
          (options.probe || options.focusSweep) &&
          observations.version === 2
        ) {
          const { pageChanged: _, ...swept } = await sweepFocusVisible(page, {
            maxStops: settings.probe.maxControls,
            ignore: [...settings.focusVisible.ignore, ...settings.probe.skip],
            keyboardTrap: {
              enabled: settings.keyboardTrap.enabled,
              ignore: [...settings.keyboardTrap.ignore, ...settings.probe.skip],
            },
            focusObscured: {
              enabled: settings.focusObscured.enabled,
              ignore: [
                ...settings.focusObscured.ignore,
                ...settings.probe.skip,
              ],
            },
          });
          observations = { ...observations, ...swept };
        }
        if (options.probe && observations.version === 2) {
          const probe = await probeControls({
            failureReplay: settings.failure,
            heldReplay: {
              delayMs: settings.loading.delayMs,
              withinMs: settings.progressWithinMs,
              steps: [],
            },
            page,
            skip: settings.probe.skip,
            respectControlIntent: settings.probe.respectControlIntent,
            commandPalette: settings.probe.commandPalette,
            maxControls: settings.probe.maxControls,
            waitMs: 150,
            ...revealedProbeOptions(
              settings.probe,
              revealedObserver({
                tokens: { status: "not-configured" },
                marks: checkMarks(settings),
                legibility: revealedLegibilityOptions(settings),
              }),
            ),
            ...dismissalProbeOptions(settings.probe, options.explicitDismiss),
            motionSelectors: settings.motion.selectors,
            motionMinExtentPx: settings.motion.minExtentPx,
            reducedMotion: options.reducedMotion !== false,
            explanation: settings.explanation,
            collections: settings.collections.map(({ selector }) => selector),
            ledger: probeLedger,
            stateId: state,
            ledgerPartition: `desktop\0${colorScheme ?? "light"}`,
            restore: load,
            onTimelines: (timelines) => {
              probeTimelines = timelines;
            },
          });
          observations = {
            ...observations,
            probe,
            motion: mergeMotion(observations.motion, probe.motion),
            explanations: mergeExplanations(
              observations.explanations,
              probe.explanations,
            ),
          };
        }
        options.onObservations?.(observations);
        const timelines = withTimelineIds(
          mergeTimelines(loadTimeline?.evidence(), probeTimelines),
        );
        tuples.push({
          flow: "studio-lab",
          colorScheme,
          ...(options.colorSchemes === undefined
            ? {}
            : { colorSchemeAxis: true }),
          state,
          ...(siblings === undefined ? {} : { siblings }),
          ...(from === undefined ? {} : { from }),
          ...(documentUrl === undefined ? {} : { documentUrl }),
          viewport: "desktop",
          width: viewport.width,
          height: viewport.height,
          metadataPath: `${tupleDirectory}/metadata.json`,
          artifactPaths: [
            `${tupleDirectory}/observations.json`,
            ...(timelines ? [`${tupleDirectory}/timelines.json`] : []),
          ],
          ...(timelines ? { timelines } : {}),
          commit: "fixture",
          createdAt: "2026-10-22T00:00:00.000Z",
          observations,
          axe:
            options.axe === true
              ? await new AxeBuilder({ page }).analyze()
              : { violations: [] },
          console: [],
          mismatches: [],
          ...(options.published === undefined
            ? {}
            : { published: options.published }),
        });
      } finally {
        await context.close();
      }
    }
  }
  const config = checksConfigFrom(settings);
  if (options.brief !== undefined && config.page !== undefined)
    config.page = { ...config.page, brief: { text: options.brief } };
  if (options.scaleQuestions !== undefined)
    config.scaleQuestions = options.scaleQuestions;
  if (options.decidedBriefs !== undefined)
    config.briefs = options.decidedBriefs;
  const checked = runDeterministicChecks(tuples, undefined, config);
  for (const draft of buildDeterministicDrafts({
    runId: "benchmark-contract",
    entries: checked.candidates,
    config,
    tuples,
  })) {
    if (draft.finding.acceptance.kind !== "rule")
      throw new Error(
        "Deterministic benchmark candidate lacks executable acceptance",
      );
  }
  const findings = checked.candidates.map(({ candidate, tuple }) => ({
    candidate,
    state: tuple.state,
  }));
  return { findings, tuples, config };
}
