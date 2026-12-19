import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { readApprovedLooks } from "../approved/store.js";
import type { ChangeSet } from "../changed/git.js";
import {
  type StateIdentity,
  selectChangedStates,
  stateKey,
} from "../changed/select.js";
import { IdiomError } from "../errors.js";
import type { Flow } from "../schemas/flow.js";
import { type Project, resolveGateConfig } from "../schemas/project.js";
import { validateProject } from "../validation.js";
import { unfenced } from "./fence.js";

const execFileAsync = promisify(execFile);

/** An approved control a ticket's text is likely to touch. */
export type ApprovedControlMatch = {
  flow: string;
  state: string;
  control: string;
  /** The ticket says to keep its current design, or links a design. */
  covered: boolean;
};

export type ApprovedControlCandidate = {
  flow: string;
  state: string;
  target: string;
  name: string;
  /** The state's URL pathname, when it has one other than `/`. */
  route?: string | undefined;
};

export const APPROVED_CONTROLS_HEADER = "Approved controls this may touch:";
export const APPROVED_CONTROLS_REMINDER =
  "Say 'keep the current design' for these, or link a design.";

const MIN_NEEDLE = 3;
const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SELECTOR_SHAPED = /[[#.:>=]/;

/** Whether `text` holds `needle` as a whole phrase, case-insensitively. */
function hasPhrase(text: string, needle: string): boolean {
  const trimmed = needle.trim();
  if (trimmed.length < MIN_NEEDLE) return false;
  if (SELECTOR_SHAPED.test(trimmed))
    return text.toLowerCase().includes(trimmed.toLowerCase());
  return new RegExp(
    `(?<![A-Za-z0-9])${escapeRegExp(trimmed)}(?![A-Za-z0-9])`,
    "i",
  ).test(text);
}

function hasRoute(text: string, route: string): boolean {
  return new RegExp(`(?<![\\w/-])${escapeRegExp(route)}(?![\\w-])`, "i").test(
    text,
  );
}

const namesControl = (text: string, control: ApprovedControlCandidate) =>
  hasPhrase(text, control.target) || hasPhrase(text, control.name);

const namesState = (text: string, control: ApprovedControlCandidate) =>
  hasPhrase(text, control.state) ||
  hasPhrase(text, control.state.replace(/[-_]+/g, " ")) ||
  (control.route !== undefined && hasRoute(text, control.route));

const names = (text: string, control: ApprovedControlCandidate) =>
  namesControl(text, control) || namesState(text, control);

const KEEP_PHRASES = [
  /\bkeep(?:s|ing)?\s+(?:the\s+|its\s+|their\s+)?(?:current|existing)\s+(?:design|look|style|styling)\b/i,
  /\b(?:design|look|styling)\s+(?:stays|remains|is)\s+unchanged\b/i,
];
const DESIGN_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?design(?:\*\*)?\s*:\s*\S/i;
const IMAGE = /!\[[^\]]*\]\([^)]+\)/;
const FIGMA = /figma\.com\//i;
const DESIGN_WORD = /\b(?:design|mockup)s?\b/i;
const DESIGN_TARGET =
  /https?:\/\/|\S+\.(?:png|jpe?g|webp|svg|pdf)(?![A-Za-z0-9])/i;
const OWN_REMINDER = /for these, or link a design/i;

/** A line that says to keep the current design, or links a design. */
export function isCoverageLine(line: string): boolean {
  if (OWN_REMINDER.test(line)) return false;
  return (
    KEEP_PHRASES.some((pattern) => pattern.test(line)) ||
    DESIGN_LINE.test(line) ||
    IMAGE.test(line) ||
    FIGMA.test(line) ||
    (DESIGN_WORD.test(line) && DESIGN_TARGET.test(line))
  );
}

const PATH_TOKEN =
  /(?<![\w@.()[\]/-])(?:\.\/)?([\w@.()[\]-]+(?:\/[\w@.()[\]-]+)*\.[A-Za-z0-9]+)(?![\w/])/g;

/**
 * Relative file paths a ticket names: a token with an extension and at least
 * one `/` (or any such token when `bare` is set, for files at a root).
 */
export function ticketPaths(text: string, bare = false): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(PATH_TOKEN)) {
    const token = (match[1] ?? "").replace(/^\.\//, "");
    if (token === "" || /^\.+$/.test(token)) continue;
    if (!bare && !token.includes("/")) continue;
    if (/^\d+(?:\.\d+)+$/.test(token)) continue;
    found.add(token);
  }
  return [...found];
}

/**
 * The approved controls a ticket names (by control, state, route, or a
 * source file mapped to the state), each marked covered when a coverage line
 * names it or names no matched control at all.
 */
export function matchApprovedControls(input: {
  text: string;
  controls: readonly ApprovedControlCandidate[];
  fileStates?: readonly StateIdentity[] | undefined;
}): ApprovedControlMatch[] {
  const fileStates = new Set((input.fileStates ?? []).map(stateKey));
  const seen = new Set<string>();
  const matched: ApprovedControlCandidate[] = [];
  for (const control of input.controls) {
    const key = `${control.flow}\0${control.state}\0${control.target}`;
    if (seen.has(key)) continue;
    if (
      names(input.text, control) ||
      fileStates.has(stateKey({ flow: control.flow, state: control.state }))
    ) {
      seen.add(key);
      matched.push(control);
    }
  }
  const lines = input.text.split(/\r?\n/);
  const coverage = unfenced(lines)
    .map((index) => lines[index] ?? "")
    .filter(isCoverageLine);
  return matched
    .map((control) => ({
      flow: control.flow,
      state: control.state,
      control: control.target,
      covered: coverage.some(
        (line) =>
          names(line, control) || !matched.some((other) => names(line, other)),
      ),
    }))
    .sort(
      (a, b) =>
        a.flow.localeCompare(b.flow) ||
        a.state.localeCompare(b.state) ||
        a.control.localeCompare(b.control),
    );
}

/** The header, one line per uncovered match, and the reminder; [] when none. */
export function renderApprovedControls(
  matches: readonly ApprovedControlMatch[] | undefined,
  indent = "",
): string[] {
  const uncovered = (matches ?? []).filter((match) => !match.covered);
  if (uncovered.length === 0) return [];
  return [
    `${indent}${APPROVED_CONTROLS_HEADER}`,
    ...uncovered.map(
      (match) => `${indent}- ${match.flow} / ${match.state} / ${match.control}`,
    ),
    `${indent}${APPROVED_CONTROLS_REMINDER}`,
  ];
}

export type ApprovedControlMatcher = (
  text: string,
) => Promise<ApprovedControlMatch[]>;

function routeOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    const path = new URL(url, "http://idiom.invalid").pathname.replace(
      /\/+$/,
      "",
    );
    return path === "" ? undefined : path;
  } catch {
    return undefined;
  }
}

async function repositoryRoot(directory: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd: directory, encoding: "utf8" },
    );
    return await realpath(stdout.trim());
  } catch {
    return directory;
  }
}

const inside = (directory: string, file: string) => {
  const path = relative(directory, file);
  return (
    path !== "" &&
    !path.startsWith(`..${sep}`) &&
    path !== ".." &&
    !isAbsolute(path)
  );
};

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isFile() === true;
}

/**
 * A matcher over the project's approved controls; undefined when it has none,
 * so a project without approvals pays nothing. Flows that cannot load leave
 * name and state matching only; a broken approved-looks file still fails.
 */
export async function approvedControlMatcher(
  projectDirectory: string,
): Promise<ApprovedControlMatcher | undefined> {
  const files = await readApprovedLooks(projectDirectory);
  if (!files.some((file) => file.controls.length > 0)) return undefined;
  let flows: Flow[] = [];
  let project: Project | undefined;
  try {
    const validated = await validateProject({ project: projectDirectory });
    flows = validated.flows.map(({ flow }) => flow);
    project = validated.project;
  } catch (error) {
    if (!(error instanceof IdiomError)) throw error;
  }
  const routes = new Map<string, string>();
  for (const flow of flows)
    for (const state of flow.states) {
      const route = routeOf((state as { url?: string }).url);
      if (route !== undefined)
        routes.set(stateKey({ flow: flow.id, state: state.id }), route);
    }
  const controls: ApprovedControlCandidate[] = files.flatMap((file) =>
    file.controls.map((control) => ({
      flow: file.flow,
      state: control.state,
      target: control.target,
      name: control.name,
      route: routes.get(stateKey({ flow: file.flow, state: control.state })),
    })),
  );
  const root = await realpath(projectDirectory);
  let repository: string | undefined;
  return async (text) => {
    let fileStates: StateIdentity[] = [];
    const tokens = ticketPaths(text, true);
    if (project !== undefined && flows.length > 0 && tokens.length > 0) {
      repository ??= await repositoryRoot(root);
      const changed: ChangeSet["files"] = [];
      const paths = new Set<string>();
      for (const token of tokens)
        for (const base of [root, repository]) {
          const absolute = resolve(base, token);
          if (!inside(repository, absolute) || !(await isFile(absolute)))
            continue;
          const path = relative(repository, absolute).replaceAll(sep, "/");
          if (!paths.has(path)) {
            paths.add(path);
            changed.push({ path, absolute });
          }
          break;
        }
      if (changed.length > 0) {
        const selection = await selectChangedStates(
          root,
          flows,
          {
            repository,
            head: "ticket",
            requestedBase: null,
            resolvedBase: "ticket",
            baseReason: "files named in the ticket",
            files: changed,
          },
          { design: project.design, nonUi: resolveGateConfig(project).nonUi },
        );
        fileStates = selection.files
          .filter((file) => file.kind === "route" || file.kind === "import")
          .flatMap((file) => file.states);
      }
    }
    return matchApprovedControls({ text, controls, fileStates });
  };
}
