import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect, test } from "vitest";
import { observationArtifactSchema } from "../src/checks/artifact-schema.js";
import { observePage } from "../src/checks/observe.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type { ObservationArtifactV2 } from "../src/checks/types.js";
import { measureDrift } from "../src/design/measure.js";

const fixtures = join(import.meta.dirname, "fixtures/design-control-facts");

test("each control's icon, tooltip and name is compared with the board's", async () => {
  const browser = await chromium.launch();
  let board: ObservationArtifactV2, app: ObservationArtifactV2;
  try {
    const page = await browser.newPage({
      viewport: { width: 500, height: 700 },
    });
    const observe = async (file: string) => {
      await page.setContent(await readFile(join(fixtures, file), "utf8"));
      const observed = await observePage(
        page,
        { status: "not-configured" },
        undefined,
        [],
        { designComparison: true },
      );
      // What a saved capture must load as.
      observationArtifactSchema.parse(observed);
      return observed as ObservationArtifactV2;
    };
    board = await observe("board.html");
    app = await observe("app.html");
  } finally {
    await browser.close();
  }

  const drift = (design: ObservationArtifactV2, build = app) =>
    measureDrift(design, build, checksConfigFrom());
  const of = (kind: string) =>
    drift(board).filter(({ designDrift }) => designDrift?.property === kind);
  const facts = of("control-facts");
  // Left out: the toolbar around Undo, a tooltip only the app has, a native
  // checkbox that draws its own mark, and a group named by the changed heading.
  expect(facts.map(({ explanation }) => explanation)).toEqual(
    [
      'button "Align left": icon size: board "14×14"; app "16×16"',
      'button "Direction": icon: board "arrow-right"; app "arrow-down"',
      'button "Justify": tooltip: board "Even space between items"; app "Distribute items"',
      'button "Wrap": tooltip: board "Move items to a new line"; app "none"',
      'button "Reverse": icon: board "reverse"; app "none"',
      'button "Reverse": tooltip: board "Swap start and end"; app "none"',
      'button "Add row": icon: board "plus"; app "row"',
      'button "Undo": icon: board "undo"; app "none"',
      'button "Save layout": accessible name: board "Save layout"; app "Store layout"',
    ].map((line) =>
      expect.stringMatching(
        new RegExp(`^control-facts: ${line}\\. Match: [a-z-]+\\.$`),
      ),
    ),
  );
  expect(new Set(facts.map(({ severity }) => severity))).toEqual(
    new Set(["minor"]),
  );
  expect(new Set(facts.map((x) => x.fingerprintHint)).size).toBe(facts.length);
  expect(facts[0]?.designDrift).toMatchObject({
    designValue: "14×14",
    appValue: "16×16",
  });
  // Names the label comparison reports are not reported again.
  expect(of("label-text").map((x) => x.designDrift?.designValue)).toEqual([
    "Custom per side",
    "Row gap",
  ]);

  // An older capture never read these facts, so it says nothing about them.
  const older = { ...app, controlFacts: undefined };
  expect(
    drift(board, older).filter(
      ({ designDrift }) => designDrift?.property === "control-facts",
    ),
  ).toEqual([]);
}, 30000);
