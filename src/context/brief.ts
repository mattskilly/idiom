import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BriefCheck } from "../brief/assertions.js";
import { loadBriefChecks } from "../brief/store.js";
import {
  type InferredComponent,
  inferDesignComponents,
  mergeInferredComponents,
} from "../checks/design-components.js";
import {
  loadTokenDeclarations,
  type TokenDeclarations,
} from "../checks/observe.js";
import { readCorrectionDecisions } from "../decisions/log.js";
import {
  collectStandingProhibitions,
  type StandingProhibition,
} from "../decisions/prohibitions.js";
import { readDecisions } from "../decisions/read.js";
import { designReferences } from "../design/references.js";
import { IdiomError } from "../errors.js";
import { acceptanceText } from "../findings/presentation.js";
import { readLearnedLog } from "../learn/misses.js";
import { reachableProjectStores } from "../report/roots.js";
import {
  anyReportRootExists,
  loadReviewCatalog,
  type ReviewCatalog,
  reportRootsFor,
} from "../review/catalog.js";
import {
  anyTrackerRootExists,
  type FindingLifecycle,
  lineageDecision,
  reduceLifecycles,
  trackerRootsFor,
} from "../review/lifecycle.js";
import { compareFindingNames } from "../review/names.js";
import { effectiveLaw } from "../rulings/effective.js";
import {
  type RulingHealth,
  rulingHealth,
  rulingMissingLines,
  rulingOpenLine,
  rulingUnconfirmedLine,
} from "../rulings/health.js";
import type { Decision } from "../schemas/decision.js";
import { designSourceLabel, designViewSuffix } from "../schemas/design.js";
import type { Flow } from "../schemas/flow.js";
import { type Invariant, invariantLabel } from "../schemas/invariant.js";
import type { LearnedEntry } from "../schemas/learned.js";
import type { ChecksSettings } from "../schemas/project.js";
import type { RuleOverride, Rules } from "../schemas/rules.js";
import type { RulingResolution } from "../schemas/ruling.js";
import {
  resolveSurfaceKind,
  type SurfaceKind,
  surfaceKinds,
} from "../surface-kind.js";
import { readIdiomFloor } from "../templates.js";
import {
  loadFlows,
  loadProjectContext,
  validateNamedFlow,
} from "../validation.js";
import type { GitTopology } from "../verify/baseline.js";
import { parseFloor } from "./floor.js";
import { floorKindLines } from "./floor-kinds.js";

/** Documented hard ceiling on a rendered brief, measured in UTF-8 bytes. */
export const BRIEF_BYTE_CEILING = 12_000;
/** The lowest ceiling a caller may ask for: the header, the whole floor (~4 KB) and every section's skeleton must fit under it. */
export const BRIEF_MIN_CEILING = 6_000;

export const BRIEF_PRECEDENCE =
  "Precedence: this project's design law and recorded rulings come first, then its decisions (standing prohibitions, decided briefs, project rules), then the Idiom design floor at the end, which applies only where the project is silent.";
export const FLOOR_SECTION_TITLE = "Idiom design floor";

export const REVIEW_EVIDENCE_UNAVAILABLE =
  "Review evidence: unavailable in this checkout";
export const TRACKER_STATE_UNAVAILABLE =
  "Tracker state: unavailable in this checkout";
export const CRAFT_NOT_CONFIGURED = "No project craft values configured.";
export const TOKENS_NOT_CONFIGURED =
  "design.tokensFile is not configured; token coverage is unavailable.";

export type BriefProhibition =
  | Omit<Extract<StandingProhibition, { kind: "described" }>, "evidence">
  | Extract<StandingProhibition, { kind: "degraded" }>;

export type BriefAcceptedWork = {
  id: string;
  severity: string;
  category: string;
  surface: string;
  explanation: string;
  acceptance: string[];
  tracker: string;
  verification: string;
};

export type DesignBrief = {
  flow: string | undefined;
  design: string;
  rulings: RulingResolution[];
  product: string;
  tokens: TokenDeclarations;
  rules: RuleOverride[];
  prohibitions: BriefProhibition[];
  accepted: BriefAcceptedWork[];
  evidence: { review: boolean; tracker: boolean };
  /** The project's craft check settings; only configured values render. */
  checks?: ChecksSettings | undefined;
  /** Top-level `checks` keys set in the project's own `.idiom/project.json`. */
  configuredChecks?: string[] | undefined;
  /** Component sizes inferred from the design file (explicit config wins). */
  inferredComponents?: InferredComponent[] | undefined;
  /** Decided design briefs relevant to the flow (all of them project-wide). */
  decidedBriefs?: BriefCheck[] | undefined;
  /** Each state's design references, in manifest order; flow briefs only. */
  designs?: Array<{ state: string; sources: string[] }> | undefined;
  /** The Idiom design floor's lines, rendered last and never truncated. */
  floor?: string[] | undefined;
  /** Floor lines for each surface kind present in scope, most states first. */
  floorKinds?: FloorKindGroup[] | undefined;
  /** The source file the flow was mapped from, with the states it reaches. */
  mappedFrom?: { path: string; states: string[] } | undefined;
  /** Accepted learned corrections: a person's edits Idiom now remembers. */
  corrections?: BriefCorrection[] | undefined;
  /** Whether every ruling the registry names could be read. */
  rulingHealth?: RulingHealth | undefined;
};

export type BriefCorrection = {
  statement: string;
  reason: string;
  humanSha: string;
  originSha: string;
};

export type FloorKindGroup = {
  kind: SurfaceKind;
  /** `<state>` in a flow brief, `<flow>/<state>` project-wide. */
  states: string[];
  /** Whether these are every state in the brief's scope. */
  everyState: boolean;
  lines: string[];
};

/** One group per kind among the labelled states, most states first. */
export function floorKindGroups(
  entries: ReadonlyArray<{ label: string; kind: SurfaceKind }>,
): FloorKindGroup[] {
  const byKind = new Map<SurfaceKind, string[]>();
  for (const entry of entries) {
    const states = byKind.get(entry.kind) ?? [];
    states.push(entry.label);
    byKind.set(entry.kind, states);
  }
  return [...byKind.entries()]
    .sort(
      (left, right) =>
        right[1].length - left[1].length ||
        surfaceKinds.indexOf(left[0]) - surfaceKinds.indexOf(right[0]),
    )
    .map(([kind, states]) => ({
      kind,
      states,
      everyState: byKind.size === 1,
      lines: floorKindLines[kind],
    }));
}

function flowKindEntries(
  flow: Flow,
  label: (state: string) => string,
): Array<{ label: string; kind: SurfaceKind }> {
  return flow.states.map((state) => ({
    label: label(state.id),
    kind: resolveSurfaceKind(flow, state.id).kind,
  }));
}

/** Narrows the kind groups to the states a file maps to. */
function narrowFloorKinds(
  groups: FloorKindGroup[] | undefined,
  states: readonly string[],
): FloorKindGroup[] | undefined {
  if (groups === undefined || states.length === 0) return groups;
  const wanted = new Set(states);
  return floorKindGroups(
    groups.flatMap((group) =>
      group.states
        .filter((state) => wanted.has(state))
        .map((label) => ({ label, kind: group.kind })),
    ),
  );
}

export type ContextDependencies = {
  gitTopology?: GitTopology | undefined;
};

async function requiredDocument(path: string, label: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw new IdiomError(
      `cannot read ${JSON.stringify(label)} for the design brief: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function trackerLabel(lifecycle: FindingLifecycle | undefined): string {
  const ticket = lifecycle?.ticket;
  if (ticket === undefined) return "none";
  if (ticket.state === undefined) return "unknown state";
  return ticket.state === "checkpointed"
    ? "checkpointed, no tracker ticket found"
    : ticket.state;
}

function collectAcceptedWork(
  catalog: ReviewCatalog,
  decisions: readonly Decision[],
  lifecycles: readonly FindingLifecycle[],
  flow: string | undefined,
): BriefAcceptedWork[] {
  const byId = new Map(
    lifecycles.map((lifecycle) => [lifecycle.id, lifecycle] as const),
  );
  const accepted: BriefAcceptedWork[] = [];
  for (const lineage of catalog.lineages) {
    // The same latest-occurrence semantics ticket eligibility uses.
    const decision = lineageDecision(lineage, decisions, lineage.latest);
    if (decision?.decision !== "accept") continue;
    const lifecycle = byId.get(lineage.id);
    if (lifecycle?.verification === "verified-fixed") continue;
    if (lifecycle?.ticket?.state === "done") continue;
    const finding = lineage.latest.finding;
    if (flow !== undefined && finding.flow !== flow) continue;
    accepted.push({
      id: lineage.id,
      severity: finding.severity,
      category: finding.category,
      surface: `${finding.flow}/${finding.state}/${finding.viewport}${finding.colorScheme === undefined ? "" : `/${finding.colorScheme}`}`,
      explanation: finding.explanation,
      acceptance: acceptanceText(finding),
      tracker: trackerLabel(lifecycle),
      verification: lifecycle?.verification ?? "none",
    });
  }
  return accepted.sort((left, right) => compareFindingNames(left.id, right.id));
}

function selectRules(rules: Rules, flow: string | undefined): RuleOverride[] {
  // With no flow the brief is the complete project-wide view, so every
  // flow-specific override is retained and annotated rather than filtered out.
  if (flow === undefined) return rules.overrides;
  return rules.overrides.filter(
    (override) =>
      override.match.flow === undefined || override.match.flow === flow,
  );
}

async function readConfiguredCheckKeys(
  projectDirectory: string,
): Promise<string[]> {
  // loadProjectContext already validated this file; read it again only to see
  // which keys the project set, since the parsed settings carry defaults.
  let keys: string[] = [];
  try {
    keys = configuredCheckKeys(
      JSON.parse(
        await readFile(
          join(projectDirectory, ".idiom", "project.json"),
          "utf8",
        ),
      ),
    );
  } catch {
    // An unreadable file leaves only what the learned log names.
  }
  // `idiom learn` leaves project.json unchanged for a law that equals the
  // default, recording it only in .idiom/learned.jsonl; it is still project
  // law, so the check it configures counts as configured.
  const learned = await readLearnedLog(projectDirectory).catch(() => []);
  return [...new Set([...keys, ...learnedLawCheckKeys(learned)])];
}

export async function collectDesignBrief(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  flow?: string | undefined;
  dependencies?: ContextDependencies | undefined;
}): Promise<DesignBrief & { rulingHealth: RulingHealth }> {
  const context = await loadProjectContext(options);
  const selected =
    options.flow === undefined
      ? undefined
      : await validateNamedFlow(context, options.flow);

  const designSource = await requiredDocument(
    join(context.projectDirectory, context.project.design.designFile),
    context.project.design.designFile,
  );
  const parsedLaw = await effectiveLaw(designSource, context.projectDirectory);
  const product = await requiredDocument(
    join(context.projectDirectory, context.project.design.productFile),
    context.project.design.productFile,
  );
  const tokens = await loadTokenDeclarations(
    context.projectDirectory,
    context.project.design.tokensFile,
    context.project.design.tokens,
  );

  const stores = await reachableProjectStores(
    context.projectDirectory,
    options.dependencies?.gitTopology,
  );
  const { additionalReportRoots, additionalTrackerRoots } = stores;

  const catalog = await loadReviewCatalog({
    project: context.projectDirectory,
    additionalReportRoots,
    additionalTrackerRoots,
  });
  const decisions = await readDecisions(context.projectDirectory);
  const lifecycles = await reduceLifecycles({
    catalog,
    decisions,
    additionalTrackerRoots,
  });

  const decidedBriefs = (
    await loadBriefChecks(context.projectDirectory)
  ).filter((brief) => {
    if (options.flow === undefined) return true;
    const assertions = brief.criteria.flatMap(
      (criterion) => criterion.assertions,
    );
    return (
      assertions.length === 0 ||
      assertions.some((assertion) => assertion.flow === options.flow)
    );
  });

  let kindEntries: Array<{ label: string; kind: SurfaceKind }> = [];
  if (selected !== undefined)
    kindEntries = flowKindEntries(selected.flow, (state) => state);
  else {
    try {
      kindEntries = (await loadFlows(context, undefined)).flatMap(({ flow }) =>
        flowKindEntries(flow, (state) => `${flow.id}/${state}`),
      );
    } catch {
      // A manifest that fails validation yields no kind groups; the brief
      // itself still renders.
    }
  }
  const floorKinds = floorKindGroups(kindEntries);
  const corrections = (await readCorrectionDecisions(context.projectDirectory))
    .filter((record) => record.outcome === "accept")
    .map(
      (record): BriefCorrection => ({
        statement: record.subject.statement,
        reason: record.reason,
        humanSha: record.subject.evidence.humanSha,
        originSha: record.subject.evidence.originSha,
      }),
    );

  return {
    flow: options.flow,
    ...(floorKinds.length === 0 ? {} : { floorKinds }),
    ...(decidedBriefs.length === 0 ? {} : { decidedBriefs }),
    ...(corrections.length === 0 ? {} : { corrections }),
    ...(selected === undefined
      ? {}
      : {
          designs: selected.flow.states.map((state) => ({
            state: state.id,
            sources: designReferences(state).map(
              (reference) =>
                designSourceLabel(reference.source) +
                designViewSuffix(reference),
            ),
          })),
        }),
    floor: parseFloor(await readIdiomFloor()).lines,
    design: parsedLaw.prose,
    rulings: parsedLaw.resolutions,
    rulingHealth: await rulingHealth({
      projectDirectory: context.projectDirectory,
      designFile: context.project.design.designFile,
      designSource,
      gitTopology: options.dependencies?.gitTopology,
    }),
    product,
    tokens,
    rules: selectRules(context.rules, options.flow),
    checks: context.project.checks,
    configuredChecks: await readConfiguredCheckKeys(context.projectDirectory),
    inferredComponents: mergeInferredComponents(
      context.project.checks.components,
      inferDesignComponents(designSource, context.project.design.designFile),
    ),
    prohibitions: collectStandingProhibitions(catalog, decisions).map(
      (prohibition): BriefProhibition => {
        if (prohibition.kind === "degraded") return prohibition;
        const { evidence: _evidence, ...briefProhibition } = prohibition;
        return briefProhibition;
      },
    ),
    accepted: collectAcceptedWork(catalog, decisions, lifecycles, options.flow),
    evidence: {
      // Both markers mean the same thing: the store is absent from this
      // checkout. A present store holding no runs is a genuine answer.
      review: await anyReportRootExists(
        reportRootsFor(context.projectDirectory, additionalReportRoots),
      ),
      tracker: await anyTrackerRootExists(
        trackerRootsFor(context.projectDirectory, additionalTrackerRoots),
      ),
    },
  };
}

type Section = {
  title: string;
  priority: number;
  markers: string[];
  entries: string[][];
  emptyText: string;
  unit: "entries" | "lines";
  spaced: boolean;
};

function documentLines(source: string): string[][] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  while (lines.at(-1) === "") lines.pop();
  return lines.map((line) => [line]);
}

/**
 * Free text recorded elsewhere may carry newlines. An entry line must stay one
 * line, or truncation could cut an entry apart at a boundary the allocator does
 * not know about.
 */
function inline(value: string): string {
  return value.replace(/[ \t]*[\r\n]+[ \t]*/gu, " ").trim();
}

function matchText(match: RuleOverride["match"]): string {
  // Schema-field order, so flow provenance always reads in the same place.
  const fields: Array<[string, string | undefined]> = [
    ["fingerprint", match.fingerprint],
    ["category", match.category],
    ["flow", match.flow],
    ["state", match.state],
    ["rule", match.rule],
  ];
  return fields
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}=${value}`)
    .join(", ");
}

function prohibitionEntry(prohibition: BriefProhibition): string[] {
  const reason = `  Reason: ${
    prohibition.reason === undefined
      ? "No reason recorded"
      : inline(prohibition.reason)
  }`;
  const rejections = `  Rejections: ${prohibition.rejections}`;
  const applies = "  Applies: project-wide, in every flow and state";
  if (prohibition.kind === "degraded") {
    return [
      `- Do not reintroduce the standing rejected pattern identified by fingerprint ${prohibition.fingerprint}; descriptive finding evidence is unavailable.`,
      reason,
      rejections,
      applies,
    ];
  }
  return [
    `- Do not repeat this rejected pattern: ${inline(prohibition.behavior)}`,
    `  Rule: ${inline(prohibition.rule)}`,
    reason,
    rejections,
    applies,
    `  First observed: ${prohibition.surface}`,
  ];
}

function decidedBriefEntry(
  brief: BriefCheck,
  flow: string | undefined,
): string[] {
  const linked = brief.criteria.some(
    (criterion) => criterion.assertions.length > 0,
  );
  return [
    `- ${inline(brief.title)} (.idiom/briefs/${brief.slug}.md)${flow !== undefined && !linked ? " — not linked to a flow" : ""}`,
    `  Decision: ${inline(brief.decision)}`,
    ...(brief.eligible === true
      ? brief.criteria.map(
          (criterion) =>
            `  - ${criterion.assertions.length > 0 ? "[checked] " : ""}${inline(criterion.statement)}`,
        )
      : [`  Not checked: ${inline(brief.eligible.reason)}`]),
  ];
}

function acceptedEntry(work: BriefAcceptedWork): string[] {
  return [
    `- ${work.id} — ${work.severity} ${work.category} in ${work.surface}`,
    `  ${inline(work.explanation)}`,
    "  Acceptance:",
    ...work.acceptance.map((criterion) => `  - ${inline(criterion)}`),
    `  Tracker: ${work.tracker}`,
    `  Verification: ${work.verification}`,
  ];
}

function tokenEntries(tokens: TokenDeclarations): string[][] {
  if (tokens.status === "not-configured") return [];
  const fileEntries =
    tokens.source === "design.tokens"
      ? []
      : Object.entries(tokens.declarations)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([name, value]) => [`${name}: ${inline(value)}`]);
  return [
    ...fileEntries,
    ...(tokens.inline ?? []).map((t) => [
      `${t.name}: ${inline(t.value)}${t.theme === undefined ? "" : ` (theme ${t.theme})`}`,
    ]),
  ];
}

function rulingEntry(ruling: RulingResolution): string[] {
  return [
    `- ${ruling.id} — ${ruling.outcome === "rule" ? inline(ruling.wording as string) : "No rule needed (deliberately left unruled)"}`,
    `  Choice: ${inline(ruling.choiceKey)}`,
    `  Fingerprint: ${ruling.fingerprint}`,
    ...(ruling.reason === undefined
      ? []
      : [`  Reason: ${inline(ruling.reason)}`]),
  ];
}

/** The top-level `checks` keys a project's own `.idiom/project.json` sets. */
export function configuredCheckKeys(rawProject: unknown): string[] {
  if (typeof rawProject !== "object" || rawProject === null) return [];
  const checks = (rawProject as { checks?: unknown }).checks;
  if (typeof checks !== "object" || checks === null || Array.isArray(checks))
    return [];
  return Object.keys(checks);
}

const lawCheckKeys: Record<string, string> = {
  "control-gap": "controlGap",
  "negative-spacing": "negativeSpacing",
  "toolbar-layout": "toolbarLayout",
  "component-content": "componentContent",
  "layout-invariants": "invariants",
  "text-centering": "textCentering",
};

/** The `checks` keys the laws in a learned log configure. */
export function learnedLawCheckKeys(
  entries: ReadonlyArray<Pick<LearnedEntry, "kind" | "target" | "entry">>,
): string[] {
  return entries.flatMap((entry) => {
    const check = entry.target.check;
    if (entry.kind !== "law" || check === undefined) return [];
    // An unscoped centring law sets the project-wide tolerance.
    if (
      check === "text-centering" &&
      typeof entry.entry === "object" &&
      entry.entry !== null &&
      "centeringTolerance" in entry.entry
    )
      return ["centeringTolerance"];
    const key = lawCheckKeys[check];
    return key === undefined ? [] : [key];
  });
}

/**
 * The craft values this project configured, with rule labels, for whoever is
 * writing the UI. Generic craft lives in the Idiom design floor; a line here
 * appears only when its key is set in `.idiom/project.json`, a law in
 * `.idiom/learned.jsonl` configures it, or it comes from `.idiom/glossary.json`
 * or DESIGN.md, so a learned law that equals the default still shows.
 */
export function craftCheckEntries(
  checks: ChecksSettings,
  inferred: InferredComponent[] = [],
  configured: ReadonlySet<string> = new Set(),
): string[][] {
  const entries: string[][] = [];
  if (configured.has("minGap"))
    entries.push([
      `- Neighbouring controls keep at least ${checks.minGap}px between them, a focused field's ring included (adjacent-gap).`,
    ]);
  if (configured.has("centeringTolerance"))
    entries.push([
      `- Single-line labels in chips, buttons and badges sit within ${checks.centeringTolerance}px of their box's vertical centre (text-centering).`,
    ]);
  if (checks.frame.selector !== undefined)
    entries.push([
      `- The page frame (${checks.frame.selector}) stands apart from what surrounds it: a fill at least ${checks.frame.minLuminanceDelta} luminance away, a visible border, or a shadow.`,
    ]);
  for (const component of checks.components) {
    const size =
      component.width === undefined
        ? `${component.height}px high`
        : component.height === undefined
          ? `${component.width}px wide`
          : `${component.width}×${component.height}px`;
    entries.push([
      `- "${component.name}" (${component.selector}) renders at ${size} (±the ${component.tolerance.mode === "tighter" ? "smaller" : "larger"} of ${Math.round(component.tolerance.ratio * 100)}% and ${component.tolerance.px}px per dimension).`,
    ]);
  }
  for (const target of checks.spacingTargets)
    entries.push([
      `- ${"between" in target ? `Between ${target.between.join(" and ")}` : `Within ${target.within}, consecutive visible direct children in DOM order`}: ${target.axis} border-box gap ${target.gap}px (±the ${target.tolerance.mode === "tighter" ? "smaller" : "larger"} of ${target.tolerance.ratio * 100}% and ${target.tolerance.px}px).`,
    ]);
  for (const component of inferred) {
    const size =
      component.width === undefined
        ? `renders ${component.height}px high`
        : component.height === undefined
          ? `renders ${component.width}px wide`
          : `renders at ${component.width}×${component.height}px`;
    entries.push([
      `- "${component.name}" ${size} (inferred from ${component.source}; selector resolved at capture from class or aria-label words "${component.words.join(" ")}"; set checks.components to override).`,
    ]);
  }
  for (const pair of checks.mirrored)
    entries.push([
      `- "${pair.name}": ${pair.a} and ${pair.b} mirror each other — same size, same kind of element (icon or text), same type, each the same distance from the canvas-facing edge of its own panel.`,
    ]);
  // A configured, enabled check states its law, so a learned law that matches
  // the defaults (or only re-enables a check) is still visible to agents.
  if (configured.has("controlGap") && checks.controlGap.enabled)
    entries.push([
      `- Parts inside one control (text runs, icons, nested buttons) keep at least ${checks.controlGap.min}px between them (control-gap).`,
    ]);
  for (const scope of checks.controlGap.scopes ?? [])
    entries.push([
      `- ${scope.name.replace(/[.!?]$/, "")}: inside ${scope.selector}, parts of a control keep at least ${scope.min}px apart (control-gap).`,
    ]);
  if (configured.has("negativeSpacing") && checks.negativeSpacing.enabled) {
    entries.push([
      checks.negativeSpacing.scope === "all"
        ? "- No negative letter- or word-spacing on any painted text (negative-spacing)."
        : "- No negative letter- or word-spacing on interface text: controls, labels, navigation, menus, toolbars and tooltips (negative-spacing).",
    ]);
    for (const selector of checks.negativeSpacing.include)
      entries.push([
        `- No negative letter- or word-spacing on text inside ${selector} (negative-spacing).`,
      ]);
    // State the display exemption in the check's own terms, so agents don't
    // strip intended display tracking to satisfy a stricter rule than exists.
    const { displaySize, displayTracking } = checks.negativeSpacing;
    if (displayTracking < 0)
      entries.push([
        `- Display tracking is the exception: letter-spacing down to ${displayTracking}em is fine on text whose own computed font size is at least ${displaySize}px. Smaller text, tighter tracking and any negative word-spacing still count (negative-spacing).`,
      ]);
  }
  if (configured.has("toolbarLayout") && checks.toolbarLayout.enabled) {
    entries.push([
      `- Toolbars stay on one row; their controls share a vertical centre within ${checks.toolbarLayout.centreTolerance}px and match each other's border, radius and height (toolbar-layout).`,
    ]);
    for (const scope of checks.toolbarLayout.scopes ?? [])
      entries.push([
        scope.law === "one-row"
          ? `- ${scope.name.replace(/[.!?]$/, "")}: ${scope.selector} stays on one row at every width (toolbar-layout).`
          : `- ${scope.name.replace(/[.!?]$/, "")}: inside ${scope.selector}, controls' vertical centres sit within ${scope.tolerance ?? checks.toolbarLayout.centreTolerance}px of each other (toolbar-layout).`,
      ]);
  }
  for (const scope of checks.componentContent?.scopes ?? []) {
    const hover = scope.hoverOnly ?? [];
    entries.push([
      `- ${scope.name.replace(/[.!?]$/, "")}: items of ${scope.selector} show only ${scope.allow.length === 0 ? "nothing" : scope.allow.join(", ")} at rest${hover.length === 0 ? "" : `; ${hover.join(", ")} only on hover or focus`} (component-content).`,
    ]);
  }
  for (const scope of checks.textCentering?.scopes ?? [])
    entries.push([
      `- ${scope.name.replace(/[.!?]$/, "")}: inside ${scope.selector}, single-line labels sit within ${scope.tolerance}px of their box's vertical centre (text-centering).`,
    ]);
  for (const invariant of checks.invariants ?? []) {
    const { name, ...unnamed } = invariant;
    const shape =
      "share" in invariant
        ? `${invariant.share === "width" || invariant.share === "height" ? `one ${invariant.share}` : `one ${invariant.share} edge`} shared by ${invariant.selector}${invariant.within === undefined ? "" : ` inside each ${invariant.within}`}`
        : invariantLabel({
            declaration: unnamed as Invariant,
            origin: { scope: "project", id: "project", index: 0 },
          });
    const tolerance =
      "tolerance" in invariant && invariant.tolerance > 0
        ? ` (within ${invariant.tolerance}px)`
        : "";
    entries.push([
      `- ${name === undefined ? "" : `${name.replace(/[.!?]$/, "")}: `}${shape}${tolerance} (layout-invariants).`,
    ]);
  }
  for (const term of checks.copy.glossary)
    entries.push([
      term.preferred === undefined
        ? `- Do not use the term "${term.term}".`
        : `- Say "${term.preferred}", not "${term.term}".`,
    ]);
  if (checks.copy.locale !== undefined)
    entries.push([`- Spell in ${checks.copy.locale}.`]);
  return entries;
}

function buildSections(brief: DesignBrief): Section[] {
  const reviewMarkers = brief.evidence.review
    ? []
    : [REVIEW_EVIDENCE_UNAVAILABLE];
  return [
    {
      title: "Recorded rulings",
      priority: 0,
      markers: [],
      entries: brief.rulings.map(rulingEntry),
      emptyText: "No design rulings recorded.",
      unit: "entries",
      spaced: true,
    },
    {
      title: "Design law",
      priority: 1,
      markers: [],
      entries: documentLines(brief.design),
      emptyText: "No design law recorded.",
      unit: "lines",
      spaced: false,
    },
    {
      // Distilled judgment is the least replaceable content in the brief, so it
      // is allocated before the prose it was distilled from. Sections render in
      // declaration order regardless.
      title: "Standing prohibitions",
      priority: 0,
      markers: reviewMarkers,
      entries: brief.prohibitions.map(prohibitionEntry),
      emptyText: "No standing rule-scope rejections recorded.",
      unit: "entries",
      spaced: true,
    },
    ...(brief.decidedBriefs === undefined
      ? []
      : [
          {
            // Decisions the requester made; code must honour them.
            title: "Decided design briefs",
            priority: 0,
            markers: [],
            entries: brief.decidedBriefs.map((decided) =>
              decidedBriefEntry(decided, brief.flow),
            ),
            emptyText: "No decided design briefs.",
            unit: "entries" as const,
            spaced: true,
          },
        ]),
    ...(brief.designs === undefined
      ? []
      : [
          {
            // A build must see a missing design before it starts.
            title: "Intended designs",
            priority: 0,
            markers: [],
            entries: [
              [
                `Board and control facts: idiom design show <state> --flow ${brief.flow}`,
              ],
              ...brief.designs.map(({ state, sources }) => [
                `- ${inline(state)}: ${sources.length === 0 ? "no design attached" : inline(sources.join("; "))}`,
              ]),
            ],
            emptyText: "",
            unit: "entries" as const,
            spaced: false,
          },
        ]),
    ...(brief.corrections === undefined
      ? []
      : [
          {
            // A person's own edits of agent work, accepted as taste.
            title: "Remembered corrections",
            priority: 0,
            markers: [],
            entries: brief.corrections.map((correction) => [
              `- ${inline(correction.statement)} (your edit ${correction.humanSha.slice(0, 7)} of agent change ${correction.originSha.slice(0, 7)}) — ${inline(correction.reason)}`,
            ]),
            emptyText: "",
            unit: "entries" as const,
            spaced: false,
          },
        ]),
    ...(brief.checks === undefined
      ? []
      : [
          {
            title: "Craft checks",
            priority: 1,
            markers: [],
            entries: craftCheckEntries(
              brief.checks,
              brief.inferredComponents,
              new Set(brief.configuredChecks ?? []),
            ),
            emptyText: CRAFT_NOT_CONFIGURED,
            unit: "entries" as const,
            spaced: false,
          },
        ]),
    {
      title: "Design tokens",
      priority: 2,
      markers: [],
      entries: tokenEntries(brief.tokens),
      emptyText: TOKENS_NOT_CONFIGURED,
      unit: "entries",
      spaced: false,
    },
    {
      title: "Project rules",
      priority: 2,
      markers: [],
      entries: brief.rules.map((override) => [
        `- ${override.id}: ${
          override.action === "suppress"
            ? "suppress"
            : `severity ${override.severity}`
        } when ${matchText(override.match)} — ${inline(override.reason)}`,
      ]),
      emptyText: "No project rule overrides recorded.",
      unit: "entries",
      spaced: false,
    },
    {
      title: "Accepted work not yet built",
      priority: 3,
      markers: [
        ...reviewMarkers,
        ...(brief.evidence.tracker ? [] : [TRACKER_STATE_UNAVAILABLE]),
      ],
      entries: brief.accepted.map(acceptedEntry),
      emptyText: "No accepted findings are outstanding.",
      unit: "entries",
      spaced: true,
    },
    {
      title: "Product intent",
      priority: 4,
      markers: [],
      entries: documentLines(brief.product),
      emptyText: "No product intent recorded.",
      unit: "lines",
      spaced: false,
    },
  ];
}

function linesCost(lines: readonly string[]): number {
  let total = 0;
  for (const line of lines) total += Buffer.byteLength(line, "utf8") + 1;
  return total;
}

function omissionLine(
  count: number,
  unit: Section["unit"],
  ceiling: number,
): string {
  const noun =
    unit === "lines"
      ? count === 1
        ? "line"
        : "lines"
      : count === 1
        ? "entry"
        : "entries";
  return `(${count} further ${noun} omitted to stay within the ${ceiling}-byte ceiling)`;
}

function renderSection(
  section: Section,
  taken: readonly string[][],
  dropped: number,
  ceiling: number,
): string[] {
  const body: string[] = [];
  for (const entry of taken) {
    if (section.spaced && body.length > 0) body.push("");
    body.push(...entry);
  }
  if (dropped > 0) {
    if (section.spaced && body.length > 0) body.push("");
    body.push(omissionLine(dropped, section.unit, ceiling));
  }
  const content = body.length === 0 ? [section.emptyText] : body;
  return [
    `## ${section.title}`,
    "",
    ...section.markers,
    ...(section.markers.length > 0 ? [""] : []),
    ...content,
    "",
  ];
}

function floorKindBlock(group: FloorKindGroup, groups: number): string[] {
  const shown = group.states.slice(0, 6).join(", ");
  const more = group.states.length - 6;
  const applies =
    groups === 1 && group.everyState
      ? "every state in this scope"
      : `${shown}${more > 0 ? `, and ${more} more` : ""}`;
  return [
    "",
    `### On ${group.kind} surfaces`,
    "",
    `Applies to: ${inline(applies)}`,
    "",
    ...group.lines,
  ];
}

function mappedLine(mapped: { path: string; states: string[] }): string {
  const shown = mapped.states.slice(0, 8).join(", ");
  const more = mapped.states.length - 8;
  return `Mapped from ${inline(mapped.path)}: states ${shown}${more > 0 ? `, and ${more} more` : ""}`;
}

export function renderDesignBrief(
  brief: DesignBrief,
  options: { ceiling?: number | undefined } = {},
): string {
  const ceiling = options.ceiling ?? BRIEF_BYTE_CEILING;
  const sections = buildSections(brief);
  const health = brief.rulingHealth;
  const unconfirmed =
    health === undefined ? undefined : rulingUnconfirmedLine(health);
  const open = health === undefined ? undefined : rulingOpenLine(health);
  // Rulings that cannot be read come before the title: an agent that reads
  // only the first line still learns the law below is incomplete.
  const notices = [
    ...(health === undefined ? [] : rulingMissingLines(health)),
    ...(unconfirmed === undefined ? [] : [unconfirmed]),
  ];
  const header = [
    ...(notices.length === 0 ? [] : [...notices, ""]),
    "# Design brief",
    "",
    `Scope: ${brief.flow === undefined ? "project-wide" : `flow ${brief.flow}`}`,
    ...(brief.mappedFrom === undefined ? [] : [mappedLine(brief.mappedFrom)]),
    ...(open === undefined ? [] : [open]),
    BRIEF_PRECEDENCE,
    "",
    "Findings are measured (a deterministic rule with its measurement), observed (an action or probe with its timing and result), or judged (model critique with stated confidence when supplied). Treat judged findings as suggestions: severity gates count measured and observed findings by default; --fail-on-judged opts judged suggestions in.",
    "",
  ];

  // Reserve headers, markers, and one worst-case omission line per nonempty
  // section first, so law and prohibitions cannot be crowded out by prose and
  // no entry is ever cut apart from its reason.
  // The floor is reserved whole before anything else: it always renders last,
  // complete, and project content is allocated in what remains.
  const floor =
    brief.floor === undefined
      ? []
      : ["", `## ${FLOOR_SECTION_TITLE}`, "", ...brief.floor];
  const fullBrief = `Full brief: \`idiom context${brief.flow === undefined ? "" : ` ${brief.flow}`}\``;
  const lowered = ceiling < BRIEF_BYTE_CEILING;
  let used = linesCost(header) + linesCost(floor);
  if (lowered) used += linesCost(["", fullBrief]);
  for (const section of sections) {
    used += linesCost(renderSection(section, [], 0, ceiling));
    if (section.entries.length > 0) {
      used -= linesCost([section.emptyText]);
      used += linesCost([
        omissionLine(section.entries.length, section.unit, ceiling),
        ...(section.spaced ? [""] : []),
      ]);
    }
  }

  // Surface-kind groups come right after the floor and the section
  // skeletons, before project entries, each whole or not at all.
  const kindGroups = brief.floorKinds ?? [];
  const kindOmission = (kinds: readonly string[]) =>
    `Surface-kind lines omitted for: ${kinds.join(", ")}`;
  const kindBlocks: string[][] = [];
  const omittedKinds: SurfaceKind[] = [];
  if (kindGroups.length > 0) {
    const worstOmission = linesCost([
      "",
      kindOmission(kindGroups.map((group) => group.kind)),
    ]);
    used += worstOmission;
    for (const group of kindGroups) {
      const block = floorKindBlock(group, kindGroups.length);
      const cost = linesCost(block);
      if (used + cost > ceiling) {
        omittedKinds.push(group.kind);
        continue;
      }
      used += cost;
      kindBlocks.push(block);
    }
    if (omittedKinds.length === 0) used -= worstOmission;
  }

  const taken = sections.map(() => [] as string[][]);
  const order = sections
    .map((section, index) => ({ section, index }))
    .sort(
      (left, right) =>
        left.section.priority - right.section.priority ||
        left.index - right.index,
    );
  for (const { section, index } of order) {
    const chosen = taken[index] as string[][];
    for (const entry of section.entries) {
      const cost =
        linesCost(entry) + (section.spaced && chosen.length > 0 ? 1 : 0);
      if (used + cost > ceiling) break;
      used += cost;
      chosen.push(entry);
    }
  }

  const lines = [...header];
  let dropped = 0;
  for (const [index, section] of sections.entries()) {
    const chosen = taken[index] as string[][];
    dropped += section.entries.length - chosen.length;
    lines.push(
      ...renderSection(
        section,
        chosen,
        section.entries.length - chosen.length,
        ceiling,
      ),
    );
  }
  while (lines.at(-1) === "") lines.pop();
  lines.push(...floor);
  for (const block of kindBlocks) lines.push(...block);
  if (omittedKinds.length > 0) {
    lines.push("", kindOmission(omittedKinds));
    dropped += omittedKinds.length;
  }
  if (lowered && dropped > 0) lines.push("", fullBrief);
  return `${lines.join("\n")}\n`;
}

export async function designBriefReport(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  flow?: string | undefined;
  dependencies?: ContextDependencies | undefined;
  ceiling?: number | undefined;
  mappedFrom?: { path: string; states: string[] } | undefined;
}): Promise<{ text: string; rulingHealth: RulingHealth }> {
  const brief = await collectDesignBrief(options);
  const mapped =
    options.mappedFrom === undefined
      ? brief
      : {
          ...brief,
          mappedFrom: options.mappedFrom,
          floorKinds: narrowFloorKinds(
            brief.floorKinds,
            options.mappedFrom.states,
          ),
        };
  return {
    text: renderDesignBrief(mapped, { ceiling: options.ceiling }),
    rulingHealth: brief.rulingHealth,
  };
}
