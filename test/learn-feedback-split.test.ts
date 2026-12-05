import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readFeedbackInput } from "../src/learn/feedback-read.js";
import {
  feedbackBody,
  feedbackKey,
  imageReferences,
  splitFeedback,
} from "../src/learn/feedback-split.js";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test("splits headings, numbered items and bullet groups, keeping nested bullets and line numbers", () => {
  const items = splitFeedback(
    [
      "# Week one", // 1
      "", // 2
      "## Booking", // 3
      "", // 4
      "1. The chips feel cramped.", // 5
      "   They touch at 320px.", // 6
      "   - also in dark mode", // 7
      "2) The toast hides the header.", // 8
      "", // 9
      "## Misc", // 10
      "", // 11
      "The footer links wrap badly.", // 12
      "", // 13
      "They wrap at every width.", // 14
      "", // 15
      "```", // 16
      "code # not a heading", // 17
      "```", // 18
      "* Star bullet", // 19
      "+ Plus bullet", // 20
    ].join("\n"),
  );
  expect(
    items.map(({ id, line, section, text }) => ({ id, line, section, text })),
  ).toEqual([
    {
      id: "item-1",
      line: 5,
      section: "Booking",
      text: "The chips feel cramped.\nThey touch at 320px.\n- also in dark mode",
    },
    {
      id: "item-2",
      line: 8,
      section: "Booking",
      text: "The toast hides the header.",
    },
    {
      id: "item-3",
      line: 10,
      section: "Misc",
      text: "Misc\nThe footer links wrap badly.\n\nThey wrap at every width.\n\n```\ncode # not a heading\n```",
    },
    { id: "item-4", line: 19, section: "Misc", text: "Star bullet" },
    { id: "item-5", line: 20, section: "Misc", text: "Plus bullet" },
  ]);
});

test("a file with no headings and no list is one item", () => {
  expect(
    splitFeedback("First note\nstill first.\n\n\nSecond note.\n").map(
      ({ line, text }) => ({ line, text }),
    ),
  ).toEqual([{ line: 1, text: "First note\nstill first.\n\n\nSecond note." }]);
});

const CATCH = [
  "# Offset chip", // 1
  "", // 2
  "Date: 2026-11-14", // 3
  "Surface: booking / pick-time", // 4
  "Category: spacing/alignment", // 5
  "", // 6
  '> "The offset chip sits 14px off the toolbar."', // 7
  "", // 8
  "Screenshot: x.png", // 9
  "", // 10
  "What's wrong: the chip should sit on the toolbar's baseline grid.", // 11
];

test("one written catch is one item, with its labels and screenshot", () => {
  const items = splitFeedback(CATCH.join("\n"));
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    line: 1,
    section: "Offset chip",
    images: ["x.png"],
    labels: [
      { name: "date", value: "2026-11-14", line: 3 },
      { name: "surface", value: "booking / pick-time", line: 4 },
      { name: "category", value: "spacing/alignment", line: 5 },
      { name: "screenshot", value: "x.png", line: 9 },
    ],
  });
  // Bulleted metadata, or no heading at all, is still one catch.
  const bulleted = CATCH.map((line, index) =>
    index >= 2 && index <= 4 ? `- ${line}` : line,
  );
  const untitled = ["**Offset chip**", ...CATCH.slice(1)];
  for (const variant of [bulleted, untitled]) {
    const [only, ...rest] = splitFeedback(variant.join("\n"));
    expect(rest).toEqual([]);
    expect(only?.images).toEqual(["x.png"]);
    expect(only?.labels.map((label) => label.name)).toEqual([
      "date",
      "surface",
      "category",
      "screenshot",
    ]);
  }
});

test("labels after a sentence end are read, and Screenshot: names its first image file", () => {
  const [item] = splitFeedback(
    [
      "# Offset chip", // 1
      "Date: 2026-11-14 (evening). Surface: editor selection toolbar, offset chip. Catalog row: C127.", // 2
      "Screenshot: 2026-11-14-offset-chip.png (beside this file).", // 3
      "The chip jumps. State: confirm", // 4
    ].join("\n"),
  );
  expect(item?.labels).toEqual([
    { name: "date", value: "2026-11-14 (evening)", line: 2 },
    {
      name: "surface",
      value: "editor selection toolbar, offset chip",
      line: 2,
    },
    { name: "catalog row", value: "C127", line: 2 },
    {
      name: "screenshot",
      value: "2026-11-14-offset-chip.png (beside this file)",
      line: 3,
    },
    { name: "state", value: "confirm", line: 4 },
  ]);
  expect(item?.images).toEqual(["2026-11-14-offset-chip.png"]);
  expect(feedbackBody(item?.text ?? "")).toBe(
    "Offset chip\neditor selection toolbar, offset chip.\nThe chip jumps. confirm",
  );
  const shot = (value: string) =>
    splitFeedback(`Screenshot: ${value}`)[0]?.images;
  expect(shot("![shot](my shot.png)")).toEqual(["my shot.png"]);
  expect(shot('"a b.png"')).toEqual(["a b.png"]);
  expect(shot("see attached")).toEqual([]);
});

test("readFeedbackInput attaches the Screenshot file beside the note", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-feedback-"));
  try {
    await writeFile(join(directory, "catch.md"), CATCH.join("\n"));
    await writeFile(join(directory, "x.png"), Buffer.from(PNG, "base64"));
    const input = await readFeedbackInput({
      input: "catch.md",
      cwd: directory,
      projectDirectory: directory,
    });
    expect(input.items).toHaveLength(1);
    expect(input.items[0]?.images).toEqual([
      {
        ref: "x.png",
        path: join(directory, "x.png"),
        display: "x.png",
        missing: false,
      },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("labels above a numbered list are inherited by each problem, up to the next heading", () => {
  const items = splitFeedback(
    [
      "# Chips", // 1
      "- Date: 2026-11-14", // 2
      "Surface: booking", // 3
      "Screenshot: x.png", // 4
      "", // 5
      "1. The chips are cramped.", // 6
      "2. Spacing: the gaps are uneven.", // 7
      "3. The offset chip floats.", // 8
      "", // 9
      "# Other", // 10
      "1. The footer wraps.", // 11
    ].join("\n"),
  );
  expect(items.map(({ text, section }) => ({ text, section }))).toEqual([
    { text: "The chips are cramped.", section: "Chips" },
    { text: "Spacing: the gaps are uneven.", section: "Chips" },
    { text: "The offset chip floats.", section: "Chips" },
    { text: "The footer wraps.", section: "Other" },
  ]);
  for (const item of items.slice(0, 3)) {
    expect(item.labels).toContainEqual({
      name: "surface",
      value: "booking",
      line: 3,
    });
    expect(item.images.at(-1)).toBe("x.png");
  }
  expect(items[3]).toMatchObject({ labels: [], images: [] });
});

test("prose, unknown labels and problem bullets still make their own items", () => {
  // Prose before a list keeps the heading item; the list inherits nothing.
  expect(
    splitFeedback(
      "# Chips\nSurface: booking\nThe chips are off.\n\n1. a\n2. b",
    ).map(({ text, labels }) => ({ text, labels: labels.length })),
  ).toEqual([
    { text: "Chips\nSurface: booking\nThe chips are off.", labels: 1 },
    { text: "a", labels: 0 },
    { text: "b", labels: 0 },
  ]);
  expect(
    splitFeedback("- Header: overlaps the logo\n- Footer: wraps").map(
      (item) => item.text,
    ),
  ).toEqual(["Header: overlaps the logo", "Footer: wraps"]);
  expect(
    splitFeedback(
      "# Chips\nThe chip is off.\n\n## Button\nProblem: the button overlaps the logo",
    ).map(({ section, text, labels }) => ({ section, text, labels })),
  ).toEqual([
    { section: "Chips", text: "Chips\nThe chip is off.", labels: [] },
    {
      section: "Button",
      text: "Button\nProblem: the button overlaps the logo",
      labels: [],
    },
  ]);
});

test("front-matter labels above the first heading lead its item", () => {
  const items = splitFeedback(
    "Date: 2026-11-14\nSurface: booking\n\n# Offset chip\nThe chip floats.",
  );
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    line: 1,
    section: "Offset chip",
    labels: [
      { name: "date", line: 1 },
      { name: "surface", line: 2 },
    ],
  });
});

test("extracts Markdown, <img> and bare image references, not URLs", () => {
  expect(
    imageReferences(
      'See ![clip](shots/one.png "t") and <img src="two.JPG"> plus three.webp, again shots/one.png, not https://x.test/a.png',
    ),
  ).toEqual(["shots/one.png", "two.JPG", "three.webp"]);
});

test("keys are stable across whitespace and case", () => {
  expect(feedbackKey("The  Chips\nfeel cramped")).toBe(
    feedbackKey("the chips feel cramped"),
  );
  expect(feedbackKey("a")).toMatch(/^feedback:[0-9a-f]{12}$/);
});
