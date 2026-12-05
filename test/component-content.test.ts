import { readFile } from "node:fs/promises";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { ObservationArtifact } from "../src/checks/types.js";
import { reviewFixture } from "./benchmark-support.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});

const preview =
  "<img class=\"preview\" alt=\"Preview\" src=\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 80'%3E%3Crect width='120' height='80' fill='%23ccd'/%3E%3C/svg%3E\">";
const law = {
  name: "cards show an icon and name; previews only on hover",
  selector: ".card",
  allow: ["icon", "text"],
  hoverOnly: ["image"],
};
const cards = () =>
  readFile(
    new URL("./fixtures/component-content/cards.html", import.meta.url),
    "utf8",
  );
async function review(
  html: string,
  scope: object = law,
  onObservations?: (observations: ObservationArtifact) => void,
) {
  const found = await reviewFixture(browser, html, {
    viewport: { width: 1280, height: 600 },
    checks: { componentContent: { scopes: [scope] } },
    ...(onObservations === undefined ? {} : { onObservations }),
  });
  return found
    .map((f) => f.candidate)
    .filter((candidate) => candidate.rule === "idiom:component-content");
}

test("cards showing an icon and name pass; linked titles, img icons, gradients and sr-only text are not content", async () => {
  let kinds: unknown;
  const found = await review(await cards(), law, (observations) => {
    kinds = (
      observations as { componentContents?: { records: { kinds: string[] }[] } }
    ).componentContents?.records.map((record) => record.kinds);
  });
  expect(found).toEqual([]);
  expect(kinds).toEqual([
    ["text", "icon"],
    ["text", "icon"],
    ["text", "icon"],
    ["text", "icon"],
  ]);
});

test("a preview image at rest in one card is one major finding citing the law and its ruling", async () => {
  const html = (await cards()).replace("<!--extra-->", preview);
  const found = await review(html, { ...law, source: "ruling 3" });
  expect(found).toHaveLength(1);
  const [finding] = found;
  expect(finding).toMatchObject({
    severity: "major",
    selectorHint: "#features",
    fingerprintHint: "component-content:.card:#features",
    verification: {
      params: {
        selector: "#features",
        scope: ".card",
        kinds: [{ kind: "image", measured: "media", hoverOnly: true }],
      },
    },
  });
  expect(finding?.explanation).toBe(
    '#features shows image at rest (img 120×80), which the law keeps to hover or focus; ruling 3: "cards show an icon and name; previews only on hover".',
  );
  expect(finding?.verification.params?.rect).toMatchObject({ width: 200 });
  // Same page, same fingerprint.
  const again = await review(html, { ...law, source: "ruling 3" });
  expect(again.map((c) => c.fingerprintHint)).toEqual(
    found.map((c) => c.fingerprintHint),
  );
});

test("previews shown only on hover are not findings at rest", async () => {
  const html = (await cards())
    .replace(
      'class="card" id="features"',
      'class="card hide-none" id="features"',
    )
    .replace("<!--extra-->", preview)
    .replace('class="card" id="pricing"', 'class="card hide-fade" id="pricing"')
    .replace("<span>Pricing</span>", `<span>Pricing</span>${preview}`);
  expect(await review(html)).toEqual([]);
});

test("a control the law does not allow is a finding", async () => {
  const html = (await cards()).replace("<!--extra-->", "<button>Edit</button>");
  const found = await review(html);
  expect(found.map((c) => c.explanation)).toEqual([
    expect.stringContaining("#features shows control (button"),
  ]);
  expect(found[0]?.explanation).toContain("which the law does not allow");
});
