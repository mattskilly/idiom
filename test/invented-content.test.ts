import { readFile } from "node:fs/promises";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { ObservationArtifact } from "../src/checks/types.js";
import { computeAssumedContent } from "../src/coverage/assumed-content.js";
import { reviewFixture } from "./benchmark-support.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});

const html = (name: string) =>
  readFile(
    new URL(`./fixtures/invented-content/${name}.html`, import.meta.url),
    "utf8",
  );

async function review(name: string) {
  let observed: ObservationArtifact | undefined;
  const found = await reviewFixture(browser, await html(name), {
    viewport: { width: 1280, height: 800 },
    onObservations: (observations) => {
      observed = observations;
    },
  });
  return {
    observed,
    candidates: found
      .map((finding) => finding.candidate)
      .filter((candidate) => candidate.rule === "idiom:invented-content"),
  };
}

test("each pattern is one finding per element with the match in the evidence", async () => {
  const { candidates } = await review("patterns");
  expect(
    candidates.map((candidate) => [
      candidate.selectorHint,
      candidate.verification.params?.patterns,
    ]),
  ).toEqual([
    ["#person", [{ kind: "stock-person", matched: "Jane Doe" }]],
    ["#company", [{ kind: "stock-company", matched: "Globex" }]],
    ["#address", [{ kind: "stock-address", matched: "123 Main Street" }]],
    ["#phone", [{ kind: "stock-phone", matched: "(415) 555-0134" }]],
    ["#email", [{ kind: "example-email", matched: "hello@example.com" }]],
    ["#proof", [{ kind: "social-proof", matched: "Trusted by 10,000+" }]],
    ["#rating", [{ kind: "star-rating", matched: "4.9/5" }]],
    ["#stats", [{ kind: "round-metrics", matched: "10k, 500 teams, 2M" }]],
    ["#marker", [{ kind: "leftover-marker", matched: "Lorem ipsum" }]],
    [
      "#byline",
      [
        { kind: "stock-person", matched: "Jane Smith" },
        { kind: "stock-company", matched: "Hooli" },
      ],
    ],
    ["#quoted-marker", [{ kind: "leftover-marker", matched: "Lorem ipsum" }]],
    ["#split-figure", [{ kind: "social-proof", matched: "30,000+ teams" }]],
    ["#cta-proof", [{ kind: "social-proof", matched: "Trusted by 20,000+" }]],
  ]);
  for (const candidate of candidates) expect(candidate.severity).toBe("minor");
});

test("the same text marked data-assumed is listed, not reported", async () => {
  const { candidates, observed } = await review("assumed");
  expect(candidates).toEqual([]);
  expect(observed?.version).toBe(2);
  const assumed =
    observed?.version === 2 ? (observed.assumedContent ?? []) : [];
  expect(assumed.map((entry) => entry.selector)).toEqual([
    "#person",
    "#company",
    expect.stringContaining("div"),
    "#proof",
    "#rating",
    "#stats",
    "#marker",
  ]);
  expect(assumed[0]?.text).toBe("Signed by Jane Doe, our first customer.");
  if (observed?.version !== 2) throw new Error("expected a V2 capture");
  expect(
    computeAssumedContent(
      [
        { state: "editor", observations: observed },
        { state: "editor", observations: observed },
      ],
      { editor: "Editor" },
    ),
  ).toEqual(assumed.map((entry) => ({ ...entry, state: "Editor" })));
});

test("real-looking content is not reported", async () => {
  expect((await review("clean")).candidates).toEqual([]);
});

test("two captures give identical candidates", async () => {
  const first = (await review("patterns")).candidates;
  const second = (await review("patterns")).candidates;
  expect(second).toEqual(first);
});
