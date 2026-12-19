/**
 * `idiom check --summary-md <file>`: a short Markdown summary any CI can show
 * (a job log, a merge request widget). It states the design verdict the check
 * already computed for `--json`, so the two cannot disagree.
 */
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import type { CheckSummary } from "../commands/check.js";
import { sumProbeReach } from "../coverage/probe.js";
import type { DesignVerdict } from "../interface/contracts.js";

export type SummaryLink = { text: string; href?: string | undefined };
export type SummaryLinker = (path: string) => SummaryLink;

const posix = (path: string) => path.split(sep).join("/");
const href = (path: string) =>
  encodeURI(path).replaceAll("(", "%28").replaceAll(")", "%29");

/**
 * Paths become links relative to the summary file, or into the published
 * artifact when `artifactUrl` names where the working directory's files are.
 * A path outside the working directory is named by its file name, unlinked.
 */
export function summaryLinker(options: {
  summaryFile: string;
  cwd: string;
  artifactUrl?: string | undefined;
}): SummaryLinker {
  return (path) => {
    const absolute = isAbsolute(path) ? path : resolve(options.cwd, path);
    const fromCwd = relative(options.cwd, absolute);
    if (fromCwd === "" || fromCwd.startsWith("..") || isAbsolute(fromCwd))
      return { text: basename(absolute) };
    const text = posix(fromCwd);
    if (options.artifactUrl !== undefined)
      return {
        text,
        href: `${options.artifactUrl.replace(/\/+$/, "")}/${href(text)}`,
      };
    return {
      text,
      href: href(posix(relative(dirname(options.summaryFile), absolute))),
    };
  };
}

/**
 * Prose: an absolute path (one that starts the text or follows a space, a
 * quote or an opening parenthesis) is redacted, so repo-relative names such
 * as `app/[slug]/page.tsx` survive; HTML and Markdown syntax are escaped.
 */
function text(value: string): string {
  return value
    .replace(
      /(?:(?<!\w)[A-Za-z]:[\\/]|(?<![^\s("'=])\/)[^\s<>"']+/g,
      "[local path]",
    )
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .trim()
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/([\\`*_[\]|])/g, "\\$1");
}

/** A code span shows its content literally; only backticks and line breaks need care. */
function code(value: string): string {
  const flat = value.replace(/[\r\n\u2028\u2029]+/g, " ");
  const longest = Math.max(
    0,
    ...[...flat.matchAll(/`+/g)].map((match) => match[0].length),
  );
  const fence = "`".repeat(longest + 1);
  const pad = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return `${fence}${pad}${flat}${pad}${fence}`;
}

const HEADINGS: Record<DesignVerdict["status"], string> = {
  pass: "Passed",
  fail: "Failed",
  unjudged: "Not judged",
  "not-covered": "Not covered",
};

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

const linked = (link: SummaryLink) =>
  link.href === undefined
    ? text(link.text)
    : `[${text(link.text)}](${link.href})`;

export type SummaryChecked = {
  flow: string;
  summary: Pick<CheckSummary, "coverage" | "probeCoverage" | "reportPath">;
};

const MAX_FINDINGS = 10;

export function renderSummaryMarkdown(input: {
  verdict: DesignVerdict;
  checked: readonly SummaryChecked[];
  base?: string | undefined;
  head?: string | undefined;
  link: SummaryLinker;
  idiomVersion?: string | undefined;
}): string {
  const { verdict } = input;
  const lines = [`## Idiom design check: ${HEADINGS[verdict.status]}`, ""];
  const sentence =
    verdict.status === "fail"
      ? `${plural(verdict.blocking, "new finding")} at or above ${verdict.failOn} block${verdict.blocking === 1 ? "s" : ""} this change.`
      : verdict.status === "pass"
        ? `No new findings at or above ${verdict.failOn}.`
        : text(verdict.reason ?? "");
  lines.push(sentence);
  if (verdict.status === "pass" && verdict.reason)
    lines.push("", text(verdict.reason));
  const commits = [
    input.base === undefined
      ? undefined
      : `Base ${code(input.base.slice(0, 12))}`,
    input.head === undefined
      ? undefined
      : `head ${code(input.head.slice(0, 12))}`,
  ].filter(Boolean);
  if (commits.length) lines.push("", `${commits.join(", ")}.`);
  const files = verdict.notCoveredFiles ?? [];
  if (files.length)
    lines.push(
      "",
      `Not rendered by any configured state: ${files
        .slice(0, 10)
        .map(code)
        .join(
          ", ",
        )}${files.length > 10 ? `, +${files.length - 10} more` : ""}.`,
    );
  if (verdict.findings.length) {
    const ordered = [
      ...verdict.findings.filter((finding) => finding.blocking),
      ...verdict.findings.filter((finding) => !finding.blocking),
    ];
    lines.push("", "### New findings", "");
    for (const finding of ordered.slice(0, MAX_FINDINGS)) {
      const evidence =
        finding.evidence.find((path) => path.includes("/crops/")) ??
        finding.evidence[0];
      lines.push(
        `- **${text(finding.severity)}** · ${code(finding.rule)} · ${text([finding.flow, finding.where].filter(Boolean).join(" "))} — ${text(finding.measurement)}${evidence === undefined ? "" : ` · ${linked(input.link(evidence))}`}`,
      );
    }
    if (ordered.length > MAX_FINDINGS)
      lines.push(`- +${ordered.length - MAX_FINDINGS} more in the report`);
    const nonBlocking = ordered.length - verdict.blocking;
    if (nonBlocking > 0)
      lines.push(
        "",
        `${nonBlocking} of these ${nonBlocking === 1 ? "does" : "do"} not block at ${verdict.failOn}.`,
      );
  }
  lines.push("", "### Coverage", "");
  if (!input.checked.length) lines.push("Nothing was captured.");
  for (const { flow, summary } of input.checked) {
    const coverage = summary.coverage;
    const counts =
      coverage === undefined
        ? ""
        : `: ${plural(coverage.states.length, "state")}, ${coverage.successfulTuples}/${coverage.selectedTuples} captures judged (${coverage.viewports.map((viewport) => viewport.name).join(", ")}; ${coverage.colorSchemes.join(", ")})`;
    lines.push(
      `- ${text(flow)}${text(counts)} · ${linked({ ...input.link(summary.reportPath), text: "report" })}`,
    );
  }
  const reach = sumProbeReach(
    input.checked.map((entry) => entry.summary.probeCoverage),
  );
  if (reach !== undefined)
    lines.push(
      "",
      `Interaction probe reached ${reach.reached} of ${reach.candidates} controls in ${reach.routesProbed} of ${reach.routes} states.`,
    );
  lines.push(
    "",
    `Checked with [Idiom](https://idiom.build)${input.idiomVersion === undefined ? "" : ` ${text(input.idiomVersion)}`}.`,
    "",
  );
  return lines.join("\n");
}

/** Written whole: a temporary sibling renamed into place. */
export async function writeSummaryMarkdown(
  file: string,
  markdown: string,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, markdown);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}
