import { describe, expect, it } from "vitest";
import type { CheckTuple, ObservedElementV2 } from "../src/checks/types.js";
import type { Flow } from "../src/schemas/flow.js";
import { evaluateSteer } from "../src/steer/evaluate.js";
import { planSteer } from "../src/steer/plan.js";
import { collectSteerSystem, parseTarget } from "../src/steer/system.js";
import type { SteerTarget, SteerVerb } from "../src/steer/types.js";
import {
  applyPlan,
  baseElements,
  fixtureTokens,
  page,
  scales,
  strayElements,
  text,
  tuple,
} from "./steer-support.js";

const tokens = fixtureTokens();

function steer(
  verb: SteerVerb,
  elements: ObservedElementV2[],
  target?: SteerTarget,
) {
  const before = [tuple(elements)];
  const system = collectSteerSystem({ tuples: before, scales, tokens });
  const plan = planSteer({
    verb,
    flow: "site",
    run: "run-1",
    tuples: before,
    system,
    target,
  });
  return { before, plan, after: applyPlan(before, plan) };
}

function edit(
  tuples: CheckTuple[],
  selector: string,
  styles: Partial<ObservedElementV2["styles"]>,
): CheckTuple[] {
  return tuples.map((entry) => ({
    ...entry,
    observations:
      entry.observations?.version === 2
        ? {
            ...entry.observations,
            elements: entry.observations.elements.map((element) =>
              element.selector === selector
                ? { ...element, styles: { ...element.styles, ...styles } }
                : element,
            ),
          }
        : entry.observations,
  }));
}

const evaluate = (
  verb: SteerVerb,
  before: CheckTuple[],
  after: CheckTuple[],
  target?: SteerTarget,
) => evaluateSteer({ verb, before, after, scales, tokens, target });

describe("steer verification", () => {
  it("passes every verb once its plan is applied", () => {
    for (const [verb, elements] of [
      ["bolder", baseElements()],
      ["quieter", baseElements()],
      ["airier", baseElements()],
      ["denser", baseElements()],
      ["polish", strayElements()],
    ] as const) {
      const { before, after } = steer(verb, elements);
      const result = evaluate(verb, before, after);
      expect(result.causes, verb).toEqual([]);
      expect(result.passed, verb).toBe(true);
      expect(result.direction.met, verb).toBe(true);
    }
  });

  it("fails an injected off-scale value, naming value and selector", () => {
    const { before, after } = steer("airier", baseElements());
    const result = evaluate(
      "airier",
      before,
      edit(after, "nav", { paddingTop: "13px" }),
    );
    expect(result.passed).toBe(false);
    expect(result.offSystem).toEqual([
      expect.objectContaining({
        dimension: "spacing",
        value: 13,
        selector: "nav",
      }),
    ]);
    expect(result.causes.join("\n")).toContain(
      "off-system spacing 13px on nav at home/desktop/light",
    );
  });

  it("fails a change in the wrong direction", () => {
    const { before, after } = steer("denser", baseElements());
    const result = evaluate("airier", before, after);
    expect(result.direction.met).toBe(false);
    expect(result.causes[0]).toMatch(/^direction not met for airier/);
  });

  it("does not blame the steer for an off-system value that was already there", () => {
    const flow = { id: "site", states: [] } as unknown as Flow;
    const target = parseTarget(".card", flow);
    const { before, after, plan } = steer("airier", strayElements(), target);
    expect(plan.changes.map(({ from, to }) => [from, to])).toEqual([[12, 16]]);
    const result = evaluate("airier", before, after, target);
    expect(result.passed).toBe(true);
  });

  it("treats values that scale with a changed heading as derived", () => {
    const elements = [
      page(),
      text("h1.hero", {
        size: 24,
        weight: 700,
        color: "#111827",
        heading: 1,
        padding: 15,
      }),
      text("code.inline", { size: 21, ancestors: ["h1.hero", "main"] }),
      text("p.one", { size: 16 }),
      text("p.two", { size: 16 }),
      text("p.three", { size: 16 }),
    ];
    const { before, after, plan } = steer("bolder", elements);
    expect(plan.changes.map(({ from, to }) => [from, to])).toEqual([[24, 32]]);
    // 0.625em padding 15 → 20 and a 0.875em child 21 → 28 follow the heading.
    const followed = edit(
      edit(after, "h1.hero", {
        paddingTop: "20px",
        paddingRight: "20px",
        paddingBottom: "20px",
        paddingLeft: "20px",
      }),
      "code.inline",
      { fontSize: "28px" },
    );
    const passed = evaluate("bolder", before, followed);
    expect(passed.causes).toEqual([]);
    expect(passed.derived).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dimension: "fontSize",
          value: 28,
          selector: "code.inline",
          anchor: "h1.hero",
        }),
        expect.objectContaining({
          dimension: "spacing",
          value: 20,
          selector: "h1.hero",
          anchor: "h1.hero",
        }),
      ]),
    );
    const skewed = evaluate(
      "bolder",
      before,
      edit(edit(followed, "code.inline", { fontSize: "27px" }), "p.one", {
        fontSize: "17px",
      }),
    );
    expect(skewed.passed).toBe(false);
    expect(skewed.causes).toEqual(
      expect.arrayContaining([
        "off-system font size 27px on code.inline at home/desktop/light (not proportional to the size change on h1.hero)",
        "off-system font size 17px on p.one at home/desktop/light",
      ]),
    );
  });
});
