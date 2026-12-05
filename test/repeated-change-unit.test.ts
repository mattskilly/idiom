import { describe, expect, test } from "vitest";
import { checksConfigHash } from "../src/baseline/config-hash.js";
import type { RepeatedContainerObservation } from "../src/checks/types.js";
import {
  detectRepeatedChanges,
  matchingRulings,
  type RepeatedChangeTuple,
} from "../src/gate/repeated-change.js";
import type { PixelSource } from "../src/gate/repeated-evidence.js";
import {
  checksConfigSchema,
  repeatedChangeSettings,
} from "../src/schemas/project.js";
import type { RulingResolution } from "../src/schemas/ruling.js";

const settings = { enabled: true, minAreaRatio: 0.1 };
const selector = "ul[aria-label=Sections]";

type Item = { height: number; types: string[]; descendants: number };
const card: Item = { height: 40, types: ["span"], descendants: 1 };
const withImage: Item = { height: 100, types: ["img", "span"], descendants: 2 };

/** A column of 200px-wide items, stacked with no gap. */
function container(items: Item[], width = 200): RepeatedContainerObservation {
  let y = 0;
  const itemSignatures = items.map((item) => {
    const rect = { x: 0, y, width: 200, height: item.height };
    y += item.height;
    return { rect, descendants: item.descendants, types: item.types };
  });
  return {
    selector,
    kind: "list",
    name: "Sections",
    items: items.length,
    rect: { x: 0, y: 0, width, height: y },
    itemSignatures,
  };
}

/** Pixels for a container: each item's top `dark` rows are black, the rest white. */
function pixels(
  observed: RepeatedContainerObservation,
  dark: (index: number) => number,
): PixelSource {
  const width = Math.ceil(observed.rect?.width ?? 0);
  const height = Math.ceil(observed.rect?.height ?? 0);
  const data = Buffer.alloc(width * height * 4, 255);
  for (const [index, item] of (observed.itemSignatures ?? []).entries())
    for (let row = 0; row < dark(index); row += 1)
      for (let column = 0; column < item.rect.width; column += 1) {
        const at = (width * (item.rect.y + row) + column) * 4;
        data[at] = data[at + 1] = data[at + 2] = 0;
      }
  return { image: { width, height, data }, scale: 1, offset: { x: 0, y: 0 } };
}

function tuple(
  before: RepeatedContainerObservation,
  after: RepeatedContainerObservation,
  options: {
    viewport?: string;
    beforeDark?: (index: number) => number;
    afterDark?: (index: number) => number;
    geometry?: boolean;
    findingRects?: RepeatedChangeTuple["findingRects"];
  } = {},
): RepeatedChangeTuple {
  return {
    coordinate: { state: "add", viewport: options.viewport ?? "wide" },
    before: [before],
    after: [after],
    ...(options.geometry
      ? {}
      : {
          beforePixels: new Map([
            [selector, pixels(before, options.beforeDark ?? (() => 0))],
          ]),
          afterPixels: new Map([
            [selector, pixels(after, options.afterDark ?? (() => 0))],
          ]),
        }),
    findingRects: options.findingRects ?? [],
  };
}

const detect = (
  tuples: RepeatedChangeTuple[],
  overrides: { rulings?: RulingResolution[]; minAreaRatio?: number } = {},
) =>
  detectRepeatedChanges({
    flow: "studio-lab",
    tuples,
    rulings: overrides.rulings ?? [],
    settings: {
      ...settings,
      ...(overrides.minAreaRatio === undefined
        ? {}
        : { minAreaRatio: overrides.minAreaRatio }),
    },
  });

const six = (item: Item) => Array.from({ length: 6 }, () => item);
const imageAdded = (options: Parameters<typeof tuple>[2] = {}) =>
  tuple(container(six(card)), container(six(withImage)), {
    afterDark: () => 60,
    ...options,
  });

describe("detectRepeatedChanges", () => {
  test("an image added to every card asks once, naming the change", () => {
    const [change, ...rest] = detect([imageAdded()]);
    expect(rest).toEqual([]);
    expect(change).toMatchObject({
      container: { selector, name: "Sections", items: 6 },
      kinds: ["count:+", "height:+", "type:+img"],
      occurrences: [{ changedItems: 6, measure: "pixels" }],
    });
    expect(change?.description).toContain("image (`img`) was added to 6 of 6");
    expect(change?.description).toContain("item height +60px");
  });

  test("the same change to 1 of 6 cards is not asked", () => {
    const after = [withImage, ...six(card).slice(1)];
    expect(
      detect([
        tuple(container(six(card)), container(after), {
          afterDark: (i) => (i === 0 ? 60 : 0),
        }),
      ]),
    ).toEqual([]);
  });

  test("a change that is not large is not asked", () => {
    // Same structure, a 1px border colour change on every card.
    const border = (i: number) => (i >= 0 ? 1 : 0);
    expect(
      detect([
        tuple(container(six(card)), container(six(card)), {
          afterDark: border,
        }),
      ]),
    ).toEqual([]);
    // Structurally the same way everywhere, but nearly no pixels move.
    const icon = { height: 40, types: ["i", "span"], descendants: 2 };
    expect(detect([tuple(container(six(card)), container(six(icon)))])).toEqual(
      [],
    );
  });

  test("minAreaRatio sets how large is large", () => {
    // 24px taller with 24 new dark rows, in a 1000px-wide container: ~0.24.
    const taller = { height: 64, types: ["img", "span"], descendants: 2 };
    const make = () =>
      tuple(container(six(card), 1000), container(six(taller), 1000), {
        afterDark: () => 24,
      });
    expect(detect([make()])).toHaveLength(1);
    expect(detect([make()], { minAreaRatio: 0.3 })).toEqual([]);
  });

  test("disabled asks nothing", () => {
    expect(
      detectRepeatedChanges({
        flow: "studio-lab",
        tuples: [imageAdded()],
        rulings: [],
        settings: { enabled: false, minAreaRatio: 0.1 },
      }),
    ).toEqual([]);
  });

  test("a new finding on the container explains the change", () => {
    expect(
      detect([
        imageAdded({ findingRects: [{ x: 10, y: 10, width: 20, height: 20 }] }),
      ]),
    ).toEqual([]);
  });

  test("without before pixels, geometry still measures the change", () => {
    expect(detect([imageAdded({ geometry: true })])).toMatchObject([
      { occurrences: [{ measure: "geometry" }] },
    ]);
  });

  test("75% and at least 3 items change the same way", () => {
    const changed = (count: number, total: number) =>
      tuple(
        container(Array.from({ length: total }, () => card)),
        container(
          Array.from({ length: total }, (_, i) =>
            i < count ? withImage : card,
          ),
        ),
        { afterDark: (i) => (i < count ? 60 : 0) },
      );
    expect(detect([changed(3, 4)])).toHaveLength(1);
    expect(detect([changed(2, 3)])).toEqual([]);
  });

  test("one question across viewports", () => {
    const changes = detect([imageAdded(), imageAdded({ viewport: "narrow" })]);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.occurrences.map((o) => o.coordinate.viewport)).toEqual([
      "wide",
      "narrow",
    ]);
  });

  test("a ruling on the container travels with the question", () => {
    const ruling = (
      overrides: Partial<RulingResolution>,
    ): RulingResolution => ({
      id: "ruling-1",
      fingerprint: "f",
      choiceKey: "card contents",
      outcome: "rule",
      wording: "Cards show an icon and name; previews only on hover.",
      recordedAt: "2026-12-02T00:00:00.000Z",
      ...overrides,
    });
    const [change] = detect([imageAdded()], {
      rulings: [ruling({ selector })],
    });
    expect(change?.rulings).toEqual([
      {
        id: "ruling-1",
        wording: "Cards show an icon and name; previews only on hover.",
      },
    ]);
    const named = { selector, name: "Sections" };
    expect(
      matchingRulings(named, [
        ruling({ wording: "Sections cards stay compact." }),
      ]),
    ).toHaveLength(1);
    expect(matchingRulings(named, [ruling({})])).toEqual([]);
  });
});

test("repeatedChange settings parse and leave baselines' config hash alone", () => {
  const configured = checksConfigSchema.parse({
    gate: { repeatedChange: { enabled: false, minAreaRatio: 0.2 } },
  });
  expect(checksConfigHash(configured)).toBe(
    checksConfigHash(checksConfigSchema.parse({})),
  );
  expect(repeatedChangeSettings({ checks: configured })).toEqual({
    enabled: false,
    minAreaRatio: 0.2,
  });
  expect(
    repeatedChangeSettings({ checks: checksConfigSchema.parse({}) }),
  ).toEqual({ enabled: true, minAreaRatio: 0.1 });
});
