import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  acceptanceDescription,
  acceptanceText,
  basisDescription,
} from "../findings/presentation.js";
import { interactionContractMarkdown } from "../interaction-contract/report.js";
import type { InteractionContract } from "../interaction-contract/schema.js";
import {
  type ReportCoverage,
  renderCoverageMarkdown,
} from "../report/coverage.js";
import { steerMarkdown } from "../steer/report.js";
import type { SteerVerification } from "../steer/types.js";
import type { AttachmentManifest } from "./attachments.js";
import {
  type DesignAssetVerification,
  designAssetMarkdown,
} from "./design-assets.js";
import type { VerificationEvaluation } from "./evaluate.js";
import { TEXT_BOUNDARY } from "./profile.js";

function cell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, "<br>");
}

function reductionText(evaluation: VerificationEvaluation): string[] {
  return evaluation.calibrations.flatMap((calibration) => {
    const reductions = calibration.baselineProfile.reductions;
    const baselineVersion = calibration.negotiated === "v1-compatible" ? 1 : 2;
    const lines = [
      `- \`${calibration.state}/${calibration.viewport}${calibration.colorScheme === undefined ? "" : `/${calibration.colorScheme}`}\`: historical observation v${baselineVersion}; current observations v2/v2; full-v2 A/B equal; negotiated \`${calibration.negotiated}\` A/B equal; deterministic result sets A/B equal.`,
      `  - Signatures: full-v2 current \`${calibration.fullV2Signature}\`; negotiated historical \`${calibration.baselineProfile.signature}\`; negotiated current \`${calibration.currentProfileB.signature}\`.`,
      `  - Historical reduction: ${reductions.excludedNonRendered} non-rendered records excluded; text suppressed for ${reductions.textSuppressedBoundary} 500-character boundaries, ${reductions.textSuppressedTemporal} temporal records, and ${reductions.textSuppressedMask} masked records; ${reductions.geometrySuppressed} geometry records suppressed.`,
    ];
    for (const mask of reductions.maskStatus)
      lines.push(
        `  - Mask \`${mask.selector}\`: A/B membership agreed; ${mask.status}; transferred paths: ${mask.paths.length === 0 ? "none" : mask.paths.map((path) => `\`${path}\``).join(", ")}.`,
      );
    return lines;
  });
}

function pairSuppressionText(evaluation: VerificationEvaluation): string[] {
  const lines = evaluation.findings.flatMap((verdict) => {
    const suppression = verdict.locus?.pairTextSuppression;
    if (suppression === undefined || suppression.paths.length === 0) return [];
    return [
      `- \`${verdict.finding.id}\` (${verdict.locus?.source}): text omitted on all compared sides for ${suppression.paths.map((path) => `\`${path}\``).join(", ")} (${TEXT_BOUNDARY}-character boundary reached on at least one side); historical records affected: ${suppression.historicalRecords}, current: ${suppression.currentRecords}.`,
    ];
  });
  return lines.length === 0
    ? []
    : ["### Pair-level text suppression", "", ...lines, ""];
}

type VerificationReportOptions = {
  interactionContract?: InteractionContract | undefined;
  flow: string;
  baselineRunId: string;
  currentRunA: string;
  currentRunB: string;
  evaluation?: VerificationEvaluation | undefined;
  manifest: AttachmentManifest;
  noFindings?: boolean | undefined;
  diagnostic?: string | undefined;
  reportCoverage?: ReportCoverage | undefined;
  /** The pinned design asset's own pass; a text section, never an attachment. */
  designAssets?: DesignAssetVerification | undefined;
  steer?: SteerVerification | undefined;
};

export function renderVerificationReport(
  options: VerificationReportOptions,
): string {
  const rendered = renderVerificationBody(options);
  const contract = options.interactionContract
    ? `${rendered}\n${interactionContractMarkdown(options.interactionContract)}`
    : rendered;
  const body =
    options.steer === undefined
      ? contract
      : `${contract.trimEnd()}\n\n${steerMarkdown(options.steer)}`;
  if (options.designAssets === undefined) return body;
  return `${body.trimEnd()}\n\n${designAssetMarkdown(options.designAssets).join("\n")}`;
}

function renderVerificationBody(options: VerificationReportOptions): string {
  if (options.noFindings === true) {
    const assets = options.designAssets;
    return `${[
      `# Verification: ${options.flow}`,
      "",
      assets === undefined
        ? "Outcome: **not applicable — no embedded findings**."
        : `Outcome: **${assets.passed ? "passed" : "failed"}** — no embedded findings; the pinned design asset was checked.`,
      "",
      ...(options.reportCoverage === undefined
        ? []
        : [renderCoverageMarkdown(options.reportCoverage), ""]),
      ...(assets === undefined
        ? [
            "No setup, build, server, browser, provider, or external API was invoked.",
            "",
          ]
        : []),
    ].join("\n")}\n`;
  }
  const evaluation = options.evaluation;
  if (evaluation === undefined) {
    const axisAware = options.manifest.composites.some(
      (item) => item.colorScheme !== undefined,
    );
    return `${[
      `# Verification: ${options.flow}`,
      "",
      options.interactionContract?.unjudgedStates.length
        ? "Outcome: **unjudged — interaction contract unavailable or changed**."
        : "Outcome: **failed — verification was not safely decidable**.",
      "",
      ...(options.reportCoverage === undefined
        ? []
        : [renderCoverageMarkdown(options.reportCoverage), ""]),
      `Historical baseline: \`${options.baselineRunId}\`. Current calibration runs: \`${options.currentRunA}\` and \`${options.currentRunB}\`.`,
      "",
      `Diagnostic: ${options.diagnostic ?? "unknown comparison failure"}`,
      "",
      "No finding was marked fixed. Pixels and raw image dimensions remain evidence only.",
      "",
      "## Evidence attachments",
      "",
      axisAware
        ? "| Kind | State | Viewport | Scheme | Composite |"
        : "| Kind | State | Viewport | Composite |",
      axisAware
        ? "| --- | --- | --- | --- | --- |"
        : "| --- | --- | --- | --- |",
      ...options.manifest.composites.map((item) =>
        axisAware
          ? `| ${item.kind} | ${item.state} | ${item.viewport} | ${item.colorScheme} | [before / after](${item.path}) |`
          : `| ${item.kind} | ${item.state} | ${item.viewport} | [before / after](${item.path}) |`,
      ),
      "",
      ...filmstripMarkdown(options.manifest),
      `Report attachment kind: \`${options.manifest.report.kind}\` (\`${options.manifest.report.path}\`).`,
      "",
    ].join("\n")}\n`;
  }
  const axisAware = options.manifest.composites.some(
    (composite) => composite.colorScheme !== undefined,
  );
  const lines = [
    `# Verification: ${options.flow}`,
    "",
    `Outcome: **${options.interactionContract?.unjudgedStates.length ? "unjudged" : evaluation.passed ? "passed" : "failed"}**.`,
    "",
    ...(options.reportCoverage === undefined
      ? []
      : [renderCoverageMarkdown(options.reportCoverage), ""]),
    `Historical baseline: \`${options.baselineRunId}\`. Current calibration runs: \`${options.currentRunA}\` and \`${options.currentRunB}\`.`,
    "",
    "Pixels and raw image dimensions are inspectable evidence only; they never determine the verdict. Date/time text and its reflow closure are excluded from verdict signatures.",
    "",
    "## Calibration and comparison basis",
    "",
    "`v2-full` includes visible rendered structure, normalized direct text, allow-listed semantic/presentation attributes, expanded computed styles, and stable-island-relative geometry. It excludes serialized HTML, comments, hidden/forbidden elements, URL/data attributes, and raw document dimensions. `v1-compatible` additionally reduces to rendered legacy subtree text below the 500-character boundary, shared legacy styles, and reconstructed ancestor-relative geometry; all v2-only fields are excluded. When any compared side reaches the boundary, text for that subtree is omitted on every compared side.",
    "",
    ...reductionText(evaluation),
    "",
    "## Finding verdicts",
    "",
    "| Finding | Tuple | Verdict | Finding basis | Evidence | Target | Reason | Acceptance | Acceptance reason |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...evaluation.findings.map((verdict) =>
      [
        verdict.finding.id,
        `${verdict.finding.state}/${verdict.finding.viewport}${verdict.finding.colorScheme === undefined ? "" : `/${verdict.finding.colorScheme}`}`,
        verdict.status,
        basisDescription(verdict.finding),
        verdict.locus?.source ?? verdict.finding.verification.kind,
        verdict.locus?.target ?? "n/a",
        verdict.reason,
        verdict.acceptance.status,
        verdict.acceptance.reason,
      ]
        .map(cell)
        .join(" | ")
        .replace(/^/, "| ")
        .replace(/$/, " |"),
    ),
    "",
    ...pairSuppressionText(evaluation),
    ...evaluation.findings.flatMap((verdict) => [
      `### ${cell(verdict.finding.id)} acceptance`,
      "",
      cell(acceptanceDescription(verdict.acceptance.contract)),
      "",
      ...acceptanceText(verdict.finding).map(
        (criterion) => `- Done when: ${cell(criterion)}`,
      ),
      "",
    ]),
    "## New deterministic blockers",
    "",
    ...(evaluation.newBlockers.length === 0
      ? ["None."]
      : evaluation.newBlockers.map((blocker) => `- ${blocker}`)),
    "",
    ...(evaluation.newFindings === undefined
      ? []
      : [
          "## New deterministic findings (all severities)",
          "",
          ...evaluation.newFindings.map(
            (finding) =>
              `- ${finding.severity}: ${finding.category} ${finding.rule ?? ""} at ${finding.key} (${finding.selector ?? "document"})`,
          ),
          ...(evaluation.newFindings.length ? [] : ["None."]),
          "",
        ]),
    "## Evidence attachments",
    "",
    axisAware
      ? "| Kind | State | Viewport | Scheme | Composite |"
      : "| Kind | State | Viewport | Composite |",
    axisAware ? "| --- | --- | --- | --- | --- |" : "| --- | --- | --- | --- |",
    ...options.manifest.composites.map((composite) =>
      axisAware
        ? `| ${composite.kind} | ${composite.state} | ${composite.viewport} | ${composite.colorScheme} | [before / after](${composite.path}) |`
        : `| ${composite.kind} | ${composite.state} | ${composite.viewport} | [before / after](${composite.path}) |`,
    ),
    "",
    ...filmstripMarkdown(options.manifest),
    `Report attachment kind: \`${options.manifest.report.kind}\` (\`${options.manifest.report.path}\`).`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}

export async function writeVerificationReport(
  outputDirectory: string,
  source: string,
): Promise<string> {
  const path = join(outputDirectory, "before-after.md");
  await writeFile(path, source);
  return path;
}

function filmstripMarkdown(manifest: AttachmentManifest): string[] {
  return (manifest.filmstrips ?? []).flatMap((f) => [
    `### ${f.kind}: ${f.finding}`,
    "",
    f.before
      ? `Before: ![Before filmstrip](${f.before})`
      : `Before unavailable: ${f.beforeUnavailable}`,
    f.after
      ? `After: ![After filmstrip](${f.after})`
      : `After unavailable: ${f.afterUnavailable}`,
    "",
  ]);
}
