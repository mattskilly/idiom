import { readFile } from "node:fs/promises";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { ensureLegibilityDom } from "../src/checks/legibility-dom.js";
import { ensureVisibilityDom } from "../src/checks/visibility-dom.js";
import { type ReviewOptions, reviewFixture } from "./benchmark-support.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});

const html = (name: string) =>
  readFile(
    new URL(`./fixtures/row-align/${name}.html`, import.meta.url),
    "utf8",
  );
async function review(name: string, options: ReviewOptions = {}) {
  const found = await reviewFixture(browser, await html(name), {
    viewport: { width: 1024, height: 800 },
    ...options,
  });
  return found
    .map((f) => f.candidate)
    .filter((candidate) => candidate.rule === "idiom:row-align");
}

test("two of six colour rows shift their hex input by 24px: one finding names both rows", async () => {
  const found = await review("drift");
  expect(found).toHaveLength(1);
  const [finding] = found;
  expect(finding?.severity).toBe("minor");
  expect(finding?.selectorHint).toContain("Colour roles");
  expect(finding?.explanation).toContain("2 of 6 rows");
  expect(finding?.explanation).toMatch(/row 3 \(.+\) text input \+24px/);
  expect(finding?.explanation).toMatch(/row 5 \(.+\) text input \+24px/);
  expect(finding?.verification.params).toMatchObject({
    kind: "drift",
    tolerance: 1,
    rows: [
      { kind: "text", offset: 24 },
      { kind: "text", offset: 24 },
    ],
  });
});

test("rows with fewer swatches move the hex input: reported", async () => {
  const found = await review("fewer-parts");
  expect(found).toHaveLength(1);
  expect(found[0]?.explanation).toMatch(/row 2 \(.+\) text input -20px/);
  expect(found[0]?.explanation).toMatch(/row 4 \(.+\) text input -20px/);
});

test("a swatch strip that wraps in one row only is reported as that row wrapping", async () => {
  const found = await review("wrap");
  expect(found).toHaveLength(1);
  expect(found[0]?.verification.params).toMatchObject({
    kind: "wrap",
    lines: 2,
  });
  expect(found[0]?.explanation).toMatch(
    /row 2 \(.+\) wraps its controls onto 2 lines/,
  );
});

test("a different control kind, nested rows, tables, hidden, inert and aria-hidden rows are not reported", async () => {
  expect(await review("exempt")).toEqual([]);
});

test("drifting rows inside a closed disclosure are reported on the revealed state", async () => {
  const found = await review("revealed", { probe: true });
  expect(found).toHaveLength(1);
  expect(found[0]?.explanation).toMatch(/^editor › Theme colours: In /);
  expect(found[0]?.explanation).toContain("2 of 6 rows");
});

test("the row scan reads each descendant's text at most once, even in nested candidate rows", async () => {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 800 },
  });
  try {
    // Each row: a label, a text input, a 3-way flex tree 4 levels deep (each
    // level a candidate row of its own) and a nested chain, 300 descendants
    // in all: the most a row may hold and still be scanned.
    const tree = (depth: number): string =>
      depth === 0
        ? '<span class="leaf"></span>'
        : `<div class="flex">${tree(depth - 1).repeat(3)}</div>`;
    const treeSize = 3 + 9 + 27 + 81 + 1; // its root, three levels, leaves
    const chain = 300 - 2 - treeSize;
    const row = `<div class="flex"><span>Name</span><input type="text">${tree(4)}${"<div>".repeat(chain)}${"</div>".repeat(chain)}</div>`;
    await page.setContent(
      `<style>.flex { display: flex; gap: 4px; } .leaf { display: block; width: 4px; height: 4px; }</style><main id="rows">${row.repeat(3)}</main>`,
    );
    await ensureVisibilityDom(page);
    await ensureLegibilityDom(page);
    const result = await page.evaluate(() => {
      const rows = document.getElementById("rows") as HTMLElement;
      const descriptor = Object.getOwnPropertyDescriptor(
        Node.prototype,
        "textContent",
      ) as PropertyDescriptor;
      const reads = new Map<Node, number>();
      Object.defineProperty(Node.prototype, "textContent", {
        ...descriptor,
        get(this: Node) {
          if (rows !== this && rows.contains(this))
            reads.set(this, (reads.get(this) ?? 0) + 1);
          return descriptor.get?.call(this);
        },
      });
      try {
        const enabled = {
          hiddenAtRest: false,
          edgeText: false,
          crampedPadding: false,
          headingRhythm: false,
          typeLegibility: false,
          numericAlign: false,
          raggedRow: false,
          controlGap: false,
          negativeSpacing: false,
          toolbarLayout: false,
          componentContent: false,
          rowAlign: true,
          oversizedControl: false,
        };
        const scan = (
          window as unknown as {
            __idiomLegibility: (input: unknown) => {
              rowAligns?: { status: string };
            };
          }
        ).__idiomLegibility({ selectorFor: () => "x", exempt: [], enabled });
        return {
          status: scan.rowAligns?.status,
          rows: rows.children.length,
          descendants: rows.getElementsByTagName("*").length,
          perRow: (rows.firstElementChild as Element).getElementsByTagName("*")
            .length,
          maxReads: Math.max(0, ...reads.values()),
          totalReads: [...reads.values()].reduce((a, b) => a + b, 0),
        };
      } finally {
        Object.defineProperty(Node.prototype, "textContent", descriptor);
      }
    });
    expect(result).toMatchObject({ status: "ran", rows: 3, perRow: 300 });
    expect(result.maxReads).toBeLessThanOrEqual(1);
    expect(result.totalReads).toBeLessThanOrEqual(result.descendants);
  } finally {
    await page.close();
  }
});
