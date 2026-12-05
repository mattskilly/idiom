import { readFile } from "node:fs/promises";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { captureA11yTree } from "../src/capture/a11y-tree.js";
import { a11yTreeChangeCheck } from "../src/checks/a11y-tree-change.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type { A11yTreeObservation } from "../src/checks/types.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});

const save = () =>
  readFile(new URL("./fixtures/a11y-tree/save.html", import.meta.url), "utf8");

async function capture(
  html: string,
  ignore: string[] = [],
): Promise<A11yTreeObservation> {
  const page = await browser.newPage();
  try {
    await page.setContent(html);
    const started = performance.now();
    const tree = await captureA11yTree(page, ignore);
    const ms = performance.now() - started;
    console.log(`a11y-tree capture: ${ms.toFixed(1)}ms`);
    expect(ms).toBeLessThan(150);
    return tree;
  } finally {
    await page.close();
  }
}

const findings = (before: A11yTreeObservation, after: A11yTreeObservation) =>
  a11yTreeChangeCheck.run({
    tuple: {
      ...invariantTuple({ ...invariantObservations(), a11yTree: after }),
      a11yTreeBase: { tree: before },
    },
    tuples: [],
    narrowViewport: false,
    config: checksConfigFrom(),
  }).candidates;

test("capture records landmarks, headings and controls, skipping hidden, generic and ignored content", async () => {
  const tree = await capture(await save(), [".ads"]);
  expect(tree.truncated).toBe(false);
  expect(
    tree.nodes.map((n) => [n.role, n.name, n.level ?? null, n.landmark]),
  ).toEqual([
    ["main", "", null, ""],
    ["heading", "Billing", 1, "main"],
    ["button", "Save", null, "main"],
    ["dialog", "Delete project", null, "main"],
    ["button", "Delete", null, 'main > dialog "Delete project"'],
  ]);
});

// Tailwind's default font-sans: "Segoe UI Symbol" is a fallback, not an icon font.
const tailwindStack =
  '<style>* { font-family: ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"; }</style>';

test.each([
  ["default fonts", (html: string) => html],
  [
    "the Tailwind default stack",
    (html: string) => html.replace("</head>", `${tailwindStack}</head>`),
  ],
])(
  "real captures (%s): an unlabelled icon button is one major finding; h1→h2 is minor; a copy change is nothing",
  async (_, styled) => {
    const html = styled(await save());
    const before = await capture(html);
    const icon = await capture(
      html.replace(
        '<button type="button">Save</button>',
        '<button type="button"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 2h12v12H2z"/></svg></button>',
      ),
    );
    const lost = findings(before, icon);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({
      rule: "idiom:a11y-tree-change",
      severity: "major",
    });
    expect(lost[0]?.explanation).toContain('button "Save" → button ""');

    const h2 = await capture(
      html.replace("<h1>Billing</h1>", "<h2>Billing</h2>"),
    );
    expect(findings(before, h2).map((f) => f.severity)).toEqual(["minor"]);

    const copy = await capture(html.replace(">Save<", ">Save changes<"));
    expect(findings(before, copy)).toEqual([]);
  },
);

test("text set in an icon font is icon-only; a system stack's symbol fallback is not", async () => {
  const button = (stack: string) =>
    `<main><button type="button" style='font-family: ${stack}'>close</button></main>`;
  const [icon] = (
    await capture(button('"Material Icons", sans-serif'))
  ).nodes.filter((n) => n.role === "button");
  expect(icon?.iconOnly).toBe(true);
  const [text] = (
    await capture(button('system-ui, "Segoe UI Symbol"'))
  ).nodes.filter((n) => n.role === "button");
  expect(text?.iconOnly).toBeUndefined();
});
