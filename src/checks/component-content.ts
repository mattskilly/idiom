import type { ContentKind } from "../schemas/project.js";
import {
  round,
  scanResult,
  unavailable,
  v2Observations,
  verify,
} from "./shared.js";
import type {
  ComponentContentObservation,
  ComponentContentPart,
  ComponentContentScope,
  DeterministicCheck,
  FindingCandidate,
} from "./types.js";

const RULE = "idiom:component-content";

/** A kind an item shows at rest that its scope's law does not allow there. */
export type ContentViolation = {
  /** The kind measured on the element. */
  kind: ContentKind;
  /** The configured kind that matched it (`image` covers `media`); the measured kind when none did. */
  configured: ContentKind;
  /** True when the law allows the kind on hover or focus only. */
  hoverOnly: boolean;
  /** The first element showing it. */
  part?: ComponentContentPart | undefined;
};

/** The configured kind in `list` that covers `kind`: itself, or `image` for `media`. */
function covering(
  list: readonly ContentKind[] | undefined,
  kind: ContentKind,
): ContentKind | undefined {
  if (list?.includes(kind)) return kind;
  if (kind === "media" && list?.includes("image")) return "image";
  return undefined;
}

/**
 * The kinds a record shows at rest against its scope: each kind once, worded
 * by the configured kind that matched it; hover-only violations first.
 */
export function contentViolations(
  scope: Pick<ComponentContentScope, "allow" | "hoverOnly">,
  record: Pick<ComponentContentObservation, "kinds" | "parts">,
): ContentViolation[] {
  const found: ContentViolation[] = [];
  for (const kind of record.kinds) {
    if (covering(scope.allow, kind) !== undefined) continue;
    const hover = covering(scope.hoverOnly, kind);
    const configured = hover ?? kind;
    if (found.some((v) => v.configured === configured)) continue;
    found.push({
      kind,
      configured,
      hoverOnly: hover !== undefined,
      part: record.parts.find((part) => part.kind === kind),
    });
  }
  return [
    ...found.filter((v) => v.hoverOnly),
    ...found.filter((v) => !v.hoverOnly),
  ];
}

const element = (part: ComponentContentPart | undefined) =>
  part === undefined
    ? ""
    : ` (${part.tag} ${round(part.rect.width)}×${round(part.rect.height)})`;

const list = (kinds: readonly string[]) =>
  kinds.length <= 1
    ? (kinds[0] ?? "")
    : `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1)}`;

/** The law's sentence: the kinds shown at rest, and those kept to hover or focus. */
export function contentAcceptance(
  item: string,
  scope: Pick<ComponentContentScope, "allow" | "hoverOnly">,
): string {
  const rest =
    scope.allow.length === 0
      ? `At rest, ${item} shows no content`
      : `At rest, ${item} shows only ${list(scope.allow)}`;
  const hover = scope.hoverOnly ?? [];
  return hover.length === 0
    ? `${rest}.`
    : `${rest}; ${list(hover)} ${hover.length === 1 ? "appears" : "appear"} only on hover or focus.`;
}

/** An item of a component showing a kind of content its learned law keeps off it at rest. */
export const componentContentCheck: DeterministicCheck = {
  id: "component-content",
  run({ tuple, config }) {
    const scopes = config.componentContent?.scopes ?? [];
    if (scopes.length === 0)
      return {
        coverage: {
          check: this.id,
          status: "skipped",
          reason: "no checks.componentContent.scopes are configured",
        },
        candidates: [],
      };
    const scan = v2Observations(tuple)?.componentContents;
    if (scan === undefined)
      return unavailable(
        this.id,
        "observations predate the component-content scan (recapture)",
      );
    const width = tuple.width;
    const candidates: FindingCandidate[] = scan.records.flatMap((record) => {
      if (!record.atRest) return [];
      const scope = scopes.find((s) => s.selector === record.scope);
      if (scope === undefined) return [];
      const violations = contentViolations(scope, record);
      if (violations.length === 0) return [];
      const clauses = violations.map((v) =>
        v.hoverOnly
          ? `${v.configured} at rest${element(v.part)}, which the law keeps to hover or focus`
          : `${v.configured}${element(v.part)}, which the law does not allow`,
      );
      const citation =
        scope.source === undefined
          ? `law: "${scope.name}"`
          : `${scope.source}: "${scope.name}"`;
      return [
        {
          category: this.id,
          severity: "major",
          rule: RULE,
          selectorHint: record.item,
          fingerprintHint: `component-content:${scope.selector}:${record.item}`,
          explanation: `${record.item} shows ${clauses.join(" and ")}; ${citation}.`,
          acceptance: [contentAcceptance(record.item, scope)],
          verification: verify(this.id, {
            selector: record.item,
            scope: scope.selector,
            rect: record.rect,
            kinds: violations.map((v) => ({
              kind: v.configured,
              measured: v.kind,
              hoverOnly: v.hoverOnly,
              ...(v.part === undefined ? {} : { element: v.part.selector }),
            })),
            viewportWidth: width,
          }),
        },
      ];
    });
    return scanResult(this.id, candidates, scan);
  },
};
