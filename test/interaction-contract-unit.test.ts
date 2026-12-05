import { expect, test } from "vitest";
import { compareInteractions } from "../src/interaction-contract/compare.js";
import {
  authorizationSections,
  parseContractRemoval,
  specNamesRemoval,
} from "../src/interaction-contract/parse.js";
import {
  contractRoles,
  type InteractionEntry,
  type InteractionInventory,
} from "../src/interaction-contract/schema.js";

const entry = (
  name: string,
  x = 10,
  role: InteractionEntry["role"] = "button",
): InteractionEntry => ({
  role,
  name,
  selector: `#${name}`,
  position: "body/0",
  rect: { x, y: 20, width: 80, height: 30 },
});
const inventory = (...entries: InteractionEntry[]): InteractionInventory => ({
  version: 1,
  status: "ran",
  entries,
});
const tuple = (
  interactionContract?: InteractionInventory,
  state = "review",
  colorScheme?: string,
) => ({ state, viewport: "desktop", colorScheme, interactionContract });
const compare = (
  before: InteractionInventory | undefined,
  after: InteractionInventory | undefined,
) =>
  compareInteractions({
    flow: "booking",
    before: [tuple(before)],
    after: [tuple(after)],
    legacyColorScheme: "light",
  });

test("membership precedes geometry, uses normalized sets, and isolates coordinates", () => {
  expect(
    compare(inventory(entry("Save draft")), inventory()).unjudgedStates,
  ).toEqual([{ flow: "booking", state: "review" }]);
  expect(
    compare(
      inventory(entry("Save draft"), entry("Save draft", 80)),
      inventory(entry(" SAVE  draft ", 500)),
    ).comparisons[0]?.removed,
  ).toEqual([]);
  const isolated = compareInteractions({
    flow: "booking",
    before: [
      tuple(inventory(entry("Save")), "other"),
      tuple(inventory(entry("Save")), "review", "dark"),
    ],
    after: [tuple(inventory())],
    legacyColorScheme: "light",
  });
  expect(isolated.comparisons[0]?.status).toBe("unavailable");
  expect(compare(inventory(), inventory()).unjudgedStates).toEqual([]);
  expect(compare(undefined, inventory()).comparisons[0]?.status).toBe(
    "unavailable",
  );
});

test("a coordinate the base never declared is all additions; a declared one without evidence stays unjudged", () => {
  const added = (beforeDeclared: ReadonlySet<string>) =>
    compareInteractions({
      flow: "booking",
      before: [tuple(inventory(entry("Keep")))],
      after: [
        tuple(inventory(entry("Keep"))),
        tuple(inventory(entry("Brand new")), "added"),
      ],
      legacyColorScheme: "light",
      beforeDeclared,
    });
  const fresh = added(new Set(["review\0desktop\0light"]));
  expect(fresh.unjudgedStates).toEqual([]);
  expect(fresh.comparisons[1]).toMatchObject({
    state: "added",
    status: "ran",
    added: [expect.objectContaining({ name: "Brand new" })],
  });
  // Declared at the base but missing from the record: lost evidence.
  expect(
    added(new Set(["review\0desktop\0light", "added\0desktop\0light"]))
      .unjudgedStates,
  ).toEqual([{ flow: "booking", state: "added" }]);
});

test("only unique same-role positional matches rename; additions and role changes remain explicit", () => {
  const renamed = compare(
    inventory(entry("Save draft")),
    inventory(entry("Store draft", 11)),
  );
  expect(renamed.comparisons[0]?.renamed).toHaveLength(1);
  expect(renamed.unjudgedStates).toEqual([]);
  expect(
    compare(inventory(entry("Save")), inventory(entry("Store", 12)))
      .comparisons[0]?.removed,
  ).toHaveLength(1);
  expect(
    compare(inventory(entry("Save")), inventory(entry("Store"), entry("Other")))
      .comparisons[0]?.renamed,
  ).toEqual([]);
  expect(
    compare(inventory(entry("Save")), inventory(entry("Save", 10, "link")))
      .comparisons[0],
  ).toMatchObject({
    removed: [{ authorized: false }],
    renamed: [],
    added: [{ role: "link" }],
  });
  expect(
    compare(
      inventory(entry("Keep"), entry("Remove", 60)),
      inventory(entry("Keep", 60)),
    ).comparisons[0]?.removed[0]?.entry.name,
  ).toBe("Remove");
  expect(
    compare(inventory(), inventory(entry("Added"))).unjudgedStates,
  ).toEqual([]);
});

test("A/B confirmation compares membership rather than incidental text or layout", () => {
  const check = (confirmation: InteractionInventory) =>
    compareInteractions({
      flow: "booking",
      before: [tuple(inventory(entry("Save")))],
      after: [tuple(inventory(entry("Save")))],
      confirmation: [tuple(confirmation)],
      legacyColorScheme: "light",
    });
  expect(check(inventory(entry("Save", 500))).unjudgedStates).toEqual([]);
  expect(check(inventory()).comparisons[0]?.reason).toContain("disagree");
});

test("only acceptance and out-of-scope prose authorize complete accessible names", () => {
  const prose = authorizationSections(
    "# Save draft\n## Problem\nSave draft\n## Acceptance criteria\n- Remove **Save draft**.\n### Nested\nAlso Archive\n```idiom:finding\nHidden name\n```\n## Evidence\nEvidence name\n## Out of scope\nOther action\n",
  );
  for (const name of ["save   DRAFT", "Archive", "Other action"])
    expect(specNamesRemoval(prose, name)).toBe(true);
  for (const name of [
    "Hidden name",
    "Evidence name",
    "Save draft later",
    "ave draft",
  ])
    expect(specNamesRemoval(prose, name)).toBe(false);
  expect(
    specNamesRemoval(
      authorizationSections("## Problem\nSave draft\n"),
      "Save draft",
    ),
  ).toBe(false);
  expect(
    specNamesRemoval(
      authorizationSections("## Acceptance criteria\nSave\n"),
      "Save draft",
    ),
  ).toBe(false);
});

test("all supported controls and landmarks require a complete role/name pair", () => {
  expect(
    specNamesRemoval(
      authorizationSections(
        "## Acceptance criteria\n> ```idiom:finding\n> Save draft\n> ```\n",
      ),
      "Save draft",
    ),
  ).toBe(false);
  for (const role of contractRoles)
    expect(parseContractRemoval(`${role} Save draft`)).toEqual({
      role,
      name: "Save draft",
    });
  for (const value of [
    "button",
    "button   ",
    "heading Save draft",
    "Save draft",
  ])
    expect(() => parseContractRemoval(value)).toThrow();
});
