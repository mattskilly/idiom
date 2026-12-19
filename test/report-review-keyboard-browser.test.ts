import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { PNG } from "pngjs";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import type { ReviewServer } from "../src/report/review-server.js";
import { card, cleanup, finding, openReview } from "./report-review-support.js";

const directories: string[] = [];
const servers: ReviewServer[] = [];
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser.close();
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await cleanup(directories);
});

const IDS = ["IDM-run-0001", "IDM-run-0002", "IDM-run-0003"] as const;
const REASON = "The tap target is too small on phones.";
const screenshotPath = "ready/mobile/screenshot.png";
const cropPath = "crops/second.png";

const open = (options: Parameters<typeof openReview>[3] = {}) =>
  openReview(browser, directories, servers, {
    viewport: { width: 800, height: 400 },
    ...options,
  });

/** The id of the finding carrying the focus marker; fails unless exactly one does. */
async function focused(page: Page): Promise<string> {
  const marked = page.locator("article.finding[data-review-focus]");
  expect(await marked.count()).toBe(1);
  expect(await marked.getAttribute("aria-current")).toBe("true");
  return ((await marked.locator("h4").textContent()) ?? "").split(":")[0] ?? "";
}

const progress = (page: Page, text: string) =>
  page.locator(".review-progress", { hasText: text }).waitFor();

function screenshotEvidence() {
  const [first, second, third] = [
    finding(IDS[0]),
    finding(IDS[1]),
    finding(IDS[2]),
  ];
  first.evidence.screenshots = [screenshotPath];
  second.evidence.screenshots = [screenshotPath, cropPath];
  third.evidence.screenshots = [screenshotPath];
  const png = new PNG({ width: 390, height: 844 });
  png.data.fill(170);
  const source = `data:image/png;base64,${PNG.sync.write(png).toString("base64")}`;
  return {
    findings: [first, second, third],
    screenshots: new Map([
      [screenshotPath, source],
      [cropPath, source],
    ]),
  };
}

test("the count shows, and the keys move between findings with the evidence in view", async () => {
  const options = screenshotEvidence();
  const source = options.screenshots.values().next().value;
  const { page, problems } = await open(options);
  await progress(page, "Review mode: 0 of 3 decided.");
  expect(await focused(page)).toBe(IDS[0]);
  // Older saved reports have no per-finding evidence metadata.
  await card(page, IDS[2]).evaluate((article) =>
    article.removeAttribute("data-review-evidence"),
  );

  const check = async (id: string) => {
    expect(await focused(page)).toBe(id);
    // The previews are inserted on focus; decoding is async and slow on a
    // loaded host, so measure only once every image has its size.
    await card(page, id)
      .locator(".review-evidence img")
      .evaluateAll((images) =>
        Promise.all(
          images.map((image) => (image as HTMLImageElement).decode()),
        ),
      );
    const view = await card(page, id).evaluate((article) => {
      const heading = article.querySelector("h4") as Element;
      const bar = document.querySelector(".review-summary") as Element;
      const top = heading.getBoundingClientRect();
      const images = [
        ...article.querySelectorAll<HTMLImageElement>(".review-evidence img"),
      ];
      const labelledBy = article.getAttribute("aria-labelledby") ?? "";
      return {
        active: document.activeElement === article,
        name: document.getElementById(labelledBy)?.textContent ?? "",
        outline: getComputedStyle(article).outlineWidth,
        headingTop: top.top,
        headingBottom: top.bottom,
        barBottom: bar.getBoundingClientRect().bottom,
        viewportHeight: innerHeight,
        images: images.map((image) => {
          const box = image.getBoundingClientRect();
          return {
            loaded: image.complete && image.naturalWidth > 0,
            visible:
              box.top >= bar.getBoundingClientRect().bottom &&
              box.bottom <= innerHeight,
          };
        }),
      };
    });
    expect(view.active).toBe(true);
    expect(view.name).toContain(id);
    expect(view.outline).not.toBe("0px");
    expect(view.headingTop).toBeGreaterThanOrEqual(view.barBottom);
    expect(view.headingBottom).toBeLessThanOrEqual(view.viewportHeight);
    expect(view.images).toHaveLength(id === IDS[1] ? 2 : 1);
    expect(view.images.every((image) => image.loaded && image.visible)).toBe(
      true,
    );
    const links = card(page, id).locator(".review-evidence a");
    expect(await links.first().getAttribute("href")).toBe(
      id === IDS[2] ? source : screenshotPath,
    );
    if (id === IDS[1])
      expect(await links.nth(1).getAttribute("href")).toBe(cropPath);
  };

  await page.keyboard.press("j");
  await check(IDS[1]);
  await page.keyboard.press("ArrowDown");
  await check(IDS[2]);
  await page.keyboard.press("j");
  await check(IDS[2]);
  await page.keyboard.press("k");
  await check(IDS[1]);
  await page.keyboard.press("ArrowUp");
  await check(IDS[0]);
  // The reported regression used this desktop viewport and a tall shared image.
  // Also exercise a wrapped summary bar on a phone.
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.keyboard.press("j");
    await check(IDS[1]);
    await page.keyboard.press("k");
    await check(IDS[0]);
  }
  expect(problems).toEqual([]);
});

test("a, r and x decide by key, focus moves to the next undecided finding, and typing never fires a key", async () => {
  const { page, problems, decides } = await open();
  await progress(page, "0 of 3 decided");

  await page.keyboard.press("a");
  const reason = card(page, IDS[0]).getByLabel("Reason to accept");
  expect(
    await reason.evaluate((field) => field === document.activeElement),
  ).toBe(true);
  await page.keyboard.type("jarx?n");
  expect(await reason.inputValue()).toBe("jarx?n");
  expect(await focused(page)).toBe(IDS[0]);
  expect(await page.locator("dialog[open]").count()).toBe(0);
  await page.keyboard.press("Enter");
  await card(page, IDS[0])
    .locator(".review-error", { hasText: "at least 12 characters" })
    .waitFor();
  expect(decides).toHaveLength(0);
  await reason.fill(REASON);
  await page.keyboard.press("Enter");
  await progress(page, "1 of 3 decided");
  expect(await focused(page)).toBe(IDS[1]);

  await page.keyboard.press("x");
  const reference = card(page, IDS[1]).getByLabel("Ticket id or URL");
  expect(
    await reference.evaluate((field) => field === document.activeElement),
  ).toBe(true);
  await page.keyboard.press("Escape");
  expect(await card(page, IDS[1]).locator(".review-form").count()).toBe(0);
  expect(
    await card(page, IDS[1]).evaluate(
      (article) => article === document.activeElement,
    ),
  ).toBe(true);
  expect(decides).toHaveLength(1);

  await page.keyboard.press("x");
  await page.keyboard.type("T-42");
  await page.keyboard.press("Enter");
  await progress(page, "2 of 3 decided");
  expect(await focused(page)).toBe(IDS[2]);

  await page.keyboard.press("k");
  await page.keyboard.press("k");
  expect(await focused(page)).toBe(IDS[0]);
  await page.keyboard.press("n");
  expect(await focused(page)).toBe(IDS[2]);
  // The only undecided finding is in focus: n stays and says so.
  await page.keyboard.press("n");
  expect(await focused(page)).toBe(IDS[2]);
  await page
    .locator(".review-notice", {
      hasText: `${IDS[2]} is the last undecided finding.`,
    })
    .waitFor();

  await page.keyboard.press("r");
  await page.keyboard.type(REASON);
  await page.keyboard.press("Enter");
  await progress(page, "3 of 3 decided");
  expect(await focused(page)).toBe(IDS[2]);
  await page.keyboard.press("n");
  await page
    .locator(".review-notice", { hasText: "Every finding is decided." })
    .waitFor();

  await page.keyboard.press("a");
  await card(page, IDS[2]).getByLabel("Reason to change to accept").waitFor();
  await page.keyboard.press("Escape");
  expect(decides).toHaveLength(3);

  await page.reload();
  await progress(page, "3 of 3 decided");
  expect(problems).toEqual([]);
});

test("a key press with a form open keeps the typed reason", async () => {
  const { page, problems, decides, fixture } = await open();
  const first = card(page, IDS[0]);
  await page.keyboard.press("a");
  const reason = first.getByLabel("Reason to accept");
  await reason.fill(REASON);

  for (const [key, tabs, button] of [
    ["r", 1, "Record accept"],
    ["x", 2, "Cancel"],
    ["a", 1, "Record accept"],
  ] as const) {
    for (let tab = 0; tab < tabs; tab += 1) await page.keyboard.press("Tab");
    expect(
      await first
        .getByRole("button", { name: button, exact: true })
        .evaluate((element) => element === document.activeElement),
    ).toBe(true);
    await page.keyboard.press(key);
    expect(await first.locator(".review-form").count()).toBe(1);
    expect(await first.getByLabel("Reason to reject").count()).toBe(0);
    expect(await reason.inputValue()).toBe(REASON);
    expect(
      await reason.evaluate((field) => field === document.activeElement),
    ).toBe(true);
    expect(decides).toHaveLength(0);
  }

  await page.keyboard.press("Tab");
  await page.keyboard.press("j");
  expect(await focused(page)).toBe(IDS[1]);
  await page.keyboard.press("k");
  expect(await focused(page)).toBe(IDS[0]);
  expect(await reason.inputValue()).toBe(REASON);
  await reason.focus();
  await page.keyboard.press("Enter");
  await progress(page, "1 of 3 decided");
  expect(decides).toHaveLength(1);
  const log = await readFile(
    join(fixture.project, ".idiom", "decisions.jsonl"),
    "utf8",
  );
  expect(JSON.parse(log.trim()).reason).toBe(REASON);
  expect(problems).toEqual([]);
});

test("single-key shortcuts can be turned off, and the choice holds in the next session on a new port", async () => {
  const session = await open();
  let { page, problems } = session;
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  const toggle = dialog.getByRole("checkbox", { name: "Single-key shortcuts" });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  expect(
    await close.evaluate((button) => button === document.activeElement),
  ).toBe(true);
  expect(await toggle.isChecked()).toBe(true);
  const savedOff = page.waitForResponse((response) =>
    response.url().endsWith("/api/preferences"),
  );
  await toggle.uncheck();
  expect((await savedOff).status()).toBe(200);
  expect(await dialog.getByRole("status").textContent()).toContain(
    "Single-key shortcuts are off",
  );
  await page.keyboard.press("?");
  expect(await dialog.isVisible()).toBe(true);
  await close.click();
  for (const key of ["j", "k", "n", "a", "r", "x", "?"]) {
    await page.keyboard.press(key);
    expect(await focused(page)).toBe(IDS[0]);
    expect(await page.locator(".review-form, dialog[open]").count()).toBe(0);
  }
  await page.keyboard.press("ArrowDown");
  expect(await focused(page)).toBe(IDS[1]);
  await page.keyboard.press("ArrowUp");
  expect(await focused(page)).toBe(IDS[0]);

  const first = card(page, IDS[0]);
  await first.getByRole("button", { name: "Accept", exact: true }).click();
  await first.getByLabel("Reason to accept").fill(REASON);
  await first
    .getByRole("button", { name: "Record accept", exact: true })
    .click();
  await progress(page, "1 of 3 decided");
  const second = card(page, IDS[1]);
  await second.getByRole("button", { name: "Reject", exact: true }).focus();
  await page.keyboard.press("Tab");
  expect(
    await second
      .getByRole("button", { name: "Acknowledge", exact: true })
      .evaluate((button) => button === document.activeElement),
  ).toBe(true);
  await page.keyboard.press("Enter");
  await page.keyboard.type("T-42");
  await page.keyboard.press("Enter");
  await progress(page, "2 of 3 decided");
  // Nothing is kept in the browser: the review server holds the choice.
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  expect(problems).toEqual([]);

  // A new session listens on a new port, so a new origin.
  const nextSession = async () => {
    await page.close();
    await servers.splice(0).at(-1)?.close();
    const next = await open({
      project: session.fixture.project,
      preferencesFile: session.preferencesFile,
    });
    ({ page, problems } = next);
    return next;
  };
  const next = await nextSession();
  expect(next.server.origin).not.toBe(session.server.origin);
  const dialog2 = () =>
    page.getByRole("dialog", { name: "Keyboard shortcuts" });
  const toggle2 = () =>
    dialog2().getByRole("checkbox", { name: "Single-key shortcuts" });
  await progress(page, "2 of 3 decided");
  await page.keyboard.press("ArrowUp");
  expect(await focused(page)).toBe(IDS[1]);
  await page.keyboard.press("j");
  expect(await focused(page)).toBe(IDS[1]);
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  expect(await toggle2().isChecked()).toBe(false);
  await toggle2().focus();
  const saved = page.waitForResponse((response) =>
    response.url().endsWith("/api/preferences"),
  );
  await page.keyboard.press("Space");
  expect((await saved).status()).toBe(200);
  await page.keyboard.press("?");
  await dialog2().waitFor({ state: "hidden" });
  await page.keyboard.press("j");
  expect(await focused(page)).toBe(IDS[2]);
  await page.keyboard.press("?");
  await dialog2().waitFor();
  await page.keyboard.press("?");
  await dialog2().waitFor({ state: "hidden" });
  expect(problems).toEqual([]);

  await nextSession();
  await progress(page, "2 of 3 decided");
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  expect(await toggle2().isChecked()).toBe(true);
  expect(problems).toEqual([]);
});

test("the toggle still works when the setting cannot be saved", async () => {
  const { page, problems } = await open({
    prepare: async (page) => {
      await page.route("**/api/preferences", (route) => route.abort());
    },
  });
  await progress(page, "0 of 3 decided");
  await page.keyboard.press("j");
  expect(await focused(page)).toBe(IDS[1]);
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  const toggle = dialog.getByRole("checkbox", { name: "Single-key shortcuts" });
  expect(await toggle.isChecked()).toBe(true);
  await toggle.uncheck();
  await dialog
    .getByRole("status")
    .filter({ hasText: "couldn't save this setting" })
    .waitFor();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.keyboard.press("j");
  expect(await focused(page)).toBe(IDS[1]);
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  await toggle.check();
  await page.keyboard.press("Escape");
  await page.keyboard.press("j");
  expect(await focused(page)).toBe(IDS[2]);
  expect(problems.filter((problem) => !problem.includes("ERR_FAILED"))).toEqual(
    [],
  );
});

test("? and the button show the key list, and a click moves the focus", async () => {
  const { page, problems } = await open({
    ...screenshotEvidence(),
    viewport: { width: 1280, height: 800 },
  });
  await progress(page, "0 of 3 decided");
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await dialog.waitFor();
  for (const key of ["j", "k", "n", "a", "r", "x", "Enter", "Esc", "?"])
    await dialog.locator("kbd", { hasText: key }).first().waitFor();
  await page.keyboard.press("j");
  expect(await focused(page)).toBe(IDS[0]);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Close" }).click();
  await dialog.waitFor({ state: "hidden" });

  await card(page, IDS[2]).locator("h4").click();
  expect(await focused(page)).toBe(IDS[2]);

  // A first click on another card must activate its button even though the
  // visual evidence moves above that button when the finding takes focus.
  for (const [action, label] of [
    ["Accept", "Reason to accept"],
    ["Reject", "Reason to reject"],
    ["Acknowledge", "Ticket id or URL"],
  ] as const) {
    await card(page, IDS[1])
      .getByRole("button", { name: action, exact: true })
      .click();
    await page.getByLabel(label).waitFor();
    expect(await focused(page)).toBe(IDS[1]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("k");
  }
  // Tab takes focus through the same follow path; Enter still activates the
  // newly focused button after its card's evidence appears.
  await card(page, IDS[0])
    .getByRole("button", { name: "Acknowledge", exact: true })
    .focus();
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe(IDS[1]);
  await page.keyboard.press("Enter");
  await page.getByLabel("Reason to accept").waitFor();
  expect(await page.locator(".review-evidence").count()).toBe(1);
  expect(problems).toEqual([]);
});

test("decisions made by key write the same log as the buttons", async () => {
  const byButton = await open();
  await progress(byButton.page, "0 of 3 decided");
  const decide = async (
    id: string,
    action: string,
    field: string,
    text: string,
  ) => {
    const target = card(byButton.page, id);
    await target.getByRole("button", { name: action, exact: true }).click();
    await target.getByLabel(field).fill(text);
    await target.getByRole("button", { name: /^Record/ }).click();
    await target.locator(".review-recorded").waitFor();
  };
  await decide(IDS[0], "Accept", "Reason to accept", REASON);
  await decide(IDS[1], "Reject", "Reason to reject", REASON);
  await decide(IDS[2], "Acknowledge", "Ticket id or URL", "T-42");

  const byKey = await open();
  await progress(byKey.page, "0 of 3 decided");
  for (const [key, text, count] of [
    ["a", REASON, 1],
    ["r", REASON, 2],
    ["x", "T-42", 3],
  ] as const) {
    await byKey.page.keyboard.press(key);
    await byKey.page.keyboard.type(text);
    await byKey.page.keyboard.press("Enter");
    await progress(byKey.page, `${count} of 3 decided`);
  }

  const log = (project: string) =>
    readFile(join(project, ".idiom", "decisions.jsonl"), "utf8");
  const buttons = await log(byButton.fixture.project);
  expect(buttons.trim().split("\n")).toHaveLength(3);
  expect(await log(byKey.fixture.project)).toBe(buttons);
});
