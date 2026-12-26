import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { deterministicCheckIds } from "../src/checks/types.js";
import { checksConfigSchema } from "../src/schemas/project.js";
import { surfaceKindSeverities, surfaceKinds } from "../src/surface-kind.js";

/** docs/rules.md stays in sync with the check registry. */
const labels = [
  "Catches",
  "Why it matters",
  "Severity",
  "Source",
  "Configure or decide",
];

async function sections() {
  const text = await readFile(
    join(import.meta.dirname, "..", "docs", "rules.md"),
    "utf8",
  );
  return [
    ...text.matchAll(/^### `([^`]+)`\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/gm),
  ].map((match) => ({ id: match[1] as string, body: match[2] as string }));
}

test("every check has one section, in registry order", async () => {
  expect((await sections()).map(({ id }) => id)).toEqual([
    ...deterministicCheckIds,
  ]);
});

test("every section has the five labelled entries", async () => {
  const missing = (await sections()).flatMap(({ id, body }) => {
    const bullets = [...body.matchAll(/^- \*\*([^*]+):\*\* *(.*)$/gm)].map(
      (match) => ({ label: match[1], text: (match[2] ?? "").trim() }),
    );
    return bullets.map(({ label }) => label).join("|") === labels.join("|") &&
      bullets.every(({ text }) => text !== "")
      ? []
      : [id];
  });
  expect(missing).toEqual([]);
});

test("every checks.<key> the doc names is a real setting", async () => {
  const text = await readFile(
    join(import.meta.dirname, "..", "docs", "rules.md"),
    "utf8",
  );
  const keys = new Set(
    [...text.matchAll(/checks\.([A-Za-z][A-Za-z0-9]*)/g)].map(
      (match) => match[1],
    ),
  );
  const known = Object.keys(checksConfigSchema.shape);
  expect([...keys].filter((key) => !known.includes(key as string))).toEqual([]);
});

// @ts-expect-error The site build script runs directly in Node.
import { ruleCatalog } from "../scripts/site-rules.mjs";

test("every rule has a failing and passing example in registry order", async () => {
  const rules = await readFile(
    join(import.meta.dirname, "../docs/rules.md"),
    "utf8",
  );
  const examples = await readFile(
    join(import.meta.dirname, "../docs/rule-examples.md"),
    "utf8",
  );
  const catalog = ruleCatalog(rules, examples) as Array<{ id: string }>;
  expect(catalog.map((r) => r.id)).toEqual([...deterministicCheckIds]);
  expect(() =>
    ruleCatalog(rules, examples.replace(/### `contrast`[\s\S]*?(?=### `)/, "")),
  ).toThrow(/contrast/);
  expect(() =>
    ruleCatalog(rules, examples.replace("#### Fails", "#### Missing")),
  ).toThrow(/overflow-clip/);
  expect(() =>
    ruleCatalog(
      rules,
      examples +
        "\n### `unknown-rule`\n\n#### Fails\n\nFails.\n\n```text\nfailure\n```\n\n#### Passes\n\nPasses.\n\n```text\nsuccess\n```\n",
    ),
  ).toThrow(/unknown-rule/);
});

test("the By surface kind table equals the severity table in code", async () => {
  const text = await readFile(
    join(import.meta.dirname, "..", "docs", "rules.md"),
    "utf8",
  );
  const body = /^## By surface kind\n([\s\S]*?)(?=^## )/m.exec(text)?.[1];
  expect(body).toBeDefined();
  const rows = (body ?? "")
    .split("\n")
    .filter((line) => /^\| `/.test(line))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim().replaceAll("`", "")),
    );
  const header = (body ?? "")
    .split("\n")
    .find((line) => line.startsWith("| Rule"))
    ?.split("|")
    .slice(3, -1)
    .map((cell) => cell.trim().replaceAll("`", ""));
  expect(header).toEqual([...surfaceKinds]);
  const parsed = Object.fromEntries(
    rows.map(([rule, , ...cells]) => [
      rule,
      Object.fromEntries(
        surfaceKinds.map((kind, index) => [kind, cells[index]]),
      ),
    ]),
  );
  expect(parsed).toEqual(surfaceKindSeverities);
  // The Own column is each rule's own Severity entry.
  const own = Object.fromEntries(
    rows.map(([rule, severity]) => [rule, severity]),
  );
  for (const { id, body: section } of await sections())
    if (id in own)
      expect(/^- \*\*Severity:\*\* (\w+)/m.exec(section)?.[1]).toBe(own[id]);
});

test("state-jump names its pending baseline and the pending phase without from", async () => {
  const section = (await sections()).find(({ id }) => id === "state-jump");
  expect(section?.body).toContain(
    "the page just before step 2 (click on #save)",
  );
  expect(section?.body).toContain(
    "States without `from` get the pending phase",
  );
  expect(section?.body).toContain(
    "States without `from` or toggles are compared only in their pending phases",
  );
  expect(section?.body).toContain(
    "every pending finding attaches that screenshot",
  );
  expect(section?.body).toContain(
    "A state without `from` has no such comparison, so its lasting change is reported once",
  );
});

test("focus-visible says an open modal's background is not unreached", async () => {
  const section = (await sections()).find(({ id }) => id === "focus-visible");
  expect(section?.body).toContain(
    "the controls behind it are not counted as unreached",
  );
  expect(section?.body).toContain('aria-modal="true"');
  expect(section?.body).toContain("showModal()");
});

test("design-drift names every kind of control difference it reports", async () => {
  const section = (await sections()).find(({ id }) => id === "design-drift");
  for (const kind of ["label-text", "component", "control-facts"])
    expect(section?.body).toContain(`\`${kind}\``);
});
