// Instrumented `playwright test` runs, on only when Idiom sets one of two
// environment variables:
//
// - IDIOM_PLAYWRIGHT_DISCOVER=<dir>: every checkpoint (`test.step` end,
//   `toHaveScreenshot`, `toPassIdiom`) attaches a record of where the page is,
//   for the Idiom reporter to turn into proposed flow states.
// - IDIOM_PLAYWRIGHT_CAPTURE=<request.json>: the checkpoint the request names
//   captures the test's page as an Idiom state, hands the result to
//   `idiom check` and stops the test there.
//
// Ordinary runs never read this module's wrappers.
import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, TestInfo } from "@playwright/test";
import { captureLivePage } from "../capture/browser.js";
import { writeTupleHandoff } from "../capture/spill.js";
import type { FlowState } from "../capture/types.js";
import { loadDesignComponents } from "../checks/design-components.js";
import { loadTokenDeclarations } from "../checks/observe.js";
import type { ColorScheme } from "../schemas/project.js";
import { loadProjectContext } from "../validation.js";
import {
  BATCH_MEMBER_ALLOWANCE_MS,
  CAPTURE_ENV,
  CHECKPOINT_ATTACHMENT,
  DISCOVER_ENV,
} from "./env.js";

export type CheckpointKind = "step" | "toHaveScreenshot" | "toPassIdiom";

export type SourceLocation = { file: string; line: number };

/** What a worker attaches at each checkpoint during discovery. */
export type CheckpointRecord = {
  kind: CheckpointKind;
  title: string;
  /** toPassIdiom's state; toHaveScreenshot's snapshot name. */
  name?: string | undefined;
  /** Where the reporter sees the checkpoint's step: the joining key. */
  site: SourceLocation;
  /** The checkpoint's frame in the test file, when it has one. */
  location?: SourceLocation | undefined;
  occurrence: number;
  url: string | null;
  viewport: { width: number; height: number } | null;
  project: string;
  baseURL?: string | undefined;
  storageState: boolean;
  stepPath: string[];
};

/** What `idiom check` asks a capture run for. */
export type CaptureRequest = {
  target: SourceLocation;
  /** Guard the handoff even if runner filters also include dependencies or repeats. */
  testId?: string;
  /** Older manifests pointed helper checkpoints at their enclosing spec frame. */
  legacyLocation?: boolean;
  state: FlowState;
  viewport: { width: number; height: number };
  colorScheme: ColorScheme;
  projectDirectory: string;
  out: string;
  /**
   * Every viewport and colour scheme to capture at the checkpoint, from one
   * run. The first member repeats `viewport`, `colorScheme` and `out`, so an
   * older worker that ignores this list still captures it.
   */
  tuples?: CaptureMember[] | undefined;
};

export type CaptureMember = {
  viewport: { width: number; height: number };
  colorScheme: ColorScheme;
  out: string;
};

export type InstrumentMode =
  | { kind: "off" }
  | { kind: "discover"; directory: string }
  | { kind: "capture"; requestPath: string };

let mode: InstrumentMode | undefined;

export function instrumentMode(
  env: NodeJS.ProcessEnv = process.env,
): InstrumentMode {
  if (mode !== undefined) return mode;
  const capture = env[CAPTURE_ENV];
  const discover = env[DISCOVER_ENV];
  mode =
    capture !== undefined && capture !== ""
      ? { kind: "capture", requestPath: capture }
      : discover !== undefined && discover !== ""
        ? { kind: "discover", directory: discover }
        : { kind: "off" };
  return mode;
}

const real = new Map<string, string>();
/** An absolute path with symlinks resolved (macOS /tmp is /private/tmp). */
export function canonicalPath(path: string): string {
  const file = path.startsWith("file://") ? fileURLToPath(path) : path;
  let resolved = real.get(file);
  if (resolved === undefined) {
    try {
      resolved = realpathSync(file);
    } catch {
      resolved = file;
    }
    real.set(file, resolved);
  }
  return resolved;
}

/** `at fn (/abs/file.ts:12:5)` or `at /abs/file.ts:12:5`; never `node:` internals. */
function parseFrame(
  text: string,
): (SourceLocation & { column: number }) | undefined {
  const body = text.replace(/^at\s+/, "");
  // Only remove the named frame's wrapper; parentheses inside an absolute
  // path (for example tests/(shared)/helpers.ts) belong to the filename.
  const wrapper = body.indexOf(" (");
  const inner =
    wrapper !== -1 && body.endsWith(")") ? body.slice(wrapper + 2, -1) : body;
  const match = /^(.*):(\d+):(\d+)$/.exec(inner);
  if (match === null) return undefined;
  const file = match[1] as string;
  if (!/^(?:file:\/\/|\/|[A-Za-z]:[\\/])/.test(file)) return undefined;
  return {
    file: canonicalPath(file),
    line: Number(match[2]),
    column: Number(match[3]),
  };
}

/** Every frame of the current stack as absolute paths and lines. */
function stackFrames(): Array<SourceLocation & { column: number }> {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 80;
  const stack = new Error().stack ?? "";
  Error.stackTraceLimit = limit;
  const frames: Array<SourceLocation & { column: number }> = [];
  for (const line of stack.split("\n").slice(1)) {
    const frame = parseFrame(line.trim());
    if (frame !== undefined) frames.push(frame);
  }
  return frames;
}

const ownFile = (() => {
  try {
    return canonicalPath(fileURLToPath(import.meta.url));
  } catch {
    return undefined;
  }
})();

const LIBRARY =
  /[\\/]node_modules[\\/](?:@playwright[\\/]test|playwright|playwright-core)[\\/]|^node:/;

/** The caller's site (the first frame outside Playwright and Idiom) and its frame in the test file. */
export type CallSite = {
  site: SourceLocation & { column?: number };
  location?: SourceLocation | undefined;
};

export function callSite(testFile: string): CallSite {
  const frames = stackFrames().filter(
    (frame) => frame.file !== ownFile && !LIBRARY.test(frame.file),
  );
  const file = canonicalPath(testFile);
  const inTest = frames.find((frame) => frame.file === file);
  const site = frames[0] ?? { file, line: 0, column: 0 };
  return {
    site,
    location: inTest === undefined ? undefined : { file, line: inTest.line },
  };
}

// Occurrences per test: only the first time a site fires is a checkpoint.
let occurrenceTest: string | undefined;
const occurrences = new Map<string, number>();
function nextOccurrence(testInfo: TestInfo, site: SourceLocation): number {
  if (occurrenceTest !== testInfo.testId) {
    occurrenceTest = testInfo.testId;
    occurrences.clear();
  }
  const key = `${site.file}:${site.line}`;
  const count = occurrences.get(key) ?? 0;
  occurrences.set(key, count + 1);
  return count;
}

const steps = new AsyncLocalStorage<string[]>();
let currentPage: Page | undefined;
let currentOptions:
  | {
      storageState: boolean;
      baseURL: string | undefined;
    }
  | undefined;

export function setCurrentPage(
  page: Page | undefined,
  options?: { storageState: boolean; baseURL: string | undefined },
): void {
  currentPage = page;
  currentOptions = options;
}

/** Called synchronously where the checkpoint is invoked; returns the async half. */
export function checkpoint(
  testInfo: TestInfo,
  kind: CheckpointKind,
  title: string,
  options: {
    name?: string | undefined;
    where?: CallSite | undefined;
    stepPath?: string[] | undefined;
  } = {},
): (page: Page | undefined) => Promise<void> {
  const { name } = options;
  const where = options.where ?? callSite(testInfo.file);
  const occurrence = nextOccurrence(testInfo, where.site);
  const stepPath = options.stepPath ?? [...(steps.getStore() ?? [])];
  return async (page) => {
    const active = instrumentMode();
    if (active.kind === "discover") {
      const use = testInfo.project.use as {
        baseURL?: string;
        storageState?: unknown;
      };
      // Fixture options include test.use and suite overrides; project.use
      // contains only the project configuration.
      const baseURL = currentOptions?.baseURL ?? use.baseURL;
      const record: CheckpointRecord = {
        kind,
        title,
        ...(name === undefined ? {} : { name }),
        site: { file: where.site.file, line: where.site.line },
        ...(where.location === undefined ? {} : { location: where.location }),
        occurrence,
        url: page === undefined || page.isClosed() ? null : page.url(),
        viewport: page === undefined ? null : page.viewportSize(),
        project: testInfo.project.name,
        ...(baseURL === undefined ? {} : { baseURL }),
        storageState:
          currentOptions?.storageState ?? use.storageState !== undefined,
        stepPath,
      };
      await testInfo.attach(CHECKPOINT_ATTACHMENT, {
        body: JSON.stringify(record),
        contentType: "application/json",
      });
      return;
    }
    if (active.kind !== "capture" || occurrence !== 0 || page === undefined)
      return;
    const request = await captureRequest(active.requestPath);
    if (request.testId !== undefined && request.testId !== testInfo.testId)
      return;
    const matches = (at: SourceLocation) =>
      canonicalPath(request.target.file) === at.file &&
      request.target.line === at.line;
    if (
      !matches(where.site) &&
      !(
        request.legacyLocation &&
        where.location !== undefined &&
        matches(where.location)
      )
    )
      return;
    await captureCheckpoint(page, request, testInfo);
    testInfo.skip(true, "idiom: captured checkpoint");
  };
}

let request: Promise<CaptureRequest> | undefined;
function captureRequest(path: string): Promise<CaptureRequest> {
  request ??= readFile(path, "utf8").then(
    (text) => JSON.parse(text) as CaptureRequest,
  );
  return request;
}

async function captureCheckpoint(
  page: Page,
  request: CaptureRequest,
  testInfo: TestInfo,
): Promise<void> {
  const members = request.tuples ?? [
    {
      viewport: request.viewport,
      colorScheme: request.colorScheme,
      out: request.out,
    },
  ];
  // Every member after the first adds a capture to this test's run.
  if (members.length > 1 && testInfo.timeout > 0)
    testInfo.setTimeout(
      testInfo.timeout + (members.length - 1) * BATCH_MEMBER_ALLOWANCE_MS,
    );
  const context = await loadProjectContext({
    project: request.projectDirectory,
  });
  const { project, projectDirectory } = context;
  const tokens = await loadTokenDeclarations(
    projectDirectory,
    project.design.tokensFile,
    project.design.tokens,
  );
  const designComponents = await loadDesignComponents(
    projectDirectory,
    project,
  );
  // Each member starts from the page as the test left it, as a run of its
  // own would: the test's viewport and scroll position.
  const viewport = page.viewportSize();
  const scroll = await page.evaluate(() => ({
    x: window.scrollX,
    y: window.scrollY,
  }));
  for (const [index, member] of members.entries()) {
    if (index > 0) {
      if (viewport !== null) await page.setViewportSize(viewport);
      await page.evaluate(({ x, y }) => window.scrollTo(x, y), scroll);
    }
    await page.setViewportSize(member.viewport);
    const result = await captureLivePage({
      page,
      project,
      state: request.state,
      colorScheme: member.colorScheme,
      tokens,
      designComponents,
    });
    // The test was ended under this capture (an inner deadline): what it
    // collected is the cut-off, not the state. The CLI reruns the rest.
    if (members.length > 1 && page.isClosed()) return;
    await writeTupleHandoff(result, member.out);
    await mkdir(member.out, { recursive: true });
    await writeFile(join(member.out, "done"), "");
  }
}

type StepFunction = {
  (
    title: string,
    body: (...args: never[]) => unknown,
    options?: object,
  ): Promise<unknown>;
  [key: string]: unknown;
};

/**
 * Wrap `test.step` so each step's end is a checkpoint. The location passed
 * on is the caller's, so reports keep pointing at the user's line.
 */
export function instrumentStep(test: {
  step: StepFunction;
  info(): TestInfo;
}): void {
  const original = test.step;
  const wrapped = function (
    this: unknown,
    title: string,
    body: (...args: never[]) => unknown,
    options?: { location?: { file: string; line: number; column: number } },
  ) {
    let testInfo: TestInfo;
    try {
      testInfo = test.info();
    } catch {
      // Outside a running test there is no page to checkpoint.
      return original.call(this, title, body, options);
    }
    const where = callSite(testInfo.file);
    // Keep the actual helper site; its enclosing test frame cannot distinguish
    // multiple checkpoints inside the same helper call.
    const location = options?.location ?? {
      ...where.site,
      column: where.site.column ?? 0,
    };
    const pinned = {
      site: { file: canonicalPath(location.file), line: location.line },
      location: where.location,
    };
    const path = [...(steps.getStore() ?? []), title];
    return original.call(
      this,
      title,
      async (...args: never[]) => {
        const result = await steps.run(path, () => body(...args));
        await checkpoint(testInfo, "step", title, {
          where: pinned,
          stepPath: path,
        })(currentPage);
        return result;
      },
      { ...options, location },
    );
  } as StepFunction;
  for (const key of Object.keys(original)) wrapped[key] = original[key];
  test.step = wrapped;
}
