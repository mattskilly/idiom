import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { expect, test } from "vitest";
import { renderReceiptHtml } from "../src/receipt/render.js";
import { receipt } from "./receipt-support.js";
import { png } from "./verify-support.js";

test("a standalone receipt decodes both PNGs and attempts no network requests", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-receipt-html-"));
  const browser = await chromium.launch({ headless: true });
  try {
    const r = receipt();
    r.thumbnails = [
      {
        finding: "contrast",
        state: "editor",
        viewport: "phone",
        before: "before.png",
        after: "after.png",
      },
    ];
    r.notes = [
      '<img src="https://example.test/attack" onerror="alert(1)"> https://example.test/harmless',
    ];
    const uri = `data:image/png;base64,${png(20, 10).toString("base64")}`;
    await writeFile(
      join(directory, "receipt.html"),
      renderReceiptHtml(
        r,
        new Map([
          ["before.png", uri],
          ["after.png", uri],
        ]),
      ),
    );
    const context = await browser.newContext(),
      requests: string[] = [];
    await context.route(/^(https?|wss?):/, (route) => {
      requests.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.on("request", (request) => {
      if (/^(https?|wss?):/.test(request.url())) requests.push(request.url());
    });
    await page.goto(pathToFileURL(join(directory, "receipt.html")).href);
    expect(
      await page
        .locator('meta[http-equiv="Content-Security-Policy"]')
        .getAttribute("content"),
    ).toContain("default-src 'none'");
    expect(await page.locator("script,link,iframe,object,embed").count()).toBe(
      0,
    );
    const resources = await page.evaluate(() =>
      [...document.querySelectorAll("*")].flatMap((el) =>
        [...el.attributes]
          .filter((a) =>
            [
              "src",
              "srcset",
              "href",
              "poster",
              "data",
              "action",
              "background",
            ].includes(a.name),
          )
          .map((a) => a.value),
      ),
    );
    expect(resources).toHaveLength(2);
    expect(resources.every((v) => v.startsWith("data:image/png;base64,"))).toBe(
      true,
    );
    expect(
      await page
        .locator("img")
        .evaluateAll((images) =>
          images.every(
            (img) =>
              img instanceof HTMLImageElement &&
              img.complete &&
              img.naturalWidth === 20 &&
              img.naturalHeight === 10,
          ),
        ),
    ).toBe(true);
    expect(await page.locator("style").textContent()).not.toMatch(
      /@import|url\(/i,
    );
    expect(requests).toEqual([]);
  } finally {
    await browser.close();
    await rm(directory, { recursive: true, force: true });
  }
});
