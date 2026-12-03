/**
 * `check`'s side of the repeated-change question: compare this run's
 * repeated containers with the before record's, write
 * `repeated-changes.json` and before/after crops into the run directory.
 * Never throws: missing pixels degrade to geometry, anything else warns.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { tupleCoordinate, tupleCoordinateKey } from "../baseline/coordinate.js";
import type { BaselineRecord } from "../baseline/schema.js";
import type { CheckTuple, Rect } from "../checks/types.js";
import type { RepeatedChangeSettings } from "../schemas/project.js";
import type { RulingResolution } from "../schemas/ruling.js";
import {
  detectRepeatedChanges,
  type RepeatedChange,
  type RepeatedChangeTuple,
  repeatedChangeSchema,
} from "./repeated-change.js";
import {
  type PixelSource,
  readRepeatedEvidence,
  screenshotMapping,
  signedContainers,
} from "./repeated-evidence.js";

/** Crops shown to a person are at most this wide. */
const cropMaxWidth = 1200;

/** Cut a CSS rect out of a pixel source, downscaled to at most 1200px wide. */
export function cropSource(source: PixelSource, rect: Rect): PNG | undefined {
  const x = Math.max(0, Math.floor(rect.x * source.scale - source.offset.x));
  const y = Math.max(0, Math.floor(rect.y * source.scale - source.offset.y));
  const width = Math.min(
    source.image.width - x,
    Math.ceil(rect.width * source.scale),
  );
  const height = Math.min(
    source.image.height - y,
    Math.ceil(rect.height * source.scale),
  );
  if (width <= 0 || height <= 0) return undefined;
  const factor = Math.max(1, width / cropMaxWidth);
  const out = new PNG({
    width: Math.max(1, Math.floor(width / factor)),
    height: Math.max(1, Math.floor(height / factor)),
  });
  for (let row = 0; row < out.height; row += 1)
    for (let column = 0; column < out.width; column += 1) {
      const from =
        (source.image.width * (y + Math.floor(row * factor)) +
          x +
          Math.floor(column * factor)) <<
        2;
      const to = (out.width * row + column) << 2;
      for (let channel = 0; channel < 4; channel += 1)
        out.data[to + channel] = source.image.data[from + channel] ?? 0;
    }
  return out;
}

const slug = (value: string) => value.replace(/[^A-Za-z0-9._-]+/g, "_");

/** Does a summary finding's `where` name this tuple's coordinate? */
function sameCoordinate(where: string, tuple: CheckTuple): boolean {
  if (where === tupleCoordinateKey(tupleCoordinate(tuple))) return true;
  const [state, viewport, scheme] = where.split("/");
  return (
    state === tuple.state &&
    viewport === tuple.viewport &&
    (scheme === undefined ||
      tuple.colorScheme === undefined ||
      scheme.split("#")[0] === tuple.colorScheme)
  );
}

export async function writeRepeatedChanges(options: {
  stateProjectDirectory: string;
  flow: string;
  runDirectory: string;
  tuples: readonly CheckTuple[];
  before: BaselineRecord;
  newFindings: ReadonlyArray<{ where: string; selector?: string | undefined }>;
  rulings: readonly RulingResolution[];
  settings: RepeatedChangeSettings;
}): Promise<string | undefined> {
  if (!options.settings.enabled) return undefined;
  const path = join(options.runDirectory, "repeated-changes.json");
  const inputs: Array<RepeatedChangeTuple & { tuple: CheckTuple }> = [];
  for (const tuple of options.tuples) {
    if (tuple.failure !== undefined) continue;
    const after = signedContainers(tuple.observations);
    if (!after.length) continue;
    const key = tupleCoordinateKey(tupleCoordinate(tuple));
    const before = options.before.tuples.find(
      (candidate) => tupleCoordinateKey(candidate) === key,
    );
    if (!before?.repeatedContainers?.length) continue;
    const observations = tuple.observations;
    const afterPixels = new Map<string, PixelSource>();
    if (observations && tuple.screenshotPath)
      try {
        const image = PNG.sync.read(
          await readFile(join(options.runDirectory, tuple.screenshotPath)),
        );
        for (const container of after)
          afterPixels.set(container.selector, {
            image,
            ...screenshotMapping(observations, image, {
              selector: container.selector,
              rect: container.rect as Rect,
            }),
          });
      } catch {
        /* No after pixels: geometry stands in. */
      }
    const elements = observations?.elements ?? [];
    inputs.push({
      tuple,
      coordinate: {
        state: tuple.state,
        viewport: tuple.viewport,
        ...(tuple.colorSchemeAxis && tuple.colorScheme
          ? { colorScheme: tuple.colorScheme }
          : {}),
      },
      before: before.repeatedContainers,
      after,
      beforePixels: await readRepeatedEvidence(
        options.stateProjectDirectory,
        before.repeatedEvidence,
      ),
      afterPixels,
      findingRects: options.newFindings
        .filter(
          (finding) =>
            finding.selector !== undefined &&
            sameCoordinate(finding.where, tuple),
        )
        .flatMap((finding) =>
          elements
            .filter((e) => e.visible && e.selector === finding.selector)
            .map((e) => e.rect),
        ),
    });
  }
  const changes: RepeatedChange[] = detectRepeatedChanges({
    flow: options.flow,
    tuples: inputs,
    rulings: options.rulings,
    settings: options.settings,
  });
  for (const change of changes)
    for (const occurrence of change.occurrences) {
      const input = inputs.find(
        (candidate) =>
          candidate.coordinate.state === occurrence.coordinate.state &&
          candidate.coordinate.viewport === occurrence.coordinate.viewport &&
          candidate.coordinate.colorScheme ===
            occurrence.coordinate.colorScheme,
      );
      if (!input) continue;
      const stem = [
        change.id,
        slug(input.tuple.state),
        slug(input.tuple.viewport),
        ...(occurrence.coordinate.colorScheme
          ? [occurrence.coordinate.colorScheme]
          : []),
      ].join("--");
      const crops: { before?: string; after?: string } = {};
      for (const [side, source, rect] of [
        [
          "before",
          input.beforePixels?.get(change.container.selector),
          occurrence.beforeRect,
        ],
        [
          "after",
          input.afterPixels?.get(change.container.selector),
          occurrence.afterRect,
        ],
      ] as const) {
        const png = source && cropSource(source, rect);
        if (!png) continue;
        const relative = `repeated-changes/${stem}-${side}.png`;
        await mkdir(join(options.runDirectory, "repeated-changes"), {
          recursive: true,
        });
        await writeFile(
          join(options.runDirectory, relative),
          PNG.sync.write(png),
        );
        crops[side] = relative;
      }
      if (crops.before || crops.after) occurrence.crops = crops;
    }
  await writeFile(
    path,
    `${JSON.stringify(repeatedChangeSchema.array().parse(changes), null, 2)}\n`,
  );
  return path;
}
