import { readFile } from "node:fs/promises";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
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
    new URL(`./fixtures/sibling-affordance/${name}.html`, import.meta.url),
    "utf8",
  );
async function review(name: string, options: ReviewOptions = {}) {
  const found = await reviewFixture(browser, await html(name), {
    viewport: { width: 1024, height: 800 },
    ...options,
  });
  return found
    .map((f) => f.candidate)
    .filter((candidate) => candidate.rule === "idiom:sibling-affordance");
}

test("six settings sections, two without the Advanced settings link: one finding names both", async () => {
  const found = await review("sections");
  expect(found).toHaveLength(1);
  const [finding] = found;
  expect(finding?.severity).toBe("minor");
  expect(finding?.selectorHint).toContain("Brand sections");
  expect(finding?.explanation).toContain(
    '4 of 6 siblings carry "Advanced settings"',
  );
  expect(finding?.explanation).toMatch(
    /Spacing \(.+\) and Corner radius \(.+\) do not/,
  );
  // Disabled, the scan records nothing and the rule reports nothing.
  expect(
    await review("sections", {
      checks: { siblingAffordance: { enabled: false } },
    }),
  ).toEqual([]);
});

test("row-specific names are compared with the row's own label stripped", async () => {
  const found = await review("row-labels");
  expect(found).toHaveLength(1);
  expect(found[0]?.explanation).toMatch(
    /5 of 6 siblings carry "Edit"; Donald Knuth \(.+\) does not/,
  );
});

test("small groups, differing names, unavailable siblings, substitutes and inner-row actions are not reported", async () => {
  expect(await review("exempt")).toEqual([]);
});

test("sections inside a closed disclosure are reported on the revealed state", async () => {
  const found = await review("revealed", { probe: true });
  expect(found).toHaveLength(1);
  expect(found[0]?.explanation).toMatch(/^editor › Brand sections: In /);
  expect(found[0]?.explanation).toContain("Spacing");
});
