import { createHash } from "node:crypto";
import type { StartLearned } from "./facts.js";
import type { IntentValues } from "./questions.js";

export type DocumentState = "missing" | "scaffold" | "managed" | "edited";
const marker = /^<!-- idiom:start managed sha256:([a-f0-9]{64}) -->\n?/m;
const normalize = (text: string) => text.replace(/\r\n/g, "\n");
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
export function withMarker(body: string): string {
  const normalized = `${normalize(body).trimEnd()}\n\n`;
  return `${normalized}<!-- idiom:start managed sha256:${hash(normalized)} -->\n`;
}
export function documentState(
  existing: string | undefined,
  template: string,
): DocumentState {
  if (existing === undefined) return "missing";
  if (existing === template) return "scaffold";
  const text = normalize(existing);
  const match = marker.exec(text);
  return match && hash(text.slice(0, match.index)) === match[1]
    ? "managed"
    : "edited";
}
export function replaceManaged(existing: string, rendered: string): string {
  // Slice the original bytes so appended rulings, including CRLF, survive.
  const match = /^<!-- idiom:start managed sha256:[a-f0-9]{64} -->\r?\n?/m.exec(
    existing,
  );
  return match
    ? rendered + existing.slice(match.index + match[0].length)
    : rendered;
}
const section = (heading: string, body: string) =>
  `## ${heading}\n\n${body}\n\n`;
const open = (prompt: string) => `_Open: answer when known._\n\n${prompt}`;
const value = (values: IntentValues, key: keyof IntentValues) => {
  const answer = values[key];
  return answer ? `${answer.value}\n\n_Source: ${answer.source}._` : undefined;
};
const bullets = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => `- ${line.replace(/^[-*]\s+/, "")}`)
    .join("\n");
function comparables(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const entries = text.split("\n").filter((line) => /https?:\/\//.test(line));
  if (!entries.length) return undefined;
  return entries
    .map((line) => {
      const clean = line.replace(/^[-*]\s+/, "").trim();
      if (clean.includes("|")) return `- ${clean}`;
      const url = clean.match(/https?:\/\/[^\s)]+/)?.[0] ?? "";
      return `- ${new URL(url).hostname} | ${url} | ${clean}`;
    })
    .join("\n");
}
export function renderProduct(
  _learned: StartLearned,
  values: IntentValues,
): string {
  return withMarker(
    "# Product context\n\n" +
      section(
        "Target user",
        value(values, "audience") ??
          open("Who is this product for, and what situation are they in?"),
      ) +
      section(
        "Job to be done",
        value(values, "job") ??
          open("What outcome is the user trying to reach?"),
      ) +
      section(
        "Flow objective",
        open("What should this flow help the user accomplish?"),
      ) +
      section(
        "What must be obvious",
        value(values, "job") ??
          open("What should a user understand immediately?"),
      ) +
      section(
        "Success criteria",
        open("What observable facts mean this experience is working?"),
      ) +
      section(
        "Hard constraints",
        [
          value(values, "brand"),
          value(values, "accessibility"),
          value(values, "themes"),
        ]
          .filter(Boolean)
          .join("\n\n") || open("What must never be compromised?"),
      ) +
      section(
        "Comparable products",
        comparables(values.references?.value) ??
          open(
            "Which products set the bar for this one? List name | public URL | why.",
          ),
      ),
  );
}
export function renderDesign(
  learned: StartLearned,
  values: IntentValues,
): string {
  const tokens = learned.signals.tokens;
  const fonts = tokens.filter((t) => /font/i.test(t.name));
  const spacing = tokens.filter((t) => t.kind === "spacing");
  const tokenLines = (list: typeof tokens) =>
    list
      .map(
        (t) =>
          `- ${t.name}: ${t.value}${t.theme ? ` (${t.theme})` : ""} — ${t.source.path}`,
      )
      .join("\n");
  const groups = [
    ...new Set(tokens.map((t) => (/font/i.test(t.name) ? "font" : t.kind))),
  ].sort();
  const inventory = groups
    .map((kind) => {
      const group = tokens.filter(
        (t) => (/font/i.test(t.name) ? "font" : t.kind) === kind,
      );
      const extra =
        group.length > 40
          ? `\n- and ${group.length - 40} more in ${[...new Set(group.slice(40).map((t) => t.source.path))].join(", ")}`
          : "";
      return `### ${kind}\n\n${tokenLines(group.slice(0, 40))}${extra}`;
    })
    .join("\n\n");
  const rules = [
    value(values, "brand"),
    value(values, "accessibility"),
    value(values, "themes"),
    ...learned.signals.tokenSources.map(
      (source) => `Use the tokens in ${source}; do not introduce raw values.`,
    ),
  ].filter((v): v is string => v !== undefined);
  return withMarker(
    "# Design context\n\n" +
      section(
        "Visual character",
        value(values, "feel") ??
          open("Describe the product's intended mood and personality."),
      ) +
      section(
        "Typography and hierarchy",
        fonts.length
          ? tokenLines(fonts)
          : open("How should information priority be communicated?"),
      ) +
      section(
        "Density and layout",
        [
          value(values, "density"),
          spacing.length ? tokenLines(spacing.slice(0, 40)) : undefined,
        ]
          .filter(Boolean)
          .join("\n\n") ||
          open("Describe spacing, composition, and responsive principles."),
      ) +
      section(
        "Components and patterns",
        learned.facts.find((f) => f.id === "components")?.value ??
          open("Which recurring patterns define this product?"),
      ) +
      section(
        "Interaction conventions",
        open("How should controls, feedback, and transitions behave?"),
      ) +
      section(
        "References",
        value(values, "references") ??
          open("What should the product feel like, and why?"),
      ) +
      section(
        "Anti-references",
        value(values, "anti-references") ??
          open("What should the product avoid, and why?"),
      ) +
      section(
        "Tokens",
        inventory ||
          open(
            "No project tokens found. Record the intended scale when known.",
          ),
      ) +
      section(
        "We do",
        rules.length
          ? rules.join("\n\n")
          : open("Add explicit product-specific guidance here."),
      ) +
      section(
        "We do not",
        values["anti-references"]
          ? `${bullets(values["anti-references"].value)}\n\n_Source: ${values["anti-references"].source}._`
          : open("Add explicit product-specific prohibitions here."),
      ),
  );
}
