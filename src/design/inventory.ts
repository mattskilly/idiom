import type { ObservedElementV2 } from "../checks/types.js";
import {
  controlRoles,
  foldText,
  isPrimary,
  normalizeText,
  type Tree,
  tree,
} from "./match.js";
import { cut, drawn, regionLabel, type StructureInput } from "./structure.js";
import type { DesignPair } from "./types.js";

/**
 * The words of a screen, read the way a reviewer reads them: labels that
 * changed on a matched pair, then per region the text only one side shows.
 * Pure over saved matches and observed elements.
 */
type Side = "design" | "app";
const sides = ["design", "app"] as const;

/** An element's own text as the page shows it, after `text-transform`. */
export function renderedText(e: ObservedElementV2): string {
  const text = normalizeText(e.directText);
  switch (e.styles.textTransform) {
    case "uppercase":
      return text.toUpperCase();
    case "lowercase":
      return text.toLowerCase();
    case "capitalize":
      return text.replace(
        /(^|[^\p{L}\p{N}'’])(\p{L})/gu,
        (_, before: string, letter: string) => before + letter.toUpperCase(),
      );
    default:
      return text;
  }
}

const isHeading = (e: ObservedElementV2) =>
  Boolean(e.headingLevel) || e.signals?.role === "heading";
const isField = (e: ObservedElementV2) =>
  ["input", "select", "textarea"].includes(e.tag);
const graphicTags = new Set(["img", "svg", "canvas", "video", "picture"]);

/** Nearest first: the element itself, then its observed ancestors. */
function* upward(t: Tree, e: ObservedElementV2) {
  for (
    let node: ObservedElementV2 | undefined = e;
    node;
    node = t.parent.get(node.selector)
  )
    yield node;
}
/** The element, then everything observed inside it, in document order. */
function* downward(t: Tree, root: ObservedElementV2) {
  const stack = [root];
  while (stack.length) {
    const e = stack.pop() as ObservedElementV2;
    yield e;
    stack.push(...[...(t.children.get(e.selector) ?? [])].reverse());
  }
}

export type LabelDifference = {
  pair: DesignPair;
  design: string;
  app: string;
  kind: "label-case" | "label-text";
  /** Wording of a heading or primary action, or of text inside one. */
  major: boolean;
  /** Another pair's finding already says this. */
  suppressed: boolean;
};

export type RegionInventory = {
  pair: DesignPair;
  label: string;
  /** Every listed entry, for comparing references; empty when none. */
  design: string;
  app: string;
  /** The same lists shortened for a report; null when a side has none. */
  designSummary: string | null;
  appSummary: string | null;
  major: boolean;
};

type EntryKind = "heading" | "label" | "control" | "text";
type Entry = {
  element: ObservedElementV2;
  text: string;
  kind: EntryKind;
  /** What a report calls it: its kind, or a control's role. */
  noun: string;
  region: DesignPair;
};

const landmarkTags = new Set([
  "header",
  "nav",
  "main",
  "footer",
  "aside",
  "section",
  "form",
  "dialog",
  "article",
]);
const landmarkRoles = new Set([
  "banner",
  "navigation",
  "main",
  "contentinfo",
  "complementary",
  "region",
  "form",
  "search",
  "dialog",
  "alertdialog",
]);

const SHOWN = 12;
/** `button "Edit" ×2, "8/60"`: identical entries once, with their count. */
function listText(entries: Entry[], limit = Number.POSITIVE_INFINITY) {
  const counts = new Map<string, { entry: Entry; count: number }>();
  for (const entry of entries) {
    const key = `${entry.noun}\0${entry.text}`,
      found = counts.get(key);
    if (found) found.count++;
    else counts.set(key, { entry, count: 1 });
  }
  const all = [...counts.values()].map(({ entry: { noun, text }, count }) => {
    const shown =
      Number.isFinite(limit) && text.length > 120
        ? `${text.slice(0, 119)}…`
        : text;
    return `${noun ? `${noun} ` : ""}${JSON.stringify(shown)}${count > 1 ? ` ×${count}` : ""}`;
  });
  return [
    ...all.slice(0, limit),
    ...(all.length > limit ? [`and ${all.length - limit} more`] : []),
  ].join(", ");
}

/** Label changes and the text inventory of one HTML design against the app. */
export function readWords(input: StructureInput): {
  differences: Map<string, LabelDifference>;
  regions: RegionInventory[];
  /** Whether an unmatched subtree's content is all in an inventory or label finding. */
  covers: (side: Side, absent: ObservedElementV2[]) => boolean;
  /** The words an element shows, its descendants' included. */
  visibleText: (side: Side, e: ObservedElementV2) => string;
} {
  const { pairs } = input.matches;
  const maps = { design: input.dmap, app: input.amap },
    trees = {
      design: tree([...input.dmap.values()]),
      app: tree([...input.amap.values()]),
    },
    pairOf = {
      design: new Map(pairs.map((p) => [p.design, p])),
      app: new Map(pairs.map((p) => [p.app, p])),
    };
  const byId = new Map(pairs.map((p) => [p.id, p]));
  /** The pair, then its matched ancestors. */
  const chain = (pair: DesignPair) => {
    const result: DesignPair[] = [];
    for (
      let p: DesignPair | undefined = pair;
      p;
      p = p.parent ? byId.get(p.parent) : undefined
    )
      result.push(p);
    return result;
  };
  const elementsOf = (pair: DesignPair) =>
    [maps.design.get(pair.design), maps.app.get(pair.app)].filter(
      (e) => e !== undefined,
    );

  /**
   * A part a person would call a control. A box that is only clickable or
   * focusable around other content (a scroll region) is still a container.
   */
  const isPart = (side: Side, e: ObservedElementV2) =>
    controlRoles.has(e.signals?.role ?? "") ||
    (e.interactive && !trees[side].children.get(e.selector)?.length);
  const isNamed = (side: Side, e: ObservedElementV2) =>
    isPart(side, e) || isHeading(e);

  // --- Labels on matched pairs.
  const visibleText = (side: Side, e: ObservedElementV2) =>
    normalizeText(
      [...downward(trees[side], e)].map((node) => renderedText(node)).join(" "),
    );
  const labels = (d: ObservedElementV2, a: ObservedElementV2) => {
    if (!isNamed("design", d) && !isNamed("app", a))
      return [renderedText(d), renderedText(a)];
    const names = [d, a].map(
      (e) => normalizeText(e.signals?.name ?? "") || renderedText(e),
    );
    if (names[0] === names[1]) return names;
    // A reader sees the words, not an aria-label over them: the same words
    // under another accessible name are the same label.
    const seen = [visibleText("design", d), visibleText("app", a)];
    if (seen[0] && seen[0] === seen[1]) return seen;
    return [d, a].map((e, i) =>
      e.attributes["aria-label"] && seen[i] ? seen[i] : names[i],
    );
  };
  const differences = new Map<string, LabelDifference>();
  for (const pair of pairs) {
    const d = maps.design.get(pair.design),
      a = maps.app.get(pair.app);
    if (!d || !a) continue;
    const [design = "", app = ""] = labels(d, a);
    if (!design || !app || design === app) continue;
    const sameLetters = foldText(design) === foldText(app);
    // Wording is compared between two parts of the same kind only.
    if (
      !sameLetters &&
      (d.signals?.role || d.tag) !== (a.signals?.role || a.tag)
    )
      continue;
    differences.set(pair.id, {
      pair,
      design,
      app,
      kind: sameLetters ? "label-case" : "label-text",
      major:
        !sameLetters &&
        chain(pair).some((p) =>
          elementsOf(p).some((e) => isHeading(e) || isPrimary(e)),
        ),
      suppressed: false,
    });
  }
  const words = (x: LabelDifference) =>
    `${foldText(x.design)}\0${foldText(x.app)}`;
  // One change, one finding: the text inside a renamed button, and the field
  // named by a renamed label, repeat it.
  const renamedLabels = new Set<string>();
  for (const x of differences.values()) {
    const d = maps.design.get(x.pair.design);
    if (
      d &&
      !isField(d) &&
      [...upward(trees.design, d)].some((e) => e.tag === "label")
    )
      renamedLabels.add(words(x));
  }
  for (const x of differences.values()) {
    const d = maps.design.get(x.pair.design);
    x.suppressed =
      chain(x.pair)
        .slice(1)
        .some((p) => {
          const outer = differences.get(p.id);
          return outer !== undefined && words(outer) === words(x);
        }) || Boolean(d && isField(d) && renamedLabels.has(words(x)));
  }
  // A name composed of the text inside it changes because a part changed; the
  // part reports it.
  const holdsPart = new Set<string>();
  for (const x of differences.values())
    if (!x.suppressed)
      for (const p of chain(x.pair).slice(1)) holdsPart.add(p.id);
  for (const x of differences.values()) {
    const [d, a] = [
      maps.design.get(x.pair.design),
      maps.app.get(x.pair.app),
    ] as const;
    if (
      holdsPart.has(x.pair.id) &&
      d &&
      a &&
      renderedText(d) === renderedText(a)
    )
      x.suppressed = true;
  }

  // --- Regions: a landmark, or the outermost card inside it.
  const isLandmark = (pair: DesignPair) =>
    elementsOf(pair).some(
      (e) =>
        landmarkTags.has(e.tag) || landmarkRoles.has(e.signals?.role ?? ""),
    );
  const isCard = (pair: DesignPair) =>
    sides.some((side) => {
      const e = maps[side].get(pair[side]);
      return (
        e !== undefined &&
        !isPart(side, e) &&
        !["html", "body"].includes(e.tag) &&
        Boolean(trees[side].children.get(e.selector)?.length) &&
        Boolean(drawn(e, maps[side], input.colorTolerance))
      );
    });
  const regions = new Map<string, DesignPair>();
  const regionOf = (pair: DesignPair): DesignPair => {
    const known = regions.get(pair.id);
    if (known) return known;
    let card: DesignPair | undefined,
      region = pair;
    for (const p of chain(pair)) {
      region = p;
      if (isLandmark(p) || elementsOf(p).some((e) => e.tag === "body")) break;
      if (isCard(p)) card = p;
    }
    const result = card ?? region;
    regions.set(pair.id, result);
    return result;
  };

  // --- What each side shows.
  const entries: Record<Side, Map<string, Entry>> = {
      design: new Map(),
      app: new Map(),
    },
    /** A field whose name its own `<label>` already shows. */
    namedByLabel: Record<Side, Map<string, Entry>> = {
      design: new Map(),
      app: new Map(),
    };
  const at = (region: DesignPair, text: string) =>
    `${region.id}\0${foldText(text)}`;
  for (const side of sides) {
    const t = trees[side],
      labelEntries = new Map<string, Entry>(),
      fields: Entry[] = [],
      holdsText = new Set<string>();
    for (const e of t.bottomUp)
      if (renderedText(e) || holdsText.has(e.selector)) {
        const parent = t.parent.get(e.selector);
        if (parent) holdsText.add(parent.selector);
      }
    for (const e of t.elements) {
      const up = [...upward(t, e)];
      if (up.some((node) => graphicTags.has(node.tag))) continue;
      const owner = up.find((node) => pairOf[side].has(node.selector)),
        pair = owner && pairOf[side].get(owner.selector);
      if (!pair) continue;
      const region = regionOf(pair),
        text = renderedText(e);
      if (text) {
        const nearest = up.find(
          (node) => isNamed(side, node) || node.tag === "label",
        );
        const kind: EntryKind = !nearest
          ? "text"
          : isHeading(nearest)
            ? "heading"
            : nearest.tag === "label"
              ? "label"
              : "control";
        const entry: Entry = {
          element: e,
          text,
          region,
          kind,
          noun:
            kind === "text"
              ? ""
              : (kind === "control" && nearest?.signals?.role) || kind,
        };
        entries[side].set(e.selector, entry);
        // Of several labels with one text, a missing field goes with a missing one.
        if (
          up.some((node) => node.tag === "label") &&
          (!pairOf[side].has(e.selector) || !labelEntries.has(at(region, text)))
        )
          labelEntries.set(at(region, text), entry);
      } else if (isPart(side, e) && !holdsText.has(e.selector)) {
        const name = normalizeText(e.signals?.name ?? "");
        if (name)
          fields.push({
            element: e,
            text: name,
            region,
            kind: "control",
            noun: e.signals?.role || "control",
          });
      }
    }
    for (const field of fields) {
      const label = labelEntries.get(at(field.region, field.text));
      if (label && isField(field.element))
        namedByLabel[side].set(field.element.selector, label);
      else entries[side].set(field.element.selector, field);
    }
  }

  // --- Text a label finding already names, by element: a second, separate
  // instance of the same words is still listed.
  const renamedFields: Record<Side, Set<string>> = {
    design: new Set(),
    app: new Set(),
  };
  for (const x of differences.values())
    for (const side of sides) {
      const e = maps[side].get(x.pair[side]);
      if (e && isField(e))
        renamedFields[side].add(at(regionOf(x.pair), x[side]));
    }
  const reported = (side: Side, entry: Entry): boolean => {
    if (
      entry.kind === "label" &&
      renamedFields[side].has(at(entry.region, entry.text))
    )
      return true;
    for (const node of upward(trees[side], entry.element)) {
      const id = pairOf[side].get(node.selector)?.id,
        x = id === undefined ? undefined : differences.get(id);
      if (
        x &&
        !x.suppressed &&
        foldText(x[side]).includes(foldText(entry.text)) &&
        // A minor finding must not hide a heading that is gone.
        (entry.kind !== "heading" || x.major || isHeading(node))
      )
        return true;
    }
    return false;
  };

  // --- Differences per region, after pairing.
  const counts = { design: new Map(), app: new Map() } as Record<
    Side,
    Map<string, number>
  >;
  const key = (entry: Entry) => `${entry.region.id}\0${entry.text}`;
  for (const side of sides)
    for (const entry of entries[side].values())
      counts[side].set(key(entry), (counts[side].get(key(entry)) ?? 0) + 1);
  const named: Record<Side, Set<string>> = {
    design: new Set(),
    app: new Set(),
  };
  const lists = new Map<
    string,
    { pair: DesignPair; design: Entry[]; app: Entry[] }
  >();
  for (const side of sides) {
    const other = side === "design" ? "app" : "design",
      used = new Map<string, number>();
    for (const [selector, entry] of entries[side]) {
      const list = lists.get(entry.region.id) ?? {
        pair: entry.region,
        design: [],
        app: [],
      };
      lists.set(entry.region.id, list);
      if (pairOf[side].has(selector)) {
        if (differences.has(pairOf[side].get(selector)?.id ?? ""))
          named[side].add(selector);
        continue;
      }
      if (reported(side, entry)) {
        named[side].add(selector);
        continue;
      }
      const k = key(entry),
        taken = used.get(k) ?? 0;
      if (taken >= (counts[side].get(k) ?? 0) - (counts[other].get(k) ?? 0))
        continue;
      used.set(k, taken + 1);
      named[side].add(selector);
      list[side].push(entry);
    }
  }

  const labelOf = (pair: DesignPair) => {
    const a = maps.app.get(pair.app),
      d = maps.design.get(pair.design);
    const own = [a, d].filter((e) => e !== undefined);
    if (own.some((e) => e.tag === "html" || e.tag === "body")) return "page";
    if (own.some((e) => e.attributes["data-idiom-name"]))
      return regionLabel(pair, input);
    const landmark = own.find(
      (e) =>
        landmarkTags.has(e.tag) || landmarkRoles.has(e.signals?.role ?? ""),
    );
    const kind = landmark
      ? landmarkTags.has(landmark.tag)
        ? landmark.tag
        : (landmark.signals?.role ?? landmark.tag)
      : "card";
    if (["header", "nav", "main", "footer"].includes(kind)) return kind;
    const title =
      own
        .map((e) => normalizeText(e.attributes["aria-label"] ?? ""))
        .find(Boolean) ??
      (["app", "design"] as const)
        .flatMap((side) => {
          const e = maps[side].get(pair[side]);
          if (!e) return [];
          const inside = [...downward(trees[side], e)];
          const heading = inside.find((node) => isHeading(node));
          return [
            (heading && normalizeText(heading.signals?.name ?? "")) ||
              (kind === "card" && inside.map(renderedText).find(Boolean)) ||
              "",
          ];
        })
        .find(Boolean);
    return title ? `${kind} "${cut(title)}"` : kind;
  };

  const covers = (side: Side, absent: ObservedElementV2[]) => {
    const inside = new Set(absent.map((e) => e.selector)),
      has = (e: ObservedElementV2) => named[side].has(e.selector);
    if (!absent.some(has)) return false;
    // Parts holding named text: their icons and boxes go with them.
    const holds = new Set<string>();
    for (const e of absent)
      if (has(e))
        for (const node of upward(trees[side], e)) {
          if (!inside.has(node.selector)) break;
          holds.add(node.selector);
        }
    return absent.every((e) => {
      if (has(e) || holds.has(e.selector)) {
        // Its own text must be named too, not only something inside it.
        return has(e) || !entries[side].has(e.selector);
      }
      const label = namedByLabel[side].get(e.selector);
      if (label) return named[side].has(label.element.selector);
      if (entries[side].has(e.selector)) return false;
      const graphic = [...upward(trees[side], e)].some((node) =>
        graphicTags.has(node.tag),
      );
      if (!graphic && !isPart(side, e)) return true;
      return [...upward(trees[side], e)].some(
        (node) =>
          node !== e &&
          holds.has(node.selector) &&
          (isNamed(side, node) || node.tag === "label"),
      );
    });
  };

  return {
    differences,
    regions: [...lists.values()].map(({ pair, design, app }) => ({
      pair,
      label: design.length || app.length ? labelOf(pair) : "",
      design: listText(design),
      app: listText(app),
      designSummary: listText(design, SHOWN) || null,
      appSummary: listText(app, SHOWN) || null,
      major: design.some((entry) => entry.kind !== "text"),
    })),
    covers,
    visibleText,
  };
}
