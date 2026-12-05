/**
 * Before-pixels for the repeated-change question. A base record often comes
 * from the base cache or a committed baseline whose capture run is gone, so
 * full-resolution crops of each signed repeated container are retained in
 * the common state directory, keyed by content hash (like receipt evidence).
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { z } from "zod";
import {
  commonStateDirectory,
  engineIdentity,
} from "../baseline/base-cache.js";
import { tupleCoordinate, tupleCoordinateKey } from "../baseline/coordinate.js";
import type { BaselineRecord } from "../baseline/schema.js";
import { screenshotScale } from "../capture/media-bands.js";
import type {
  CheckTuple,
  ObservationArtifact,
  Rect,
  RepeatedContainerObservation,
} from "../checks/types.js";
import { cropBounds, screenshotPlacement } from "../review/crops.js";

/** Crops larger than this (screenshot px) are not retained. */
const maxWidth = 2000;
const maxHeight = 4000;

const pointSchema = z
  .object({ x: z.number().finite(), y: z.number().finite() })
  .strict();
export const repeatedEvidenceSchema = z
  .object({
    version: z.literal(1),
    flow: z.string(),
    coordinate: z.string(),
    commit: z.string(),
    configHash: z.string(),
    engine: z.string(),
    containers: z.array(
      z
        .object({
          selector: z.string().min(1),
          /** Device px per CSS px. */
          scale: z.number().positive(),
          /** CSS rect (x, y) maps to crop px (x·scale − offset.x, y·scale − offset.y). */
          offset: pointSchema,
          png: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
export type RepeatedEvidence = z.infer<typeof repeatedEvidenceSchema>;

/** Decoded pixels and how CSS px map onto them. */
export type PixelSource = {
  image: { width: number; height: number; data: Buffer | Uint8Array };
  scale: number;
  offset: { x: number; y: number };
};

/** The containers a baseline keeps: those carrying per-item signatures. */
export function signedContainers(
  observations: ObservationArtifact | undefined,
): RepeatedContainerObservation[] {
  if (observations?.version !== 2) return [];
  return (observations.repeatedContainers ?? [])
    .filter((container) => container.rect && container.itemSignatures?.length)
    .slice(0, 30);
}

/**
 * How a tuple's CSS rects map onto its stored screenshot: the recorded
 * scale (else width-derived) and, for a container re-measured at screenshot
 * time, the drift since observing.
 */
export function screenshotMapping(
  observations: ObservationArtifact,
  image: { width: number; height: number },
  container: { selector: string; rect: Rect },
): { scale: number; offset: { x: number; y: number } } {
  const placement = screenshotPlacement(observations);
  const scale =
    placement.scale ??
    screenshotScale(
      image,
      observations.viewport,
      observations.document.scrollWidth,
    );
  const placed = placement.rect(container);
  return {
    scale,
    offset: {
      x: (container.rect.x - placed.x) * scale,
      y: (container.rect.y - placed.y) * scale,
    },
  };
}

export async function writeRepeatedEvidence(
  projectDirectory: string,
  evidence: RepeatedEvidence,
): Promise<string> {
  const bytes = JSON.stringify(repeatedEvidenceSchema.parse(evidence));
  const hash = createHash("sha256").update(bytes).digest("hex");
  const root = await commonStateDirectory(
    projectDirectory,
    "repeated-evidence",
  );
  await mkdir(root, { recursive: true });
  const temp = join(root, `.${hash}-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes);
    await rename(temp, join(root, `${hash}.json`));
  } finally {
    await rm(temp, { force: true });
  }
  return hash;
}

/** Decoded container crops by selector; empty on any failure. */
export async function readRepeatedEvidence(
  projectDirectory: string,
  hash: string | undefined,
): Promise<Map<string, PixelSource>> {
  const result = new Map<string, PixelSource>();
  if (hash === undefined || !/^[a-f0-9]{64}$/.test(hash)) return result;
  try {
    const bytes = await readFile(
      join(
        await commonStateDirectory(projectDirectory, "repeated-evidence"),
        `${hash}.json`,
      ),
      "utf8",
    );
    if (createHash("sha256").update(bytes).digest("hex") !== hash)
      return result;
    const evidence = repeatedEvidenceSchema.parse(JSON.parse(bytes));
    for (const container of evidence.containers)
      result.set(container.selector, {
        image: PNG.sync.read(Buffer.from(container.png, "base64")),
        scale: container.scale,
        offset: container.offset,
      });
  } catch {
    result.clear();
  }
  return result;
}

/** Called while the capture run (and its screenshot) still exists. */
export async function retainRepeatedEvidence(options: {
  projectDirectory: string;
  flow: string;
  runDirectory: string;
  tuple: CheckTuple;
  record: Pick<BaselineRecord, "commit" | "configHash">;
}): Promise<string | undefined> {
  const { tuple } = options;
  const observations = tuple.observations;
  const containers = signedContainers(observations);
  if (!observations || !containers.length || !tuple.screenshotPath)
    return undefined;
  const image = PNG.sync.read(
    await readFile(join(options.runDirectory, tuple.screenshotPath)),
  );
  const entries: RepeatedEvidence["containers"] = [];
  for (const container of containers) {
    const rect = container.rect as Rect;
    const { scale, offset } = screenshotMapping(observations, image, {
      selector: container.selector,
      rect,
    });
    const bounds = cropBounds(
      image,
      {
        ...rect,
        x: rect.x - offset.x / scale,
        y: rect.y - offset.y / scale,
      },
      scale,
      0,
    );
    if (!bounds || bounds.width > maxWidth || bounds.height > maxHeight)
      continue;
    const crop = new PNG({ width: bounds.width, height: bounds.height });
    PNG.bitblt(image, crop, bounds.x, bounds.y, bounds.width, bounds.height);
    entries.push({
      selector: container.selector,
      scale,
      offset: { x: offset.x + bounds.x, y: offset.y + bounds.y },
      png: PNG.sync.write(crop).toString("base64"),
    });
  }
  if (!entries.length) return undefined;
  return writeRepeatedEvidence(options.projectDirectory, {
    version: 1,
    flow: options.flow,
    coordinate: tupleCoordinateKey(tupleCoordinate(tuple)),
    commit: options.record.commit,
    configHash: options.record.configHash,
    engine: engineIdentity(),
    containers: entries,
  });
}
