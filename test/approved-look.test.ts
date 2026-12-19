import { readFile } from "node:fs/promises";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { ApprovedLookObservation } from "../src/approved/schema.js";
import {
  captureApprovedLooks,
  discoverApprovableControls,
} from "../src/capture/approved-look.js";
import { approvedLookCheck } from "../src/checks/approved-look.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 800, height: 600 } });
});
afterAll(async () => {
  await browser?.close();
});

async function measure(
  name: string,
  targets: string[],
): Promise<ApprovedLookObservation[]> {
  await page.setContent(
    await readFile(
      new URL(`./fixtures/approved-look/${name}.html`, import.meta.url),
      "utf8",
    ),
  );
  return captureApprovedLooks(page, targets);
}

/** Judge `now` against `approved` as the approved-look check would. */
function judge(
  approved: ApprovedLookObservation,
  now: ApprovedLookObservation,
) {
  if (approved.status !== "found") throw new Error("approval not found");
  return approvedLookCheck.run({
    tuple: invariantTuple({
      ...invariantObservations(),
      approvedLooks: [now],
    }),
    narrowViewport: false,
    config: {
      ...checksConfigFrom(),
      approvedLooks: [
        {
          version: 1,
          flow: "studio",
          controls: [
            {
              id: "editor--two-rows-abc123",
              state: "editor",
              target: approved.target,
              match: approved.match,
              selector: approved.selector,
              name: approved.name,
              approvedAt: "2026-12-10T00:00:00.000Z",
              commit: "abc",
              runId: "run",
              looks: [
                {
                  viewport: "desktop",
                  colorScheme: "dark",
                  fingerprint: approved.fingerprint,
                  crop: "studio/x.png",
                },
              ],
            },
          ],
        },
      ],
    },
  }).candidates;
}

test("a behaviour ticket moves the label into a bold, framed card: one major finding naming each change", async () => {
  const [before] = await measure("tiles-before", ["Two rows"]);
  const [after] = await measure("tiles-after", ["Two rows"]);
  expect(before).toMatchObject({ status: "found", match: "name" });
  if (before?.status !== "found" || !after) throw new Error("unmeasured");
  expect(before.fingerprint.parts.map((part) => part.kind)).toEqual([
    "image",
    "text",
  ]);
  const findings = judge(before, after);
  expect(findings).toHaveLength(1);
  const [finding] = findings;
  expect(finding?.severity).toBe("major");
  expect(finding?.explanation).toContain(
    'label "Two rows" font-weight 400 → 700',
  );
  expect(finding?.explanation).toContain(
    "parts image, text → frame, image, text",
  );
  expect(finding?.explanation).toContain("border-width 0px → 1px");
  expect(finding?.explanation).toContain("border-radius 0px → 12px");

  // The same page on both sides: no finding.
  const [again] = await measure("tiles-before", ["Two rows"]);
  if (!again) throw new Error("unmeasured");
  expect(judge(before, again)).toEqual([]);
});

test("a label turned into a bold, framed card reports weight, order and frame", async () => {
  const [before] = await measure("tiles-before", ["Two rows"]);
  const [after] = await measure("tiles-label-framed", ["Two rows"]);
  if (before?.status !== "found" || after?.status !== "found")
    throw new Error("unmeasured");
  expect(before.fingerprint.version).toBe(2);
  const label = (look: typeof before) =>
    look.fingerprint.parts.find((part) => part.kind === "text");
  expect(label(before)?.frame).toBeUndefined();
  expect(label(after)?.frame).toMatchObject({
    border: { width: [1, 1, 1, 1] },
    padding: [4, 8, 4, 8],
  });
  const findings = judge(before, after);
  expect(findings).toHaveLength(1);
  const changes = findings[0]?.verification?.params?.changes;
  expect(changes).toEqual(
    expect.arrayContaining([
      'label "Two rows" font-weight 400 → 700',
      "parts image, text → text, image",
      'label "Two rows" border-width 0px → 1px',
      'label "Two rows" border-radius 0px → 8px',
      'label "Two rows" background transparent → rgb(242, 244, 247)',
      'label "Two rows" padding 0px → 4px 8px 4px 8px',
      expect.stringMatching(/^label "Two rows" position /),
    ]),
  );
  expect(findings[0]?.explanation).toContain("font-weight 400 → 700");
  expect(findings[0]?.explanation).toContain("border-width 0px → 1px");

  // The same framed page on both sides: no finding.
  const [again] = await measure("tiles-label-framed", ["Two rows"]);
  if (!again) throw new Error("unmeasured");
  expect(judge(after, again)).toEqual([]);
});

test("targets resolve by selector or accessible name; ambiguous and missing are reported", async () => {
  const [bySelector, byName, ambiguous, missing] = await measure(
    "tiles-before",
    ["#two", "two rows", "Edit", "Three rows"],
  );
  expect(bySelector).toMatchObject({
    status: "found",
    match: "selector",
    selector: "#two",
  });
  expect(byName).toMatchObject({
    status: "found",
    match: "name",
    selector: "#two",
  });
  expect(ambiguous).toMatchObject({ status: "ambiguous" });
  expect(
    ambiguous?.status === "ambiguous" ? ambiguous.candidates : [],
  ).toHaveLength(2);
  expect(missing).toMatchObject({ status: "missing" });
});

test("approve --all discovery: container roles excluded, repeated tiles grouped, unreachable controls skipped, copies compared on style", async () => {
  await page.setContent(
    await readFile(
      new URL("./fixtures/approved-look/state-all.html", import.meta.url),
      "utf8",
    ),
  );
  const discovery = await discoverApprovableControls(page);
  const selectors = discovery.controls.map((control) => control.selector);
  expect(selectors).not.toContain("main");
  expect(selectors).not.toContain('div[aria-label="Formatting"]');
  // Unclassed toolbar buttons and form fields (classed or not) never group.
  const alone = discovery.controls.filter((control) =>
    ["Bold", "Italic", "Underline", "#email", "#password", "#plan"].includes(
      control.target ?? "",
    ),
  );
  expect(alone).toHaveLength(6);
  expect(alone.every((control) => control.groupSelector === "")).toBe(true);
  const tiles = discovery.controls.filter(
    (control) => control.groupSelector === "a.tile",
  );
  expect(tiles).toHaveLength(12);
  expect(tiles.every((tile) => tile.groupMatches === 12)).toBe(true);
  const skipped = discovery.controls.filter((control) => control.skipped);
  expect(skipped).toEqual([
    expect.objectContaining({
      skipped: "no unique selector or accessible name under 400 characters",
    }),
  ]);
  // Every offered target resolves back to the control it was offered for.
  const offered = discovery.controls.filter((control) => control.target);
  const measured = await captureApprovedLooks(
    page,
    offered.map((control) => control.target as string),
  );
  expect(
    measured.map((entry) => entry.status === "found" && entry.selector),
  ).toEqual(offered.map((control) => control.selector));

  // The grid's representative, approved before a ticket restyles tile 7.
  const group = { selector: "a.tile", attributes: {} };
  const [approved] = await captureApprovedLooks(page, [
    { target: "Tile 1", group },
  ]);
  await page.setContent(
    await readFile(
      new URL("./fixtures/approved-look/state-all-after.html", import.meta.url),
      "utf8",
    ),
  );
  const [now] = await captureApprovedLooks(page, [{ target: "Tile 1", group }]);
  if (approved?.status !== "found" || now?.status !== "found")
    throw new Error("unmeasured");
  expect(now.copies).toHaveLength(11);
  const check = (observed: ApprovedLookObservation) =>
    approvedLookCheck.run({
      tuple: invariantTuple({
        ...invariantObservations(),
        approvedLooks: [observed],
      }),
      narrowViewport: false,
      config: {
        ...checksConfigFrom(),
        approvedLooks: [
          {
            version: 1,
            flow: "studio",
            controls: [
              {
                id: "editor--tile-1-abc123",
                state: "editor",
                target: "Tile 1",
                match: "name",
                selector: approved.selector,
                name: approved.name,
                approvedAt: "2026-12-10T00:00:00.000Z",
                commit: "abc",
                runId: "run",
                group: { ...group, copies: 12 },
                looks: [
                  {
                    viewport: "desktop",
                    colorScheme: "dark",
                    fingerprint: approved.fingerprint,
                    crop: "studio/x.png",
                  },
                ],
              },
            ],
          },
        ],
      },
    }).candidates;
  const findings = check(now);
  expect(findings).toHaveLength(1);
  const copy7 = now.copies?.[5];
  expect(findings[0]?.explanation).toContain("1 of 11 copies");
  expect(findings[0]?.explanation).toContain("border-radius 8px → 0px");
  expect(findings[0]?.explanation).toContain("background");
  expect(findings[0]?.approvedLook?.rect).toEqual(copy7?.rect);
  expect(findings[0]?.selectorHint).toBe(copy7?.selector);
  // Unchanged copies: nothing to report.
  expect(check(approved)).toEqual([]);
});

test("every copy of a group is compared up to the bound, then sampled evenly across the whole group", async () => {
  const grid = async (count: number, restyled?: number) =>
    page.setContent(
      `<style>.tile{display:inline-block;width:40px;height:20px;margin:2px;border-radius:8px;background:#eee}</style>${Array.from(
        { length: count },
        (_, i) =>
          `<a class="tile" href="#${i + 1}"${i === restyled ? ' style="border-radius:0"' : ""}>Tile ${i + 1}</a>`,
      ).join("")}`,
    );
  const group = { selector: "a.tile", attributes: {}, copies: 100 };
  const measure = async () => {
    const [entry] = await captureApprovedLooks(page, [
      { target: "Tile 1", group },
    ]);
    if (entry?.status !== "found") throw new Error("unmeasured");
    return entry;
  };
  await grid(100);
  const approved = await measure();
  // Copy 60 of 99 (tile 61) is restyled.
  await grid(100, 60);
  const now = await measure();
  expect(now.copies).toHaveLength(99);
  expect(now.copiesSeen).toBe(99);
  const findings = approvedLookCheck.run({
    tuple: invariantTuple({ ...invariantObservations(), approvedLooks: [now] }),
    narrowViewport: false,
    config: {
      ...checksConfigFrom(),
      approvedLooks: [
        {
          version: 1,
          flow: "studio",
          controls: [
            {
              id: "editor--tile-1-abc123",
              state: "editor",
              target: "Tile 1",
              match: "name",
              selector: approved.selector,
              name: approved.name,
              approvedAt: "2026-12-10T00:00:00.000Z",
              commit: "abc",
              runId: "run",
              looks: [
                {
                  viewport: "desktop",
                  colorScheme: "dark",
                  fingerprint: approved.fingerprint,
                  crop: "studio/x.png",
                  group,
                },
              ],
            },
          ],
        },
      ],
    },
  }).candidates;
  expect(findings).toHaveLength(1);
  expect(findings[0]?.explanation).toContain("1 of 99 copies");

  await grid(250);
  const sampled = await measure();
  expect(sampled.copies).toHaveLength(200);
  expect(sampled.copiesSeen).toBe(249);
  expect(sampled.copies?.at(-1)?.selector).toBe("body > a:nth-of-type(249)");
  expect((await measure()).copies?.map((copy) => copy.selector)).toEqual(
    sampled.copies?.map((copy) => copy.selector),
  );
});
