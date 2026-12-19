import { expect, test } from "vitest";
import { observationArtifactSchema } from "../src/checks/artifact-schema.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import { rowAlignCheck, slotDrifts } from "../src/checks/row-align.js";
import type {
  ChecksConfig,
  ObservationArtifactV2,
  RowAlignObservation,
} from "../src/checks/types.js";
import { checksConfigSchema } from "../src/schemas/project.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";

const run = (
  fields: Partial<ObservationArtifactV2>,
  config: ChecksConfig = checksConfigFrom(),
) =>
  rowAlignCheck.run({
    tuple: invariantTuple({ ...invariantObservations(), ...fields }),
    tuples: [],
    narrowViewport: false,
    config,
  });
const ran = (records: RowAlignObservation[]) => ({
  rowAligns: { status: "ran" as const, records },
});
const config = (rowAlign: unknown) =>
  checksConfigFrom(checksConfigSchema.parse({ rowAlign }));

/** Six colour rows; `starts` are the hex inputs' start edges, `lines` and `heights` per row. */
const group = (
  starts: number[],
  rows: Array<{ lines?: number; height?: number }> = [],
): RowAlignObservation => ({
  parent: "section.colours",
  rows: starts.map((_, index) => ({
    selector: `div.row:nth-child(${index + 1})`,
    index,
    height: rows[index]?.height ?? 34,
    lines: rows[index]?.lines ?? 1,
  })),
  slots: [
    {
      kind: "text",
      ordinal: 0,
      starts: starts.map((start, row) => ({
        row,
        control: `input.hex:nth-child(${row + 1})`,
        start,
      })),
    },
  ],
});

test("two of six rows shifted by 24px: one finding naming both, offsets kept out of the fingerprint", () => {
  const result = run(ran([group([152, 152, 176, 152, 176, 152])]));
  expect(result.candidates).toHaveLength(1);
  const [finding] = result.candidates;
  expect(finding).toMatchObject({
    rule: "idiom:row-align",
    severity: "minor",
    selectorHint: "section.colours",
    fingerprintHint: "row-align:section.colours",
  });
  expect(finding?.explanation).toContain(
    "2 of 6 rows put a control off the edge the other rows share",
  );
  expect(finding?.explanation).toContain(
    "row 3 (div.row:nth-child(3)) text input +24px, row 5 (div.row:nth-child(5)) text input +24px",
  );
  expect(finding?.verification.params).toMatchObject({
    kind: "drift",
    tolerance: 1,
    rows: [
      { row: "div.row:nth-child(3)", kind: "text", offset: 24 },
      { row: "div.row:nth-child(5)", kind: "text", offset: 24 },
    ],
  });
});

test("within the tolerance, a raised tolerance, or no strict majority: nothing", () => {
  expect(run(ran([group([152, 153, 152, 152])])).candidates).toEqual([]);
  expect(
    run(ran([group([152, 154, 152, 152])]), config({ tolerance: 2 }))
      .candidates,
  ).toEqual([]);
  expect(run(ran([group([152, 154, 152, 152])])).candidates).toHaveLength(1);
  // Three rows at one edge, three at another: no edge most rows share.
  expect(
    slotDrifts(group([0, 0, 0, 24, 24, 24]).slots[0]?.starts ?? [], 1),
  ).toBe(undefined);
});

test("a row whose controls wrap onto a second line is reported as wrapping, not drifting", () => {
  const result = run(
    ran([
      group([152, 216, 152, 152, 152, 152], [{}, { lines: 2, height: 54 }]),
    ]),
  );
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]).toMatchObject({
    selectorHint: "div.row:nth-child(2)",
    fingerprintHint: "row-align:wrap:section.colours:div.row:nth-child(2)",
    verification: { params: { kind: "wrap", lines: 2, height: 54, usual: 34 } },
  });
  // Taller from a long label, its controls on one line: not a wrap.
  expect(
    run(ran([group([152, 152, 152, 152], [{}, { lines: 1, height: 54 }])]))
      .candidates,
  ).toEqual([]);
});

test("unavailable before the scan, skipped when disabled; settings and schema", () => {
  expect(run({}).coverage).toMatchObject({
    status: "unavailable",
    reason: "observations predate the row-align scan (recapture)",
  });
  expect(
    run(ran([group([0, 24, 0, 0])]), config({ enabled: false })).coverage,
  ).toMatchObject({ status: "skipped" });
  expect(checksConfigSchema.parse({}).rowAlign).toEqual({
    enabled: true,
    tolerance: 1,
  });
  const observations = {
    ...invariantObservations(),
    ...ran([group([0, 24, 0, 0])]),
  };
  expect(observationArtifactSchema.parse(observations)).toEqual(observations);
  expect(
    observationArtifactSchema.safeParse({
      ...observations,
      ...ran([{ ...group([0, 24, 0, 0]), extra: 1 } as RowAlignObservation]),
    }).success,
  ).toBe(false);
});
