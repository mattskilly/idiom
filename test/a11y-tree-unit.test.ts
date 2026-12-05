import { expect, test } from "vitest";
import { attachA11yTreeBase } from "../src/baseline/a11y-tree.js";
import {
  a11yTreeCandidates,
  a11yTreeChangeCheck,
  compareA11yTrees,
} from "../src/checks/a11y-tree-change.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type {
  A11yTreeBase,
  A11yTreeNode,
  A11yTreeObservation,
} from "../src/checks/types.js";
import { checksConfigSchema } from "../src/schemas/project.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";

const node = (
  role: string,
  name: string,
  extra: Partial<A11yTreeNode> = {},
): A11yTreeNode => ({
  role,
  name,
  landmark: "main",
  selector: `main > ${role}`,
  ...extra,
});
const main = node("main", "", { landmark: "", selector: "main" });
const tree = (
  nodes: A11yTreeNode[],
  truncated = false,
): A11yTreeObservation => ({ version: 1, nodes, truncated });
const kinds = (before: A11yTreeNode[], after: A11yTreeNode[]) =>
  compareA11yTrees(tree(before), tree(after)).map(
    (change) => `${change.kind}:${change.severity}`,
  );

test("a lost or icon-only name is major and names before and after", () => {
  const before = [main, node("button", "Save")];
  for (const after of [
    node("button", ""),
    node("button", "✕", { iconOnly: true }),
  ]) {
    const changes = compareA11yTrees(tree(before), tree([main, after]));
    expect(changes.map((c) => `${c.kind}:${c.severity}`)).toEqual([
      "name-lost:major",
    ]);
    const [candidate] = a11yTreeCandidates(changes);
    expect(candidate?.explanation).toContain(
      `button "Save" → button ${JSON.stringify(after.name)} in main`,
    );
  }
});

test("heading level changes are minor; copy changes and renames are not reported", () => {
  expect(
    kinds(
      [main, node("heading", "Billing", { level: 1 })],
      [main, node("heading", "Billing", { level: 2 })],
    ),
  ).toEqual(["heading-level:minor"]);
  expect(
    kinds(
      [main, node("button", "Save")],
      [main, node("button", "Save changes")],
    ),
  ).toEqual([]);
  const region = (name: string) =>
    node("region", name, { landmark: "main", selector: "main > section" });
  expect(
    kinds(
      [
        main,
        region("Billing"),
        node("button", "Pay", { landmark: 'main > region "Billing"' }),
      ],
      [
        main,
        region("Payments"),
        node("button", "Pay", { landmark: 'main > region "Payments"' }),
      ],
    ),
  ).toEqual([]);
});

test("removed dialogs and landmarks are major; their moved children are not reported", () => {
  const dialog = node("dialog", "Delete project", { landmark: "" });
  const confirm = node("button", "Delete", {
    landmark: 'dialog "Delete project"',
  });
  expect(kinds([main, dialog, confirm], [main])).toEqual([
    "dialog-removed:major",
  ]);
  expect(
    kinds(
      [main, node("button", "Save")],
      [node("button", "Save", { landmark: "" })],
    ),
  ).toEqual(["landmark-removed:major"]);
  // A truncated tree proves nothing about absence.
  expect(compareA11yTrees(tree([main, dialog]), tree([main], true))).toEqual(
    [],
  );
});

test("label loss is minor, a field emptied of its name is major, a changed role is minor", () => {
  const email = (labelled: boolean) => node("textbox", "Email", { labelled });
  expect(kinds([main, email(true)], [main, email(false)])).toEqual([
    "label-lost:minor",
  ]);
  expect(
    kinds(
      [main, email(true)],
      [main, node("textbox", "", { labelled: false })],
    ),
  ).toEqual(["name-lost:major"]);
  expect(
    kinds(
      [main, node("button", "Save")],
      [
        main,
        node("generic", "Save", { clickable: true, selector: "main > div" }),
      ],
    ),
  ).toEqual(["role-changed:minor"]);
});

test("ignore pairs drop matching nodes; duplicate fingerprints are numbered and stable", () => {
  expect(
    compareA11yTrees(
      tree([main, node("button", "Save")]),
      tree([main, node("button", "")]),
      [{ role: "button", name: "save" }],
    ),
  ).toEqual([]);
  const before = tree([
    main,
    node("button", "Save", { selector: "#a" }),
    node("button", "Save", { selector: "#b" }),
  ]);
  const after = tree([
    main,
    node("button", "", { selector: "#a" }),
    node("button", "", { selector: "#b" }),
  ]);
  const hints = () =>
    a11yTreeCandidates(compareA11yTrees(before, after)).map(
      (c) => c.fingerprintHint,
    );
  expect(hints()).toEqual([
    "a11y-tree-change:name-lost:button:Save:main",
    "a11y-tree-change:name-lost:button:Save:main#1",
  ]);
  expect(hints()).toEqual(hints());
});

const run = (
  after: A11yTreeObservation | undefined,
  base: A11yTreeBase | undefined,
  settings: object = {},
) =>
  a11yTreeChangeCheck.run({
    tuple: {
      ...invariantTuple({
        ...invariantObservations(),
        ...(after === undefined ? {} : { a11yTree: after }),
      }),
      a11yTreeBase: base,
    },
    tuples: [],
    narrowViewport: false,
    config: checksConfigFrom(checksConfigSchema.parse(settings)),
  });

test("coverage says why nothing was compared", () => {
  const after = tree([main, node("button", "")]);
  const none = run(after, undefined);
  expect(none.candidates).toEqual([]);
  expect(none.coverage).toMatchObject({
    status: "skipped",
    reason: expect.stringMatching(/no baseline/),
  });
  expect(run(after, { reason: "why not" }).coverage).toMatchObject({
    status: "skipped",
    reason: "why not",
  });
  expect(run(undefined, { tree: after }).coverage.status).toBe("unavailable");
  expect(
    run(after, { tree: after }, { a11yTree: { enabled: false } }).coverage
      .status,
  ).toBe("skipped");
  const found = run(after, { tree: tree([main, node("button", "Save")]) });
  expect(found.candidates).toMatchObject([
    { rule: "idiom:a11y-tree-change", severity: "major" },
  ]);

  const tuple = invariantTuple(invariantObservations());
  attachA11yTreeBase([tuple], { trees: new Map() });
  expect(tuple.a11yTreeBase).toEqual({
    reason: "the baseline has no record of this state",
  });
});
