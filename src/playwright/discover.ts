// `idiom init --from-playwright`: run the project's Playwright tests once with
// Idiom's reporter attached, then propose a flow per test file from the
// checkpoints it saw.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IdiomError } from "../errors.js";
import { suggestSafeId } from "../flows/state-ids.js";
import { fileDiff } from "../learn/diff.js";
import {
  type RecordedFlowProposal,
  validateProposal,
} from "../record/manifest.js";
import type { PlaywrightSource } from "../schemas/flow.js";
import type { ProjectContext } from "../validation.js";
import { DISCOVER_ENV } from "./env.js";
import type { DiscoveredCheckpoint, Discovery } from "./reporter.js";

export type PlaywrightRunner = {
  /** Absolute path of the project's `@playwright/test/cli.js`. */
  cli: string;
  /** Absolute path of Idiom's reporter. */
  reporter: string;
};

const REPORTER_SPECIFIER = "@mattskilly/idiom/playwright/reporter";

/** The project's own Playwright runner and the Idiom reporter beside it. */
export function resolvePlaywright(projectDirectory: string): PlaywrightRunner {
  const require = createRequire(join(projectDirectory, "package.json"));
  let cli: string;
  try {
    // Its exports map names `./cli`, not the file; the package root is stable.
    cli = join(
      dirname(require.resolve("@playwright/test/package.json")),
      "cli.js",
    );
  } catch {
    throw new IdiomError(
      "install @playwright/test (1.62+) to propose flows from Playwright tests",
    );
  }
  let reporter: string | undefined;
  try {
    reporter = require.resolve(REPORTER_SPECIFIER);
  } catch {
    const sibling = fileURLToPath(
      new URL("./playwright-reporter.js", import.meta.url),
    );
    if (existsSync(sibling)) reporter = sibling;
  }
  if (reporter === undefined)
    throw new IdiomError(
      "Idiom's Playwright reporter is not installed here; run npm i -D @mattskilly/idiom",
    );
  return { cli, reporter };
}

/** Spawn the project's `playwright test` and stream its output. */
export function runPlaywright(options: {
  runner: PlaywrightRunner;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  write?: ((text: string) => void) | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}): Promise<{ code: number | null; output: string; cancelled: boolean }> {
  // An abort listener added to an already-aborted signal never fires: a run
  // that waited in a queue past its cancellation must not start at all.
  if (options.signal?.aborted)
    return Promise.resolve({ code: null, output: "", cancelled: true });
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [options.runner.cli, ...options.args],
      {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    const take = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      output = `${output}${text}`.slice(-64 * 1024);
      options.write?.(text);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const stop = () => {
      if (child.pid !== undefined && child.exitCode === null)
        child.kill("SIGTERM");
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(stop, options.timeoutMs);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
      resolve({ code, output, cancelled: options.signal?.aborted === true });
    });
  });
}

/** Run every test once with the Idiom reporter and return what it found. */
export async function runDiscovery(options: {
  projectDirectory: string;
  args?: string[] | undefined;
  write?: ((text: string) => void) | undefined;
  resolve?: typeof resolvePlaywright | undefined;
}): Promise<Discovery> {
  const runner = (options.resolve ?? resolvePlaywright)(
    options.projectDirectory,
  );
  const directory = await mkdtemp(join(tmpdir(), "idiom-pw-discover-"));
  try {
    const { output } = await runPlaywright({
      runner,
      cwd: options.projectDirectory,
      args: [
        "test",
        "--retries=0",
        "--repeat-each=1",
        "--update-snapshots=none",
        ...(options.args ?? []),
      ],
      // Playwright's additive reporter hook preserves config.reporter and
      // its options. --reporter would replace them. Supported since 1.50.
      env: { [DISCOVER_ENV]: directory, PW_TEST_REPORTER: runner.reporter },
      write: options.write,
    });
    const text = await readFile(
      join(directory, "discovery.json"),
      "utf8",
    ).catch(() => undefined);
    if (text === undefined)
      throw new IdiomError(
        `playwright test finished without Idiom's report:\n${output.trim().split("\n").slice(-20).join("\n")}`,
      );
    return JSON.parse(text) as Discovery;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export type PlaywrightFlowProposal = {
  files: RecordedFlowProposal[];
  notes: string[];
  skipped: Discovery["skipped"];
  failures: Discovery["failures"];
};

const slug = (text: string) => text.toLowerCase();

function flowIdFor(file: string, taken: Set<string>): string {
  const name = basename(file)
    .replace(/\.[cm]?[jt]sx?$/, "")
    .replace(/\.(?:spec|test)$/, "");
  const id = suggestSafeId(slug(name), taken, "playwright");
  taken.add(id);
  return id;
}

function stateUrl(checkpoint: DiscoveredCheckpoint): string {
  const url = checkpoint.url as string;
  if (checkpoint.baseURL === undefined || !URL.canParse(url)) return url;
  if (!URL.canParse(checkpoint.baseURL)) return url;
  const parsed = new URL(url);
  if (parsed.origin !== new URL(checkpoint.baseURL).origin) return url;
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function stateIdFor(
  checkpoint: DiscoveredCheckpoint,
  taken: Set<string>,
): string {
  const base =
    checkpoint.kind === "toPassIdiom" && checkpoint.name !== undefined
      ? checkpoint.name
      : checkpoint.kind === "toHaveScreenshot"
        ? (checkpoint.name?.replace(/\.[A-Za-z0-9]+$/, "") ??
          checkpoint.testTitle)
        : (checkpoint.stepPath.at(-1) ?? checkpoint.title);
  let candidate = suggestSafeId(slug(base), new Set(), "state");
  if (taken.has(candidate) && checkpoint.kind === "step")
    candidate = suggestSafeId(
      slug(`${checkpoint.testTitle} ${base}`),
      new Set(),
      "state",
    );
  const id = suggestSafeId(candidate, taken, "state");
  taken.add(id);
  return id;
}

type ProposedState = {
  id: string;
  description: string;
  url: string;
  expect: { selectorPresent: string[] };
  source?: PlaywrightSource;
};

/**
 * The flow files discovery proposes: one per test file, a state per
 * checkpoint. An existing flow keeps every hand edit; a re-proposed state
 * gets only its url, description and source refreshed. Nothing is written.
 */
export function proposePlaywrightFlows(options: {
  context: ProjectContext;
  discovery: Discovery;
  surface?: string | undefined;
  /** Existing flow files' text, by flow id. */
  existing?: ReadonlyMap<string, string> | undefined;
}): PlaywrightFlowProposal {
  const { context, discovery } = options;
  const { project } = context;
  const notes: string[] = [];
  const projectRank = (name: string) => {
    const index = discovery.projects.indexOf(name);
    return index === -1 ? discovery.projects.length : index;
  };
  // Keep each owning test's actual checkpoint site, selecting only its first
  // project's copy. Generated cases and shared helpers must stay distinct.
  const byLocation = new Map<string, DiscoveredCheckpoint>();
  for (const checkpoint of discovery.checkpoints) {
    const at = JSON.stringify([
      checkpoint.test,
      checkpoint.testPath ?? [checkpoint.testTitle],
      checkpoint.file,
      checkpoint.line,
    ]);
    const kept = byLocation.get(at);
    if (
      kept === undefined ||
      projectRank(checkpoint.project) < projectRank(kept.project)
    )
      byLocation.set(at, checkpoint);
  }
  const byFile = new Map<string, DiscoveredCheckpoint[]>();
  for (const checkpoint of [...byLocation.values()].sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      JSON.stringify([a.test, a.testPath ?? [a.testTitle]]).localeCompare(
        JSON.stringify([b.test, b.testPath ?? [b.testTitle]]),
      ),
  )) {
    const testFile =
      checkpoint.test === undefined
        ? checkpoint.file
        : checkpoint.test.slice(0, checkpoint.test.lastIndexOf(":"));
    const list = byFile.get(testFile) ?? [];
    list.push(checkpoint);
    byFile.set(testFile, list);
  }
  const multipleProjects = discovery.projects.length > 1;
  const surfaces = project.surfaces.map((surface) => surface.id);
  const flowIds = new Set<string>();
  const files: RecordedFlowProposal[] = [];
  for (const [testFile, checkpoints] of byFile) {
    const flowId = flowIdFor(testFile, flowIds);
    const stateIds = new Set<string>();
    const states: ProposedState[] = checkpoints.map((checkpoint) => {
      const viewport = checkpoint.viewport;
      if (
        viewport !== null &&
        !project.viewports.some(
          (entry) =>
            entry.width === viewport.width && entry.height === viewport.height,
        )
      )
        notes.push(
          `${testFile}:${checkpoint.line} runs at ${viewport.width}x${viewport.height}, which no project viewport matches; Idiom captures it at the project's viewports.`,
        );
      return {
        id: stateIdFor(checkpoint, stateIds),
        description: [checkpoint.testTitle, ...checkpoint.stepPath].join(" › "),
        url: stateUrl(checkpoint),
        expect: { selectorPresent: ["main"] },
        ...(checkpoint.needsActions
          ? {
              source: {
                playwright: `${checkpoint.file}:${checkpoint.line}`,
                ...(checkpoint.test === undefined
                  ? {}
                  : { test: checkpoint.test }),
                ...(checkpoint.testId === undefined
                  ? {}
                  : { testId: checkpoint.testId }),
                ...(multipleProjects && checkpoint.project !== ""
                  ? { project: checkpoint.project }
                  : {}),
              },
            }
          : {}),
      };
    });
    const displayPath = `.idiom/flows/${flowId}.json`;
    const file = join(
      context.projectDirectory,
      ".idiom",
      "flows",
      `${flowId}.json`,
    );
    const before = options.existing?.get(flowId);
    let raw: Record<string, unknown>;
    if (before === undefined) {
      const selected =
        options.surface ?? (surfaces.length === 1 ? surfaces[0] : undefined);
      if (surfaces.length > 1 && selected === undefined)
        throw new IdiomError(
          `Proposing new flows requires --surface <id>; choose from: ${surfaces.join(", ")}`,
        );
      raw = {
        id: flowId,
        title:
          flowId.charAt(0).toUpperCase() +
          flowId.slice(1).replace(/[-_.]+/g, " "),
        intent: [`Proposed by idiom init --from-playwright from ${testFile}.`],
        target: { kind: "web" },
        setup: [],
        ...(selected === undefined ? {} : { surface: selected }),
        viewports: project.viewports.map((viewport) => viewport.name),
        colorSchemes: project.colorSchemes,
        states,
      };
    } else {
      raw = JSON.parse(before) as Record<string, unknown>;
      const target = raw.target as { kind?: unknown } | undefined;
      if (target !== undefined && target.kind !== "web")
        throw new IdiomError(
          `${displayPath}: --from-playwright proposes web flows; this flow targets ${String(target.kind)}`,
        );
      const existingStates = Array.isArray(raw.states)
        ? (raw.states as Array<Record<string, unknown>>)
        : [];
      for (const state of states) {
        const current = existingStates.find((entry) => entry.id === state.id);
        if (current === undefined) {
          existingStates.push(state);
          continue;
        }
        current.url = state.url;
        current.description = state.description;
        if (state.source === undefined) delete current.source;
        else current.source = state.source;
      }
      raw.states = existingStates;
    }
    const after = `${JSON.stringify(raw, null, 2)}\n`;
    if (after === before) continue;
    files.push({
      file,
      displayPath,
      before,
      after,
      diff: fileDiff(displayPath, before, after),
      validation: validateProposal(context, file, displayPath, raw),
    });
  }
  return {
    files,
    notes: [...new Set(notes)],
    skipped: discovery.skipped,
    failures: discovery.failures,
  };
}
