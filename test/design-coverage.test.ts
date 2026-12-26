import { expect, test } from "vitest";
import type { CheckTuple } from "../src/checks/types.js";
import {
  type CheckSummary,
  renderCheckSummary,
} from "../src/commands/check.js";
import type { ChangedCheckResult } from "../src/commands/check-changed.js";
import { changedCheckJson } from "../src/commands/check-json.js";
import {
  computeDesignCoverage,
  type DesignCoverage,
  designCoverageLine,
  sumDesignCoverage,
} from "../src/coverage/design.js";
import {
  type AppComponents,
  designDriftConfigSchema,
} from "../src/schemas/design.js";
import { flowSchema } from "../src/schemas/flow.js";

const flow = (designs: Record<string, string | undefined>) =>
  flowSchema.parse({
    id: "pages",
    title: "Pages",
    intent: [],
    setup: [],
    states: Object.entries(designs).map(([id, design]) => ({
      id,
      description: id,
      url: "/",
      expect: {},
      ...(design === undefined ? {} : { design }),
    })),
  });

/** A captured state; `image` gives it a usable design image comparison. */
const tuple = (state: string, design?: Record<string, unknown>) =>
  ({
    state,
    viewport: "desktop",
    mismatches: [],
    screenshotPath: "app.png",
    observations: { version: 2 },
    ...(design === undefined
      ? {}
      : {
          design: {
            descriptor: { status: "captured", resolved: { kind: "image" } },
            screenshotPath: "design.png",
            regions: { regions: [] },
            ...design,
          },
        }),
  }) as unknown as CheckTuple;

const compute = (
  designs: Record<string, string | undefined>,
  tuples: CheckTuple[],
  config: Record<string, unknown> = {},
  states = Object.keys(designs),
) =>
  computeDesignCoverage({
    states,
    flow: flow(designs),
    tuples,
    designDrift: designDriftConfigSchema.parse(config),
  });

const none = compute({ list: undefined, create: undefined }, [
  tuple("list"),
  tuple("create"),
]);
const some = compute({ list: "list.png", create: undefined }, [
  tuple("list", {}),
  tuple("create"),
]);

const summary = (designCoverage: DesignCoverage) =>
  ({
    flow: "pages",
    reportPath: "/tmp/report.md",
    findings: [],
    blocking: 0,
    coverage: { designCoverage },
  }) as unknown as CheckSummary;

test("a clean check still says how many states were compared with a design", () => {
  const lines = (coverage: DesignCoverage) =>
    renderCheckSummary(summary(coverage)).split("\n");
  expect(lines(none)).toContain(
    "design: 2 states, 0 compared with a design; without one: list, create",
  );
  expect(lines(some)).toContain(
    "design: 2 states, 1 compared with a design; without one: create. Add one: idiom design add <state> <board>",
  );
});

test("the hint follows the flow, even when the state with a design was not selected", () => {
  const narrowed = compute(
    { list: "list.png", create: undefined },
    [tuple("create")],
    {},
    ["create"],
  );
  expect(narrowed).toMatchObject({ states: 1, compared: 0 });
  expect(narrowed.hint).toBeDefined();
});

test("a sixth state without a design is counted, not named", () => {
  const ids = ["a", "b", "c", "d", "e", "f", "g"];
  const coverage = compute(
    Object.fromEntries(ids.map((id) => [id, undefined])),
    ids.map((id) => tuple(id)),
  );
  expect(coverage.without).toEqual(ids);
  expect(designCoverageLine(coverage)).toBe(
    "7 states, 0 compared with a design; without one: a, b, c, d, e, +2 more",
  );
});

test("a declared design that was not compared is named with its reason", () => {
  const problem = { kind: "script", cause: "script 404 ./a.js", text: "404" };
  const designs = { board: "board.html", gone: "gone.png" };
  const tuples = [tuple("board", { renderProblems: [problem] })];
  expect(designCoverageLine(compute(designs, tuples))).toBe(
    "2 states, 0 compared with a design; not compared: board (not rendered (script 404 ./a.js)), gone (not captured)",
  );
  expect(compute(designs, tuples, { allowConsole: ["a.js"] }).compared).toBe(1);
  expect(compute(designs, tuples, { enabled: false }).compared).toBe(0);
});

test("board components with no app mapping are named with the config key", () => {
  const element = (component: Record<string, unknown>) => ({
    tag: "button",
    visible: true,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    styles: { opacity: "1" },
    attributes: { "data-idiom-component": JSON.stringify(component) },
  });
  const board = tuple("create", {
    observations: {
      version: 2,
      elements: [
        element({ i: 0, name: "Button", variant: "neutral" }),
        element({ i: 1, name: "Button", variant: "neutral" }),
        element({ i: 2, name: "Card" }),
      ],
    },
  });
  const coverage = (appComponents?: AppComponents) =>
    computeDesignCoverage({
      states: ["create"],
      flow: flow({ create: "create.png" }),
      tuples: [board],
      designDrift: undefined,
      appComponents,
    });
  expect(designCoverageLine(coverage())).toBe(
    "1 state, 1 compared with a design; board components not compared: create (Button neutral ×2, Card). Map them: design.appComponents",
  );
  const card = { Card: { classPrefix: "card" } };
  expect(
    sumDesignCoverage([{ flow: "pages", design: coverage(card) }])?.components,
  ).toEqual([{ state: "pages/create", unmapped: ["Button neutral ×2"] }]);
  expect(
    coverage({ ...card, Button: { classPrefix: "btn" } }),
  ).not.toHaveProperty("components");
});

test("--changed --json sums design coverage with flow-qualified states", () => {
  const json = changedCheckJson(
    {
      selection: { files: [], selected: [] },
      checkedStates: 4,
      checks: [none, some].map((coverage, index) => ({
        flow: `flow-${index}`,
        status: "checked",
        summary: summary(coverage),
      })),
    } as unknown as ChangedCheckResult,
    {
      failOn: "major",
      base: "/tmp",
      tested: {
        commit: null,
        short: null,
        base: null,
        ahead: null,
        behind: null,
      },
    },
  );
  expect(json.run.design).toEqual({
    states: 4,
    compared: 1,
    without: ["flow-0/list", "flow-0/create", "flow-1/create"],
    hint: "idiom design add <state> <board>",
  });
});
