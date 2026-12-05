import type { DeterministicCheckId } from "./checks/types.js";
import type { Flow } from "./schemas/flow.js";
import type { FindingSeverity } from "./schemas/severity.js";
import { type SurfaceKind, surfaceKinds } from "./schemas/surface-kind.js";

export {
  type SurfaceKind,
  surfaceKindSchema,
  surfaceKinds,
} from "./schemas/surface-kind.js";

/** Where a state's surface kind came from. */
export type SurfaceKindSource = "state" | "flow" | "default";

export type ResolvedSurfaceKind = {
  kind: SurfaceKind;
  source: SurfaceKindSource;
};

/** The kind a flow's states have when neither the flow nor a state sets one. */
export function defaultSurfaceKind(flow: Flow): SurfaceKind {
  return flow.target.kind === "web" &&
    (flow as { kind?: string }).kind === "published"
    ? "persuade"
    : "operate";
}

/**
 * The surface kind in force for a state: its own `surfaceKind`, else its
 * flow's, else the default. An unknown state id resolves through the flow.
 */
export function resolveSurfaceKind(
  flow: Flow,
  stateId: string,
): ResolvedSurfaceKind {
  const state = (
    flow.states as Array<{ id: string; surfaceKind?: SurfaceKind | undefined }>
  ).find((candidate) => candidate.id === stateId);
  if (state?.surfaceKind !== undefined)
    return { kind: state.surfaceKind, source: "state" };
  if (flow.surfaceKind !== undefined)
    return { kind: flow.surfaceKind, source: "flow" };
  return { kind: defaultSurfaceKind(flow), source: "default" };
}

/** Whether any state in the flow, or the flow itself, declares a kind. */
export function declaresSurfaceKind(flow: Flow): boolean {
  return (
    flow.surfaceKind !== undefined ||
    (flow.states as Array<{ surfaceKind?: SurfaceKind | undefined }>).some(
      (state) => state.surfaceKind !== undefined,
    )
  );
}

/** One sentence per kind: what that surface is for and what good means. */
export const surfaceKindSummary: Record<SurfaceKind, string> = {
  persuade:
    "a marketing, pricing or landing page: it earns expression and one clear call to action, and is judged on whether the pitch lands.",
  operate:
    "an app screen, form, dashboard or editor: it is judged on scanability, consistency and density over expression.",
  read: "a docs page, article or help page: it is judged on a readable measure, clear hierarchy and steady rhythm.",
};

/**
 * Severity by surface kind. Absolute severities per kind, applied only when a
 * state's kind is declared (on the state or its flow). A rule without a row
 * keeps its own severity everywhere. No cell is `info`: a kind never
 * silences a finding.
 */
export const surfaceKindSeverities: Partial<
  Record<DeterministicCheckId, Record<SurfaceKind, FindingSeverity>>
> = {
  "line-length": { persuade: "minor", operate: "minor", read: "major" },
  "primary-region": { persuade: "minor", operate: "major", read: "minor" },
  "alarm-at-rest": { persuade: "minor", operate: "major", read: "minor" },
};

/**
 * The severity a finding of `category` takes on a state of the resolved kind:
 * `base` when the kind is the default or the rule has no row.
 */
export function surfaceKindSeverity(
  category: string,
  base: FindingSeverity,
  resolved: ResolvedSurfaceKind,
): FindingSeverity {
  if (resolved.source === "default") return base;
  const row = (
    surfaceKindSeverities as Record<
      string,
      Record<SurfaceKind, FindingSeverity> | undefined
    >
  )[category];
  return row?.[resolved.kind] ?? base;
}

/** The order kinds are listed in when counts tie. */
export function surfaceKindOrder(kind: SurfaceKind): number {
  return surfaceKinds.indexOf(kind);
}

/** One reviewed state's kind, as summaries and reports show it. */
export type StateSurfaceKind = {
  state: string;
  kind: SurfaceKind;
  source: SurfaceKindSource;
};

/** A finding whose severity its state's declared kind moved. */
export type KindSeverity = {
  fingerprint: string;
  kind: SurfaceKind;
  original: FindingSeverity;
  effective: FindingSeverity;
};

const sourceLabels: Record<SurfaceKindSource, string> = {
  state: "declared on the state",
  flow: "declared on the flow",
  default: "default",
};

/** `operate (declared on the flow)`. */
export function surfaceKindLabel(entry: {
  kind: SurfaceKind;
  source: SurfaceKindSource;
}): string {
  return `${entry.kind} (${sourceLabels[entry.source]})`;
}

/** `Severity by surface kind: minor -> major on read`. */
export function kindSeverityText(entry: {
  kind: SurfaceKind;
  original: FindingSeverity;
  effective: FindingSeverity;
}): string {
  return `Severity by surface kind: ${entry.original} -> ${entry.effective} on ${entry.kind}`;
}

/** Each distinct state of a flow, in order, with its resolved kind. */
export function stateSurfaceKinds(
  flow: Flow,
  states: Iterable<string>,
): StateSurfaceKind[] {
  return [...new Set(states)].map((state) => ({
    state,
    ...resolveSurfaceKind(flow, state),
  }));
}

/**
 * `Surface kinds: operate ×12, read ×2`, most states first; undefined when
 * no state's kind is declared, so undeclared flows print nothing new.
 */
export function surfaceKindCountsLine(
  entries: readonly StateSurfaceKind[] | undefined,
): string | undefined {
  if (entries === undefined) return undefined;
  if (!entries.some((entry) => entry.source !== "default")) return undefined;
  const counts = new Map<SurfaceKind, number>();
  for (const entry of entries)
    counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
  const ordered = [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || surfaceKindOrder(a[0]) - surfaceKindOrder(b[0]),
  );
  return `Surface kinds: ${ordered.map(([kind, count]) => `${kind} ×${count}`).join(", ")}`;
}
