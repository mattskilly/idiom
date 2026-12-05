import { readFile } from "node:fs/promises";
import { posix, resolve, win32 } from "node:path";

const CONFIG_NAMES = [
  "playwright.config.ts",
  "playwright.config.mts",
  "playwright.config.cts",
  "playwright.config.js",
  "playwright.config.mjs",
  "playwright.config.cjs",
];

/** `storageState: 'path'`, with no template interpolation. */
const LITERAL = /storageState\s*:\s*(['"`])([^'"`$]+)\1/;
/** `storageState: authFile` (or the `storageState,` shorthand). */
const IDENTIFIER = /storageState\s*(?::\s*([A-Za-z_$][\w$]*)\s*)?[,}\n]/g;

/** A project-relative POSIX path, or undefined when absolute or escaping. */
function projectRelative(path: string): string | undefined {
  const portable = path.trim().replaceAll("\\", "/");
  if (portable === "" || posix.isAbsolute(portable) || win32.isAbsolute(path))
    return undefined;
  const normalized = posix.normalize(portable);
  if (normalized === ".." || normalized.startsWith("../")) return undefined;
  return normalized;
}

/** The literal a `const name = …` declaration assigns, one level deep. */
function constantValue(source: string, name: string): string | undefined {
  const escaped = name.replaceAll("$", "\\$");
  const declaration = new RegExp(
    `(?:const|let|var)\\s+${escaped}\\s*=\\s*([^;\\n]+)`,
  ).exec(source)?.[1];
  if (declaration === undefined) return undefined;
  const literal = /^\s*(['"`])([^'"`$]+)\1\s*$/.exec(declaration)?.[2];
  if (literal !== undefined) return literal;
  // path.join(__dirname, '…') / path.resolve(__dirname, '…') with one segment.
  return /^\s*(?:path\.)?(?:join|resolve)\(\s*(?:__dirname|import\.meta\.dirname)\s*,\s*(['"`])([^'"`$]+)\1\s*\)\s*$/.exec(
    declaration,
  )?.[2];
}

/**
 * The Playwright storage-state path a project's `playwright.config.*`
 * declares, read as text and never executed. Undefined when no config
 * declares one, or the path is absolute or leaves the project.
 */
export async function detectPlaywrightStorageState(
  directory: string,
): Promise<{ path: string; config: string } | undefined> {
  for (const config of CONFIG_NAMES) {
    let source: string;
    try {
      source = await readFile(resolve(directory, config), "utf8");
    } catch {
      continue;
    }
    const literal = LITERAL.exec(source)?.[2];
    const candidates = literal === undefined ? [] : [literal];
    for (const match of source.matchAll(IDENTIFIER)) {
      const value = constantValue(source, match[1] ?? "storageState");
      if (value !== undefined) candidates.push(value);
    }
    for (const candidate of candidates) {
      const path = projectRelative(candidate);
      if (path !== undefined) return { path, config };
    }
  }
  return undefined;
}
