import { expect, test } from "vitest";
import {
  eligiblePath,
  extractValues,
} from "../src/learn/corrections/extract.js";

const values = async (path: string, text: string) =>
  new Map(
    ((await extractValues(path, text)).values ?? []).map((value) => [
      value.subject,
      `${value.category}=${value.value}`,
    ]),
  );

/** Subjects whose value differs between two versions of a file. */
async function changes(path: string, before: string, after: string) {
  const [a, b] = [await values(path, before), await values(path, after)];
  return [...b]
    .filter(([subject, value]) => a.get(subject) !== value)
    .map(([, value]) => value);
}

test("CSS swaps in each category, and a token versus a literal is a change", async () => {
  const before = `.card { gap: 12px; color: #333; font-size: 14px; display: grid; --brand: red; }
@media (min-width: 40rem) { .card { padding: 8px; } }`;
  const after = `.card {
  font-size: 14px;
  gap: var(--space-4);
  color: var(--ink);
  display: flex;
  --brand: blue;
}
@media (min-width: 40rem) { .card { padding: 12px; } }`;
  expect(await changes("src/card.css", before, after)).toEqual([
    "spacing=var(--space-4)",
    "color=var(--ink)",
    "spacing=12px",
  ]);
});

test("JSX class tokens, text and accessible copy; reordering and reformatting are no change", async () => {
  const card = (classes: string, label: string, text: string) =>
    `export const Card = () => <button className="${classes}" aria-label="${label}">${text}</button>;`;
  expect(
    await changes(
      "src/Card.tsx",
      card("p-4 text-sm text-gray-700 font-medium", "Save", "Save plan"),
      card(
        "font-medium text-gray-900 text-base p-4",
        "Save plan",
        "Save   plan",
      ),
    ),
  ).toEqual(["color=text-gray-900", "type=text-base", "copy=Save plan"]);
  // Three sibling cards: one subject each, by position.
  const three = (gap: string) =>
    `function Plans() { return <ul><li className="${gap}"/><li className="${gap}"/><li className="${gap}"/></ul>; }`;
  expect(
    await changes("src/Plans.jsx", three("gap-3"), three("gap-4")),
  ).toEqual(["spacing=gap-4", "spacing=gap-4", "spacing=gap-4"]);
  // A literal id keys the element wherever it moves.
  expect(
    await changes(
      "src/Nav.tsx",
      `const Nav = () => <nav><a id="home" className="px-2">Home</a></nav>;`,
      `const Nav = () => <nav><span/><a id="home" className="px-2">Home</a></nav>;`,
    ),
  ).toEqual([]);
});

test("dynamic classes, plain TS strings, non-UI paths and duplicate subjects yield nothing", async () => {
  expect(
    await values(
      "src/Card.tsx",
      "export const Card = ({ gap }) => <div className={cn('flex', gap)} title={label} />;",
    ),
  ).toEqual(new Map());
  expect(
    await extractValues("src/strings.ts", 'export const label = "Save";'),
  ).toEqual({
    skipped: "unsupported file type",
  });
  expect(
    await values(
      "src/Card.tsx",
      `const Card = () => <div className="gap-3 gap-4" />;`,
    ),
  ).toEqual(new Map());
  for (const path of [
    "src/Card.test.tsx",
    "test/Card.tsx",
    "docs/site.css",
    "fixtures/Card.tsx",
    "dist/app.css",
    ".idiom/x.css",
    "src/server.ts",
  ])
    expect(eligiblePath(path), path).toBe(false);
  expect(eligiblePath("src/legacy/Old.tsx", ["src/legacy/**"])).toBe(false);
  expect(eligiblePath("src/Card.tsx")).toBe(true);
});
