import { expect, test } from "vitest";
import { observationArtifactSchema } from "../src/checks/artifact-schema.js";
import {
  checksConfigFrom,
  runDeterministicChecks,
} from "../src/checks/registry.js";
import { siblingAffordanceCheck } from "../src/checks/sibling-affordance.js";
import type {
  ChecksConfig,
  ObservationArtifactV2,
  SiblingActionKind,
  SiblingAffordanceObservation,
} from "../src/checks/types.js";
import type { LoadedDesign } from "../src/design/types.js";
import { checksConfigSchema } from "../src/schemas/project.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";

type Action = [string, SiblingActionKind];
const ran = (records: SiblingAffordanceObservation[]) => ({
  siblingAffordances: { status: "ran" as const, records },
});
const config = (siblingAffordance: unknown) =>
  checksConfigFrom(checksConfigSchema.parse({ siblingAffordance }));

/** Siblings labelled by name, each with its actions; the parent is `div.panel`. */
const group = (
  siblings: Array<[string, Action[]]>,
): SiblingAffordanceObservation => ({
  parent: "div.panel",
  siblings: siblings.map(([label, actions], index) => ({
    selector: `section:nth-child(${index + 1})`,
    index,
    label,
    actions: actions.map(([name, kind]) => ({ name, kind })),
  })),
});
const advanced: Action = ["Advanced settings", "link"];
const field: Action = ["value", "field"];
const settings = (missing: string[]) =>
  group(
    [
      "Fonts",
      "Buttons",
      "Form field",
      "Shadows",
      "Spacing",
      "Corner radius",
    ].map((label) => [
      label,
      missing.includes(label) ? [field] : [field, advanced],
    ]),
  );

const run = (
  fields: Partial<ObservationArtifactV2>,
  checks: ChecksConfig = checksConfigFrom(),
  designs: LoadedDesign[] = [],
) =>
  siblingAffordanceCheck.run({
    tuple: {
      ...invariantTuple({ ...invariantObservations(), ...fields }),
      ...(designs.length ? { designs } : {}),
    },
    tuples: [],
    narrowViewport: false,
    config: checks,
  });

const design = (
  records: SiblingAffordanceObservation[] | undefined,
  pairs: Array<{ app: string; design: string }> = [],
): LoadedDesign => ({
  descriptor: {
    version: 1,
    source: "design/settings.html",
    coordinate: {
      state: "editor",
      viewport: "desktop",
      width: 800,
      height: 600,
      colorScheme: "light",
    },
    runtimeVersion: "test",
    status: "captured",
    artifacts: {
      observations: "x/observations.json",
      screenshot: "x/screenshot.png",
      source: "x/source.json",
      matches: "x/matches.json",
    },
  },
  observations: {
    ...invariantObservations(),
    ...(records ? ran(records) : {}),
  },
  matches: {
    version: 1,
    pairs: pairs.map((pair, index) => ({
      id: `p${index}`,
      ...pair,
      method: "text",
      parent: null,
    })),
    unmatchedApp: [],
    unmatchedDesign: [],
  },
});

test("six sections, two missing the link: one minor finding naming the action and both, no names in the fingerprint", () => {
  const record = settings(["Spacing", "Corner radius"]);
  const result = run(ran([record]));
  expect(result.candidates).toHaveLength(1);
  const [finding] = result.candidates;
  expect(finding).toMatchObject({
    rule: "idiom:sibling-affordance",
    severity: "minor",
    selectorHint: "div.panel",
    fingerprintHint: "sibling-affordance:div.panel",
  });
  expect(finding?.explanation).toContain(
    '4 of 6 siblings carry "Advanced settings"; Spacing (section:nth-child(5)) and Corner radius (section:nth-child(6)) do not',
  );
  expect(finding?.verification.params).toMatchObject({
    minShare: 0.6,
    actions: [
      {
        name: "Advanced settings",
        carriers: 4,
        siblings: 6,
        missing: [{ label: "Spacing" }, { label: "Corner radius" }],
      },
    ],
  });
  // The record round-trips the observation schema.
  expect(
    observationArtifactSchema.parse({
      ...invariantObservations(),
      ...ran([record]),
    }),
  ).toMatchObject(ran([record]));
});

test("minShare: 3 of 5 reports at 0.6, 3 of 6 does not until 0.5; outside 0.5–1 is refused", () => {
  const five = group([
    ["A", [advanced]],
    ["B", [advanced]],
    ["C", [advanced]],
    ["D", [field]],
    ["E", [field]],
  ]);
  expect(run(ran([five])).candidates).toHaveLength(1);
  const six = settings(["Shadows", "Spacing", "Corner radius"]);
  expect(run(ran([six])).candidates).toHaveLength(0);
  expect(run(ran([six]), config({ minShare: 0.5 })).candidates).toHaveLength(1);
  expect(() => config({ minShare: 0.4 })).toThrow();
  expect(() => config({ minShare: 1.1 })).toThrow();
});

test("two qualifying actions in one group: one finding naming both", () => {
  const edit: Action = ["Edit", "button"];
  const record = group([
    ["A", [edit, advanced]],
    ["B", [edit, advanced]],
    ["C", [edit, advanced]],
    ["D", [edit, advanced]],
    ["E", [advanced]],
    ["F", [edit]],
  ]);
  const result = run(ran([record]));
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]?.explanation).toContain('carry "Edit"; E');
  expect(result.candidates[0]?.explanation).toContain(
    'carry "Advanced settings"; F',
  );
});

test("a name held twice by one sibling belongs to its inner rows, not the sibling", () => {
  const remove: Action = ["Remove", "button"];
  const record = group([
    ["Admins", [remove, remove]],
    ["Editors", [remove, remove]],
    ["Viewers", [remove, remove]],
    ["Guests", []],
  ]);
  expect(run(ran([record])).candidates).toEqual([]);
});

test("a same-kind trailing control with its own name is a substitute; a different kind is still reported", () => {
  const buy: Action = ["Buy now", "button"];
  const tiers = (last: Action) =>
    group([
      ["Free", [buy]],
      ["Team", [buy]],
      ["Business", [buy]],
      ["Enterprise", [last]],
    ]);
  expect(run(ran([tiers(["Contact sales", "button"])])).candidates).toEqual([]);
  expect(run(ran([tiers(["Contact sales", "link"])])).candidates).toHaveLength(
    1,
  );
});

test("a design whose counterpart also lacks the action marks it intended", () => {
  const app = settings(["Spacing", "Corner radius"]);
  // The design leaves Spacing without the link (by label), keeps it on Corner radius.
  const intended = design([
    group([
      ["Fonts", [advanced]],
      ["Buttons", [advanced]],
      ["Spacing", [field]],
      ["Corner radius", [advanced]],
    ]),
  ]);
  const [finding] = run(ran([app]), checksConfigFrom(), [intended]).candidates;
  expect(finding?.explanation).toContain(
    "Corner radius (section:nth-child(6)) does not",
  );
  expect(finding?.explanation).not.toContain("Spacing");

  // Both intended: no finding.
  const both = design([
    group([
      ["Fonts", [advanced]],
      ["Buttons", [advanced]],
      ["Spacing", []],
      ["Corner radius", []],
    ]),
  ]);
  expect(run(ran([app]), checksConfigFrom(), [both]).candidates).toEqual([]);

  // A design without the scan exempts nothing.
  expect(
    run(ran([app]), checksConfigFrom(), [design(undefined)]).candidates,
  ).toHaveLength(1);

  // A match pair wins over labels: the design's paired sibling is labelled differently.
  const paired = design(
    [
      group([
        ["Type", [advanced]],
        ["Controls", [advanced]],
        ["Gaps", []],
        ["Rounding", []],
      ]),
    ],
    [
      { app: "section:nth-child(5)", design: "section:nth-child(3)" },
      { app: "section:nth-child(6)", design: "section:nth-child(1)" },
    ],
  );
  const [pairedFinding] = run(ran([app]), checksConfigFrom(), [
    paired,
  ]).candidates;
  expect(pairedFinding?.verification.params).toMatchObject({
    actions: [{ missing: [{ label: "Corner radius" }] }],
  });
});

test("disabled is skipped; observations without the scan are unavailable", () => {
  expect(
    run(ran([settings(["Spacing"])]), config({ enabled: false })).coverage,
  ).toMatchObject({ status: "skipped" });
  expect(run({}).coverage).toMatchObject({ status: "unavailable" });
});

test("a reveal of the same page keeps the state's design exception", () => {
  const app = settings(["Spacing", "Corner radius"]);
  const both = design([
    group([
      ["Fonts", [advanced]],
      ["Buttons", [advanced]],
      ["Spacing", []],
      ["Corner radius", []],
    ]),
  ]);
  const tuple = (designs: LoadedDesign[]) => ({
    ...invariantTuple({
      ...invariantObservations(),
      ...ran([app]),
      probe: {
        status: "ran" as const,
        results: [
          {
            selector: "#menu",
            name: "Menu",
            effects: ["dom" as const],
            persistent: false,
            status: "completed" as const,
            revealed: {
              kind: "popup" as const,
              name: "Menu",
              trigger: "#menu",
              status: "observed" as const,
              observations: { ...invariantObservations(), ...ran([app]) },
            },
          },
        ],
      },
    }),
    ...(designs.length ? { designs } : {}),
  });
  const found = (designs: LoadedDesign[]) =>
    runDeterministicChecks([tuple(designs)]).candidates.filter(
      ({ candidate }) => candidate.rule === "idiom:sibling-affordance",
    );
  expect(found([both])).toEqual([]);
  // Without the design the page reports it once; the reveal does not repeat it.
  expect(found([])).toHaveLength(1);
});
