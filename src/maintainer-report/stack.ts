import { realpathSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReportCrash } from "../schemas/maintainer-report.js";
import { IDIOM_PACKAGE_ROOT } from "../version.js";

const MAX_FRAMES = 30;
const SAFE_NAME = /^[\w$.<> ]{1,80}$/;

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function filePath(location: string): string | undefined {
  if (location.startsWith("file://")) {
    try {
      return fileURLToPath(location);
    } catch {
      return undefined;
    }
  }
  if (location.startsWith("/") || /^[A-Za-z]:[\\/]/.test(location))
    return location;
  return undefined;
}

/** Inside the Idiom package and not one of its dependencies. */
function inside(root: string, path: string): boolean {
  const within = relative(root, real(path));
  return (
    within !== "" &&
    !within.startsWith("..") &&
    !within.startsWith(sep) &&
    !within.split(/[\\/]/).includes("node_modules")
  );
}

/**
 * The error's class and its stack with only frames inside the Idiom package,
 * each reduced to `at <fn> (<basename>:<line>:<col>)`. The message line and
 * every other frame are dropped: they can carry paths, URLs or project text.
 */
export function sanitizeStack(
  error: unknown,
  packageRoot: string = IDIOM_PACKAGE_ROOT,
): Pick<ReportCrash, "errorClass" | "stack"> {
  const name = (error as { constructor?: { name?: unknown } } | null)
    ?.constructor?.name;
  const errorClass = (
    typeof name === "string" && name !== "" ? name : typeof error
  ).slice(0, 80);
  const root = real(packageRoot);
  const stack: string[] = [];
  const text =
    typeof (error as { stack?: unknown } | null)?.stack === "string"
      ? ((error as { stack: string }).stack ?? "")
      : "";
  for (const line of text.split("\n")) {
    if (stack.length >= MAX_FRAMES) break;
    const frame = /^\s*at (?:(.*?) \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(line);
    if (!frame) continue;
    const [, fn, location = "", row, column] = frame;
    const path = filePath(location);
    if (path === undefined || !inside(root, path)) continue;
    const label =
      fn !== undefined && SAFE_NAME.test(fn) ? fn.trim() : "<anonymous>";
    stack.push(
      `at ${label} (${basename(path)}:${row}:${column})`.slice(0, 200),
    );
  }
  return { errorClass, stack };
}
