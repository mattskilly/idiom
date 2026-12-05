import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  evidencePath,
  html,
  markdown,
  readJson,
  severities,
} from "./common.mjs";
import { startServer } from "./server.mjs";

export function quickPolicy(threshold) {
  return { advisory: !threshold?.trim(), failOn: threshold?.trim() || "never" };
}
export function pageUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(
      "quick review requires an HTTP(S) url, or start-command and ready-url",
    );
  }
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    /[\r\n\s]/.test(value)
  )
    throw new Error(
      "quick review URL must be HTTP(S), without credentials or whitespace",
    );
  return url.href;
}
export function quickTarget(inputs) {
  if (inputs.url?.trim()) {
    if (inputs.start?.trim() || inputs.readyUrl?.trim())
      throw new Error("use url OR start-command with ready-url");
    return pageUrl(inputs.url);
  }
  if (!inputs.start?.trim() || !inputs.readyUrl?.trim())
    throw new Error(
      "quick review requires url, or both start-command and ready-url",
    );
  return pageUrl(inputs.readyUrl);
}
const safePath = (path) =>
  typeof path === "string" &&
  /^[A-Za-z0-9_./-]+$/.test(path) &&
  !path.startsWith("/") &&
  !path.split("/").includes("..");
export function normalizeFindings(raw) {
  if (!Array.isArray(raw)) throw new Error("invalid quick findings JSON");
  return raw
    .map((f) => {
      const paths = f?.evidence?.screenshots;
      if (
        !Object.hasOwn(severities, f?.severity) ||
        !["deterministic", "model"].includes(f.layer) ||
        (f.basis !== undefined &&
          !["measured", "observed", "judged"].includes(f.basis)) ||
        (f.layer === "model") !==
          ((f.basis ?? (f.layer === "model" ? "judged" : "measured")) ===
            "judged") ||
        typeof (f.rule ?? f.category) !== "string" ||
        !(f.rule ?? f.category) ||
        typeof f.explanation !== "string" ||
        !f.explanation.trim() ||
        !Array.isArray(paths) ||
        !paths.every(safePath)
      )
        throw new Error("invalid quick finding JSON or evidence path");
      return {
        severity: f.severity,
        rule: f.rule ?? f.category,
        explanation: f.explanation,
        layer: f.layer,
        basis: f.basis ?? (f.layer === "model" ? "judged" : "measured"),
        detail:
          typeof f.basisDetails?.summary === "string" &&
          f.basisDetails.summary !== f.explanation
            ? f.basisDetails.summary
            : "",
        evidence: paths,
      };
    })
    .sort((a, b) => severities[a.severity] - severities[b.severity]);
}
export async function readQuickResult(directory, result) {
  result.findings = normalizeFindings(
    await readJson(join(directory, "findings.json")),
  );
  for (const finding of result.findings)
    for (const path of finding.evidence) await evidencePath(directory, path);
  await evidencePath(directory, "report.html");
  const report = await readFile(join(directory, "report.md"), "utf8");
  result.report = "quick/report.html";
  // Retain the generated coverage wording verbatim in the artifact, and surface
  // its gaps in the short comment without parsing the human CLI status output.
  const section = report
    .split("## Coverage and limits\n")[1]
    ?.split(/\n## /)[0];
  result.coverage = section
    ? section
        .split("\n")
        .filter(
          (line) =>
            line.trim() &&
            !/^#|^Declared review coverage|^Limitations:/.test(line),
        )
        .slice(0, 16)
    : [
        "Coverage details unavailable in this CLI report; inspect quick/report.md.",
      ];
  result.reportOnlyCount = (report.match(/^- .*Report-only:/gm) ?? []).length;
  result.notices.push(
    "Quick checks one page at desktop and mobile widths with a bounded safe interaction probe; it does not cover every app state. See quick/report.html and report.md for capture/probe coverage and report-only findings.",
  );
}
export async function runQuickReview({
  inputs,
  result,
  evidence,
  project,
  tree,
  idiom,
  run,
  installBrowsers,
  env,
  log,
}) {
  result.target = quickTarget(inputs);
  const controller = new AbortController();
  const interrupt = () =>
    controller.abort(new Error("quick review interrupted"));
  for (const name of ["SIGINT", "SIGTERM"]) process.on(name, interrupt);
  let server;
  try {
    await installBrowsers();
    controller.signal.throwIfAborted();
    if (!inputs.url?.trim()) {
      await run(
        "bash",
        ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", inputs.setup],
        tree,
        controller.signal,
      );
      server = await startServer({
        command: inputs.start,
        cwd: project,
        url: result.target,
        env,
        log,
        signal: controller.signal,
      });
    }
    try {
      await idiom(
        ["quick", result.target, "--out", join(evidence, "quick")],
        project,
        controller.signal,
      );
    } catch (error) {
      try {
        await readQuickResult(join(evidence, "quick"), result);
      } catch {}
      throw error;
    }
    await readQuickResult(join(evidence, "quick"), result);
  } finally {
    try {
      await server?.stop();
    } finally {
      for (const name of ["SIGINT", "SIGTERM"])
        process.removeListener(name, interrupt);
    }
  }
}
const oneLine = (value, limit = 900) => {
  let output = "",
    bytes = 0;
  for (const point of String(value ?? "unavailable").replace(/\s+/g, " ")) {
    const escaped = markdown(point),
      size = Buffer.byteLength(escaped);
    if (bytes + size > limit) return `${output}…`;
    output += escaped;
    bytes += size;
  }
  return output;
};
const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
export function renderQuickComment(result, artifactUrl) {
  const url = /^https:\/\/[^\s<>()[\]"']{1,2000}$/.test(artifactUrl ?? "")
    ? artifactUrl
    : undefined;
  const findings = result.findings ?? [];
  const target = result.target ?? "<url>";
  return [
    "<!-- idiom-regression-guard -->",
    "## Idiom quick review",
    `Page: ${oneLine(target, 2048)}`,
    result.advisory
      ? "Advisory: findings and review errors do not fail this job by default."
      : `fail-on: ${oneLine(result.failOn)}`,
    "Current-page findings; no baseline comparison.",
    ...(result.skipped ? [oneLine(result.skipped.line)] : []),
    ...result.operationalErrors
      .slice(0, 3)
      .map((e) => `Review error: ${oneLine(e)}`),
    "",
    ...findings
      .slice(0, 5)
      .map(
        (f) =>
          `- **${oneLine(f.severity, 40)}** · ${oneLine(f.rule, 180)}: ${oneLine(f.explanation)}${f.detail ? ` — ${oneLine(f.detail, 500)}` : ""}`,
      ),
    ...(findings.length > 5
      ? [`${findings.length - 5} more findings in the report.`]
      : []),
    ...(result.reportOnlyCount
      ? [
          `${result.reportOnlyCount} additional report-only findings in quick/report.html.`,
        ]
      : []),
    ...(!findings.length
      ? [
          result.operationalErrors.length || result.skipped
            ? "Review incomplete; no clean result is claimed."
            : "No top findings reported within this review's coverage.",
        ]
      : []),
    ...[...(result.notices ?? []), ...(result.coverage ?? [])]
      .slice(0, 16)
      .map((n) => `Coverage / notice: ${oneLine(n)}`),
    "",
    url ? `[Download evidence](${url})` : "Evidence upload unavailable.",
    result.report
      ? "Open `quick/report.html` inside the downloaded artifact for findings, screenshots and coverage; `index.html` links the report and diagnostics."
      : "Quick report unavailable; see index.html and diagnostics.log in the artifact.",
    "GitHub login is required. Evidence expires after 14 days, subject to repository policy.",
    "",
    "Run locally:",
    // HTML entities and Markdown escapes are literal in inline code, so use an
    // HTML code element for an exact, copyable shell argument with hostile URLs.
    `<code>${html(`npx @mattskilly/idiom quick ${shellQuote(target)}`)}</code>`,
    "",
    "For regression checks, run `npx @mattskilly/idiom init`, declare flows, and record and commit a baseline. [Getting started](https://idiom.build/docs/getting-started).",
    "",
  ].join("\n");
}
export function renderQuickIndex(result) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Idiom quick evidence</title><body><h1>Idiom quick review</h1><p>${html(result.target ?? "Target unavailable")} · ${result.advisory ? "advisory" : `fail-on: ${html(result.failOn)}`}</p><p>Current-page findings, without a baseline comparison.</p>${result.report ? '<p><a href="quick/report.html">Quick report with screenshots and coverage</a> · <a href="quick/report.md">Text report</a> · <a href="quick/findings.json">Findings JSON</a></p>' : "<p>Quick report unavailable.</p>"}<p><a href="result.json">Action result</a> · <a href="diagnostics.log">Diagnostics</a></p>${[...result.operationalErrors, ...(result.notices ?? []), ...(result.coverage ?? [])].map((line) => `<p>${html(line)}</p>`).join("")}</body></html>\n`;
}
