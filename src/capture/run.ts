import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { approvedTargetsFor, readApprovedLooks } from "../approved/store.js";
import { briefSelectorsFor } from "../brief/assertions.js";
import { loadBriefChecks } from "../brief/store.js";
import { loadDesignComponents } from "../checks/design-components.js";
import { loadTokenDeclarations } from "../checks/observe.js";
import { linkRecording, recordingKey } from "../checks/temporal-evidence.js";
import { captureDesigns, figmaFrameLoader } from "../design/capture.js";
import { classifyDocument } from "../document.js";
import { IdiomError, RunFailure } from "../errors.js";
import {
  capturePredicateIdentity,
  settingsHash,
} from "../findings/settings.js";
import {
  buildReviewCoverage,
  coverageObservations,
  renderCoverageMarkdown,
} from "../report/coverage.js";
import {
  type Flow,
  isPublishedFlow,
  isStorybookFlow,
  isWebFlow,
} from "../schemas/flow.js";
import {
  effectiveInvariants,
  invariantSelectors,
} from "../schemas/invariant.js";
import {
  type Project,
  productionConfigExample,
  type StressProfile,
} from "../schemas/project.js";
import { storybookBase } from "../storybook/index.js";
import { serveStaticDirectory, storybookProject } from "../storybook/serve.js";
import { stressCaptureTuples, stressNavigationUrl } from "../stress/select.js";
import { IDIOM_VERSION } from "../version.js";
import {
  type ArtifactTuple,
  type CollapsedCombination,
  type CombinationSummary,
  cleanupWorkspace,
  combinationsReport,
  createArtifactWorkspace,
  createSecretScanner,
  publishArtifacts,
  stateCombination,
  tupleRelativeDirectory,
  writeBaselineReport,
  writeCombinationsReport,
  writeTupleArtifacts,
} from "./artifacts.js";
import { createBrowserLauncher } from "./browser.js";
import { createElectronLauncher } from "./electron.js";
import type { CaptureExecutionContext } from "./execution-context.js";
import { mergeExplanations } from "./explanations.js";
import { failureKey } from "./failure.js";
import { type HeapReader, heapWatchdog } from "./heap-watchdog.js";
import {
  type HostRecord,
  measureReadyUrl,
  pressureReasons,
  readHost,
} from "./host-pressure.js";
import { intermediateCaptureTuples } from "./intermediate.js";
import { captureConcurrency, runCaptureLanes } from "./lanes.js";
import { heldStepIndexes, replayKey } from "./loading.js";
import { mergeMotion } from "./motion.js";
import {
  CaptureInterrupted,
  type CaptureLifetime,
  type CaptureOwnership,
  withCaptureOwnership,
} from "./ownership.js";
import {
  bindProjectToPort,
  type PortReservation,
  replaceOrigin,
  requestedPort,
  reservePort,
} from "./port.js";
import type { ProbeRegion } from "./probe.js";
import {
  createFlowProbeBudget,
  FLOW_PROBE_EXHAUSTED,
  type ProbeBudgetLease,
} from "./probe-budget.js";
import { createProbeLedger } from "./probe-ledger.js";
import {
  accumulateProbeRound,
  fillReplays,
  mergePlannedProbe,
  seedCarriedProbe,
} from "./probe-merge.js";
import {
  type OwnedServer,
  type ProcessDependencies,
  type ProductionRuntime,
  prepareProduction,
  runServerBuild,
  runSetupSteps,
  serverAnswers,
  serverRegistryFor,
  startServer,
} from "./process.js";
import { createReplayLedger, type ReplayLedger } from "./replay-ledger.js";
import {
  captureTupleKey,
  resolveStates,
  selectViewports,
  snapshotSource,
} from "./resolve.js";
import { type CaptureRunBudget, RUN_BUDGET_EXHAUSTED } from "./run-budget.js";
import { installArtifactTree } from "./run-lifecycle.js";
import {
  type RunRecord,
  runRecordSchema,
  type TupleSteps,
} from "./run-record.js";
import {
  type CaptureScope,
  type Coordinate,
  coordinate,
  probeCoordinates,
  resolveCaptureScope,
} from "./scope.js";
import {
  leftoverServerMessage,
  reapLeftoverServers,
} from "./server-registry.js";
import { isSpilled, payloadBytes, type Spilled, TupleSpill } from "./spill.js";
import { StateBudgets, type StateExpiry } from "./state-budget.js";
import { resolveStorageStates } from "./storage-state.js";
import { mergeTimelines, withTimelineIds } from "./timeline.js";
import { type ControlTiming, skipped, slowestControls } from "./timings.js";
import type {
  BrowserLauncher,
  BrowserSession,
  CaptureRunResult,
  CaptureTupleSelection,
  CspViolation,
  ElectronLauncher,
  ElectronSession,
  MetadataUrl,
  ParkedResult,
  ProbeProgress,
  ProductionBuild,
  RetainedResult,
  SelectedColorScheme,
  SelectedViewport,
  TupleFailure,
  TupleResult,
} from "./types.js";
import { resolveWebHealth } from "./web-steps.js";

/** The whole run's wall-clock target the flow probe budget is sized against. */
export const PROBE_WALL_TARGET_MS = 400_000;
/** Wall time kept back for merging, artifacts and checks after probing. */
const PROBE_WALL_RESERVE_MS = 20_000;
/** Smallest per-lane allowance worth a follow-up probe round. */
const PROBE_MIN_ROUND_MS = 10_000;

export type CaptureDependencies = CaptureLifetime & {
  browserLauncher?: BrowserLauncher | undefined;
  readHost?: typeof readHost | undefined;
  /** Injectable V8 heap sample; monitoring remains best effort. */
  readHeap?: HeapReader | undefined;
  measureReadyUrl?: typeof measureReadyUrl | undefined;
  attemptTimeouts?: Partial<import("./types.js").AttemptTimeouts> | undefined;
  onProbeProgress?: ((event: ProbeProgress) => void) | undefined;
  /** Run lifecycle notices (interruptions, the probe's idle-host retry); the CLI writes them to stderr. */
  onLifecycleDiagnostic?: ((message: string) => void) | undefined;
  /** Injectable sleep for the probe's idle-host wait. */
  sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
  /** One line per server an earlier, killed run left behind and this run stopped. */
  onLeftoverServer?: ((message: string) => void) | undefined;
  electronLauncher?: ElectronLauncher;
  process?: ProcessDependencies;
  inheritedEnvironment?: NodeJS.ProcessEnv;
  now?: (() => Date) | undefined;
  monotonicNow?: () => number;
  /** Overrides PROBE_WALL_TARGET_MS. */
  probeWallTargetMs?: number | undefined;
  /**
   * The flow's web-step replay ledger; null replays every web step at every
   * state that shows it (the behaviour before the ledger).
   */
  replayLedger?: ReplayLedger | null | undefined;
  snapshotSource?: typeof snapshotSource;
  createArtifactWorkspace?: typeof createArtifactWorkspace | undefined;
  /** Recorded Figma API responses in tests. */
  figma?: import("../design/figma/client.js").FigmaDependencies | undefined;
};

function derivedTextTransform(
  navigationUrl: string,
  metadataUrl: MetadataUrl,
  aliases: string[] = [],
): DerivedTransform {
  if (metadataUrl.kind !== "setup-stdout") return (value) => value;
  const path = templatePath(metadataUrl.template);
  const replacements = new Map<
    string,
    {
      value: string;
      segment: boolean;
      distinctive: boolean;
      selectorOnly?: boolean;
    }
  >();
  const json = (value: string) => JSON.stringify(value).slice(1, -1);
  const amp = (value: string) => value.replaceAll("&", "&amp;");
  const htmlText = (value: string) =>
    amp(value).replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const htmlAttribute = (value: string) =>
    htmlText(value).replaceAll('"', "&quot;");
  const html = (value: string) => htmlAttribute(value).replaceAll("'", "&#39;");
  const forms = [
    (value: string) => value,
    json,
    // Text, browser attributes and framework attributes escape different
    // quote sets. Embedded JSON can appear inside any of these contexts.
    ...[amp, htmlText, htmlAttribute, html].flatMap((serialize) => [
      serialize,
      (value: string) => serialize(json(value)),
      (value: string) => json(serialize(value)),
    ]),
  ];
  const add = (candidate: string, replacement: string, segment = false) => {
    const distinctive = segment && distinctiveSegment(candidate);
    for (const form of forms) {
      const key = form(candidate);
      if (key && !replacements.has(key))
        replacements.set(key, {
          value: form(replacement),
          segment,
          distinctive,
        });
    }
    if (!segment) return;
    // Capture builds id and class selectors with CSS.escape, so a segment
    // with a leading digit or punctuation (9f8e7d-booking, v1.2) is stored
    // escaped (#\39 f8e7d-booking-panel). Both escaped spellings, at the
    // start of an identifier and inside one, map to the placeholder that
    // markup writes, so the selector and dom.html agree.
    for (const key of [cssEscape(candidate), cssEscape(candidate, false)])
      if (key !== candidate && !replacements.has(key))
        replacements.set(key, {
          value: replacement,
          segment,
          distinctive,
          selectorOnly: true,
        });
  };
  // Keep stable output intact when later probe rounds sanitize it again,
  // even if a route segment is also part of the state/template name.
  add(metadataUrl.template, metadataUrl.template);
  if (path !== "/") add(path, path);
  for (const url of [navigationUrl, ...aliases]) {
    add(url, metadataUrl.template);
    const { pathname } = new URL(url);
    if (pathname !== "/") add(pathname, path);
    // Split before decoding: an encoded slash belongs to one parameter.
    for (const segment of pathname.split("/")) {
      if (!segment) continue;
      add(segment, path, true);
      try {
        add(decodeURIComponent(segment), path, true);
      } catch {
        // Malformed escapes still have an exact encoded spelling to protect.
      }
    }
  }
  const matcher = (mode: DerivedMode) =>
    new RegExp(
      [...replacements.entries()]
        .filter(([, entry]) => mode !== "url" || !entry.segment)
        .filter(([, entry]) => mode === "selector" || !entry.selectorOnly)
        .sort(([a], [b]) => b.length - a.length)
        .map(([candidate, entry]) => {
          const literal = candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          if (!entry.segment) return literal;
          // In a selector, a token at the start of a compound (after a
          // combinator, comma, paren or path slash) is a tag name such as b
          // in body[0]/b[0]. Markup never rewrites tag names, so selectors
          // leave them too and the two spellings agree.
          const selectorTag = mode === "selector" ? "(?<=[^\\s>+~,(/])" : "";
          // A slug-like segment is redacted even when glued to neighbouring
          // text (joined text such as private-slugBold), and in selectors
          // inside class names, ids and unquoted attribute values
          // (.private-slug-card). A segment glued after a hyphen inside a
          // custom tag name (my-private-slug) is redacted in the selector but
          // not in markup: a harmless disagreement on the private side.
          // Short or letters-only segments (janedoe, book) still match only
          // as whole tokens, so book never rewrites .booking-card.
          if (entry.distinctive && mode === "text") return literal;
          if (entry.distinctive && mode === "selector")
            return `${selectorTag}${literal}`;
          // A bare parameter is a complete token, not part of an ordinary
          // word, CSS identifier or percent escape (e.g. b in block/available).
          return `(?<![\\p{L}\\p{N}_%\\-])${selectorTag}${literal}(?![\\p{L}\\p{N}_%\\-])`;
        })
        .join("|"),
      "gu",
    );
  const matchers = {
    text: matcher("text"),
    url: matcher("url"),
    selector: matcher("selector"),
  };
  // One pass over the original text prevents overlaps and replacement text
  // from being consumed by a later segment replacement.
  const replace = (value: string, mode: Exclude<DerivedMode, "markup">) =>
    value.replace(
      matchers[mode],
      (match) => replacements.get(match)?.value ?? match,
    );
  // A quoted string in a selector is an attribute value (or a text argument),
  // the same text markup mode redacts in dom.html. It takes text rules, so
  // aria-label="Open private-slug" agrees across both spellings; spaces,
  // commas and parens inside it never mark a tag name.
  const quoted = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;
  const transform = (
    value: string,
    mode: Exclude<DerivedMode, "markup"> = "text",
  ) => {
    if (mode !== "selector") return replace(value, mode);
    let out = "";
    let last = 0;
    for (const match of value.matchAll(quoted)) {
      out += replace(value.slice(last, match.index), "selector");
      out += replace(match[0], "text");
      last = match.index + match[0].length;
    }
    return out + replace(value.slice(last), "selector");
  };
  return (value, mode = "text") =>
    mode === "markup"
      ? mapMarkup(value, (text) => transform(text))
      : transform(value, mode);
}

/**
 * CSS.escape (CSSOM serialize-an-identifier), which Node lacks. With start
 * false it spells the value as it appears inside an identifier, where a
 * leading digit or hyphen needs no escape.
 */
function cssEscape(value: string, start = true): string {
  const chars = [...value];
  return chars
    .map((char, index) => {
      const code = char.codePointAt(0) ?? 0;
      const hex = () => `\\${code.toString(16)} `;
      if (code === 0) return "\uFFFD";
      if ((code >= 0x1 && code <= 0x1f) || code === 0x7f) return hex();
      if (start && /\d/.test(char)) {
        if (index === 0) return hex();
        if (index === 1 && chars[0] === "-") return hex();
      }
      if (start && index === 0 && char === "-" && chars.length === 1)
        return "\\-";
      if (code >= 0x80 || /[-_0-9A-Za-z]/.test(char)) return char;
      return `\\${char}`;
    })
    .join("");
}

/**
 * A route segment distinctive enough to redact anywhere in stored text, even
 * glued to other words: at least 6 code points (so b or a%2Fb stay tokens) and
 * at least one non-letter (so ordinary route words like book never rewrite
 * booking). Slugs and ids such as private-slug or offer-k2j3h4 qualify.
 */
function distinctiveSegment(candidate: string): boolean {
  return [...candidate].length >= 6 && /[^\p{L}]/u.test(candidate);
}

/**
 * The path of a metadata URL template, read from its raw text. Template
 * placeholders are display text, and URL pathname serialization would
 * percent-encode their braces.
 */
function templatePath(template: string): string {
  const path = template
    .replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, "")
    .split(/[?#]/, 1)[0];
  return path === undefined || path === "" ? "/" : path;
}

type DerivedMode = "text" | "url" | "selector" | "markup";
type DerivedTransform = (value: string, mode?: DerivedMode) => string;

const rawTextElements = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
]);

/**
 * Transform an HTML string's text and attribute values while leaving tag and
 * attribute names alone, so a route value spelled like a tag (b, p, button)
 * never rewrites the markup itself.
 */
function mapMarkup(html: string, text: (value: string) => string): string {
  const tag = /<(\/?)([A-Za-z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)(>|$)/y;
  const attribute =
    /([^\s"'>/=]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)|[^\s"'>/=]+|[\s\S]/g;
  let out = "";
  let textStart = 0;
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open === -1) break;
    tag.lastIndex = open;
    const match = tag.exec(html);
    if (!match) {
      index = open + 1;
      continue;
    }
    const [, close = "", name = "", attributes = "", end = ""] = match;
    out += text(html.slice(textStart, open));
    out += `<${close}${name}${attributes.replace(
      attribute,
      (whole, attributeName?: string, equals?: string, value?: string) =>
        value === undefined ? whole : `${attributeName}${equals}${text(value)}`,
    )}${end}`;
    index = textStart = tag.lastIndex;
    if (!close && rawTextElements.has(name.toLowerCase())) {
      // Script and style bodies are text even when they contain `<b`.
      const closing = new RegExp(`</${name}[\\s/>]`, "iy");
      let body = index;
      for (; body < html.length; body++) {
        if (html[body] !== "<") continue;
        closing.lastIndex = body;
        if (closing.test(html)) break;
      }
      index = body;
    }
  }
  return out + text(html.slice(textStart));
}

type StringMap = (value: string, field?: string, measured?: boolean) => string;

// Bare route values belong in captured text/identities, not measurement enums,
// tag/role names, computed CSS, engine ids or other structural string fields.
const structuralFields = new Set([
  "status",
  "source",
  "kind",
  "type",
  "timing",
  "direction",
  "cause",
  "align",
  "of",
  "mode",
  "basis",
  "resourceType",
  "outcome",
  "iterations",
  "side",
  "trigger",
  "policy",
  "timeoutScope",
  "axis",
  "matchedBy",
  "cut",
  "role",
  "scope",
  "action",
  "strategy",
  "pointer",
  "hover",
  "purpose",
  "effects",
  "truncated",
  "method",
  "tag",
  "property",
  "properties",
  "border",
  "authoredProperties",
  "appearance",
  "cursor",
  "haspopup",
  "state",
  "transition",
  "animation",
  "transform",
  "pseudoElement",
  "fontSize",
  "fontWeight",
  "family",
  "format",
  "used",
  "sourceAction",
  "controlId",
  "timelineId",
  "structuralPath",
  "legacyRenderedPath",
  "stableIslandPath",
  "contentType",
]);

// Axe's fixed report keys are structure; additional keys in rule data can be
// page-derived (unlike the strict observation/timeline schemas).
const axeFields = new Set([
  "testEngine",
  "testRunner",
  "testEnvironment",
  "timestamp",
  "url",
  "toolOptions",
  "inapplicable",
  "incomplete",
  "passes",
  "violations",
  "id",
  "impact",
  "tags",
  "description",
  "help",
  "helpUrl",
  "nodes",
  "any",
  "all",
  "none",
  "html",
  "target",
  "failureSummary",
  "summary",
  "data",
  "message",
  "relatedNodes",
  "name",
  "version",
  "userAgent",
  "windowWidth",
  "windowHeight",
  "orientationAngle",
  "orientationType",
  "result",
  "type",
  "status",
  "kind",
]);

function mapStrings(
  value: unknown,
  map: StringMap,
  field?: string,
  mapKey?: StringMap,
  parent?: string,
  measured = false,
): unknown {
  if (typeof value === "string") return map(value, field, measured);
  if (Array.isArray(value))
    return value.map((entry) =>
      mapStrings(entry, map, field, mapKey, parent, measured),
    );
  if (value !== null && typeof value === "object") {
    // These subtrees contain measured CSS/configuration, not route text.
    const measuredValues =
      measured ||
      field === "styles" ||
      field === "tokens" ||
      ["testEngine", "testRunner", "testEnvironment", "toolOptions"].includes(
        field ?? "",
      ) ||
      "transitionProperty" in value;
    return linkRecording(
      {
        ...Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [
            // Screenshot rects are a selector-keyed dictionary. Fixed schema
            // property names remain intact; these keys follow their selectors.
            field === "rects" && parent === "screenshot"
              ? map(key, "selector")
              : (mapKey?.(key) ?? key),
            mapStrings(
              entry,
              map,
              field === "attributes" ? undefined : key,
              mapKey,
              field,
              measuredValues,
            ),
          ]),
        ),
      },
      recordingKey(value),
    );
  }
  return value;
}

function mapCsp(
  csp: CspViolation,
  map: (value: string) => string,
): CspViolation {
  const optional = (value: string | undefined) =>
    value === undefined ? undefined : map(value);
  return {
    ...csp,
    blocked: map(csp.blocked),
    documentUrl: map(csp.documentUrl),
    element: optional(csp.element),
    frame: optional(csp.frame),
    sample: optional(csp.sample),
    sourceFile: optional(csp.sourceFile),
  };
}

/**
 * The first development-server sign in selected-tuple order, as the
 * optional `devServer` scope field; empty when no tuple saw one.
 */
export function devServerRecord(
  tuples: ReadonlyArray<
    Pick<
      ArtifactTuple<ParkedResult>,
      "state" | "viewport" | "colorScheme" | "result"
    >
  >,
  selected: readonly Coordinate[],
): { devServer?: NonNullable<RunRecord["devServer"]> } {
  const key = (tuple: Coordinate) =>
    `${tuple.state}/${tuple.viewport}/${tuple.colorScheme}`;
  const order = new Map(selected.map((tuple, index) => [key(tuple), index]));
  const seen = tuples
    .flatMap((tuple) => {
      const sign =
        tuple.result?.ok === true ? tuple.result.devServer : undefined;
      if (sign === undefined) return [];
      const where: Coordinate = {
        state: tuple.state.id,
        viewport: tuple.viewport.name,
        colorScheme: tuple.colorScheme ?? "light",
      };
      return [{ sign, where, index: order.get(key(where)) ?? order.size }];
    })
    .sort((left, right) => left.index - right.index)[0];
  return seen === undefined
    ? {}
    : { devServer: { ...seen.sign, ...seen.where } };
}

/** Apply one string transform to every derived field of a captured tuple. */
function mapResult<R extends RetainedResult>(
  result: R,
  map: (value: string) => string,
  evidenceMap: StringMap = map,
  axeMap: StringMap = map,
  axeKeyMap?: StringMap,
  textDomMap: (value: string) => string = map,
): R {
  // A parked payload holds already sanitized, canonical bytes: pass it through.
  const domMap = (value: string | Spilled) =>
    isSpilled(value) ? value : textDomMap(value);
  const records = result.console.map((record) => ({
    ...record,
    text: map(record.text),
    ...(record.location === undefined
      ? {}
      : { location: { ...record.location, url: map(record.location.url) } }),
    ...(record.request?.url === undefined
      ? {}
      : { request: { ...record.request, url: map(record.request.url) } }),
    ...(record.csp === undefined ? {} : { csp: mapCsp(record.csp, map) }),
  }));
  const axe = isSpilled(result.axe)
    ? result.axe
    : mapStrings(result.axe, axeMap, undefined, axeKeyMap);
  const observations = mapStrings(
    result.observations,
    evidenceMap,
  ) as TupleResult["observations"];
  const timelines =
    result.timelines === undefined
      ? {}
      : {
          timelines: mapStrings(
            result.timelines,
            evidenceMap,
          ) as TupleResult["timelines"],
        };
  const documentUrl =
    result.documentUrl === undefined
      ? {}
      : { documentUrl: map(result.documentUrl) };
  if (result.ok) {
    return {
      ...result,
      ...documentUrl,
      dom: domMap(result.dom),
      console: records,
      axe,
      observations,
      ...timelines,
    };
  }
  return {
    ...result,
    ...documentUrl,
    ...(result.dom === undefined ? {} : { dom: domMap(result.dom) }),
    console: records,
    axe,
    observations,
    ...timelines,
    message: map(result.message),
  };
}

export function sanitizeDerivedResult<R extends RetainedResult>(
  result: R,
  navigationUrl: string,
  metadataUrl: MetadataUrl,
  aliases: string[] = [],
): R {
  if (metadataUrl.kind !== "setup-stdout") return result;
  const transform = derivedTextTransform(navigationUrl, metadataUrl, aliases);
  const mode = (field: string | undefined, structural = false): DerivedMode =>
    structural || structuralFields.has(field ?? "")
      ? "url"
      : /selector/i.test(field ?? "") || field === "target"
        ? "selector"
        : field === "html"
          ? "markup"
          : "text";
  return mapResult(
    result,
    (value) => transform(value),
    (value, field, measured) => transform(value, mode(field, measured)),
    (value, field, measured) =>
      transform(
        value,
        mode(
          field,
          measured || ["id", "impact", "tags", "version"].includes(field ?? ""),
        ),
      ),
    (key) => (axeFields.has(key) ? key : transform(key)),
    (value) => transform(value, "markup"),
  );
}

/**
 * Rewrite the origin a run actually served on back to the configured one, so
 * a per-run port never changes a finding's identity.
 */
export function canonicalizeOrigin<R extends RetainedResult>(
  result: R,
  actualOrigin: string,
  configuredOrigin: string,
): R {
  if (actualOrigin === configuredOrigin) return result;
  return mapResult(result, (value) =>
    replaceOrigin(value, actualOrigin, configuredOrigin),
  );
}

/** The identity of a flow's toggle declarations, recorded so resume can compare it. */
export function toggleIdentity(flow: Flow): string {
  return settingsHash({
    toggles: "toggles" in flow ? flow.toggles : undefined,
    toggleRegions: "toggleRegions" in flow ? flow.toggleRegions : undefined,
    toggleCap: "toggleCap" in flow ? flow.toggleCap : undefined,
  });
}

/**
 * Every tuple a fresh capture of this flow selects, declared and
 * intermediate, in run order: what `run.json` records as `selected`.
 */
export function selectedCaptureCoordinates(options: {
  project: Project;
  flow: Flow;
  stress?: readonly StressProfile[] | undefined;
}): Coordinate[] {
  const selection = resolveCaptureScope(options);
  const intermediate = intermediateCaptureTuples({
    project: options.project,
    flow: options.flow,
    selected: selection.selected,
    scope: undefined,
  });
  const stress =
    options.stress === undefined
      ? undefined
      : stressCaptureTuples({
          project: options.project,
          flow: options.flow,
          selected: selection.selected,
          profiles: options.stress,
        });
  return [
    ...selection.selected,
    ...intermediate.tuples,
    ...(stress?.tuples ?? []),
  ].map(coordinate);
}

/** Continue an interrupted capture: capture only the remaining tuples. */
export type ResumeCapture = {
  /** The tuples still to capture, keyed by `captureTupleKey`. */
  tupleKeys: ReadonlySet<string>;
  /** The interrupted run's probe tuples; the same ones are probed again. */
  probeIntended: Coordinate[];
  /** Kept tuples' final probe evidence, which seeds the flow's probe ledger. */
  carriedProbes: Array<{
    coordinate: Coordinate;
    probe: import("../checks/types.js").ProbeArtifact;
  }>;
};

/** A state the run's budget stopped before it started: never reached. */
function runBudgetFailure(at: string, budgetMs: number): TupleFailure {
  return {
    ok: false,
    stage: "run-budget",
    message: `not reached: the run's ${formatBudget(budgetMs)} budget ran out before this state started`,
    console: [],
    mismatches: [],
    startedAt: at,
    endedAt: at,
  };
}

function formatBudget(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes}m` : `${minutes}m${rest}s`;
}

/** A state resource budget expired: one failure for all its tuples. */
function stateBudgetFailure(expired: StateExpiry, at: string): TupleFailure {
  return {
    ok: false,
    stage: "state-budget",
    message: expired.message,
    console: [],
    mismatches: [],
    startedAt: at,
    endedAt: at,
  };
}

/** Longest errored-state message kept; call logs can run far longer. */
const ERRORED_MESSAGE_MAX = 2000;

/**
 * Idiom threw while capturing or probing one state: one failure for that
 * tuple, so the rest of the run is still judged.
 */
export function erroredFailure(
  error: unknown,
  at: string,
  origins?: { bound: string; configured: string },
): TupleFailure {
  let message = (error instanceof Error ? error.message : String(error)).trim();
  if (origins !== undefined)
    message = replaceOrigin(message, origins.bound, origins.configured);
  if (message === "") message = "no message";
  if (message.length > ERRORED_MESSAGE_MAX)
    message = `${message.slice(0, ERRORED_MESSAGE_MAX)}…`;
  return {
    ok: false,
    stage: "errored",
    message,
    console: [],
    mismatches: [],
    startedAt: at,
    endedAt: at,
  };
}

/**
 * Errors that end the run rather than one state: aborts, and Idiom's own
 * deliberate refusals (setup failures, a secret found before publication).
 */
function fatalCaptureError(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || error instanceof IdiomError;
}

type CaptureOptions = {
  executionContext?: CaptureExecutionContext | undefined;
  filmstripRequests?: import("./types.js").FilmstripRequest[] | undefined;
  projectDirectory: string;
  project: Project;
  flow: Flow;
  out?: string | undefined;
  tuples?: CaptureTupleSelection[] | undefined;
  scope?: CaptureScope | undefined;
  prod?: boolean | undefined;
  /** Serve on this port instead of a free one (`--port`). */
  port?: number | undefined;
  /** Verification needs a separate screenshot at every requested coordinate. */
  deduplicateCombinations?: boolean | undefined;
  /** Refetch pinned Figma frames instead of reusing the cache. */
  refreshDesign?: boolean | undefined;
  /** Nightly's checkout record, written to each tuple's metadata.json. */
  checkout?: import("../nightly/checkout.js").CheckoutRecord | undefined;
  /** Overrides checks.probe.flowBudgetMs for this run (`--probe-budget`); 0 = no target. */
  probeBudgetMs?: number | undefined;
  /** The build gate trimmed the probe away: no tuple is probed this run. */
  probeDisabled?: boolean | undefined;
  /**
   * `check --changed`'s run budget: once it runs out no new state starts;
   * the states it never reached fail with stage `run-budget`.
   */
  runBudget?: CaptureRunBudget | undefined;
  /** The build gate's changed region, keyed `state\0viewport\0scheme`. */
  probeRegions?: ReadonlyMap<string, ProbeRegion> | undefined;
  /**
   * The build gate's leased server: already built and started, bound to its
   * port. Capture uses it like a reused server and never stops it.
   */
  leasedServer?: import("../gate/server-lease.js").LeasedServer | undefined;
  /** Reuse a server already answering at `server.readyUrl` (`--reuse-server`). */
  reuseServer?: boolean | undefined;
  /** Working-tree content identity: keys the production build cache on a dirty tree. */
  inputIdentity?: string | undefined;
  /** Capture only what an interrupted run left; see `idiom baseline record --resume`. */
  resume?: ResumeCapture | undefined;
  /** Extra approved-control targets to measure (`idiom approve`). */
  approveTargets?: Array<{ state: string; target: string }> | undefined;
  /** States whose every approvable control is discovered (`idiom approve --all`). */
  approveAll?: string[] | undefined;
  /** Worst-case profiles captured as extra tuples (`idiom check --stress`). */
  stress?: readonly StressProfile[] | undefined;
  /**
   * Called once the run is sealed `interrupted`, before the failure is
   * rethrown: `check` may review the tuples that finished.
   */
  onInterrupted?:
    | ((run: { runDirectory: string; completed: number }) => void)
    | undefined;
  dependencies?: CaptureDependencies | undefined;
};

/** A browser that cannot launch ends the run as a setup failure; aborts stay aborts. */
function browserLaunchFailure(error: unknown, signal: AbortSignal): unknown {
  if (signal.aborted || error instanceof RunFailure) return error;
  if (error instanceof Error && error.name === "AbortError") return error;
  const message = error instanceof Error ? error.message : String(error);
  const first = message.split("\n").find((line) => line.trim() !== "");
  return new RunFailure({
    stage: "capture",
    cause: "browser-launch",
    headline: `capture failed to start: browser launch — ${first?.trim() ?? "no message"}`,
    detail: message,
    hint: /executable doesn't exist|playwright install/i.test(message)
      ? "npx playwright install chromium"
      : "rerun with the same Playwright version Idiom installs",
  });
}

export async function runCapture(
  options: CaptureOptions,
): Promise<CaptureRunResult> {
  return withCaptureOwnership(
    options.project.capture.maxMinutes ?? 30,
    options.dependencies,
    (owner) => captureOwned(options, owner),
    { settle: options.executionContext !== undefined },
  );
}

async function captureOwned(
  options: CaptureOptions,
  owner: CaptureOwnership,
): Promise<CaptureRunResult> {
  const stateProjectDirectory =
    options.executionContext?.stateProjectDirectory ?? options.projectDirectory;
  if (options.executionContext && options.out !== undefined)
    await snapshotSource(stateProjectDirectory, {
      explicitOutputPath: options.out,
    });
  const hostStart = (options.dependencies?.readHost ?? readHost)();
  let readyStartMs: number | null = null;
  let readyEndMs: number | null = null;
  const retries: NonNullable<RunRecord["retries"]> = [];
  const retried = new Set<string>();
  const registry = serverRegistryFor(options.dependencies?.process);
  const resume = options.resume;
  if (
    resume !== undefined &&
    (options.scope !== undefined ||
      options.tuples !== undefined ||
      options.probeDisabled === true ||
      options.probeRegions !== undefined)
  )
    throw new IdiomError(
      "a resumed capture cannot be scoped, trimmed or probe-limited",
    );
  const selection = resolveCaptureScope(options);
  // Opted-in states also capture at synthetic widths between the declared
  // viewports; run.json records them (flagged) as ordinary tuples.
  const intermediate = intermediateCaptureTuples({
    project: options.project,
    flow: options.flow,
    selected: selection.selected,
    scope: options.scope,
  });
  // Stress profiles: each selected state again under a worst case, recorded
  // under reserved `stress-…` viewport names.
  const stress =
    options.stress === undefined
      ? undefined
      : stressCaptureTuples({
          project: options.project,
          flow: options.flow,
          selected: selection.selected,
          profiles: options.stress,
        });
  const stressTuples = stress?.tuples ?? [];
  const stressRecord =
    stress === undefined || options.stress === undefined
      ? {}
      : { stress: { profiles: [...options.stress], skipped: stress.skipped } };
  /** The full selection, in run order; a resumed capture runs part of it. */
  const allTuples = [
    ...selection.selected,
    ...intermediate.tuples,
    ...stressTuples,
  ];
  const selectedTuples =
    resume === undefined
      ? allTuples
      : allTuples.filter((selected) =>
          resume.tupleKeys.has(captureTupleKey(coordinate(selected))),
        );
  // A Playwright-sourced state's tuples come from one run of its test: the
  // first lane to reach the state asks for every sibling (stress tuples fail
  // without a run and are left out).
  const sourceBatchByState = new Map<
    string,
    Array<{ viewport: SelectedViewport; colorScheme: SelectedColorScheme }>
  >();
  for (const selected of selectedTuples) {
    const { state } = selected;
    if (!("source" in state) || state.source === undefined) continue;
    if (selected.viewport.stress !== undefined) continue;
    const members = sourceBatchByState.get(state.id) ?? [];
    members.push({
      viewport: selected.viewport,
      colorScheme: selected.colorScheme,
    });
    sourceBatchByState.set(state.id, members);
  }
  const recordViewports = [
    ...selectViewports(options.project, options.flow),
    ...intermediate.viewports,
    ...(stress?.viewports ?? []),
  ];
  const tupleTimingFlag = (selected: (typeof selectedTuples)[number]) =>
    selected.viewport.intermediate === true
      ? { intermediate: true as const }
      : {};
  // Computed over the full selection, so a resumed capture keeps its policy.
  const probePolicy = probeCoordinates(
    options.project,
    options.flow,
    allTuples,
  );
  if (options.probeDisabled === true && probePolicy.policy !== "unsupported")
    probePolicy.intended = [];
  // A resumed capture probes the tuples the interrupted run chose.
  if (resume !== undefined && probePolicy.policy !== "unsupported")
    probePolicy.intended = resume.probeIntended.filter((tuple) =>
      resume.tupleKeys.has(captureTupleKey(tuple)),
    );
  const probeKeys = new Set(probePolicy.intended.map(captureTupleKey));
  // The probe's run target: test override, then the run's flag, then config.
  const wallTarget =
    options.dependencies?.probeWallTargetMs ??
    options.probeBudgetMs ??
    options.project.checks.probe.flowBudgetMs ??
    PROBE_WALL_TARGET_MS;
  /** No flow target: states probe until their work or the capture lifetime ends. */
  const unbounded = wallTarget === 0;
  const clock = options.dependencies?.monotonicNow ?? (() => performance.now());
  const runStarted = clock();
  const timings: RunRecord["timings"] = {
    build: skipped(),
    start: skipped(),
    tuples: [],
    probe: skipped(),
    checks: skipped(),
  };
  // A Storybook flow serves its own pages, so production never applies.
  const productionRequested =
    !isStorybookFlow(options.flow) &&
    (options.prod === true ||
      (isWebFlow(options.flow) && options.flow.server === "production"));
  if (productionRequested && !isWebFlow(options.flow))
    throw new IdiomError("production capture is only available for web flows");
  if (productionRequested && options.project.server.production === undefined)
    throw new IdiomError(
      `production capture requires server.production; ${productionConfigExample}`,
    );
  // A run that could not happen keeps its type (and exit code) through cleanup.
  const cleanupFailure = (failure: unknown, error: unknown) =>
    failure instanceof RunFailure
      ? failure.withDetail(`; cleanup failed: ${String(error)}`)
      : new IdiomError(`${String(failure)}; cleanup failed: ${String(error)}`);
  const asCaptureError = (error: unknown) =>
    error instanceof IdiomError
      ? error
      : new IdiomError(
          `capture failed: ${error instanceof Error ? error.message : String(error)}`,
        );
  const now = options.dependencies?.now ?? (() => new Date());
  // A missing Playwright storage state is a configuration error, refused
  // before any server starts; only its existence and age are read.
  const storage = isWebFlow(options.flow)
    ? await resolveStorageStates({
        projectDirectory: options.projectDirectory,
        flow: options.flow,
        stateIds: [...new Set(selectedTuples.map(({ state }) => state.id))],
        now: now(),
      })
    : undefined;
  for (const warning of storage?.warnings ?? [])
    (
      options.dependencies?.onNotice ??
      ((line: string) => process.stderr.write(`${line}\n`))
    )(warning);
  const loginUrl =
    options.flow.target.kind === "web"
      ? options.flow.target.loginUrl
      : undefined;
  /** Recorded only as a flag: never the storage state's path or contents. */
  const storageRecord =
    storage !== undefined && storage.byState.size > 0
      ? { storageState: true as const }
      : {};
  const resolvedOut =
    options.out === undefined
      ? undefined
      : resolve(options.projectDirectory, options.out);
  const managedReportsDirectory = resolve(
    stateProjectDirectory,
    ".idiom",
    "reports",
  );
  owner.stage("source snapshot");
  const source = await (options.dependencies?.snapshotSource ?? snapshotSource)(
    options.projectDirectory,
    {
      excludedPaths: [
        managedReportsDirectory,
        ...(resolvedOut === undefined ? [] : [resolvedOut]),
      ],
      explicitOutputPath: resolvedOut,
      ignoreDirty: options.project.baselines?.ignoreDirty,
    },
  );
  owner.stage("workspace initialization");
  const workspace = await owner.acquire(
    (options.dependencies?.createArtifactWorkspace ?? createArtifactWorkspace)({
      projectDirectory: stateProjectDirectory,
      out: resolvedOut,
      now: now(),
      initialRecord: runRecordSchema.parse({
        version: 1,
        flow: options.flow.id,
        source,
        declared: [
          ...selection.declared,
          ...intermediate.tuples,
          ...stressTuples,
        ].map(coordinate),
        selected: selectedTuples.map(coordinate),
        viewports: recordViewports,
        ...stressRecord,
        ...storageRecord,
        probe: probePolicy,
        captureSettingsIdentity: capturePredicateIdentity(
          options.project,
          options.flow,
        ),
        idiomVersion: IDIOM_VERSION,
        production: productionRequested,
        toggleIdentity: toggleIdentity(options.flow),
        timings: {
          ...timings,
          tuples: selectedTuples.map((selected) => ({
            ...coordinate(selected),
            total: { status: "unavailable", ms: 0 },
            probe: { status: "unavailable", ms: 0 },
            ...tupleTimingFlag(selected),
          })),
        },
        capture: { reducedMotion: options.project.capture.reducedMotion },
      }),
    }),
    async (workspace) => {
      const reason = owner.signal.reason;
      try {
        const budget = owner.budgetReport();
        await workspace.lifecycle?.interrupt(
          reason instanceof CaptureInterrupted
            ? { reason: "signal", signal: reason.signal }
            : {
                reason: "capture-failed",
                ...(budget === undefined ? {} : { budget }),
              },
          options.dependencies?.onLifecycleDiagnostic,
        );
        if (workspace.lifecycle?.interrupted)
          options.onInterrupted?.({
            runDirectory: workspace.finalDirectory,
            completed: workspace.lifecycle.completedCount,
          });
      } catch (error) {
        // The capture's own failure wins and would drop this one silently,
        // leaving run.json "running" with no word why.
        const diagnostic =
          options.dependencies?.onLifecycleDiagnostic ??
          ((message: string) => process.stderr.write(`${message}\n`));
        diagnostic(
          `Could not record the interruption of run ${basename(workspace.finalDirectory)}: ${error instanceof Error ? error.message : String(error)}`,
        );
        throw error;
      } finally {
        await cleanupWorkspace(workspace);
      }
    },
  );
  owner.check();
  const inherited = options.dependencies?.inheritedEnvironment ?? process.env;
  const effectiveEnvironments: NodeJS.ProcessEnv[] = [inherited];
  const controller = { signal: owner.signal };
  // TERM and KILL each fit inside the fixed five-second cleanup grace.
  const processDependencies = {
    ...options.dependencies?.process,
    teardownTimeoutMs: Math.min(
      options.dependencies?.process?.teardownTimeoutMs ?? 3000,
      2000,
    ),
  };
  const prepareRuntime = () =>
    prepareProduction({
      projectDirectory: options.projectDirectory,
      project: options.project,
      dataDirectory: workspace.dataDirectory,
      commit: source.commit,
      dirty: source.dirty,
      ...(options.inputIdentity === undefined
        ? {}
        : { inputIdentity: options.inputIdentity }),
      port: requestedPort({
        flag: options.port,
        environment: inherited,
        project: options.project,
      }),
      inheritedEnvironment: inherited,
      dependencies: { ...processDependencies, monotonicNow: clock },
      onActivity: owner.stage,
      signal: controller.signal,
    });
  let production: ProductionRuntime | undefined;
  let build: ProductionBuild | undefined;
  let project = options.project;
  let server: OwnedServer | undefined;
  let reusedServer = false;
  /** Browser (or Electron) launch: the capture phase's wall clock starts here. */
  let captureStarted: number | undefined;
  let reservation: PortReservation | undefined;
  let browser: BrowserSession | undefined;
  let electron: ElectronSession | undefined;
  const closeActive = async () => {
    await Promise.all(
      [browser, electron, server, production, reservation]
        .filter(
          (value): value is NonNullable<typeof value> => value !== undefined,
        )
        .map((value) => owner.close(value)),
    );
  };
  const assertNotInterrupted = owner.check;
  const sampleReady = async (): Promise<number | null> => {
    try {
      return await (options.dependencies?.measureReadyUrl ?? measureReadyUrl)(
        project.server.readyUrl,
        {
          signal: owner.signal,
          fetch: processDependencies.fetch,
          monotonicNow: clock,
        },
      );
    } catch (error) {
      if (owner.signal.aborted) throw error;
      return null;
    }
  };

  let completed: CaptureRunResult | undefined;
  let failure: unknown;
  let stateBudgets = new StateBudgets(undefined);
  let watchdog: ReturnType<typeof heapWatchdog> | undefined;
  /** Settled tuples' heavy payloads, parked under staging until publication. */
  const spill = new TupleSpill(resolve(workspace.stagingDirectory, ".spill"));
  /** State cancellation never transfers ownership of the whole run. */
  const stateSignal = (state: string) =>
    AbortSignal.any([owner.signal, stateBudgets.signal(state)]);
  try {
    if (registry !== undefined) {
      owner.stage("leftover servers");
      for (const leftover of await reapLeftoverServers(
        options.projectDirectory,
        registry,
      ))
        options.dependencies?.onLeftoverServer?.(
          leftoverServerMessage(leftover),
        );
      owner.check();
    }
    const briefChecks = await loadBriefChecks(stateProjectDirectory);
    const approvedLooks = await readApprovedLooks(stateProjectDirectory);
    // Groups are per viewport and scheme, so the copies measured are too.
    const approvedLookTargets = (
      state: string,
      tuple: { viewport: string; colorScheme: string },
    ) => {
      const stored = approvedTargetsFor(
        approvedLooks,
        options.flow.id,
        state,
        tuple,
      );
      const known = new Set(stored.map((entry) => entry.target));
      return [
        ...stored,
        ...[
          ...new Set(
            (options.approveTargets ?? [])
              .filter((entry) => entry.state === state)
              .map((entry) => entry.target),
          ),
        ]
          .filter((target) => !known.has(target))
          .map((target) => ({ target })),
      ];
    };
    const approveAll = (state: string) =>
      options.approveAll?.includes(state) === true;
    owner.stage("tokens");
    const tokens = await loadTokenDeclarations(
      options.projectDirectory,
      options.project.design.tokensFile,
      options.project.design.tokens,
    );
    const designComponents = await loadDesignComponents(
      options.projectDirectory,
      options.project,
    );
    const scanner = createSecretScanner(clock);
    stateBudgets = new StateBudgets(
      options.project.capture.stateMaxMinutes,
      clock,
    );
    watchdog = heapWatchdog(stateBudgets, options.dependencies?.readHeap);
    /** Each tuple's step times, summed across passes and checkpoints. */
    const tupleSteps = new Map<string, TupleSteps>();
    const addStep = (where: Coordinate, step: keyof TupleSteps, ms: number) => {
      const key = captureTupleKey(where);
      const steps = tupleSteps.get(key) ?? {};
      steps[step] = (steps[step] ?? 0) + Math.max(0, ms);
      tupleSteps.set(key, steps);
      owner.recordStep(where, step === "secretScan" ? "secret scan" : step, ms);
    };
    const withSteps = <T extends RunRecord["timings"]["tuples"][number]>(
      timing: T,
    ): T => {
      const steps = tupleSteps.get(captureTupleKey(timing));
      return steps === undefined ? timing : { ...timing, steps: { ...steps } };
    };
    /**
     * Park a settled tuple's screenshot, DOM and axe results on disk; the
     * retained artifact (when the settled one is a sanitized copy) gets the
     * same handles. Removed before the secret scan, never published.
     */
    const parkSettled = async (
      tuple: ArtifactTuple,
      retained: ArtifactTuple<ParkedResult> = tuple,
    ) => {
      const result = tuple.result;
      if (result === undefined) return;
      // Park a copy: the browser's own result object is never rewritten.
      const parked = { ...result } as RetainedResult;
      await spill.park(
        captureTupleKey({
          state: tuple.state.id,
          viewport: tuple.viewport.name,
          colorScheme: tuple.colorScheme ?? project.capture.colorScheme,
        }),
        parked,
      );
      const handles = {
        ...(isSpilled(parked.screenshot)
          ? { screenshot: parked.screenshot }
          : {}),
        ...(isSpilled(parked.dom) ? { dom: parked.dom } : {}),
        ...(isSpilled(parked.axe) ? { axe: parked.axe } : {}),
      };
      tuple.result = parked;
      if (retained !== tuple && retained.result !== undefined)
        retained.result =
          retained.result === result
            ? parked
            : ({ ...retained.result, ...handles } as ParkedResult);
    };
    const evidenceKey = (tuple: ArtifactTuple<ParkedResult>) =>
      captureTupleKey({
        state: tuple.state.id,
        viewport: tuple.viewport.name,
        colorScheme: tuple.colorScheme ?? project.capture.colorScheme,
      });
    /**
     * Park a retained tuple's observations and timelines on disk (overwriting
     * an earlier park), so capture holds about one state's evidence at a time.
     * The raw evidence is parked between passes: probe rounds, held replays
     * and ledger merges compare raw identities.
     */
    const parkEvidence = async (tuple: ArtifactTuple<ParkedResult>) => {
      const result = tuple.result;
      if (result === undefined) return;
      // Park a copy: the browser's own result object is never rewritten.
      const parked = { ...result } as ParkedResult;
      await spill.parkEvidence(evidenceKey(tuple), parked);
      tuple.result = parked;
    };
    /** A copy of a retained tuple with its evidence in memory. */
    const loaded = async (
      tuple: ArtifactTuple<ParkedResult>,
    ): Promise<ArtifactTuple> =>
      tuple.result === undefined
        ? (tuple as ArtifactTuple)
        : { ...tuple, result: await spill.loadResult(tuple.result) };
    const checkpoint = async (
      tuple: ArtifactTuple,
      timing?: RunRecord["timings"]["tuples"][number],
      representativeScreenshot?: Buffer,
      final = false,
      /**
       * Drop the tuple's earlier-pass evidence first (all but these files),
       * so a terminal failure never publishes beside stale captures.
       */
      clearEvidence?: { keep: readonly string[] },
      /** Work the tuple still owes; a death before it ends leaves it unjudged. */
      owed?: "probe" | "retry" | "design",
    ) => {
      const where: Coordinate = {
        state: tuple.state.id,
        viewport: tuple.viewport.name,
        colorScheme: tuple.colorScheme ?? project.capture.colorScheme,
      };
      // Freeze nested observations before the artifact writer annotates them. Keep
      // buffers, frame recorders and non-enumerable recording keys intact.
      const snapshot = (value: ArtifactTuple): ArtifactTuple => ({
        ...value,
        result: value.result
          ? {
              ...value.result,
              observations: mapResult(value.result, (text) => text)
                .observations,
            }
          : undefined,
      });
      const copy = snapshot(tuple);
      await workspace.lifecycle?.checkpoint(
        where,
        // Read after the commit: the record carries this checkpoint's steps.
        () => (timing === undefined ? undefined : withSteps(timing)),
        async () => {
          const directory = await mkdtemp(
            resolve(workspace.stagingDirectory, ".checkpoint-"),
          );
          // A collapsed tuple's metadata reads its representative's screenshot
          // from staging. Stage only those bytes, and drop them before install:
          // the representative's own checkpoint already holds its files.
          const borrowed =
            copy.layoutRepresentative !== undefined &&
            representativeScreenshot !== undefined
              ? {
                  path: join(
                    directory,
                    tupleRelativeDirectory({
                      ...copy,
                      state: { ...copy.state, id: copy.layoutRepresentative },
                    }),
                    "screenshot.png",
                  ),
                  bytes: representativeScreenshot,
                }
              : undefined;
          try {
            if (borrowed !== undefined) {
              await mkdir(dirname(borrowed.path), { recursive: true });
              await writeFile(borrowed.path, borrowed.bytes);
            }
            const writing = clock();
            await writeTupleArtifacts({
              stagingDirectory: directory,
              tuple: copy,
              source,
              browserVersion,
              fallbackTimestamp: now().toISOString(),
              build,
              snapshot: true,
              checkout: options.checkout,
            });
            if (borrowed !== undefined)
              await rm(borrowed.path, { force: true });
            const scanning = clock();
            addStep(where, "artifacts", scanning - writing);
            await scanner.scan(directory, effectiveEnvironments);
            addStep(where, "secretScan", clock() - scanning);
            if (clearEvidence !== undefined) {
              const published = join(
                workspace.finalDirectory,
                tupleRelativeDirectory(copy),
              );
              const keep = new Set(["metadata.json", ...clearEvidence.keep]);
              const entries = await readdir(published).catch(() => []);
              for (const entry of entries)
                if (!keep.has(entry))
                  await rm(join(published, entry), {
                    recursive: true,
                    force: true,
                  });
            }
            await installArtifactTree(directory, workspace.finalDirectory);
          } finally {
            await rm(directory, { recursive: true, force: true });
          }
        },
        { final, ...(owed === undefined ? {} : { owed }) },
      );
    };
    if (
      productionRequested &&
      (options.project.server.production?.reuseBuild ||
        options.inputIdentity !== undefined)
    ) {
      owner.stage("production preparation");
      production = await owner.acquire(prepareRuntime(), (runtime) =>
        runtime.close(),
      );
    }
    owner.stage("setup");
    const setup = await runSetupSteps({
      projectDirectory: options.projectDirectory,
      flow: options.flow,
      signal: controller.signal,
      onActivity: owner.stage,
      dataDirectory: production?.dataDirectory ?? workspace.dataDirectory,
      inheritedEnvironment: inherited,
      dependencies: processDependencies,
    });
    assertNotInterrupted();
    effectiveEnvironments.push(...setup.effectiveEnvironments);
    /** Every tuple's retained result, its evidence parked (`loaded` reads it). */
    const tuples: ArtifactTuple<ParkedResult>[] = [];
    /** Tuples the run budget stopped before their state started. */
    const unreached = new Map<string, Coordinate>();
    let combinations: CombinationSummary | undefined;
    let browserVersion = "unavailable";
    if (isWebFlow(options.flow)) {
      const flowHealth = resolveWebHealth(
        options.projectDirectory,
        options.flow.health,
        { allow: { urls: [], console: [] } },
      );
      const explicitPort = requestedPort({
        flag: options.port,
        environment: inherited,
        project: options.project,
      });
      if (isStorybookFlow(options.flow)) {
        // The Storybook, not the app: a built one is served here, a running
        // one is reused; the app server is never built or started.
        owner.stage("storybook");
        const target = options.flow.target;
        let readyUrl: string;
        if (target.staticDir !== undefined) {
          const served = await owner.acquire(
            serveStaticDirectory(
              resolve(options.projectDirectory, target.staticDir),
            ),
            (value) => value.close(),
          );
          readyUrl = `${served.origin}/`;
        } else {
          readyUrl = storybookBase(target.url as string).href;
          if (
            !(await serverAnswers(readyUrl, {
              fetch: processDependencies.fetch,
              signal: owner.signal,
            }))
          )
            throw new IdiomError(
              `Storybook is not answering at ${target.url}; start it (for example npm run storybook) or build it and set staticDir`,
            );
        }
        reusedServer = true;
        project = storybookProject(options.project, readyUrl);
        timings.build = { status: "reused", ms: 0 };
        timings.start = { status: "reused", ms: 0 };
        assertNotInterrupted();
      } else if (productionRequested) {
        owner.stage("production preparation");
        production ??= await owner.acquire(prepareRuntime(), (runtime) =>
          runtime.close(),
        );
        effectiveEnvironments.push(production.environment);
        project = production.project;
        owner.stage("production build/start");
        build = await production.execute();
        // Kept by an interrupted run too: readers check every tuple against it.
        await workspace.lifecycle?.writeRunFile("build.json", build);
        timings.build = production.timings.build;
        timings.start = production.timings.start;
        assertNotInterrupted();
      } else if (options.leasedServer !== undefined) {
        // The gate's lease: started once for every flow, stopped by the gate.
        owner.stage("server lease");
        reusedServer = true;
        project = options.leasedServer.project;
        timings.build = { status: "reused", ms: 0 };
        timings.start = { status: "reused", ms: 0 };
      } else if (
        (options.reuseServer ?? options.project.server.reuse === true) &&
        (await serverAnswers(options.project.server.readyUrl, {
          fetch: processDependencies.fetch,
          signal: owner.signal,
        }))
      ) {
        // Someone else's server: never built, started or stopped by this run.
        owner.stage("server reuse");
        reusedServer = true;
        project = options.project;
        timings.build = { status: "reused", ms: 0 };
        timings.start = { status: "reused", ms: 0 };
      } else {
        let port = explicitPort;
        if (port === undefined) {
          owner.stage("port allocation");
          reservation = await owner.acquire(
            reservePort(options.project.server.port),
            (held) => held.release(),
          );
          port = reservation.port;
        }
        project = bindProjectToPort(options.project, port);
      }
      const configuredOrigin = isStorybookFlow(options.flow)
        ? new URL(project.server.readyUrl).origin
        : new URL(options.project.server.readyUrl).origin;
      const boundOrigin = new URL(project.server.readyUrl).origin;
      const resolutions = resolveStates({
        project,
        flow: options.flow,
        setupStdout: setup.capturedStdout,
        ...(boundOrigin === configuredOrigin
          ? {}
          : { originalReadyUrl: options.project.server.readyUrl }),
        states: [
          ...new Map(
            selectedTuples.map(({ state }) => [state.id, state]),
          ).values(),
        ],
      });
      if (!productionRequested && !reusedServer) {
        const buildStarted = clock();
        owner.stage("server build");
        const serverEnvironment = await runServerBuild({
          projectDirectory: options.projectDirectory,
          project,
          dataDirectory: workspace.dataDirectory,
          port: project.server.port,
          signal: controller.signal,
          inheritedEnvironment: inherited,
          dependencies: processDependencies,
        });
        assertNotInterrupted();
        timings.build = {
          status: "measured",
          ms: Math.max(0, clock() - buildStarted),
        };
        effectiveEnvironments.push(serverEnvironment);
        const held = reservation;
        reservation = undefined;
        if (held) await owner.close(held);
        owner.check();
        const startStarted = clock();
        owner.stage("server readiness");
        server = await startServer({
          signal: controller.signal,
          onOwned: (owned) => {
            server = owner.own(owned, (value) => value.stop());
          },
          projectDirectory: options.projectDirectory,
          project,
          environment: serverEnvironment,
          configuredPort: options.project.server.port,
          dependencies: processDependencies,
        });
        timings.start = {
          status: "measured",
          ms: Math.max(0, clock() - startStarted),
        };
        assertNotInterrupted();
      }
      if (server) owner.own(server, (value) => value.stop());
      readyStartMs = await sampleReady();
      owner.stage("browser launch");
      captureStarted = clock();
      browser = await owner.acquire(
        (
          options.dependencies?.browserLauncher ??
          createBrowserLauncher({ monotonicNow: clock })
        )({
          signal: owner.signal,
          onActivity: owner.stage,
          onNotice: options.dependencies?.onNotice,
          projectDirectory: options.projectDirectory,
        }).catch((error: unknown) => {
          throw browserLaunchFailure(error, owner.signal);
        }),
        (value) => value.close(),
      );
      assertNotInterrupted();
      browserVersion = browser.version;
      const resolutionByState = new Map(
        resolutions.map((resolution) => [
          resolution.ok ? resolution.value.state.id : resolution.state.id,
          resolution,
        ]),
      );
      const hideWebdriver =
        options.flow.hideWebdriver ?? project.capture.hideWebdriver;
      const tupleHealth = (
        state: (typeof selectedTuples)[number]["state"],
      ) => ({
        ...flowHealth,
        allow: {
          urls: [
            ...flowHealth.allow.urls,
            ...("health" in state ? state.health.allow.urls : []),
          ],
          console: [
            ...flowHealth.allow.console,
            ...("health" in state ? state.health.allow.console : []),
          ],
        },
      });
      // Combinations whose toggled regions lay out identically to an earlier
      // combination of the same base state, viewport, and scheme are measured
      // and share screenshots while retaining independent deterministic evidence.
      const collapsed = new Map<string, CollapsedCombination>();

      const tupleId = (selected: (typeof selectedTuples)[number]) =>
        `${selected.state.id}\0${selected.viewport.name}\0${selected.colorScheme}`;
      if (options.flow.toggles !== undefined) {
        const notes: string[] = [];
        const measure =
          options.deduplicateCombinations === false
            ? undefined
            : browser.measure?.bind(browser);
        const representatives = new Map<
          string,
          (typeof selectedTuples)[number]
        >();
        const unsigned = new Set<string>();
        for (const selected of selectedTuples) {
          assertNotInterrupted();
          const combination = stateCombination(selected.state);
          const resolution = resolutionByState.get(selected.state.id);
          if (
            combination === undefined ||
            measure === undefined ||
            resolution?.ok !== true
          )
            continue;
          const state = resolution.value.state;
          const invariants = effectiveInvariants(
            options.flow,
            state,
            options.project.checks.invariants,
          );
          const selectors = [
            ...new Set([
              ...(options.flow.toggleRegions ?? []),
              ...invariants.flatMap((invariant) =>
                invariantSelectors(invariant.declaration),
              ),
            ]),
          ];
          if (selectors.length === 0) {
            unsigned.add(combination.base);
            continue;
          }
          owner.coordinate(selected, "combination measurement");
          const signature = await measure(
            {
              signal: owner.signal,
              onActivity: owner.stage,
              invariants,
              project,
              state,
              viewport: selected.viewport,
              colorScheme: selected.colorScheme,
              navigationUrl: resolution.value.navigationUrl,
              storageState: storage?.byState.get(selected.state.id),
              loginUrl,
              hideWebdriver,
              explicitDismiss: options.flow.explicitDismiss,
              health: tupleHealth(selected.state),
              tokens,
            },
            selectors,
          );
          assertNotInterrupted();
          if (signature === undefined) continue;
          const group = `${combination.base}\0${selected.viewport.name}\0${selected.colorScheme}\0${signature}`;
          const representative = representatives.get(group);
          if (representative === undefined) {
            representatives.set(group, selected);
            continue;
          }
          const sameAs = stateCombination(representative.state);
          if (sameAs === undefined) continue;
          collapsed.set(tupleId(selected), {
            state: selected.state.id,
            viewport: selected.viewport.name,
            colorScheme: selected.colorScheme,
            colorSchemeAxis: selected.colorSchemeAxis,
            combination: combination.label,
            sameAs: {
              state: representative.state.id,
              combination: sameAs.label,
            },
          });
        }
        if (measure === undefined)
          notes.push(
            options.deduplicateCombinations === false
              ? "Combination layout deduplication is disabled; every requested coordinate is retained."
              : "The browser session cannot measure layouts; combinations were not deduplicated.",
          );
        for (const base of unsigned)
          notes.push(
            `State ${base} declares no toggleRegions or invariants; its combinations were not deduplicated.`,
          );
        combinations = {
          captured: selectedTuples.filter(
            (selected) =>
              stateCombination(selected.state) !== undefined &&
              !collapsed.has(tupleId(selected)),
          ).length,
          collapsed: [...collapsed.values()],
          cap: options.flow.toggleCap,
          notes,
        };
        // Coverage reads the collapsed tuples from the run root; keep them
        // even if the run is interrupted.
        await workspace.lifecycle?.writeRunFile(
          "combinations.json",
          combinationsReport(combinations),
        );
      }
      const capturedByKey = new Map<string, ArtifactTuple<ParkedResult>>();
      const probeLedger = createProbeLedger();
      // A resumed capture's ledger already knows the kept states' probes.
      const carriedByKey = new Map(
        (resume?.carriedProbes ?? []).map((carried) => [
          captureTupleKey(carried.coordinate),
          carried,
        ]),
      );
      if (!browser.planProbes)
        for (const selected of allTuples) {
          const carried = carriedByKey.get(
            captureTupleKey(coordinate(selected)),
          );
          if (carried === undefined) continue;
          seedCarriedProbe({
            ledger: probeLedger,
            partition: `${selected.viewport.name}\0${selected.colorScheme}`,
            state: selected.state.id,
            artifact: carried.probe,
          });
        }
      const injected = options.dependencies?.replayLedger;
      const replayLedger =
        injected === null ? undefined : (injected ?? createReplayLedger());
      /** Each probed tuple's held web steps: replay keys and step indexes. */
      const replayKeysOf = new Map<
        number,
        Array<{ key: string; stepIndex: number }>
      >();
      let probeBudgets = new Map<string, ProbeBudgetLease>();
      /** Tuples whose probe already ran once; later rounds accumulate. */
      const probedOnce = new Set<number>();
      /** States whose capture has started: the run budget lets them finish. */
      const startedStates = new Set<string>();
      /**
       * The run budget stops a state that has not started once it runs out;
       * the head capture's first state is exempt, so it checks at least one.
       */
      const runBudgetStops = (state: string) => {
        const run = options.runBudget;
        if (run === undefined || startedStates.has(state)) return false;
        if (run.exemptFirstState && startedStates.size === 0) return false;
        return run.budget.expired();
      };
      /** A tuple failed for its state's time budget, by index. */
      const budgetFailed = (index: number) => {
        const selected = selectedTuples[index];
        return selected === undefined
          ? undefined
          : stateBudgets.expired(selected.state.id);
      };
      type LaneResult = {
        /** Evidence parked once settled; load it before reading. */
        artifact: ArtifactTuple<ParkedResult>;
        timing: RunRecord["timings"]["tuples"][number];
        executed: boolean;
        controls: ControlTiming[];
        /** What planning reads of the settled evidence, kept from settle. */
        facts: LaneFacts;
      };
      type LaneFacts = {
        nonHtml: boolean;
        candidates?: import("./probe.js").ProbeCandidate[] | undefined;
        heldSteps: number[];
        /** Failure replays already completed, passed to the next probe round. */
        failureReplays?: string[] | undefined;
      };
      const noFacts = (): LaneFacts => ({ nonHtml: false, heldSteps: [] });
      const session = browser;
      // Filled by position, so the run reads as if captured in order.
      const laneResults: Array<LaneResult | undefined> = [];
      const rawTimeouts = new Map<
        number,
        import("./types.js").TimeoutDiagnostic
      >();
      const terminalProbe = new Set<number>();
      const probeOwedStates = new Set(
        selectedTuples
          .filter((selected) => probeKeys.has(tupleId(selected)))
          .map((selected) => selected.state.id),
      );
      /** A fixture-hook stress tuple navigates with the hook's parameter. */
      const stressUrl = (tag: SelectedViewport["stress"], url: string) => {
        const param = options.project.checks.stress?.fixture?.param;
        return tag?.injection === "data" && param !== undefined
          ? stressNavigationUrl(url, param, tag.profile)
          : url;
      };
      const captureTupleOnce = async (
        selected: (typeof selectedTuples)[number],
        index: number,
        phase: "capture" | "probe" = "capture",
        retry = false,
      ) => {
        const probePass = phase === "probe";
        const priorAttempt = laneResults[index];
        const firstTimeout = rawTimeouts.get(index);
        rawTimeouts.delete(index);
        let executed = false;
        let controls: ControlTiming[] = [];
        owner.coordinate(selected, "tuple");
        const resolution = resolutionByState.get(selected.state.id);
        if (resolution === undefined) {
          throw new IdiomError(
            `missing state resolution for ${selected.state.id}`,
          );
        }
        if (resolution.ok) {
          const probe = probeKeys.has(tupleId(selected));
          const collapse = collapsed.get(tupleId(selected));
          const representative =
            collapse === undefined
              ? undefined
              : capturedByKey.get(
                  `${collapse.sameAs.state}\0${selected.viewport.name}\0${selected.colorScheme}`,
                );
          const reuseScreenshot =
            representative?.result?.ok === true
              ? Buffer.from(
                  await payloadBytes(representative.result.screenshot),
                )
              : undefined;
          // The collapsed tuple decides drift against its own observations.
          const reuseScreenshotGeometry =
            representative?.result?.ok === true &&
            representative.result.screenshotGeometry !== undefined
              ? (({ drift: _drift, rects: _rects, ...own }) => own)(
                  representative.result.screenshotGeometry,
                )
              : undefined;
          if (collapse !== undefined && reuseScreenshot === undefined)
            collapsed.delete(tupleId(selected));
          const captureStarted = clock();
          const captured = await session.capture({
            signal: stateSignal(selected.state.id),
            timeoutFactor: retry ? 2 : 1,
            timeouts: options.dependencies?.attemptTimeouts,
            onActivity: owner.stage,
            onProbeProgress: (event) =>
              options.dependencies?.onProbeProgress?.({
                ...event,
                ...coordinate(selected),
              }),
            shell: options.flow.shell,
            reuseScreenshot,
            reuseScreenshotGeometry,
            invariants: effectiveInvariants(
              options.flow,
              resolution.value.state,
              options.project.checks.invariants,
            ),
            briefSelectors: briefSelectorsFor(
              briefChecks,
              options.flow.id,
              resolution.value.state.id,
            ),
            approvedLookTargets: approvedLookTargets(
              resolution.value.state.id,
              {
                viewport: selected.viewport.name,
                colorScheme: selected.colorScheme,
              },
            ),
            approveAll: approveAll(resolution.value.state.id),
            project,
            filmstripRequests: options.filmstripRequests?.filter(
              (r) =>
                r.state === selected.state.id &&
                r.viewport === selected.viewport.name &&
                (r.colorScheme === undefined ||
                  r.colorScheme === selected.colorScheme),
            ),
            state: resolution.value.state,
            viewport: selected.viewport,
            colorScheme: selected.colorScheme,
            navigationUrl: stressUrl(
              selected.viewport.stress,
              resolution.value.navigationUrl,
            ),
            storageState: storage?.byState.get(selected.state.id),
            ...(phase === "capture" &&
            !retry &&
            sourceBatchByState.has(selected.state.id)
              ? { sourceBatch: sourceBatchByState.get(selected.state.id) }
              : {}),
            loginUrl,
            ...(selected.viewport.stress === undefined
              ? {}
              : {
                  stress: {
                    profile: selected.viewport.stress.profile,
                    injection: selected.viewport.stress.injection,
                  },
                }),
            hideWebdriver,
            explicitDismiss: options.flow.explicitDismiss,
            health: tupleHealth(selected.state),
            tokens,
            designComponents,
            ...(probe
              ? {
                  probe: true,
                  probeLedger,
                  failureReplays: probePass
                    ? priorAttempt?.facts.failureReplays
                    : undefined,
                  enumerateProbe: session.planProbes && !probePass,
                  // Held replays run only in the probe pass.
                  ...(probePass && replayLedger ? { replayLedger } : {}),
                  probeBudget: probePass
                    ? probeBudgets.get(tupleId(selected))
                    : undefined,
                  ...(unbounded ? { probeUnbounded: true } : {}),
                  ...(options.probeRegions?.has(tupleId(selected))
                    ? {
                        probeRegion: options.probeRegions.get(
                          tupleId(selected),
                        ),
                      }
                    : {}),
                }
              : {}),
            ...(isPublishedFlow(options.flow) ? { published: true } : {}),
          });
          owner.check();
          // A probe round merges into the settled evidence: load it only now,
          // after dispatch, so loading never reorders the lanes' captures.
          // Any other pass reads only the prior attempt's timing and filmstrips.
          const previous =
            probePass && priorAttempt !== undefined
              ? {
                  ...priorAttempt,
                  artifact: await loaded(priorAttempt.artifact),
                }
              : undefined;
          if (!captured.ok && captured.timeout)
            rawTimeouts.set(index, captured.timeout);
          if (retry && firstTimeout)
            retries.push({
              ...coordinate(selected),
              phase,
              firstTimeout,
              doubledDeadlineMs: firstTimeout.timeoutMs * 2,
              outcome: captured.ok
                ? "passed"
                : captured.timeout
                  ? "timed-out"
                  : "failed",
            });
          if (!probePass && retry)
            await priorAttempt?.artifact.result?.filmstrips?.dispose();
          const pendingRetry =
            !captured.ok && captured.timeout && !retried.has(tupleId(selected));
          if (probePass && !captured.ok && !pendingRetry)
            terminalProbe.add(index);
          if (probePass && captured.probeMs === undefined && !pendingRetry)
            probeBudgets.get(tupleId(selected))?.finish(0);
          if (session.planProbes && !probePass) captured.probeMs = undefined;
          if (previous?.artifact.result?.observations?.version === 2) {
            // Keep the saved evidence even if the disposable probe context
            // cannot reach it; every planned control still receives a reason.
            const round = (captured.observations?.version === 2
              ? captured.observations.probe
              : undefined) ?? {
              status: "partial" as const,
              results: [],
              ...(!captured.ok && captured.timeout
                ? { stateReachTimeout: captured.timeout }
                : {}),
              reason: captured.ok
                ? "probe evidence unavailable"
                : `probe context failed: ${captured.message}`,
            };
            if (!captured.ok && captured.timeout)
              round.stateReachTimeout = captured.timeout;
            const earlier = probedOnce.has(index)
              ? previous.artifact.result.observations.probe
              : undefined;
            const probe = earlier
              ? accumulateProbeRound(earlier, round)
              : round;
            if (earlier && previous.artifact.result.probeMs !== undefined)
              captured.probeMs =
                previous.artifact.result.probeMs + (captured.probeMs ?? 0);
            probedOnce.add(index);
            const swept =
              captured.observations?.version === 2
                ? captured.observations
                : undefined;
            // This round re-navigated: only its probe clicks are new.
            const roundTimelines = captured.timelines && {
              ...captured.timelines,
              // A web step's held replay repeats each round; keep the first.
              actions: captured.timelines.actions.filter(
                (action) =>
                  action.source === "probe-click" ||
                  action.source === "probe-hover" ||
                  (action.source === "failure-replay" &&
                    !previous.artifact.result?.timelines?.actions.some(
                      (earlier) =>
                        earlier.source === "failure-replay" &&
                        earlier.selector === action.selector &&
                        earlier.failure !== undefined &&
                        action.failure !== undefined &&
                        failureKey(
                          earlier.selector ?? earlier.name,
                          earlier.failure.requests,
                        ) ===
                          failureKey(
                            action.selector ?? action.name,
                            action.failure.requests,
                          ),
                    )) ||
                  (action.source === "slow-replay" &&
                    !(
                      action.held?.of === "web-step" &&
                      previous.artifact.result?.timelines?.actions.some(
                        (earlier) =>
                          earlier.source === "slow-replay" &&
                          earlier.held?.of === "web-step" &&
                          earlier.stepIndex === action.stepIndex,
                      )
                    )),
              ),
            };
            const filmstrips =
              captured.filmstrips?.merge(previous.artifact.result.filmstrips) ??
              previous.artifact.result.filmstrips;
            Object.assign(captured, {
              ...previous.artifact.result,
              probeMs: captured.probeMs,
            });
            captured.filmstrips = filmstrips;
            captured.timelines = withTimelineIds(
              mergeTimelines(
                previous.artifact.result.timelines,
                roundTimelines,
              ),
            );
            captured.observations = {
              ...previous.artifact.result.observations,
              probe,
              focusVisible:
                swept?.focusVisible ??
                previous.artifact.result.observations.focusVisible,
              keyboardTrap:
                swept?.keyboardTrap ??
                previous.artifact.result.observations.keyboardTrap,
              focusObscured:
                swept?.focusObscured ??
                previous.artifact.result.observations.focusObscured,
              // A round that swept is authoritative, even with none listed.
              focusFramesNotJudged:
                swept?.focusVisible !== undefined
                  ? swept.focusFramesNotJudged
                  : previous.artifact.result.observations.focusFramesNotJudged,
              motion: mergeMotion(
                previous.artifact.result.observations.motion,
                probe.motion,
              ),
              explanations: mergeExplanations(
                previous.artifact.result.observations.explanations,
                probe.explanations,
              ),
            };
          }
          const probeTiming =
            captured.probeMs === undefined
              ? {
                  status: probe
                    ? ("unavailable" as const)
                    : ("skipped" as const),
                  ms: 0,
                }
              : { status: "measured" as const, ms: captured.probeMs };
          if (captured.probeMs !== undefined) executed = true;
          const attemptMs = Math.max(0, clock() - captureStarted);
          addStep(
            coordinate(selected),
            probePass ? "probe" : "capture",
            attemptMs,
          );
          const timing = {
            ...coordinate(selected),
            total: {
              status: "measured" as const,
              ms:
                (probePass || retry
                  ? (priorAttempt?.timing.total.ms ?? 0)
                  : 0) + attemptMs,
            },
            probe: probeTiming,
            ...tupleTimingFlag(selected),
          };
          const result = captured;
          if (result.observations?.version === 2) {
            controls = (result.observations.probe?.results ?? []).flatMap(
              (control) =>
                control.elapsedMs === undefined ||
                control.status === "not-reached"
                  ? []
                  : [
                      {
                        ...coordinate(selected),
                        selector: control.selector,
                        name: control.name,
                        elapsedMs: control.elapsedMs,
                        outcome:
                          control.status === "timed-out"
                            ? ("timed-out" as const)
                            : ("completed" as const),
                      },
                    ],
            );
          }
          if (!result.ok) collapsed.delete(tupleId(selected));
          const steps =
            "health" in resolution.value.state
              ? resolution.value.state.steps
              : [];
          const facts: LaneFacts = {
            nonHtml:
              classifyDocument(result.observations?.document.contentType) ===
              "non-html",
            candidates:
              result.observations?.version === 2
                ? result.observations.probe?.candidates
                : undefined,
            heldSteps: heldStepIndexes(result.timelines?.actions ?? [], steps),
            failureReplays:
              result.observations?.version === 2
                ? result.observations.probe?.failureReplay?.completed
                : undefined,
          };
          const artifact: ArtifactTuple = {
            ...(collapsed.has(tupleId(selected))
              ? { layoutRepresentative: collapse?.sameAs.state }
              : {}),
            flow: options.flow,
            state: resolution.value.state,
            viewport: selected.viewport,
            colorScheme: selected.colorScheme,
            colorSchemeAxis: selected.colorSchemeAxis,
            metadataUrl:
              resolution.value.metadataUrl.origin === configuredOrigin
                ? resolution.value.metadataUrl
                : {
                    ...resolution.value.metadataUrl,
                    canonicalOrigin: configuredOrigin,
                  },
            result,
          };
          capturedByKey.set(tupleId(selected), artifact);
          laneResults[index] = { artifact, timing, executed, controls, facts };
        } else {
          laneResults[index] = {
            timing: {
              ...coordinate(selected),
              total: { status: "unavailable", ms: 0 },
              probe: {
                status: probeKeys.has(tupleId(selected))
                  ? "unavailable"
                  : "skipped",
                ms: 0,
              },
              ...tupleTimingFlag(selected),
            },
            artifact: {
              flow: options.flow,
              state: resolution.state,
              viewport: selected.viewport,
              colorScheme: selected.colorScheme,
              colorSchemeAxis: selected.colorSchemeAxis,
              resolutionFailure: resolution.message,
            },
            executed: false,
            controls: [],
            facts: noFacts(),
          };
        }
        const settled = laneResults[index];
        if (settled) {
          // Settled just now: the evidence is still in memory.
          const artifact = settled.artifact as ArtifactTuple;
          const sanitized =
            artifact.result && resolution.ok
              ? {
                  ...artifact,
                  result: canonicalizeOrigin(
                    sanitizeDerivedResult(
                      artifact.result,
                      resolution.value.navigationUrl,
                      resolution.value.metadataUrl,
                      resolution.value.sanitizationAliases,
                    ),
                    boundOrigin,
                    configuredOrigin,
                  ),
                }
              : artifact;
          const representative = artifact.layoutRepresentative
            ? capturedByKey.get(
                `${artifact.layoutRepresentative}\0${selected.viewport.name}\0${selected.colorScheme}`,
              )
            : undefined;
          // The settled screenshot, DOM and axe results never change after
          // this pass: park the sanitized copies on disk and keep handles, so
          // the run holds about one state's payload at a time, not every one.
          await parkSettled(sanitized, artifact);
          // Representatives already have their own sanitized checkpoint; lend
          // only their image so collapsed metadata can reference it.
          await checkpoint(
            sanitized,
            settled.timing,
            representative?.result?.ok && sanitized.result?.ok
              ? Buffer.from(
                  await payloadBytes(representative.result.screenshot),
                )
              : undefined,
            false,
            undefined,
            owedAfterPass(selected, index, sanitized),
          );
          await parkEvidence(settled.artifact);
        }
        assertNotInterrupted();
      };
      /**
       * What a tuple still owes after a capture or probe pass. Every tuple of
       * a state that owes a probe owes it until the probe phase ends: a state
       * budget spent in probe fails all of them.
       */
      const owedAfterPass = (
        selected: (typeof selectedTuples)[number],
        index: number,
        artifact: ArtifactTuple,
      ): "probe" | "retry" | "design" | undefined => {
        if (rawTimeouts.has(index)) return "retry";
        if (
          session.planProbes &&
          artifact.result?.ok === true &&
          classifyDocument(
            artifact.result.observations?.document.contentType,
          ) !== "non-html" &&
          probeOwedStates.has(selected.state.id)
        )
          return "probe";
        return selected.state.design === undefined ? undefined : "design";
      };
      /** Replace a tuple's evidence with its state's budget failure. */
      const recordBudgetFailure = (
        selected: (typeof selectedTuples)[number],
        index: number,
        expired: StateExpiry | "run-budget",
      ) => {
        const at = now().toISOString();
        if (expired === "run-budget")
          unreached.set(
            captureTupleKey(coordinate(selected)),
            coordinate(selected),
          );
        return recordTupleFailure(
          selected,
          index,
          expired === "run-budget"
            ? runBudgetFailure(at, options.runBudget?.budget.ms ?? 0)
            : stateBudgetFailure(expired, at),
        );
      };
      /** Replace a tuple's evidence with a terminal failure; later passes skip it. */
      const recordTupleFailure = async (
        selected: (typeof selectedTuples)[number],
        index: number,
        failure: TupleFailure,
      ) => {
        const prior = laneResults[index];
        if (
          prior?.artifact.result?.ok === false &&
          prior.artifact.result.stage === failure.stage
        )
          return;
        terminalProbe.add(index);
        if (failure.stage === "errored" || failure.stage === "state-budget")
          rawTimeouts.delete(index);
        collapsed.delete(tupleId(selected));
        const resolution = resolutionByState.get(selected.state.id);
        const artifact: ArtifactTuple = {
          flow: options.flow,
          state: resolution?.ok ? resolution.value.state : selected.state,
          viewport: selected.viewport,
          colorScheme: selected.colorScheme,
          colorSchemeAxis: selected.colorSchemeAxis,
          ...(resolution?.ok
            ? {
                metadataUrl:
                  resolution.value.metadataUrl.origin === configuredOrigin
                    ? resolution.value.metadataUrl
                    : {
                        ...resolution.value.metadataUrl,
                        canonicalOrigin: configuredOrigin,
                      },
              }
            : {}),
          result: failure,
        };
        await prior?.artifact.result?.filmstrips?.dispose();
        const timing = prior?.timing ?? {
          ...coordinate(selected),
          total: { status: "unavailable" as const, ms: 0 },
          probe: {
            status: probeKeys.has(tupleId(selected))
              ? ("unavailable" as const)
              : ("skipped" as const),
            ms: 0,
          },
          ...tupleTimingFlag(selected),
        };
        capturedByKey.delete(tupleId(selected));
        laneResults[index] = {
          artifact,
          timing,
          executed: false,
          controls: [],
          facts: noFacts(),
        };
        // A collapsed tuple still reads its representative's screenshot.
        const represents = [...collapsed.values()].some(
          (entry) =>
            entry.sameAs.state === selected.state.id &&
            entry.viewport === selected.viewport.name &&
            entry.colorScheme === selected.colorScheme,
        );
        await checkpoint(artifact, timing, undefined, false, {
          keep: represents ? ["screenshot.png"] : [],
        });
      };
      /**
       * One tuple's capture or probe pass, charged to its state's budget. A
       * state that runs out fails alone; the run goes on.
       */
      const captureTuple = async (
        selected: (typeof selectedTuples)[number],
        index: number,
        phase: "capture" | "probe" = "capture",
        retry = false,
      ) => {
        const state = selected.state.id;
        const settled = laneResults[index]?.artifact.result;
        // An errored tuple is final: no probe round or retry runs it again.
        if (
          settled?.ok === false &&
          (settled.stage === "errored" || settled.stage === "state-budget")
        )
          return;
        if (phase === "capture" && !retry && runBudgetStops(state)) {
          await recordBudgetFailure(selected, index, "run-budget");
          return;
        }
        startedStates.add(state);
        const before = stateBudgets.expired(state);
        if (before !== undefined) {
          await recordBudgetFailure(selected, index, before);
          return;
        }
        const end = stateBudgets.begin(state, phase);
        const where = coordinate(selected);
        await workspace.lifecycle?.begin(where, phase);
        let thrown: { error: unknown } | undefined;
        try {
          await captureTupleOnce(selected, index, phase, retry);
        } catch (error) {
          // A run-fatal pass stays in progress: the interruption names it.
          if (fatalCaptureError(error, owner.signal)) throw error;
          thrown = { error };
        } finally {
          end();
        }
        if (!owner.signal.aborted) workspace.lifecycle?.end(where);
        const expired = stateBudgets.expired(state);
        if (expired !== undefined)
          await recordBudgetFailure(selected, index, expired);
        else if (thrown !== undefined) {
          // One state's throw stays that state's: it is recorded as errored
          // and the run goes on to judge the others.
          if (phase === "probe") probeBudgets.get(tupleId(selected))?.finish(0);
          await recordTupleFailure(
            selected,
            index,
            erroredFailure(thrown.error, now().toISOString(), {
              bound: boundOrigin,
              configured: configuredOrigin,
            }),
          );
        }
      };
      await runCaptureLanes({
        tuples: selectedTuples,
        lane: (selected) =>
          `${selected.viewport.name}\0${selected.colorScheme}`,
        first: (selected) => probeKeys.has(tupleId(selected)),
        concurrency: captureConcurrency(project, inherited),
        owner,
        work: (selected, index) => captureTuple(selected, index),
      });
      const retryBarrier = async (phase: "capture" | "probe") => {
        // A spent run budget starts no retry; the tuple keeps its timeout.
        if (options.runBudget?.budget.expired()) return;
        const candidates = new Set(
          [...rawTimeouts.keys()].filter((index) => {
            const selected = selectedTuples[index];
            return selected !== undefined && !retried.has(tupleId(selected));
          }),
        );
        await runCaptureLanes({
          tuples: selectedTuples,
          lane: (selected) =>
            `${selected.viewport.name}\0${selected.colorScheme}`,
          concurrency: captureConcurrency(project, inherited),
          owner,
          work: async (selected, index) => {
            if (!candidates.has(index)) return;
            owner.check();
            retried.add(tupleId(selected));
            await captureTuple(selected, index, phase, true);
          },
        });
      };
      await retryBarrier("capture");
      if (session.planProbes) {
        const partitions = new Map<
          string,
          Array<{
            state: string;
            candidates: import("./probe.js").ProbeCandidate[];
          }>
        >();
        const indexByKey = new Map(
          selectedTuples.map((selected, index) => [tupleId(selected), index]),
        );
        // In full-selection order: a resumed capture plans the kept states'
        // controls too, so every control goes to the state it went to before.
        for (const selected of allTuples) {
          const carried = carriedByKey.get(
            captureTupleKey(coordinate(selected)),
          );
          const index = indexByKey.get(tupleId(selected));
          if (carried === undefined && !probeKeys.has(tupleId(selected)))
            continue;
          const candidates =
            carried !== undefined
              ? carried.probe.candidates
              : index === undefined
                ? undefined
                : laneResults[index]?.facts.candidates;
          if (!candidates) continue;
          const partition = `${selected.viewport.name}\0${selected.colorScheme}`;
          const states = partitions.get(partition) ?? [];
          states.push({ state: selected.state.id, candidates });
          partitions.set(partition, states);
        }
        for (const [partition, states] of partitions)
          probeLedger.plan(partition, states);
        for (const selected of allTuples) {
          const carried = carriedByKey.get(
            captureTupleKey(coordinate(selected)),
          );
          if (carried === undefined) continue;
          const partition = `${selected.viewport.name}\0${selected.colorScheme}`;
          seedCarriedProbe({
            ledger: probeLedger,
            partition,
            state: selected.state.id,
            artifact: carried.probe,
            owned: (key) =>
              probeLedger.allocation(partition, key)?.state ===
              selected.state.id,
          });
        }
        const concurrency = captureConcurrency(project, inherited);
        const stateTimeoutMs = project.checks.probe.stateTimeoutMs;
        const runnable = new Map<string, Set<string>>();
        for (const [index, selected] of selectedTuples.entries()) {
          if (
            !probeKeys.has(tupleId(selected)) ||
            !laneResults[index]?.artifact.result?.ok ||
            laneResults[index]?.facts.nonHtml
          )
            continue;
          const partition = `${selected.viewport.name}\0${selected.colorScheme}`;
          const states = runnable.get(partition) ?? new Set<string>();
          states.add(selected.state.id);
          runnable.set(partition, states);
        }
        // Web-step held replays: the steps each state's enumerate pass showed
        // sending requests, keyed by the steps through them, each owned by
        // one state. The others receive its result after the round.
        const replayPartitions = new Map<
          string,
          Array<{ state: string; keys: string[] }>
        >();
        for (const [index, selected] of selectedTuples.entries()) {
          const partition = `${selected.viewport.name}\0${selected.colorScheme}`;
          if (!runnable.get(partition)?.has(selected.state.id)) continue;
          const resolution = resolutionByState.get(selected.state.id);
          if (!resolution?.ok) continue;
          const state = resolution.value.state;
          const steps = "health" in state ? state.steps : [];
          const held = (laneResults[index]?.facts.heldSteps ?? []).map(
            (stepIndex) => ({
              stepIndex,
              key: replayKey(resolution.value.navigationUrl, steps, stepIndex),
            }),
          );
          replayKeysOf.set(index, held);
          const states = replayPartitions.get(partition) ?? [];
          states.push({
            state: selected.state.id,
            keys: held.map(({ key }) => key),
          });
          replayPartitions.set(partition, states);
        }
        for (const [partition, states] of replayPartitions)
          replayLedger?.plan(partition, states);
        /** Held keys whose other-state replay each holder has been offered. */
        const offered = new Map<number, Set<string>>();
        /** Held keys another state recorded that `index` was not yet offered. */
        const unoffered = (index: number) => {
          const selected = selectedTuples[index];
          const held = replayKeysOf.get(index) ?? [];
          if (!replayLedger || !selected) return [];
          const partition = `${selected.viewport.name}\0${selected.colorScheme}`;
          const done = offered.get(index);
          return held.filter(({ key }) => {
            const entry = replayLedger.lookup(partition, key);
            return (
              entry !== undefined &&
              entry.state !== selected.state.id &&
              !done?.has(key)
            );
          });
        };
        /**
         * Copy finished web-step replays into every other holder. A holder
         * is loaded only when another state recorded a key it was not yet
         * offered, and parked again only when the copy changed it.
         */
        const fillAll = async () => {
          if (!replayLedger) return;
          for (const [index, held] of replayKeysOf) {
            const selected = selectedTuples[index];
            const entry = laneResults[index];
            if (!selected || !entry?.artifact.result || held.length === 0)
              continue;
            const resolution = resolutionByState.get(selected.state.id);
            if (!resolution?.ok) continue;
            const offer = unoffered(index);
            if (offer.length === 0) continue;
            const result = (await loaded(entry.artifact)).result;
            if (result === undefined) continue;
            const probe =
              result.observations?.version === 2
                ? result.observations.probe
                : undefined;
            const before = result.timelines;
            result.timelines = fillReplays({
              ledger: replayLedger,
              partition: `${selected.viewport.name}\0${selected.colorScheme}`,
              state: selected.state.id,
              // A state that kept its own replay of a step (one that did not
              // record) is not given a second.
              keys: held
                .filter(
                  ({ stepIndex }) =>
                    !result.timelines?.actions.some(
                      (action) =>
                        action.held?.of === "web-step" &&
                        action.stepIndex === stepIndex,
                    ),
                )
                .map(({ key }) => key),
              timelines: result.timelines,
              probe,
              delayMs: project.checks.loading.delayMs,
              // Keep copied evidence raw as well: later probe rounds compare
              // selectors, names and completed failure keys against the browser.
            });
            const done = offered.get(index) ?? new Set<string>();
            for (const { key } of offer) done.add(key);
            offered.set(index, done);
            // fillReplays changes the probe summary only when it copies.
            if (result.timelines === before) continue;
            // The next round dispatches from these facts before loading
            // evidence, so include failure replays copied from other states.
            entry.facts.failureReplays = probe?.failureReplay?.completed;
            entry.artifact.result = result;
            await parkEvidence(entry.artifact);
          }
        };
        // The flow's probe time is sized from the wall clock: rounds continue
        // while unfinished work and time before the run's target remain. A
        // round gives each state at most one state budget, and the first
        // round never less than one state budget per lane. With no target
        // (0), the deadline is the capture lifetime's end instead: finite
        // (maxMinutes is finite) and clamped, so no Deadline sees Infinity.
        const flowDeadline = Math.min(
          unbounded
            ? clock() +
                Math.min(
                  2_147_483_647,
                  Math.max(
                    0,
                    owner.deadline.remaining() - PROBE_WALL_RESERVE_MS,
                  ),
                )
            : runStarted + wallTarget - PROBE_WALL_RESERVE_MS,
          // `check --changed`'s run budget ends the probe rounds too.
          options.runBudget?.budget.deadlineAt ?? Number.POSITIVE_INFINITY,
        );
        const runBudgetSpent = () =>
          options.runBudget?.budget.expired() === true;
        const roundBudget = (
          round: number,
          work: Array<{ id: string; count: number }>,
          lanes: number,
        ) => {
          const wallLeft = Math.max(0, flowDeadline - clock());
          if (unbounded) {
            // Every state may use the whole time left; equal shares, so a
            // refund never lifts a lease past the capture's end. A state
            // deadline must be positive, hence the 1ms minimum.
            const left = Math.max(1, wallLeft);
            return {
              totalMs: left * work.length,
              work: work.map((item) => ({ ...item, count: 1 })),
              limit: {
                deadlineAt: Math.max(flowDeadline, clock() + 1),
                now: clock,
              },
            };
          }
          const floor = round === 1 ? stateTimeoutMs * lanes : 0;
          return {
            totalMs: Math.max(
              floor,
              Math.min(stateTimeoutMs * work.length, wallLeft * lanes),
            ),
            work,
            limit: {
              deadlineAt: Math.max(flowDeadline, clock() + floor / lanes),
              now: clock,
            },
          };
        };
        for (let round = 1; ; round += 1) {
          // A spent run budget starts no probe round.
          if (runBudgetSpent()) break;
          const work = selectedTuples.flatMap((selected, index) => {
            if (
              !probeKeys.has(tupleId(selected)) ||
              terminalProbe.has(index) ||
              !laneResults[index]?.artifact.result?.ok ||
              laneResults[index]?.facts.nonHtml
            )
              return [];
            const partition = `${selected.viewport.name}\0${selected.colorScheme}`;
            const replays =
              replayLedger?.assignedCount(partition, selected.state.id) ?? 0;
            const count =
              probeLedger.assignedCount(partition, selected.state.id) + replays;
            // The first round runs every state: unassigned glyphs and local
            // rows still come from its own replay. Shares follow check work.
            return round === 1 || count > 0
              ? [
                  {
                    id: tupleId(selected),
                    count:
                      probeLedger.assignedWeight(partition, selected.state.id) +
                      replays,
                    controls: count,
                  },
                ]
              : [];
          });
          if (work.length === 0) break;
          const lanes = Math.min(concurrency, work.length);
          const { totalMs, ...grant } = roundBudget(round, work, lanes);
          // A follow-up round needs room for at least one control per lane.
          if (round > 1 && totalMs < PROBE_MIN_ROUND_MS * lanes) break;
          // Round 1 gives every state time for one control before any
          // takes a second; later rounds only requeue leftovers.
          const budgets = createFlowProbeBudget(
            totalMs,
            grant.work,
            grant.limit,
            round === 1 && !unbounded
              ? { floorMs: project.checks.probe.controlTimeoutMs, lanes }
              : {},
          );
          probeBudgets = budgets;
          const ids = new Set(work.map((item) => item.id));
          // Each state probes in its own fresh context on the capture pool;
          // a round's assignments are fixed, so no two states race for work.
          await runCaptureLanes({
            tuples: selectedTuples,
            lane: (selected) => tupleId(selected),
            concurrency,
            owner,
            work: async (selected, index) => {
              if (ids.has(tupleId(selected)))
                await captureTuple(selected, index, "probe");
            },
          });
          await retryBarrier("probe");
          for (const index of terminalProbe) {
            const selected = selectedTuples[index];
            if (!selected) continue;
            runnable
              .get(`${selected.viewport.name}\0${selected.colorScheme}`)
              ?.delete(selected.state.id);
          }
          // After the round's barrier: other states' web-step replays.
          await fillAll();
          // Work stealing: whatever an assigned state left unprobed goes back
          // to the flow queue for another state that shows it.
          let requeued = 0;
          for (const [partition, states] of runnable) {
            const ran = new Set(
              selectedTuples
                .filter(
                  (selected) =>
                    ids.has(tupleId(selected)) &&
                    `${selected.viewport.name}\0${selected.colorScheme}` ===
                      partition,
                )
                .map((selected) => selected.state.id),
            );
            requeued +=
              probeLedger.steal(partition, states) +
              (replayLedger?.steal(partition, ran, states) ?? 0);
          }
          if (requeued === 0) break;
        }
        const exhausted = runBudgetSpent()
          ? RUN_BUDGET_EXHAUSTED
          : FLOW_PROBE_EXHAUSTED;
        for (const partition of runnable.keys()) {
          probeLedger.exhaust(partition, exhausted);
          replayLedger?.exhaust(partition, exhausted);
        }
        await fillAll();
        // Each tuple only reads the ledgers here, so one load and one park
        // per tuple: held-replay notes, then the planned-probe merge.
        for (const [index, selected] of selectedTuples.entries()) {
          const entry = laneResults[index];
          const held = replayKeysOf.get(index);
          const merging = probeKeys.has(tupleId(selected));
          if (
            !entry?.artifact.result ||
            (!merging && (held === undefined || !replayLedger))
          )
            continue;
          const result = (await loaded(entry.artifact)).result;
          const observation = result?.observations;
          if (result === undefined || observation?.version !== 2) continue;
          const partition = `${selected.viewport.name}\0${selected.colorScheme}`;
          // A holder that got neither its own replay nor a copy says why.
          for (const { key, stepIndex } of replayLedger ? (held ?? []) : []) {
            if (
              replayLedger?.lookup(partition, key) ||
              result.timelines?.actions.some(
                (action) =>
                  action.held?.of === "web-step" &&
                  action.stepIndex === stepIndex,
              )
            )
              continue;
            const reason = replayLedger?.finalReason(partition, key);
            const probe = observation.probe;
            if (!reason || !probe) continue;
            probe.heldReplay ??= {
              delayMs: project.checks.loading.delayMs,
              queued: 0,
              ran: 0,
              notes: [],
            };
            const note = `not reached: ${reason} (step ${stepIndex})`;
            if (!probe.heldReplay.notes.includes(note))
              probe.heldReplay.notes.push(note);
          }
          // Merge only after every assigned state finishes, regardless of order.
          if (merging && observation.probe) {
            const candidates =
              partitions
                .get(partition)
                ?.find((entry) => entry.state === selected.state.id)
                ?.candidates ?? [];
            mergePlannedProbe({
              ledger: probeLedger,
              partition,
              state: selected.state.id,
              candidates,
              artifact: observation.probe,
            });
            observation.explanations = mergeExplanations(
              observation.explanations,
              observation.probe.explanations,
            );
          }
          entry.artifact.result = result;
          await parkEvidence(entry.artifact);
        }
      }
      // Every tuple of a state that ran out of its budget fails with it: its
      // once-per-state probe evidence is incomplete otherwise.
      for (const [index, selected] of selectedTuples.entries()) {
        const expired = budgetFailed(index);
        if (expired !== undefined)
          await recordBudgetFailure(selected, index, expired);
      }
      // A collapsed tuple whose representative failed keeps its own image.
      for (const [index, entry] of laneResults.entries()) {
        const representative = entry?.artifact.layoutRepresentative;
        const selected = selectedTuples[index];
        if (
          entry === undefined ||
          selected === undefined ||
          representative === undefined ||
          stateBudgets.expired(representative) === undefined
        )
          continue;
        collapsed.delete(tupleId(selected));
        entry.artifact.layoutRepresentative = undefined;
      }
      for (const [index, entry] of laneResults.entries()) {
        if (entry === undefined) continue;
        const selected = selectedTuples[index];
        const resolution = selected && resolutionByState.get(selected.state.id);
        if (entry.artifact.result && resolution?.ok) {
          // All planning, probe rounds and ledger merges use raw identities.
          // Normalize the completed evidence once, before checks and writers.
          const raw = (await loaded(entry.artifact)).result;
          if (raw === undefined) throw new IdiomError("lost tuple evidence");
          const result = canonicalizeOrigin(
            sanitizeDerivedResult(
              raw,
              resolution.value.navigationUrl,
              resolution.value.metadataUrl,
              resolution.value.sanitizationAliases,
            ),
            boundOrigin,
            configuredOrigin,
          );
          entry.artifact.result = result;
          // The sanitized evidence replaces the raw evidence on disk.
          await parkEvidence(entry.artifact);
          const controlText = derivedTextTransform(
            resolution.value.navigationUrl,
            resolution.value.metadataUrl,
            resolution.value.sanitizationAliases,
          );
          entry.controls = entry.controls.map((control) => ({
            ...control,
            selector: replaceOrigin(
              controlText(control.selector, "selector"),
              boundOrigin,
              configuredOrigin,
            ),
            name: replaceOrigin(
              controlText(control.name),
              boundOrigin,
              configuredOrigin,
            ),
          }));
        }
        tuples.push(entry.artifact);
        timings.tuples.push(entry.timing);
        if (entry.executed)
          probePolicy.executed.push({
            state: entry.timing.state,
            viewport: entry.timing.viewport,
            colorScheme: entry.timing.colorScheme,
          });
        if (entry.controls.length)
          timings.slowestControls = slowestControls([
            ...(timings.slowestControls ?? []),
            ...entry.controls,
          ]);
      }
      // Finalise only successfully reused images; failures keep their own artifacts.
      for (const entry of collapsed.values()) {
        const representative = capturedByKey.get(
          `${entry.sameAs.state}\0${entry.viewport}\0${entry.colorScheme}`,
        );
        if (representative !== undefined) {
          representative.equivalentCombinations ??= [];
          representative.equivalentCombinations.push(entry.combination);
        }
      }
      if (combinations !== undefined) {
        combinations.collapsed = [...collapsed.values()];
        combinations.captured =
          selectedTuples.filter(
            (selected) => stateCombination(selected.state) !== undefined,
          ).length - collapsed.size;
      }
    } else {
      timings.build = { status: "unsupported", ms: 0 };
      timings.start = { status: "unsupported", ms: 0 };
      captureStarted = clock();
      owner.stage("Electron session");
      electron = await owner.acquire(
        (options.dependencies?.electronLauncher ?? createElectronLauncher())({
          projectDirectory: options.projectDirectory,
          flow: options.flow,
          dataDirectory: workspace.dataDirectory,
          inheritedEnvironment: inherited,
          signal: owner.signal,
          onActivity: owner.stage,
        }),
        (value) => value.close(),
      );
      effectiveEnvironments.push(electron.effectiveEnvironment);
      for (const selected of selectedTuples) {
        owner.check();
        const state = selected.state.id;
        owner.coordinate(selected, "Electron launch");
        const where = coordinate(selected);
        await workspace.lifecycle?.begin(where, "capture");
        const captureStarted = clock();
        let captured: import("./types.js").ElectronCaptureResult | undefined;
        if (stateBudgets.expired(state) === undefined) {
          const end = stateBudgets.begin(state, "capture");
          try {
            captured = await electron.capture({
              signal: stateSignal(state),
              onActivity: (activity) => {
                owner.stage(activity);
                stateBudgets.step(state, activity);
              },
              shell: options.flow.shell,
              invariants: effectiveInvariants(
                options.flow,
                selected.state,
                options.project.checks.invariants,
              ),
              briefSelectors: briefSelectorsFor(
                briefChecks,
                options.flow.id,
                selected.state.id,
              ),
              approvedLookTargets: approvedLookTargets(selected.state.id, {
                viewport: selected.viewport.name,
                colorScheme: selected.colorScheme,
              }),
              approveAll: approveAll(selected.state.id),
              project: options.project,
              state:
                selected.state as import("../schemas/flow.js").ElectronFlowState,
              viewport: selected.viewport,
              colorScheme: selected.colorScheme,
              tokens,
            });
          } catch (error) {
            // Electron may throw cancellation or return it as a typed failure.
            // Setup/refusal and owner interruption keep their run-fatal meaning.
            if (
              fatalCaptureError(error, owner.signal) ||
              stateBudgets.expired(state) === undefined
            )
              throw error;
          } finally {
            end();
          }
        }
        owner.check();
        const expired = stateBudgets.expired(state);
        if (expired !== undefined) await captured?.result.filmstrips?.dispose();
        const result =
          expired !== undefined
            ? stateBudgetFailure(expired, now().toISOString())
            : captured?.result;
        timings.tuples.push({
          ...coordinate(selected),
          total: {
            status: "measured",
            ms: Math.max(0, clock() - captureStarted),
          },
          probe: { status: "unsupported", ms: 0 },
        });
        const settled: ArtifactTuple = {
          flow: options.flow,
          state:
            selected.state as import("../schemas/flow.js").ElectronFlowState,
          viewport: selected.viewport,
          colorScheme: selected.colorScheme,
          colorSchemeAxis: selected.colorSchemeAxis,
          result,
          runtimeVersion: captured?.version,
        };
        tuples.push(settled);
        await parkSettled(settled);
        workspace.lifecycle?.end(coordinate(selected));
        await checkpoint(
          settled,
          timings.tuples[timings.tuples.length - 1],
          undefined,
          false,
          undefined,
          (selected.state as { design?: unknown }).design === undefined
            ? undefined
            : "design",
        );
        await parkEvidence(settled);
        assertNotInterrupted();
      }
    }
    const invalidated = new WeakSet<ArtifactTuple<ParkedResult>>();
    /** Invalidate every local pass/viewport; resume composition handles carried tuples. */
    const invalidateExpired = async () => {
      const affected = new Set(
        tuples
          .filter((tuple) => stateBudgets.expired(tuple.state.id) !== undefined)
          .map((tuple) => tuple.state.id),
      );
      if (affected.size === 0) return;
      const timingFor = (tuple: ArtifactTuple<ParkedResult>) =>
        timings.tuples.find(
          (entry) =>
            entry.state === tuple.state.id &&
            entry.viewport === tuple.viewport.name &&
            entry.colorScheme === tuple.colorScheme,
        );
      // Repair healthy collapsed tuples on disk before removing images they
      // previously borrowed. Their own parked screenshots remain available.
      for (const tuple of tuples) {
        if (
          !affected.has(tuple.state.id) &&
          tuple.layoutRepresentative !== undefined &&
          affected.has(tuple.layoutRepresentative)
        ) {
          tuple.layoutRepresentative = undefined;
          const final =
            tuple.state.design === undefined ||
            tuple.designs !== undefined ||
            tuple.designNotApplicable !== undefined;
          await checkpoint(
            await loaded(tuple),
            timingFor(tuple),
            undefined,
            final,
            undefined,
            final ? undefined : "design",
          );
        }
      }
      if (combinations !== undefined) {
        combinations.collapsed = combinations.collapsed.filter(
          (entry) =>
            !affected.has(entry.state) && !affected.has(entry.sameAs.state),
        );
        combinations.captured =
          selectedTuples.filter(
            (selected) => stateCombination(selected.state) !== undefined,
          ).length - combinations.collapsed.length;
        for (const tuple of tuples) {
          const equivalent = combinations.collapsed
            .filter(
              (entry) =>
                entry.sameAs.state === tuple.state.id &&
                entry.viewport === tuple.viewport.name &&
                entry.colorScheme === tuple.colorScheme,
            )
            .map((entry) => entry.combination);
          tuple.equivalentCombinations = equivalent.length
            ? equivalent
            : undefined;
        }
        await workspace.lifecycle?.writeRunFile(
          "combinations.json",
          combinationsReport(combinations),
        );
      }
      for (const tuple of tuples) {
        const expired = stateBudgets.expired(tuple.state.id);
        if (expired === undefined || invalidated.has(tuple)) continue;
        await tuple.result?.filmstrips?.dispose();
        for (const design of tuple.designs ?? [])
          await design.result?.filmstrips?.dispose();
        tuple.result = stateBudgetFailure(expired, now().toISOString());
        tuple.designs = undefined;
        tuple.designNotApplicable = undefined;
        tuple.layoutRepresentative = undefined;
        tuple.equivalentCombinations = undefined;
        await checkpoint(
          await loaded(tuple),
          timingFor(tuple),
          undefined,
          true,
          {
            keep: [],
          },
        );
        invalidated.add(tuple);
      }
    };
    await invalidateExpired();
    const notReached = (tuple: ArtifactTuple<ParkedResult>) =>
      unreached.has(
        captureTupleKey({
          state: tuple.state.id,
          viewport: tuple.viewport.name,
          colorScheme: tuple.colorScheme ?? project.capture.colorScheme,
        }),
      );
    // A tuple's evidence is final here unless a design reference follows.
    for (const tuple of tuples) {
      const final =
        stateBudgets.expired(tuple.state.id) !== undefined ||
        tuple.state.design === undefined ||
        notReached(tuple);
      await checkpoint(
        await loaded(tuple),
        timings.tuples.find(
          (entry) =>
            entry.state === tuple.state.id &&
            entry.viewport === tuple.viewport.name &&
            entry.colorScheme === tuple.colorScheme,
        ),
        undefined,
        final,
        undefined,
        final ? undefined : "design",
      );
    }

    if (captureStarted !== undefined)
      timings.capture = {
        status: "measured",
        ms: Math.max(0, clock() - captureStarted),
      };
    const figma = figmaFrameLoader({
      projectDirectory: options.projectDirectory,
      refresh: options.refreshDesign,
      deps: options.dependencies?.figma,
    });
    for (const tuple of tuples) {
      // A state the run budget never reached has no app evidence to compare.
      if (tuple.state.design === undefined || notReached(tuple)) continue;
      owner.check();
      const designTiming = () =>
        timings.tuples.find(
          (entry) =>
            entry.state === tuple.state.id &&
            entry.viewport === tuple.viewport.name &&
            entry.colorScheme === tuple.colorScheme,
        );
      const budgetFailure = () =>
        stateBudgets.expired(tuple.state.id) !== undefined;
      if (budgetFailure()) {
        await invalidateExpired();
        continue;
      }
      owner.coordinate(
        {
          ...tuple,
          colorScheme: tuple.colorScheme ?? options.project.capture.colorScheme,
        },
        "design reference",
      );
      const started = clock();
      const endDesign = stateBudgets.begin(tuple.state.id, "design reference");
      const designCoordinate = {
        state: tuple.state.id,
        viewport: tuple.viewport.name,
        colorScheme: tuple.colorScheme ?? options.project.capture.colorScheme,
      };
      await workspace.lifecycle?.begin(designCoordinate, "design");
      const planned = await captureDesigns({
        state: tuple.state,
        directory: options.projectDirectory,
        project: options.project,
        viewport: tuple.viewport,
        colorScheme: tuple.colorScheme ?? options.project.capture.colorScheme,
        browser: async () => {
          browser ??= await owner.acquire(
            (options.dependencies?.browserLauncher ?? createBrowserLauncher())({
              signal: owner.signal,
              onActivity: owner.stage,
              onNotice: options.dependencies?.onNotice,
            }),
            (value) => value.close(),
          );
          return browser;
        },
        figma,
        signal: stateSignal(tuple.state.id),
        onActivity: (activity) => {
          owner.stage(activity);
          stateBudgets.step(tuple.state.id, activity);
        },
      })
        .catch((error: unknown) => {
          if (
            owner.signal.aborted ||
            stateBudgets.expired(tuple.state.id) === undefined
          )
            throw error;
          return undefined;
        })
        .finally(endDesign);
      workspace.lifecycle?.end(designCoordinate);
      const timing = designTiming();
      if (timing) timing.total.ms += Math.max(0, clock() - started);
      // An abort that reached here is this state's budget (see the catch).
      const failed = budgetFailure();
      if (failed || planned === undefined) {
        for (const design of planned?.designs ?? [])
          await design.result?.filmstrips?.dispose();
        await invalidateExpired();
        continue;
      }
      tuple.designs = planned.designs;
      tuple.designNotApplicable = planned.notApplicable;
      await checkpoint(await loaded(tuple), timing, undefined, true);
    }
    await invalidateExpired();
    const hostEnd = (options.dependencies?.readHost ?? readHost)();
    if (isWebFlow(options.flow)) readyEndMs = await sampleReady();
    const host: HostRecord = {
      loadStart: hostStart.load,
      loadEnd: hostEnd.load,
      coreCount: hostStart.coreCount,
      threshold: options.project.capture.hostPressureThreshold ?? 1.5,
      readyStartMs,
      readyEndMs,
      pressureReasons: [],
    };
    host.pressureReasons = pressureReasons(host);
    const deferredTuples = host.pressureReasons.length
      ? tuples.flatMap((tuple) =>
          tuple.result?.ok === false &&
          tuple.result.timeout &&
          retries.some(
            (retry) =>
              captureTupleKey(retry) ===
                captureTupleKey({
                  state: tuple.state.id,
                  viewport: tuple.viewport.name,
                  colorScheme: tuple.colorScheme ?? project.capture.colorScheme,
                }) &&
              retry.phase === "capture" &&
              retry.outcome === "timed-out",
          )
            ? [
                {
                  state: tuple.state.id,
                  viewport: tuple.viewport.name,
                  colorScheme: tuple.colorScheme ?? project.capture.colorScheme,
                },
              ]
            : [],
        )
      : [];
    owner.stage("runtime teardown");
    await closeActive();
    owner.stage("final source snapshot");
    const finalSource = await (
      options.dependencies?.snapshotSource ?? snapshotSource
    )(options.projectDirectory, {
      excludedPaths: [
        managedReportsDirectory,
        ...(resolvedOut === undefined ? [] : [resolvedOut]),
      ],
      explicitOutputPath: resolvedOut,
      ignoreDirty: options.project.baselines?.ignoreDirty,
    });
    source.dirty ||= finalSource.dirty || finalSource.commit !== source.commit;
    if (finalSource.commit !== source.commit)
      source.changedDuringCapture = true;
    if (
      source.ignoredDirtyPaths !== undefined ||
      finalSource.ignoredDirtyPaths !== undefined
    )
      source.ignoredDirtyPaths = [
        ...new Set([
          ...(source.ignoredDirtyPaths ?? []),
          ...(finalSource.ignoredDirtyPaths ?? []),
        ]),
      ].sort();
    owner.stage("artifact writing");
    const fallbackTimestamp = now().toISOString();
    /** What coverage reads of each tuple, sliced while its evidence is loaded. */
    const coverageTuples: Parameters<typeof buildReviewCoverage>[0]["tuples"] =
      [];
    for (const tuple of tuples) {
      owner.check();
      // One tuple's evidence in memory at a time.
      const full = await loaded(tuple);
      await writeTupleArtifacts({
        stagingDirectory: workspace.stagingDirectory,
        tuple: full,
        source,
        browserVersion,
        fallbackTimestamp,
        build,
        checkout: options.checkout,
      });
      coverageTuples.push({
        state: tuple.state.id,
        viewport: tuple.viewport.name,
        colorScheme: tuple.colorScheme,
        mismatches: tuple.result?.mismatches ?? [],
        observations: coverageObservations(full.result?.observations),
        screenshotGeometry: tuple.result?.screenshotGeometry,
        failure: tuple.resolutionFailure
          ? { stage: "url-resolution", message: tuple.resolutionFailure }
          : tuple.result?.ok === false
            ? {
                stage: tuple.result.stage,
                message: tuple.result.message,
                timeout: tuple.result.timeout,
              }
            : undefined,
        layoutRepresentative: tuple.layoutRepresentative,
      });
    }
    if (combinations !== undefined)
      await writeCombinationsReport({
        stagingDirectory: workspace.stagingDirectory,
        summary: combinations,
      });
    const counts = await writeBaselineReport({
      stagingDirectory: workspace.stagingDirectory,
      flow: options.flow,
      tuples,
      build,
      combinations,
    });
    timings.probe = {
      status:
        probePolicy.policy === "unsupported"
          ? "unsupported"
          : timings.tuples.some((tuple) => tuple.probe.status === "measured")
            ? "measured"
            : probePolicy.intended.length > 0
              ? "unavailable"
              : "skipped",
      ms: timings.tuples.reduce((sum, tuple) => sum + tuple.probe.ms, 0),
    };
    timings.tuples = timings.tuples.map(withSteps);
    const scope = runRecordSchema.parse({
      version: 1,
      host,
      retryCount: retries.length,
      retries,
      deferredTuples,
      ...(options.runBudget === undefined
        ? {}
        : {
            budget: {
              ms: options.runBudget.budget.ms,
              reached: unreached.size > 0,
            },
            ...(unreached.size > 0
              ? {
                  budgetTuples: selectedTuples
                    .map(coordinate)
                    .filter((where) => unreached.has(captureTupleKey(where))),
                }
              : {}),
          }),
      captureSettingsIdentity: capturePredicateIdentity(
        options.project,
        options.flow,
      ),
      idiomVersion: IDIOM_VERSION,
      production: productionRequested,
      toggleIdentity: toggleIdentity(options.flow),
      flow: options.flow.id,
      source,
      declared: [
        ...selection.declared,
        ...intermediate.tuples,
        ...stressTuples,
      ].map(coordinate),
      selected: selectedTuples.map(coordinate),
      viewports: recordViewports,
      ...stressRecord,
      ...storageRecord,
      probe:
        probePolicy.policy === "unsupported"
          ? probePolicy
          : { ...probePolicy, flowBudgetMs: wallTarget },
      timings,
      capture: { reducedMotion: options.project.capture.reducedMotion },
      ...devServerRecord(tuples, selectedTuples.map(coordinate)),
    });
    await writeFile(
      resolve(workspace.stagingDirectory, "run.json"),
      `${JSON.stringify(scope, null, 2)}\n`,
    );

    const coverage = buildReviewCoverage({
      flow: options.flow,
      project: options.project,
      tuples: coverageTuples,
      commit: source.commit,
      record: scope,
    });
    await appendFile(
      resolve(workspace.stagingDirectory, "baseline.md"),
      `\n${renderCoverageMarkdown(coverage)}`,
    );
    // Only a server this run started has a log; reused and external ones do not.
    const serverLog = (server?.log ?? production?.serverLog())?.render();
    if (serverLog !== undefined && serverLog.length > 0)
      await writeFile(
        resolve(workspace.stagingDirectory, "server.log"),
        serverLog,
      );
    // Every writer has copied its parked payload; nothing reads them again.
    await spill.dispose();
    owner.stage("secret scan");
    await scanner.scan(workspace.stagingDirectory, effectiveEnvironments);
    assertNotInterrupted();
    owner.stage("artifact publication");
    await publishArtifacts(workspace, owner.signal);
    owner.check();
    const publishedScope = runRecordSchema.parse(
      JSON.parse(
        await readFile(resolve(workspace.finalDirectory, "run.json"), "utf8"),
      ),
    );
    completed = {
      reportPath: resolve(workspace.finalDirectory, "baseline.md"),
      runDirectory: workspace.finalDirectory,
      counts,
      scope: publishedScope,
      timings,
      ...(build === undefined ? {} : { build }),
    };
  } catch (error) {
    failure = asCaptureError(error);
  } finally {
    watchdog?.dispose();
    stateBudgets.dispose();
    await spill.dispose().catch(() => undefined);
    try {
      await closeActive();
    } catch (error) {
      failure =
        failure === undefined
          ? asCaptureError(error)
          : cleanupFailure(failure, error);
    }
    try {
      if (!owner.signal.aborted) owner.stage("workspace cleanup");
      await owner.close(workspace);
    } catch (error) {
      failure =
        failure === undefined
          ? asCaptureError(error)
          : cleanupFailure(failure, error);
    }
  }
  if (failure !== undefined) throw failure;
  if (completed === undefined) {
    throw new IdiomError("capture ended without a result");
  }
  return completed;
}
