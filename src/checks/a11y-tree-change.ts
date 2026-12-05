import { ran, unavailable, v2Observations, verify } from "./shared.js";
import type {
  A11yTreeIgnore,
  A11yTreeNode,
  A11yTreeObservation,
  CheckResult,
  DeterministicCheck,
  FindingCandidate,
} from "./types.js";

const RULE = "idiom:a11y-tree-change";

export type A11yTreeChangeKind =
  | "name-lost"
  | "landmark-removed"
  | "dialog-removed"
  | "heading-level"
  | "label-lost"
  | "role-changed";

export type A11yTreeChange = {
  kind: A11yTreeChangeKind;
  severity: "major" | "minor";
  before: A11yTreeNode;
  /** Absent for a removal. */
  after?: A11yTreeNode | undefined;
};

const interactiveRoles = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
]);
const fieldRoles = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
]);
const landmarkRoles = [
  "banner",
  "main",
  "navigation",
  "contentinfo",
  "complementary",
  "region",
  "form",
  "search",
];
const dialogRoles = ["dialog", "alertdialog"];

const interactive = (node: A11yTreeNode) =>
  interactiveRoles.has(node.role) || node.clickable === true;
const wordName = (node: A11yTreeNode) =>
  node.name !== "" && node.iconOnly !== true;

const severityOf: Record<A11yTreeChangeKind, "major" | "minor"> = {
  "name-lost": "major",
  "landmark-removed": "major",
  "dialog-removed": "major",
  "heading-level": "minor",
  "label-lost": "minor",
  "role-changed": "minor",
};

type Indexed = { node: A11yTreeNode; index: number };

/** Pair remaining before and after nodes that share `key`, in document order. */
function pairBy(
  before: Indexed[],
  after: Indexed[],
  key: (node: A11yTreeNode) => string | undefined,
  accept: (b: A11yTreeNode, a: A11yTreeNode) => boolean = () => true,
): Array<[Indexed, Indexed]> {
  const queues = new Map<string, Indexed[]>();
  for (const entry of after) {
    const k = key(entry.node);
    if (k === undefined) continue;
    const queue = queues.get(k) ?? [];
    queue.push(entry);
    queues.set(k, queue);
  }
  const pairs: Array<[Indexed, Indexed]> = [];
  for (const entry of before) {
    const k = key(entry.node);
    if (k === undefined) continue;
    const queue = queues.get(k);
    if (!queue) continue;
    const at = queue.findIndex((candidate) =>
      accept(entry.node, candidate.node),
    );
    if (at < 0) continue;
    const [partner] = queue.splice(at, 1);
    if (partner) pairs.push([entry, partner]);
  }
  return pairs;
}

function ignored(
  node: A11yTreeNode,
  pairs: readonly { role: string; name?: string | undefined }[],
): boolean {
  return pairs.some(
    (pair) =>
      pair.role === node.role &&
      (pair.name === undefined ||
        pair.name.toLowerCase() === node.name.toLowerCase()),
  );
}

/**
 * The structural changes from `before` to `after` worth reporting: lost
 * names, removed landmarks and dialogs (major); heading level changes, lost
 * labels and changed roles (minor). Renames on a non-empty name are copy
 * changes and never reported.
 */
export function compareA11yTrees(
  beforeTree: A11yTreeObservation,
  afterTree: A11yTreeObservation,
  ignorePairs: readonly { role: string; name?: string | undefined }[] = [],
): A11yTreeChange[] {
  const before: Indexed[] = beforeTree.nodes
    .map((node, index) => ({ node, index }))
    .filter(({ node }) => !ignored(node, ignorePairs));
  const after: Indexed[] = afterTree.nodes
    .map((node, index) => ({ node, index }))
    .filter(({ node }) => !ignored(node, ignorePairs));
  const changes: Array<A11yTreeChange & { order: number }> = [];
  const add = (
    kind: A11yTreeChangeKind,
    b: Indexed,
    a: A11yTreeNode | undefined,
  ) =>
    changes.push({
      kind,
      severity: severityOf[kind],
      before: b.node,
      ...(a === undefined ? {} : { after: a }),
      order: b.index,
    });
  const pairedBefore = new Set<number>();
  const pairedAfter = new Set<number>();
  const matched = new Set<number>();
  const take = (pairs: Array<[Indexed, Indexed]>) => {
    for (const [b, a] of pairs) {
      pairedBefore.add(b.index);
      pairedAfter.add(a.index);
    }
    return pairs;
  };
  const restBefore = () => before.filter((e) => !pairedBefore.has(e.index));
  const restAfter = () => after.filter((e) => !pairedAfter.has(e.index));

  // P1 and P2: the same node, in the same landmark or moved to another.
  const same = [
    ...take(
      pairBy(
        before,
        after,
        (n) => `${n.role}\u0000${n.name}\u0000${n.landmark}`,
      ),
    ),
    ...take(
      pairBy(restBefore(), restAfter(), (n) => `${n.role}\u0000${n.name}`),
    ),
  ];
  for (const [b, a] of same) {
    matched.add(b.index);
    if (b.node.role === "heading" && b.node.level !== a.node.level)
      add("heading-level", b, a.node);
    else if (
      fieldRoles.has(b.node.role) &&
      b.node.labelled === true &&
      a.node.labelled === false
    )
      add("label-lost", b, a.node);
  }

  // P3: a named control that kept its name and place but changed role.
  for (const [b, a] of take(
    pairBy(
      restBefore().filter((e) => interactive(e.node) && wordName(e.node)),
      restAfter(),
      (n) => `${n.name}\u0000${n.landmark}`,
      (bn, an) => bn.role !== an.role,
    ),
  ))
    add("role-changed", b, a.node);

  // P4: the same slot, by selector and then by role within the landmark.
  const bySelector = take(pairBy(restBefore(), restAfter(), (n) => n.selector));
  const byRole = take(
    pairBy(restBefore(), restAfter(), (n) => `${n.role}\u0000${n.landmark}`),
  );
  for (const [b, a] of [...bySelector, ...byRole]) {
    const fromSelector = bySelector.some(([x]) => x === b);
    if (
      interactive(b.node) &&
      wordName(b.node) &&
      (a.node.name === "" || a.node.iconOnly === true)
    )
      add("name-lost", b, a.node);
    else if (
      fieldRoles.has(b.node.role) &&
      b.node.role === a.node.role &&
      b.node.labelled === true &&
      a.node.labelled !== true
    )
      add("label-lost", b, a.node);
    else if (fromSelector && b.node.role !== a.node.role && interactive(b.node))
      add("role-changed", b, a.node);
  }

  // P5: fewer landmarks or dialogs of a role than before. Counting per role
  // keeps renames out; a truncated tree proves nothing about absence.
  if (!beforeTree.truncated && !afterTree.truncated)
    for (const role of [...landmarkRoles, ...dialogRoles]) {
      const deficit =
        before.filter((e) => e.node.role === role).length -
        after.filter((e) => e.node.role === role).length;
      if (deficit <= 0) continue;
      const removed = before
        .filter((e) => e.node.role === role && !matched.has(e.index))
        .slice(0, deficit);
      for (const b of removed)
        add(
          dialogRoles.includes(role) ? "dialog-removed" : "landmark-removed",
          b,
          undefined,
        );
    }

  return changes
    .sort((x, y) => x.order - y.order)
    .map(({ order: _order, ...change }) => change);
}

/** `button "Save"`, `heading "Billing" h1`, `textbox "Email" (no label)`. */
export function describeA11yNode(node: A11yTreeNode): string {
  const level = node.role === "heading" && node.level ? ` h${node.level}` : "";
  const label =
    fieldRoles.has(node.role) && node.labelled === false ? " (no label)" : "";
  return `${node.role} ${JSON.stringify(node.name)}${level}${label}`;
}

const consequence: Record<A11yTreeChangeKind, string> = {
  "name-lost":
    "the control lost its accessible name, so screen readers announce it without saying what it does",
  "landmark-removed":
    "the landmark is gone, so screen-reader users lose it as a way to jump to this part of the page",
  "dialog-removed":
    "the dialog role is gone, so assistive technology no longer announces it as a dialog or keeps focus in it",
  "heading-level":
    "the heading level changed, which reshapes the outline screen-reader users navigate by",
  "label-lost":
    "the field lost its associated label, so its name now comes from a placeholder or nothing",
  "role-changed":
    "the control changed role, so assistive technology announces it differently and it may lose keyboard behaviour",
};

function acceptanceFor(change: A11yTreeChange, where: string): string {
  const { before } = change;
  const name = JSON.stringify(before.name);
  switch (change.kind) {
    case "name-lost":
      return `${describeA11yNode(before)} in ${where} has an accessible name again (visible text, aria-label or aria-labelledby).`;
    case "landmark-removed":
      return `The ${before.role} landmark${before.name ? ` ${name}` : ""} is present again, or its removal is intended.`;
    case "dialog-removed":
      return `The ${before.role}${before.name ? ` ${name}` : ""} keeps role="${before.role}".`;
    case "heading-level":
      return `The heading ${name} is an h${before.level ?? "?"} again, or the outline change is intended.`;
    case "label-lost":
      return `The ${before.role} ${name} in ${where} has an associated label again (label, aria-label or aria-labelledby).`;
    case "role-changed":
      return `${describeA11yNode(before)} in ${where} keeps its ${before.role} role (a native element or the matching role).`;
  }
}

/** Finding candidates for `changes`, with stable fingerprints per change. */
export function a11yTreeCandidates(
  changes: readonly A11yTreeChange[],
): FindingCandidate[] {
  const seen = new Map<string, number>();
  return changes.map((change) => {
    const { before, after } = change;
    const where = before.landmark || "the page";
    const key = `a11y-tree-change:${change.kind}:${before.role}:${before.name}:${before.landmark}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    const selector = after?.selector ?? before.selector;
    return {
      category: "a11y-tree-change",
      severity: change.severity,
      rule: RULE,
      selectorHint: selector,
      fingerprintHint: n === 0 ? key : `${key}#${n}`,
      explanation: `${describeA11yNode(before)} → ${after === undefined ? "none" : describeA11yNode(after)} in ${where}: ${consequence[change.kind]}.`,
      acceptance: [acceptanceFor(change, where)],
      verification: verify("a11y-tree-change", {
        change: change.kind,
        before,
        after: after ?? null,
        selector,
      }),
    };
  });
}

const ignorePairs = (ignore: readonly A11yTreeIgnore[] | undefined) =>
  (ignore ?? []).filter(
    (entry): entry is { role: string; name?: string | undefined } =>
      typeof entry !== "string",
  );

/** A state's accessibility tree against the comparison record's tree for it. */
export const a11yTreeChangeCheck: DeterministicCheck = {
  id: "a11y-tree-change",
  run({ tuple, config }): CheckResult {
    if (config.a11yTree?.enabled === false)
      return {
        coverage: {
          check: this.id,
          status: "skipped",
          reason: "checks.a11yTree.enabled is false",
        },
        candidates: [],
      };
    const tree = v2Observations(tuple)?.a11yTree;
    if (tree === undefined)
      return unavailable(
        this.id,
        "observations predate the accessibility-tree capture (recapture)",
      );
    const base = tuple.a11yTreeBase;
    if (base === undefined || "reason" in base)
      return {
        coverage: {
          check: this.id,
          status: "skipped",
          reason:
            base?.reason ??
            "no baseline to compare with: accessibility-tree changes are judged by check against a recorded baseline or the build's base",
        },
        candidates: [],
      };
    return ran(
      this.id,
      a11yTreeCandidates(
        compareA11yTrees(base.tree, tree, ignorePairs(config.a11yTree?.ignore)),
      ),
    );
  },
};
