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
import type { BaselineRecord, BaselineTuple } from "../baseline/schema.js";
import type { CheckTuple } from "../checks/types.js";
import { screenshotPlacement, union } from "../review/crops.js";
import { receiptThumbnail, thumbnailPlacement } from "./thumbnails.js";

const rectSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().positive(),
    height: z.number().positive(),
  })
  .strict();
export const baselineEvidenceSchema = z
  .object({
    version: z.literal(1),
    flow: z.string(),
    coordinate: z.string(),
    commit: z.string(),
    tree: z.string().optional(),
    configHash: z.string(),
    engine: z.string(),
    entries: z.array(
      z
        .object({
          fingerprint: z.string(),
          aliases: z.array(z.string()),
          png: z.string(),
          rect: rectSchema.optional(),
          overview: z.boolean(),
          width: z.number().positive(),
          height: z.number().positive(),
          padding: z.literal(24),
          maxWidth: z.literal(360),
          maxHeight: z.literal(270),
        })
        .strict(),
    ),
  })
  .strict();
export type BaselineEvidence = z.infer<typeof baselineEvidenceSchema>;
function validateImages(evidence: BaselineEvidence) {
  for (const entry of evidence.entries) {
    const image = PNG.sync.read(Buffer.from(entry.png, "base64"));
    if (image.width > 360 || image.height > 270)
      throw new Error("oversized receipt evidence");
  }
  return evidence;
}
export async function writeBaselineEvidence(
  projectDirectory: string,
  evidence: BaselineEvidence,
) {
  validateImages(baselineEvidenceSchema.parse(evidence));
  const bytes = JSON.stringify(evidence);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const root = await commonStateDirectory(projectDirectory, "receipt-evidence");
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
export async function readBaselineEvidence(
  projectDirectory: string,
  hash: string,
) {
  if (!/^[a-f0-9]{64}$/.test(hash)) return undefined;
  try {
    const bytes = await readFile(
      join(
        await commonStateDirectory(projectDirectory, "receipt-evidence"),
        `${hash}.json`,
      ),
      "utf8",
    );
    if (createHash("sha256").update(bytes).digest("hex") !== hash)
      return undefined;
    return validateImages(baselineEvidenceSchema.parse(JSON.parse(bytes)));
  } catch {
    return undefined;
  }
}
/** Called before the historical capture's detached worktree can disappear. */
export async function retainTupleEvidence(options: {
  projectDirectory: string;
  flow: string;
  runDirectory: string;
  tuple: CheckTuple;
  baseline: BaselineTuple;
  record: Pick<BaselineRecord, "commit" | "tree" | "configHash">;
}) {
  const { tuple, baseline } = options;
  if (!baseline.findings.length || !tuple.screenshotPath) return undefined;
  const source = await readFile(
    join(options.runDirectory, tuple.screenshotPath),
  );
  const decoded = PNG.sync.read(source);
  const entries = baseline.findings.flatMap((finding) => {
    const observations = tuple.observations;
    const rect =
      observations &&
      union(
        observations.elements
          .filter((e) => e.visible && e.selector === finding.selector)
          .map((e) => screenshotPlacement(observations).rect(e)),
      );
    let png: Buffer;
    try {
      png = receiptThumbnail(decoded, rect, thumbnailPlacement(tuple));
    } catch {
      return [];
    } // A finding below a cropped screenshot has no historical pixels.
    return [
      {
        fingerprint: finding.fingerprint,
        aliases: finding.aliases,
        png: png.toString("base64"),
        ...(rect ? { rect } : {}),
        overview: !rect,
        width: tuple.width,
        height: tuple.height,
        padding: 24 as const,
        maxWidth: 360 as const,
        maxHeight: 270 as const,
      },
    ];
  });
  if (!entries.length) return undefined;
  return writeBaselineEvidence(options.projectDirectory, {
    version: 1,
    flow: options.flow,
    coordinate: tupleCoordinateKey(tupleCoordinate(tuple)),
    commit: options.record.commit,
    ...(options.record.tree ? { tree: options.record.tree } : {}),
    configHash: options.record.configHash,
    engine: engineIdentity(),
    entries,
  });
}

/** Legacy evidence is usable only from an immutable run of the exact source. */
export async function legacyTupleEvidence(options: {
  validated: import("../validation.js").ValidationResult;
  flow: import("../schemas/flow.js").Flow;
  baseline: BaselineRecord;
  tuple: BaselineTuple;
}) {
  const { completeRunNames } = await import("../capture/run-lifecycle.js");
  const { loadRunTuples } = await import("../review/artifacts.js");
  const { checksConfigHash } = await import("../baseline/config-hash.js");
  const { projectChecksConfig } = await import("../checks/project-config.js");
  const { deterministicCandidateRecords } = await import(
    "../verify/evaluate.js"
  );
  const { validated, flow, baseline, tuple } = options;
  if (checksConfigHash(validated.project.checks) !== baseline.configHash)
    return undefined;
  const root = join(
    validated.stateProjectDirectory ?? validated.projectDirectory,
    ".idiom",
    "reports",
  );
  for (const name of await completeRunNames(root)) {
    try {
      const runDirectory = join(root, name);
      const loaded = await loadRunTuples(validated, flow, runDirectory);
      if (loaded.commit !== baseline.commit) continue;
      const source = loaded.tuples.find(
        (t) =>
          tupleCoordinateKey(tupleCoordinate(t)) === tupleCoordinateKey(tuple),
      );
      if (!source || source.failure) continue;
      const candidates = deterministicCandidateRecords({
        tuples: [source],
        expectedTupleKeys: loaded.expectedTupleKeys,
        legacyColorScheme: validated.project.capture.colorScheme,
        config: await projectChecksConfig(validated),
      });
      // Prove all crop identities from the historical source, never by selector.
      if (
        !tuple.findings.every((f) =>
          candidates.some(
            (c) =>
              c.key === tupleCoordinateKey(tuple) &&
              [c.fingerprint, ...c.aliases].some((id) =>
                [f.fingerprint, ...f.aliases].includes(id),
              ),
          ),
        )
      )
        continue;
      const hash = await retainTupleEvidence({
        projectDirectory:
          validated.stateProjectDirectory ?? validated.projectDirectory,
        flow: flow.id,
        runDirectory,
        tuple: source,
        baseline: tuple,
        record: baseline,
      });
      if (hash)
        return readBaselineEvidence(
          validated.stateProjectDirectory ?? validated.projectDirectory,
          hash,
        );
    } catch {
      /* A missing or incompatible historical run cannot supply pixels. */
    }
  }
  return undefined;
}
