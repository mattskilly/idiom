import { access, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { IdiomError, setupRefusal } from "../errors.js";
import {
  type JsonPath,
  jsonTextAt,
  removeJsonArrayItem,
  removeJsonMember,
  replaceJsonText,
} from "../learn/json-edit.js";
import { atomicWrite } from "../learn/write.js";
import { removeRuling } from "../rulings/law.js";
import { releaseRulingName } from "../rulings/names.js";
import {
  type LearnedEntry,
  type LearnedKind,
  learnedEntrySchema,
} from "../schemas/learned.js";
import { validateProject } from "../validation.js";
import { ownDraft } from "./learn-dedupe.js";

const LOG_FILE = ".idiom/learned.jsonl";
const PROJECT_FILE = ".idiom/project.json";
const DECISIONS_FILE = ".idiom/decisions.jsonl";

export type LearnUndoResult = {
  id: string;
  kind: LearnedKind;
  flow: string;
  state: string;
  dryRun: boolean;
  /** Files edited, relative to the project. */
  changed: string[];
  /** Files deleted, relative to the project. */
  removed: string[];
  /** Records whose `covered` mark named the undone learn. */
  uncovered: string[];
  /** What undo could not find or could not safely revert. */
  left: Array<{ file: string; reason: string }>;
};

async function optionalText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function lineValue(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The log's lines, the index of the record's line, and the record. */
function findRecord(log: string | undefined, id: string) {
  const lines = (log ?? "").split("\n");
  const index = lines.findIndex((line) => lineValue(line)?.id === id);
  if (index < 0 || !/^learned-[1-9]\d*$/.test(id))
    throw setupRefusal(
      "unknown-learned-id",
      `unknown learned id ${id}`,
      "idiom learn --list shows the recorded ids",
    );
  const record = learnedEntrySchema.safeParse(lineValue(lines[index] ?? ""));
  if (!record.success)
    throw new IdiomError(
      `${id} was written by a newer Idiom; upgrade to undo it`,
    );
  return { lines, index, record: record.data };
}

function valueAt(source: string, path: JsonPath): unknown {
  const text = jsonTextAt(source, path);
  return text === undefined ? undefined : JSON.parse(text);
}

const dotted = (path: JsonPath) => path.map(String).join(".");

/** Where each list a law can append to lives, by the check it configures. */
const lawLists: Record<string, JsonPath> = {
  "control-gap": ["checks", "controlGap", "scopes"],
  "text-centering": ["checks", "textCentering", "scopes"],
  "toolbar-layout": ["checks", "toolbarLayout", "scopes"],
  "layout-invariants": ["checks", "invariants"],
  "component-content": ["checks", "componentContent", "scopes"],
  "negative-spacing": ["checks", "negativeSpacing", "include"],
};

/** The sections a scoped law may have had to turn on. */
const switchable: Record<string, JsonPath> = {
  "toolbar-layout": ["checks", "toolbarLayout"],
  "negative-spacing": ["checks", "negativeSpacing"],
};

/** The list items a record added, and the list they are in. */
function listItems(
  record: LearnedEntry,
  stateIndex: number,
): { path: JsonPath; items: unknown[] } | undefined {
  const { entry } = record;
  switch (record.kind) {
    case "component":
      return { path: ["checks", "components"], items: [entry] };
    case "glossary":
      return { path: ["checks", "copy", "glossary"], items: [entry] };
    case "mirrored":
      return { path: ["checks", "mirrored"], items: [entry] };
    case "invariant":
      return {
        path: ["states", stateIndex, "invariants"],
        items: Array.isArray(entry) ? entry : [entry],
      };
    case "law": {
      const path = lawLists[record.target.check ?? ""];
      if (path === undefined || typeof entry !== "object" || entry === null)
        return undefined;
      if ("include" in entry) return { path, items: [entry.include] };
      return "selector" in entry ? { path, items: [entry] } : undefined;
    }
    default:
      return undefined;
  }
}

/** The keys an unscoped law sets, with the values its record holds. */
function lawValues(record: LearnedEntry): Array<[JsonPath, unknown]> {
  const section: Record<string, JsonPath> = {
    "control-gap": ["checks", "controlGap"],
    "text-centering": ["checks"],
    "negative-spacing": ["checks", "negativeSpacing"],
  };
  const path = section[record.target.check ?? ""];
  return path === undefined || record.entry === null
    ? []
    : Object.entries(record.entry as Record<string, unknown>).map(
        ([key, value]) => [[...path, key], value],
      );
}

/**
 * Reverse a record's config edit in the text of the file it configured. An
 * in-place edit is expected to succeed on any valid JSON; one that does not is
 * reported, never forced.
 */
function undoConfig(
  before: string,
  record: LearnedEntry,
): { after: string; left: string[] } {
  const left: string[] = [];
  const { edit } = record;
  if (edit?.op === "none") return { after: before, left };

  // The state may have moved since: its id, not the recorded index, finds it.
  let stateIndex = -1;
  if (record.kind === "invariant") {
    const states = valueAt(before, ["states"]);
    stateIndex = Array.isArray(states)
      ? states.findIndex((state) => state?.id === record.state)
      : -1;
    if (stateIndex < 0)
      return {
        after: before,
        left: [`state ${record.state} is no longer declared here`],
      };
  }
  const here = (path: JsonPath | undefined): JsonPath | undefined =>
    path === undefined || record.kind !== "invariant"
      ? path
      : path.map((segment, depth) => (depth === 1 ? stateIndex : segment));

  if (edit?.op === "set" && edit.path !== undefined) {
    if (isDeepStrictEqual(valueAt(before, edit.path), edit.value)) {
      const after =
        edit.previous === undefined
          ? removeJsonMember(before, edit.path, edit.created)
          : replaceJsonText(before, edit.path, edit.previous);
      if (after !== undefined) return { after, left };
    }
  }

  let after = before;
  let missing = false;
  const list = listItems(record, stateIndex);
  if (list !== undefined)
    // Newest first: learn appended them in order.
    for (const item of [...list.items].reverse()) {
      const current = valueAt(after, list.path);
      const index = Array.isArray(current)
        ? current
            .map((value) => isDeepStrictEqual(value, item))
            .lastIndexOf(true)
        : -1;
      const removed =
        index < 0
          ? undefined
          : removeJsonArrayItem(
              after,
              list.path,
              index,
              edit?.op === "append" ? here(edit.created) : undefined,
            );
      if (removed === undefined) {
        missing = true;
        left.push(`${dotted(list.path)}: the entry is no longer there`);
      } else after = removed;
    }

  if (edit?.op === "set") {
    const path = dotted(edit.path ?? []);
    if (list === undefined || missing)
      return { after, left: [`${path} changed since; edit it by hand`] };
    left.push(
      `${path}: this learn also changed it (for example turned it on) and it has changed since; revert that by hand`,
    );
  } else if (edit === undefined && record.kind === "law") {
    // Recorded before learn kept what it edited: say what it may have set.
    if (list === undefined) {
      for (const [path, value] of lawValues(record))
        if (isDeepStrictEqual(valueAt(before, path), value))
          left.push(
            `${dotted(path)}: still ${JSON.stringify(value)}; this learn may have set it, and the earlier value was not recorded. Edit it by hand to revert`,
          );
    } else {
      const section = switchable[record.target.check ?? ""];
      if (
        section !== undefined &&
        valueAt(before, [...section, "enabled"]) === true
      )
        left.push(
          `${dotted(section)}.enabled: this learn may have turned it on; recorded before undo could tell`,
        );
    }
  }
  return { after, left };
}

/**
 * `idiom learn --undo <id>`: remove what one learn wrote and nothing else, so
 * it works whatever was learned after it. Anything already gone or changed is
 * reported and left; the log line goes last.
 */
export async function learnUndoCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  id: string;
  dryRun?: boolean | undefined;
}): Promise<LearnUndoResult> {
  const { projectDirectory } = await validateProject(options);
  const absolute = (path: string) => join(projectDirectory, path);
  const log = await optionalText(absolute(LOG_FILE));
  const { lines, index, record } = findRecord(log, options.id);

  /** Each file's new text, in write order; undefined removes the file. */
  const writes = new Map<string, string | undefined>();
  const left: LearnUndoResult["left"] = [];

  if (record.kind === "ruling") {
    const file = record.target.file;
    const name = record.target.rulingId;
    const design = await optionalText(absolute(file));
    const after =
      design === undefined || name === undefined
        ? undefined
        : removeRuling(design, name);
    if (after === undefined)
      left.push({ file, reason: `${name ?? "the ruling"} is no longer there` });
    else writes.set(file, after);
    // `idiom ruling import` copies rulings here, where they are law on their
    // own; one still in force keeps its name so no other ruling gets it.
    const imported = ((await optionalText(absolute(DECISIONS_FILE))) ?? "")
      .split("\n")
      .map(lineValue)
      .some((line) => line?.decision === "ruling" && line.findingId === name);
    if (imported)
      left.push({
        file: DECISIONS_FILE,
        reason: `${name} was also imported here, so it is still design law and keeps its name; delete its line to drop it`,
      });
    else if (name !== undefined) {
      const released = await releaseRulingName(projectDirectory, name);
      if (released !== undefined)
        writes.set(".idiom/ruling-names.json", released);
    }
  } else if (record.kind !== "observation") {
    const file =
      record.kind === "invariant" ? record.target.file : PROJECT_FILE;
    const before = await optionalText(absolute(file));
    if (before === undefined)
      left.push({ file, reason: "the file no longer exists" });
    else {
      const undone = undoConfig(before, record);
      if (undone.after !== before) writes.set(file, undone.after);
      left.push(...undone.left.map((reason) => ({ file, reason })));
    }
  }

  const others = lines.filter((_line, at) => at !== index);
  // Learn names its copy after the record; never delete any other path.
  const copy = record.screenshot;
  if (
    copy !== undefined &&
    new RegExp(`^\\.idiom/learned/${record.id}\\.[a-z0-9]+$`, "i").test(copy) &&
    (await access(absolute(copy)).then(
      () => true,
      () => false,
    ))
  )
    writes.set(copy, undefined);
  const draft = await ownDraft(projectDirectory, record.id);
  if (draft !== undefined) writes.set(draft, undefined);

  const uncovered: string[] = [];
  const kept = others.map((line) => {
    const value = lineValue(line);
    const covered = value?.covered as { by?: unknown } | undefined;
    if (value === undefined || covered?.by !== record.id) return line;
    uncovered.push(String(value.id));
    const { covered: _covered, ...rest } = value;
    return JSON.stringify(rest);
  });
  writes.set(
    LOG_FILE,
    kept.some((line) => line.trim() !== "") ? kept.join("\n") : undefined,
  );

  if (options.dryRun !== true)
    for (const [file, after] of writes)
      if (after === undefined) await rm(absolute(file), { force: true });
      else await atomicWrite(absolute(file), after);

  const files = [...writes];
  return {
    id: record.id,
    kind: record.kind,
    flow: record.flow,
    state: record.state,
    dryRun: options.dryRun === true,
    changed: files.flatMap(([file, after]) =>
      after === undefined ? [] : [file],
    ),
    removed: files.flatMap(([file, after]) =>
      after === undefined ? [file] : [],
    ),
    uncovered,
    left,
  };
}

export function renderLearnUndo(result: LearnUndoResult): string {
  return [
    `${result.dryRun ? "Would undo" : "Undid"} ${result.id} (${result.kind}) on ${result.flow}/${result.state}.`,
    ...(result.changed.length === 0
      ? []
      : [`Changed: ${result.changed.join(", ")}`]),
    ...(result.removed.length === 0
      ? []
      : [`Removed: ${result.removed.join(", ")}`]),
    ...result.uncovered.map((id) => `Cleared: covered mark on ${id}`),
    ...result.left.map(({ file, reason }) => `Left as is: ${file}: ${reason}`),
    result.dryRun ? "Nothing written (--dry-run)." : "Commit these files.",
  ].join("\n");
}
