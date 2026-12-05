import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod";
import { commonStateDirectory } from "../../baseline/base-cache.js";
import { withFileLock } from "../../baseline/lock.js";
import { type GitRead, readGit } from "../../changed/git.js";
import { IdiomError } from "../../errors.js";
import { atomicWrite } from "../write.js";
import {
  type Anchor,
  anchorsFileSchema,
  type CorrectionProposal,
  type Delivery,
  deliveryFileSchema,
  type QueueFile,
  queueFileSchema,
  type ScanMarker,
} from "./schema.js";

/** Anchors kept per project; older ones are dropped and noted by the scan. */
export const MAX_ANCHORS = 200;

/** `<git common dir>/idiom/corrections/<project key>`, shared by worktrees. */
export async function correctionsDirectory(
  projectDirectory: string,
  git: GitRead = readGit,
): Promise<string> {
  return commonStateDirectory(projectDirectory, "corrections", git);
}

async function readValidated<T>(
  path: string,
  schema: z.ZodType<T>,
  empty: T,
): Promise<T> {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw new IdiomError(
      `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new IdiomError(
      `${path} is damaged (malformed JSON); delete it to start correction learning over`,
    );
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new IdiomError(
      `${path} is damaged (${parsed.error.issues[0]?.message ?? "invalid"}); delete it to start correction learning over`,
    );
  return parsed.data;
}

const write = (path: string, value: unknown) =>
  atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);

export async function readAnchors(directory: string): Promise<Anchor[]> {
  return (
    await readValidated(join(directory, "anchors.json"), anchorsFileSchema, {
      version: 1,
      anchors: [],
    })
  ).anchors;
}

export async function writeAnchors(
  directory: string,
  anchors: Anchor[],
): Promise<void> {
  await write(join(directory, "anchors.json"), {
    version: 1,
    anchors: anchors.slice(0, MAX_ANCHORS),
  });
}

export function readQueueFile(directory: string): Promise<QueueFile> {
  return readValidated(join(directory, "queue.json"), queueFileSchema, {
    version: 1,
    proposals: [],
  });
}

export async function readQueue(
  directory: string,
): Promise<CorrectionProposal[]> {
  return (await readQueueFile(directory)).proposals;
}

/**
 * Write the pending queue. A scan passes what it read and noted; any other
 * writer (an answer leaving the queue) keeps the last scan's marker.
 */
export async function writeQueue(
  directory: string,
  proposals: CorrectionProposal[],
  scan?: { scanned: ScanMarker; diagnostics: string[] },
): Promise<void> {
  const kept =
    scan ??
    (({ scanned, diagnostics }) =>
      scanned === undefined ? undefined : { scanned, diagnostics })(
      await readQueueFile(directory),
    );
  await write(join(directory, "queue.json"), {
    version: 1,
    proposals,
    ...(kept === undefined ? {} : kept),
  });
}

/** sha256 of anchors.json's bytes; a fixed digest when there is none. */
export async function anchorsDigest(directory: string): Promise<string> {
  let bytes = "";
  try {
    bytes = await readFile(join(directory, "anchors.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return createHash("sha256").update(bytes).digest("hex");
}

export async function readDelivery(directory: string): Promise<Delivery> {
  return readValidated(join(directory, "delivery.json"), deliveryFileSchema, {
    version: 1,
    shownAt: {},
  });
}

export async function writeDelivery(
  directory: string,
  delivery: Delivery,
): Promise<void> {
  await write(join(directory, "delivery.json"), delivery);
}

/** Every read-modify-write of the corrections state holds this lock. */
export function withCorrectionsLock<T>(
  directory: string,
  work: () => Promise<T>,
): Promise<T> {
  return withFileLock(
    join(directory, "corrections.lock"),
    {
      waitMs: 15_000,
      staleMs: 120_000,
      pollMs: 50,
      describe: "correction learning",
    },
    work,
  );
}
