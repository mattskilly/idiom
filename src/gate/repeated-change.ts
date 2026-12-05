/**
 * A large change made the same way to most items of a repeated, established
 * container (a preview added to every card) changes the product's design
 * language at once. No rule lists it, so the gate asks instead of passing it
 * silently. Pure: the caller hands in inventories and decoded pixels.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  Rect,
  RepeatedContainerObservation,
  RepeatedItemSignature,
} from "../checks/types.js";
import type { RepeatedChangeSettings } from "../schemas/project.js";
import type { RulingResolution } from "../schemas/ruling.js";
import type { PixelSource } from "./repeated-evidence.js";

/** Share of the compared items that must show the same kind of change. */
export const SAME_WAY_SHARE = 0.75;
/** And at least this many items. */
export const SAME_WAY_MIN_ITEMS = 3;
/** An item's height changed: by this many CSS px... */
export const HEIGHT_DELTA_PX = 24;
/** ...or by this share of its old height. */
export const HEIGHT_DELTA_RATIO = 0.3;
/** A pixel differs when a channel moves more than this. */
export const PIXEL_TOLERANCE = 24;
/** Pixels sampled per item comparison, at most. */
const maxSamples = 200_000;

const rectSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
  })
  .strict();
const coordinateSchema = z
  .object({
    state: z.string(),
    viewport: z.string(),
    colorScheme: z.enum(["light", "dark"]).optional(),
  })
  .strict();
export type RepeatedChangeCoordinate = z.infer<typeof coordinateSchema>;

export const repeatedChangeSchema = z
  .object({
    id: z.string().regex(/^repeated-change-[a-f0-9]{12}$/),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    flow: z.string(),
    container: z
      .object({
        selector: z.string().min(1),
        kind: z.enum(["list", "table", "grid", "feed", "editor", "configured"]),
        name: z.string(),
        items: z.number().int().min(0),
      })
      .strict(),
    kinds: z.array(z.string().min(1)).min(1),
    description: z.string().min(1),
    rulings: z.array(
      z.object({ id: z.string(), wording: z.string() }).strict(),
    ),
    occurrences: z
      .array(
        z
          .object({
            coordinate: coordinateSchema,
            changedItems: z.number().int().min(0),
            comparedItems: z.number().int().min(0),
            ratio: z.number().min(0),
            measure: z.enum(["pixels", "geometry"]),
            beforeRect: rectSchema,
            afterRect: rectSchema,
            /** Run-relative before/after crops, written by `check`. */
            crops: z
              .object({
                before: z.string().optional(),
                after: z.string().optional(),
              })
              .strict()
              .optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();
export type RepeatedChange = z.infer<typeof repeatedChangeSchema>;

export type RepeatedChangeTuple = {
  coordinate: RepeatedChangeCoordinate;
  before: readonly RepeatedContainerObservation[];
  after: readonly RepeatedContainerObservation[];
  /** Retained before crops, by container selector. */
  beforePixels?: ReadonlyMap<string, PixelSource> | undefined;
  /** The current screenshot, mapped per container selector. */
  afterPixels?: ReadonlyMap<string, PixelSource> | undefined;
  /** Element rects of this coordinate's new findings (CSS px). */
  findingRects: readonly Rect[];
};

type Signed = RepeatedContainerObservation & {
  rect: Rect;
  itemSignatures: RepeatedItemSignature[];
};
const signed = (container: RepeatedContainerObservation): container is Signed =>
  container.rect !== undefined && (container.itemSignatures?.length ?? 0) > 0;

/** Every kind of change one item shows. */
export function itemChangeKinds(
  before: RepeatedItemSignature,
  after: RepeatedItemSignature,
): string[] {
  const kinds: string[] = [];
  const old = new Set(before.types);
  const now = new Set(after.types);
  for (const tag of now) if (!old.has(tag)) kinds.push(`type:+${tag}`);
  for (const tag of old) if (!now.has(tag)) kinds.push(`type:-${tag}`);
  if (after.descendants > before.descendants) kinds.push("count:+");
  if (after.descendants < before.descendants) kinds.push("count:-");
  const delta = after.rect.height - before.rect.height;
  if (
    Math.abs(delta) >= HEIGHT_DELTA_PX ||
    (before.rect.height > 0 &&
      Math.abs(delta) / before.rect.height >= HEIGHT_DELTA_RATIO)
  )
    kinds.push(delta > 0 ? "height:+" : "height:-");
  return kinds;
}

function overlapArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function pixelAt(source: PixelSource, x: number, y: number) {
  const { image } = source;
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return undefined;
  return ((image.width * y + x) << 2) >>> 0;
}

/** Differing screenshot px between one item before and after, anchored top-left. */
function itemDifference(
  before: { source: PixelSource; rect: Rect },
  after: { source: PixelSource; rect: Rect },
): number {
  const box = (side: { source: PixelSource; rect: Rect }) => ({
    x: Math.round(side.rect.x * side.source.scale - side.source.offset.x),
    y: Math.round(side.rect.y * side.source.scale - side.source.offset.y),
    width: Math.round(side.rect.width * side.source.scale),
    height: Math.round(side.rect.height * side.source.scale),
  });
  const b = box(before);
  const a = box(after);
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  if (width <= 0 || height <= 0) return 0;
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / maxSamples)));
  let differing = 0;
  for (let y = 0; y < height; y += step)
    for (let x = 0; x < width; x += step) {
      const inBefore = x < b.width && y < b.height;
      const inAfter = x < a.width && y < a.height;
      if (!inBefore && !inAfter) continue;
      const pb = inBefore
        ? pixelAt(before.source, b.x + x, b.y + y)
        : undefined;
      const pa = inAfter ? pixelAt(after.source, a.x + x, a.y + y) : undefined;
      if (pb === undefined || pa === undefined) {
        differing += step * step;
        continue;
      }
      const db = before.source.image.data;
      const da = after.source.image.data;
      let delta = 0;
      for (let channel = 0; channel < 4; channel += 1)
        delta = Math.max(
          delta,
          Math.abs((db[pb + channel] ?? 0) - (da[pa + channel] ?? 0)),
        );
      if (delta > PIXEL_TOLERANCE) differing += step * step;
    }
  return differing;
}

const tagNouns: Record<string, string> = {
  img: "a preview image",
  picture: "a picture",
  svg: "an svg graphic",
  canvas: "a canvas",
  video: "a video",
  iframe: "an embedded frame",
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function describe(
  kinds: string[],
  counts: Map<string, number>,
  compared: number,
  heightDeltas: number[],
): string {
  const of = (kind: string) => `${counts.get(kind) ?? 0} of ${compared} items`;
  const parts: string[] = [];
  // What was added or removed reads first; size, then counts follow.
  const rank = (kind: string) =>
    kind.startsWith("type:") ? 0 : kind.startsWith("height:") ? 1 : 2;
  for (const kind of [...kinds].sort((a, b) => rank(a) - rank(b))) {
    const type = /^type:([+-])(.+)$/.exec(kind);
    if (type) {
      const tag = type[2] as string;
      const noun = tagNouns[tag] ?? `a ${tag} element`;
      parts.push(
        `${noun} (\`${tag}\`) was ${type[1] === "+" ? "added to" : "removed from"} ${of(kind)}`,
      );
    } else if (kind === "count:+" || kind === "count:-")
      parts.push(
        `${kind === "count:+" ? "more" : "fewer"} elements in ${of(kind)}`,
      );
    else {
      const delta = Math.round(median(heightDeltas));
      parts.push(
        `item height ${delta >= 0 ? "+" : ""}${delta}px (median) in ${of(kind)}`,
      );
    }
  }
  return parts.join("; ");
}

export function repeatedChangeFingerprint(
  flow: string,
  selector: string,
  kinds: readonly string[],
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "idiom-repeated-change-v1",
        flow,
        selector,
        [...kinds].sort(),
      ]),
    )
    .digest("hex");
}

/** Recorded rulings that speak to a container: by selector, or by its name. */
export function matchingRulings(
  container: { selector: string; name: string },
  rulings: readonly RulingResolution[],
): Array<{ id: string; wording: string }> {
  const name = container.name.trim().toLowerCase();
  return rulings
    .filter(
      (ruling) =>
        ruling.outcome === "rule" &&
        (ruling.selector === container.selector ||
          (name.length >= 3 &&
            [ruling.wording ?? "", ruling.choiceKey].some((text) =>
              text.toLowerCase().includes(name),
            ))),
    )
    .map((ruling) => ({
      id: ruling.id,
      wording: ruling.wording ?? ruling.choiceKey,
    }));
}

export function detectRepeatedChanges(input: {
  flow: string;
  tuples: readonly RepeatedChangeTuple[];
  rulings: readonly RulingResolution[];
  settings: RepeatedChangeSettings;
}): RepeatedChange[] {
  if (!input.settings.enabled) return [];
  const changes = new Map<string, RepeatedChange>();
  for (const tuple of input.tuples)
    for (const after of tuple.after) {
      if (!signed(after)) continue;
      const before = tuple.before.find(
        (candidate) =>
          candidate.selector === after.selector &&
          candidate.kind === after.kind,
      );
      if (!before || !signed(before)) continue;
      const compared = after.itemSignatures.length;
      const pairs = Math.min(before.itemSignatures.length, compared);
      const perItem: string[][] = [];
      const counts = new Map<string, number>();
      for (let index = 0; index < pairs; index += 1) {
        const kinds = itemChangeKinds(
          before.itemSignatures[index] as RepeatedItemSignature,
          after.itemSignatures[index] as RepeatedItemSignature,
        );
        perItem.push(kinds);
        for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
      }
      const qualifying = [...counts]
        .filter(
          ([, count]) =>
            count >= SAME_WAY_MIN_ITEMS && count >= SAME_WAY_SHARE * compared,
        )
        .map(([kind]) => kind)
        .sort();
      if (!qualifying.length) continue;
      const changed = perItem.flatMap((kinds, index) =>
        kinds.some((kind) => qualifying.includes(kind)) ? [index] : [],
      );
      // A new finding on the container already explains the change.
      if (
        tuple.findingRects.some(
          (rect) =>
            rect.width * rect.height > 0 &&
            overlapArea(rect, after.rect) >= 0.5 * rect.width * rect.height,
        )
      )
        continue;
      const beforeSource = tuple.beforePixels?.get(before.selector);
      const afterSource = tuple.afterPixels?.get(after.selector);
      let ratio: number;
      let measure: "pixels" | "geometry";
      if (beforeSource && afterSource) {
        let differing = 0;
        for (const index of changed)
          differing += itemDifference(
            {
              source: beforeSource,
              rect: (before.itemSignatures[index] as RepeatedItemSignature)
                .rect,
            },
            {
              source: afterSource,
              rect: (after.itemSignatures[index] as RepeatedItemSignature).rect,
            },
          );
        const area =
          before.rect.width *
          before.rect.height *
          beforeSource.scale *
          beforeSource.scale;
        ratio = area > 0 ? differing / area : 0;
        measure = "pixels";
      } else {
        let delta = 0;
        for (const index of changed) {
          const b = (before.itemSignatures[index] as RepeatedItemSignature)
            .rect;
          const a = (after.itemSignatures[index] as RepeatedItemSignature).rect;
          delta += Math.abs(a.width * a.height - b.width * b.height);
        }
        const area = before.rect.width * before.rect.height;
        ratio = area > 0 ? delta / area : 0;
        measure = "geometry";
      }
      if (!(ratio > input.settings.minAreaRatio)) continue;
      const fingerprint = repeatedChangeFingerprint(
        input.flow,
        after.selector,
        qualifying,
      );
      const occurrence = {
        coordinate: tuple.coordinate,
        changedItems: changed.length,
        comparedItems: compared,
        ratio,
        measure,
        beforeRect: before.rect,
        afterRect: after.rect,
      };
      const existing = changes.get(fingerprint);
      if (existing) {
        existing.occurrences.push(occurrence);
        continue;
      }
      changes.set(fingerprint, {
        id: `repeated-change-${fingerprint.slice(0, 12)}`,
        fingerprint,
        flow: input.flow,
        container: {
          selector: after.selector,
          kind: after.kind,
          name: after.name,
          items: after.items,
        },
        kinds: qualifying,
        description: describe(
          qualifying,
          counts,
          compared,
          changed.map(
            (index) =>
              (after.itemSignatures[index] as RepeatedItemSignature).rect
                .height -
              (before.itemSignatures[index] as RepeatedItemSignature).rect
                .height,
          ),
        ),
        rulings: matchingRulings(after, input.rulings),
        occurrences: [occurrence],
      });
    }
  return [...changes.values()];
}
