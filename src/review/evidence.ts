import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  actionTimelineArtifactSchema,
  observationArtifactSchema,
} from "../checks/artifact-schema.js";
import type { CheckTuple } from "../checks/types.js";
import { IdiomError } from "../errors.js";

/**
 * A loaded run's per-tuple evidence (observations, action timelines, axe
 * results) stays parked in the run directory. Each tuple reads its own files
 * on demand through one small, count-bounded cache, so the check phase holds
 * a constant number of tuples' evidence however many states the flow has.
 */
export type EvidenceKind = "observations" | "timelines" | "axe";

/** Three kinds for four tuples: a tuple and its nearest counterparts. */
export const EVIDENCE_CACHE_ENTRIES = 12;

let capacity = EVIDENCE_CACHE_ENTRIES;
/** Access-ordered: the first key is the least recently used. */
const cache = new Map<string, unknown>();
let scopes = 0;

/**
 * A fresh cache scope for one run load. Keys carry the scope, so a later load
 * re-reads files that changed on disk since an earlier load parsed them.
 */
export function newEvidenceScope(): number {
  scopes += 1;
  return scopes;
}

export function parseAxe(value: unknown, path: string): unknown {
  if (
    value === null ||
    typeof value !== "object" ||
    !Array.isArray((value as { violations?: unknown }).violations)
  ) {
    throw new IdiomError(
      `invalid axe results in ${path}: violations must be an array`,
    );
  }
  for (const [index, violation] of (
    value as { violations: unknown[] }
  ).violations.entries()) {
    if (
      violation === null ||
      typeof violation !== "object" ||
      typeof (violation as { id?: unknown }).id !== "string" ||
      !Array.isArray((violation as { nodes?: unknown }).nodes)
    ) {
      throw new IdiomError(
        `invalid axe results in ${path}: violations[${index}] must have an id and nodes array`,
      );
    }
  }
  return value;
}

export function parseTimelines(value: unknown, path: string) {
  const parsed = actionTimelineArtifactSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new IdiomError(
      `invalid action timelines in ${path}: ${issues}; recapture the flow`,
    );
  }
  return parsed.data;
}

export function parseObservations(value: unknown, path: string) {
  const parsed = observationArtifactSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new IdiomError(
      `invalid observations in ${path}: ${issues}; recapture the flow`,
    );
  }
  return parsed.data;
}

function parse(kind: EvidenceKind, value: unknown, path: string): unknown {
  return kind === "observations"
    ? parseObservations(value, path)
    : kind === "timelines"
      ? parseTimelines(value, path)
      : parseAxe(value, path);
}

function readError(path: string, error: unknown): IdiomError {
  return new IdiomError(
    `cannot read capture artifact ${path}: ${error instanceof Error ? error.message : String(error)}`,
  );
}

/** One tuple's parsed and validated evidence, read through the cache. */
export function loadEvidenceSync(
  kind: EvidenceKind,
  path: string,
  scope = 0,
): unknown {
  const key = `${scope}\0${kind}\0${path}`;
  if (cache.has(key)) {
    const value = cache.get(key);
    cache.delete(key);
    cache.set(key, value);
    return value;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw readError(path, error);
  }
  const value = parse(kind, raw, path);
  cache.set(key, value);
  while (cache.size > capacity) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return value;
}

/** Reads, parses and validates one evidence file, bypassing the cache. */
export async function readEvidence(
  kind: EvidenceKind,
  path: string,
): Promise<unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw readError(path, error);
  }
  return parse(kind, raw, path);
}

/**
 * Gives `tuple[kind]` an enumerable accessor that reads the file on demand.
 * Enumerable, so `{ ...tuple }` copies still carry the evidence; assigning
 * replaces the accessor with a plain value.
 */
export function defineLazyEvidence(
  tuple: CheckTuple,
  kind: EvidenceKind,
  path: string,
  scope: number,
): void {
  Object.defineProperty(tuple, kind, {
    enumerable: true,
    configurable: true,
    get: () => loadEvidenceSync(kind, path, scope),
    set(value: unknown) {
      Object.defineProperty(tuple, kind, {
        enumerable: true,
        configurable: true,
        writable: true,
        value,
      });
    },
  });
}

/** Tests: empties the cache. */
export function clearEvidenceCache(): void {
  cache.clear();
}

/** Tests: how many parsed evidence files the cache holds. */
export function evidenceCacheSize(): number {
  return cache.size;
}

/** Tests: bounds the cache to `entries` (at least 1); restores with no argument. */
export function setEvidenceCacheEntries(
  entries = EVIDENCE_CACHE_ENTRIES,
): void {
  capacity = Math.max(1, Math.floor(entries));
  cache.clear();
}
