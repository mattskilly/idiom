import { parseCssColor } from "../checks/shared.js";
import type { ObservedElementV2 } from "../checks/types.js";
import { flatControlPair, isControl, isFigma, normalizeText } from "./match.js";
import type { DesignMatches, DesignPair } from "./types.js";

/**
 * Group views of matched siblings: their sequence, the component they form and
 * which one is selected. Pure over saved matches and observed elements.
 */
export type StructureInput = {
  matches: DesignMatches;
  dmap: Map<string, ObservedElementV2>;
  amap: Map<string, ObservedElementV2>;
  /** Largest channel delta that still counts as the same colour. */
  colorTolerance: number;
};

type Side = "design" | "app";
type Maps = Pick<StructureInput, "dmap" | "amap">;
const element = (maps: Maps, pair: DesignPair, side: Side) =>
  side === "design" ? maps.dmap.get(pair.design) : maps.amap.get(pair.app);

const landmarks = new Set([
  "header",
  "nav",
  "main",
  "footer",
  "aside",
  "section",
  "form",
  "dialog",
]);
export const cut = (text: string) =>
  text.length > 40 ? `${text.slice(0, 39)}…` : text;

/** A readable name for one matched pair: the first element that has one. */
export function pairLabel(
  first: ObservedElementV2 | undefined,
  second: ObservedElementV2 | undefined,
): string {
  for (const e of [first, second]) {
    if (!e) continue;
    const found = [
      normalizeText(e.directText),
      normalizeText(e.signals?.name ?? ""),
      normalizeText(e.attributes.alt ?? ""),
      e.attributes["data-idiom-name"] ?? "",
    ].find(Boolean);
    if (found) return cut(found);
  }
  return first?.tag ?? second?.tag ?? "element";
}

/** The nearest element (itself or an ancestor) that names a region. */
function namedRegion(
  e: ObservedElementV2,
  map: Map<string, ObservedElementV2>,
): string | undefined {
  const chain = [
    e,
    ...e.ancestorSelectors.flatMap((s) => {
      const node = map.get(s);
      return node && node !== e ? [node] : [];
    }),
  ];
  for (const node of chain) {
    if (node.tag === "body" || node.tag === "html") return undefined;
    const name = node.attributes["data-idiom-name"];
    if (name) return cut(name);
    const role = node.signals?.role,
      accessible = normalizeText(node.signals?.name ?? "");
    if (role && accessible) return cut(`${role} "${accessible}"`);
    if (landmarks.has(node.tag)) return node.tag;
  }
  return undefined;
}

/** The region a pair's element sits in, app side first. */
export function regionLabel(pair: DesignPair, maps: Maps): string {
  const a = maps.amap.get(pair.app),
    d = maps.dmap.get(pair.design);
  return (
    (a && namedRegion(a, maps.amap)) ??
    (d && namedRegion(d, maps.dmap)) ??
    a?.tag ??
    d?.tag ??
    "element"
  );
}

/** Child pairs per parent pair id, both elements observed. */
function groupsOf(input: StructureInput): Map<string, DesignPair[]> {
  const groups = new Map<string, DesignPair[]>();
  for (const pair of input.matches.pairs) {
    if (!pair.parent) continue;
    if (!input.dmap.has(pair.design) || !input.amap.has(pair.app)) continue;
    const list = groups.get(pair.parent);
    if (list) list.push(pair);
    else groups.set(pair.parent, [pair]);
  }
  return groups;
}

export type SiblingOrder = {
  parent: DesignPair;
  axis: "x" | "y";
  design: DesignPair[];
  app: DesignPair[];
  /** Pair ids whose index differs between the two sequences. */
  displaced: Set<string>;
};

const SLACK = 0.5;
/** The members in visual sequence when they form one clean line on the axis. */
function line(
  members: Array<[DesignPair, ObservedElementV2]>,
  axis: "x" | "y",
): DesignPair[] | undefined {
  const length = axis === "x" ? "width" : "height",
    cross = axis === "x" ? "y" : "x",
    crossLength = axis === "x" ? "height" : "width";
  const sorted = [...members].sort((p, q) => p[1].rect[axis] - q[1].rect[axis]);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]?.[1],
      next = sorted[i]?.[1];
    if (!prev || !next) return undefined;
    if (next.rect[axis] < prev.rect[axis] + prev.rect[length] - SLACK)
      return undefined;
    if (
      Math.min(
        prev.rect[cross] + prev.rect[crossLength],
        next.rect[cross] + next.rect[crossLength],
      ) <= Math.max(prev.rect[cross], next.rect[cross])
    )
      return undefined;
  }
  return sorted.map(([pair]) => pair);
}

/** Matched sibling groups that read as one row or one column on both sides. */
export function siblingOrders(input: StructureInput): SiblingOrder[] {
  const byId = new Map(input.matches.pairs.map((p) => [p.id, p]));
  const result: SiblingOrder[] = [];
  for (const [parentId, members] of groupsOf(input)) {
    const parent = byId.get(parentId);
    if (!parent || members.length < 2) continue;
    const side = (s: Side) =>
      members.flatMap((p): Array<[DesignPair, ObservedElementV2]> => {
        const e = element(input, p, s);
        return e ? [[p, e]] : [];
      });
    for (const axis of ["x", "y"] as const) {
      const design = line(side("design"), axis),
        app = line(side("app"), axis);
      if (!design || !app) continue;
      const position = new Map(app.map((p, i) => [p.id, i]));
      result.push({
        parent,
        axis,
        design,
        app,
        displaced: new Set(
          design.filter((p, i) => position.get(p.id) !== i).map((p) => p.id),
        ),
      });
      break;
    }
  }
  return result;
}

export type ControlVariant = {
  /** The group's container pair, or the lone control pair. */
  subject: DesignPair;
  /** Region of a group, or the control's own label. */
  label: string;
  designSummary: string;
  appSummary: string;
  /** Whether the two sides are a different component; false records agreement. */
  differs: boolean;
  /** The whole compared component per side, so references can be compared. */
  designComponent: string;
  appComponent: string;
  /** The subject container itself is the track drawn on one side only. */
  trackOnMatchedContainer: boolean;
  /** An unmatched wrapper named as the track; its missing/extra is folded in. */
  wrapper?: { side: Side; selector: string } | undefined;
};

const stateAttributes = ["aria-checked", "aria-selected", "aria-pressed"];
/** Valued states: a lone control pair compares their values, not only presence. */
const valuedStates = ["aria-checked", "aria-selected"];
/**
 * A native checkbox, radio or option's state as the ARIA state it stands for;
 * captures taken before the live signal fall back to the default attribute.
 */
function nativeStateOf(e: ObservedElementV2) {
  if (e.signals?.nativeState) return e.signals.nativeState;
  const role = e.signals?.role;
  if (e.tag === "input" && (role === "checkbox" || role === "radio"))
    return {
      name: "aria-checked",
      value: e.attributes.checked === undefined ? "false" : "true",
    };
  if (e.tag === "option")
    return {
      name: "aria-selected",
      value: e.attributes.selected === undefined ? "false" : "true",
    };
  return undefined;
}
const stateOf = (e: ObservedElementV2) => {
  const native = nativeStateOf(e)?.name;
  return stateAttributes.filter(
    (name) => e.attributes[name] !== undefined || name === native,
  );
};
const stateValue = (e: ObservedElementV2, name: string) => {
  const native = nativeStateOf(e);
  if (native?.name === name) return native.value;
  const value = e.attributes[name]?.trim().toLowerCase();
  return value === "true" || value === "mixed" ? value : "false";
};
const isCurrent = (e: ObservedElementV2) =>
  e.attributes["aria-current"] !== undefined &&
  e.attributes["aria-current"] !== "false";
// A native option has no implicit role in the capture; read it as one here.
const roleOf = (e: ObservedElementV2) =>
  e.signals?.role || (e.tag === "option" ? "option" : "");
/** A flat board's box can't state a role, so it never disagrees on one. */
const designRole = (d: ObservedElementV2, a: ObservedElementV2 | undefined) =>
  a && flatControlPair(a, d) ? roleOf(a) : roleOf(d);
const listed = (names: string[]) => (names.length ? names.join(", ") : "none");

const groupTags = new Set(["fieldset", "select"]);
const groupRoles = new Set([
  "group",
  "radiogroup",
  "listbox",
  "tablist",
  "menu",
]);
/**
 * Whether a control is one item of a group on its side, however its items are
 * wrapped: another control with the same state shares a grouping container with
 * it, or sits in the same wrappers under their nearest common ancestor (labels
 * around radios, list rows, table cells). Which item is on is then selection.
 */
function groupItems(map: Map<string, ObservedElementV2>) {
  const controls = [...map.values()].flatMap((e) => {
    const states = stateOf(e).filter((name) => valuedStates.includes(name));
    return states.length ? [{ e, states }] : [];
  });
  const groups = (selector: string) => {
    const e = map.get(selector);
    return e && (groupTags.has(e.tag) || groupRoles.has(roleOf(e)));
  };
  const wrappers = (e: ObservedElementV2, depth: number) =>
    e.ancestorSelectors
      .slice(0, depth)
      .map((s) => map.get(s)?.tag ?? "")
      .join(">");
  return (e: ObservedElementV2) => {
    const states = stateOf(e);
    return controls.some((other) => {
      if (other.e === e || !other.states.some((name) => states.includes(name)))
        return false;
      const depth = e.ancestorSelectors.findIndex((s) =>
        other.e.ancestorSelectors.includes(s),
      );
      if (depth < 0) return false;
      if (e.ancestorSelectors.slice(depth).some(groups)) return true;
      const common = e.ancestorSelectors[depth] ?? "";
      return (
        other.e.ancestorSelectors.indexOf(common) === depth &&
        wrappers(e, depth) === wrappers(other.e, depth)
      );
    });
  };
}

type Diff = { key: "role" | "state"; design: string; app: string };
function itemDiffs(
  d: ObservedElementV2,
  a: ObservedElementV2,
  compareValues: boolean,
): Diff[] {
  const diffs: Diff[] = [];
  // The design is the reference: a role is compared only when it declares one.
  if (roleOf(d) && roleOf(d) !== roleOf(a))
    diffs.push({ key: "role", design: roleOf(d), app: roleOf(a) || "none" });
  const ds = stateOf(d),
    as = stateOf(a);
  if (ds.length && listed(ds) !== listed(as))
    diffs.push({ key: "state", design: listed(ds), app: listed(as) });
  else if (compareValues)
    for (const name of valuedStates.filter((n) => ds.includes(n))) {
      const dv = stateValue(d, name),
        av = stateValue(a, name);
      if (dv !== av)
        diffs.push({
          key: "state",
          design: `${name}=${dv}`,
          app: `${name}=${av}`,
        });
    }
  return diffs;
}

type Rgba = { r: number; g: number; b: number; a: number };
const rgba = (value: string | undefined) =>
  value ? parseCssColor(value) : undefined;
const delta = (x: Rgba, y: Rgba) =>
  Math.max(
    Math.abs(x.r - y.r),
    Math.abs(x.g - y.g),
    Math.abs(x.b - y.b),
    Math.abs(x.a - y.a) * 255,
  );
const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };

/** What an element draws of its own: a fill unlike what is behind it, or a border. */
export function drawn(
  e: ObservedElementV2,
  map: Map<string, ObservedElementV2>,
  tolerance: number,
): string | undefined {
  const fill = rgba(e.styles.backgroundColor);
  if (fill && fill.a > 0) {
    let behind = WHITE;
    for (const selector of e.ancestorSelectors) {
      const c = rgba(map.get(selector)?.styles.backgroundColor);
      if (c && c.a > 0) {
        behind = c;
        break;
      }
    }
    if (delta(fill, behind) > tolerance)
      return `fill ${e.styles.backgroundColor}`;
  }
  for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
    const width = Number.parseFloat(e.styles[`border${side}Width`] ?? "0"),
      style = e.styles[`border${side}Style`] ?? "none",
      color = rgba(e.styles[`border${side}Color`]);
    if (width > 0 && style !== "none" && style !== "hidden" && color?.a)
      return `border ${width}px ${e.styles[`border${side}Color`]}`;
  }
  return undefined;
}

/** The items fill at least half the container, so it reads as their track. */
function covers(container: ObservedElementV2, items: ObservedElementV2[]) {
  if (!items.length) return false;
  const left = Math.min(...items.map((e) => e.rect.x)),
    top = Math.min(...items.map((e) => e.rect.y)),
    right = Math.max(...items.map((e) => e.rect.x + e.rect.width)),
    bottom = Math.max(...items.map((e) => e.rect.y + e.rect.height));
  const area = container.rect.width * container.rect.height;
  return area > 0 && (right - left) * (bottom - top) >= area / 2;
}

type Track = { what: string; selector: string; matched: boolean };
/** The innermost drawn container around every item, from the parent down. */
function trackOf(
  parent: ObservedElementV2,
  items: ObservedElementV2[],
  unmatched: Set<string>,
  map: Map<string, ObservedElementV2>,
  tolerance: number,
): Track | undefined {
  const wrappers = [...unmatched]
    .flatMap((s) => {
      const w = map.get(s);
      return w?.ancestorSelectors.includes(parent.selector) &&
        items.every((i) => i.ancestorSelectors.includes(s))
        ? [w]
        : [];
    })
    .sort((x, y) => y.ancestorSelectors.length - x.ancestorSelectors.length);
  for (const w of wrappers) {
    const what = covers(w, items) ? drawn(w, map, tolerance) : undefined;
    if (what) return { what, selector: w.selector, matched: false };
  }
  const what = covers(parent, items)
    ? drawn(parent, map, tolerance)
    : undefined;
  return what ? { what, selector: parent.selector, matched: true } : undefined;
}

/** Control groups: a parent pair with at least two control children. */
function controlGroups(input: StructureInput) {
  const byId = new Map(input.matches.pairs.map((p) => [p.id, p]));
  const result: Array<{ parent: DesignPair; items: DesignPair[] }> = [];
  for (const [parentId, members] of groupsOf(input)) {
    const parent = byId.get(parentId);
    const items = members.filter((p) => {
      const d = input.dmap.get(p.design),
        a = input.amap.get(p.app);
      return d && a && !isFigma(d) && (isControl(d) || isControl(a));
    });
    if (parent && items.length >= 2) result.push({ parent, items });
  }
  return result;
}

/** Every compared control group and lone control, and whether it differs. */
export function controlVariants(input: StructureInput): ControlVariant[] {
  const result: ControlVariant[] = [];
  const grouped = new Set<string>();
  const unmatchedDesign = new Set(input.matches.unmatchedDesign),
    unmatchedApp = new Set(input.matches.unmatchedApp);
  for (const { parent, items } of controlGroups(input)) {
    const pd = input.dmap.get(parent.design),
      pa = input.amap.get(parent.app);
    if (!pd || !pa || isFigma(pd)) continue;
    const ds = items.flatMap((p) => input.dmap.get(p.design) ?? []),
      as = items.flatMap((p) => input.amap.get(p.app) ?? []);
    const perItem = items.map((p, i) => {
      const d = ds[i],
        a = as[i];
      // Inside a group the state attribute is compared once, for the group:
      // which item carries it is selection, not design.
      const diffs = d && a ? itemDiffs(d, a, false) : [];
      return { pair: p, diffs: diffs.filter((x) => x.key === "role") };
    });
    const design: string[] = [],
      app: string[] = [];
    let container = false;
    if (roleOf(pd) && roleOf(pd) !== roleOf(pa)) {
      design.push(`role ${roleOf(pd)}`);
      app.push(`role ${roleOf(pa) || "none"}`);
      container = true;
    }
    // Items role, deduplicated; named only when not every item shares it.
    const roles = new Map<string, DesignPair[]>();
    for (const { pair, diffs } of perItem)
      for (const diff of diffs)
        if (diff.key === "role") {
          const k = `${diff.design}\0${diff.app}`;
          roles.set(k, [...(roles.get(k) ?? []), pair]);
        }
    for (const [k, pairs] of roles) {
      const [dr, ar] = k.split("\0");
      const who =
        pairs.length === items.length
          ? "items"
          : `items ${pairs.map((p) => pairLabel(input.dmap.get(p.design), input.amap.get(p.app))).join(", ")}`;
      design.push(`${who} role ${dr}`);
      app.push(`${who} role ${ar}`);
    }
    // Selection state is compared per group: which item carries
    // aria-current is state, whether the group uses it is design.
    const union = (list: ObservedElementV2[]) =>
      [
        ...new Set([
          ...list.flatMap(stateOf),
          ...(list.some(isCurrent) ? ["aria-current"] : []),
        ]),
      ].sort();
    const dState = union(ds),
      aState = union(as);
    if (dState.length && listed(dState) !== listed(aState)) {
      design.push(`state ${listed(dState)}`);
      app.push(`state ${listed(aState)}`);
      container = true;
    }
    const dt = trackOf(
        pd,
        ds,
        unmatchedDesign,
        input.dmap,
        input.colorTolerance,
      ),
      at = trackOf(pa, as, unmatchedApp, input.amap, input.colorTolerance);
    let trackOnMatchedContainer = false,
      wrapper: ControlVariant["wrapper"];
    if (Boolean(dt) !== Boolean(at)) {
      const [side, track] = dt
        ? (["design", dt] as const)
        : (["app", at as Track] as const);
      design.push(dt ? `track ${dt.what}` : "no track");
      app.push(at ? `track ${at.what}` : "no track");
      container = true;
      if (track.matched) trackOnMatchedContainer = true;
      else wrapper = { side, selector: track.selector };
    }
    for (const { pair } of perItem) grouped.add(pair.id);
    // One finding per group, anchored on the container, even when only one
    // item is of another role; every group records one comparison.
    const component = (
      container: ObservedElementV2,
      itemRoles: string[],
      state: string[],
      track: Track | undefined,
    ) =>
      [
        `role ${roleOf(container) || "none"}`,
        `items role ${[...new Set(itemRoles.map((role) => role || "none"))].sort().join("/")}`,
        `state ${listed(state)}`,
        track ? `track ${track.what}` : "no track",
      ].join("; ");
    result.push({
      subject: parent,
      label: regionLabel(parent, input),
      differs: container || perItem.some((i) => i.diffs.length),
      designSummary: design.join("; "),
      appSummary: app.join("; "),
      designComponent: component(
        pd,
        ds.map((d, i) => designRole(d, as[i])),
        dState,
        dt,
      ),
      appComponent: component(pa, as.map(roleOf), aState, at),
      trackOnMatchedContainer,
      wrapper,
    });
  }
  const designItem = groupItems(input.dmap),
    appItem = groupItems(input.amap);
  for (const pair of input.matches.pairs) {
    if (grouped.has(pair.id)) continue;
    const d = input.dmap.get(pair.design),
      a = input.amap.get(pair.app);
    if (!d || !a || isFigma(d) || !(isControl(d) || isControl(a))) continue;
    // A wrapped group's items pair one by one; their values are selection too.
    const lone = !designItem(d) && !appItem(a);
    const diffs = itemDiffs(d, a, lone);
    const component = (e: ObservedElementV2, role: string) =>
      `role ${role || "none"}; state ${listed(
        stateOf(e).map((name) =>
          lone && valuedStates.includes(name)
            ? `${name}=${stateValue(e, name)}`
            : name,
        ),
      )}`;
    result.push({
      subject: pair,
      label: pairLabel(d, a),
      differs: diffs.length > 0,
      designSummary: diffs.map((x) => `${x.key} ${x.design}`).join("; "),
      appSummary: diffs.map((x) => `${x.key} ${x.app}`).join("; "),
      designComponent: component(d, designRole(d, a)),
      appComponent: component(a, roleOf(a)),
      trackOnMatchedContainer: false,
    });
  }
  return result;
}

export type SelectedItems = {
  parent: DesignPair;
  design: DesignPair;
  app: DesignPair;
};

const isSelected = (e: ObservedElementV2) =>
  stateAttributes.some((name) => e.attributes[name] === "true") ||
  isCurrent(e) ||
  e.attributes.checked !== undefined;

/** The one selected item on each side of every control group. */
export function selectedItems(input: StructureInput): SelectedItems[] {
  const result: SelectedItems[] = [];
  for (const { parent, items } of controlGroups(input)) {
    const pick = (side: Side) => {
      const chosen = items.filter((p) => {
        const e = element(input, p, side);
        return e && isSelected(e);
      });
      return chosen.length === 1 ? chosen[0] : undefined;
    };
    const design = pick("design"),
      app = pick("app");
    if (design && app) result.push({ parent, design, app });
  }
  return result;
}
