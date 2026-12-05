import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { RunFailure } from "../errors.js";
import type { FlowRecord, ValidationResult } from "../validation.js";

/** Ids that become path segments: flows, states, viewports. */
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const SAFE_ID_RULE = "use letters, numbers, dot, underscore, or dash";

/**
 * A safe id close to `id`: each run of other characters becomes one `-`,
 * then `-2`, `-3`, … until it is not in `taken`.
 */
export function suggestSafeId(
  id: string,
  taken: ReadonlySet<string>,
  fallback = "state",
): string {
  const mapped = id
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-._]+/, "")
    .replace(/-+$/, "");
  const candidate = mapped === "" ? fallback : mapped;
  if (!taken.has(candidate)) return candidate;
  for (let suffix = 2; ; suffix += 1) {
    const next = `${candidate}-${suffix}`;
    if (!taken.has(next)) return next;
  }
}

export type UnsafeId = {
  kind: "flow" | "state";
  flow: string;
  /** The flow manifest, project-relative. */
  file: string;
  /** `id` for a flow, `states[3].id` for a declared state. */
  path: string;
  id: string;
  suggestion: string;
  /** Only a declared state id; `idiom upgrade` renames it. */
  renamable: boolean;
};

async function declaredStateCount(file: string): Promise<number | undefined> {
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (raw === null || typeof raw !== "object") return undefined;
    const states = (raw as { states?: unknown }).states;
    return Array.isArray(states) ? states.length : 0;
  } catch {
    return undefined;
  }
}

/**
 * Every path-unsafe flow id and state id across validated flows, each with a
 * suggestion unique within its flow. A toggle combination of an unsafe base
 * is left out: renaming the base renames it.
 */
export async function unsafeIds(
  projectDirectory: string,
  records: FlowRecord[],
): Promise<UnsafeId[]> {
  const issues: UnsafeId[] = [];
  for (const record of records) {
    const file = relative(projectDirectory, record.file) || record.file;
    const { flow } = record;
    if (!SAFE_ID.test(flow.id))
      issues.push({
        kind: "flow",
        flow: flow.id,
        file,
        path: "id",
        id: flow.id,
        suggestion: suggestSafeId(flow.id, new Set(), "flow"),
        renamable: false,
      });
    const unsafe = new Set(
      flow.states.filter((state) => !SAFE_ID.test(state.id)).map((s) => s.id),
    );
    if (unsafe.size === 0) continue;
    const declared =
      (await declaredStateCount(record.file)) ?? flow.states.length;
    const taken = new Set(flow.states.map((state) => state.id));
    for (const [index, state] of flow.states.entries()) {
      if (SAFE_ID.test(state.id)) continue;
      const base = "combination" in state ? state.combination?.base : undefined;
      if (base !== undefined && unsafe.has(base)) continue;
      const suggestion = suggestSafeId(state.id, taken);
      taken.add(suggestion);
      const isDeclared = index < declared && base === undefined;
      issues.push({
        kind: "state",
        flow: flow.id,
        file,
        path: isDeclared ? `states[${index}].id` : "states",
        id: state.id,
        suggestion,
        renamable: isDeclared,
      });
    }
  }
  return issues;
}

/** One line per unsafe id, for `idiom validate` and preflight. */
export function unsafeIdLines(issues: UnsafeId[]): string[] {
  return issues.map(
    (issue) =>
      `${issue.file}: ${issue.path}: ${issue.kind} id ${JSON.stringify(issue.id)} is path-unsafe; ${SAFE_ID_RULE}. Suggested: ${JSON.stringify(issue.suggestion)}${issue.renamable ? "" : " (rename the manifest file and its id by hand)"}`,
  );
}

/** `idiom upgrade (renames a+b to a-b)`, or the by-hand instruction. */
export function unsafeIdFix(issues: UnsafeId[]): string {
  const renamable = issues.filter((issue) => issue.renamable);
  if (renamable.length === 0)
    return "rename the flow manifest file and its id by hand to the suggested id";
  return `idiom upgrade (renames ${renamable
    .map((issue) => `${issue.id} to ${issue.suggestion}`)
    .join(", ")})`;
}

/** The preflight refusal for unsafe ids; nothing when every id is safe. */
export async function assertSafeIds(
  validated: ValidationResult,
): Promise<void> {
  const issues = await unsafeIds(validated.projectDirectory, validated.flows);
  if (issues.length === 0) return;
  const [first = "", ...rest] = unsafeIdLines(issues);
  throw new RunFailure({
    stage: "preflight",
    cause: "unsafe-id",
    headline: `config invalid: ${first}`,
    detail: rest.join("\n") || undefined,
    hint: unsafeIdFix(issues),
  });
}
