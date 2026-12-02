import { isDeepStrictEqual } from "node:util";

/**
 * A parsed TOML value as plain data. Parsers differ in object shape:
 * smol-toml 1.9 returns null-prototype tables where 1.8 returned plain
 * objects, so a deep-strict comparison against a literal (or across versions)
 * sees a change that isn't there. Dates (TomlDate extends Date) pass through.
 */
export function plainToml(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plainToml);
  if (value instanceof Date || value === null || typeof value !== "object")
    return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, plainToml(entry)]),
  );
}

/** Whether two parsed TOML values mean the same configuration. */
export const sameToml = (a: unknown, b: unknown): boolean =>
  isDeepStrictEqual(plainToml(a), plainToml(b));
