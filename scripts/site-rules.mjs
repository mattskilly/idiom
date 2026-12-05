// Joined, validated source for the public per-check catalog.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  documentHtml,
  markdownTwin,
  origin,
  render,
  write,
} from "./site-docs.mjs";

function sections(text) {
  return [
    ...text.matchAll(/^### `([^`]+)`\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/gm),
  ].map((m) => ({ id: m[1], body: m[2] }));
}
function unique(entries) {
  const seen = new Set();
  for (const e of entries) {
    if (!/^[a-z0-9-]+$/.test(e.id) || seen.has(e.id))
      throw new Error(`Invalid or duplicate rule: ${e.id}`);
    seen.add(e.id);
  }
  return entries;
}
export function parseRules(text) {
  return unique(sections(text)).map(({ id, body }) => {
    const bullets = Object.fromEntries(
      [...body.matchAll(/^- \*\*([^*]+):\*\* *(.*)$/gm)].map((m) => [
        m[1],
        m[2],
      ]),
    );
    for (const label of [
      "Catches",
      "Why it matters",
      "Severity",
      "Source",
      "Configure or decide",
    ])
      if (!bullets[label]?.trim()) throw new Error(`${id}: missing ${label}`);
    return { id, ...bullets };
  });
}
export function parseExamples(text) {
  return unique(sections(text)).map(({ id, body }) => {
    const parts = Object.fromEntries(
      [
        ...body.matchAll(
          /^#### (Fails|Passes)\n([\s\S]*?)(?=^#### |(?![\s\S]))/gm,
        ),
      ].map((m) => [m[1], m[2].trim()]),
    );
    for (const label of ["Fails", "Passes"]) {
      const value = parts[label];
      if (!value || !/^\S[\s\S]*?\n\n```[^\n]*\n[^`]+\n```\s*$/.test(value))
        throw new Error(`${id}: ${label} needs prose and a fenced example`);
    }
    return { id, ...parts };
  });
}
export function ruleCatalog(rulesText, examplesText) {
  const rules = parseRules(rulesText),
    examples = parseExamples(examplesText);
  for (const e of examples)
    if (!rules.some((r) => r.id === e.id))
      throw new Error(`${e.id}: unknown example rule`);
  return rules.map((r) => {
    const e = examples.find((e) => e.id === r.id);
    if (!e) throw new Error(`${r.id}: missing failing and passing examples`);
    return { ...r, ...e };
  });
}
const sentence = (text) => text.split(/(?<=\.)\s/)[0];
export async function buildRuleCatalog({
  root,
  outputDirectory,
  meta,
  titles,
}) {
  const rules = ruleCatalog(
    await readFile(join(root, "docs/rules.md"), "utf8"),
    await readFile(join(root, "docs/rule-examples.md"), "utf8"),
  );
  const pages = rules.map((r) => ({
    path: `/rules/${r.id}`,
    title: r.id,
    group: "Reference",
    catalogRule: true,
    source: "docs/rules.md",
    description: (sentence(r.Catches).length >= 40
      ? sentence(r.Catches)
      : `${r.id}: ${r["Why it matters"]}`
    )
      .replace(/[`*]/g, "")
      .slice(0, 300),
    body: `# \`${r.id}\`\n\n${r.Catches}\n\n## Why it matters\n\n${r["Why it matters"]}\n\n## Severity\n\n${r.Severity}\n\n## Source\n\n${r.Source}\n\n## A failing example\n\n${r.Fails}\n\n## A passing example\n\n${r.Passes}\n\n## Configure or decide\n\n${r["Configure or decide"]}\n`,
  }));
  const index = {
    path: "/rules",
    title: "Rule catalog",
    group: "Reference",
    source: "docs/rules.md",
    description:
      "Every Idiom check, with what it catches, why it matters, a failing and a passing example, and how to configure or decide it.",
    body: `# Rule catalog\n\nEvery check has a concrete standard: what it catches, why it matters, a failing and a passing example, and how to configure or decide it. Examples describe captured evidence; code is shown as text.\n\n| Rule | Severity | Catches |\n| --- | --- | --- |\n${rules.map((r) => `| [\`${r.id}\`](/rules/${r.id}) | ${r.Severity.split(/[.;]/)[0]} | ${sentence(r.Catches).replaceAll("|", "\\|")} |`).join("\n")}\n`,
  };
  for (const [i, page] of [index, ...pages].entries()) {
    const { html, headings } = render(page);
    await write(
      join(outputDirectory, `${page.path.slice(1)}.html`),
      documentHtml({
        page,
        html,
        headings,
        titles,
        metadata: meta({
          title: `${page.title} · Idiom docs`,
          description: page.description,
          canonical: `${origin}${page.path}`,
        }),
        previous: i > 1 ? pages[i - 2] : undefined,
        next: i > 0 ? pages[i] : pages[0],
      }),
    );
    await write(
      join(outputDirectory, `${page.path.slice(1)}.md`),
      markdownTwin({
        ...page,
        body: page.body.replace(/\]\(\/rules\/([^)]*)\)/g, "](/rules/$1.md)"),
      }),
    );
  }
  return rules.map((r) => ({ id: r.id, description: sentence(r.Catches) }));
}
