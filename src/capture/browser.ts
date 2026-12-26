import { AxeBuilder } from "@axe-core/playwright";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
  request as playwrightRequest,
  type Response,
  type Route,
} from "playwright";
import { inferredComponentInputs } from "../checks/design-components.js";
import { observePage } from "../checks/observe.js";
import { checksConfigFrom } from "../checks/registry.js";
import type { ActionTimelineArtifact } from "../checks/types.js";
import { collectDesignControls } from "../design/controls.js";
import { unwrapComponentMarkers } from "../design/markers.js";
import { navigateDesign } from "../design/source.js";
import { runDesignSteps } from "../design/steps.js";
import type { TestListing } from "../playwright/reporter.js";
import {
  createSourceCapture,
  type SourceCapturer,
} from "../playwright/source-capture.js";
import type { WebStep } from "../schemas/flow.js";
import {
  a11yTreeCaptureOptions,
  briefMarks,
  type ColorScheme,
  checkMarks,
  chromeDefaultsOptions,
  designLegibilityOptions,
  emptyOkMarks,
  hiddenOkMarks,
  jumpOkMarks,
  legibilityOptions,
  type Project,
  revealedLegibilityOptions,
} from "../schemas/project.js";
import { stateCombination } from "./artifacts.js";
import {
  AUTOMATION_READ_BINDING,
  AutomationReadRecorder,
  automationReadLimits,
  installWebdriverGuard,
  maskHeadlessBrand,
  type ScanHit,
} from "./automation-reads.js";
import {
  type BrowserInstallDependencies,
  launchWithBrowserInstall,
  writeStderrLine,
} from "./browser-install.js";
import { ConsoleProvenance } from "./console-provenance.js";
import { CspRecorder } from "./csp-violations.js";
import { detectDevServer } from "./dev-server.js";
import { ExplanationCollector } from "./explanations.js";
import { replayRequests } from "./failure-identity.js";
import { FilmstripBudget, FilmstripCapture } from "./filmstrips.js";
import { sweepFocusVisible } from "./focus.js";
import { launchDefaultChromium } from "./launch.js";
import {
  createLinkChecker,
  type LinkChecker,
  type LinkRequester,
} from "./links.js";
import { heldStepIndexes, replayKey } from "./loading.js";
import { MotionCollector } from "./motion.js";
import { measureNativeScrollbars } from "./native-scrollbars.js";
import { collectPageEvidence } from "./page.js";
import {
  createProbeSafetyLedger,
  crossOriginNavigation,
  type HeldStep,
  probeControls,
  probeRequestAllowed,
  protectProbeFocus,
  recordClickRequests,
  recordProbeRequest,
} from "./probe.js";
import { measureProbeSlowdown } from "./probe-slowdown.js";
import { ProgressCollector } from "./progress.js";
import {
  dismissalProbeOptions,
  revealedObserver,
  revealedProbeOptions,
} from "./revealed.js";
import { captureScreenshot } from "./screenshot.js";
import { captureLaunchOptions, ScrollbarController } from "./scrollbars.js";
import { SignedOutError, signedOutCheck } from "./storage-state.js";
import {
  explicitTextSettings,
  observeTextSettings,
  type TextSetting,
  textSettingsFor,
} from "./text-settings.js";
import { TimelineCollector } from "./timeline.js";
import { attemptTimeouts, navigate } from "./timeouts.js";
import type {
  BrowserLauncher,
  BrowserSession,
  BrowserTuple,
  ConsoleRecord,
  FlowState,
  TupleResult,
} from "./types.js";
import {
  consoleIsAllowed,
  pendingSteps,
  pressKey,
  type ReachContext,
  runAction,
  WebStepRunner,
} from "./web-steps.js";

export type BrowserRuntime = {
  launch: () => Promise<Browser>;
  createAxe: (page: Page) => {
    analyze(): Promise<unknown>;
  };
  now: () => Date;
  monotonicNow?: (() => number) | undefined;
  /** Hosted-only hooks run before a page exists, in every capture/replay context. */
  contextOptions?: import("playwright").BrowserContextOptions | undefined;
  prepareContext?:
    | ((context: BrowserContext, tuple: BrowserTuple) => Promise<void>)
    | undefined;
  createLinkRequester?: (() => Promise<LinkRequester>) | undefined;
  /**
   * Self-install of a missing browser. Applies to the default launch, or to a
   * stub launch when given as an object; `false` turns it off.
   */
  browserInstall?: BrowserInstallDependencies | false | undefined;
};

function reachContext(state: FlowState): ReachContext {
  return {
    state: state.id,
    reachedFrom: "reachedFrom" in state ? state.reachedFrom : undefined,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Probe init script: registration resolves without installing a worker, as
 * Playwright's block does, but never throws from a sandboxed frame.
 * Serialized, so self-contained.
 */
function blockServiceWorkers(): void {
  if (window !== window.top && self.origin === "null") return;
  try {
    const container = navigator.serviceWorker;
    if (container)
      container.register = async () =>
        undefined as unknown as ServiceWorkerRegistration;
  } catch {
    // Reading navigator.serviceWorker throws where workers are disabled.
  }
}

/**
 * `hideWebdriver` init script: apps that turn motion off under automation
 * read navigator.webdriver as false. Serialized, so self-contained.
 */
function hideWebdriver(): void {
  Object.defineProperty(Navigator.prototype, "webdriver", {
    configurable: true,
    get: () => false,
  });
}

/**
 * The pending-phase pass for a tuple's primary reach: the state is a
 * declared capture (not a design reference, stress profile, intermediate
 * width or toggle combination) and declares a click, key press, fill or
 * select of its own. Each phase is measured against the page just before its
 * step, and that page is screenshotted as the phase's before-evidence,
 * `from` or not.
 */
function pendingPhaseFor(
  tuple: BrowserTuple,
  steps: readonly WebStep[],
): ReachContext["pendingPhase"] {
  const state = tuple.state;
  if (
    tuple.designReference ||
    tuple.stress !== undefined ||
    tuple.viewport.stress !== undefined ||
    tuple.viewport.intermediate === true ||
    stateCombination(state) !== undefined
  )
    return undefined;
  const reachedFrom = "reachedFrom" in state ? state.reachedFrom : undefined;
  const chosen = pendingSteps(steps, state.id, reachedFrom);
  if (chosen.indexes.length === 0) return undefined;
  const tokens = tuple.tokens ?? { status: "not-configured" as const };
  const options = observeOptionsFor(tuple, false);
  const marks = "marks" in options ? options.marks : undefined;
  return {
    steps: chosen.indexes,
    ...(chosen.primary === undefined ? {} : { primary: chosen.primary }),
    restScreenshot: true,
    observe: async (page, signal) => {
      const observation = await observePage(
        page,
        tokens,
        undefined,
        state.mask,
        marks === undefined ? { signal } : { marks, signal },
      );
      return observation.version === 2 ? observation : undefined;
    },
  };
}

/**
 * The text-setting passes for a page: a lean observation (the revealed and
 * pending observers' option set) and a screenshot under each setting.
 */
function textSettingsPass(options: {
  page: Page;
  settings: TextSetting[];
  project: Project;
  state: FlowState;
  tokens: Parameters<typeof observePage>[1];
  observe: ReturnType<typeof observeOptionsFor>;
  screenshotOptions: Parameters<Page["screenshot"]>[0];
  signal?: AbortSignal | undefined;
}) {
  if (options.settings.length === 0) return undefined;
  const marks = "marks" in options.observe ? options.observe.marks : undefined;
  const textOcclusion = options.project.checks.textOcclusion.enabled;
  return () =>
    observeTextSettings(options.page, {
      settings: options.settings,
      signal: options.signal,
      observe: async (page) => {
        const observation = await observePage(
          page,
          options.tokens,
          undefined,
          options.state.mask,
          {
            ...(marks === undefined ? {} : { marks }),
            ...(textOcclusion ? { textOcclusion } : {}),
            signal: options.signal,
          },
        );
        return observation.version === 2 ? observation : undefined;
      },
      screenshot: (page) =>
        captureScreenshot(page, options.screenshotOptions, {
          maxFullPageHeight: options.project.capture.maxFullPageHeight,
        }),
    });
}

/** Whether capture records and masks automation reads for this tuple. */
function automationSniffing(tuple: BrowserTuple): boolean {
  return (
    !tuple.designReference &&
    tuple.project.checks.automationSniffing?.enabled !== false
  );
}

export function deterministicContextOptions(
  project: Project,
  viewport: Project["viewports"][number],
  colorScheme: ColorScheme = project.capture.colorScheme,
) {
  return {
    viewport: { width: viewport.width, height: viewport.height },
    ...(viewport.touch === true ? { hasTouch: true } : {}),
    deviceScaleFactor: 2,
    locale: project.capture.locale,
    timezoneId: project.capture.timezoneId,
    colorScheme,
    reducedMotion: project.capture.reducedMotion
      ? ("reduce" as const)
      : ("no-preference" as const),
  };
}

export function deterministicScreenshotOptions(project: Project) {
  return {
    fullPage: project.capture.fullPage,
    animations: "disabled" as const,
    type: "png" as const,
  };
}

/** A reference URL that did not load: `status` is the HTTP status, when there was one. */
export class ReferenceNavigationError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number | undefined) {
    super(message);
    this.name = "ReferenceNavigationError";
    this.status = status;
  }
}

export async function captureReferenceUrl(options: {
  url: string;
  project: Project;
  viewport: Project["viewports"][number];
  launch?: (() => Promise<Browser>) | undefined;
  /** Runs after the settle wait, before the screenshot; a throw skips the screenshot. */
  inspect?:
    | ((page: Page, response: Response | null) => Promise<void>)
    | undefined;
}): Promise<Buffer> {
  const browser = await (options.launch ?? (() => launchDefaultChromium()))();
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let scrollbars: ScrollbarController | undefined;
  try {
    context = await browser.newContext(
      deterministicContextOptions(options.project, options.viewport),
    );
    page = await context.newPage();
    scrollbars = await ScrollbarController.create(page);
    const response = await page.goto(options.url);
    const status = response?.status();
    if (status === undefined || status < 200 || status >= 300)
      throw new ReferenceNavigationError(
        status === undefined
          ? "navigation returned no HTTP response"
          : `navigation returned HTTP ${status}`,
        status,
      );
    await page.waitForTimeout(options.project.capture.settleMs);
    await options.inspect?.(page, response);
    return await page.screenshot({
      ...deterministicScreenshotOptions(options.project),
      fullPage: false,
    });
  } finally {
    await closeWithin(() => page?.close());
    await scrollbars?.dispose();
    await context?.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

/**
 * What `collectPageEvidence` observes for a tuple. Shared by flow capture and
 * live-page capture so the two record the same facts.
 */
export function observeOptionsFor(
  tuple: Pick<
    BrowserTuple,
    | "designReference"
    | "state"
    | "project"
    | "designComponents"
    | "invariants"
    | "shell"
    | "briefSelectors"
    | "approvedLookTargets"
    | "approveAll"
    | "published"
  >,
  hasLinkChecker: boolean,
) {
  if (tuple.designReference) {
    // An HTML design records the sibling-affordance scan, so a section the
    // design also leaves without an action reads as an intended exception.
    const legibility = designLegibilityOptions(tuple.project.checks);
    return {
      designComparison: true,
      ...(tuple.designReference.markers ? { boardMarkers: true } : {}),
      ...(legibility === undefined ? {} : { legibility }),
    };
  }
  return {
    designComparison: tuple.state.design !== undefined,
    appComponents:
      tuple.state.design === undefined
        ? undefined
        : tuple.project.design.appComponents,
    touchReachability: tuple.project.checks.touchReachability,
    liveness: tuple.project.checks.liveness,
    mediaFill: tuple.project.checks.mediaFill,
    visualBlank: tuple.project.checks.visualBlank,
    loadingStuck: tuple.project.checks.loadingStuck.enabled,
    ...(tuple.project.checks.collections.length === 0
      ? {}
      : {
          collections: tuple.project.checks.collections.map(({ selector }) => ({
            selector,
          })),
        }),
    components: tuple.project.checks.components,
    spacingTargets: tuple.project.checks.spacingTargets,
    inferredComponents: inferredComponentInputs(tuple.designComponents),
    invariants: tuple.invariants,
    shell: tuple.shell,
    floatingOverlays: tuple.project.checks.shellVisibility?.floatingOverlays,
    fresh: tuple.state.fresh === true,
    marks: [
      ...checkMarks(tuple.project.checks),
      ...briefMarks(tuple.briefSelectors),
      ...emptyOkMarks(tuple.state.intentionallyEmpty),
      ...hiddenOkMarks(tuple.state),
      ...jumpOkMarks(tuple.state.intendedChanges),
    ],
    frameOrnaments: {
      emptyFrame: tuple.project.checks.emptyFrame.enabled,
      rowOrnament: tuple.project.checks.repeatedRowOrnament.enabled,
      glyphOverIcon: tuple.project.checks.glyphOverIcon.enabled,
    },
    chromeDefaults: chromeDefaultsOptions(tuple.project.checks),
    legibility: legibilityOptions(tuple.project.checks),
    textOcclusion: tuple.project.checks.textOcclusion.enabled,
    a11yTree: a11yTreeCaptureOptions(tuple.project.checks),
    ...(tuple.approvedLookTargets?.length
      ? { approvedLooks: tuple.approvedLookTargets }
      : {}),
    ...(tuple.approveAll ? { approveAll: true } : {}),
    ...(tuple.published ? { images: true } : {}),
    emptyState: tuple.project.checks.emptyState,
    bandEdges: tuple.project.checks.bandEdges?.enabled === true,
    wordBreak: tuple.project.checks.wordBreak?.enabled === true,
    // Cheap facts, recorded even when a check is disabled so replay
    // works once it is re-enabled. Links cost network, so they follow
    // the setting.
    fonts: true,
    lineLength: true,
    orphanWord: true,
    imageRenders: true,
    layoutShift: true,
    links: hasLinkChecker,
  };
}

async function captureInContext(
  context: BrowserContext,
  tuple: BrowserTuple,
  runtime: BrowserRuntime,
  linkChecker: (() => LinkChecker) | undefined,
  automationScans?: Map<string, Promise<ScanHit[]>> | undefined,
): Promise<TupleResult> {
  const records: ConsoleRecord[] = [];
  const timestamps = new Map<ConsoleRecord, number>();
  let page: Page | undefined;
  let scrollbars: ScrollbarController | undefined;
  let provenance: ConsoleProvenance | undefined;
  let csp: CspRecorder | undefined;
  let automation: AutomationReadRecorder | undefined;
  // Third-party probing shares one ledger across the sweep and the clicks.
  const safety =
    tuple.probe && tuple.probeSafety === "third-party"
      ? createProbeSafetyLedger([new URL(tuple.navigationUrl).origin])
      : undefined;
  const clock = runtime.monotonicNow ?? (() => performance.now());
  let probeStartedAt: number | undefined;
  try {
    page = await context.newPage();
    scrollbars = await ScrollbarController.create(page);
    // Without CDP provenance the tuple keeps the older console exemption.
    provenance = await ConsoleProvenance.create(page).catch(() => undefined);
    csp = await CspRecorder.create(page).catch(() => undefined);
    // Before navigation, like the CSP recorder: the guard reports through it.
    if (automationScans !== undefined && automationSniffing(tuple))
      automation = await AutomationReadRecorder.create(page, {
        cache: automationScans,
      }).catch(() => undefined);
    const steps = "health" in tuple.state ? tuple.state.steps : [];
    const health = tuple.health ?? {
      allow:
        "health" in tuple.state
          ? tuple.state.health.allow
          : { urls: [], console: [] },
    };
    const annotate = (record: ConsoleRecord): ConsoleRecord =>
      consoleIsAllowed(record, health)
        ? { ...record, healthAllowed: true }
        : record;
    page.on("console", (message) => {
      const location = message.location();
      const record = annotate({
        type: message.type(),
        text: message.text(),
        location: {
          url: location.url,
          lineNumber: location.lineNumber,
          columnNumber: location.columnNumber,
        },
      });
      records.push(record);
      if (provenance) timestamps.set(record, message.timestamp());
    });
    page.on("pageerror", (error) => {
      records.push(annotate({ type: "pageerror", text: error.message }));
    });
    const failedImages = new Map<string, string>();
    if (tuple.published) {
      const recordImage = (url: string, reason: string) => {
        if (!url.startsWith("data:") && !failedImages.has(url))
          failedImages.set(url, reason);
      };
      page.on("requestfailed", (request) => {
        if (request.resourceType() === "image")
          recordImage(
            request.url(),
            request.failure()?.errorText ?? "request failed",
          );
      });
      page.on("response", (response) => {
        if (
          response.request().resourceType() === "image" &&
          response.status() >= 400
        )
          recordImage(response.url(), `HTTP ${response.status()}`);
      });
    }
    const failedFonts = new Map<string, string>();
    const recordFont = (url: string, reason: string) => {
      if (!url.startsWith("data:") && !failedFonts.has(url))
        failedFonts.set(url, reason);
    };
    page.on("requestfailed", (request) => {
      if (request.resourceType() === "font")
        recordFont(
          request.url(),
          request.failure()?.errorText ?? "request failed",
        );
    });
    page.on("response", (response) => {
      if (
        response.request().resourceType() === "font" &&
        response.status() >= 400
      )
        recordFont(response.url(), `HTTP ${response.status()}`);
    });
    const target = page;
    const screenshotOptions = {
      ...deterministicScreenshotOptions(tuple.project),
      ...(tuple.state.screenshotTimeoutMs === undefined
        ? {}
        : { timeout: tuple.state.screenshotTimeoutMs }),
    };
    const explanations =
      tuple.project.checks.explanation === "visible"
        ? new ExplanationCollector(
            target,
            "capture",
            tuple.project.checks.probe.waitMs,
          )
        : undefined;
    const motion = new MotionCollector(
      target,
      tuple.project.checks.motion.selectors,
    );
    const progress = new ProgressCollector(
      target,
      tuple.project.checks.progressWithinMs,
    );
    const filmstrips =
      !tuple.designReference && tuple.project.capture.filmstrips.enabled
        ? new FilmstripCapture(
            {
              ...tuple.project.capture.filmstrips,
              offsetsMs:
                tuple.filmstripRequests?.[0]?.offsetsMs ??
                tuple.project.capture.filmstrips.offsetsMs,
            },
            checksConfigFrom(tuple.project.checks),
            () => motion.evidence(),
            tuple.filmstripRequests?.map((r) => r.identity),
            tuple.filmstripBudget,
          )
        : undefined;
    const timelines = tuple.designReference
      ? undefined
      : new TimelineCollector(target, {
          clock: runtime.monotonicNow,
          motionSelectors: tuple.project.checks.motion.selectors,
          filmstrips,
        });
    let probeTimelines: ActionTimelineArtifact | undefined;
    await timelines?.beginLoad({
      source: "load",
      kind: "navigation",
      name: URL.canParse(tuple.navigationUrl)
        ? new URL(tuple.navigationUrl).pathname
        : (tuple.navigationUrl.split(/[?#]/)[0] ?? ""),
    });
    const createRunner = (collect = false, activePage = target) =>
      steps.length > 0
        ? new WebStepRunner(
            activePage,
            health,
            screenshotOptions,
            collect ? motion : undefined,
            collect ? progress : undefined,
            collect ? explanations : undefined,
            tuple.onActivity,
            tuple.signal,
            collect ? timelines : undefined,
            attemptTimeouts(tuple),
            tuple.project.capture.maxFullPageHeight ?? 16000,
          )
        : undefined;
    const runner = createRunner(true);
    const assertSignedIn = tuple.designReference
      ? undefined
      : signedOutCheck({
          loginUrl: tuple.loginUrl,
          navigationUrl: tuple.navigationUrl,
          currentUrl: () => target.url(),
        });
    let documentResponseUrl: string | undefined;
    /** The primary reach's duration plus settle; seeds the restore estimate. */
    let reachMs: number | undefined;
    const reach = async (
      active: WebStepRunner | undefined,
      activePage = target,
      through = steps,
      pendingPhase?: ReachContext["pendingPhase"],
    ) => {
      if (active !== undefined)
        return active.reach(tuple.navigationUrl, through, {
          ...reachContext(tuple.state),
          // A login redirect fails fast instead of waiting out a step.
          ...(activePage === target ? { afterNavigation: assertSignedIn } : {}),
          ...(pendingPhase === undefined ? {} : { pendingPhase }),
        });
      const response = await navigate(
        activePage,
        tuple.navigationUrl,
        attemptTimeouts(tuple).navigation,
        "domcontentloaded",
      );
      // Only the primary page's navigation describes the tuple's document.
      if (activePage === target) documentResponseUrl = response?.url();
      return response?.status() ?? null;
    };
    /** Replay steps 1..n-1 on a fresh page, as restore replays them all. */
    const reachBefore = async (activePage: Page, stepIndex: number) => {
      const replay = createRunner(false, activePage);
      try {
        await reach(replay, activePage, steps.slice(0, stepIndex - 1));
        await activePage.waitForTimeout(
          tuple.state.settleMs ?? tuple.project.capture.settleMs,
        );
        await replay?.finish();
      } finally {
        await replay?.dispose();
      }
    };
    /** Web steps whose recorded action sent fetch/XHR/document requests. */
    const heldSteps = (): HeldStep[] => {
      const actions = timelines?.evidence().actions ?? [];
      return heldStepIndexes(actions, steps).flatMap((stepIndex) => {
        const action = actions.find(
          (entry) =>
            entry.source === "web-step" && entry.stepIndex === stepIndex,
        );
        const step = steps[stepIndex - 1];
        if (
          action === undefined ||
          step === undefined ||
          !(
            step.action === "click" ||
            step.action === "fill" ||
            step.action === "press" ||
            step.action === "select"
          )
        )
          return [];
        const selector = step.selector;
        return [
          {
            stepIndex,
            replayKey: replayKey(tuple.navigationUrl, steps, stepIndex),
            action: step.action,
            selector,
            sourceAction: action,
            requests: timelines ? replayRequests(action) : [],
            reach: (page: Page) => reachBefore(page, stepIndex),
            perform: (page: Page) =>
              runAction(page, step).then(() => undefined),
            repeat:
              step.action === "click"
                ? (page: Page, timeout: number) =>
                    page
                      .locator(selector)
                      .first()
                      .click({
                        timeout,
                        noWaitAfter: true,
                        ...(step.modifiers === undefined
                          ? {}
                          : { modifiers: step.modifiers }),
                      })
                : step.action === "press"
                  ? (page: Page, timeout: number) =>
                      page
                        .locator(selector)
                        .first()
                        .press(pressKey(step), { timeout, noWaitAfter: true })
                  : undefined,
          },
        ];
      });
    };
    const consoleProvenance = provenance;
    const cspRecorder = csp;
    const result = await collectPageEvidence({
      page,
      stress: tuple.stress,
      signal: tuple.signal,
      onActivity: tuple.onActivity,
      state: tuple.state,
      settleMs: tuple.state.settleMs ?? tuple.project.capture.settleMs,
      animationSettleMs: tuple.project.capture.animationSettleMs,
      statusExpectation: tuple.state.expect.status ?? 200,
      reachStage: "navigation",
      reach: async () => {
        if (tuple.designReference) {
          const status = await navigateDesign(target, tuple.designReference);
          const failed = await runDesignSteps(target, tuple.designSteps ?? [], {
            timeout: attemptTimeouts(tuple).readiness,
            signal: tuple.signal,
            onActivity: tuple.onActivity,
          });
          if (failed !== undefined) records.push(failed);
          return status;
        }
        const begun = clock();
        try {
          return await reach(
            runner,
            target,
            steps,
            pendingPhaseFor(tuple, steps),
          );
        } finally {
          reachMs =
            Math.max(0, clock() - begun) +
            (tuple.state.settleMs ?? tuple.project.capture.settleMs);
        }
      },
      documentUrl: () =>
        tuple.designReference
          ? undefined
          : (runner?.documentUrl ?? documentResponseUrl),
      healthGuard: runner,
      pointerHeld: () => runner?.holdingPointer === true,
      pendingPhases: () => runner?.pendingPhases ?? [],
      pendingScreenshots: () => runner?.pendingScreenshots ?? [],
      assertDestination:
        "path" in tuple.state.expect && tuple.state.expect.path !== undefined
          ? () => {
              const actual = new URL(target.url());
              const expected = tuple.state.expect as { path: string };
              // Discovery normalizes route identities before authentication can
              // reveal the app's canonical trailing-slash convention.
              const routePath = (path: string) =>
                path.replace(/\/+$/, "") || "/";
              if (
                actual.origin !== new URL(tuple.navigationUrl).origin ||
                routePath(actual.pathname) !== routePath(expected.path)
              )
                throw new Error(
                  `State ${tuple.state.id}: expected settled path ${expected.path} on the capture origin, received ${actual.href}. Check missing setup or an unexpected redirect.`,
                );
            }
          : undefined,
      assertSignedIn,
      explanations,
      timelines,
      filmstrips,
      probeTimelines: () => probeTimelines,
      motion: steps.length > 0 ? () => motion.evidence() : undefined,
      progress: steps.some((step) => "longRunning" in step && step.longRunning)
        ? () => progress.evidence()
        : undefined,
      createAxe: runtime.createAxe,
      // Freeze step evidence before replay/probe activity mutates the page.
      collectConsole: async () => {
        const snapshot =
          steps.length > 0 || tuple.probe ? [...records] : records;
        const annotated = consoleProvenance
          ? consoleProvenance.annotate(snapshot, timestamps)
          : snapshot;
        return cspRecorder
          ? await cspRecorder.annotate(annotated, annotate)
          : annotated;
      },
      tokens: tuple.tokens ?? { status: "not-configured" },
      screenshotOptions,
      maxFullPageHeight: tuple.project.capture.maxFullPageHeight,
      reuseScreenshot: tuple.reuseScreenshot,
      reuseScreenshotGeometry: tuple.reuseScreenshotGeometry,
      now: runtime.now,
      monotonicNow: runtime.monotonicNow,
      renderedSurface: !tuple.designReference,
      observe: observeOptionsFor(tuple, linkChecker !== undefined),
      imageFailures: tuple.published
        ? () => [...failedImages].map(([url, reason]) => ({ url, reason }))
        : undefined,
      fontFailures: () =>
        [...failedFonts].map(([url, reason]) => ({ url, reason })),
      devServer:
        tuple.designReference || tuple.project.checks.devServer === "allow"
          ? undefined
          : () => detectDevServer(page as Page),
      designControls:
        tuple.designReference && tuple.designControls
          ? async () => {
              // As observation does later: a wrapper's marker is its control's.
              if (tuple.designReference?.markers)
                await (page as Page).evaluate(unwrapComponentMarkers);
              return (page as Page).evaluate(collectDesignControls, undefined);
            }
          : undefined,
      textSettings:
        tuple.designReference || tuple.stress !== undefined
          ? undefined
          : textSettingsPass({
              page: page as Page,
              settings: textSettingsFor(tuple.project, tuple.viewport),
              project: tuple.project,
              state: tuple.state,
              tokens: tuple.tokens ?? { status: "not-configured" },
              observe: observeOptionsFor(tuple, false),
              screenshotOptions,
              signal: tuple.signal,
            }),
      nativeScrollbars:
        !tuple.designReference && tuple.project.checks.nativeScrollbar.enabled
          ? () =>
              measureNativeScrollbars(
                page as Page,
                scrollbars as ScrollbarController,
              )
          : undefined,
      automationReads:
        automation === undefined
          ? undefined
          : () => (automation as AutomationReadRecorder).collect(page as Page),
      checkLinks:
        linkChecker === undefined
          ? undefined
          : (records) => linkChecker().check(records),
      focusSweep: tuple.probe
        ? async () => {
            probeStartedAt ??= clock();
            if (safety) {
              const origin = new URL(target.url()).origin;
              if (!safety.origins.includes(origin)) safety.origins.push(origin);
            }
            const readonly = (route: Route) => {
              const request = route.request();
              if (safety && crossOriginNavigation(safety, request)) {
                safety.blocked.crossOriginNavigation += 1;
                recordProbeRequest(safety, request, false);
                return route.abort("blockedbyclient").catch(() => undefined);
              }
              const allowed = probeRequestAllowed(
                request,
                safety ? "third-party" : "app",
              );
              if (safety) recordProbeRequest(safety, request, allowed);
              return allowed
                ? route.fallback()
                : route.abort("blockedbyclient").catch(() => undefined);
            };
            let unprotect: (() => Promise<void>) | undefined;
            await context.route("**/*", readonly);
            try {
              await target.route("**/*", readonly);
              if (safety) unprotect = await protectProbeFocus(target, safety);
              const checks = tuple.project.checks;
              const swept = await sweepFocusVisible(target, {
                maxStops: checks.probe.maxControls,
                ignore: [...checks.focusVisible.ignore, ...checks.probe.skip],
                keyboardTrap: {
                  enabled: checks.keyboardTrap.enabled,
                  ignore: [...checks.keyboardTrap.ignore, ...checks.probe.skip],
                },
                focusObscured: {
                  enabled: checks.focusObscured.enabled,
                  ignore: [
                    ...checks.focusObscured.ignore,
                    ...checks.probe.skip,
                  ],
                },
                // A page budget keeps at least two thirds for the clicks.
                budgetMs:
                  tuple.probePageBudgetMs === undefined
                    ? tuple.project.checks.probe.stateTimeoutMs
                    : Math.min(
                        tuple.project.checks.probe.stateTimeoutMs,
                        Math.max(1, Math.floor(tuple.probePageBudgetMs / 3)),
                      ),
                monotonicNow: runtime.monotonicNow,
              });
              // The keyboard trap's Escape test closed or changed something:
              // reach the state again so the probe sees the captured page.
              if (swept.pageChanged) {
                const replay = createRunner(false, target);
                try {
                  await reach(replay, target);
                  await target.waitForTimeout(
                    tuple.state.settleMs ?? tuple.project.capture.settleMs,
                  );
                  await replay?.finish();
                } finally {
                  await replay?.dispose();
                }
              }
              return swept;
            } finally {
              await unprotect?.();
              await target.unroute("**/*", readonly).catch(() => undefined);
              await context.unroute("**/*", readonly).catch(() => undefined);
            }
          }
        : undefined,
      probe: tuple.probe
        ? () => {
            const settings = tuple.project.checks.probe;
            const target = page as Page;
            probeStartedAt ??= clock();
            const stateTimeoutMs =
              tuple.probePageBudgetMs === undefined
                ? settings.stateTimeoutMs
                : Math.max(
                    1,
                    tuple.probePageBudgetMs - (clock() - probeStartedAt),
                  );
            return probeControls({
              page: target,
              filmstrips,
              requestedActions: tuple.filmstripRequests?.map((r) => r.identity),
              enumerateOnly: tuple.enumerateProbe,
              commandPalette: settings.commandPalette,
              flowBudget: tuple.probeBudget,
              unbounded: tuple.probeUnbounded,
              region: tuple.probeRegion,
              signal: tuple.signal,
              onActivity: tuple.onActivity,
              onProbeProgress: tuple.onProbeProgress,
              controlTimeoutMs: settings.controlTimeoutMs,
              measureSlowdown: (probed) =>
                measureProbeSlowdown(probed, { signal: tuple.signal }),
              stateTimeoutMs,
              reachMs,
              monotonicNow: runtime.monotonicNow,
              replacePage: () => context.newPage(),
              preparePage: async (activePage) => {
                const controller =
                  activePage === target
                    ? (scrollbars as ScrollbarController)
                    : await ScrollbarController.create(activePage);
                return controller.probe();
              },
              skip: settings.skip,
              respectControlIntent: settings.respectControlIntent,
              maxControls: settings.maxControls,
              waitMs: settings.waitMs,
              ...(tuple.enumerateProbe || tuple.designReference
                ? {}
                : revealedProbeOptions(
                    settings,
                    revealedObserver({
                      tokens: tuple.tokens ?? { status: "not-configured" },
                      masks: tuple.state.mask,
                      legibility: revealedLegibilityOptions(
                        tuple.project.checks,
                      ),
                      marks: [
                        ...checkMarks(tuple.project.checks),
                        ...briefMarks(tuple.briefSelectors),
                        ...emptyOkMarks(tuple.state.intentionallyEmpty),
                        ...hiddenOkMarks(tuple.state),
                        ...jumpOkMarks(tuple.state.intendedChanges),
                      ],
                    }),
                  )),
              ...(tuple.enumerateProbe || tuple.designReference
                ? {}
                : dismissalProbeOptions(settings, tuple.explicitDismiss)),
              motionSelectors: tuple.project.checks.motion.selectors,
              motionMinExtentPx: tuple.project.checks.motion.minExtentPx,
              reducedMotion: tuple.project.capture.reducedMotion,
              onTimelines: (recorded) => {
                probeTimelines = recorded;
              },
              failureReplay:
                tuple.enumerateProbe || tuple.designReference
                  ? undefined
                  : {
                      ...tuple.project.checks.failure,
                      completed: tuple.failureReplays ?? [],
                    },
              heldReplay:
                tuple.enumerateProbe || tuple.designReference
                  ? undefined
                  : {
                      delayMs: tuple.project.checks.loading.delayMs,
                      withinMs: tuple.project.checks.progressWithinMs,
                      steps: heldSteps(),
                    },
              explanation: tuple.project.checks.explanation,
              collections: tuple.project.checks.collections.map(
                ({ selector }) => selector,
              ),
              ledger: tuple.probeLedger,
              replayLedger: tuple.replayLedger,
              ...(safety === undefined
                ? {}
                : {
                    safety: { policy: "third-party" as const, ledger: safety },
                  }),
              stateId: tuple.state.id,
              ledgerPartition: `${tuple.viewport.name}\0${tuple.colorScheme ?? tuple.project.capture.colorScheme}`,
              restore: async (activePage) => {
                const replay = createRunner(false, activePage);
                try {
                  await reach(replay, activePage);
                  await activePage.waitForTimeout(
                    tuple.state.settleMs ?? tuple.project.capture.settleMs,
                  );
                  await replay?.finish();
                } finally {
                  await replay?.dispose();
                }
              },
            });
          }
        : undefined,
    });
    return consoleProvenance ? { ...result, consoleProvenance: true } : result;
  } finally {
    await closeWithin(() => page?.close());
    await scrollbars?.dispose();
    await provenance?.dispose();
    await csp?.dispose();
  }
}

/**
 * Page and context teardown can wait forever on a page the probe left
 * mid-navigation or behind native UI; capture must move on regardless.
 */
const CLOSE_TIMEOUT_MS = 10_000;
async function closeWithin(
  close: () => Promise<unknown> | undefined,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.resolve(close()).catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/** A state `idiom init --from-playwright` proposed: reached by its test. */
function isPlaywrightSourced(tuple: BrowserTuple): boolean {
  return "source" in tuple.state && tuple.state.source !== undefined;
}

export function createBrowserLauncher(
  overrides: Partial<BrowserRuntime> = {},
): BrowserLauncher {
  return async (options): Promise<BrowserSession> => {
    options?.signal?.throwIfAborted();
    const runtime: BrowserRuntime = {
      launch: overrides.launch ?? (() => chromium.launch(captureLaunchOptions)),
      createAxe:
        overrides.createAxe ??
        ((page) => new AxeBuilder({ page }) as { analyze(): Promise<unknown> }),
      now: overrides.now ?? (() => new Date()),
      monotonicNow: overrides.monotonicNow,
      contextOptions: overrides.contextOptions,
      prepareContext: overrides.prepareContext,
      createLinkRequester: overrides.createLinkRequester,
    };
    const install = overrides.browserInstall;
    const selfInstall =
      install !== false &&
      (overrides.launch === undefined || install !== undefined);
    const browser = selfInstall
      ? await launchWithBrowserInstall(
          runtime.launch,
          {
            ...install,
            notify: install?.notify ?? options?.onNotice ?? writeStderrLine,
          },
          options?.signal,
        )
      : await runtime.launch();
    if (options?.signal?.aborted) {
      void browser.close().catch(() => undefined);
      options.signal.throwIfAborted();
    }
    const abort = () => {
      void browser.close().catch(() => undefined);
    };
    options?.signal?.addEventListener("abort", abort, { once: true });
    const filmstripBudgets = new Map<string, FilmstripBudget>();
    const playwrightListings = new Map<string, Promise<TestListing>>();
    let sourceCapture: SourceCapturer | undefined;
    let links: LinkChecker | undefined;
    const linkCheckerFor = (tuple: BrowserTuple) => {
      const settings = tuple.project.checks.links;
      if (!settings.enabled) return undefined;
      return () => {
        links ??= createLinkChecker({
          external: settings.external,
          timeoutMs: settings.timeoutMs,
          budgetMs: settings.budgetMs,
          concurrency: settings.concurrency,
          ignore: settings.ignore,
          monotonicNow: runtime.monotonicNow,
          request:
            runtime.createLinkRequester ??
            (() => playwrightRequest.newContext({ ignoreHTTPSErrors: false })),
        });
        return links;
      };
    };
    // Script scans are cached per browser session, by URL and validators.
    const automationScans = new Map<string, Promise<ScanHit[]>>();
    // The browser's own user agent with the headless token removed, resolved once.
    let personUserAgent: Promise<string | undefined> | undefined;
    const maskedUserAgent = () => {
      personUserAgent ??= (async () => {
        const probe = await browser.newContext();
        try {
          const page = await probe.newPage();
          const agent = await page.evaluate(() => navigator.userAgent);
          return agent.replace(/HeadlessChrome\//g, "Chrome/");
        } catch {
          return undefined;
        } finally {
          await probe.close().catch(() => undefined);
        }
      })();
      return personUserAgent;
    };
    const newContext = async (tuple: BrowserTuple) => {
      tuple.signal?.throwIfAborted();
      const sniffing = automationSniffing(tuple);
      // An explicit hideWebdriver wins; unset, it follows the check.
      const explicit =
        tuple.hideWebdriver ?? tuple.project.capture.hideWebdriver;
      const mask = explicit ?? (sniffing ? true : undefined);
      const userAgent =
        sniffing && runtime.contextOptions?.userAgent === undefined
          ? await maskedUserAgent()
          : undefined;
      const context = await browser.newContext({
        ...runtime.contextOptions,
        ...(userAgent === undefined ? {} : { userAgent }),
        ...deterministicContextOptions(
          tuple.project,
          tuple.viewport,
          tuple.colorScheme ?? tuple.project.capture.colorScheme,
        ),
        // Playwright reads the file itself; Idiom never opens it.
        ...(tuple.storageState === undefined
          ? {}
          : { storageState: tuple.storageState }),
      });
      try {
        await runtime.prepareContext?.(context, tuple);
      } catch (error) {
        await context.close().catch(() => undefined);
        throw error;
      }
      if (tuple.signal?.aborted) {
        void context.close().catch(() => undefined);
        tuple.signal.throwIfAborted();
      }
      const fail = async (error: unknown) => {
        await context.close().catch(() => undefined);
        throw error;
      };
      // A service worker's fetches bypass context routing. Playwright's own
      // `serviceWorkers: "block"` reads navigator.serviceWorker in every frame,
      // which throws (as an uncaught page error) in sandboxed frames.
      if (tuple.probe)
        await context.addInitScript(blockServiceWorkers).catch(fail);
      if (sniffing) {
        await context
          .addInitScript(installWebdriverGuard, {
            binding: AUTOMATION_READ_BINDING,
            value: mask === true ? false : undefined,
            maxCalls: automationReadLimits.maxCalls,
          })
          .catch(fail);
        if (userAgent !== undefined)
          await context.addInitScript(maskHeadlessBrand).catch(fail);
      } else if (mask === true)
        await context.addInitScript(hideWebdriver).catch(fail);
      const attribute = tuple.project.capture.colorSchemeAttribute;
      if (attribute !== undefined) {
        await context
          .addInitScript(
            ({ name, value }: { name: string; value: string }) => {
              // Opaque-origin frames (sandboxed srcdoc) block the observer's
              // callbacks and log the block as a console error.
              if (window !== window.top && self.origin === "null") return;
              const apply = () => {
                const root = document.documentElement;
                if (root === null) return false;
                root.setAttribute(name, value);
                return true;
              };
              if (!apply()) {
                const observer = new MutationObserver((_, active) => {
                  if (apply()) active.disconnect();
                });
                observer.observe(document, {
                  childList: true,
                  subtree: true,
                });
              }
            },
            {
              name: attribute,
              value: tuple.colorScheme ?? tuple.project.capture.colorScheme,
            },
          )
          .catch(fail);
      }
      // The `rtl` stress profile without a fixture hook: the document is
      // right-to-left before the app's scripts run, so load and layout-shift
      // evidence are the page's own.
      if (tuple.stress?.profile === "rtl" && tuple.stress.injection === "dom") {
        await context
          .addInitScript(() => {
            if (window !== window.top && self.origin === "null") return;
            const apply = () => {
              const root = document.documentElement;
              if (root === null) return false;
              root.setAttribute("dir", "rtl");
              return true;
            };
            if (!apply()) {
              const observer = new MutationObserver((_, active) => {
                if (apply()) active.disconnect();
              });
              observer.observe(document, { childList: true, subtree: true });
            }
          })
          .catch(fail);
      }
      // Before the app's scripts, so a click's requests are attributed even
      // through a fetch reference the app captured at load.
      if (tuple.probe)
        await context
          .addInitScript(recordClickRequests)
          .catch(async (error: unknown) => {
            await context.close().catch(() => undefined);
            throw error;
          });
      return context;
    };
    return {
      version: browser.version(),
      planProbes: true,
      async capture(tuple) {
        if (isPlaywrightSourced(tuple)) {
          if (options?.projectDirectory === undefined)
            return {
              ok: false,
              stage: "navigation",
              message:
                "a Playwright-sourced state needs its project directory to run its test",
              console: [],
              mismatches: [],
              startedAt: runtime.now().toISOString(),
              endedAt: runtime.now().toISOString(),
            };
          sourceCapture ??= createSourceCapture({
            projectDirectory: options.projectDirectory,
            listings: playwrightListings,
            now: runtime.now,
          });
          return sourceCapture.capture(tuple);
        }
        const startedAt = runtime.now().toISOString();
        let context: BrowserContext | undefined;
        try {
          tuple.signal?.throwIfAborted();
          context = await newContext(tuple);
          const lane = `${tuple.viewport.name}\0${tuple.colorScheme ?? tuple.project.capture.colorScheme}`;
          let filmstripBudget = filmstripBudgets.get(lane);
          if (!filmstripBudget) {
            filmstripBudget = new FilmstripBudget();
            filmstripBudgets.set(lane, filmstripBudget);
          }
          return await captureInContext(
            context,
            { ...tuple, filmstripBudget },
            runtime,
            linkCheckerFor(tuple),
            automationScans,
          );
        } catch (error) {
          return {
            ok: false,
            stage: error instanceof SignedOutError ? "errored" : "navigation",
            message: errorMessage(error),
            console: [],
            mismatches: [],
            startedAt,
            endedAt: runtime.now().toISOString(),
          };
        } finally {
          await closeWithin(() => context?.close());
        }
      },
      async measure(tuple, selectors) {
        if (isPlaywrightSourced(tuple)) return undefined;
        let context: BrowserContext | undefined;
        let runner: WebStepRunner | undefined;
        try {
          tuple.signal?.throwIfAborted();
          context = await newContext(tuple);
          const page = await context.newPage();
          await ScrollbarController.create(page);
          const steps = "health" in tuple.state ? tuple.state.steps : [];
          const health = tuple.health ?? {
            allow:
              "health" in tuple.state
                ? tuple.state.health.allow
                : { urls: [], console: [] },
          };
          if (steps.length > 0) {
            runner = new WebStepRunner(
              page,
              health,
              deterministicScreenshotOptions(tuple.project),
              undefined,
              undefined,
              undefined,
              tuple.onActivity,
              tuple.signal,
            );
            await runner.reach(
              tuple.navigationUrl,
              steps,
              reachContext(tuple.state),
            );
          } else {
            await navigate(
              page,
              tuple.navigationUrl,
              attemptTimeouts(tuple).navigation,
            );
          }
          await page.waitForTimeout(
            tuple.state.settleMs ?? tuple.project.capture.settleMs,
          );
          if (tuple.state.focus !== undefined) {
            const target = page.locator(tuple.state.focus).first();
            if ((await target.count()) === 0) return undefined;
            await target.focus();
            await page.waitForTimeout(50);
          }
          await runner?.checkpoint();
          const rects = await page.evaluate((list: string[]) => {
            const round = (value: number) => Math.round(value * 100) / 100;
            return list.map((selector) =>
              Array.from(document.querySelectorAll(selector), (element) => {
                const rect = element.getBoundingClientRect();
                return [rect.x, rect.y, rect.width, rect.height]
                  .map(round)
                  .join(",");
              }),
            );
          }, selectors);
          return JSON.stringify(rects);
        } catch {
          tuple.signal?.throwIfAborted();
          // An unmeasurable combination is captured and judged on its own.
          return undefined;
        } finally {
          await runner?.dispose().catch(() => undefined);
          await context?.close().catch(() => undefined);
        }
      },
      async close() {
        options?.signal?.removeEventListener("abort", abort);
        await links?.dispose();
        await sourceCapture?.close();
        await browser.close();
      },
    };
  };
}

/**
 * Capture a page the caller already holds (a Playwright test's page), without
 * opening, navigating or closing it. The evidence is the same as a flow
 * capture's minus everything that needs a navigation: no init scripts, no
 * request routing, no probe. Console, page-error and font-failure listeners
 * are attached for this call only, so they see only what happens while the
 * page is judged, not what happened earlier in the test.
 *
 * The colour scheme is emulated for the call, then set back to the scheme
 * the page matched before (from the context or the test's own emulateMedia).
 * `emulateMedia({ colorScheme: null })` would not do that: it drops emulation,
 * so the page would follow the host preference instead.
 */
export async function captureLivePage(options: {
  page: Page;
  project: Project;
  state: FlowState;
  colorScheme: ColorScheme;
  tokens?: BrowserTuple["tokens"];
  designComponents?: BrowserTuple["designComponents"];
  now?: (() => Date) | undefined;
  createAxe?: BrowserRuntime["createAxe"] | undefined;
}): Promise<TupleResult> {
  const { page, project, state } = options;
  const records: ConsoleRecord[] = [];
  const timestamps = new Map<ConsoleRecord, number>();
  const failedFonts = new Map<string, string>();
  const recordFont = (url: string, reason: string) => {
    if (!url.startsWith("data:") && !failedFonts.has(url))
      failedFonts.set(url, reason);
  };
  const onConsole = (message: import("playwright").ConsoleMessage) => {
    const location = message.location();
    const record: ConsoleRecord = {
      type: message.type(),
      text: message.text(),
      location: {
        url: location.url,
        lineNumber: location.lineNumber,
        columnNumber: location.columnNumber,
      },
    };
    records.push(record);
    timestamps.set(record, message.timestamp());
  };
  const onPageError = (error: Error) => {
    records.push({ type: "pageerror", text: error.message });
  };
  const onRequestFailed = (request: import("playwright").Request) => {
    if (request.resourceType() === "font")
      recordFont(
        request.url(),
        request.failure()?.errorText ?? "request failed",
      );
  };
  const onResponse = (response: Response) => {
    if (
      response.request().resourceType() === "font" &&
      response.status() >= 400
    )
      recordFont(response.url(), `HTTP ${response.status()}`);
  };
  const attribute = project.capture.colorSchemeAttribute;
  let priorAttribute: string | null | undefined;
  let priorScheme: "light" | "dark" | "no-preference" | undefined;
  let scrollbars: ScrollbarController | undefined;
  let provenance: ConsoleProvenance | undefined;
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("requestfailed", onRequestFailed);
  page.on("response", onResponse);
  try {
    priorScheme = await page.evaluate(() =>
      matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : matchMedia("(prefers-color-scheme: light)").matches
          ? "light"
          : "no-preference",
    );
    await page.emulateMedia({ colorScheme: options.colorScheme });
    if (attribute !== undefined)
      priorAttribute = await page.evaluate(
        ({ name, value }: { name: string; value: string }) => {
          const root = document.documentElement;
          const prior = root.getAttribute(name);
          root.setAttribute(name, value);
          return prior;
        },
        { name: attribute, value: options.colorScheme },
      );
    // Both need CDP, so a test on Firefox or WebKit is judged without them.
    scrollbars = await ScrollbarController.create(page).catch(() => undefined);
    provenance = await ConsoleProvenance.create(page).catch(() => undefined);
    const consoleProvenance = provenance;
    const controller = scrollbars;
    const result = await collectPageEvidence({
      page,
      state,
      settleMs: state.settleMs ?? project.capture.settleMs,
      animationSettleMs: project.capture.animationSettleMs,
      // The page is already where the test put it: nothing to reach, and no
      // document response to hold to a status.
      reachStage: "state",
      reach: async () => null,
      createAxe:
        options.createAxe ??
        ((target) =>
          new AxeBuilder({ page: target }) as { analyze(): Promise<unknown> }),
      collectConsole: async () =>
        consoleProvenance
          ? consoleProvenance.annotate([...records], timestamps)
          : [...records],
      tokens: options.tokens ?? { status: "not-configured" },
      screenshotOptions: {
        ...deterministicScreenshotOptions(project),
        ...(state.screenshotTimeoutMs === undefined
          ? {}
          : { timeout: state.screenshotTimeoutMs }),
      },
      maxFullPageHeight: project.capture.maxFullPageHeight,
      now: options.now ?? (() => new Date()),
      renderedSurface: true,
      observe: observeOptionsFor(
        {
          state,
          project,
          designComponents: options.designComponents,
        },
        false,
      ),
      fontFailures: () =>
        [...failedFonts].map(([url, reason]) => ({ url, reason })),
      devServer:
        project.checks.devServer === "allow"
          ? undefined
          : () => detectDevServer(page),
      // A test's page has no declared viewport: only passes set to `true`.
      textSettings: textSettingsPass({
        page,
        settings: explicitTextSettings(project),
        project,
        state,
        tokens: options.tokens ?? { status: "not-configured" },
        observe: observeOptionsFor(
          { state, project, designComponents: options.designComponents },
          false,
        ),
        screenshotOptions: {
          ...deterministicScreenshotOptions(project),
          ...(state.screenshotTimeoutMs === undefined
            ? {}
            : { timeout: state.screenshotTimeoutMs }),
        },
      }),
      nativeScrollbars:
        project.checks.nativeScrollbar.enabled && controller !== undefined
          ? () => measureNativeScrollbars(page, controller)
          : undefined,
    });
    return consoleProvenance ? { ...result, consoleProvenance: true } : result;
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    page.off("requestfailed", onRequestFailed);
    page.off("response", onResponse);
    await scrollbars?.dispose();
    await provenance?.dispose();
    if (attribute !== undefined && priorAttribute !== undefined)
      await page
        .evaluate(
          ({ name, value }: { name: string; value: string | null }) => {
            const root = document.documentElement;
            if (value === null) root.removeAttribute(name);
            else root.setAttribute(name, value);
          },
          { name: attribute, value: priorAttribute },
        )
        .catch(() => undefined);
    if (priorScheme !== undefined)
      await page
        .emulateMedia({ colorScheme: priorScheme })
        .catch(() => undefined);
  }
}
