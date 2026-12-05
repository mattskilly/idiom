import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { globRegex } from "../../plugins/claude/hooks/lib.mjs";
import { IdiomError } from "../errors.js";
import { SAFE_ID, suggestSafeId } from "../flows/state-ids.js";
import type {
  StorybookTarget,
  StoryInfo,
  WebFlow,
  WebFlowState,
} from "../schemas/flow.js";

/** A story has rendered once its root holds an element. */
export const STORY_ROOT = "#storybook-root, #root";
export const STORY_ROOT_READY = ":is(#storybook-root, #root) > *";

export type StoryEntry = {
  id: string;
  title: string;
  name?: string | undefined;
  importPath?: string | undefined;
  tags: string[];
};

type Fetch = typeof fetch;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * Stories from a Storybook `index.json` (7+: `entries`) or `stories.json`
 * (6.4+: `stories`), sorted by id. Docs entries are skipped.
 */
export function parseStorybookIndex(json: unknown): StoryEntry[] {
  const index = record(json);
  const entries = record(index?.entries) ?? record(index?.stories);
  if (entries === undefined)
    throw new IdiomError(
      "not a Storybook index: expected an entries or stories object",
    );
  const stories: StoryEntry[] = [];
  for (const [key, value] of Object.entries(entries)) {
    const entry = record(value);
    if (entry === undefined) continue;
    if (entry.type === "docs") continue;
    if (record(entry.parameters)?.docsOnly === true) continue;
    const id = text(entry.id) ?? key;
    const title = text(entry.title) ?? text(entry.kind) ?? id;
    const tags = Array.isArray(entry.tags)
      ? entry.tags.filter((tag): tag is string => typeof tag === "string")
      : [];
    stories.push({
      id,
      title,
      ...(text(entry.name) === undefined ? {} : { name: text(entry.name) }),
      ...(text(entry.importPath) === undefined
        ? {}
        : { importPath: text(entry.importPath) }),
      tags,
    });
  }
  return stories.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Keep stories matching any `include` glob (all when unset), drop those
 * matching any `exclude` glob, then keep those with at least one of `tags`.
 * Globs match the story id or its title; `*` stops at `/`, `**` does not.
 */
export function filterStories(
  stories: readonly StoryEntry[],
  target: Pick<StorybookTarget, "include" | "exclude" | "tags">,
): StoryEntry[] {
  const compile = (globs: readonly string[] | undefined) =>
    (globs ?? []).map((glob) => globRegex(glob));
  const include = compile(target.include);
  const exclude = compile(target.exclude);
  const matches = (patterns: RegExp[], story: StoryEntry) =>
    patterns.some(
      (pattern) => pattern.test(story.id) || pattern.test(story.title),
    );
  return stories.filter(
    (story) =>
      (include.length === 0 || matches(include, story)) &&
      !matches(exclude, story) &&
      (target.tags === undefined ||
        story.tags.some((tag) => target.tags?.includes(tag))),
  );
}

/** The Storybook's base URL, ending in `/`. */
export function storybookBase(url: string): URL {
  const base = new URL(url);
  base.search = "";
  base.hash = "";
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  return base;
}

/** One state per story: its iframe URL, waiting for the root to render. */
export function storyStates(
  stories: readonly StoryEntry[],
  base: URL = new URL("http://localhost/"),
): WebFlowState[] {
  const taken = new Set<string>();
  return stories.map((story) => {
    const id = SAFE_ID.test(story.id)
      ? story.id
      : suggestSafeId(story.id, taken);
    taken.add(id);
    const page = new URL(
      `iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story`,
      base,
    );
    const info: StoryInfo = {
      id: story.id,
      title: story.title,
      ...(story.name === undefined ? {} : { name: story.name }),
      ...(story.importPath === undefined
        ? {}
        : { importPath: story.importPath }),
    };
    return {
      id,
      description:
        story.name === undefined
          ? story.title
          : `${story.title} / ${story.name}`,
      url: `${page.pathname}${page.search}`,
      steps: [
        { action: "waitFor", selector: STORY_ROOT_READY, state: "visible" },
      ],
      health: { allow: { urls: [], console: [] } },
      expect: {
        status: 200,
        textPresent: [],
        selectorPresent: [],
        selectorAbsent: [],
      },
      mask: [],
      story: info,
    };
  });
}

async function readStatic(
  target: StorybookTarget,
  projectDirectory: string,
): Promise<unknown> {
  const directory = resolve(projectDirectory, target.staticDir as string);
  for (const name of ["index.json", "stories.json"]) {
    let body: string;
    try {
      body = await readFile(join(directory, name), "utf8");
    } catch {
      continue;
    }
    try {
      return JSON.parse(body);
    } catch {
      throw new IdiomError(`${target.staticDir}/${name} is not valid JSON`);
    }
  }
  throw new IdiomError(
    `${target.staticDir}: no index.json or stories.json; build Storybook first (for example npm run build-storybook)`,
  );
}

async function readRunning(url: string, fetcher: Fetch): Promise<unknown> {
  const base = storybookBase(url);
  const notAnswering = () =>
    new IdiomError(
      `Storybook is not answering at ${url}; start it (for example npm run storybook) or build it and set staticDir`,
    );
  for (const name of ["index.json", "stories.json"]) {
    let response: Response;
    try {
      response = await fetcher(new URL(name, base), {
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw notAnswering();
    }
    if (response.status === 404) continue;
    if (!response.ok) throw notAnswering();
    try {
      return await response.json();
    } catch {
      throw new IdiomError(`${new URL(name, base)} is not valid JSON`);
    }
  }
  throw new IdiomError(
    `${url} has no index.json or stories.json; is it a Storybook (6.4 or later)?`,
  );
}

/** The stories a Storybook target names, filtered by its globs and tags. */
export async function readStorybookStories(
  target: StorybookTarget,
  projectDirectory: string,
  dependencies: { fetch?: Fetch | undefined } = {},
): Promise<StoryEntry[]> {
  const json =
    target.url === undefined
      ? await readStatic(target, projectDirectory)
      : await readRunning(target.url, dependencies.fetch ?? fetch);
  return filterStories(parseStorybookIndex(json), target);
}

/** The flow with one state per matching story. */
export async function expandStorybookFlow(
  flow: WebFlow & { target: StorybookTarget },
  projectDirectory: string,
  dependencies: { fetch?: Fetch | undefined } = {},
): Promise<WebFlow & { target: StorybookTarget }> {
  const stories = await readStorybookStories(
    flow.target,
    projectDirectory,
    dependencies,
  );
  if (stories.length === 0) {
    const filters = [
      flow.target.include && `include ${flow.target.include.join(", ")}`,
      flow.target.exclude && `exclude ${flow.target.exclude.join(", ")}`,
      flow.target.tags && `tags ${flow.target.tags.join(", ")}`,
    ].filter(Boolean);
    throw new IdiomError(
      filters.length === 0
        ? "the Storybook has no stories"
        : `no stories match ${filters.join("; ")}`,
    );
  }
  const base =
    flow.target.url === undefined
      ? new URL("http://localhost/")
      : storybookBase(flow.target.url);
  return { ...flow, states: storyStates(stories, base) };
}
