import { parse } from "smol-toml";
import { autobuildFeatures } from "./version.js";

/**
 * Autobuild 2 redesigned its configuration: snake_case keys, a flat
 * `[verify].commands`, and no `[finalize]` or `[[merge]]`. This module tells
 * the two schemas apart, names the surfaces that have a 2.x form, and words
 * the refusal the others give on 2.x.
 */
export type AutobuildSchema = "1.x" | "2.x";
export const SHARED_CONFIG = "autobuild.toml";
/** Autobuild 2's personal setup, used instead of the shared file. */
export const PERSONAL_CONFIG = ".autobuild/autobuild.toml";
/** The gate as Autobuild runs it, on either schema. */
export const gateCommand = "idiom check --gate --fail-on major --deferred warn";

export type AutobuildClassification =
  | { kind: "absent" }
  | {
      kind: "schema";
      schema: AutobuildSchema;
      /** The primary config: shared when present, else personal. */
      path: string;
      basis: "keys" | "location" | "version" | "default";
      evidence: string[];
      version?: string;
    }
  | {
      kind: "conflict";
      path: string;
      config: AutobuildSchema;
      installed: AutobuildSchema;
      version: string;
      evidence: string[];
      reason: string;
    };

type Markers = { v1: string[]; v2: string[] };

const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Date);

const V1_SCALARS = [
  "baseBranch",
  "capacity",
  "ticketScanIntervalSeconds",
  "plugins",
];
const V1_TABLES = [
  "finalize",
  "policy",
  "orchestrator",
  "workspace",
  "accounts",
  "store",
  "profiles",
  "pr",
  "upgrade",
  "operator",
];
const V1_ARRAYS = ["merge", "landing", "generated"];
const V1_ROLE_KEYS = [
  "runtime",
  "alternates",
  "sessionBudgetSeconds",
  "account",
];
const V1_TICKET_KEYS = [
  "readyLabels",
  "createLabels",
  "readyAssignee",
  "createAssignee",
  "readyState",
  "claimedState",
  "doneState",
  "triageState",
];
const V2_TABLES = ["director", "runtime", "updates"];
const V2_TICKET_KEYS = [
  "ready_labels",
  "create_labels",
  "ready_assignee",
  "create_assignee",
  "scope_label",
  "poll_interval_seconds",
  "intake_wake",
];

/**
 * The keys only one major accepts, as display strings. 2.x markers are keys
 * the strict 1.x schema rejects. Names under a 1.x open map (roles, verify
 * steps, commands, hooks) are never 2.x markers: a 1.x project may use any.
 */
export function autobuildKeyMarkers(source: string): Markers {
  const v1: string[] = [];
  const v2: string[] = [];
  let document: Record<string, unknown>;
  try {
    document = parse(source);
  } catch {
    return { v1, v2 };
  }
  for (const key of V1_SCALARS) if (document[key] !== undefined) v1.push(key);
  if (document.base_branch !== undefined) v2.push("base_branch");
  if (typeof document.forge === "string") v1.push("forge");
  if (isTable(document.forge)) v2.push("[forge]");
  for (const key of V1_TABLES)
    if (document[key] !== undefined) v1.push(`[${key}]`);
  for (const key of V1_ARRAYS)
    if (document[key] !== undefined) v1.push(`[[${key}]]`);
  for (const key of V2_TABLES) if (isTable(document[key])) v2.push(`[${key}]`);
  if (isTable(document.ui) && document.ui.tui !== undefined) v2.push("ui.tui");
  if (isTable(document.verify))
    for (const [key, value] of Object.entries(document.verify)) {
      if (key === "steps") v1.push("[verify].steps");
      else if (isTable(value)) v1.push(`[verify.${key}]`);
      else if (key === "commands") v2.push("[verify].commands");
    }
  if (isTable(document.commands))
    for (const key of Object.keys(document.commands))
      if (key !== "setup") v1.push(`[commands].${key}`);
  if (isTable(document.roles))
    for (const [name, role] of Object.entries(document.roles)) {
      if (!isTable(role)) continue;
      for (const key of V1_ROLE_KEYS)
        if (role[key] !== undefined) v1.push(`[roles.${name}].${key}`);
      if (role.runner !== undefined) v2.push(`[roles.${name}].runner`);
    }
  if (isTable(document.tickets)) {
    const { source: ticketSource } = document.tickets;
    if (ticketSource === "file" || ticketSource === "hosted")
      v1.push(`[tickets].source = "${ticketSource}"`);
    for (const key of V1_TICKET_KEYS)
      if (document.tickets[key] !== undefined) v1.push(`[tickets].${key}`);
    for (const key of V2_TICKET_KEYS)
      if (document.tickets[key] !== undefined) v2.push(`[tickets].${key}`);
  }
  return { v1, v2 };
}

const schemaOf = ({ v1, v2 }: Markers): AutobuildSchema | undefined =>
  v1.length && !v2.length ? "1.x" : v2.length && !v1.length ? "2.x" : undefined;

/** The schema a config's own keys decide; undefined when none or mixed. */
export function autobuildKeySchema(
  source: string,
): AutobuildSchema | undefined {
  return schemaOf(autobuildKeyMarkers(source));
}

/**
 * Which schema a project's Autobuild uses, from the config's keys and
 * location, with the installed version as the tiebreaker. Clear keys that
 * disagree with the installed version are a conflict, not a guess.
 */
export function classifyAutobuild(input: {
  shared?: string | undefined;
  personal?: string | undefined;
  version?: string | undefined;
}): AutobuildClassification {
  const { shared, personal, version } = input;
  const source = shared ?? personal;
  if (source === undefined) return { kind: "absent" };
  const path = shared === undefined ? PERSONAL_CONFIG : SHARED_CONFIG;
  const markers = autobuildKeyMarkers(source);
  const keyed = markers.v2.length > 0;
  // Only Autobuild 2 reads a config from this location.
  if (personal !== undefined) markers.v2.push(`personal ${PERSONAL_CONFIG}`);
  const config = schemaOf(markers);
  const features = autobuildFeatures(version);
  const installed: AutobuildSchema | undefined = !features.known
    ? undefined
    : features.schema2
      ? "2.x"
      : "1.x";
  const evidence =
    config === "1.x"
      ? markers.v1
      : config === "2.x"
        ? markers.v2
        : [...markers.v1, ...markers.v2];
  if (config && installed && version && config !== installed)
    return {
      kind: "conflict",
      path,
      config,
      installed,
      version,
      evidence,
      reason: `${path} uses the Autobuild ${config} schema (${evidence.slice(0, 3).join(", ")}) but the installed Autobuild is ${version}, which reads the ${installed} schema`,
    };
  return {
    kind: "schema",
    // Without a version, any 2.x key is enough to keep 1.x shapes out.
    schema: config ?? installed ?? (markers.v2.length ? "2.x" : "1.x"),
    path,
    basis: config
      ? config === "2.x" && !keyed
        ? "location"
        : "keys"
      : installed
        ? "version"
        : "default",
    evidence,
    ...(version === undefined ? {} : { version }),
  };
}

/** Whether a project uses the 2.x schema (a conflict is neither schema). */
export const isAutobuild2 = (
  classification: AutobuildClassification | undefined,
): boolean =>
  classification?.kind === "schema" && classification.schema === "2.x";

/** The one 2.x layout wiring writes: the committed `autobuild.toml`. */
export const isAutobuild2Shared = (
  classification: AutobuildClassification | undefined,
): boolean =>
  classification?.kind === "schema" &&
  classification.schema === "2.x" &&
  classification.path === SHARED_CONFIG;

/** Everything Idiom writes for Autobuild 1.x, as named in a refusal. */
export const AUTOBUILD_1_SURFACES = {
  "autobuild-gate": "The Idiom gate step",
  "autobuild-fix": "The Idiom fix step",
  "autobuild-baseline": "The baseline finalize step",
  "autobuild-verifier": "The finding verifier step",
  "autobuild-landing": "The design-review merge rule",
  "autobuild-plan": "The Idiom section in the ab-plan skill",
  "autobuild-implement": "The Idiom section in the ab-implement skill",
  "autobuild-code-review": "The Idiom section in the ab-code-review skill",
} as const;
export type Autobuild1Surface = keyof typeof AUTOBUILD_1_SURFACES;
export const isAutobuild1Surface = (id: string): id is Autobuild1Surface =>
  Object.hasOwn(AUTOBUILD_1_SURFACES, id);

/** The surfaces that also have an Autobuild 2 form. */
export const AUTOBUILD_2_SURFACES: ReadonlySet<Autobuild1Surface> = new Set([
  "autobuild-gate",
] as const);
export const autobuild1OnlySurfaces = (): Autobuild1Surface[] =>
  (Object.keys(AUTOBUILD_1_SURFACES) as Autobuild1Surface[]).filter(
    (surface) => !AUTOBUILD_2_SURFACES.has(surface),
  );

/** Why the gate is not written to a personal 2.x setup, and what to do. */
export const personalGateReason = `The Idiom gate is not wired into a personal Autobuild setup yet (${PERSONAL_CONFIG}); add "${gateCommand}" to [verify].commands there by hand. Nothing was written.`;

/** The named reason every 1.x-only writer gives on a 2.x config. */
export const noAutobuild2Form = (surface: Autobuild1Surface): string =>
  `${AUTOBUILD_1_SURFACES[surface]} has no Autobuild 2 form`;

/** Why a writer must leave this project alone; undefined when it may write. */
export function autobuildRefusal(
  classification: AutobuildClassification | undefined,
  surface: Autobuild1Surface,
):
  | { blocked: "autobuild-2" | "autobuild-conflict"; reason: string }
  | undefined {
  if (classification?.kind === "conflict")
    return {
      blocked: "autobuild-conflict",
      reason: `${AUTOBUILD_1_SURFACES[surface]} was left unchanged: ${classification.reason}.`,
    };
  if (classification?.kind === "schema" && classification.schema === "2.x") {
    if (AUTOBUILD_2_SURFACES.has(surface))
      return isAutobuild2Shared(classification)
        ? undefined
        : { blocked: "autobuild-2", reason: personalGateReason };
    return {
      blocked: "autobuild-2",
      reason: `${noAutobuild2Form(surface)} (${classification.path} uses the Autobuild 2 schema); nothing was written.`,
    };
  }
  return undefined;
}
