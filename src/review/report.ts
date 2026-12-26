import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  introductionKey,
  type RecordedIntroduction,
} from "../attribution/record.js";
import { appearedLine } from "../attribution/render.js";
import { tupleCoordinateKey } from "../baseline/coordinate.js";
import {
  incompleteBanner,
  type ReportIncomplete,
} from "../capture/run-progress.js";
import type { ProductionBuild } from "../capture/types.js";
import { coverageStatusText, paintedCoverageText } from "../checks/painted.js";
import type { CheckCoverage, CheckTuple } from "../checks/types.js";
import { type TestedCommit, testedText } from "../commands/check-tested.js";
import { designCoverageLine } from "../coverage/design.js";
import { describeEvidenceLimits } from "../critique/claude-code-sessions.js";
import {
  type DeterministicContextLimit,
  deterministicContextSentence,
} from "../critique/deterministic-bound.js";
import {
  type TruncatedReference,
  truncatedReferencesSentence,
} from "../critique/reference-bound.js";
import type { CritiqueEvidenceLimits } from "../critique/types.js";
import type { AcknowledgementLapse } from "../decisions/acknowledgements.js";
import { designNotes } from "../design/components.js";
import { tupleDesigns } from "../design/evidence.js";
import type { DesignDescriptor } from "../design/types.js";
import {
  acceptanceDescription,
  acceptanceText,
  basisDescription,
} from "../findings/presentation.js";
import { interactionContractMarkdown } from "../interaction-contract/report.js";
import type { InteractionContract } from "../interaction-contract/schema.js";
import {
  type HumanFoundSummary,
  humanFoundLine,
} from "../learn/misses-summary.js";
import {
  type ReportCoverage,
  renderCoverageMarkdown,
} from "../report/coverage.js";
import { reviewHint } from "../report/review-hint.js";
import type { DesignDriftEvidence, Finding } from "../schemas/finding.js";
import type { RuleOverride } from "../schemas/rules.js";
import type { UnruledDecision } from "../schemas/ruling.js";
import { stressLabel } from "../stress/select.js";
import {
  type KindSeverity,
  kindSeverityText,
  type StateSurfaceKind,
  surfaceKindLabel,
} from "../surface-kind.js";
import type { AdvisoryReview } from "./advisory.js";
import type { SuppressedFinding } from "./findings.js";
import { describeSpread, type FindingGroup, isRepeated } from "./groups.js";
import { orderFindings } from "./presentation-order.js";
import { buildIssueRankingContext } from "./ranking.js";

/** Heading suffix for a tuple captured at a synthetic intermediate width. */
export const INTERMEDIATE_WIDTH_LABEL =
  " — intermediate width (layout checks only)";

/** Heading suffix for a stress profile's tuple (`idiom check --stress`). */
export function STRESS_LABEL(tuple: {
  stress?: import("../stress/select.js").StressViewportTag | undefined;
}): string {
  return tuple.stress === undefined
    ? ""
    : ` — stress: ${stressLabel(tuple.stress)}; existing layout, contrast and shift checks only`;
}

/** The fallback provider that completed the model layer, when one did. */
export type OutcomeFallback = { from: string; to: string; reason: string };

export type ReviewOutcome =
  | { kind: "full"; fallback?: OutcomeFallback | undefined }
  | { kind: "deterministic-only" }
  | { kind: "quick"; targets: string[] }
  | { kind: "degraded"; reason: string };

/**
 * A finding's pending-phase screenshots (`pending-<n>.png`): the busy state
 * its tuple's own screenshot does not show, so they are listed as evidence.
 */
export function pendingPhaseShots(finding: Finding): string[] {
  return finding.evidence.screenshots.filter((path) =>
    /(?:^|\/)pending-\d+\.png$/.test(path),
  );
}

export function fallbackSentence(fallback: OutcomeFallback): string {
  return `Model layer completed using fallback provider ${fallback.to} after ${fallback.from} failed: ${fallback.reason}.`;
}

/** A degradation reason as a sentence: terminal punctuation added only when missing. */
export function degradedReasonSentence(reason: string): string {
  const trimmed = reason.trimEnd();
  if (trimmed === "" || /[.!?…]["'”’)\]]*$/u.test(trimmed)) return trimmed;
  return `${trimmed}.`;
}

/** What a page review (`idiom review --page`) judged, for the report header. */
export type PageReviewScope = {
  url: string;
  brief?: string | undefined;
  direction?: string | undefined;
  focus: string[];
  sections: Array<{ id: string; heading?: string | undefined }>;
};

function pageScopeMarkdown(page: PageReviewScope): string[] {
  return [
    "## Page-review scope",
    "",
    `- Page: ${text(page.url)}`,
    `- Brief: ${page.brief === undefined ? "not supplied" : text(page.brief)}`,
    `- Art direction: ${page.direction === undefined ? "not supplied" : text(page.direction)}`,
    `- Focus areas: ${page.focus.length === 0 ? "none" : page.focus.map(text).join(", ")}`,
    "",
    "Only the brief is the source of truth for the offer and every statistic; claims were not fact-checked against the web.",
    "",
  ];
}

/** Section, brief/direction citations and fix of a page-review finding. */
export function pageFindingEvidence(
  finding: Finding,
  page: PageReviewScope | undefined,
): { section?: string; citations: string[]; fix?: string } {
  const sectionId = finding.evidence.section;
  const heading = page?.sections.find(
    (section) => section.id === sectionId,
  )?.heading;
  return {
    ...(sectionId === undefined
      ? {}
      : {
          section: `${sectionId}${heading === undefined ? "" : ` (${heading})`}`,
        }),
    citations: (finding.evidence.citations ?? []).map(
      (citation) =>
        `${citation.source === "brief" ? "Brief" : "Direction"} L${citation.line}: "${citation.excerpt}"`,
    ),
    ...(finding.fix === undefined ? {} : { fix: finding.fix }),
  };
}

function quickLimitsMarkdown(targets: string[]): string[] {
  return [
    "## Quick-review limits",
    "",
    `Only the supplied public URL${targets.length === 1 ? " was" : "s were"} visited; Idiom did not crawl links, and form submission and non-GET requests were blocked while probing:`,
    "",
    ...targets.map((target) => `- ${text(target)}`),
    "",
    "The following were not judged because quick review has no declared states, fixtures, credentials, product document, or design document:",
    "",
    "- fixture-dependent error and empty states",
    "- authenticated surfaces",
    "- destinations behind forms or other interactions",
    "- product-specific intent and design-law judgments",
    "- reference alignment and design-token judgments",
    "",
    "To judge those surfaces, run `idiom init`, define a flow manifest, then run `idiom review <flow>`.",
    "",
  ];
}

function text(value: string): string {
  return value
    .replace(/([\\`|[\]*_#])/g, "\\$1")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/\r\n?|\n/g, "<br>");
}

function fencedEvidence(
  label: string,
  value: string,
  language = "text",
): string[] {
  const normalized = value.replace(/\r\n?/g, "\n");
  const longestRun = Math.max(
    0,
    ...(normalized.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return [label, "", `${fence}${language}`, normalized, fence, ""];
}

/**
 * Repeated off-scale values asked as one question each, in place of the
 * findings they stand for. Renders nothing when there are none.
 */
export function designSystemQuestionsMarkdown(
  decisions: UnruledDecision[] | undefined,
): string[] {
  const questions = (decisions ?? []).filter(
    (decision) => decision.scaleCluster !== undefined,
  );
  if (questions.length === 0) return [];
  const lines = [
    `## Design system questions (${questions.length})`,
    "",
    "Each repeats one off-scale value in one context. Its occurrences are held here instead of being reported as separate findings until you answer.",
    "",
  ];
  for (const decision of questions) {
    const cluster = decision.scaleCluster as NonNullable<
      UnruledDecision["scaleCluster"]
    >;
    lines.push(
      `### ${text(decision.id)}: ${text(cluster.value)} on ${text(cluster.componentLabel)}`,
      "",
      text(decision.question),
      "",
      `- Occurrences: ${cluster.count} (${cluster.distinctStates} state${cluster.distinctStates === 1 ? "" : "s"}, ${cluster.distinctElements} element${cluster.distinctElements === 1 ? "" : "s"})`,
      `- Context: ${text(cluster.context.component)} in ${text(cluster.context.landmark)} at ${text(cluster.context.viewport)}`,
      `- Declared scale: ${text(decision.nearestLawExcerpt)}`,
      `- Suggested token: \`${cluster.suggestedToken}\``,
      "",
      "Examples:",
      "",
      ...cluster.examples.map(
        (example) =>
          `- ${text(example.screenshot)} — \`${example.selector.replaceAll("`", "'")}\`${example.crop === undefined ? "" : ` — [crop](${example.crop})`}`,
      ),
      "",
      "Answer:",
      "",
      "```sh",
      `idiom ruling --decision ${decision.id} --add-step [--token ${cluster.suggestedToken}]`,
      `idiom ruling --decision ${decision.id} --drift`,
      "```",
      "",
      "Skip by not answering; it is asked again next run.",
      "",
    );
  }
  return lines;
}

function screenshotPathForLabel(
  tuples: CheckTuple[],
  label: string,
): string | undefined {
  return tuples.find((tuple) => {
    const tupleLabel = tuple.colorSchemeAxis
      ? `${tuple.state}/${tuple.viewport}/${tuple.colorScheme}`
      : `${tuple.state}/${tuple.viewport}`;
    return tupleLabel === label;
  })?.screenshotPath;
}

/** The representative's crop, else its first screenshot. */
export function groupCrop(
  group: FindingGroup,
  findings: Finding[],
): string | undefined {
  const screenshots =
    findings.find((finding) => finding.id === group.representative)?.evidence
      .screenshots ?? [];
  return screenshots.find((path) => path.includes("/crops/")) ?? screenshots[0];
}

function repeatedFindingsMarkdown(
  groups: FindingGroup[],
  findings: Finding[],
): string[] {
  const repeated = groups.filter(isRepeated);
  if (repeated.length === 0) return [];
  return [
    "## Repeated findings",
    "",
    "The same element failing the same rule, listed once with everywhere it was seen. Each member is still reported below under its own state.",
    "",
    ...repeated.map((group) => {
      const representative = findings.find(
        (finding) => finding.id === group.representative,
      );
      const params = representative?.verification.params ?? {};
      const where =
        typeof params.selector === "string"
          ? params.selector
          : (group.rule ?? group.category);
      const crop = groupCrop(group, findings);
      return `- ${group.id}: ${group.category} (${group.severity}) — ${text(where)} — ${describeSpread(group)}. Members: ${group.members.map((member) => member.id).join(", ")}.${crop === undefined ? "" : ` Crop: [${text(crop)}](${crop})`}`;
    }),
    "",
  ];
}

/** The advisory design-intent review, apart from every gating finding. */
export function advisoryMarkdown(review: AdvisoryReview): string[] {
  const lines = [
    "## Advisory design review (does not gate)",
    "",
    "A model pass told each declared pattern's intent, asked only for spacing, hierarchy and coherence problems. These results never fail `idiom check`, are not selected or ticketed, and cannot be decided through `idiom decide`.",
    "",
  ];
  if (review.outcome.kind === "degraded")
    lines.push(`Incomplete: ${text(review.outcome.reason)}`, "");
  if (review.outcome.kind === "full" && review.outcome.fallback !== undefined)
    lines.push(text(fallbackSentence(review.outcome.fallback)), "");
  for (const pattern of review.patterns) {
    lines.push(
      `### ${text(pattern.id)}`,
      "",
      `Intent: ${text(pattern.intent)}`,
      "",
      `Reference: ${pattern.reference === undefined ? "none" : text(pattern.reference)}`,
      "",
      `Status: ${pattern.status}${pattern.reason === undefined ? "" : ` (${text(pattern.reason)})`}`,
      "",
    );
    if ((pattern.truncatedReferences ?? []).length > 0)
      lines.push(
        text(truncatedReferencesSentence(pattern.truncatedReferences ?? [])),
        "",
      );
    if (pattern.deterministicContextLimit !== undefined)
      lines.push(
        text(deterministicContextSentence([pattern.deterministicContextLimit])),
        "",
      );
    if (pattern.status === "ok" && pattern.findings.length === 0)
      lines.push("No advisory findings.", "");
    for (const { aspect, section, sectionHeading, finding } of pattern.findings)
      lines.push(
        `#### ${finding.id}: ${aspect} (${finding.severity}, advisory)`,
        "",
        `Section: ${text(section)}${sectionHeading === undefined ? "" : ` (${text(sectionHeading)})`} · ${text(finding.state)}/${text(finding.viewport)}${finding.colorScheme === undefined ? "" : `/${finding.colorScheme}`}`,
        "",
        `Basis: ${text(basisDescription(finding))}`,
        `Machine condition: ${text(acceptanceDescription(finding.acceptance))}`,
        text(finding.explanation),
        ...(finding.evidence.filmstrip?.sheet
          ? [
              `Filmstrip: [${text(finding.evidence.filmstrip.sheet)}](${finding.evidence.filmstrip.sheet})`,
              "",
            ]
          : []),
        "",
        ...(finding.fix === undefined ? [] : [`Fix: ${text(finding.fix)}`, ""]),
        ...acceptanceText(finding).map((line) => `Done when: ${text(line)}`),
        "",
        `${finding.evidence.filmstrip?.sheet ? `Filmstrip: [${finding.evidence.filmstrip.sheet}](${finding.evidence.filmstrip.sheet}) · ` : ""}Evidence: ${finding.evidence.screenshots.map((path) => `[${path}](${path})`).join(" · ")}`,
        "",
      );
  }
  return lines;
}

/** Explains the per-entry decision label on deferred findings. */
export const DEFERRED_DECISION_LEGEND =
  "Each entry is marked: `decision target` ids already have a catalog lineage and can be passed to `idiom decide --finding <id>`; `report-only` ids name the finding in this report only and are not `idiom decide --finding` targets.";

export const MATERIAL_DECISION_NOTE =
  "Actionable findings above are recorded in findings.json and can be passed to `idiom decide --finding <id>`.";

/** The coverage line of a live run whose stopped workers left states unjudged. */
export function unjudgedStatesLine(labels: string[]): string {
  return labels.length === 1
    ? `Coverage: 1 state was not judged because its worker stopped first: ${labels[0]}.`
    : `Coverage: ${labels.length} states were not judged because their workers stopped first: ${labels.join(", ")}.`;
}

export function renderReport(options: {
  /** Project review only; standalone quick findings never enter its catalog. */
  reviewRunId?: string | undefined;
  interactionContract?: InteractionContract | undefined;
  humanFound?: HumanFoundSummary | undefined;
  now?: Date | undefined;
  flow: string;
  commit: string;
  /** `idiom check` only: the commit's distance from the base branch. */
  tested?: TestedCommit | undefined;
  build?: ProductionBuild | undefined;
  reportCoverage?: ReportCoverage | undefined;
  findings: Finding[];
  unruledDecisions?: UnruledDecision[] | undefined;
  discardedDecisionObservations?: number | undefined;
  tuples: CheckTuple[];
  coverage: Array<{ tuple: CheckTuple; coverage: CheckCoverage }>;
  captureCoverage?: CheckCoverage[] | undefined;
  narrowWidth?: number | undefined;
  outcome: ReviewOutcome;
  page?: PageReviewScope | undefined;
  advisory?: AdvisoryReview | undefined;
  /** Text references the model saw in bounded form. */
  truncatedReferences?: TruncatedReference[] | undefined;
  /** Prompts whose deterministic findings context was bounded. */
  deterministicContextLimits?: DeterministicContextLimit[] | undefined;
  /** Set when the Claude Code critique split or left out evidence. */
  critiqueEvidenceLimits?: CritiqueEvidenceLimits | undefined;
  suppressed?: SuppressedFinding[] | undefined;
  deferred?: Finding[] | undefined;
  /** Deferred ids `idiom decide --finding` accepts; absent means all are report-only. */
  deferredDecisionTargets?: ReadonlySet<string> | undefined;
  /** Acknowledgements on this run's findings that no longer hold. */
  acknowledgementLapses?: AcknowledgementLapse[] | undefined;
  groups?: FindingGroup[] | undefined;
  severityOverrides?:
    | Array<{
        fingerprint: string;
        override: RuleOverride;
        original: Finding["severity"];
        effective: Finding["severity"];
      }>
    | undefined;
  /** `check` only: first-seen ranges of this run's new findings, by introductionKey. */
  introductions?: ReadonlyMap<string, RecordedIntroduction> | undefined;
  /** Each reviewed state's surface kind and where it came from. */
  surfaceKinds?: StateSurfaceKind[] | undefined;
  /** Findings whose severity a declared surface kind moved. */
  kindSeverities?: KindSeverity[] | undefined;
  /** Set when the run was interrupted and check reviewed what finished. */
  incomplete?: ReportIncomplete | undefined;
  /** Live runs: states a stopped worker never finished. */
  unjudgedStates?: string[] | undefined;
}): string {
  const axisAware = options.tuples.some((tuple) => tuple.colorSchemeAxis);
  const truncatedReferencesLines =
    (options.truncatedReferences ?? []).length === 0
      ? []
      : [
          text(truncatedReferencesSentence(options.truncatedReferences ?? [])),
          "",
        ];
  const deterministicContextLines =
    (options.deterministicContextLimits ?? []).length === 0
      ? []
      : [
          text(
            deterministicContextSentence(
              options.deterministicContextLimits ?? [],
            ),
          ),
          "",
        ];
  const heading =
    options.outcome.kind === "full"
      ? "Full"
      : options.outcome.kind === "deterministic-only"
        ? "Deterministic-only"
        : options.outcome.kind === "quick"
          ? "Quick"
          : "Degraded";
  const lines = [
    `# ${heading} review: ${options.flow}`,
    "",
    ...(options.incomplete === undefined
      ? []
      : [...incompleteBanner(options.incomplete).map(text), ""]),
    ...((options.unjudgedStates ?? []).length === 0
      ? []
      : [text(unjudgedStatesLine(options.unjudgedStates ?? [])), ""]),
    ...(options.interactionContract
      ? [interactionContractMarkdown(options.interactionContract), ""]
      : []),
    ...(options.humanFound
      ? [humanFoundLine(options.humanFound, options.now ?? new Date()), ""]
      : []),
    options.outcome.kind === "quick"
      ? `Source commit: \`${options.commit}\` (live URL capture; no Git source identity)`
      : `Captured commit: \`${options.commit}\``,
    ...(options.tested === undefined
      ? []
      : [`Tested: ${testedText(options.tested, (part) => `\`${part}\``)}`]),
    ...(options.reportCoverage?.designCoverage === undefined
      ? []
      : [
          `Design: ${designCoverageLine(options.reportCoverage.designCoverage, { text, code: (command) => `\`${command}\`` })}`,
        ]),
    ...(options.build === undefined
      ? []
      : [`Production build: \`${options.build.id}\``]),
    "",
    ...(options.reportCoverage?.runDiagnostics ?? []).map(text),
    `${options.findings.length} actionable finding${options.findings.length === 1 ? "" : "s"}. Each finding is reported independently; no aggregate rating is produced.`,
    "",
  ];
  const acknowledgedIds = new Set(
    [...options.findings, ...(options.deferred ?? [])]
      .filter((finding) => finding.acknowledgement !== undefined)
      .map((finding) => finding.id),
  );
  const decidable =
    options.findings.some((finding) => finding.acknowledgement === undefined) ||
    (options.deferred ?? []).some(
      (finding) =>
        !finding.acknowledgement &&
        options.deferredDecisionTargets?.has(finding.id),
    ) ||
    (options.groups ?? [])
      .filter(isRepeated)
      .some((group) =>
        group.members.some(
          (member) =>
            !acknowledgedIds.has(member.id) &&
            (!member.deferred ||
              options.deferredDecisionTargets?.has(member.id)),
        ),
      );
  if (options.reviewRunId !== undefined && decidable)
    lines.push(reviewHint(options.reviewRunId, { markdown: true }), "");
  lines.push(
    ...repeatedFindingsMarkdown(options.groups ?? [], [
      ...options.findings,
      ...(options.deferred ?? []),
    ]),
  );
  if (options.reportCoverage !== undefined) {
    lines.push(renderCoverageMarkdown(options.reportCoverage, false), "");
  }
  if (options.outcome.kind === "quick") {
    lines.push(
      "Model layer: unavailable in quick review; deterministic checks ran against the captured public pages.",
      "",
    );
  } else if (options.outcome.kind === "full") {
    lines.push(
      options.outcome.fallback === undefined
        ? "Model layer: completed successfully."
        : `Model layer: ${text(fallbackSentence(options.outcome.fallback))}`,
      "",
      ...truncatedReferencesLines,
      ...deterministicContextLines,
      ...(options.critiqueEvidenceLimits === undefined
        ? []
        : [text(describeEvidenceLimits(options.critiqueEvidenceLimits)), ""]),
    );
  } else if (options.outcome.kind === "deterministic-only") {
    lines.push("Model layer: skipped by choice (`--deterministic-only`).", "");
  } else {
    lines.push(
      "## Model layer did not run",
      "",
      `${text(degradedReasonSentence(options.outcome.reason))} Deterministic findings remain available.`,
      "",
      ...truncatedReferencesLines,
      ...deterministicContextLines,
    );
  }
  if (options.page !== undefined)
    lines.push(...pageScopeMarkdown(options.page));
  // Page reviews are standalone and take no part in rulings.
  const rulings =
    options.outcome.kind !== "quick" && options.page === undefined;
  if (options.outcome.kind !== "quick")
    lines.push(...designSystemQuestionsMarkdown(options.unruledDecisions));
  const modelDecisions = options.unruledDecisions?.filter(
    (decision) => decision.scaleCluster === undefined,
  );
  if (rulings) lines.push("## Unruled decisions", "");
  if (rulings && options.outcome.kind !== "full") {
    lines.push(
      options.outcome.kind === "deterministic-only"
        ? "Unavailable because the model layer was skipped."
        : "Unavailable because the model layer did not complete.",
      "",
    );
  } else if (rulings && options.outcome.kind === "full") {
    const discarded = options.discardedDecisionObservations ?? 0;
    if (discarded > 0)
      lines.push(
        `${discarded} incomplete or unsupported observation${discarded === 1 ? " was" : "s were"} discarded; unruled-decision analysis may be incomplete.`,
        "",
      );
    if ((modelDecisions?.length ?? 0) === 0)
      lines.push("None qualified across multiple states in this review.", "");
    for (const decision of modelDecisions ?? []) {
      lines.push(
        `### ${text(decision.id)}: ${text(decision.choiceKey)}`,
        "",
        text(decision.question),
        "",
        ...fencedEvidence(
          "Nearest design-law passage:",
          decision.nearestLawExcerpt,
          "markdown",
        ),
        "Recurring evidence:",
        "",
        ...decision.occurrences.map(
          (item) =>
            `- ${text(item.state)} / ${text(item.viewport)}${item.colorScheme === undefined ? "" : ` / ${item.colorScheme}`} — ${text(item.screenshot)}`,
        ),
        "",
      );
      if (decision.candidates.length === 0) {
        lines.push(
          "No precedent-backed candidate is available. The question requires human wording or an explicit no-rule decision.",
          "",
        );
      } else {
        lines.push("Candidate rulings (not applied):", "");
        for (const [index, candidate] of decision.candidates.entries()) {
          lines.push(`${index + 1}. ${text(candidate.wording)}`, "");
          if (candidate.precedent.kind === "law")
            lines.push(
              ...fencedEvidence(
                "   Precedent — exact design-law excerpt:",
                candidate.precedent.excerpt,
                "markdown",
              ),
            );
          else {
            const path = screenshotPathForLabel(
              options.tuples,
              candidate.precedent.screenshot,
            );
            lines.push(
              `   Precedent — governed screenshot: ${path === undefined ? text(candidate.precedent.screenshot) : `[${text(candidate.precedent.screenshot)}](${path})`} (${text(candidate.precedent.state)} / ${text(candidate.precedent.viewport)}${candidate.precedent.colorScheme === undefined ? "" : ` / ${candidate.precedent.colorScheme}`})`,
              "",
            );
          }
        }
      }
    }
  }
  const rankedFindings = orderFindings(
    options.findings,
    buildIssueRankingContext(options.tuples),
  );
  const states = [...new Set(options.tuples.map((tuple) => tuple.state))];
  for (const state of states) {
    lines.push(`## ${state}`, "");
    const stateKind = options.surfaceKinds?.find(
      (entry) => entry.state === state,
    );
    if (stateKind !== undefined)
      lines.push(`Surface kind: ${surfaceKindLabel(stateKind)}`, "");
    for (const tuple of options.tuples.filter(
      (entry) => entry.state === state,
    )) {
      lines.push(
        `### ${tuple.viewport}${axisAware ? ` / ${tuple.colorScheme}` : ""} (${tuple.width}×${tuple.height})${tuple.combination === undefined ? "" : ` [${text(tuple.combination)}]`}${tuple.intermediateWidth ? INTERMEDIATE_WIDTH_LABEL : ""}${STRESS_LABEL(tuple)}`,
        "",
      );
      const designs = tupleDesigns(tuple);
      for (const design of designs) {
        const name =
          designs.length > 1
            ? ` (${text(design.descriptor.name ?? "design")})`
            : "";
        lines.push(
          `${designSourceTitle(design.descriptor)}${name}: ${text(design.descriptor.source)}`,
          "",
          ...(design.regions?.uncompared.length
            ? [
                `Not compared: ${design.regions.uncompared.map((band) => `${band.side} rows ${band.top}–${band.top + band.height} px`).join("; ")}`,
                "",
              ]
            : []),
        );
        for (const note of designNotes(design)) lines.push(text(note), "");
        const figma = design.descriptor.figma;
        if (figma)
          lines.push(
            `Figma file version ${text(figma.version)} · [frame](${figma.link}) · variables: ${text(figma.variables)}`,
            "",
          );
        if (design.unavailable)
          lines.push(`Design unavailable: ${text(design.unavailable)}`, "");
        else if (design.screenshotPath)
          lines.push(`![Design${name}](${design.screenshotPath})`, "");
      }
      if (
        designs.some((design) => !design.unavailable && design.screenshotPath)
      )
        lines.push("App capture:", "");
      if (tuple.screenshotPath !== undefined)
        lines.push(
          `![${state} at ${tuple.viewport}${axisAware ? ` in ${tuple.colorScheme}` : ""}](${tuple.screenshotPath})`,
          "",
        );
      if (tuple.failure !== undefined)
        lines.push(
          `${tuple.failure.unfinished ? "Not finished" : tuple.failure.errored ? "Errored" : "Capture failure"}: ${text(tuple.failure.message)} ([metadata](${tuple.metadataPath}))`,
          "",
        );
      const findings = rankedFindings.filter(
        (finding) =>
          finding.state === state &&
          finding.viewport === tuple.viewport &&
          finding.colorScheme ===
            (tuple.colorSchemeAxis ? tuple.colorScheme : undefined),
      );
      if (findings.length === 0) {
        lines.push(
          tuple.failure?.budgetDeferred
            ? "Review deferred: budget reached before this state."
            : tuple.failure?.hostDeferred
              ? "Review deferred for this coordinate."
              : tuple.failure?.unfinished
                ? "Not judged: the run stopped before this state finished."
                : tuple.failure?.errored
                  ? "Not judged: Idiom errored on this state."
                  : "No findings.",
          "",
        );
        continue;
      }
      for (const finding of findings) {
        const severityOverride = options.severityOverrides?.find(
          (item) => item.fingerprint === finding.fingerprint,
        );
        const kindSeverity = options.kindSeverities?.find(
          (item) => item.fingerprint === finding.fingerprint,
        );
        lines.push(
          `#### ${finding.id}: ${finding.category} (${finding.severity})`,
          "",
          ...(finding.acknowledgement === undefined
            ? []
            : [acknowledgementMarkdown(finding.acknowledgement), ""]),
          ...introductionMarkdown(finding, options.introductions),
          ...(finding.evidence.designDrift
            ? [
                driftLine(finding.evidence.designDrift),
                "",
                ...designDriftMarkdown(finding.evidence.designDrift),
                ...(finding.evidence.designDrift.crops ?? []).map(
                  (crop) => `[${crop.label}](${crop.path})`,
                ),
                "",
                `Fix: ${text(finding.fix ?? "")}`,
                "",
              ]
            : []),
          ...(finding.evidence.approvedLook
            ? approvedLookMarkdown(finding.evidence.approvedLook)
            : []),
          `Layer: ${finding.layer}${finding.basisDetails?.kind === "judged" && finding.basisDetails.confidence !== undefined ? ` · Confidence: ${finding.basisDetails.confidence}` : ""}`,
          "",
          ...(kindSeverity === undefined
            ? []
            : [kindSeverityText(kindSeverity), ""]),
          ...(severityOverride === undefined
            ? []
            : [
                `Severity override: ${severityOverride.original} -> ${severityOverride.effective} by rule ${text(severityOverride.override.id)} (${text(severityOverride.override.reason)})`,
                "",
              ]),
          ...(finding.rule === undefined
            ? []
            : [`Guidance: ${text(finding.rule)}`, ""]),
          ...((finding.evidence.references?.length ?? 0) === 0
            ? []
            : [
                `References: ${finding.evidence.references?.map(text).join(" · ")}`,
                "",
              ]),
          `Basis: ${text(basisDescription(finding))}`,
          `Machine condition: ${text(acceptanceDescription(finding.acceptance))}`,
          text(finding.explanation),
          ...(finding.evidence.filmstrip?.sheet
            ? [
                `Filmstrip: [${text(finding.evidence.filmstrip.sheet)}](${finding.evidence.filmstrip.sheet})`,
                "",
              ]
            : []),
          "",
        );
        const pageEvidence = pageFindingEvidence(finding, options.page);
        if (pageEvidence.section !== undefined)
          lines.push(`Section: ${text(pageEvidence.section)}`, "");
        for (const citation of pageEvidence.citations)
          lines.push(text(citation), "");
        if (pageEvidence.fix !== undefined)
          lines.push(`Fix: ${text(pageEvidence.fix)}`, "");
        if (finding.evidence.consoleExcerpt !== undefined)
          lines.push(
            ...fencedEvidence(
              "Console evidence:",
              finding.evidence.consoleExcerpt,
            ),
          );
        if (finding.evidence.serverLogExcerpt !== undefined)
          lines.push(
            ...fencedEvidence(
              "Server log (around the request):",
              finding.evidence.serverLogExcerpt,
            ),
          );
        if (finding.evidence.domSnippet !== undefined)
          lines.push(
            ...fencedEvidence(
              "DOM evidence:",
              finding.evidence.domSnippet,
              "html",
            ),
          );
        if ((finding.evidence.axeNodes?.length ?? 0) > 0)
          lines.push(
            ...fencedEvidence(
              "Accessibility evidence:",
              JSON.stringify(finding.evidence.axeNodes, null, 2),
              "json",
            ),
          );
        const extras = [
          ...pendingPhaseShots(finding),
          ...(finding.evidence.artifacts ?? []).filter(
            (path) => !finding.evidence.screenshots.includes(path),
          ),
        ];
        if (extras.length > 0)
          lines.push(
            `Evidence: ${extras.map((path) => `[${path}](${path})`).join(" · ")}`,
            "",
          );
        lines.push(
          "Acceptance:",
          "",
          ...acceptanceText(finding).map((criterion) => `- ${text(criterion)}`),
          "",
        );
        if (finding.verification.kind === "deterministic-check")
          lines.push(
            `Verification: re-run \`${finding.verification.check ?? finding.category}\`.`,
            "",
          );
        else if (finding.verification.kind === "recapture-visual")
          lines.push(
            "Verification: recapture this state and visually compare the cited surface.",
            "",
          );
        else lines.push("Verification: manual confirmation is required.", "");
      }
    }
  }
  if ((options.acknowledgementLapses?.length ?? 0) > 0) {
    lines.push("## Acknowledgements", "");
    for (const lapse of options.acknowledgementLapses ?? [])
      lines.push(`- ${text(lapse.message)}`);
    lines.push("");
  }
  lines.push("## Suppressed findings", "");
  lines.push("Suppressed by prior decision or project rule:", "");
  if ((options.suppressed?.length ?? 0) === 0) {
    lines.push("None.", "");
  } else {
    for (const suppressed of options.suppressed ?? []) {
      const { finding } = suppressed;
      lines.push(
        `### ${finding.id}: ${finding.category} — ${finding.state}/${finding.viewport}${finding.colorScheme === undefined ? "" : `/${finding.colorScheme}`}${finding.combination === undefined ? "" : ` [${text(finding.combination)}]`}`,
        "",
        `Layer: ${finding.layer}`,
        "",
        `Fingerprint: \`${finding.fingerprint}\``,
        "",
        `Basis: ${text(basisDescription(finding))}`,
        `Machine condition: ${text(acceptanceDescription(finding.acceptance))}`,
        text(finding.explanation),
        ...(finding.evidence.filmstrip?.sheet
          ? [
              `Filmstrip: [${text(finding.evidence.filmstrip.sheet)}](${finding.evidence.filmstrip.sheet})`,
              "",
            ]
          : []),
        "",
        ...("decision" in suppressed
          ? [
              `Decision: ${suppressed.decision.decision} (${suppressed.decision.scope}) on ${text(suppressed.decisionFindingId ?? finding.id)} — ${text(suppressed.decision.reason ?? "standing rule-scope rejection")}`,
            ]
          : [
              `Rule: ${text(suppressed.override.id)} — ${text(suppressed.override.reason)}`,
            ]),
        "",
      );
    }
  }
  lines.push("## Evaluated but not selected", "");
  lines.push(
    options.outcome.kind === "quick"
      ? "Eligible findings outside the five-finding material cap:"
      : "Eligible findings outside the configured material-finding cap:",
    "",
  );
  if ((options.deferred?.length ?? 0) === 0) {
    lines.push("None.", "");
  } else {
    lines.push(DEFERRED_DECISION_LEGEND, "");
    if (options.outcome.kind !== "quick" && options.page === undefined)
      lines.push(MATERIAL_DECISION_NOTE, "");
    for (const finding of options.deferred ?? []) {
      const severityOverride = options.severityOverrides?.find(
        (item) => item.fingerprint === finding.fingerprint,
      );
      const kindSeverity = options.kindSeverities?.find(
        (item) => item.fingerprint === finding.fingerprint,
      );
      const decisionLabel =
        options.deferredDecisionTargets?.has(finding.id) === true
          ? `Decision target: \`idiom decide --finding ${finding.id}\``
          : "Report-only: not an `idiom decide --finding` target";
      lines.push(
        `- ${finding.id} (${finding.severity})${finding.acknowledgement === undefined ? "" : ` — ${acknowledgementMarkdown(finding.acknowledgement)}`} — ${decisionLabel} — Layer: ${finding.layer}${finding.basisDetails?.kind === "judged" && finding.basisDetails.confidence !== undefined ? ` · Confidence: ${finding.basisDetails.confidence}` : ""} — ${text(finding.flow)} / ${text(finding.state)} / ${text(finding.viewport)}${finding.colorScheme === undefined ? "" : ` / ${finding.colorScheme}`}${finding.combination === undefined ? "" : ` [${text(finding.combination)}]`} — ${text(basisDescription(finding))} — ${text(finding.explanation)}${kindSeverity === undefined ? "" : ` — ${kindSeverityText(kindSeverity)}`}${severityOverride === undefined ? "" : ` — Severity override: ${severityOverride.original} -> ${severityOverride.effective} by rule ${text(severityOverride.override.id)} (${text(severityOverride.override.reason)})`}`,
      );
      if (finding.evidence.designDrift)
        lines.push(
          "",
          `Fix: ${text(finding.fix ?? "")}`,
          "",
          ...(finding.evidence.designDrift.crops ?? []).map(
            (crop) => `[${crop.label}](${crop.path})`,
          ),
          "",
        );
    }
    lines.push("");
  }
  lines.push("## Check coverage", "");
  if (options.narrowWidth === undefined)
    lines.push(
      "The responsive check was unavailable because the capture has no viewport tuples.",
      "",
    );
  else {
    const narrowNames = options.tuples
      .filter((tuple) => tuple.width === options.narrowWidth)
      .map((tuple) => tuple.viewport);
    lines.push(
      `The responsive check (responsive-break) runs only at the minimum captured CSS width, ${options.narrowWidth}px (${[...new Set(narrowNames)].sort().join(", ")}); at other viewports it is reported as not applicable.`,
      "",
    );
  }
  lines.push(
    axisAware
      ? "| State | Viewport | Scheme | Check | Coverage | Reason |"
      : "| State | Viewport | Check | Coverage | Reason |",
    axisAware
      ? "| --- | --- | --- | --- | --- | --- |"
      : "| --- | --- | --- | --- | --- |",
  );
  for (const coverage of options.captureCoverage ?? []) {
    lines.push(
      axisAware
        ? `| — | — | — | ${coverage.check} | ${coverageStatusText(coverage.status)} | ${text(paintedCoverageText(coverage))} |`
        : `| — | — | ${coverage.check} | ${coverageStatusText(coverage.status)} | ${text(paintedCoverageText(coverage))} |`,
    );
  }
  for (const entry of options.coverage) {
    lines.push(
      axisAware
        ? `| ${text(entry.tuple.state)} | ${text(entry.tuple.viewport)} | ${entry.tuple.colorScheme ?? "light"} | ${entry.coverage.check} | ${coverageStatusText(entry.coverage.status)} | ${text(paintedCoverageText(entry.coverage))} |`
        : `| ${text(entry.tuple.state)} | ${text(entry.tuple.viewport)} | ${entry.coverage.check} | ${coverageStatusText(entry.coverage.status)} | ${text(paintedCoverageText(entry.coverage))} |`,
    );
  }
  lines.push("");
  if (options.advisory !== undefined)
    lines.push(...advisoryMarkdown(options.advisory));
  if (options.outcome.kind === "quick") {
    lines.push(...quickLimitsMarkdown(options.outcome.targets));
  }
  return `${lines.join("\n")}\n`;
}

/** Shown on an acknowledged finding: visible, but not counted. */
export function acknowledgementLabel(
  acknowledgement: NonNullable<Finding["acknowledgement"]>,
): string {
  return `acknowledged (${acknowledgement.reference})${acknowledgement.until === undefined ? "" : ` until ${acknowledgement.until}`}`;
}

/** The first-seen line of a new finding, from check's attribution. */
export function findingIntroduction(
  finding: Finding,
  introductions: ReadonlyMap<string, RecordedIntroduction> | undefined,
): RecordedIntroduction | undefined {
  return introductions?.get(
    introductionKey(tupleCoordinateKey(finding), finding.fingerprint),
  );
}

function introductionMarkdown(
  finding: Finding,
  introductions: ReadonlyMap<string, RecordedIntroduction> | undefined,
): string[] {
  const introduction = findingIntroduction(finding, introductions);
  return introduction === undefined
    ? []
    : [text(appearedLine(introduction)), ""];
}

function acknowledgementMarkdown(
  acknowledgement: NonNullable<Finding["acknowledgement"]>,
): string {
  return `**Acknowledged (${text(acknowledgement.reference)})**${acknowledgement.until === undefined ? "" : ` until ${acknowledgement.until}`} — not counted toward --fail-on or as new${acknowledgement.note === undefined ? "" : `. Note: ${text(acknowledgement.note)}`}`;
}

export async function writeReport(
  runDirectory: string,
  report: string,
): Promise<string> {
  const path = join(runDirectory, "report.md");
  const temporary = `${path}.tmp`;
  await writeFile(temporary, report);
  await rename(temporary, path);
  return path;
}

/** The finding line for a design-drift comparison: a region or a property. */
/** One `property: before → after` line per change, then the crop pair. */
function approvedLookMarkdown(
  evidence: NonNullable<Finding["evidence"]["approvedLook"]>,
): string[] {
  return [
    ...evidence.changes.map(
      (change) =>
        `- ${text(change.part === undefined ? change.property : `${change.part} ${change.property}`)}: ${text(change.before)} → ${text(change.after)}`,
    ),
    ...(evidence.changes.length ? [""] : []),
    ...(evidence.crops ?? []).map((crop) => `[${crop.label}](${crop.path})`),
    ...(evidence.crops?.length ? [""] : []),
  ];
}

export function driftLine(drift: DesignDriftEvidence): string {
  if (drift.region)
    return `Region ${drift.region.id} · covers: ${drift.region.elements.length ? drift.region.elements.map((selector) => `\`${text(selector)}\``).join(", ") : "no single element"} · offset ${drift.region.offset}px`;
  return `Match: ${text(drift.method)} · Property: ${text(drift.property)}`;
}
export function designSourceTitle(descriptor: DesignDescriptor): string {
  return descriptor.resolved?.kind === "image"
    ? "Design image"
    : descriptor.resolved?.kind === "site"
      ? "Reference site"
      : "Design source";
}
/** Figma layer links and design-decision tables for a drift finding. */
function designDriftMarkdown(
  drift: NonNullable<Finding["evidence"]["designDrift"]>,
): string[] {
  const lines: string[] = [];
  if (drift.designLayerPath)
    lines.push(
      `Figma layer: ${drift.designLink ? `[${text(drift.designLayerPath)}](${drift.designLink})` : text(drift.designLayerPath)}${drift.designVariable ? ` · variable ${text(drift.designVariable)}` : ""}`,
      "",
    );
  const decision = drift.designDecision;
  if (decision)
    lines.push(
      "| Reference | Value | Matches build |",
      "| --- | --- | --- |",
      ...decision.references.map(
        (reference) =>
          `| ${reference.link ? `[${text(reference.name)}](${reference.link})` : text(reference.name)} | ${text(JSON.stringify(reference.value))} | ${reference.matchesBuild ? "yes" : "no"} |`,
      ),
      `| App (build) | ${text(JSON.stringify(decision.appValue))} | — |`,
      "",
    );
  if (drift.chosenReference)
    lines.push(`Chosen reference: ${text(drift.chosenReference)}`, "");
  return lines;
}
