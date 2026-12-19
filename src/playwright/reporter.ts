// `@mattskilly/idiom/playwright/reporter`: the reporter Idiom attaches to a
// `playwright test` run it starts itself. It runs in the runner process and
// imports nothing from Playwright at runtime.
//
// - Discovery (IDIOM_PLAYWRIGHT_DISCOVER=<dir>): joins each checkpoint step to
//   the record its worker attached, decides whether the page needed prior
//   actions to reach, and writes <dir>/discovery.json.
// - Capture (IDIOM_PLAYWRIGHT_CAPTURE=<request.json>): writes the test's
//   outcome beside the captured state, so `idiom check` can say why a test
//   never reached its checkpoint.
// - Listing (IDIOM_PLAYWRIGHT_LIST=<path>): writes every test's location.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
  TestStep,
} from "@playwright/test/reporter";
import { checkpointNeedsActions } from "./discovery-steps.js";
import {
  CAPTURE_ENV,
  CHECKPOINT_ATTACHMENT,
  DISCOVER_ENV,
  LIST_ENV,
} from "./env.js";
import type {
  CaptureRequest,
  CheckpointRecord,
  SourceLocation,
} from "./instrument.js";

export type DiscoveredCheckpoint = CheckpointRecord & {
  /** The checkpoint's file relative to the config directory, POSIX separators. */
  file: string;
  line: number;
  testTitle: string;
  /** Owning test declaration, which may be after a hook checkpoint. */
  test?: string;
  /** Project-independent suite and test titles, including generated cases. */
  testPath?: string[];
  testId?: string;
  needsActions: boolean;
};

export type SkippedCheckpoint = {
  file: string;
  line: number;
  test: string;
  title: string;
  reason: "uninstrumented" | "no-page";
};

export type Discovery = {
  version: 1;
  configDir: string;
  projects: string[];
  checkpoints: DiscoveredCheckpoint[];
  skipped: SkippedCheckpoint[];
  failures: Array<{ test: string; error: string }>;
};

export type ListedTest = {
  id: string;
  file: string;
  line: number;
  title: string;
  project: string;
  grep: string;
};

export type TestListing = { configDir: string; tests: ListedTest[] };

export type CaptureReport = {
  status: string;
  error?: string | undefined;
};

const canonical = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const isCheckpointStep = (step: TestStep) =>
  step.category === "test.step" ||
  (step.category === "expect" &&
    /toHaveScreenshot|toPassIdiom/.test(step.title));

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Match the complete file/suite/test title, allowing inherited tags between titles. */
function testGrep(test: TestCase): string {
  const tags =
    test.tags.length === 0
      ? ""
      : `(?: (?:${test.tags.map(escapeRegex).join("|")}))*`;
  return `(?:^| )${test.titlePath().slice(2).map(escapeRegex).join(`${tags} `)}${tags}$`;
}

function firstLine(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI colour codes.
  const plain = text.replace(/\u001b\[[0-9;]*m/g, "");
  return plain
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim();
}

export default class IdiomReporter implements Reporter {
  #configDir = "";
  #projects: string[] = [];
  #checkpoints: DiscoveredCheckpoint[] = [];
  #skipped: SkippedCheckpoint[] = [];
  #failures: Array<{ test: string; error: string }> = [];
  #capture: CaptureReport | undefined;

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.#configDir = canonical(
      config.configFile === undefined
        ? config.rootDir
        : dirname(config.configFile),
    );
    this.#projects = config.projects.map((project) => project.name);
    const list = process.env[LIST_ENV];
    if (list !== undefined && list !== "") {
      const tests: ListedTest[] = suite.allTests().map((test) => ({
        id: test.id,
        file: this.#relative(test.location.file),
        line: test.location.line,
        title: test.title,
        project: test.parent.project()?.name ?? "",
        grep: testGrep(test),
      }));
      const listing: TestListing = { configDir: this.#configDir, tests };
      writeFileSync(list, JSON.stringify(listing));
    }
  }

  #relative(file: string): string {
    return relative(this.#configDir, canonical(file)).split(sep).join("/");
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const error = firstLine(result.error?.message);
    if (result.status === "failed" || result.status === "timedOut")
      this.#failures.push({
        test: test.titlePath().filter(Boolean).join(" › "),
        error: error ?? result.status,
      });
    if (process.env[CAPTURE_ENV]) {
      const outcome: CaptureReport = {
        status: result.status,
        ...(error === undefined ? {} : { error }),
      };
      // The test the capture ran; a failure wins over a later skip.
      if (this.#capture === undefined || outcome.error !== undefined)
        this.#capture = outcome;
      return;
    }
    if (!process.env[DISCOVER_ENV]) return;
    const records = new Map<string, CheckpointRecord>();
    const attachments = [
      ...result.attachments,
      ...collectStepAttachments(result.steps),
    ];
    for (const attachment of attachments) {
      if (attachment.name !== CHECKPOINT_ATTACHMENT) continue;
      const body = attachment.body?.toString("utf8");
      if (body === undefined) continue;
      try {
        const record = JSON.parse(body) as CheckpointRecord;
        records.set(
          key(record.site.file, record.site.line, record.occurrence),
          record,
        );
      } catch {}
    }
    const counts = new Map<string, number>();
    const testTitle = test.title;
    const seen = new Set<string>();
    for (const { step, acted } of checkpointNeedsActions(
      result.steps,
      isCheckpointStep,
    )) {
      const location = step.location;
      if (location === undefined) continue;
      const file = canonical(location.file);
      const site = `${file}:${location.line}`;
      const occurrence = counts.get(site) ?? 0;
      counts.set(site, occurrence + 1);
      if (occurrence > 0) continue;
      const record = records.get(key(file, location.line, occurrence));
      if (record === undefined || record.url === null) {
        this.#skipped.push({
          file: this.#relative(file),
          line: location.line,
          test: testTitle,
          title: step.title,
          reason: record === undefined ? "uninstrumented" : "no-page",
        });
        continue;
      }
      const at: SourceLocation = record.site;
      const id = `${at.file}:${at.line}:${record.project}`;
      if (seen.has(id)) continue;
      seen.add(id);
      this.#checkpoints.push({
        ...record,
        file: this.#relative(at.file),
        line: at.line,
        testTitle,
        test: `${this.#relative(test.location.file)}:${test.location.line}`,
        testPath: test.titlePath().slice(3),
        testId: test.id,
        needsActions: acted || record.storageState,
      });
    }
  }

  onEnd(_result: FullResult): void {
    const capture = process.env[CAPTURE_ENV];
    if (capture) {
      const request = JSON.parse(
        readFileSync(capture, "utf8"),
      ) as CaptureRequest;
      mkdirSync(request.out, { recursive: true });
      writeFileSync(
        join(request.out, "report.json"),
        JSON.stringify(this.#capture ?? { status: "not-run" }),
      );
      return;
    }
    const directory = process.env[DISCOVER_ENV];
    if (!directory) return;
    const discovery: Discovery = {
      version: 1,
      configDir: this.#configDir,
      projects: this.#projects,
      checkpoints: this.#checkpoints,
      skipped: this.#skipped,
      failures: this.#failures,
    };
    writeFileSync(join(directory, "discovery.json"), JSON.stringify(discovery));
    process.stdout.write(
      `Idiom found ${this.#checkpoints.length} checkpoint${this.#checkpoints.length === 1 ? "" : "s"}.\n`,
    );
  }
}

function key(file: string, line: number, occurrence: number): string {
  return `${file}:${line}#${occurrence}`;
}

function collectStepAttachments(steps: TestStep[]): TestResult["attachments"] {
  const out: TestResult["attachments"] = [];
  for (const step of steps) {
    const own = (step as { attachments?: TestResult["attachments"] })
      .attachments;
    if (own !== undefined) out.push(...own);
    out.push(...collectStepAttachments(step.steps));
  }
  return out;
}
