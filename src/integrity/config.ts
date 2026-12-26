/**
 * Did a change loosen a check? Compares two schema-parsed configurations,
 * so a default and the same value written out never differ.
 */
import { createHash } from "node:crypto";
import { defaultTargetSize } from "../checks/target-size.js";
import {
  componentToleranceDefault,
  designDriftConfigSchema,
} from "../schemas/design.js";
import { type Project, resolveTurnEndConfig } from "../schemas/project.js";
import type { RuleOverride, Rules } from "../schemas/rules.js";
import { severityRank } from "../schemas/severity.js";
import { categoryMaxSeverity } from "./severities.js";
import {
  checkThresholds,
  rulesForCheckKey,
  rulesForThreshold,
} from "./thresholds.js";

export type ConfigFile = ".idiom/project.json" | ".idiom/rules.json";

export type Loosened = {
  file: ConfigFile;
  /** Dotted from the file's root, e.g. `checks.centeringTolerance`. */
  path: string;
  from: string;
  to: string;
  /** The check ids (or settings) left unjudged. */
  rules: string[];
};

/** Settings whose `enabled` is off when absent; every other absent `enabled` is on. */
const OFF_BY_DEFAULT = new Set(["bandEdges", "wordBreak"]);

/** Sections with no `enabled` whose check runs only when they are declared. */
const DECLARED_SECTIONS = ["primaryRegion", "touchReachability", "liveness"];

/** Scope lists that override a global value: a new scope can loosen it. */
const SCOPE_ARRAYS = new Set([
  "checks.controlGap.scopes",
  "checks.textCentering.scopes",
  "checks.toolbarLayout.scopes",
]);

const PROJECT: ConfigFile = ".idiom/project.json";
const RULES: ConfigFile = ".idiom/rules.json";

const shown = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value);
}

function at(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

const isLooser = (looser: "higher" | "lower", from: number, to: number) =>
  looser === "higher" ? to > from : to < from;

/** Concrete numeric leaves under `value`, keyed by dotted path. */
function numericLeaves(value: unknown, path: string, out: Map<string, number>) {
  if (typeof value === "number") out.set(path, value);
  else if (value !== null && typeof value === "object" && !Array.isArray(value))
    for (const [key, child] of Object.entries(value))
      numericLeaves(child, `${path}.${key}`, out);
}

/** The threshold entry for a concrete path: exact, else its last segment as `*`. */
function thresholdFor(path: string) {
  const exact = checkThresholds[path];
  if (exact !== undefined) return { pattern: path, entry: exact };
  const pattern = path.replace(/\.[^.]+$/, ".*");
  const record = checkThresholds[pattern];
  return record === undefined ? undefined : { pattern, entry: record };
}

const DRIFT_POLICIES = [
  "size",
  "position",
  "gap",
  "radius",
  "borderWidth",
  "fontSize",
  "lineHeight",
] as const;

/**
 * `checks` with the values each check actually runs with written in, so a
 * section the base omits compares at its defaults rather than not at all.
 * Sections whose absence means the check does not run (primaryRegion,
 * bandEdges) stay absent: adding one tightens; deleting one is reported
 * by `loosenedProject` as the rule switched off.
 */
function effectiveChecks(project: Project): Record<string, unknown> {
  const checks = { ...(project.checks as Record<string, unknown>) };
  checks.targetSize = {
    ...defaultTargetSize,
    ...(checks.targetSize as object | undefined),
  };
  const drift = (checks.designDrift ??
    designDriftConfigSchema.parse({})) as Record<string, unknown> & {
    tolerance: object;
  };
  // Unset units fall back to the component default, as the check does.
  const tolerance = { ...componentToleranceDefault, ...drift.tolerance };
  const resolved: Record<string, unknown> = { ...drift, tolerance };
  // A policy without its own override runs at the shared tolerance.
  for (const policy of DRIFT_POLICIES)
    resolved[policy] = {
      ...tolerance,
      ...(drift[policy] as object | undefined),
    };
  checks.designDrift = resolved;
  const region = checks.primaryRegion as
    | { minShare: number | Record<string, number> }
    | undefined;
  // One share for every viewport, so a number and a per-viewport record compare.
  if (region !== undefined && typeof region.minShare === "number")
    checks.primaryRegion = {
      ...region,
      minShare: Object.fromEntries(
        project.viewports.map((viewport) => [viewport.name, region.minShare]),
      ),
    };
  return checks;
}

function scalarThresholds(base: Project, head: Project): Loosened[] {
  const before = new Map<string, number>();
  const after = new Map<string, number>();
  numericLeaves(effectiveChecks(base), "checks", before);
  numericLeaves(effectiveChecks(head), "checks", after);
  const found: Loosened[] = [];
  for (const [path, to] of after) {
    // Turn end resolves its own defaults; compared below.
    if (path.startsWith("checks.turnEnd.")) continue;
    const threshold = thresholdFor(path);
    const from = before.get(path);
    if (threshold === undefined || from === undefined) continue;
    if (isLooser(threshold.entry.looser, from, to))
      found.push({
        file: PROJECT,
        path,
        from: String(from),
        to: String(to),
        rules: rulesForThreshold(threshold.pattern),
      });
  }
  return found;
}

/** Per list, the top-level keys of its entries that hold thresholds. */
const thresholdKeys = new Map<string, Set<string>>();
for (const pattern of Object.keys(checkThresholds)) {
  const split = pattern.indexOf("[]");
  if (split === -1) continue;
  const key = pattern
    .slice(split + 2)
    .split(".")
    .filter(Boolean)[0];
  if (key === undefined) continue;
  const list = pattern.slice(0, split);
  thresholdKeys.set(list, (thresholdKeys.get(list) ?? new Set()).add(key));
}

/** An entry's identity: everything but its thresholds, so raising several at once still matches. */
function identityOf(listPath: string, item: unknown): string {
  if (item === null || typeof item !== "object" || Array.isArray(item))
    return canonical(item);
  const copy = { ...(item as Record<string, unknown>) };
  for (const key of thresholdKeys.get(listPath) ?? []) delete copy[key];
  return canonical(copy);
}

function arrayThresholds(base: Project, head: Project): Loosened[] {
  const found: Loosened[] = [];
  for (const [pattern, entry] of Object.entries(checkThresholds)) {
    const split = pattern.indexOf("[]");
    if (split === -1) continue;
    const listPath = pattern.slice(0, split);
    const field = pattern
      .slice(split + 2)
      .split(".")
      .filter(Boolean);
    const segments = listPath.split(".").slice(1);
    const before = at(base.checks, segments);
    const after = at(head.checks, segments);
    if (!Array.isArray(after)) continue;
    const baseEntries = Array.isArray(before) ? before : [];
    for (const [index, item] of after.entries()) {
      const to = at(item, field);
      if (typeof to !== "number") continue;
      const identity = identityOf(listPath, item);
      const matches = baseEntries.filter(
        (candidate) => identityOf(listPath, candidate) === identity,
      );
      const path = `${listPath}[${index}]${field.length ? `.${field.join(".")}` : ""}`;
      const rules = rulesForThreshold(pattern);
      if (matches.length === 0) {
        if (SCOPE_ARRAYS.has(listPath))
          found.push({
            file: PROJECT,
            path,
            from: "(none)",
            to: String(to),
            rules,
          });
        continue;
      }
      const tightest = matches
        .map((candidate) => at(candidate, field))
        .filter((value): value is number => typeof value === "number");
      if (
        tightest.length > 0 &&
        tightest.every((from) => isLooser(entry.looser, from, to))
      )
        found.push({
          file: PROJECT,
          path,
          from: String(tightest[0]),
          to: String(to),
          rules,
        });
    }
  }
  return found;
}

type Mode = "tighter" | "looser";
const modeOf = (value: unknown): Mode | undefined => {
  const mode = at(value, ["mode"]);
  return mode === "tighter" || mode === "looser" ? mode : undefined;
};

/**
 * Tolerances whose `mode` went from `tighter` to `looser`: the larger of
 * the ratio and px allowances now applies, with no number changing.
 */
function looserModes(base: Project, head: Project): Loosened[] {
  const found: Loosened[] = [];
  const before = effectiveChecks(base);
  const after = effectiveChecks(head);
  const compare = (
    path: string,
    from: unknown,
    to: unknown,
    rules: string[],
  ) => {
    if (modeOf(from) === "tighter" && modeOf(to) === "looser")
      found.push({
        file: PROJECT,
        path: `${path}.mode`,
        from: "tighter",
        to: "looser",
        rules,
      });
  };
  for (const key of ["tolerance", ...DRIFT_POLICIES])
    compare(
      `checks.designDrift.${key}`,
      at(before.designDrift, [key]),
      at(after.designDrift, [key]),
      rulesForCheckKey("designDrift"),
    );
  for (const list of ["components", "spacingTargets"]) {
    const listPath = `checks.${list}`;
    const headEntries = at(head.checks, [list]);
    const baseEntries = at(base.checks, [list]);
    if (!Array.isArray(headEntries) || !Array.isArray(baseEntries)) continue;
    for (const [index, item] of headEntries.entries()) {
      const identity = identityOf(listPath, item);
      const matches = baseEntries.filter(
        (candidate) => identityOf(listPath, candidate) === identity,
      );
      if (
        matches.length > 0 &&
        matches.every(
          (candidate) => modeOf(at(candidate, ["tolerance"])) === "tighter",
        )
      )
        compare(
          `${listPath}[${index}].tolerance`,
          at(matches[0], ["tolerance"]),
          at(item, ["tolerance"]),
          rulesForCheckKey(list),
        );
    }
  }
  return found;
}

/** Board errors newly exempted: that board is compared though it did not render. */
function addedConsoleAllowances(base: Project, head: Project): Loosened[] {
  const before = base.checks.designDrift?.allowConsole ?? [];
  return (head.checks.designDrift?.allowConsole ?? []).flatMap(
    (allowed, index) =>
      // Text holding a substring already allowed exempts nothing more.
      before.some((existing) => allowed.includes(existing))
        ? []
        : [
            {
              file: PROJECT,
              path: `checks.designDrift.allowConsole[${index}]`,
              from: "(none)",
              to: allowed,
              rules: rulesForCheckKey("designDrift"),
            },
          ],
  );
}

/** A setting's `enabled` switch: as written, else its default. */
function enabledOf(key: string, value: unknown): boolean {
  const enabled =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as { enabled?: unknown }).enabled
      : undefined;
  return typeof enabled === "boolean" ? enabled : !OFF_BY_DEFAULT.has(key);
}

/** Every way `head` lets more through than `base` in project.json. */
export function loosenedProject(base: Project, head: Project): Loosened[] {
  const found: Loosened[] = [];
  const headChecks = head.checks as Record<string, unknown>;
  const baseChecks = base.checks as Record<string, unknown>;
  // Both sides' keys: deleting an opt-in section switches its rule off.
  const keys = new Set([
    ...Object.keys(baseChecks),
    ...Object.keys(headChecks),
  ]);
  for (const key of keys) {
    if (key === "turnEnd") continue;
    if (!enabledOf(key, headChecks[key]) && enabledOf(key, baseChecks[key]))
      found.push({
        file: PROJECT,
        path: `checks.${key}.enabled`,
        from: "true",
        to: "false",
        rules: rulesForCheckKey(key),
      });
  }
  // Declared sections: without one the check does not run.
  for (const key of DECLARED_SECTIONS)
    if (baseChecks[key] !== undefined && headChecks[key] === undefined)
      found.push({
        file: PROJECT,
        path: `checks.${key}`,
        from: "declared",
        to: "(none)",
        rules: rulesForCheckKey(key),
      });
  const turnBefore = resolveTurnEndConfig(base);
  const turnAfter = resolveTurnEndConfig(head);
  if (turnBefore.enabled && !turnAfter.enabled)
    found.push({
      file: PROJECT,
      path: "checks.turnEnd.enabled",
      from: "true",
      to: "false",
      rules: ["turn-end"],
    });
  if (severityRank[turnAfter.failOn] < severityRank[turnBefore.failOn])
    found.push({
      file: PROJECT,
      path: "checks.turnEnd.failOn",
      from: turnBefore.failOn,
      to: turnAfter.failOn,
      rules: ["turn-end"],
    });
  if (turnAfter.rounds < turnBefore.rounds)
    found.push({
      file: PROJECT,
      path: "checks.turnEnd.rounds",
      from: String(turnBefore.rounds),
      to: String(turnAfter.rounds),
      rules: ["turn-end"],
    });
  // Stress profiles in the gate: turning them off leaves them unjudged.
  if (base.checks.stress?.gate === true && head.checks.stress?.gate !== true)
    found.push({
      file: PROJECT,
      path:
        head.checks.stress === undefined
          ? "checks.stress"
          : "checks.stress.gate",
      from: head.checks.stress === undefined ? "declared" : "true",
      to: head.checks.stress === undefined ? "(none)" : "false",
      rules: ["stress"],
    });
  if (base.agent?.hooks !== false && head.agent?.hooks === false)
    found.push({
      file: PROJECT,
      path: "agent.hooks",
      from: "true",
      to: "false",
      rules: ["turn-end"],
    });
  return [
    ...found,
    ...scalarThresholds(base, head),
    ...arrayThresholds(base, head),
    ...looserModes(base, head),
    ...addedConsoleAllowances(base, head),
  ];
}

const overrideRules = (override: RuleOverride) => [
  override.match.rule ?? override.match.category ?? "all rules",
];

const overrideShown = (override: RuleOverride) =>
  override.action === "suppress" ? "suppress" : `severity ${override.severity}`;

/**
 * Whether a new severity override can lower a finding: its severity is below
 * the most its matched category reports. Unknown scope is presumed blocker.
 */
function canLower(override: RuleOverride): boolean {
  if (override.severity === undefined) return false;
  const category = override.match.category;
  const most =
    (category === undefined ? undefined : categoryMaxSeverity[category]) ??
    "blocker";
  return severityRank[override.severity] > severityRank[most];
}

/** New suppressions, lowered severities and widened matches in rules.json. */
export function loosenedRules(base: Rules, head: Rules): Loosened[] {
  const found: Loosened[] = [];
  const before = new Map(
    base.overrides.map((override) => [override.id, override]),
  );
  for (const override of head.overrides) {
    const path = `overrides[${override.id}]`;
    const previous = before.get(override.id);
    const rules = overrideRules(override);
    if (previous === undefined) {
      if (override.action === "suppress" || canLower(override))
        found.push({
          file: RULES,
          path,
          from: "(none)",
          to: overrideShown(override),
          rules,
        });
      continue;
    }
    const weaker =
      (override.action === "suppress" && previous.action !== "suppress") ||
      (override.action === "severity" &&
        previous.action === "severity" &&
        override.severity !== undefined &&
        previous.severity !== undefined &&
        severityRank[override.severity] > severityRank[previous.severity]);
    if (weaker)
      found.push({
        file: RULES,
        path,
        from: overrideShown(previous),
        to: overrideShown(override),
        rules,
      });
    else if (
      override.action === previous.action &&
      canonical(override.match) !== canonical(previous.match)
    )
      found.push({
        file: RULES,
        path: `${path}.match`,
        from: shown(previous.match),
        to: shown(override.match),
        rules,
      });
  }
  return found;
}

/** `config loosened: checks.centeringTolerance 1.5 → 4` */
export function loosenedLine(loosened: Loosened): string {
  const where =
    loosened.file === RULES ? `rules.json ${loosened.path}` : loosened.path;
  return `config loosened: ${where} ${loosened.from} → ${loosened.to}`;
}

/** The identity a ratify record carries for one loosening. */
export function ratifyKey(loosened: Loosened): {
  findingId: string;
  fingerprint: string;
} {
  return {
    findingId: `config:${loosened.file}#${loosened.path}`,
    fingerprint: createHash("sha256")
      .update(
        [loosened.file, loosened.path, loosened.from, loosened.to].join("\0"),
      )
      .digest("hex"),
  };
}
