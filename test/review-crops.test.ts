import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { expect, test } from "vitest";
import type { CheckTuple } from "../src/checks/types.js";
import { attachCrops, paramsRect } from "../src/review/crops.js";
import { type Finding, findingSchema } from "../src/schemas/finding.js";

const elementRect = { x: 600, y: 400, width: 100, height: 50 };
const textRect = { x: 40, y: 60, width: 200, height: 80 };

function finding(params: Record<string, unknown>): Finding {
  return findingSchema.parse({
    id: "f1",
    fingerprint: "0123456789abcdef0123",
    createdAt: "2026-10-26T00:00:00.000Z",
    commit: "fixture",
    flow: "f",
    state: "s",
    viewport: "desktop",
    layer: "deterministic",
    category: "orphan-word",
    severity: "minor",
    confidence: 1,
    evidence: { screenshots: [] },
    explanation: "x",
    acceptance: [],
    verification: { kind: "deterministic-check", check: "orphan-word", params },
    status: "open",
  });
}

async function crop(params: Record<string, unknown>, documentWidth = 800) {
  const runDirectory = await mkdtemp(join(tmpdir(), "idiom-crops-"));
  await mkdir(join(runDirectory, "s"), { recursive: true });
  await writeFile(
    join(runDirectory, "s/screenshot.png"),
    PNG.sync.write(new PNG({ width: documentWidth * 2, height: 1200 })),
  );
  const tuple = {
    state: "s",
    viewport: "desktop",
    width: 800,
    metadataPath: "s/metadata.json",
    screenshotPath: "s/screenshot.png",
    observations: {
      viewport: { width: 800, height: 600 },
      document: { scrollWidth: documentWidth, scrollHeight: 600 },
      elements: [{ selector: "h1", visible: true, rect: elementRect }],
    },
  } as unknown as CheckTuple;
  const [result] = await attachCrops(runDirectory, [finding(params)], [tuple]);
  const path = result?.evidence.screenshots.at(-1);
  if (path === undefined) throw new Error("no crop written");
  const png = PNG.sync.read(await readFile(join(runDirectory, path)));
  return { width: png.width, height: png.height };
}

test("a measured params.rect is the crop subject, not the selector's element", async () => {
  // 24px padding each side, at the screenshot's 2x scale.
  expect(await crop({ selector: "h1", rect: textRect })).toEqual({
    width: (200 + 48) * 2,
    height: (80 + 48) * 2,
  });
});

test("an invalid params.rect falls back to the selector", async () => {
  for (const rect of [
    { x: 40, y: 60, width: 0, height: 80 },
    { x: Number.NaN, y: 60, width: 200, height: 80 },
    "40,60,200,80",
    null,
  ]) {
    expect(paramsRect(finding({ rect }))).toBeUndefined();
    expect(await crop({ selector: "h1", rect })).toEqual({
      width: (100 + 48) * 2,
      height: (50 + 48) * 2,
    });
  }
});

test("a full-page screenshot wider than the viewport keeps the device scale", async () => {
  // A 1000px-wide document at 2x is 2000 image px, not 2.5x the 800px viewport.
  expect(await crop({ selector: "h1", rect: textRect }, 1000)).toEqual({
    width: (200 + 48) * 2,
    height: (80 + 48) * 2,
  });
});

test("a pending-phase state-jump finding crops from the pending screenshot, or not at all", async () => {
  const runDirectory = await mkdtemp(join(tmpdir(), "idiom-crops-"));
  await mkdir(join(runDirectory, "s"), { recursive: true });
  await writeFile(
    join(runDirectory, "s/screenshot.png"),
    PNG.sync.write(new PNG({ width: 1600, height: 1200 })),
  );
  // The pending shot is 1x: a crop cut from it is half the 2x responded size.
  await writeFile(
    join(runDirectory, "s/pending-2.png"),
    PNG.sync.write(new PNG({ width: 800, height: 600 })),
  );
  const view = {
    version: 2,
    viewport: { width: 800, height: 600 },
    document: { scrollWidth: 800, scrollHeight: 600 },
    elements: [],
  };
  const tuple = (pendingScreenshots?: Record<string, string>) =>
    ({
      state: "s",
      viewport: "desktop",
      width: 800,
      metadataPath: "s/metadata.json",
      screenshotPath: "s/screenshot.png",
      ...(pendingScreenshots ? { pendingScreenshots } : {}),
      observations: {
        ...view,
        pendingPhases: [
          {
            status: "observed",
            stepIndex: 2,
            requests: [],
            observation: {
              ...view,
              screenshot: {
                strategy: "viewport",
                scale: 1,
                width: 800,
                height: 600,
              },
            },
          },
        ],
      },
    }) as unknown as CheckTuple;
  const pending = findingSchema.parse({
    ...finding({}),
    rule: "idiom:state-jump",
    category: "state-jump",
    verification: {
      kind: "deterministic-check",
      check: "state-jump",
      params: { phase: "pending", stepIndex: 2, after: { rect: textRect } },
    },
  });
  const [cropped] = await attachCrops(
    runDirectory,
    [pending],
    [tuple({ "2": "s/pending-2.png" })],
  );
  const path = cropped?.evidence.screenshots.at(-1);
  if (path === undefined) throw new Error("no crop written");
  const png = PNG.sync.read(await readFile(join(runDirectory, path)));
  expect({ width: png.width, height: png.height }).toEqual({
    width: 200 + 48,
    height: 80 + 48,
  });
  const [uncropped] = await attachCrops(runDirectory, [pending], [tuple()]);
  expect(uncropped?.evidence.screenshots).toEqual([]);
});

test("a text-setting finding crops from the setting's screenshot by its own element rect, or not at all", async () => {
  const runDirectory = await mkdtemp(join(tmpdir(), "idiom-crops-"));
  await mkdir(join(runDirectory, "s"), { recursive: true });
  await writeFile(
    join(runDirectory, "s/screenshot.png"),
    PNG.sync.write(new PNG({ width: 1600, height: 1200 })),
  );
  // The setting's shot is 1x, and its h1 sits where the default one does not.
  await writeFile(
    join(runDirectory, "s/text-spacing.png"),
    PNG.sync.write(new PNG({ width: 800, height: 600 })),
  );
  const view = {
    version: 2,
    viewport: { width: 800, height: 600 },
    document: { scrollWidth: 800, scrollHeight: 600 },
  };
  const tuple = (textSettingScreenshots?: Record<string, string>) =>
    ({
      state: "s",
      viewport: "desktop",
      width: 800,
      metadataPath: "s/metadata.json",
      screenshotPath: "s/screenshot.png",
      ...(textSettingScreenshots ? { textSettingScreenshots } : {}),
      observations: {
        ...view,
        elements: [{ selector: "h1", visible: true, rect: elementRect }],
        textSettings: [
          {
            setting: "spacing",
            status: "observed",
            elapsedMs: 1,
            observation: {
              ...view,
              elements: [{ selector: "h1", visible: true, rect: textRect }],
              screenshot: {
                strategy: "viewport",
                scale: 1,
                width: 800,
                height: 600,
              },
            },
          },
        ],
      },
    }) as unknown as CheckTuple;
  const spacing = finding({ selector: "h1", textSetting: "spacing" });
  const [cropped] = await attachCrops(
    runDirectory,
    [spacing],
    [tuple({ spacing: "s/text-spacing.png" })],
  );
  const path = cropped?.evidence.screenshots.at(-1);
  if (path === undefined) throw new Error("no crop written");
  const png = PNG.sync.read(await readFile(join(runDirectory, path)));
  expect({ width: png.width, height: png.height }).toEqual({
    width: 200 + 48,
    height: 80 + 48,
  });
  const [uncropped] = await attachCrops(runDirectory, [spacing], [tuple()]);
  expect(uncropped?.evidence.screenshots).toEqual([]);
});

test("a pending finding with a rest screenshot gets a before | during crop pair", async () => {
  const runDirectory = await mkdtemp(join(tmpdir(), "idiom-crops-"));
  await mkdir(join(runDirectory, "s"), { recursive: true });
  await writeFile(
    join(runDirectory, "s/pending-2.png"),
    PNG.sync.write(new PNG({ width: 800, height: 600 })),
  );
  // The rest shot is 2x: its crop is cut at the rest page's own scale.
  await writeFile(
    join(runDirectory, "s/pending-2-rest.png"),
    PNG.sync.write(new PNG({ width: 1600, height: 1200 })),
  );
  const view = (scale: number) => ({
    version: 2,
    viewport: { width: 800, height: 600 },
    document: { scrollWidth: 800, scrollHeight: 600 },
    elements: [],
    screenshot: {
      strategy: "viewport",
      scale,
      width: 800 * scale,
      height: 600 * scale,
    },
  });
  const tuple = {
    state: "s",
    viewport: "desktop",
    width: 800,
    metadataPath: "s/metadata.json",
    pendingScreenshots: { "2": "s/pending-2.png" },
    pendingRestScreenshots: { "2": "s/pending-2-rest.png" },
    observations: {
      ...view(1),
      pendingPhases: [
        {
          status: "observed",
          stepIndex: 2,
          requests: [],
          observation: view(1),
          rest: view(2),
        },
      ],
    },
  } as unknown as CheckTuple;
  const pending = findingSchema.parse({
    ...finding({}),
    rule: "idiom:state-jump",
    category: "state-jump",
    verification: {
      kind: "deterministic-check",
      check: "state-jump",
      params: {
        phase: "pending",
        stepIndex: 2,
        before: { rect: elementRect },
        after: { rect: textRect },
      },
    },
  });
  const [cropped] = await attachCrops(runDirectory, [pending], [tuple]);
  expect(cropped?.evidence.screenshots).toEqual([
    "s/crops/0123456789abcdef-before.png",
    "s/crops/0123456789abcdef.png",
  ]);
  const size = async (path: string) => {
    const png = PNG.sync.read(await readFile(join(runDirectory, path)));
    return { width: png.width, height: png.height };
  };
  expect(await size("s/crops/0123456789abcdef-before.png")).toEqual({
    width: (100 + 48) * 2,
    height: (50 + 48) * 2,
  });
  expect(await size("s/crops/0123456789abcdef.png")).toEqual({
    width: 200 + 48,
    height: 80 + 48,
  });
  // A `from` state's before crop is still cut from the rest screenshot,
  // never from its source's screenshot (a 1x image here).
  await writeFile(
    join(runDirectory, "s/source.png"),
    PNG.sync.write(new PNG({ width: 800, height: 600 })),
  );
  const [linked] = await attachCrops(
    runDirectory,
    [pending],
    [
      {
        ...tuple,
        from: "source",
        screenshotPath: "s/source.png",
      } as CheckTuple,
    ],
  );
  expect(linked?.evidence.screenshots[0]).toBe(
    "s/crops/0123456789abcdef-before.png",
  );
  expect(await size("s/crops/0123456789abcdef-before.png")).toEqual({
    width: (100 + 48) * 2,
    height: (50 + 48) * 2,
  });
});
