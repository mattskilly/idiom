import { expect, test } from "vitest";
import { checksConfigHash } from "../src/baseline/config-hash.js";
import { resolveCaptureScope } from "../src/capture/scope.js";
import { flowSchema } from "../src/schemas/flow.js";
import {
  checksConfigSchema,
  projectSchema,
  stressProfiles,
} from "../src/schemas/project.js";
import {
  stressCaptureTuples,
  stressInjection,
  stressNavigationUrl,
  stressSelectionFor,
} from "../src/stress/select.js";

const project = (overrides: Record<string, unknown> = {}) =>
  projectSchema.parse({
    version: 1,
    app: { name: "Test", framework: "other" },
    server: {
      build: "true",
      start: "true",
      port: 3000,
      readyUrl: "http://localhost:3000",
      env: {},
    },
    viewports: [
      { name: "phone", width: 375, height: 812, touch: true },
      { name: "desktop", width: 1440, height: 900 },
    ],
    colorSchemes: ["light", "dark"],
    capture: {},
    design: {},
    model: { provider: "anthropic", model: "unused" },
    ...overrides,
  });
const flow = flowSchema.parse({
  id: "home",
  title: "Home",
  setup: [],
  intent: [],
  states: [{ id: "home", description: "Home", url: "/", expect: {} }],
});

test("stress activation is opt-in; flags select configured profiles or one explicit profile", () => {
  expect(stressSelectionFor(project())).toBeUndefined();
  expect(stressSelectionFor(project(), true)).toEqual(stressProfiles);
  const configured = project({
    checks: { stress: { profiles: ["rtl", "empty"] } },
  });
  expect(stressSelectionFor(configured)).toBeUndefined();
  expect(stressSelectionFor(configured, true)).toEqual(["rtl", "empty"]);
  expect(stressSelectionFor(configured, "long-text")).toEqual(["long-text"]);
  expect(
    stressSelectionFor(project({ checks: { stress: { gate: true } } })),
  ).toEqual(stressProfiles);
});

test("stress config is strict and absent by default, and only opted-in projects change hash", () => {
  const ordinary = checksConfigSchema.parse({});
  expect(ordinary).not.toHaveProperty("stress");
  expect(checksConfigHash(ordinary)).toBe(
    checksConfigHash(checksConfigSchema.parse({ stress: undefined })),
  );
  expect(checksConfigHash(ordinary)).not.toBe(
    checksConfigHash(checksConfigSchema.parse({ stress: {} })),
  );
  for (const stress of [
    { profiles: [] },
    { profiles: ["bogus"] },
    { profiles: ["rtl", "rtl"] },
    { unknown: true },
    { fixture: { param: "bad param" } },
    { fixture: { param: "stress", profiles: ["zoom-200"] } },
    { fixture: { param: "stress", profiles: ["rtl", "rtl"] } },
    { fixture: { param: "stress", unknown: true } },
  ])
    expect(checksConfigSchema.safeParse({ stress }).success).toBe(false);
});

test("content hooks cover only configured flows and profiles and preserve URL components", () => {
  const p = project({
    checks: {
      stress: {
        fixture: { param: "edge", flows: ["home"], profiles: ["long-text"] },
      },
    },
  });
  expect(stressInjection(p, "home", "long-text")).toBe("data");
  expect(stressInjection(p, "other", "long-text")).toBe("dom");
  expect(stressInjection(p, "home", "rtl")).toBe("dom");
  expect(stressInjection(p, "home", "zoom-200")).toBe("viewport");
  expect(
    stressNavigationUrl(
      "https://example.test/path?edge=old&keep=1#item",
      "edge",
      "long-text",
    ),
  ).toBe("https://example.test/path?edge=long-text&keep=1#item");
});

test("stress tuples follow selected states and default scheme, derive zoom and one narrow viewport", () => {
  const p = project();
  const selected = resolveCaptureScope({ project: p, flow }).selected;
  const result = stressCaptureTuples({
    project: p,
    flow,
    selected,
    profiles: ["long-text", "zoom-200", "narrow"],
  });
  expect(result.tuples).toHaveLength(4);
  expect(result.tuples.every((tuple) => tuple.colorScheme === "light")).toBe(
    true,
  );
  expect(result.viewports).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: "stress-zoom-200-desktop",
        width: 720,
        height: 450,
        stress: { profile: "zoom-200", injection: "viewport", base: "desktop" },
      }),
      expect.objectContaining({
        name: "stress-narrow",
        width: 320,
        height: 812,
        touch: true,
      }),
    ]),
  );
  expect(
    stressCaptureTuples({
      project: p,
      flow,
      selected: selected.filter((t) => t.colorScheme === "dark"),
      profiles: ["rtl"],
    }).tuples,
  ).toEqual([]);
  const small = project({
    viewports: [{ name: "phone", width: 320, height: 640 }],
  });
  const skipped = stressCaptureTuples({
    project: small,
    flow,
    selected: resolveCaptureScope({ project: small, flow }).selected,
    profiles: ["narrow", "zoom-200"],
  });
  expect(skipped.tuples).toEqual([]);
  expect(skipped.skipped.map((skip) => skip.profile)).toEqual([
    "narrow",
    "zoom-200",
  ]);
});

test("stress excludes generated combinations and Electron, and rejects reserved viewport names", () => {
  const p = project();
  const toggled = flowSchema.parse({
    ...flow,
    toggles: { mode: { a: [], b: [{ action: "click", selector: "button" }] } },
  });
  const result = stressCaptureTuples({
    project: p,
    flow: toggled,
    selected: resolveCaptureScope({ project: p, flow: toggled }).selected,
    profiles: ["rtl"],
  });
  expect(result.tuples).toHaveLength(2);
  expect(result.tuples.every((tuple) => !("combination" in tuple.state))).toBe(
    true,
  );
  const electron = flowSchema.parse({
    id: "desk",
    title: "Desk",
    setup: [],
    intent: [],
    target: {
      kind: "electron",
      launch: { executablePath: "electron" },
      window: { title: "Test" },
    },
    states: [],
  });
  expect(
    stressCaptureTuples({
      project: p,
      flow: electron,
      selected: [],
      profiles: ["rtl"],
    }),
  ).toMatchObject({ tuples: [], skipped: [{ profile: "rtl" }] });
  expect(() =>
    stressCaptureTuples({
      project: project({
        viewports: [{ name: "stress-rtl", width: 800, height: 600 }],
      }),
      flow,
      selected: [],
      profiles: ["rtl"],
    }),
  ).toThrow(/reserved/);
});
