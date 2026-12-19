import { type Browser, chromium } from "playwright";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import type { ReviewServer } from "../src/report/review-server.js";
import {
  card,
  cleanup,
  GROUP_ID,
  openReview,
  type reviewFixture,
} from "./report-review-support.js";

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

const open = (options: Parameters<typeof reviewFixture>[1] = {}) =>
  openReview(browser, directories, servers, options);

test("a director decides findings in the page, and a reload shows the log", async () => {
  const { page, problems, decides } = await open();
  const first = card(page, "IDM-run-0001");
  await expect
    .poll(() => first.getByRole("button").allTextContents())
    .toEqual(["Accept", "Reject", "Acknowledge"]);

  await first.getByRole("button", { name: "Accept" }).click();
  const reason = first.getByLabel("Reason to accept");
  await reason.fill("Too small.");
  await first.getByRole("button", { name: "Record accept" }).click();
  await expect
    .poll(() => first.locator(".review-error").textContent())
    .toContain("at least 12 characters");
  expect(
    await reason.evaluate((element) => element === document.activeElement),
  ).toBe(true);
  expect(decides).toHaveLength(0);

  await reason.fill("The tap target is too small on phones.");
  await first.getByRole("button", { name: "Record accept" }).click();
  await first.getByText("Accepted", { exact: true }).waitFor();
  expect(decides).toHaveLength(1);
  expect(await first.getByRole("button").allTextContents()).toEqual([
    "Change to reject",
  ]);

  // A reason being typed in one card survives a decision in another.
  const third = card(page, "IDM-run-0003");
  await third.getByRole("button", { name: "Reject" }).click();
  await third.getByLabel("Reason to reject").fill("Half-typed reason");

  const second = card(page, "IDM-run-0002");
  await second.getByRole("button", { name: "Acknowledge" }).click();
  await second.getByRole("button", { name: "Record acknowledgement" }).click();
  expect(decides).toHaveLength(1);
  await second.getByLabel("Ticket id or URL").fill("T-42");
  await second.getByRole("button", { name: "Record acknowledgement" }).click();
  await second.getByText("Acknowledged (T-42)").waitFor();
  await second.getByRole("button", { name: "Undo" }).click();
  await second.getByRole("button", { name: "Acknowledge" }).waitFor();
  expect(await third.getByLabel("Reason to reject").inputValue()).toBe(
    "Half-typed reason",
  );
  await third.getByRole("button", { name: "Cancel" }).click();

  const group = page.locator("article.panel").filter({
    has: page.locator("h3", { hasText: `${GROUP_ID}:` }),
  });
  await group.getByRole("button", { name: "Reject all" }).click();
  await group
    .getByLabel("Reason to reject every member")
    .fill("These are decorative and never tapped.");
  await group.getByRole("button", { name: "Record reject" }).click();
  for (const id of ["IDM-run-0002", "IDM-run-0003"])
    await card(page, id).getByText("Rejected", { exact: true }).waitFor();
  await page
    .locator(".review-summary", { hasText: "3 of 3 decided" })
    .waitFor();
  // The member outside findings.json counts too: the panel shows the outcome.
  await group.getByText("Rejected for the whole group (3 findings)").waitFor();
  expect(await group.getByRole("button").allTextContents()).toEqual([
    "Change all to accept",
  ]);

  await page.reload();
  await card(page, "IDM-run-0001")
    .getByText("Accepted", { exact: true })
    .waitFor();
  await card(page, "IDM-run-0003")
    .getByText("Rejected", { exact: true })
    .waitFor();
  expect(problems).toEqual([]);
});

test("a report with nothing to decide says so and shows no controls", async () => {
  const { page, problems } = await open({ findings: [] });
  await page
    .locator(".review-summary", {
      hasText: "No findings in this report can be decided here.",
    })
    .waitFor();
  expect(await page.locator(".review-controls").count()).toBe(0);
  expect(problems).toEqual([]);
});
