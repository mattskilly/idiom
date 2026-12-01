import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Rating, ratingSchema } from "../schemas/rating.js";

/** Where a project's ratings live; committed, like decisions. */
export function ratingsPath(home: string): string {
  return join(home, ".idiom", "ratings.jsonl");
}

/** A finding's rating identity: its cross-run fingerprint, else its id. */
export function ratingKey(finding: {
  id: string;
  fingerprint: string;
}): string {
  return finding.fingerprint === "" ? `id:${finding.id}` : finding.fingerprint;
}

type Line = { raw: string; rating?: Rating };

async function readLines(path: string): Promise<Line[]> {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return source
    .split("\n")
    .filter((raw) => raw.trim() !== "")
    .map((raw) => {
      try {
        const parsed = ratingSchema.safeParse(JSON.parse(raw));
        return parsed.success ? { raw, rating: parsed.data } : { raw };
      } catch {
        return { raw };
      }
    });
}

/**
 * Every rating on record, one per finding (the last line wins: a merge can
 * leave two). Unreadable lines are skipped and counted, never fatal.
 */
export async function readRatings(
  home: string,
): Promise<{ ratings: Rating[]; skipped: number }> {
  const lines = await readLines(ratingsPath(home));
  const byKey = new Map<string, Rating>();
  let skipped = 0;
  for (const line of lines) {
    if (line.rating === undefined) {
      skipped += 1;
      continue;
    }
    const key = ratingKey(line.rating.finding);
    byKey.delete(key);
    byKey.set(key, line.rating);
  }
  return { ratings: [...byKey.values()], skipped };
}

/**
 * Records one rating, replacing any earlier answer for the same finding.
 * The file is rewritten atomically; lines this version cannot read are kept.
 */
export async function recordRating(
  home: string,
  rating: Rating,
): Promise<void> {
  const path = ratingsPath(home);
  const record = ratingSchema.parse(rating);
  const key = ratingKey(record.finding);
  const kept = (await readLines(path))
    .filter(
      (line) =>
        line.rating === undefined || ratingKey(line.rating.finding) !== key,
    )
    .map((line) => line.raw);
  kept.push(JSON.stringify(record));
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temporary, `${kept.join("\n")}\n`, "utf8");
  await rename(temporary, path);
}

export type RatingTotal = {
  rule: string;
  real: number;
  wrong: number;
  unsure: number;
};

/** Real, wrong and unsure totals per rule, sorted by rule. */
export function ratingTotals(
  ratings: readonly Rating[],
  ruleOf: (rating: Rating) => string = (rating) => rating.rule ?? "critique",
): RatingTotal[] {
  const totals = new Map<string, RatingTotal>();
  for (const rating of ratings) {
    const rule = ruleOf(rating);
    const entry = totals.get(rule) ?? { rule, real: 0, wrong: 0, unsure: 0 };
    entry[rating.answer] += 1;
    totals.set(rule, entry);
  }
  return [...totals.values()].sort((left, right) =>
    left.rule.localeCompare(right.rule),
  );
}
