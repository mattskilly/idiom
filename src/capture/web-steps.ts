import { type FileHandle, open } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  type ConsoleMessage,
  errors,
  type Page,
  type Request,
  type Response,
} from "playwright";
import {
  type ObservationArtifactV2,
  PENDING_MAX_PHASES,
  type PendingPhase,
  type PendingStepAction,
  type ScreenshotGeometry,
} from "../checks/types.js";
import { targetVisibility } from "../checks/visibility-dom.js";
import {
  type FillValue,
  holdsPointer,
  isReadinessStep,
  projectLogPathSchema,
  type ReachedFrom,
  stateChainLabel,
  type WebHealth,
  type WebHealthAllow,
  type WebStep,
} from "../schemas/flow.js";
import { BodyWatch } from "./body-watch.js";
import type { ExplanationCollector } from "./explanations.js";
import type { MotionCollector } from "./motion.js";
import type { ProgressCollector } from "./progress.js";
import { holdRequests, type RequestHold, sameSite } from "./request-hold.js";
import { ignoredRequest } from "./request-policy.js";
import { type CapturedScreenshot, captureScreenshot } from "./screenshot.js";
import type { TimelineCollector } from "./timeline.js";
import {
  navigate,
  TupleTimeoutError,
  withTimeoutDiagnostic,
} from "./timeouts.js";
import type {
  AttemptTimeouts,
  ConsoleRecord,
  PendingScreenshot,
} from "./types.js";

export type ResolvedWebHealth = {
  allow: WebHealthAllow;
  serverLog?: string | undefined;
  serverErrorPatterns?: string[] | undefined;
};

export function resolveWebHealth(
  projectDirectory: string,
  flow: WebHealth,
  state: { allow: WebHealthAllow },
): ResolvedWebHealth {
  let serverLog: string | undefined;
  if (flow.serverLog !== undefined) {
    const path = projectLogPathSchema.parse(flow.serverLog);
    serverLog = resolve(projectDirectory, path.replaceAll("\\", "/"));
    const within = relative(resolve(projectDirectory), serverLog);
    if (within === ".." || within.startsWith("../") || isAbsolute(within)) {
      throw new Error("serverLog must remain inside the project");
    }
  }
  return {
    allow: {
      urls: [...flow.allow.urls, ...state.allow.urls],
      console: [...flow.allow.console, ...state.allow.console],
    },
    serverLog,
    serverErrorPatterns: flow.serverErrorPatterns,
  };
}

export function consoleIsAllowed(
  record: ConsoleRecord,
  health: ResolvedWebHealth,
): boolean {
  return (
    health.allow.console.some((source) =>
      new RegExp(source).test(record.text),
    ) ||
    (record.location !== undefined &&
      health.allow.urls.some((source) =>
        new RegExp(source).test(record.location?.url ?? ""),
      ))
  );
}

/** The collector recognizes this error without losing the original navigation status. */
export class WebStepFailure extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly screenshot: Buffer | undefined,
    readonly cause?: unknown,
    readonly screenshotGeometry?: CapturedScreenshot["geometry"] | undefined,
  ) {
    super(message, { cause });
  }
}

type Owner = {
  index: number;
  action: WebStep["action"];
  /** `of "<state>" reaching <chain>` for steps of a state declared with `from`. */
  label?: string;
};

/** Which state a reached tuple belongs to, for naming failed chained steps. */
export type ReachContext = {
  state: string;
  reachedFrom?: ReachedFrom | undefined;
  /** Runs after navigation, before the first step (the signed-out check). */
  afterNavigation?: (() => void) | undefined;
  /**
   * Observe the state's pending phases: for each listed step, observe the
   * quiet page just before it (the phase's rest baseline), hold the
   * same-site fetch/XHR requests it sends, observe once the page is otherwise
   * quiet, screenshot, then release them.
   */
  pendingPhase?:
    | {
        /** 1-based indexes into the steps passed to `reach`, in order. */
        steps: number[];
        /** The state's submit step: always held, whatever the cap. */
        primary?: number | undefined;
        observe(
          page: Page,
          signal: AbortSignal,
        ): Promise<ObservationArtifactV2 | undefined>;
        /** Deadline for `observe`; defaults to `pendingObserveMs(elements)`. */
        observeMs?: number | undefined;
        /**
         * Also screenshot each rest page (`pending-<n>-rest.png`): the
         * phase's before-evidence, the page its boxes were measured on.
         */
        restScreenshot?: boolean | undefined;
      }
    | undefined;
};

export { PENDING_MAX_PHASES };
/** Non-primary phases per state: earlier steps stop being held past this. */
export const PENDING_MAX_EXTRA_PHASES = PENDING_MAX_PHASES - 1;
/** Base allowance for a pending-phase observation. */
export const PENDING_OBSERVE_MS = 5000;
/** Ceiling of the scaled allowance. */
export const PENDING_OBSERVE_MAX_MS = 20000;
/** How long a cancelled observation may take to stop. */
export const PENDING_CANCEL_GRACE_MS = 1000;
/** Deadline for the pending-phase screenshot. */
export const PENDING_SCREENSHOT_MS = 5000;
/** The observe allowance for a page of `elements` elements: 5 s + 1 ms each, at most 20 s. */
export function pendingObserveMs(elements: number): number {
  return Math.min(
    PENDING_OBSERVE_MAX_MS,
    PENDING_OBSERVE_MS + Math.max(0, Math.round(elements)),
  );
}
export const PENDING_UNSETTLED = (ms: number) =>
  `page did not settle within ${ms} ms while its request was held`;
export const PENDING_OBSERVE_TIMEOUT = (
  ms: number,
  elements: number,
  cancelled = true,
) =>
  `pending-phase observation did not finish within ${ms} ms (allowance for a page of ${elements} elements); ${cancelled ? "cancelled before its request was released" : `could not be cancelled within ${PENDING_CANCEL_GRACE_MS} ms`}`;
export const PENDING_OBSERVE_FAILED = (message: string) =>
  `pending-phase observation failed: ${message}`;
export const PENDING_CANCEL_UNCONFIRMED = `pending-phase observation could not be stopped within ${PENDING_CANCEL_GRACE_MS} ms; the step fails rather than report a page a pending termination may have broken`;
export const PENDING_REST_UNSETTLED = (ms: number) =>
  `page did not settle within ${ms} ms before the step`;

/**
 * The steps whose pending phases a state is observed in: every click, key
 * press, fill and select the state itself declares (not one inherited from a
 * `from` source) that is not long-running (the progress watch owns its
 * timings). 1-based. `primary` is the last own click or key press, the
 * state's submit, unless that step is long-running.
 */
export function pendingSteps(
  steps: readonly WebStep[],
  state: string,
  reachedFrom?: ReachedFrom | undefined,
): { indexes: number[]; primary: number | undefined } {
  const indexes: number[] = [];
  let primary: number | undefined;
  let submitSeen = false;
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (step === undefined) continue;
    const owner =
      reachedFrom === undefined ? state : reachedFrom.stepStates[index];
    if (owner !== state) continue;
    if (!pendingActions.has(step.action)) continue;
    const longRunning = "longRunning" in step && step.longRunning === true;
    if ((step.action === "click" || step.action === "press") && !submitSeen) {
      submitSeen = true;
      if (!longRunning) primary = index + 1;
    }
    if (!longRunning) indexes.unshift(index + 1);
  }
  return { indexes, primary };
}

const pendingActions = new Set<WebStep["action"]>([
  "click",
  "press",
  "fill",
  "select",
]);

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split(/[?#]/)[0] ?? "";
  }
}
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A pending phase's screenshot file in the tuple directory. */
export function pendingScreenshotName(stepIndex: number): string {
  return `pending-${stepIndex}.png`;
}

/** A pending phase's rest screenshot file in the tuple directory. */
export function pendingRestScreenshotName(stepIndex: number): string {
  return `pending-${stepIndex}-rest.png`;
}

/** The tuple-directory file of a pending or rest screenshot. */
export function pendingShotFile(shot: {
  stepIndex: number;
  kind?: "rest" | undefined;
}): string {
  return shot.kind === "rest"
    ? pendingRestScreenshotName(shot.stepIndex)
    : pendingScreenshotName(shot.stepIndex);
}

/** The page just before a held step, or why it was not observed. */
type RestOutcome =
  | {
      rest: ObservationArtifactV2;
      /** The rest screenshot's bytes, when one was asked for and taken. */
      restShot?: Buffer | undefined;
      restScreenshotReason?: string | undefined;
    }
  | { restReason: string };

/** `promise`'s value, or undefined when it rejects or `ms` passes first. */
async function bounded<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.catch(() => undefined),
      new Promise<undefined>((done) => {
        timer = setTimeout(() => done(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A continuous byte cursor; each read opens/closes its handle, including on errors. */
class ServerLogCursor {
  private identity: string | undefined;
  private offset = 0;
  private decoder = new StringDecoder("utf8");
  private fragment = "";
  private exists = false;

  constructor(
    private path: string,
    private patterns: RegExp[],
  ) {}

  async read(snapshot = false): Promise<{ activity: boolean; error?: string }> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(this.path, "r");
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error("not a regular file");
      const identity = `${stat.dev}:${stat.ino}`;
      this.exists = true;
      if (snapshot) {
        this.identity = identity;
        this.offset = stat.size;
        return { activity: false };
      }
      if (identity !== this.identity || stat.size < this.offset) {
        this.identity = identity;
        this.offset = 0;
        this.decoder = new StringDecoder("utf8");
        this.fragment = "";
      }
      const size = stat.size - this.offset;
      if (size === 0) return { activity: false };
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, this.offset);
      this.offset += bytesRead;
      this.fragment += this.decoder.write(buffer.subarray(0, bytesRead));
      const lines = this.fragment.split(/\r?\n/);
      this.fragment = lines.pop() ?? "";
      // Keep incomplete lines until the next read: chunk boundaries must not
      // turn a prefix such as "ERROR" in "ERRORS=0" into a whole-word match.
      const error = lines.find((line) =>
        this.patterns.some((pattern) => pattern.test(line)),
      );
      return {
        activity: bytesRead > 0,
        ...(error === undefined ? {} : { error }),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.exists = false;
        return { activity: false };
      }
      throw new Error(`server log ${this.path}: ${messageOf(error)}`);
    } finally {
      await handle?.close();
    }
  }

  unfinishedError(): string | undefined {
    return this.patterns.some((pattern) => pattern.test(this.fragment))
      ? this.fragment
      : undefined;
  }

  assertExists() {
    if (!this.exists) throw new Error(`server log ${this.path} is missing`);
  }
}

export { RESPONDED_BODY_IDLE_MS } from "./body-watch.js";

export interface StepHealthGuard {
  checkpoint(): Promise<void>;
  finish(): Promise<void>;
  dispose(): Promise<void>;
}

/** Installed before navigation; owns events only once the first declared action begins. */
export class WebStepRunner implements StepHealthGuard {
  private owner: Owner | undefined;
  private motionWindow:
    | Awaited<ReturnType<MotionCollector["start"]>>
    | undefined;
  private requests = new Map<Request, Owner>();
  private pending = new Set<Request>();
  /** Owned requests whose response has arrived. */
  private responded = new Set<Request>();
  /** Responded requests the drain has already accepted as settled. */
  private released = new Set<Request>();
  private bodyWatch: BodyWatch | undefined;
  private bodyWatchStarted = false;
  private diagnostic:
    | { owner: Owner; message: string; cause?: unknown }
    | undefined;
  private failureScreenshot: Promise<Buffer | undefined> | undefined;
  private failureGeometry: CapturedScreenshot["geometry"] | undefined;
  private lastActivity = performance.now();
  private log: ServerLogCursor | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private poll: Promise<void> | undefined;
  private disposed = false;
  private status: number | null = null;
  private responseUrl: string | undefined;
  private logReads: Promise<void> = Promise.resolve();
  private signalFailure!: () => void;
  private failureSignal = new Promise<void>((accept) => {
    this.signalFailure = accept;
  });
  private urls: RegExp[];
  private pointerHeld = false;
  private hold: RequestHold | undefined;
  private pendingRecords: PendingPhase[] = [];
  private pendingShots: PendingScreenshot[] = [];

  constructor(
    private page: Page,
    private health: ResolvedWebHealth,
    private screenshotOptions: Parameters<Page["screenshot"]>[0],
    private motion?: MotionCollector,
    private progress?: ProgressCollector,
    private explanations?: ExplanationCollector,
    private onActivity?: ((step: string) => void) | undefined,
    private signal?: AbortSignal | undefined,
    private timelines?: TimelineCollector | undefined,
    private timeouts: AttemptTimeouts = {
      navigation: 30000,
      readiness: 10000,
      quiet: 5000,
    },
    private maxFullPageHeight = 16000,
  ) {
    this.urls = health.allow.urls.map((source) => new RegExp(source));
    if (health.serverLog !== undefined) {
      this.log = new ServerLogCursor(
        health.serverLog,
        health.serverErrorPatterns?.map((source) => new RegExp(source)) ?? [
          /\b(?:ERROR|FATAL)\b/i,
          /uncaught[\s_-]*(?:exception|error)/i,
        ],
      );
    }
    page.on("request", this.onRequest);
    page.on("response", this.onResponse);
    page.on("requestfinished", this.onFinished);
    page.on("requestfailed", this.onFinished);
    page.on("console", this.onConsole);
    page.on("pageerror", this.onPageError);
  }

  private activity = () => {
    this.lastActivity = performance.now();
  };
  private allowedUrl = (url: string) =>
    this.urls.some((pattern) => pattern.test(url));
  private fail(message: string, owner = this.owner, cause?: unknown) {
    if (owner !== undefined && this.diagnostic === undefined) {
      this.diagnostic = { owner, message, cause };
      this.failureScreenshot = this.captureFailure();
      this.signalFailure();
    }
  }
  private async captureFailure(): Promise<Buffer | undefined> {
    try {
      await this.motionWindow?.finish("step failed; screenshot follows");
      const shot = await captureScreenshot(this.page, this.screenshotOptions, {
        maxFullPageHeight: this.maxFullPageHeight,
      });
      this.failureGeometry = shot.geometry;
      return shot.buffer;
    } catch {
      return undefined;
    }
  }
  private onRequest = (request: Request) => {
    if (this.owner === undefined || this.allowedUrl(request.url())) return;
    this.requests.set(request, this.owner);
    this.pending.add(request);
    this.activity();
  };
  private onResponse = (response: Response) => {
    const owner = this.requests.get(response.request());
    if (owner === undefined) return;
    if (this.pending.has(response.request()))
      this.responded.add(response.request());
    this.activity();
    if (response.status() >= 400 && !this.allowedUrl(response.url())) {
      this.fail(`HTTP ${response.status()} ${response.url()}`, owner);
    }
  };
  private onFinished = (request: Request) => {
    if (this.pending.delete(request)) this.activity();
    this.requests.delete(request);
    this.responded.delete(request);
    this.released.delete(request);
  };
  private onConsole = (message: ConsoleMessage) => {
    if (this.owner === undefined) return;
    this.activity();
    const record = {
      type: message.type(),
      text: message.text(),
      location: message.location(),
    };
    if (record.type === "error" && !consoleIsAllowed(record, this.health)) {
      this.fail(`console.error: ${record.text} (${record.location.url})`);
    }
  };
  private onPageError = (error: Error) => {
    if (this.owner === undefined) return;
    this.activity();
    if (
      !consoleIsAllowed({ type: "pageerror", text: error.message }, this.health)
    ) {
      this.fail(`uncaught page error: ${error.message}`);
    }
  };

  private readLog(snapshot = false): Promise<void> {
    const read = this.logReads.then(() => this.readLogOnce(snapshot));
    this.logReads = read;
    return read;
  }
  private async readLogOnce(snapshot: boolean) {
    try {
      const result = await this.log?.read(snapshot);
      if (result?.activity) this.activity();
      if (result?.error !== undefined) this.fail(`server log: ${result.error}`);
    } catch (error) {
      this.fail(messageOf(error));
    }
  }
  private schedulePoll() {
    if (this.disposed || this.log === undefined) return;
    this.timer = setTimeout(() => {
      this.poll = this.readLog().finally(() => {
        this.poll = undefined;
        this.schedulePoll();
      });
    }, 50);
  }
  private async tail() {
    await this.poll;
    await this.readLog();
  }

  async checkpoint(): Promise<void> {
    this.signal?.throwIfAborted();
    if (this.owner !== undefined) await this.tail();
    const diagnostic = this.diagnostic;
    if (diagnostic === undefined) return;
    const screenshot = await this.failureScreenshot;
    throw new WebStepFailure(
      `Step ${diagnostic.owner.index} (${diagnostic.owner.action})${diagnostic.owner.label === undefined ? "" : ` ${diagnostic.owner.label}`}: ${diagnostic.message}`,
      this.status,
      screenshot,
      diagnostic.cause,
      this.failureGeometry,
    );
  }

  /**
   * Watch body bytes per request over CDP. Without a session (a mock page, a
   * failed attach) the drain behaves exactly as before.
   */
  private async watchBodies() {
    if (this.bodyWatchStarted) return;
    this.bodyWatchStarted = true;
    this.bodyWatch = await BodyWatch.attach(this.page, {
      onData: (url) => {
        if (!this.allowedUrl(url)) this.activity();
      },
      isDisposed: () => this.disposed,
    });
  }

  private stalled(request: Request, now: number): boolean {
    return (
      this.bodyWatch?.stalled(request, this.responded.has(request), now) ??
      false
    );
  }

  /**
   * Wait until owned requests have finished and activity has been quiet for
   * 250 ms. Requests in `exclude` (held ones) do not block. On the deadline
   * the step fails, or, with `failOnTimeout: false`, this returns false.
   */
  private async drain(
    options: {
      exclude?: ((request: Request) => boolean) | undefined;
      failOnTimeout?: boolean;
    } = {},
  ): Promise<boolean> {
    const deadline = performance.now() + this.timeouts.quiet;
    while (true) {
      await this.checkpoint();
      const now = performance.now();
      const blocking: Request[] = [];
      let newlyReleased = false;
      for (const request of this.pending) {
        if (options.exclude?.(request) === true) continue;
        if (!this.stalled(request, now)) blocking.push(request);
        else if (!this.released.has(request)) {
          this.released.add(request);
          newlyReleased = true;
        }
      }
      if (newlyReleased) {
        // One main-thread round trip: the page's continuation after its
        // fetch resolved has run before the drain accepts the release.
        await this.page
          .evaluate(() => new Promise((accept) => setTimeout(accept, 0)))
          .catch(() => undefined);
        continue;
      }
      if (blocking.length === 0 && now - this.lastActivity >= 250) break;
      if (now >= deadline) {
        if (options.failOnTimeout === false) return false;
        this.fail(
          `step-health timeout after ${this.timeouts.quiet} ms; pending URLs: ${blocking.map((request) => request.url()).join(", ") || "none (persistent activity)"}`,
          this.owner,
          new TupleTimeoutError(
            { kind: "readiness", timeoutMs: this.timeouts.quiet },
            new errors.TimeoutError("readiness drain expired"),
          ),
        );
        await this.checkpoint();
      }
      await new Promise((accept) => setTimeout(accept, 25));
    }
    try {
      this.log?.assertExists();
    } catch (error) {
      this.fail(messageOf(error));
    }
    await this.checkpoint();
    return true;
  }

  /**
   * After a held step's action: observe the pending phase once the page is
   * otherwise quiet, screenshot it, and record it with `rest`, the page
   * observed just before the step. Records nothing when nothing was held.
   */
  private async observePending(
    hold: RequestHold,
    pending: NonNullable<ReachContext["pendingPhase"]>,
    step: { index: number; action: PendingStepAction; selector: string },
    rest: RestOutcome,
  ): Promise<void> {
    const settled = await this.drain({
      // Live: a held request reaches the route after the click resolves.
      exclude: (request) => hold.isHeld(request),
      failOnTimeout: false,
    });
    if (hold.held() === 0) return;
    const base = {
      stepIndex: step.index,
      requests: [...hold.heldRequests()].map((request) => ({
        method: request.method(),
        path: pathOf(request.url()),
      })),
      action: step.action,
      selector: step.selector,
      ...(pending.primary === step.index ? { primary: true } : {}),
    };
    const record = (phase: PendingPhase) => this.pendingRecords.push(phase);
    if (!settled) {
      record({
        status: "unavailable",
        ...base,
        reason: PENDING_UNSETTLED(this.timeouts.quiet),
      });
      return;
    }
    const outcome = await this.observeBounded(pending);
    await this.checkpoint();
    if ("timeout" in outcome) {
      record({
        status: "unavailable",
        ...base,
        reason: PENDING_OBSERVE_TIMEOUT(
          outcome.ms,
          outcome.elements,
          outcome.cancelled,
        ),
      });
      return;
    }
    if ("error" in outcome) {
      record({
        status: "unavailable",
        ...base,
        reason: PENDING_OBSERVE_FAILED(outcome.error),
      });
      return;
    }
    if (outcome.observation === undefined) return;
    const stepIndex = step.index;
    // The phase is observed from here on, so its rest screenshot is kept:
    // a rest shot never exists without its phase record.
    const { restShot, ...restFields } =
      "restReason" in rest ? { restShot: undefined, ...rest } : rest;
    if (restShot !== undefined)
      this.pendingShots.push({ stepIndex, screenshot: restShot, kind: "rest" });
    const restRecord = {
      ...restFields,
      ...(restShot === undefined
        ? {}
        : { restScreenshot: pendingRestScreenshotName(stepIndex) }),
    };
    try {
      const captured = await this.pendingScreenshot();
      this.pendingShots.push({ stepIndex, screenshot: captured.buffer });
      record({
        status: "observed",
        ...base,
        ...restRecord,
        screenshot: pendingScreenshotName(stepIndex),
        observation: { ...outcome.observation, screenshot: captured.geometry },
      });
    } catch (error) {
      record({
        status: "observed",
        ...base,
        ...restRecord,
        screenshotReason: messageOf(error).split("\n")[0] || "failed",
        observation: outcome.observation,
      });
    }
  }

  /** A pending-pass screenshot and its geometry; throws when it fails. */
  private async pendingScreenshot(): Promise<{
    buffer: Buffer;
    geometry: ScreenshotGeometry;
  }> {
    const captured = await captureScreenshot(
      this.page,
      {
        ...this.screenshotOptions,
        // A spinner mid-hold stays as the person sees it.
        animations: "allow",
        timeout: PENDING_SCREENSHOT_MS,
      },
      { maxFullPageHeight: this.maxFullPageHeight },
    );
    const {
      drift: _drift,
      rects: _rects,
      ...geometry
    } = captured.geometry as ScreenshotGeometry;
    return { buffer: captured.buffer, geometry };
  }

  /**
   * The page just before a held step, once it is quiet: the pending phase's
   * comparison baseline, observed the same way within the same allowance;
   * screenshotted too when the pass asks for rest screenshots.
   */
  private async observeRest(
    pending: NonNullable<ReachContext["pendingPhase"]>,
  ): Promise<RestOutcome> {
    const settled = await this.drain({ failOnTimeout: false });
    const restReason = (reason: string) => ({ restReason: reason });
    if (!settled)
      return restReason(PENDING_REST_UNSETTLED(this.timeouts.quiet));
    const outcome = await this.observeBounded(pending);
    this.activity();
    await this.checkpoint();
    if ("timeout" in outcome)
      return restReason(
        `rest observation did not finish within ${outcome.ms} ms (allowance for a page of ${outcome.elements} elements)`,
      );
    if ("error" in outcome)
      return restReason(`rest observation failed: ${outcome.error}`);
    if (outcome.observation === undefined)
      return restReason("rest observation returned nothing");
    if (pending.restScreenshot !== true) return { rest: outcome.observation };
    try {
      const captured = await this.pendingScreenshot();
      return {
        rest: { ...outcome.observation, screenshot: captured.geometry },
        restShot: captured.buffer,
      };
    } catch (error) {
      return {
        rest: outcome.observation,
        restScreenshotReason: messageOf(error).split("\n")[0] || "failed",
      };
    }
  }

  /**
   * Observe the page with the pending pass's `observe`, after two frames,
   * within the allowance for its size. On the deadline the observation is
   * cancelled: aborted, and a running evaluate terminated. The termination
   * is followed at once by an evaluate of Idiom's own, so a termination that
   * finds nothing running lands on that, never on the page's next script;
   * when the termination is not confirmed within the grace the step fails,
   * so no request is released into a page that may still have one pending.
   */
  private async observeBounded(
    pending: NonNullable<ReachContext["pendingPhase"]>,
  ): Promise<
    | { observation: ObservationArtifactV2 | undefined }
    | { error: string }
    | { timeout: true; ms: number; elements: number; cancelled: boolean }
  > {
    await bounded(
      this.page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      ),
      1000,
    );
    // One cheap count sizes the allowance; a failed count leaves the base.
    const elements =
      (await bounded(
        this.page.evaluate(() => document.getElementsByTagName("*").length),
        1000,
      )) ?? 0;
    const ms = pending.observeMs ?? pendingObserveMs(elements);
    // Opened before observing: attaching waits on a busy renderer, so a
    // session opened only at the timeout could not interrupt it.
    const session = await this.page
      .context()
      .newCDPSession(this.page)
      .catch(() => undefined);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settledObserve = false;
    const observing = pending.observe(this.page, controller.signal).then(
      (observation) => ({ observation }) as const,
      (error: unknown) => ({ error: messageOf(error) }) as const,
    );
    void observing.then(() => {
      settledObserve = true;
    });
    try {
      const outcome = await Promise.race([
        observing,
        new Promise<{ timeout: true }>((done) => {
          timer = setTimeout(() => done({ timeout: true }), ms);
        }),
      ]);
      clearTimeout(timer);
      if (!("timeout" in outcome)) return outcome;
      // No further evaluate starts; a running one is terminated, so
      // nothing still reads the page once the request is released.
      controller.abort(new Error("pending-phase observation timed out"));
      let cancelled = settledObserve;
      if (!cancelled) {
        let consumed = false;
        if (session !== undefined) {
          const terminated = session
            .send("Runtime.terminateExecution")
            .then(() => true);
          // Sent before awaiting anything: a termination that finds nothing
          // running is used up here, not by the page's next script.
          void session
            .send("Runtime.evaluate", { expression: "void 0" })
            .catch(() => undefined);
          consumed =
            (await bounded(terminated, PENDING_CANCEL_GRACE_MS)) === true;
        }
        cancelled =
          (await bounded(
            observing.then(() => true),
            PENDING_CANCEL_GRACE_MS,
          )) === true;
        if (!consumed) this.fail(PENDING_CANCEL_UNCONFIRMED);
      }
      return { timeout: true, ms, elements, cancelled };
    } finally {
      clearTimeout(timer);
      await session?.detach().catch(() => undefined);
    }
  }

  /** The pending phases observed by the last `reach`, in step order. */
  get pendingPhases(): PendingPhase[] {
    return this.pendingRecords;
  }

  /** The pending-phase screenshots taken by the last `reach`. */
  get pendingScreenshots(): PendingScreenshot[] {
    return this.pendingShots;
  }

  async reach(
    url: string,
    steps: WebStep[],
    context?: ReachContext,
  ): Promise<number | null> {
    this.signal?.throwIfAborted();
    this.pendingRecords = [];
    this.pendingShots = [];
    this.onActivity?.("navigation");
    const response = await navigate(
      this.page,
      url,
      this.timeouts.navigation,
      "domcontentloaded",
    );
    this.status = response?.status() ?? null;
    this.responseUrl = response?.url();
    context?.afterNavigation?.();
    await this.motion?.initialize();
    const reachedFrom = context?.reachedFrom;
    for (const [index, step] of steps.entries()) {
      this.signal?.throwIfAborted();
      this.onActivity?.(
        `web step ${index + 1} ${step.action}${"selector" in step ? ` ${step.selector}` : ""}`,
      );
      await this.checkpoint();
      // Requests are owned from the moment `owner` is set, so the body watch
      // must already see `requestWillBeSent` for each one. Attached after, a
      // same-URL request started during the attach is matched only by an
      // older idle entry and released as stalled before its own body arrives.
      if (index === 0) await this.watchBodies();
      this.owner = {
        index: index + 1,
        action: step.action,
        ...(context === undefined || reachedFrom === undefined
          ? {}
          : {
              label: `of ${JSON.stringify(reachedFrom.stepStates[index] ?? context.state)} reaching ${stateChainLabel({ id: context.state, reachedFrom })}`,
            }),
      };
      if (index === 0) {
        // The load timeline ends where the user's first action begins.
        await this.timelines?.finishLoad();
        await this.readLog(true);
        this.schedulePoll();
      }
      this.activity();
      await this.checkpoint();
      const pending = this.pendingFor(context?.pendingPhase, index + 1);
      // The phase's baseline: the page just before this step, observed
      // before the hold and before the step's own windows start.
      const rest =
        pending !== undefined &&
        "selector" in step &&
        pendingActions.has(step.action)
          ? await this.observeRest(pending)
          : undefined;
      const mutation = [
        "click",
        "dblclick",
        "drag",
        "fill",
        "press",
        "select",
      ].includes(step.action);
      const recording = await this.timelines?.start({
        source: "web-step",
        kind: step.action,
        ...("selector" in step ? { selector: step.selector } : {}),
        name: step.action,
        stepIndex: index + 1,
      });
      const window =
        mutation && "selector" in step
          ? await this.motion?.start(
              {
                source: "web-step",
                selector: step.selector,
                name: step.action,
                stepIndex: index + 1,
              },
              recording?.key,
            )
          : undefined;
      const explanationWindow = mutation
        ? await this.explanations?.start()
        : undefined;
      this.motionWindow = window;
      const watch =
        "longRunning" in step && step.longRunning
          ? await this.progress?.start(
              {
                stepIndex: index + 1,
                action: step.action,
                selector: step.selector,
              },
              { waitForAction: true },
            )
          : undefined;
      const started = performance.now();
      let failed = false;
      // Set before the drag runs: a failure signalled mid-drag still lifts
      // the pointer through releasePointer, and an extra mouse-up is harmless.
      if (holdsPointer(step)) this.pointerHeld = true;
      try {
        if (pending !== undefined) {
          const page = this.page;
          this.hold = await holdRequests(page, (request) => {
            const type = request.resourceType();
            const url = request.url();
            return (
              this.owner !== undefined &&
              (type === "fetch" || type === "xhr") &&
              !this.allowedUrl(url) &&
              !ignoredRequest(request) &&
              sameSite(page.url(), url)
            );
          });
        }
        const action = runAction(
          this.page,
          step,
          this.timeouts.readiness,
        ).catch((error) => {
          this.fail(messageOf(error), this.owner, error);
        });
        await Promise.race([action, this.failureSignal]);
        // Actionability/assertion waits cannot count toward post-action quiet.
        this.activity();
        await this.checkpoint();
        if (
          pending !== undefined &&
          rest !== undefined &&
          this.hold !== undefined &&
          "selector" in step
        ) {
          try {
            await this.observePending(
              this.hold,
              pending,
              {
                index: index + 1,
                action: step.action as PendingStepAction,
                selector: step.selector,
              },
              rest,
            );
          } finally {
            await this.releaseHold();
          }
        }
        await this.drain();
        await watch?.markSettled();
        if (window)
          await this.page.waitForTimeout(
            Math.max(0, 350 - (performance.now() - started)),
          );
        await watch?.finish();
        await recording?.finish();
        await window?.finish();
        await recording?.finishVisual(this.motion?.evidence());
        await this.checkpoint();
      } catch (error) {
        await watch?.finish({
          reason: "step failed; progress evidence unavailable",
        });
        failed = true;
        throw error;
      } finally {
        await window?.finish(
          failed
            ? "step failed; negative motion evidence unavailable"
            : undefined,
        );
        await window?.dispose();
        await recording?.finish("step failed", false);
        await recording?.dispose();
        await watch?.dispose();
        await explanationWindow?.finish(failed ? "step failed" : undefined);
        await explanationWindow?.dispose();
        await this.releaseHold();
        this.motionWindow = undefined;
      }
    }
    return this.status;
  }

  /**
   * The pending pass when this step is held: listed, and either the primary
   * or within the cap on non-primary phases recorded so far.
   */
  private pendingFor(
    pending: ReachContext["pendingPhase"],
    stepIndex: number,
  ): ReachContext["pendingPhase"] {
    if (pending === undefined || !pending.steps.includes(stepIndex))
      return undefined;
    if (pending.primary === stepIndex) return pending;
    const extra = this.pendingRecords.filter(
      (record) => record.stepIndex !== pending.primary,
    ).length;
    return extra < PENDING_MAX_EXTRA_PHASES ? pending : undefined;
  }

  /** Answer every held request and remove the hold's route. */
  private async releaseHold(): Promise<void> {
    const hold = this.hold;
    this.hold = undefined;
    const released = (hold?.held() ?? 0) > 0;
    await hold?.dispose();
    // Answering held requests is new activity: quiet is measured from here.
    // Nothing held adds no wait.
    if (released) this.activity();
  }

  /** Final URL of the last navigation's document response, after redirects. */
  get documentUrl(): string | undefined {
    return this.responseUrl;
  }

  async finish() {
    await this.drain();
    const line = this.log?.unfinishedError();
    if (line !== undefined) this.fail(`server log: ${line}`);
    await this.checkpoint();
  }

  /** True while a held drag keeps the pointer down. */
  get holdingPointer(): boolean {
    return this.pointerHeld;
  }

  /** Lift a held drag's pointer; a no-op when nothing is held. */
  async releasePointer(): Promise<void> {
    if (!this.pointerHeld) return;
    this.pointerHeld = false;
    await this.page.mouse.up().catch(() => undefined);
  }

  async dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    await this.poll;
    await this.logReads;
    this.page.off("request", this.onRequest);
    this.page.off("response", this.onResponse);
    this.page.off("requestfinished", this.onFinished);
    this.page.off("requestfailed", this.onFinished);
    this.page.off("console", this.onConsole);
    this.page.off("pageerror", this.onPageError);
    this.requests.clear();
    this.pending.clear();
    this.responded.clear();
    this.released.clear();
    await this.bodyWatch?.detach();
    this.bodyWatch = undefined;
    // After the listeners: the release is not part of any step's health.
    await this.releasePointer();
    await this.releaseHold();
  }
}

/**
 * The text a fill types: a literal passes through; `{ env }` reads the
 * environment at run time. A missing variable names only the variable.
 */
export function resolveFillValue(
  value: FillValue,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  if (typeof value === "string") return value;
  const resolved = environment[value.env];
  if (resolved === undefined)
    throw new Error(
      `fill value needs ${value.env}; set it in the environment before capture`,
    );
  return resolved;
}

export async function runAction(
  page: Page,
  step: WebStep,
  readinessTimeout = 10000,
  environment: NodeJS.ProcessEnv = process.env,
) {
  const readiness = isReadinessStep(step);
  const timeout = readiness ? readinessTimeout : 10000;
  if (!readiness) return runActionWithTimeout(page, step, timeout, environment);
  return withTimeoutDiagnostic("readiness", timeout, () =>
    runActionWithTimeout(page, step, timeout, environment),
  );
}
/** A press step's key with its `modifiers` joined on: `Shift+ArrowUp`. */
export function pressKey(step: Extract<WebStep, { action: "press" }>): string {
  return [...(step.modifiers ?? []), step.key].join("+");
}

/**
 * Pointer down on the source's centre, move to the target's centre (or by
 * the offset) in fixed steps, and lift unless the step holds. A failure
 * after the button went down always lifts it again.
 */
async function runDrag(
  page: Page,
  step: Extract<WebStep, { action: "drag" }>,
  timeout: number,
): Promise<void> {
  const source = page.locator(step.selector).first();
  await source.scrollIntoViewIfNeeded({ timeout });
  const box = await source.boundingBox({ timeout });
  if (box === null) throw new Error(`drag source has no box: ${step.selector}`);
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  try {
    let to: { x: number; y: number };
    if (step.offset !== undefined) {
      to = { x: from.x + step.offset.x, y: from.y + step.offset.y };
    } else {
      const target = page.locator(step.target as string).first();
      await target.waitFor({ state: "visible", timeout });
      const targetBox = await target.boundingBox({ timeout });
      if (targetBox === null)
        throw new Error(`drag target has no box: ${step.target}`);
      to = {
        x: targetBox.x + targetBox.width / 2,
        y: targetBox.y + targetBox.height / 2,
      };
    }
    await page.mouse.move(to.x, to.y, { steps: 10 });
    if (step.hold !== true) await page.mouse.up();
  } catch (error) {
    await page.mouse.up().catch(() => undefined);
    throw error;
  }
}

async function runActionWithTimeout(
  page: Page,
  step: WebStep,
  timeout: number,
  environment: NodeJS.ProcessEnv,
) {
  switch (step.action) {
    case "click":
      return page.locator(step.selector).click({
        timeout,
        ...(step.modifiers === undefined ? {} : { modifiers: step.modifiers }),
      });
    case "dblclick":
      return page.locator(step.selector).dblclick({
        timeout,
        ...(step.modifiers === undefined ? {} : { modifiers: step.modifiers }),
      });
    case "hover":
      return page.locator(step.selector).hover({ timeout });
    case "drag":
      return runDrag(page, step, timeout);
    case "fill":
      return page
        .locator(step.selector)
        .fill(resolveFillValue(step.value, environment), { timeout });
    case "press": {
      const locator = page.locator(step.selector);
      const key = pressKey(step);
      for (let index = 0; index < (step.count ?? 1); index += 1)
        await locator.press(key, { timeout });
      return;
    }
    case "focus":
      return page.locator(step.selector).focus({ timeout });
    case "select":
      return page
        .locator(step.selector)
        .selectOption(
          step.value !== undefined
            ? { value: step.value }
            : { label: step.label as string },
          { timeout },
        );
    case "waitFor":
      return page
        .locator(step.selector)
        .waitFor({ state: step.state, timeout });
    case "expectUrl":
      return page.waitForURL(
        (url) =>
          step.path !== undefined
            ? url.pathname === step.path
            : new RegExp(step.pattern as string).test(url.href),
        { timeout },
      );
    case "expectVisible": {
      const deadline = performance.now() + timeout;
      let result: Awaited<ReturnType<typeof targetVisibility>>;
      do {
        try {
          result = await targetVisibility(page, step.selector, step.within);
        } catch (error) {
          if (
            page.isClosed() ||
            !/Execution context was destroyed|Cannot find context with specified id/.test(
              messageOf(error),
            )
          )
            throw error;
          result = {
            visible: false,
            reason: "document navigated during visibility measurement",
          };
        }
        if (result.visible) return;
        await page.waitForTimeout(50);
      } while (performance.now() < deadline);
      throw new errors.TimeoutError(
        `target not visible: ${step.selector}; ${result.reason ?? "no visible intersection"} (${result.boundary ?? step.within ?? "viewport"})`,
      );
    }
    case "expectText": {
      // innerText excludes hidden descendants, but does not pierce shadow roots.
      // Search each rendered element in the document and its open shadow trees.
      const match = await page.waitForFunction(
        (text) => {
          const roots: (Document | ShadowRoot)[] = [document];
          for (const root of roots) {
            for (const element of root.querySelectorAll("*")) {
              if (element.shadowRoot !== null) roots.push(element.shadowRoot);
              if (
                element instanceof HTMLElement &&
                element.getClientRects().length > 0 &&
                getComputedStyle(element).visibility === "visible" &&
                element.innerText.includes(text)
              )
                return true;
            }
            // A shadow root can render a message directly, without an element.
            if (
              root instanceof ShadowRoot &&
              getComputedStyle(root.host).visibility === "visible"
            ) {
              for (const node of root.childNodes) {
                if (
                  node.nodeType !== Node.TEXT_NODE ||
                  !node.textContent?.includes(text)
                )
                  continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                if (
                  [...range.getClientRects()].some(
                    (rect) => rect.width > 0 && rect.height > 0,
                  )
                )
                  return true;
              }
            }
          }
          return false;
        },
        step.text,
        { timeout },
      );
      await match.dispose();
      return;
    }
  }
}
