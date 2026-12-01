import { describe, expect, it } from "vitest";
import { canonicalColor } from "../src/checks/shared.js";
import type { ObservedElementV2 } from "../src/checks/types.js";
import type { Flow } from "../src/schemas/flow.js";
import { planSteer } from "../src/steer/plan.js";
import { collectSteerSystem, parseTarget } from "../src/steer/system.js";
import type { SteerTarget, SteerVerb } from "../src/steer/types.js";
import {
  baseElements,
  box,
  declared,
  fixtureTokens,
  page,
  scales,
  strayElements,
  text,
  tuple,
} from "./steer-support.js";

const rgb = (hex: string) => canonicalColor(hex) as string;

function plan(
  verb: SteerVerb,
  elements: ObservedElementV2[] = baseElements(),
  options: {
    tokens?: Parameters<typeof fixtureTokens>[0];
    target?: SteerTarget;
    tuples?: ReturnType<typeof tuple>[];
    spacing?: number[];
  } = {},
) {
  const tuples = options.tuples ?? [tuple(elements)];
  const system = collectSteerSystem({
    tuples,
    scales: { ...scales, spacing: options.spacing ?? scales.spacing },
    tokens: fixtureTokens(options.tokens),
  });
  return planSteer({
    verb,
    flow: "site",
    run: "run-1",
    tuples,
    system,
    target: options.target,
  });
}

const moves = (result: ReturnType<typeof plan>, dimension: string) =>
  result.changes
    .filter((change) => change.dimension === dimension)
    .map(({ from, to }) => [from, to]);

function assertDeclared(result: ReturnType<typeof plan>) {
  for (const change of result.changes) {
    const scale = {
      fontSize: declared.sizes,
      fontWeight: declared.weights,
      spacing: declared.spacing,
      textColor: declared.neutrals.map(rgb),
    }[change.dimension] as Array<number | string>;
    expect(scale).toContain(change.to);
  }
}

describe("steer plans move along the declared system", () => {
  it("bolder steps heading size, weight and neutral colour up, keeping order", () => {
    const result = plan("bolder");
    assertDeclared(result);
    expect(moves(result, "fontSize")).toEqual([
      [32, 40],
      [20, 24],
    ]);
    expect(moves(result, "fontWeight")).toEqual([[600, 700]]);
    expect(moves(result, "textColor")).toEqual([
      [rgb("#374151"), rgb("#111827")],
    ]);
    expect(result.exhausted).toEqual([]);
  });

  it("quieter steps headings down but never to body size or below 4.5:1", () => {
    const result = plan("quieter");
    assertDeclared(result);
    // 20 → 16 would reach body size (16px): it stays, and 32 stops above it.
    expect(moves(result, "fontSize")).toEqual([[32, 24]]);
    expect(moves(result, "fontWeight")).toEqual([[600, 400]]);
    expect(moves(result, "textColor")).toEqual([
      [rgb("#374151"), rgb("#4b5563")],
    ]);
  });

  it("airier and denser step every authored spacing value one step", () => {
    const airier = plan("airier");
    const denser = plan("denser");
    assertDeclared(airier);
    assertDeclared(denser);
    expect(moves(airier, "spacing")).toEqual([
      [16, 24],
      [12, 16],
      [8, 12],
    ]);
    expect(moves(denser, "spacing")).toEqual([
      [16, 12],
      [12, 8],
      [8, 4],
    ]);
    expect(airier.changes[0]?.properties).toEqual([
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
    ]);
  });

  it("polish snaps off-scale values to the nearest declared step (ties lower)", () => {
    const result = plan("polish", strayElements());
    assertDeclared(result);
    expect(moves(result, "spacing")).toEqual([[13, 12]]);
    expect(moves(result, "fontSize")).toEqual([[15, 14]]);
    expect(moves(result, "fontWeight")).toEqual([[500, 400]]);
  });

  it("never plans a stray in-use value as a step", () => {
    for (const verb of ["bolder", "quieter", "airier", "denser"] as const) {
      const result = plan(verb, strayElements());
      assertDeclared(result);
      for (const change of result.changes)
        expect([13, 15, 500]).not.toContain(change.to);
    }
    expect(moves(plan("airier", strayElements()), "spacing")).toEqual(
      expect.arrayContaining([
        [12, 16],
        [13, 16],
      ]),
    );
    expect(moves(plan("denser", strayElements()), "spacing")).toEqual(
      expect.arrayContaining([[13, 12]]),
    );
    expect(moves(plan("bolder", strayElements()), "fontSize")).toEqual(
      expect.arrayContaining([[15, 16]]),
    );
  });

  it("reports no further step at the end of each scale", () => {
    const top = [
      page(),
      text("h1.top", { size: 40, weight: 700, color: "#111827", heading: 1 }),
      text("p.body", { size: 16 }),
      box("section", 48),
    ];
    const bottom = [
      page(),
      text("h2.low", { size: 20, weight: 400, color: "#6b7280", heading: 2 }),
      text("p.body", { size: 16 }),
      box("section", 4),
    ];
    for (const [verb, elements] of [
      ["bolder", top],
      ["airier", top],
      ["quieter", bottom],
      ["denser", bottom],
      ["polish", baseElements()],
    ] as const) {
      const result = plan(verb, elements);
      expect(result.changes, verb).toEqual([]);
      expect(result.exhausted.length, verb).toBeGreaterThan(0);
    }
    expect(plan("bolder", top).exhausted.map(({ reason }) => reason)).toEqual([
      "heading size: no larger step in your declared type scale",
      "heading weight: no larger step in your declared font weights",
      "heading colour: no stronger neutral in your declared text colours",
    ]);
  });

  it("never plans or counts a centring auto margin", () => {
    const centred = box("main.centred", 16);
    centred.authoredProperties = ["padding", "margin"];
    centred.styles = {
      ...centred.styles,
      marginLeft: "84px",
      marginRight: "84px",
    };
    const source = {
      sheet: "<style>[0]",
      selector: "main",
      auto: true as const,
    };
    centred.styleSources = { marginLeft: source, marginRight: source };
    const result = plan("denser", [page(), centred]);
    expect(moves(result, "spacing")).toEqual([[16, 12]]);
  });

  it("steps along in-use values when a dimension declares nothing", () => {
    const result = plan(
      "bolder",
      [...baseElements(), text("p.display", { size: 40 })],
      { tokens: { sizes: false } },
    );
    // In use: 14, 16, 20, 32, 40. No 24: it is not part of this system.
    expect(moves(result, "fontSize")).toEqual([
      [32, 40],
      [20, 32],
    ]);
  });

  it("scopes to a route's states or a component selector", () => {
    const flow = {
      id: "site",
      states: [
        { id: "home", url: "/", expect: { path: "/" } },
        { id: "about", url: "http://localhost:3000/about", expect: {} },
      ],
    } as unknown as Flow;
    const tuples = [
      tuple(baseElements(), "home"),
      tuple([page(), box("section.about", 32)], "about"),
    ];
    const route = plan("airier", [], {
      tuples,
      target: parseTarget("/about", flow),
    });
    expect(moves(route, "spacing")).toEqual([[32, 48]]);
    const component = plan("airier", [], {
      tuples,
      target: parseTarget(".card", flow),
    });
    expect(moves(component, "spacing")).toEqual([[12, 16]]);
    expect(() => parseTarget("/missing", flow)).toThrow(/no state/);
    expect(() => parseTarget(".card > p", flow)).toThrow(/simple selector/);
  });
});
