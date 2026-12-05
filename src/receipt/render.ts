import {
  escapeHtml,
  escapeHtmlAttribute,
  REPORT_COLORS,
  reportContentSecurityPolicy,
} from "../report/html.js";
import type { ReceiptRecord } from "./record.js";

/** Public receipts do not expose machine paths quoted by diagnostics or page text. */
function plain(text: string): string {
  return text
    .replace(
      /(?:(?<!\w)[A-Za-z]:[\\/]|(?<![:/\w])\/)[^\s<>"']+/g,
      "[local path]",
    )
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .trim();
}
const md = (text: string) =>
  plain(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/([\\`*_[\]|])/g, "\\$1");
export const receiptOutcome = (record: ReceiptRecord) =>
  ({
    passed: "Passed",
    failed: "Failed",
    "no-findings": "No findings",
    "not-judged": "Not judged",
    deferred: "Deferred",
    "decision-needed": "Decision needed",
  })[record.outcome];
function facts(r: ReceiptRecord): Array<[string, string]> {
  const unique = (values: string[]) => [...new Set(values)];
  const states = unique(r.flows.flatMap((f) => f.states));
  const bounded = (values: string[]) =>
    `${values.slice(0, 12).join(", ")}${values.length > 12 ? `; +${values.length - 12} more` : ""}`;
  return [
    [
      "States covered",
      `${r.flows.reduce((n, f) => n + f.tuples.covered, 0)}/${r.flows.reduce((n, f) => n + f.tuples.selected, 0)} tuples; ${states.length} states: ${bounded(states)}`,
    ],
    ["Viewports", bounded(unique(r.flows.flatMap((f) => f.viewports)))],
    ["Colour schemes", bounded(unique(r.flows.flatMap((f) => f.colorSchemes)))],
    ["Rules run", String(r.rules.length)],
    ["Findings fixed", String(r.fixed.length)],
    ["Still open", String(r.open.length)],
    ...(r.decisions
      ? [
          [
            "Decisions honoured",
            `${r.decisions.accepted} accepted, ${r.decisions.rejected} rejected, ${r.decisions.acknowledged} acknowledged`,
          ] as [string, string],
        ]
      : []),
  ];
}
const label = (f: ReceiptRecord["fixed"][number]) =>
  `${f.rule ?? f.id ?? "Finding"} in ${f.state} at ${f.viewport}${f.colorScheme ? ` (${f.colorScheme})` : ""}: ${f.problem}`;
export function renderReceiptMarkdown(r: ReceiptRecord) {
  const lines = [
    "## Idiom acceptance receipt",
    "",
    `**${receiptOutcome(r)}** · ${r.kind} · ${md(r.flows.map((f) => f.flow).join(", "))} · ${md(r.createdAt)}${r.commit ? ` · ${md(r.commit.slice(0, 12))}` : ""}`,
    "",
    `Reason: ${md(r.outcomeReason)}`,
    "",
    ...facts(r).map(([k, v]) => `- ${k}: ${md(v)}`),
  ];
  for (const [heading, items] of [
    ["Fixed", r.fixed],
    ["Still open", r.open],
  ] as const)
    if (items.length)
      lines.push(
        "",
        `### ${heading}`,
        ...items.slice(0, 8).map((f) => `- ${md(label(f))}`),
        ...(items.length > 8 ? [`- +${items.length - 8} more`] : []),
      );
  if (r.notes.length)
    lines.push(
      "",
      ...r.notes.slice(0, 4).map((n) => `- ${md(n)}`),
      ...(r.notes.length > 4 ? [`- +${r.notes.length - 4} more notes`] : []),
    );
  lines.push(
    "",
    `Checked with [Idiom](https://idiom.build) ${md(r.idiomVersion)}.${r.thumbnails.length ? " Before/after thumbnails are in receipt.html." : ""}`,
    "",
  );
  return lines.join("\n");
}
export function renderReceiptHtml(
  r: ReceiptRecord,
  images = new Map<string, string>(),
) {
  const h = (s: string) => escapeHtml(plain(s));
  const pairs = r.thumbnails
    .map((t) => {
      const before = images.get(t.before),
        after = images.get(t.after);
      if (
        !before?.startsWith("data:image/png;base64,") ||
        !after?.startsWith("data:image/png;base64,")
      )
        return "";
      return `<section><h2>${h(`${t.finding} in ${t.state} at ${t.viewport}${t.colorScheme ? ` (${t.colorScheme})` : ""}`)}</h2>${t.overview ? "<p>Overview pair (finding geometry unavailable)</p>" : ""}<div class="pair">${[
        ["Before", before],
        ["After", after],
      ]
        .map(
          ([side, uri]) =>
            `<figure><figcaption>${side}</figcaption><img src="${escapeHtmlAttribute(uri!)}" alt="${escapeHtmlAttribute(plain(`${side}: ${t.finding} in ${t.state} at ${t.viewport}`))}"></figure>`,
        )
        .join("")}</div></section>`;
    })
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(reportContentSecurityPolicy(false))}"><title>Idiom acceptance receipt</title><style>${REPORT_COLORS}
*{box-sizing:border-box}body{margin:0;padding:clamp(16px,4vw,48px);background:var(--bg);color:var(--text);font:16px/1.6 system-ui,sans-serif}main{max-width:800px;margin:auto;padding:clamp(16px,4vw,32px);background:var(--panel);border:1px solid var(--line);border-radius:8px}h1{font-size:1.6rem}h2{font-size:1.15rem}dt{font-weight:600}dd{margin:0 0 8px}p,li,dd{overflow-wrap:anywhere}footer{color:var(--muted);border-top:1px solid var(--line);padding-top:16px}.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:16px}figure{margin:0}img{max-width:100%;height:auto}figcaption{font-weight:600}</style></head><body><main><h1>Idiom acceptance receipt</h1><p><strong>${receiptOutcome(r)}</strong> · ${h(r.kind)} · ${h(r.flows.map((f) => f.flow).join(", "))} · ${h(r.createdAt)}${r.commit ? ` · ${h(r.commit.slice(0, 12))}` : ""}</p><p>Reason: ${h(r.outcomeReason)}</p><dl>${facts(
    r,
  )
    .map(([k, v]) => `<dt>${h(k)}</dt><dd>${h(v)}</dd>`)
    .join("")}</dl>${[
    ["Fixed", r.fixed],
    ["Still open", r.open],
  ]
    .map(([title, items]) =>
      (items as ReceiptRecord["fixed"]).length
        ? `<h2>${title}</h2><ul>${(items as ReceiptRecord["fixed"]).map((f) => `<li>${h(label(f))}</li>`).join("")}</ul>`
        : "",
    )
    .join(
      "",
    )}${pairs}${r.notes.length ? `<h2>Notes</h2><ul>${r.notes.map((n) => `<li>${h(n)}</li>`).join("")}</ul>` : ""}<footer>Checked with Idiom ${h(r.idiomVersion)} · idiom.build</footer></main></body></html>\n`;
}
