import { readdir, readFile, stat } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { IdiomError } from "../errors.js";
import { type FeedbackItem, splitFeedback } from "./feedback-split.js";

const TEXT_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);

export type FeedbackImage = {
  /** As written in the feedback. */
  ref: string;
  /** Resolved against the item's file. */
  path: string;
  /** For records: relative to the project when inside it, else absolute. */
  display: string;
  missing: boolean;
};

export type SourcedFeedbackItem = Omit<FeedbackItem, "images"> & {
  /** The file the item came from, as displayed (project-relative when inside it). */
  source: string;
  images: FeedbackImage[];
};

export type FeedbackInput = {
  /** The path as given. */
  input: string;
  /** The resolved file or directory. */
  path: string;
  kind: "file" | "directory";
  files: string[];
  items: SourcedFeedbackItem[];
};

const exists = async (path: string) => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

function displayPath(path: string, projectDirectory: string): string {
  const inside = relative(projectDirectory, path);
  return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)
    ? inside
    : path;
}

/**
 * Read feedback from a file, or every `*.md`, `*.markdown` and `*.txt` file
 * at the top of a directory (sorted by name), split into items numbered per
 * file. Image references resolve against the item's file.
 */
export async function readFeedbackInput(options: {
  input: string;
  cwd: string;
  projectDirectory: string;
}): Promise<FeedbackInput> {
  const path = resolve(options.cwd, options.input);
  let kind: "file" | "directory";
  try {
    kind = (await stat(path)).isDirectory() ? "directory" : "file";
  } catch {
    throw new IdiomError(
      `--feedback ${options.input}: no such file or directory`,
    );
  }
  const files =
    kind === "file"
      ? [path]
      : (await readdir(path, { withFileTypes: true }))
          .filter(
            (entry) =>
              entry.isFile() &&
              TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase()),
          )
          .map((entry) => entry.name)
          .sort((a, b) => a.localeCompare(b))
          .map((name) => join(path, name));
  if (files.length === 0)
    throw new IdiomError(
      `--feedback ${options.input}: no .md, .markdown or .txt files in the directory`,
    );
  const items: SourcedFeedbackItem[] = [];
  for (const file of files) {
    const source = displayPath(file, options.projectDirectory);
    for (const item of splitFeedback(await readFile(file, "utf8"))) {
      const images: FeedbackImage[] = [];
      for (const ref of item.images) {
        const resolved = resolve(dirname(file), ref);
        images.push({
          ref,
          path: resolved,
          display: displayPath(resolved, options.projectDirectory),
          missing: !(await exists(resolved)),
        });
      }
      items.push({ ...item, source, images });
    }
  }
  return { input: options.input, path, kind, files, items };
}

/** A filesystem-safe slug of the input's name, for its report directory. */
export function feedbackSlug(input: FeedbackInput): string {
  const name = basename(
    input.path,
    input.kind === "file" ? extname(input.path) : "",
  );
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "feedback"
  );
}
