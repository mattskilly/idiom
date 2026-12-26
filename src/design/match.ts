import { createHash } from "node:crypto";
import { isVisuallyHidden } from "../checks/shared.js";
import type {
  ObservationArtifactV2,
  ObservedElementV2,
} from "../checks/types.js";
import type { DesignMatches, DesignPair, MatchMethod } from "./types.js";

export const normalizeText = (text: string) => text.replace(/\s+/g, " ").trim();
/** Text as a reader compares it when capitals and spacing don't count. */
export const foldText = (text: string) => normalizeText(text).toLowerCase();
export function contentElements(
  observation: ObservationArtifactV2,
): ObservedElementV2[] {
  return observation.elements.filter(
    (e) =>
      e.visible &&
      !isVisuallyHidden(e) &&
      e.rect.width > 0 &&
      e.rect.height > 0 &&
      e.styles.display !== "none" &&
      e.styles.visibility !== "hidden" &&
      Number(e.styles.opacity) !== 0 &&
      ![
        "head",
        "script",
        "style",
        "link",
        "meta",
        "title",
        "noscript",
      ].includes(e.tag),
  );
}
export function isAncestor(
  element: ObservedElementV2,
  candidate: ObservedElementV2,
): boolean {
  return (
    element.ancestorSelectors.includes(candidate.selector) ||
    element.structuralPath.startsWith(`${candidate.structuralPath}/`)
  );
}
export function parentOf(
  element: ObservedElementV2,
  elements: ObservedElementV2[],
): ObservedElementV2 | undefined {
  // ancestorSelectors is nearest-first in current observations; prefer the deepest
  // observed ancestor so historical ordering is harmless.
  const ancestors = elements.filter((e) => isAncestor(element, e));
  return ancestors.sort(
    (a, b) =>
      b.structuralPath.split("/").length - a.structuralPath.split("/").length,
  )[0];
}
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 24);
export const isFigma = (e: ObservedElementV2) =>
  e.attributes["data-idiom-source"] === "figma";
const FIGMA_ID = /^I?\d+:\d+(?:;\d+:\d+)*$/;
/** A Figma element is keyed by its Figma node id, anything else by data-node-id. */
export const nodeKey = (e: ObservedElementV2) =>
  isFigma(e) ? e.attributes["data-figma-id"] : e.signals?.nodeId;
/**
 * A Figma id is a positive match key only: an app's own `data-node-id`
 * vocabulary (`card`, `main`) never blocks a Figma element, while an app id
 * shaped like a Figma id pins to that node.
 */
function nodeConflict(x: ObservedElementV2, y: ObservedElementV2): boolean {
  const fx = isFigma(x),
    fy = isFigma(y);
  if (!fx && !fy)
    return Boolean(
      x.signals?.nodeId &&
        y.signals?.nodeId &&
        x.signals.nodeId !== y.signals.nodeId,
    );
  if (fx && fy) {
    const a = nodeKey(x),
      b = nodeKey(y);
    return Boolean(a && b && a !== b);
  }
  const [f, o] = fx ? [x, y] : [y, x];
  const id = o.signals?.nodeId;
  return Boolean(
    id && FIGMA_ID.test(id) && id !== f.attributes["data-figma-id"],
  );
}
const kindOf = (e: ObservedElementV2) =>
  e.signals?.role ||
  (["img", "svg", "canvas", "video"].includes(e.tag) ? "graphic" : e.tag);
/** Widget roles: an element carrying one is a control even when not focusable. */
export const controlRoles = new Set([
  "button",
  "link",
  "radio",
  "checkbox",
  "tab",
  "switch",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
  "textbox",
  "combobox",
  "slider",
  "spinbutton",
  "searchbox",
]);
/** Interactive, or a widget role (a roving-tabindex radio is `tabindex="-1"`). */
export const isControl = (e: ObservedElementV2) =>
  e.interactive || controlRoles.has(e.signals?.role ?? "");
/** The primary action as designed or built: an empty form often disables it. */
export const isPrimary = (e: ObservedElementV2) =>
  Boolean(e.signals?.paint?.primaryAction || e.signals?.disabledPrimary);
const controlName = (e: ObservedElementV2) =>
  normalizeText(e.signals?.name ?? "") || normalizeText(e.directText);
function compatible(a: ObservedElementV2, d: ObservedElementV2): boolean {
  if (nodeConflict(a, d)) return false;
  const an = a.attributes["data-idiom-name"],
    dn = d.attributes["data-idiom-name"];
  if (an && dn && an !== dn) return false;
  // Figma layers have no DOM kinds; only an inferred interactive role binds.
  const figma = isFigma(a) ? a : isFigma(d) ? d : undefined;
  if (figma) {
    const other = figma === a ? d : a;
    return !figma.interactive || other.interactive;
  }
  // Two controls with the same name are the same control built as a
  // different component; design-drift reports the variant.
  const name = isControl(a) && isControl(d) ? controlName(a) : "";
  if (name && foldText(name) === foldText(controlName(d))) return true;
  if (a.interactive !== d.interactive) return false;
  return kindOf(a) === kindOf(d) || (a.tag === d.tag && !a.interactive);
}
/** A form field is named by its label, so a box with that text draws the label. */
const isField = (e: ObservedElementV2) =>
  ["input", "select", "textarea"].includes(e.tag) &&
  e.signals?.role !== "button";
const ownsText = (e: ObservedElementV2) => normalizeText(e.directText) !== "";
/**
 * Only a `div` or `span` without a role states nothing: a `p`, `li` or `label`
 * says it is text, an item or a label, so it is never an unstated control.
 */
const boxLike = (e: ObservedElementV2) =>
  ["div", "span"].includes(e.tag) &&
  !e.signals?.role &&
  !isControl(e) &&
  !isFigma(e);
/**
 * A flat board draws a control as a plain box, with its text directly in it or
 * in one label inside it.
 */
export function flatControlPair(
  a: ObservedElementV2,
  d: ObservedElementV2,
): boolean {
  if (isFigma(a) || isFigma(d) || nodeConflict(a, d)) return false;
  const an = a.attributes["data-idiom-name"],
    dn = d.attributes["data-idiom-name"];
  if (an && dn && an !== dn) return false;
  if (!boxLike(d)) return false;
  const name = controlName(d);
  return (
    Boolean(name) && isControl(a) && !isField(a) && name === controlName(a)
  );
}

export type Tree = {
  elements: ObservedElementV2[];
  bySelector: Map<string, ObservedElementV2>;
  order: Map<string, number>;
  parent: Map<string, ObservedElementV2 | undefined>;
  children: Map<string | undefined, ObservedElementV2[]>;
  /** Children before parents: decreasing tree depth. */
  bottomUp: ObservedElementV2[];
  /** Depth-first entry/exit times give constant-time ancestry. */
  enter: Map<string, number>;
  exit: Map<string, number>;
};
export function tree(elements: ObservedElementV2[]): Tree {
  const bySelector = new Map<string, ObservedElementV2>(),
    byPath = new Map<string, ObservedElementV2>(),
    order = new Map<string, number>(),
    segments = new Map<ObservedElementV2, number>();
  for (const [i, e] of elements.entries()) {
    if (!bySelector.has(e.selector)) bySelector.set(e.selector, e);
    if (!byPath.has(e.structuralPath)) byPath.set(e.structuralPath, e);
    order.set(e.selector, i);
    segments.set(e, e.structuralPath.split("/").length);
  }
  const parent = new Map<string, ObservedElementV2 | undefined>(),
    children = new Map<string | undefined, ObservedElementV2[]>();
  for (const e of elements) {
    // Same choice as parentOf: the deepest observed ancestor, first in order on ties.
    const candidates = new Set<ObservedElementV2>();
    for (const selector of e.ancestorSelectors) {
      const c = bySelector.get(selector);
      if (c && c !== e) candidates.add(c);
    }
    let prefix = "";
    for (const part of e.structuralPath.split("/").slice(0, -1)) {
      prefix = prefix ? `${prefix}/${part}` : part;
      const c = byPath.get(prefix);
      if (c && c !== e) candidates.add(c);
    }
    let best: ObservedElementV2 | undefined;
    for (const c of candidates) {
      const cs = segments.get(c) ?? 0,
        bs = best ? (segments.get(best) ?? 0) : -1;
      if (
        cs > bs ||
        (best &&
          cs === bs &&
          (order.get(c.selector) ?? 0) < (order.get(best.selector) ?? 0))
      )
        best = c;
    }
    parent.set(e.selector, best);
    const list = children.get(best?.selector);
    if (list) list.push(e);
    else children.set(best?.selector, [e]);
  }
  const enter = new Map<string, number>(),
    exit = new Map<string, number>(),
    depth = new Map<ObservedElementV2, number>();
  let clock = 0;
  const stack: Array<[ObservedElementV2, number, boolean]> = (
    children.get(undefined) ?? []
  )
    .map((e): [ObservedElementV2, number, boolean] => [e, 0, false])
    .reverse();
  while (stack.length) {
    const [e, level, done] = stack.pop() as [
      ObservedElementV2,
      number,
      boolean,
    ];
    if (done) {
      exit.set(e.selector, clock++);
      continue;
    }
    if (enter.has(e.selector)) continue;
    enter.set(e.selector, clock++);
    depth.set(e, level);
    stack.push([e, level, true]);
    const kids = children.get(e.selector) ?? [];
    for (let i = kids.length - 1; i >= 0; i--) {
      const kid = kids[i];
      if (kid) stack.push([kid, level + 1, false]);
    }
  }
  const bottomUp = [...elements].sort(
    (x, y) => (depth.get(y) ?? 0) - (depth.get(x) ?? 0),
  );
  return {
    elements,
    bySelector,
    order,
    parent,
    children,
    bottomUp,
    enter,
    exit,
  };
}
/** Strict ancestry within one observed tree. */
const within = (t: Tree, element: string, ancestor: string) => {
  const ei = t.enter.get(element),
    ai = t.enter.get(ancestor),
    eo = t.exit.get(element),
    ao = t.exit.get(ancestor);
  return (
    ei !== undefined &&
    ai !== undefined &&
    eo !== undefined &&
    ao !== undefined &&
    ai < ei &&
    eo < ao
  );
};
function* subtree(t: Tree, root: ObservedElementV2) {
  const stack = [...(t.children.get(root.selector) ?? [])];
  while (stack.length) {
    const e = stack.pop() as ObservedElementV2;
    yield e;
    stack.push(...(t.children.get(e.selector) ?? []));
  }
}

const tierMethods = [
  "data-node-id",
  "data-idiom-name",
  "role-name",
  "text",
  "role-name-fold",
  "text-fold",
] as const;
type TierMethod = (typeof tierMethods)[number];
/** Folded tiers only order the search; a pair records the evidence it met on. */
const recorded: Record<TierMethod, MatchMethod> = {
  "data-node-id": "data-node-id",
  "data-idiom-name": "data-idiom-name",
  "role-name": "role-name",
  text: "text",
  "role-name-fold": "role-name",
  "text-fold": "text",
};
const keyFor = (
  e: ObservedElementV2,
  method: TierMethod,
  figmaDesign: boolean,
): string => {
  if (method === "data-node-id") return nodeKey(e) ?? "";
  if (method === "data-idiom-name")
    return (
      (isFigma(e)
        ? e.attributes["data-figma-name"]
        : e.attributes["data-idiom-name"]) ?? ""
    );
  // A Figma layer has no accessible role, so names meet without one.
  if (method === "role-name")
    return figmaDesign
      ? normalizeText(e.signals?.name ?? "").toLowerCase()
      : e.signals?.role && normalizeText(e.signals.name)
        ? `${e.signals.role}\0${normalizeText(e.signals.name)}`
        : "";
  // Figma names are already folded above; its text keeps matching exactly.
  if (method === "role-name-fold")
    return !figmaDesign && e.signals?.role && normalizeText(e.signals.name)
      ? `${e.signals.role}\0${foldText(e.signals.name)}`
      : "";
  if (method === "text-fold") return figmaDesign ? "" : foldText(e.directText);
  return normalizeText(e.directText);
};
/** Unmatched elements grouped by tier key, kept current as pairs land. */
type KeyIndex = {
  key: Map<string, string>;
  members: Map<string, ObservedElementV2[]>;
  left: Map<string, number>;
};
const keyIndex = (
  t: Tree,
  method: TierMethod,
  figmaDesign: boolean,
): KeyIndex => {
  const index: KeyIndex = {
    key: new Map(),
    members: new Map(),
    left: new Map(),
  };
  for (const e of t.elements) {
    const k = keyFor(e, method, figmaDesign);
    if (!k) continue;
    index.key.set(e.selector, k);
    const list = index.members.get(k);
    if (list) list.push(e);
    else index.members.set(k, [e]);
    index.left.set(k, (index.left.get(k) ?? 0) + 1);
  }
  return index;
};

/**
 * Strong tiers finish before weaker tiers; containers are then anchored by the
 * matched content they hold, and positional fallback aligns between anchors.
 */
export function matchElements(
  design: ObservationArtifactV2,
  app: ObservationArtifactV2,
): DesignMatches {
  const D = tree(contentElements(design)),
    A = tree(contentElements(app));
  const ds = D.elements,
    as = A.elements;
  const pairs: DesignPair[] = [];
  const byDesign = new Map<string, DesignPair>(),
    byApp = new Map<string, DesignPair>(),
    rank = new Map<DesignPair, number>();
  // Work queues: a tier rescans a scope only after its unmatched children
  // change, the global scope only reconsiders keys whose counts moved, and
  // positional fallback reruns a parent only after something near it matched.
  const scopeDirty = new Map(
      tierMethods.map((m) => [m, new Set<DesignPair>()]),
    ),
    globalDirty = new Map(tierMethods.map((m) => [m, new Set<string>()])),
    fallbackDirty = new Set<DesignPair>();
  const figmaDesign = ds.some(isFigma);
  const dIndex = new Map(
      tierMethods.map((m) => [m, keyIndex(D, m, figmaDesign)]),
    ),
    aIndex = new Map(tierMethods.map((m) => [m, keyIndex(A, m, figmaDesign)]));
  for (const m of tierMethods)
    for (const k of dIndex.get(m)?.members.keys() ?? [])
      globalDirty.get(m)?.add(k);
  const count = (key: (e: ObservedElementV2) => string | undefined) => {
    const counts = new Map<string, number>();
    for (const e of ds) {
      const k = key(e);
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return counts;
  };
  const nodeIds = count(nodeKey),
    names = count((e) => e.attributes["data-idiom-name"]),
    paths = count((e) => e.structuralPath);
  const add = (
    d: ObservedElementV2,
    a: ObservedElementV2,
    method: MatchMethod,
  ) => {
    const nodeId = nodeKey(d),
      name = d.attributes["data-idiom-name"];
    const idKey = nodeId
      ? `node:${nodeId}`
      : name
        ? `name:${name}`
        : d.structuralPath;
    const unique =
      (nodeId
        ? nodeIds.get(nodeId)
        : name
          ? names.get(name)
          : paths.get(d.structuralPath)) === 1;
    const pair: DesignPair = {
      id: hash(unique ? idKey : `${idKey}\0${d.structuralPath}`),
      design: d.selector,
      app: a.selector,
      method,
      parent: null,
    };
    rank.set(pair, pairs.length);
    pairs.push(pair);
    byDesign.set(d.selector, pair);
    byApp.set(a.selector, pair);
    for (const m of tierMethods) {
      scopeDirty.get(m)?.add(pair);
      for (const [index, e] of [
        [dIndex.get(m), d],
        [aIndex.get(m), a],
      ] as const) {
        const k = index?.key.get(e.selector);
        if (!index || !k) continue;
        index.left.set(k, (index.left.get(k) ?? 1) - 1);
        globalDirty.get(m)?.add(k);
      }
    }
    fallbackDirty.add(pair);
    for (const [t, e, index] of [
      [D, d, byDesign],
      [A, a, byApp],
    ] as const) {
      // Positional fallback sees through at most three wrapper levels.
      let p = t.parent.get(e.selector);
      for (let level = 0; p && level < 4; level++) {
        const owner = index.get(p.selector);
        if (owner) {
          if (level === 0)
            for (const m of tierMethods) scopeDirty.get(m)?.add(owner);
          fallbackDirty.add(owner);
        }
        p = t.parent.get(p.selector);
      }
    }
  };
  const dh = ds.find((e) => e.tag === "html"),
    ah = as.find((e) => e.tag === "html");
  if (dh && ah) add(dh, ah, "root");
  const dr = ds.find((e) => e.tag === "body") ?? ds[0];
  const ar = as.find((e) => e.tag === "body") ?? as[0];
  if (
    dr &&
    ar &&
    dr.tag === ar.tag &&
    !byDesign.has(dr.selector) &&
    !byApp.has(ar.selector)
  )
    add(dr, ar, "root");

  const eligible = (
    d: ObservedElementV2,
    a: ObservedElementV2,
    method: TierMethod,
  ) =>
    !(method === "data-idiom-name" && nodeConflict(d, a)) &&
    (method === "data-node-id" ||
      method === "data-idiom-name" ||
      compatible(a, d));
  const scanScope = (scope: DesignPair, method: TierMethod) => {
    const groups = (
      elements: ObservedElementV2[],
      used: Map<string, DesignPair>,
      index: KeyIndex | undefined,
    ) => {
      const result = new Map<string, ObservedElementV2[]>();
      for (const e of elements) {
        if (used.has(e.selector)) continue;
        const key = index?.key.get(e.selector);
        if (!key) continue;
        const list = result.get(key);
        if (list) list.push(e);
        else result.set(key, [e]);
      }
      return result;
    };
    const dg = groups(
        D.children.get(scope.design) ?? [],
        byDesign,
        dIndex.get(method),
      ),
      ag = groups(A.children.get(scope.app) ?? [], byApp, aIndex.get(method));
    let added = 0;
    // Keys are disjoint within a scope, so every unique pairing can land at once.
    for (const [key, nodes] of dg) {
      const d = nodes[0],
        candidates = ag.get(key),
        a = candidates?.[0];
      if (nodes.length !== 1 || candidates?.length !== 1 || !d || !a) continue;
      if (!eligible(d, a, method)) continue;
      add(d, a, recorded[method]);
      added++;
    }
    return added;
  };
  const scanGlobal = (method: TierMethod) => {
    const dirty = globalDirty.get(method),
      di = dIndex.get(method),
      ai = aIndex.get(method);
    if (!dirty || !di || !ai) return 0;
    const keys = [...dirty];
    dirty.clear();
    let added = 0;
    for (const key of keys) {
      if (di.left.get(key) !== 1 || ai.left.get(key) !== 1) continue;
      const d = di.members.get(key)?.find((e) => !byDesign.has(e.selector)),
        a = ai.members.get(key)?.find((e) => !byApp.has(e.selector));
      if (!d || !a || !eligible(d, a, method)) continue;
      add(d, a, recorded[method]);
      added++;
    }
    return added;
  };
  const first = (set: Set<DesignPair>) => {
    let best: DesignPair | undefined;
    for (const p of set)
      if (!best || (rank.get(p) ?? 0) < (rank.get(best) ?? 0)) best = p;
    return best;
  };
  const tiers = () => {
    // Restart at the strongest tier whenever new pairs unlock scoped anchors;
    // a matched parent's scope precedes the whole page.
    restart: for (;;) {
      for (const method of tierMethods) {
        const queue = scopeDirty.get(method);
        for (let scope = queue && first(queue); queue && scope; ) {
          queue.delete(scope);
          if (scanScope(scope, method)) continue restart;
          scope = first(queue);
        }
        if (scanGlobal(method)) continue restart;
      }
      return;
    }
  };

  /** Matched descendants on both sides must correspond inside the candidate pair. */
  const consistent = (d: ObservedElementV2, a: ObservedElementV2) => {
    for (const e of subtree(D, d)) {
      const p = byDesign.get(e.selector);
      if (p && !within(A, p.app, a.selector)) return false;
    }
    for (const e of subtree(A, a)) {
      const p = byApp.get(e.selector);
      if (p && !within(D, p.design, d.selector)) return false;
    }
    return true;
  };
  /** The nearest matched ancestor's pair, on the design side by default. */
  const scopeOf = (
    e: ObservedElementV2,
    t: Tree = D,
    index: Map<string, DesignPair> = byDesign,
  ) => {
    for (let p = t.parent.get(e.selector); p; p = t.parent.get(p.selector)) {
      const pair = index.get(p.selector);
      if (pair) return pair;
    }
    return undefined;
  };
  const lca = (x: ObservedElementV2 | undefined, y: ObservedElementV2) => {
    let c = x;
    while (c && c.selector !== y.selector && !within(A, y.selector, c.selector))
      c = A.parent.get(c.selector);
    return c;
  };
  // An unmatched container whose content matched elsewhere pairs with the
  // nearest compatible app element holding that content (a wrapper look-through).
  // Bottom-up, so each container sees the app span of its matched content.
  const anchor = () => {
    let added = 0;
    const span = new Map<string, ObservedElementV2 | null | undefined>();
    for (const d of D.bottomUp) {
      let common: ObservedElementV2 | undefined,
        any = false,
        split = false;
      for (const c of D.children.get(d.selector) ?? []) {
        const p = byDesign.get(c.selector);
        const target = p ? A.bySelector.get(p.app) : span.get(c.selector);
        if (target === null) split = true;
        if (!target) continue;
        common = any ? lca(common, target) : target;
        any = true;
        if (!common) split = true;
      }
      span.set(d.selector, split ? null : common);
      if (split || !common || byDesign.has(d.selector)) continue;
      const scope = scopeOf(d)?.app;
      let candidate: ObservedElementV2 | undefined = common;
      while (
        candidate &&
        candidate.selector !== scope &&
        (byApp.has(candidate.selector) || !compatible(candidate, d))
      )
        candidate = A.parent.get(candidate.selector);
      if (
        !candidate ||
        candidate.selector === scope ||
        (scope && !within(A, candidate.selector, scope)) ||
        !consistent(d, candidate)
      )
        continue;
      add(d, candidate, "descendants");
      added++;
    }
    return added;
  };

  // Each primary action, by itself and by the plain boxes wrapped around it.
  const primaryHolders = (t: Tree) => {
    const holders = new Map<string, ObservedElementV2[]>();
    for (const primary of t.elements) {
      if (!isPrimary(primary)) continue;
      let e: ObservedElementV2 | undefined = primary;
      for (let level = 0; e && level < 4; level++) {
        holders.set(e.selector, [...(holders.get(e.selector) ?? []), primary]);
        e = t.parent.get(e.selector);
        if (!e || !["div", "span"].includes(e.tag) || e.signals?.role) break;
      }
    }
    return holders;
  };
  const dPrimary = primaryHolders(D),
    aPrimary = primaryHolders(A);
  const holdsPrimary = (
    holders: Map<string, ObservedElementV2[]>,
    index: Map<string, DesignPair>,
    e: ObservedElementV2,
  ) =>
    !index.has(e.selector) &&
    Boolean(holders.get(e.selector)?.some((p) => !index.has(p.selector)));

  const positional = (parent: DesignPair) => {
    const dRaw = D.children.get(parent.design) ?? [],
      aRaw = A.children.get(parent.app) ?? [];
    // Look through an unmatched wrapper that has no counterpart among the other
    // side's children but holds one beneath it.
    const expand = (
      t: Tree,
      index: Map<string, DesignPair>,
      others: ObservedElementV2[],
      otherIndex: Map<string, DesignPair>,
    ) => {
      const byKind = new Map<string, ObservedElementV2[]>(),
        byTag = new Map<string, ObservedElementV2[]>();
      for (const o of others) {
        if (otherIndex.has(o.selector)) continue;
        for (const [map, key] of [
          [byKind, kindOf(o)],
          [byTag, o.tag],
        ] as const) {
          const list = map.get(key);
          if (list) list.push(o);
          else map.set(key, [o]);
        }
      }
      const counterpart = (e: ObservedElementV2) =>
        [...(byKind.get(kindOf(e)) ?? []), ...(byTag.get(e.tag) ?? [])].some(
          (o) => compatible(o, e),
        );
      const hides = (e: ObservedElementV2, depth: number): boolean =>
        depth > 0 &&
        (t.children.get(e.selector) ?? []).some(
          (c) =>
            counterpart(c) ||
            (!c.interactive && !index.has(c.selector) && hides(c, depth - 1)),
        );
      const visit = (
        e: ObservedElementV2,
        depth: number,
      ): ObservedElementV2[] =>
        depth > 0 &&
        !index.has(e.selector) &&
        !e.interactive &&
        !counterpart(e) &&
        hides(e, 3)
          ? (t.children.get(e.selector) ?? []).flatMap((c) =>
              visit(c, depth - 1),
            )
          : [e];
      return (list: ObservedElementV2[]) => list.flatMap((e) => visit(e, 3));
    };
    const dc = expand(D, byDesign, aRaw, byApp)(dRaw),
      ac = expand(A, byApp, dRaw, byDesign)(aRaw);
    // Only pair nodes in the same interval between established sibling anchors.
    const intervals = (
      list: ObservedElementV2[],
      index: Map<string, DesignPair>,
    ) => {
      const before: string[] = [],
        after: string[] = [];
      let last = "start";
      for (const e of list) {
        before.push(last);
        last = index.get(e.selector)?.id ?? last;
      }
      last = "end";
      for (let i = list.length - 1; i >= 0; i--) {
        after[i] = last;
        const e = list[i];
        last = (e && index.get(e.selector)?.id) ?? last;
      }
      return list.map((_, i) => `${before[i]}/${after[i]}`);
    };
    const di = intervals(dc, byDesign),
      ai = intervals(ac, byApp);
    const open = new Map<string, ObservedElementV2[]>();
    for (const [i, a] of ac.entries()) {
      if (byApp.has(a.selector)) continue;
      const key = ai[i] ?? "";
      const list = open.get(key);
      if (list) list.push(a);
      else open.set(key, [a]);
    }
    // Where both sides still have a primary action to place, it goes with the
    // other side's: controls inserted before it don't take its slot.
    const dp = new Set(dc.filter((e) => holdsPrimary(dPrimary, byDesign, e))),
      ap = new Set(ac.filter((e) => holdsPrimary(aPrimary, byApp, e)));
    const judgePrimary = dp.size > 0 && ap.size > 0;
    // A new pair splits its interval, so later design nodes may only take app
    // nodes after the previous positional pick.
    const cursor = new Map<string, number>();
    let added = 0;
    for (const [i, d] of dc.entries()) {
      if (byDesign.has(d.selector)) continue;
      const key = di[i] ?? "",
        list = open.get(key) ?? [];
      for (let j = cursor.get(key) ?? 0; j < list.length; j++) {
        const a = list[j];
        if (!a || byApp.has(a.selector) || !compatible(a, d)) continue;
        if (judgePrimary && dp.has(d) !== ap.has(a)) continue;
        if (!consistent(d, a)) continue;
        add(d, a, "parent-position");
        cursor.set(key, j + 1);
        added++;
        break;
      }
    }
    // An unkeyed image or svg crosses its anchors when siblings swap; the
    // only graphic left unmatched on each side is the same graphic.
    const lone = (
      list: ObservedElementV2[],
      index: Map<string, DesignPair>,
    ) => {
      const left = list.filter(
        (e) => !index.has(e.selector) && kindOf(e) === "graphic",
      );
      return left.length === 1 ? left[0] : undefined;
    };
    const dg = lone(dc, byDesign),
      ag = lone(ac, byApp);
    // Two graphics that both say what they are, differently, are different.
    const label = (e: ObservedElementV2) =>
      normalizeText(e.attributes.alt ?? "") ||
      normalizeText(e.signals?.name ?? "");
    const named = dg && ag && label(dg) && label(ag);
    if (
      dg &&
      ag &&
      !(named && label(dg) !== label(ag)) &&
      compatible(ag, dg) &&
      consistent(dg, ag)
    ) {
      add(dg, ag, "parent-position");
      added++;
    }
    return added;
  };
  const fallback = () => {
    let added = 0;
    for (
      let parent = first(fallbackDirty);
      parent;
      parent = first(fallbackDirty)
    ) {
      fallbackDirty.delete(parent);
      const n = positional(parent);
      if (n) {
        added += n;
        tiers();
      }
    }
    return added;
  };

  const settle = () => {
    tiers();
    while (anchor() + fallback()) tiers();
  };
  // Per design element: the only element of its subtree, itself included, that
  // owns text (null when several do), and whether something beneath it, a
  // control or text in a `p` or heading, keeps it from being one control.
  let designText:
    | {
        sole: Map<string, ObservedElementV2 | null>;
        holdsOther: Set<string>;
      }
    | undefined;
  const readDesignText = () => {
    const sole = new Map<string, ObservedElementV2 | null>(),
      holdsOther = new Set<string>();
    for (const e of D.bottomUp) {
      let owner: ObservedElementV2 | null | undefined = ownsText(e)
        ? e
        : undefined;
      for (const c of D.children.get(e.selector) ?? []) {
        const inner = sole.get(c.selector);
        if (inner !== undefined) owner = owner === undefined ? inner : null;
        if (
          isControl(c) ||
          (ownsText(c) && !boxLike(c)) ||
          holdsOther.has(c.selector)
        )
          holdsOther.add(e.selector);
      }
      if (owner !== undefined) sole.set(e.selector, owner);
    }
    return { sole, holdsOther };
  };
  /** Pairs made by `flatControls`, by design selector. */
  const flat = new Map<string, DesignPair>();
  /**
   * Last resort: a roleless design box left over, or a box around one label,
   * pairs with a left-over app control of the same name. Controls directly under
   * the same matched ancestor come first, by position among what is matched
   * there; then a control deeper inside that ancestor when it is the only
   * candidate. Only a box with no matched ancestor looks across the page.
   */
  const flatControls = () => {
    const group = <T>(map: Map<string, T[]>, key: string, value: T) => {
      const list = map.get(key);
      if (list) list.push(value);
      else map.set(key, [value]);
    };
    const controls = new Map<string, ObservedElementV2[]>();
    for (const a of as)
      if (!byApp.has(a.selector) && isControl(a) && controlName(a))
        group(controls, controlName(a), a);
    if (!controls.size) return 0;
    designText ??= readDesignText();
    const { sole, holdsOther } = designText;
    // Text inside a control, stated or paired as one, is that control's label.
    const insideControl = (d: ObservedElementV2) => {
      for (let p = D.parent.get(d.selector); p; p = D.parent.get(p.selector))
        if (isControl(p) || flat.has(p.selector)) return true;
      return false;
    };
    const boxes = ds.filter(
      (d) =>
        !byDesign.has(d.selector) &&
        boxLike(d) &&
        controls.get(controlName(d))?.some((a) => flatControlPair(a, d)) &&
        !insideControl(d),
    );
    const labels = new Set<string>(),
      labelled = new Set<string>(),
      wrappers = new Set<string>();
    for (const d of boxes) {
      const label = sole.get(d.selector);
      if (holdsOther.has(d.selector)) continue;
      // Only a span is a label: a div with its own text is itself the simple
      // box, and the element around it is a wrapper.
      if (label?.tag === "span" && D.parent.get(label.selector) === d) {
        labels.add(label.selector);
        labelled.add(d.selector);
      }
      // Named by a graphic or by several labels, a box shares its name with
      // every wrapper around it; the innermost is the control.
      if (!label)
        for (let p = D.parent.get(d.selector); p; p = D.parent.get(p.selector))
          if (controlName(p) === controlName(d)) wrappers.add(p.selector);
    }
    const open = boxes.filter((d) => {
      if (labels.has(d.selector)) return false;
      if (ownsText(d) || labelled.has(d.selector)) return true;
      return (
        !sole.get(d.selector) &&
        !holdsOther.has(d.selector) &&
        !wrappers.has(d.selector)
      );
    });
    if (!open.length) return 0;

    // Scopes and positions are read before any pair lands, so they stay comparable.
    const scopes = new Map(open.map((d) => [d, scopeOf(d)]));
    const scopedBoxes = new Map<string, ObservedElementV2[]>(),
      scopedControls = new Map<string, ObservedElementV2[]>();
    for (const d of open) {
      const scope = scopes.get(d);
      if (scope) group(scopedBoxes, `${scope.id}\0${controlName(d)}`, d);
    }
    for (const [name, list] of controls)
      for (const a of list) {
        const scope = scopeOf(a, A, byApp);
        if (scope) group(scopedControls, `${scope.id}\0${name}`, a);
      }
    const at = (t: Tree, selector: string) => t.order.get(selector) ?? 0;
    const members = new Map<string, Array<[number, number]>>();
    for (const p of pairs) {
      const d = D.bySelector.get(p.design),
        scope = d && scopeOf(d);
      if (scope) group(members, scope.id, [at(D, p.design), at(A, p.app)]);
    }
    for (const list of members.values()) list.sort((x, y) => x[1] - y[1]);
    /**
     * Per control (in document order), how many matched members of the scope
     * precede only one of the box and the control. One pass, so a page of
     * same-named rows stays fast.
     */
    const distances = (d: ObservedElementV2, al: ObservedElementV2[]) => {
      const near = members.get(scopes.get(d)?.id ?? "") ?? [],
        box = at(D, d.selector),
        result = new Map<ObservedElementV2, number>();
      let far = near.filter(([dm]) => dm < box).length,
        i = 0;
      for (const a of al) {
        for (let m = near[i]; m && m[1] < at(A, a.selector); m = near[++i])
          far += m[0] < box ? -1 : 1;
        result.set(a, far);
      }
      return result;
    };
    const fits = (d: ObservedElementV2, a: ObservedElementV2) =>
      !byDesign.has(d.selector) &&
      !byApp.has(a.selector) &&
      flatControlPair(a, d) &&
      consistent(d, a);
    type Pick = { d: ObservedElementV2; a: ObservedElementV2; far: number };
    const nearest = (
      dl: ObservedElementV2[],
      al: ObservedElementV2[],
    ): Pick[] => {
      const far = new Map(dl.map((d) => [d, distances(d, al)]));
      const pick = (d: ObservedElementV2, a: ObservedElementV2) => ({
        d,
        a,
        far: far.get(d)?.get(a) ?? 0,
      });
      const byOrder = (t: Tree, x: ObservedElementV2, y: ObservedElementV2) =>
        at(t, x.selector) - at(t, y.selector);
      const taken = new Set<ObservedElementV2>(),
        picks: Pick[] = [];
      for (const c of dl
        .flatMap((d) => al.filter((a) => fits(d, a)).map((a) => pick(d, a)))
        .sort(
          (x, y) =>
            x.far - y.far || byOrder(D, x.d, y.d) || byOrder(A, x.a, y.a),
        )) {
        if (taken.has(c.d) || taken.has(c.a)) continue;
        taken.add(c.d).add(c.a);
        picks.push(c);
      }
      // Same-named boxes don't cross each other when keeping order costs nothing.
      const controlsInOrder = picks
        .map((p) => p.a)
        .sort((x, y) => byOrder(A, x, y));
      const straight = picks
        .map((p) => p.d)
        .sort((x, y) => byOrder(D, x, y))
        .flatMap((d, i) => {
          const a = controlsInOrder[i];
          return a && fits(d, a) ? [pick(d, a)] : [];
        });
      const total = (list: Pick[]) => list.reduce((n, p) => n + p.far, 0);
      return straight.length === picks.length && total(straight) <= total(picks)
        ? straight
        : picks;
    };
    let added = 0;
    const pairUp = (d: ObservedElementV2, a: ObservedElementV2) => {
      if (!fits(d, a)) return;
      add(d, a, "text");
      flat.set(d.selector, byDesign.get(d.selector) as DesignPair);
      added++;
    };
    const chosen = [...scopedBoxes].flatMap(([key, list]) =>
      nearest(list, scopedControls.get(key) ?? []),
    );
    for (const { d, a } of chosen) pairUp(d, a);

    // What is left pairs only when neither side has another candidate.
    const claims = new Map<ObservedElementV2, ObservedElementV2[]>(),
      claimants = new Map<string, ObservedElementV2[]>();
    for (const d of open) {
      if (byDesign.has(d.selector)) continue;
      const scope = scopes.get(d);
      const free = (controls.get(controlName(d)) ?? []).filter(
        (a) =>
          !byApp.has(a.selector) &&
          flatControlPair(a, d) &&
          (!scope || within(A, a.selector, scope.app)),
      );
      claims.set(d, free);
      for (const a of free) group(claimants, a.selector, d);
    }
    for (const [d, [a, ...others]] of claims)
      if (a && !others.length && claimants.get(a.selector)?.length === 1)
        pairUp(d, a);
    return added;
  };

  settle();
  while (flatControls()) settle();

  // A flat pair's label is part of the paired control, on either side, so it is
  // not left over. Text that differs from the control's name still is.
  const absorbed = { design: new Set<string>(), app: new Set<string>() };
  for (const pair of flat.values()) {
    const d = D.bySelector.get(pair.design),
      a = A.bySelector.get(pair.app);
    if (!d || !a) continue;
    for (const [t, root, out] of [
      [D, d, absorbed.design],
      [A, a, absorbed.app],
    ] as const) {
      if (ownsText(root)) continue;
      const [label, ...others] = [...subtree(t, root)].filter(ownsText);
      if (
        !label ||
        others.length ||
        foldText(label.directText) !== foldText(controlName(root))
      )
        continue;
      for (
        let e: ObservedElementV2 | undefined = label;
        e && e !== root;
        e = t.parent.get(e.selector)
      )
        if (!isControl(e)) out.add(e.selector);
    }
  }

  for (const pair of pairs) {
    // Nearest corresponding matched ancestor, even across an unmatched wrapper.
    const d = D.bySelector.get(pair.design);
    for (
      let p = d && D.parent.get(d.selector);
      p;
      p = D.parent.get(p.selector)
    ) {
      const owner = byDesign.get(p.selector);
      if (owner && within(A, pair.app, owner.app)) {
        pair.parent = owner.id;
        break;
      }
    }
  }
  const position = (p: DesignPair) => D.order.get(p.design) ?? 0;
  return {
    version: 1,
    pairs: pairs.sort((x, y) => position(x) - position(y)),
    unmatchedDesign: ds
      .filter(
        (e) => !byDesign.has(e.selector) && !absorbed.design.has(e.selector),
      )
      .map((e) => e.selector),
    unmatchedApp: as
      .filter((e) => !byApp.has(e.selector) && !absorbed.app.has(e.selector))
      .map((e) => e.selector),
  };
}
