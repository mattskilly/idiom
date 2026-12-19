import { readFile } from "node:fs/promises";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { reviewFixture } from "./benchmark-support.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});

async function review(name: string) {
  const found = await reviewFixture(
    browser,
    await readFile(
      new URL(`./fixtures/oversized-control/${name}.html`, import.meta.url),
      "utf8",
    ),
    { viewport: { width: 1024, height: 800 } },
  );
  return found
    .map((f) => f.candidate)
    .filter((candidate) => candidate.rule === "idiom:oversized-control");
}

test("a switch drawn as a 44px circle among 20px switches is reported with its size", async () => {
  const found = await review("circle-switch");
  expect(found).toHaveLength(1);
  expect(found[0]?.selectorHint).toContain("Push");
  expect(found[0]?.explanation).toContain("44×44px");
  expect(found[0]?.verification.params).toMatchObject({
    kind: "switch",
    measured: "self",
    height: 44,
    siblingMedian: 20,
  });
});

test("a 44px touch hit area around a 20px drawn switch is not reported", async () => {
  expect(await review("touch-padded")).toEqual([]);
});

test("a visually hidden native checkbox is measured by the slider it draws", async () => {
  const found = await review("sr-only-native");
  expect(found).toHaveLength(1);
  expect(found[0]?.explanation).toContain("64×40px");
  expect(found[0]?.verification.params).toMatchObject({
    kind: "switch",
    measured: "part",
  });
});

test("segmented radio pills with text, colour swatch radios and plain native checkboxes and radios are not reported", async () => {
  expect(await review("exempt")).toEqual([]);
});

test("a 44px min-height touch reset around default-drawn checkboxes and radios reports nothing", async () => {
  expect(await review("touch-reset")).toEqual([]);
});

test("under a touch reset, a custom-drawn 44px checkbox reports its box and a native one sized 30px wide reports its 30px glyph", async () => {
  const found = await review("custom-44");
  const params = found.map((f) => f.verification.params);
  expect(params).toHaveLength(2);
  expect(params).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "checkbox",
        measured: "self",
        height: 44,
      }),
      expect.objectContaining({
        kind: "checkbox",
        measured: "glyph",
        width: 30,
        height: 30,
        boxHeight: 44,
      }),
    ]),
  );
});
