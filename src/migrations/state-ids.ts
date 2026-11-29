import { randomUUID } from "node:crypto";
import {
  access,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, relative } from "node:path";
import { stdin, stdout } from "node:process";
import type { SetupOptions } from "../autobuild/setup.js";
import { createAutobuildDiff } from "../autobuild/wiring.js";
import { tupleCoordinateKey } from "../baseline/coordinate.js";
import { baselineFileSchema } from "../baseline/schema.js";
import {
  baselineDirectory,
  baselinePath,
  pixelBaselineDirectory,
} from "../baseline/store.js";
import { defaultConfirmation } from "../confirmation.js";
import { SAFE_ID, unsafeIds } from "../flows/state-ids.js";
import { combinationStateId, flowSchema } from "../schemas/flow.js";
import { validateProject } from "../validation.js";

export type StateIdRename = {
  flow: string;
  file: string;
  from: string;
  to: string;
};

export type StateIdRenameOutcome =
  | { kind: "none" }
  | {
      kind: "available-noninteractive" | "declined" | "applied";
      renames: StateIdRename[];
      files: string[];
      diff: string;
    }
  | { kind: "manual"; reason: string; renames: StateIdRename[] };

type FileEdit = { path: string; original: string; candidate: string };
type PixelRename = { from: string; to: string };

export type StateIdRenamePlan = {
  renames: StateIdRename[];
  edits: FileEdit[];
  pixels: PixelRename[];
  diff: string;
  /** Flow ids `idiom upgrade` leaves to a hand rename. */
  manual: string[];
};

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** The indent of the first indented line, so a rewrite keeps the file's style. */
function detectIndent(source: string): string | number {
  const match = /^\{\r?\n([ \t]+)\S/.exec(source);
  return match?.[1] ?? 2;
}

function serialize(value: unknown, source: string): string {
  return `${JSON.stringify(value, null, detectIndent(source))}\n`;
}

/** Rewrite matching JSONL lines; every other line stays byte-for-byte. */
function rewriteLines(
  source: string,
  rewrite: (record: Record<string, unknown>) => boolean,
): string {
  return source
    .split("\n")
    .map((line) => {
      if (line.trim() === "") return line;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        return line;
      }
      if (
        record === null ||
        typeof record !== "object" ||
        Array.isArray(record)
      )
        return line;
      return rewrite(record as Record<string, unknown>)
        ? JSON.stringify(record)
        : line;
    })
    .join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Every rename `idiom upgrade` would make for the project's path-unsafe
 * state ids, as candidate file contents. Reads only; throws when a file
 * cannot be rewritten safely.
 */
export async function planStateIdRenames(
  projectDirectory: string,
): Promise<StateIdRenamePlan | undefined> {
  const validated = await validateProject({ project: projectDirectory });
  const issues = await unsafeIds(validated.projectDirectory, validated.flows);
  if (issues.length === 0) return undefined;
  const root = validated.projectDirectory;
  const manual = issues
    .filter((issue) => !issue.renamable)
    .map(
      (issue) =>
        `${issue.file}: ${issue.kind} id ${JSON.stringify(issue.id)} must be renamed by hand (suggested ${JSON.stringify(issue.suggestion)})`,
    );
  const renames: StateIdRename[] = issues
    .filter((issue) => issue.renamable)
    .map((issue) => ({
      flow: issue.flow,
      file: issue.file,
      from: issue.id,
      to: issue.suggestion,
    }));
  const edits: FileEdit[] = [];
  const pixels: PixelRename[] = [];
  const allStateIds = new Map<string, Set<string>>();
  for (const record of validated.flows)
    allStateIds.set(
      record.flow.id,
      new Set(record.flow.states.map((state) => state.id)),
    );
  /** Per flow: every captured state id that changes, combinations included. */
  const mappings = new Map<string, Map<string, string>>();

  for (const record of validated.flows) {
    const flowRenames = renames.filter((item) => item.flow === record.flow.id);
    if (flowRenames.length === 0) continue;
    const byId = new Map(flowRenames.map((item) => [item.from, item.to]));
    const mapping = new Map(byId);
    for (const state of record.flow.states) {
      const combination =
        "combination" in state ? state.combination : undefined;
      const to =
        combination === undefined ? undefined : byId.get(combination.base);
      if (combination !== undefined && to !== undefined)
        mapping.set(state.id, combinationStateId(to, combination.options));
    }
    mappings.set(record.flow.id, mapping);

    // The flow manifest: ids, formerIds, and every reference to them.
    const source = await readFile(record.file, "utf8");
    const raw = JSON.parse(source) as Record<string, unknown>;
    const states = Array.isArray(raw.states) ? raw.states : [];
    const renamed = new Set<unknown>();
    for (const state of states) {
      if (!isRecord(state)) continue;
      const to = typeof state.id === "string" ? byId.get(state.id) : undefined;
      if (to !== undefined) {
        renamed.add(state);
        const former = Array.isArray(state.formerIds) ? state.formerIds : [];
        state.formerIds = [...former, state.id];
        state.id = to;
      }
      const from =
        typeof state.from === "string" ? byId.get(state.from) : undefined;
      if (from !== undefined) state.from = from;
    }
    if (Array.isArray(raw.toggleStates))
      raw.toggleStates = raw.toggleStates.map((id) =>
        typeof id === "string" ? (byId.get(id) ?? id) : id,
      );
    const content = raw.content;
    if (isRecord(content) && Array.isArray(content.patterns))
      for (const pattern of content.patterns)
        if (isRecord(pattern) && typeof pattern.state === "string")
          pattern.state = byId.get(pattern.state) ?? pattern.state;
    // Rebuild each renamed state with `id` then `formerIds` first, as written by hand.
    raw.states = states.map((state) => {
      if (!isRecord(state) || !renamed.has(state)) return state;
      const { id, formerIds, ...rest } = state;
      return { id, formerIds, ...rest };
    });
    const candidate = serialize(raw, source);
    const parsed = flowSchema.safeParse(JSON.parse(candidate));
    if (!parsed.success)
      throw new Error(
        `${relative(root, record.file)}: the renamed manifest does not validate: ${parsed.error.issues[0]?.message ?? "unknown issue"}`,
      );
    edits.push({ path: record.file, original: source, candidate });

    // The flow's baseline and pixel baselines. A flow whose own id is unsafe
    // can never have recorded one.
    if (!SAFE_ID.test(record.flow.id)) continue;
    const baselines = baselineDirectory(root, validated.project);
    const path = baselinePath(baselines, record.flow.id);
    const baselineSource = await readOptional(path);
    if (baselineSource !== undefined) {
      const file = baselineFileSchema.parse(JSON.parse(baselineSource));
      let changed = false;
      const next = {
        ...file,
        records: file.records.map((item) => ({
          ...item,
          tuples: item.tuples
            .map((tuple) => {
              const to = mapping.get(tuple.state);
              if (to === undefined) return tuple;
              changed = true;
              return { ...tuple, state: to };
            })
            .sort((a, b) =>
              tupleCoordinateKey(a).localeCompare(tupleCoordinateKey(b)),
            ),
        })),
      };
      if (changed)
        edits.push({
          path,
          original: baselineSource,
          candidate: `${JSON.stringify(baselineFileSchema.parse(next), null, 2)}\n`,
        });
    }
    const pixelDirectory = pixelBaselineDirectory(baselines, record.flow.id);
    let names: string[] = [];
    try {
      names = await readdir(pixelDirectory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const present = new Set(names);
    for (const name of names)
      for (const [from, to] of mapping)
        if (name.startsWith(`${from}--`)) {
          const target = `${to}${name.slice(from.length)}`;
          if (present.has(target))
            throw new Error(
              `${relative(root, join(pixelDirectory, target))} already exists`,
            );
          pixels.push({
            from: join(pixelDirectory, name),
            to: join(pixelDirectory, target),
          });
        }
  }

  const stateIn = (flow: unknown, state: unknown): string | undefined =>
    typeof flow === "string" && typeof state === "string"
      ? mappings.get(flow)?.get(state)
      : undefined;

  // decisions.jsonl: a design choice names its state.
  const decisionsPath = join(root, ".idiom", "decisions.jsonl");
  const decisions = await readOptional(decisionsPath);
  if (decisions !== undefined) {
    const candidate = rewriteLines(decisions, (record) => {
      const choice = record.designChoice;
      if (!isRecord(choice)) return false;
      const to = stateIn(choice.flow, choice.state);
      if (to === undefined) return false;
      choice.state = to;
      return true;
    });
    if (candidate !== decisions)
      edits.push({ path: decisionsPath, original: decisions, candidate });
  }

  // learned.jsonl: each entry names its flow and state. `import.state` is the
  // source row as written and stays.
  const learnedPath = join(root, ".idiom", "learned.jsonl");
  const learned = await readOptional(learnedPath);
  if (learned !== undefined) {
    const candidate = rewriteLines(learned, (record) => {
      const to = stateIn(record.flow, record.state);
      if (to === undefined) return false;
      record.state = to;
      return true;
    });
    if (candidate !== learned)
      edits.push({ path: learnedPath, original: learned, candidate });
  }

  // rules.json: an override may match a state, with or without its flow.
  const rulesPath = join(root, ".idiom", "rules.json");
  const rules = await readOptional(rulesPath);
  if (rules !== undefined) {
    const value = JSON.parse(rules) as unknown;
    let changed = false;
    if (isRecord(value) && Array.isArray(value.overrides))
      for (const override of value.overrides) {
        if (!isRecord(override) || !isRecord(override.match)) continue;
        const match = override.match;
        if (typeof match.state !== "string") continue;
        let to: string | undefined;
        if (typeof match.flow === "string")
          to = stateIn(match.flow, match.state);
        else {
          const owners = [...mappings].filter(([, map]) =>
            map.has(match.state as string),
          );
          const declaredElsewhere = [...allStateIds].some(
            ([flow, ids]) =>
              !mappings.get(flow)?.has(match.state as string) &&
              ids.has(match.state as string),
          );
          if (owners.length === 1 && !declaredElsewhere)
            to = owners[0]?.[1].get(match.state);
        }
        if (to === undefined) continue;
        match.state = to;
        changed = true;
      }
    if (changed)
      edits.push({
        path: rulesPath,
        original: rules,
        candidate: serialize(value, rules),
      });
  }

  const header = `State id renames: ${renames
    .map((item) => `${item.from} → ${item.to} (flow ${item.flow})`)
    .join(", ")}`;
  const diff = [
    header,
    ...manual,
    ...edits.map((edit) =>
      createAutobuildDiff(
        edit.original,
        edit.candidate,
        relative(root, edit.path),
      ),
    ),
    ...pixels.map(
      (pixel) =>
        `rename ${relative(root, pixel.from)} → ${relative(root, pixel.to)}`,
    ),
  ]
    .filter((part) => part !== "")
    .join("\n");
  return { renames, edits, pixels, diff, manual };
}

async function writeAtomically(path: string, content: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function applyPlan(plan: StateIdRenamePlan): Promise<void> {
  for (const edit of plan.edits)
    if ((await readOptional(edit.path)) !== edit.original)
      throw new Error(`${edit.path} changed during upgrade`);
  for (const pixel of plan.pixels)
    if (!(await exists(pixel.from)) || (await exists(pixel.to)))
      throw new Error(`${pixel.from} changed during upgrade`);
  for (const edit of plan.edits)
    await writeAtomically(edit.path, edit.candidate);
  for (const pixel of plan.pixels) await rename(pixel.from, pixel.to);
}

/**
 * Offer to rename path-unsafe state ids: one yes/no, then the diff and a
 * second confirmation, as for the gate's wiring. Never fails the upgrade:
 * anything unexpected is reported as `manual`.
 */
export async function setupStateIdRenames(
  options: SetupOptions,
): Promise<StateIdRenameOutcome> {
  let plan: StateIdRenamePlan | undefined;
  try {
    if (
      !(await exists(join(options.projectDirectory, ".idiom", "project.json")))
    )
      return { kind: "none" };
    // A project that does not validate has other problems first; `idiom
    // validate` names them, and this step has nothing safe to offer.
    try {
      await validateProject({ project: options.projectDirectory });
    } catch {
      return { kind: "none" };
    }
    plan = await planStateIdRenames(options.projectDirectory);
  } catch (error) {
    return {
      kind: "manual",
      reason: `State ids could not be checked: ${(error as Error).message}`,
      renames: [],
    };
  }
  if (plan === undefined) return { kind: "none" };
  const { renames, diff } = plan;
  if (renames.length === 0)
    return { kind: "manual", reason: plan.manual.join("\n"), renames };
  const files = [
    ...plan.edits.map((edit) => relative(options.projectDirectory, edit.path)),
    ...plan.pixels.map((pixel) => relative(options.projectDirectory, pixel.to)),
  ];
  const offered = { renames, files, diff };
  const ready = plan;
  const apply = async (): Promise<StateIdRenameOutcome> => {
    try {
      await applyPlan(ready);
    } catch (error) {
      return {
        kind: "manual",
        reason: `State ids could not be renamed safely: ${(error as Error).message}`,
        renames,
      };
    }
    return { kind: "applied", ...offered };
  };
  if (options.dryRun) return { kind: "available-noninteractive", ...offered };
  if (options.yes) {
    options.write?.(`${diff}\n`);
    return await apply();
  }
  if (!(options.interactive ?? (options.confirm !== undefined || stdin.isTTY)))
    return { kind: "available-noninteractive", ...offered };
  const confirm = options.confirm ?? defaultConfirmation;
  const manifest = renames[0]?.file ?? ".idiom/flows";
  if (
    !(await confirm({
      kind: "offer-state-id-rename",
      path: manifest,
      prompt: `Rename ${renames.length} path-unsafe state id${renames.length === 1 ? "" : "s"}? [y/N] `,
    }))
  )
    return { kind: "declined", ...offered };
  (options.write ?? ((message) => stdout.write(message)))(`${diff}\n`);
  if (
    !(await confirm({
      kind: "apply-state-id-rename",
      path: manifest,
      diff,
      prompt: "Apply the renames shown above? [y/N] ",
    }))
  )
    return { kind: "declined", ...offered };
  return await apply();
}
