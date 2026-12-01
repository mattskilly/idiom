import { describe, expect, it } from "vitest";
import { canonicalColor } from "../src/checks/shared.js";
import { adjacentStep, spacingScaleOf } from "../src/steer/plan.js";
import {
  collectSteerSystem,
  dominantBackground,
  neutralRamp,
} from "../src/steer/system.js";
import {
  declared,
  fixtureTokens,
  scales,
  strayElements,
  tuple,
} from "./steer-support.js";

const tuples = [tuple(strayElements())];

describe("steer system", () => {
  it("steps along declared values only, and allows declared ∪ in use", () => {
    const system = collectSteerSystem({
      tuples,
      scales,
      tokens: fixtureTokens(),
    });
    // 1rem resolves to 16px; the unavailable 18px token is skipped.
    expect(system.fontSizes.declared).toEqual(declared.sizes);
    expect(system.fontSizes.steps).toEqual(declared.sizes);
    expect(system.fontSizes.source).toBe("declared");
    expect(system.fontSizes.allowed).toContain(15);
    expect(system.fontSizes.allowed).not.toContain(18);
    expect(system.fontWeights.steps).toEqual(declared.weights);
    expect(system.fontWeights.allowed).toContain(500);
    expect(system.spacing.steps).toEqual(declared.spacing);
    expect(system.spacing.allowed).toContain(13);
  });

  it("falls back to in-use values when a dimension declares fewer than two", () => {
    const system = collectSteerSystem({
      tuples,
      scales: { ...scales, spacing: [] },
      tokens: fixtureTokens({ sizes: false, weights: false }),
    });
    expect(system.fontSizes.source).toBe("in-use");
    expect(system.fontSizes.steps).toEqual([14, 15, 16, 20, 32]);
    expect(system.fontWeights.steps).toEqual([400, 500, 600]);
    expect(system.spacing.steps).toEqual([8, 12, 13, 16]);
  });

  it("treats a multipleOf entry as a declared spacing scale", () => {
    const system = collectSteerSystem({
      tuples,
      scales: { ...scales, spacing: [{ multipleOf: 4 }] },
      tokens: { status: "not-configured" },
    });
    expect(system.spacing.source).toBe("declared");
    const scale = spacingScaleOf(system);
    expect(adjacentStep(13, scale, 1)).toBe(16);
    expect(adjacentStep(12, scale, -1)).toBe(8);
    expect(adjacentStep(4, scale, -1)).toBeUndefined();
  });

  it("keeps coloured text out of the neutral ramp", () => {
    const system = collectSteerSystem({
      tuples,
      scales,
      tokens: fixtureTokens(),
    });
    const ramp = neutralRamp(
      system.textColors.steps,
      dominantBackground(tuples[0] as (typeof tuples)[number]),
    ).map(({ color }) => color);
    expect(system.textColors.steps).toContain(canonicalColor("#dc2626"));
    expect(ramp).not.toContain(canonicalColor("#dc2626"));
    expect(ramp).toEqual(
      [...declared.neutrals].reverse().map((hex) => canonicalColor(hex)),
    );
  });
});
