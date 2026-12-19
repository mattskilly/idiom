import { expect, test } from "vitest";
import { observationArtifactSchema } from "../src/checks/artifact-schema.js";
import { oversizedControlCheck } from "../src/checks/oversized-control.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type {
  ChecksConfig,
  ObservationArtifactV2,
  OversizedControlObservation,
} from "../src/checks/types.js";
import { checksConfigSchema } from "../src/schemas/project.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";

const run = (
  records: OversizedControlObservation[] | undefined,
  config: ChecksConfig = checksConfigFrom(),
) =>
  oversizedControlCheck.run({
    tuple: invariantTuple({
      ...invariantObservations(),
      ...(records === undefined
        ? {}
        : { oversizedControls: { status: "ran" as const, records } }),
    } as ObservationArtifactV2),
    tuples: [],
    narrowViewport: false,
    config,
  });
const toggle = (
  fields: Partial<OversizedControlObservation> = {},
): OversizedControlObservation => ({
  selector: "button.switch",
  kind: "switch",
  width: 36,
  height: 20,
  measured: "self",
  boxHeight: 20,
  ...fields,
});

test("a 44px circle among 20px switches is reported by the cap and its siblings", () => {
  const [finding, ...rest] = run([
    toggle({
      width: 44,
      height: 44,
      boxHeight: 44,
      container: "ul",
      siblingMedian: 20,
    }),
  ]).candidates;
  expect(rest).toEqual([]);
  expect(finding).toMatchObject({
    rule: "idiom:oversized-control",
    severity: "minor",
    fingerprintHint: "oversized-control:button.switch",
  });
  expect(finding?.explanation).toBe(
    "The switch button.switch is drawn 44×44px at 800px: taller than the 28px cap and 2.2× the 20px median of the other switches in ul.",
  );
});

test("1.5× its siblings fires under the cap; at the cap or without siblings it does not", () => {
  expect(
    run([toggle({ height: 24, container: "ul", siblingMedian: 16 })])
      .candidates,
  ).toHaveLength(1);
  expect(run([toggle({ height: 28 })]).candidates).toEqual([]);
  expect(
    run([toggle({ height: 23, container: "ul", siblingMedian: 16 })])
      .candidates,
  ).toEqual([]);
});

test("a raised maxHeight is honoured; a padded hit area names the drawn part", () => {
  const big = toggle({
    height: 40,
    width: 64,
    measured: "part",
    boxHeight: 48,
  });
  expect(
    run(
      [big],
      checksConfigFrom(
        checksConfigSchema.parse({ oversizedControl: { maxHeight: 40 } }),
      ),
    ).candidates,
  ).toEqual([]);
  expect(run([big]).candidates[0]?.explanation).toContain(
    "drawn 64×40px (its drawn part, not its 48px hit area)",
  );
});

test("unavailable before the scan, skipped when disabled; settings and schema", () => {
  expect(run(undefined).coverage).toMatchObject({ status: "unavailable" });
  expect(
    run(
      [toggle({ height: 44 })],
      checksConfigFrom(
        checksConfigSchema.parse({ oversizedControl: { enabled: false } }),
      ),
    ).coverage,
  ).toMatchObject({ status: "skipped" });
  expect(checksConfigSchema.parse({}).oversizedControl).toEqual({
    enabled: true,
    maxHeight: 28,
  });
  const observations = {
    ...invariantObservations(),
    oversizedControls: { status: "ran", records: [toggle()] },
  };
  expect(observationArtifactSchema.parse(observations)).toEqual(observations);
  expect(
    observationArtifactSchema.safeParse({
      ...observations,
      oversizedControls: {
        status: "ran",
        records: [{ ...toggle(), measured: "box" }],
      },
    }).success,
  ).toBe(false);
});
