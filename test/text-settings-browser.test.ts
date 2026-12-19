import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { captureScreenshot } from "../src/capture/screenshot.js";
import {
  observeTextSettings,
  type TextSetting,
} from "../src/capture/text-settings.js";
import { observePage } from "../src/checks/observe.js";
import type { ObservationArtifactV2 } from "../src/checks/types.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

const observe = async (page: Page) => {
  const result = await observePage(
    page,
    { status: "not-configured" },
    undefined,
    [],
    {},
  );
  return result.version === 2 ? result : undefined;
};

async function pass(html: string, settings: TextSetting[]) {
  const page = await browser.newPage({
    viewport: { width: 800, height: 600 },
  });
  try {
    await page.setContent(html);
    const before = await observe(page);
    const result = await observeTextSettings(page, {
      settings,
      observe,
      screenshot: (target) =>
        captureScreenshot(target, { fullPage: true, type: "png" }),
    });
    const after = await observe(page);
    const styles = await page.evaluate(
      () => document.querySelectorAll("style").length,
    );
    return { result, before, after, styles };
  } finally {
    await page.close();
  }
}

const clipped = (observation: ObservationArtifactV2 | undefined) =>
  (observation?.clippedText ?? []).map((clip) => clip.selector);

const nested = (
  records: Awaited<ReturnType<typeof observeTextSettings>>["records"],
  setting: TextSetting,
) => {
  const record = records.find((entry) => entry.setting === setting);
  return record?.status === "observed" ? record.observation : undefined;
};

test("text spacing clips a fixed-height button, not a flexible one, and the page is restored", async () => {
  const { result, before, after, styles } = await pass(
    `<style>body{font:14px/1.2 sans-serif;margin:16px}
      button{font:inherit;width:110px;border:1px solid #333;background:#fff;display:block;margin:8px 0}
      #fixed{height:24px;overflow:hidden}
      #flexible{min-height:24px;padding:4px 8px}</style>
     <button id="fixed">Save settings</button>
     <button id="flexible">Save settings</button>`,
    ["spacing"],
  );
  expect(clipped(before)).not.toContain("#fixed");
  const spacing = nested(result.records, "spacing");
  expect(clipped(spacing)).toContain("#fixed");
  expect(clipped(spacing)).not.toContain("#flexible");
  expect(result.records[0]).toMatchObject({
    setting: "spacing",
    status: "observed",
    screenshot: "text-spacing.png",
  });
  expect(spacing?.screenshot).toBeDefined();
  expect(result.screenshots.map((shot) => shot.setting)).toEqual(["spacing"]);
  expect(result.screenshots[0]?.screenshot.length).toBeGreaterThan(0);
  expect(result.restored).toBe(true);
  expect(styles).toBe(1);
  expect(clipped(after)).toEqual(clipped(before));
});

test("200% text clips rem-sized text in a fixed box; px-sized text does not scale", async () => {
  const { result, before } = await pass(
    `<style>body{margin:16px}
      .box{width:200px;height:24px;overflow:hidden;line-height:1.2;margin:8px 0}
      #rem{font-size:1rem}#px{font-size:16px}</style>
     <div class="box" id="rem">Order total and shipping</div>
     <div class="box" id="px">Order total and shipping</div>`,
    ["resize"],
  );
  expect(clipped(before)).toEqual([]);
  const resize = nested(result.records, "resize");
  expect(clipped(resize)).toContain("#rem");
  expect(clipped(resize)).not.toContain("#px");
  expect(result.records[0]).toMatchObject({ screenshot: "text-resize.png" });
  expect(result.restored).toBe(true);
});

test("200% text doubles the page's own root size, not the browser default", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(
      "<style>html{font-size:62.5%}</style><p style='font-size:1.6rem'>Order total</p>",
    );
    const root = () =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
    let during: string | undefined;
    await observeTextSettings(page, {
      settings: ["resize"],
      observe: async (target) => {
        during = await root();
        return observe(target);
      },
      screenshot: (target) => captureScreenshot(target, { type: "png" }),
    });
    expect(during).toBe("20px");
    expect(await root()).toBe("10px");
  } finally {
    await page.close();
  }
});
