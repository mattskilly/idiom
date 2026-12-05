import { describe, expect, test } from "vitest";
import {
  PAGE_LEVEL_CHECKS,
  runDeterministicChecks,
} from "../src/checks/registry.js";
import type { CheckTuple } from "../src/checks/types.js";
import { flowSchema, isStorybookFlow, isWebFlow } from "../src/schemas/flow.js";
import {
  filterStories,
  parseStorybookIndex,
  STORY_ROOT_READY,
  storyStates,
} from "../src/storybook/index.js";

const story = (
  id: string,
  title: string,
  extra: Record<string, unknown> = {},
) => ({ type: "story", id, title, name: "Default", ...extra });

const v5 = {
  v: 5,
  entries: {
    "forms-input--long-label": story("forms-input--long-label", "Forms/Input", {
      tags: ["dev"],
    }),
    "components-button--primary": story(
      "components-button--primary",
      "Components/Button",
      { importPath: "./src/Button.stories.tsx", tags: ["dev", "button"] },
    ),
    "components-card--docs": {
      type: "docs",
      id: "components-card--docs",
      title: "Components/Card",
      name: "Docs",
    },
    "components-card--default": story(
      "components-card--default",
      "Components/Card",
      { tags: ["dev"] },
    ),
  },
};

describe("Storybook index", () => {
  test("index.json and stories.json become sorted stories without docs", () => {
    expect(parseStorybookIndex(v5).map((entry) => entry.id)).toEqual([
      "components-button--primary",
      "components-card--default",
      "forms-input--long-label",
    ]);
    const v3 = {
      v: 3,
      stories: {
        "button--primary": {
          id: "button--primary",
          kind: "Button",
          name: "Primary",
          importPath: "./Button.stories.js",
        },
        "intro--page": {
          id: "intro--page",
          kind: "Intro",
          name: "Page",
          parameters: { docsOnly: true },
        },
      },
    };
    expect(parseStorybookIndex(v3)).toEqual([
      {
        id: "button--primary",
        title: "Button",
        name: "Primary",
        importPath: "./Button.stories.js",
        tags: [],
      },
    ]);
  });

  test("include, exclude and tags filter on id or title", () => {
    const stories = parseStorybookIndex(v5);
    const ids = (target: Parameters<typeof filterStories>[1]) =>
      filterStories(stories, target).map((entry) => entry.id);
    expect(ids({ include: ["components-button--*"] })).toEqual([
      "components-button--primary",
    ]);
    expect(ids({ include: ["Components/**"] })).toEqual([
      "components-button--primary",
      "components-card--default",
    ]);
    expect(ids({ exclude: ["Components/Card"] })).toEqual([
      "components-button--primary",
      "forms-input--long-label",
    ]);
    expect(ids({ tags: ["button"] })).toEqual(["components-button--primary"]);
    expect(
      ids({ include: ["*"], tags: ["dev"], exclude: ["forms-*"] }),
    ).toEqual(["components-button--primary", "components-card--default"]);
  });

  test("each story becomes a state that waits for its rendered root", () => {
    const [state] = storyStates(
      parseStorybookIndex(v5).slice(0, 1),
      new URL("http://localhost:6006/sb/"),
    );
    expect(state).toMatchObject({
      id: "components-button--primary",
      description: "Components/Button / Default",
      url: "/sb/iframe.html?id=components-button--primary&viewMode=story",
      steps: [{ action: "waitFor", selector: STORY_ROOT_READY }],
      story: {
        id: "components-button--primary",
        title: "Components/Button",
        importPath: "./src/Button.stories.tsx",
      },
    });
  });
});

describe("Storybook flow schema", () => {
  const flow = (target: Record<string, unknown>, extra = {}) =>
    flowSchema.safeParse({
      id: "components",
      title: "Components",
      intent: [],
      setup: [],
      target: { kind: "storybook", ...target },
      ...extra,
    });

  test("accepts a storybook target, which is a web flow", () => {
    const parsed = flow({ staticDir: "storybook-static", include: ["a-*"] });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(isWebFlow(parsed.data)).toBe(true);
    expect(isStorybookFlow(parsed.data)).toBe(true);
  });

  test.each([
    [
      "both url and staticDir",
      { url: "http://localhost:6006", staticDir: "s" },
      {},
    ],
    ["neither url nor staticDir", {}, {}],
    ["a bad glob", { staticDir: "s", include: ["{a,b}"] }, {}],
    [
      "hand-written states",
      { staticDir: "s" },
      { states: [{ id: "a", description: "a", url: "/", expect: {} }] },
    ],
    ["routes", { staticDir: "s" }, { routes: ["/"] }],
  ])("rejects %s", (_name, target, extra) => {
    expect(flow(target, extra).success).toBe(false);
  });
});

test("page-level checks are not applicable to story tuples; element checks run", () => {
  const tuple = (story?: CheckTuple["story"]): CheckTuple => ({
    flow: "components",
    state: "card",
    viewport: "desktop",
    width: 1280,
    height: 800,
    metadataPath: "card/desktop/metadata.json",
    screenshotPath: "card/desktop/screenshot.png",
    artifactPaths: [],
    commit: "c",
    createdAt: "2026-12-04T00:00:00.000Z",
    axe: { violations: [] },
    console: [],
    mismatches: [],
    ...(story === undefined ? {} : { story }),
  });
  const coverage = (input: CheckTuple) =>
    new Map(
      runDeterministicChecks([input]).coverage.map(({ coverage }) => [
        coverage.check,
        coverage,
      ]),
    );
  const storyCoverage = coverage(tuple({ id: "card--default", title: "Card" }));
  for (const check of PAGE_LEVEL_CHECKS)
    expect(storyCoverage.get(check)).toMatchObject({
      status: "not-applicable",
      reason: expect.stringContaining("isolated story"),
    });
  expect(storyCoverage.get("contrast")?.status).toBe("ran");
  expect(coverage(tuple()).get("heading-structure")?.status).not.toBe(
    "not-applicable",
  );
});
