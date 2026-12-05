import { stdin, stdout } from "node:process";
import { isDeepStrictEqual } from "node:util";
import type {
  AutobuildSetupOutcome,
  SetupOptions,
} from "../autobuild/setup.js";
import { createAutobuildDiff } from "../autobuild/wiring.js";
import { defaultConfirmation } from "../confirmation.js";
import { applyWrites, inspect, unchanged } from "../skills/paths.js";
import type { Writer } from "./types.js";

/**
 * The project-level Claude Code hook: the plugin's PostToolUse delivery (the
 * design brief or floor on the first UI edit, then a one-line reminder)
 * without the plugin. The command is static because the file is committed
 * and shared: it finds the project's Idiom at run time and prints nothing,
 * exiting 0, when none is found.
 */
export const CLAUDE_HOOK_PATH = ".claude/settings.json";
export const CLAUDE_HOOK_MATCHER = "^(Edit|Write|MultiEdit)$";
export const CLAUDE_HOOK_TIMEOUT = 10;
export const CLAUDE_HOOK_COMMAND =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, run by sh.
  'b="${CLAUDE_PROJECT_DIR:-.}/node_modules/.bin/idiom"; if [ -x "$b" ]; then "$b" hook post-tool-use; elif command -v idiom >/dev/null 2>&1; then idiom hook post-tool-use; elif command -v npx >/dev/null 2>&1; then npx --no-install --prefer-offline @mattskilly/idiom hook post-tool-use; fi 2>/dev/null || true';
export const CLAUDE_HOOK_REMOVAL =
  "in .claude/settings.json delete the hooks.PostToolUse entry that runs idiom hook post-tool-use";

type Settings = Record<string, unknown>;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a hook command is Idiom's, in any version of the form above. */
export function isIdiomHook(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /\bidiom"?\s+hook\s+post-tool-use\b/.test(command)
  );
}

const handler = () => ({
  type: "command",
  command: CLAUDE_HOOK_COMMAND,
  timeout: CLAUDE_HOOK_TIMEOUT,
});
const idiomHandler = (value: unknown) =>
  isObject(value) && isIdiomHook(value.command);

function parseSettings(source: string): Settings {
  if (source.trim() === "") return {};
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new Error(
      `${CLAUDE_HOOK_PATH} is not plain JSON (${(error as Error).message}); add Idiom's hook by hand`,
    );
  }
  if (!isObject(value))
    throw new Error(`${CLAUDE_HOOK_PATH} is not a JSON object`);
  if (value.hooks !== undefined && !isObject(value.hooks))
    throw new Error(`${CLAUDE_HOOK_PATH}: hooks is not an object`);
  const post = (value.hooks as Settings | undefined)?.PostToolUse;
  if (post !== undefined && !Array.isArray(post))
    throw new Error(`${CLAUDE_HOOK_PATH}: hooks.PostToolUse is not an array`);
  return value;
}

/** Groups holding Idiom's handler, in file order. */
function idiomGroups(settings: Settings): Record<string, unknown>[] {
  const post = (settings.hooks as Settings | undefined)?.PostToolUse;
  if (!Array.isArray(post)) return [];
  return post.filter(
    (group): group is Record<string, unknown> =>
      isObject(group) &&
      Array.isArray(group.hooks) &&
      group.hooks.some(idiomHandler),
  );
}

/** A copy without Idiom's handlers and the containers that removal emptied. */
function withoutIdiom(settings: Settings): Settings {
  const copy = structuredClone(settings);
  const hooks = copy.hooks;
  if (!isObject(hooks) || !Array.isArray(hooks.PostToolUse)) return copy;
  let touched = false;
  const kept: unknown[] = [];
  for (const group of hooks.PostToolUse) {
    if (
      !isObject(group) ||
      !Array.isArray(group.hooks) ||
      !group.hooks.some(idiomHandler)
    ) {
      kept.push(group);
      continue;
    }
    touched = true;
    const rest = group.hooks.filter((entry) => !idiomHandler(entry));
    if (rest.length > 0) kept.push({ ...group, hooks: rest });
  }
  if (!touched) return copy;
  if (kept.length > 0) hooks.PostToolUse = kept;
  else {
    delete hooks.PostToolUse;
    if (Object.keys(hooks).length === 0) delete copy.hooks;
  }
  return copy;
}

function serialize(value: Settings, like: string): string {
  const indent = /^\{\r?\n([ \t]+)\S/.exec(like)?.[1] ?? "  ";
  const newline = like === "" || /\n$/.test(like) ? "\n" : "";
  return `${JSON.stringify(value, null, indent)}${newline}`;
}

const reformatted = (value: Settings, source: string) =>
  source !== "" && serialize(value, source) !== source;

/**
 * Add (or bring current) Idiom's PostToolUse handler. Everything else in the
 * file is kept: a user's handler sharing the group stays, and a stale Idiom
 * handler is replaced in place. Throws (the row is then protected) on files
 * it cannot edit safely.
 */
export function claudeHookWriter(source: string): Writer {
  const original = parseSettings(source);
  const next = structuredClone(original);
  const groups = idiomGroups(next);
  if (groups.length === 0) {
    const hooks = isObject(next.hooks) ? next.hooks : {};
    next.hooks = hooks;
    const post = Array.isArray(hooks.PostToolUse) ? hooks.PostToolUse : [];
    hooks.PostToolUse = post;
    post.push({ matcher: CLAUDE_HOOK_MATCHER, hooks: [handler()] });
  } else {
    let first = true;
    for (const group of groups) {
      const entries = group.hooks as unknown[];
      const alone = entries.every(idiomHandler);
      group.hooks = entries.flatMap((entry) => {
        if (!idiomHandler(entry)) return [entry];
        if (!first) return [];
        first = false;
        return [{ ...(entry as Settings), ...handler() }];
      });
      if (alone && (group.hooks as unknown[]).length > 0)
        group.matcher = CLAUDE_HOOK_MATCHER;
    }
    // A duplicate Idiom-only group emptied above is dropped.
    const hooks = next.hooks as Settings;
    hooks.PostToolUse = (hooks.PostToolUse as unknown[]).filter(
      (group) =>
        !(
          isObject(group) &&
          Array.isArray(group.hooks) &&
          group.hooks.length === 0 &&
          groups.includes(group)
        ),
    );
  }
  if (isDeepStrictEqual(next, original)) return { candidate: source };
  if (!isDeepStrictEqual(withoutIdiom(next), withoutIdiom(original)))
    throw new Error(
      `${CLAUDE_HOOK_PATH} could not be merged without changing other settings`,
    );
  return {
    candidate: serialize(next, source),
    ...(reformatted(original, source)
      ? {
          reason:
            "Claude Code PostToolUse hook: the design brief or floor on the first UI edit, without the plugin (the file is reformatted to standard JSON spacing).",
        }
      : {}),
  };
}

/** Take Idiom's handler out; a file without one is returned unchanged. */
export function claudeHookRemover(source: string): Writer {
  if (source === "") return { candidate: source };
  const original = parseSettings(source);
  const next = withoutIdiom(original);
  if (isDeepStrictEqual(next, original)) return { candidate: source };
  return { candidate: serialize(next, source) };
}

/** For doctor: whether the file holds the current handler. Throws on unreadable files. */
export function claudeHookState(source: string): "wired" | "stale" | "missing" {
  const settings = parseSettings(source);
  if (idiomGroups(settings).length === 0) return "missing";
  return isDeepStrictEqual(
    parseSettings(claudeHookWriter(source).candidate),
    settings,
  )
    ? "wired"
    : "stale";
}

/** Whether `.idiom/project.json` switches the agent hooks off (`agent.hooks: false`). */
export async function hooksSwitchedOff(root: string): Promise<boolean> {
  try {
    const project = await inspect(root, ".idiom/project.json");
    if (project.kind !== "file") return false;
    const value: unknown = JSON.parse(project.content);
    return (
      isObject(value) && isObject(value.agent) && value.agent.hooks === false
    );
  } catch {
    return false;
  }
}

/** The candidate for this project: written, or removed under `agent.hooks: false`. */
export async function claudeHookCandidate(
  root: string,
  source: string,
): Promise<Writer> {
  return (await hooksSwitchedOff(root))
    ? {
        ...claudeHookRemover(source),
        reason:
          "agent.hooks is false in .idiom/project.json: Idiom's hook is removed, not written.",
      }
    : claudeHookWriter(source);
}

/** The JSON a person adds by hand when the file cannot be edited safely. */
export const claudeHookAddition = `${JSON.stringify(
  {
    hooks: {
      PostToolUse: [{ matcher: CLAUDE_HOOK_MATCHER, hooks: [handler()] }],
    },
  },
  null,
  2,
)}\n`;

/**
 * `idiom upgrade`: add (or bring current, or remove under `agent.hooks:
 * false`) the project hook, with the same consent rules as the other
 * upgrade offers.
 */
export async function setupClaudeHook(
  options: SetupOptions,
): Promise<AutobuildSetupOutcome> {
  if (options.skip) return { kind: "skipped" };
  try {
    const root = options.projectDirectory;
    const project = await inspect(root, ".idiom/project.json");
    if (project.kind !== "file") return { kind: "not-detected" };
    const snapshots = new Map<string, string>();
    const settings = await inspect(root, CLAUDE_HOOK_PATH, snapshots);
    if (settings.kind !== "absent" && settings.kind !== "file")
      throw new Error(`${CLAUDE_HOOK_PATH} is not a regular file`);
    const source = settings.kind === "file" ? settings.content : "";
    const { candidate } = await claudeHookCandidate(root, source);
    const diff = createAutobuildDiff(source, candidate, CLAUDE_HOOK_PATH);
    if (!diff) return { kind: "already-wired" };
    const apply = async (): Promise<AutobuildSetupOutcome> => {
      await unchanged(root, snapshots);
      await applyWrites(
        root,
        [{ path: CLAUDE_HOOK_PATH, content: candidate }],
        options.apply,
      );
      return { kind: "applied", diff };
    };
    if (options.dryRun) return { kind: "available-noninteractive", diff };
    if (options.yes) {
      options.write?.(diff);
      return await apply();
    }
    if (
      !(options.interactive ?? (options.confirm !== undefined || stdin.isTTY))
    )
      return { kind: "available-noninteractive", diff };
    (options.write ?? ((message) => stdout.write(message)))(diff);
    if (
      !(await (options.confirm ?? defaultConfirmation)({
        kind: "offer-claude-hook",
        path: CLAUDE_HOOK_PATH,
        diff,
        prompt:
          "Apply this change to Idiom's Claude Code hook in .claude/settings.json (design brief on the first UI edit, no plugin needed)? [y/N] ",
      }))
    )
      return { kind: "declined" };
    return await apply();
  } catch (error) {
    return {
      kind: "manual",
      reason: `${CLAUDE_HOOK_PATH} could not be edited safely: ${(error as Error).message}`,
      addition: claudeHookAddition,
    };
  }
}
