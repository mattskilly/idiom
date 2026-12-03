import { createHash } from "node:crypto";

/**
 * Split free-form written feedback (Markdown or plain text) into items, one
 * per note a person wrote. Pure: no file system, so the same words always
 * split the same way.
 */

export type FeedbackItem = {
  /** `item-N`, numbered within its file. */
  id: string;
  /** The 1-based line the item starts on. */
  line: number;
  /** The heading the item sits under, when there is one. */
  section?: string | undefined;
  /** The item's words, list marker and heading hashes removed. */
  text: string;
  /** Image references as written: `Screenshot:` lines, Markdown, `<img>` and bare file names. */
  images: string[];
  /**
   * The item's known labels (`Surface: booking`), at a line's start or after
   * a sentence end on it, with their file lines.
   */
  labels: FeedbackLabel[];
};

/** The labels a written catch can carry about itself, lowercase. */
export const FEEDBACK_LABELS = [
  "date",
  "surface",
  "category",
  "screenshot",
  "flow",
  "state",
  "viewport",
  "catalog row",
] as const;
export type FeedbackLabelName = (typeof FEEDBACK_LABELS)[number];

export type FeedbackLabel = {
  name: FeedbackLabelName;
  value: string;
  /** The 1-based line in the file. */
  line: number;
};

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/;
const FENCE = /^ {0,3}(```|~~~)/;
const INDENTED = /^[ \t]+\S/;

/** Lowercase words with whitespace collapsed: the basis of an item's key. */
export function normaliseFeedback(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** `feedback:` and 12 hex characters of the normalised text's SHA-256. */
export function feedbackKey(text: string): string {
  return `feedback:${createHash("sha256").update(normaliseFeedback(text)).digest("hex").slice(0, 12)}`;
}

const IMAGE_PATTERNS = [
  /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g,
  /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi,
  /(?:^|[\s(["'])([^\s()[\]"'<>]+\.(?:png|jpe?g|gif|webp))(?=$|[\s)\]"'.,;:!?])/gi,
];

/** Every image an item references, in order of first mention. */
export function imageReferences(text: string): string[] {
  const found: Array<{ at: number; path: string }> = [];
  for (const pattern of IMAGE_PATTERNS)
    for (const match of text.matchAll(pattern)) {
      const path = match[1];
      if (path !== undefined && !/^[a-z][a-z0-9+.-]*:/i.test(path))
        found.push({ at: match.index ?? 0, path: path.replace(/[?#].*$/, "") });
    }
  const seen = new Set<string>();
  return found
    .sort((a, b) => a.at - b.at)
    .map((item) => item.path)
    .filter((path) => {
      if (seen.has(path)) return false;
      seen.add(path);
      return true;
    });
}

/**
 * A labelled line: one or two words and a colon at the start of a line,
 * optionally bulleted or bold. The colon is followed by whitespace or the
 * end of the line, so `https://…` is no label.
 */
const LABELLED =
  /^ {0,3}(?:([-*+])[ \t]+)?(?:\*\*|__)?([A-Za-z][A-Za-z'’]*(?:[ \t]+[A-Za-z][A-Za-z'’]*)?)(?:\*\*|__)?[ \t]*:(?:\*\*|__)?(?:[ \t]+(.*?))?[ \t]*$/;

type Labelled = { label: string; value: string; bulleted: boolean };

function labelOf(raw: string): Labelled | undefined {
  const match = LABELLED.exec(raw);
  if (match === null) return undefined;
  return {
    label: (match[2] ?? "").replace(/\s+/g, " ").toLowerCase(),
    value: (match[3] ?? "").trim(),
    bulleted: match[1] !== undefined,
  };
}

const KNOWN = new Set<string>(FEEDBACK_LABELS);

/** A labelled line whose label is one a catch carries about itself. */
function knownLabel(
  raw: string,
): (Labelled & { label: FeedbackLabelName }) | undefined {
  const labelled = labelOf(raw);
  return labelled !== undefined && KNOWN.has(labelled.label)
    ? (labelled as Labelled & { label: FeedbackLabelName })
    : undefined;
}

/** `- Surface: booking`: metadata written as a bullet, not a list item. */
function isMetadataBullet(raw: string): boolean {
  return knownLabel(raw)?.bulleted === true;
}

const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif)$/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * The file a `Screenshot:` value names: a Markdown image's exact target; a
 * value quoted whole that ends in an image extension; else the first word
 * ending in one, surrounding punctuation dropped
 * (`x.png (beside this file).` → `x.png`).
 */
function screenshotRef(value: string): string | undefined {
  const trimmed = value.trim();
  const image = /^!\[[^\]]*\]\(\s*<?([^)>]+?)>?(?:\s+"[^"]*")?\s*\)$/.exec(
    trimmed,
  );
  const quoted = /^(["'`<])(.+)(["'`>])$/.exec(trimmed);
  let ref: string | undefined;
  if (image !== null) ref = image[1]?.trim();
  else if (
    quoted !== null &&
    (quoted[1] === "<" ? quoted[3] === ">" : quoted[1] === quoted[3]) &&
    IMAGE_FILE.test((quoted[2] ?? "").trim().replace(/[?#].*$/, ""))
  )
    ref = quoted[2]?.trim();
  else
    ref = trimmed
      .split(/\s+/)
      .map((token) =>
        token.replace(/^[`"'<([]+/, "").replace(/[`"'>)\],.;:!?]+$/, ""),
      )
      .find(
        (token) =>
          !SCHEME.test(token) && IMAGE_FILE.test(token.replace(/[?#].*$/, "")),
      );
  if (ref === undefined || ref === "" || SCHEME.test(ref)) return undefined;
  return ref.replace(/[?#].*$/, "");
}

/** A known label found in a line: its value and the span it covers. */
type LineLabel = {
  name: FeedbackLabelName;
  value: string;
  /** Where the label starts in the line (0 for a leading bullet or indent). */
  start: number;
  /** Just past its value and the sentence end that closes it, if any. */
  end: number;
  /** The sentence end that closes the value (`.`, `;`), else "". */
  terminator: string;
};

const LINE_PREFIX = /^ {0,3}(?:[-*+][ \t]+)?/;
const INLINE_LABEL = new RegExp(
  `(?<=^|[.;]\\s+)(?:\\*\\*|__)?(${FEEDBACK_LABELS.map((label) =>
    label.replace(/ /g, "[ \\t]+"),
  ).join("|")})(?:\\*\\*|__)?[ \\t]*:(?:\\*\\*|__)?(?=\\s|$)`,
  "gi",
);
const SENTENCE_END = /[.;](?=\s|$)/g;

/**
 * Every known label in a line: at its start (after an optional bullet) or
 * right after a sentence end (`. `, `; `). Each value runs to the next
 * sentence end or the next label, whichever comes first.
 */
function labelsInLine(raw: string): LineLabel[] {
  const offset = LINE_PREFIX.exec(raw)?.[0].length ?? 0;
  const line = raw.slice(offset);
  const found = [...line.matchAll(INLINE_LABEL)];
  return found.map((match, index) => {
    const start = match.index ?? 0;
    const after = start + match[0].length;
    const next = found[index + 1]?.index ?? line.length;
    SENTENCE_END.lastIndex = after;
    const stop = SENTENCE_END.exec(line);
    const ends = stop !== null && stop.index < next;
    const valueEnd = ends ? stop.index : next;
    return {
      name: (match[1] ?? "")
        .replace(/\s+/g, " ")
        .toLowerCase() as FeedbackLabelName,
      value: line.slice(after, valueEnd).trim(),
      start: start === 0 ? 0 : start + offset,
      end: (ends ? valueEnd + 1 : valueEnd) + offset,
      terminator: ends ? (stop[0] ?? "") : "",
    };
  });
}

/** Labels that say nothing about what is wrong or where. */
const NOT_WORDS = new Set<FeedbackLabelName>([
  "date",
  "screenshot",
  "catalog row",
]);

/**
 * The item's words for matching: `Date:`, `Screenshot:` and `Catalog row:`
 * labels dropped, other known labels reduced to their value
 * (`Surface: booking` → `booking`), wherever on a line they sit. Text without
 * known labels comes back unchanged.
 */
export function feedbackBody(text: string): string {
  const lines = text.split("\n");
  let changed = false;
  const kept: string[] = [];
  for (const line of lines) {
    const found = labelsInLine(line);
    if (found.length === 0) {
      kept.push(line);
      continue;
    }
    changed = true;
    let cursor = 0;
    let rebuilt = "";
    for (const label of found) {
      rebuilt += line.slice(cursor, label.start);
      if (!NOT_WORDS.has(label.name) && label.value !== "")
        rebuilt += `${label.value}${label.terminator}`;
      cursor = label.end;
    }
    rebuilt = `${rebuilt}${line.slice(cursor)}`.replace(/\s+/g, " ").trim();
    if (rebuilt !== "") kept.push(rebuilt);
  }
  return changed ? kept.join("\n").trim() : text;
}

type Block = {
  kind: "list" | "heading" | "paragraph";
  line: number;
  section?: string | undefined;
  lines: string[];
  /** The 1-based file line of each entry in `lines`. */
  sources: number[];
  /** A list item that has seen a blank line: unindented prose ends it. */
  blank: boolean;
};

type Inherited = { labels: FeedbackLabel[]; screenshots: string[] };

const dedupe = (values: readonly string[]) => [...new Set(values)];

/**
 * The items of a feedback document. One written catch is one item:
 *
 * - each top-level numbered or bulleted item, with its indented
 *   continuation and nested bullets, is an item;
 * - prose under a heading is one item led by the heading;
 * - a document with no headings and no list is one item.
 *
 * Labelled lines (`Date:`, `Surface:`, `Category:`, `Screenshot:`, `Flow:`,
 * `State:`, `Viewport:`, `Catalog row:`, bulleted or not) never make an item
 * of their own:
 * they belong to the item they sit in, join the previous item, or lead the
 * next. Above a list they are inherited by each list item, like the heading
 * whose content is list items, which is a container and no item of its own.
 * A label also counts after a sentence end on a line (`Date: … . Surface: …`),
 * its value running to the next sentence end or label.
 */
export function splitFeedback(text: string): FeedbackItem[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const structured = lines.some(
    (line) =>
      HEADING.test(line) || (LIST_ITEM.test(line) && !isMetadataBullet(line)),
  );
  const headingLines = new Set<number>();
  const built: Array<Block & { inherited?: Inherited | undefined }> = [];
  let open: Block | undefined;
  let pending: Block | undefined;
  let inherited: Inherited | undefined;
  let heading: { text: string; line: number; used: boolean } | undefined;
  let fence: string | undefined;

  const content = (block: Block) =>
    block.lines.filter(
      (_, index) => !headingLines.has(block.sources[index] ?? 0),
    );
  const labelsOf = (block: Block): FeedbackLabel[] =>
    block.lines.flatMap((line, index) => {
      const source = block.sources[index] ?? 0;
      if (headingLines.has(source)) return [];
      return labelsInLine(line)
        .filter((label) => label.value !== "")
        .map((label) => ({
          name: label.name,
          value: label.value,
          line: source,
        }));
    });
  /** Every line of its own is a known label: metadata, never an item. */
  const metadataOnly = (block: Block) => {
    if (block.kind === "list") return false;
    const own = content(block).filter((line) => line.trim() !== "");
    return (
      own.length > 0 && own.every((line) => knownLabel(line) !== undefined)
    );
  };
  const inheritFrom = (block: Block): Inherited => {
    const labels = labelsOf(block);
    return {
      labels,
      screenshots: labels.flatMap((label) =>
        label.name === "screenshot" ? (screenshotRef(label.value) ?? []) : [],
      ),
    };
  };
  const append = (target: Block, block: Block) => {
    while (target.lines.length > 0 && target.lines.at(-1)?.trim() === "") {
      target.lines.pop();
      target.sources.pop();
    }
    target.lines.push(...block.lines);
    target.sources.push(...block.sources);
  };

  const close = () => {
    if (open === undefined) return;
    const block = open;
    open = undefined;
    if (block.lines.every((line) => line.trim() === "")) return;
    if (metadataOnly(block)) {
      const previous = built.at(-1);
      if (previous !== undefined) append(previous, block);
      else if (pending !== undefined) append(pending, block);
      else pending = block;
      return;
    }
    built.push({ ...block, inherited });
  };
  const start = (kind: Block["kind"], line: number, first: string): Block => {
    close();
    const created: Block = {
      kind,
      line,
      ...(heading === undefined ? {} : { section: heading.text }),
      lines: [first],
      sources: [line],
      blank: false,
    };
    if (pending !== undefined) {
      if (kind === "list") inherited = inheritFrom(pending);
      else {
        append(pending, created);
        created.lines = pending.lines;
        created.sources = pending.sources;
        created.line = pending.line;
      }
      pending = undefined;
    }
    open = created;
    return created;
  };
  const push = (block: Block, raw: string, line: number) => {
    block.lines.push(raw);
    block.sources.push(line);
  };
  const startHeading = (raw: string, line: number) => {
    if (heading !== undefined && !heading.used) {
      heading.used = true;
      push(start("heading", heading.line, heading.text), raw, line);
    } else start(structured ? "heading" : "paragraph", line, raw);
  };

  lines.forEach((raw, index) => {
    const number = index + 1;
    if (fence !== undefined) {
      if (open === undefined) start("paragraph", number, raw);
      else push(open, raw, number);
      if (raw.trimStart().startsWith(fence)) fence = undefined;
      return;
    }
    const fenced = FENCE.exec(raw);
    if (fenced !== null) {
      fence = fenced[1];
      if (open === undefined) {
        if (heading !== undefined && !heading.used) startHeading(raw, number);
        else start("paragraph", number, raw);
      } else push(open, raw, number);
      return;
    }
    if (raw.trim() === "") {
      if (open === undefined) return;
      if (open.kind === "list") open.blank = true;
      else push(open, "", number);
      return;
    }
    const titled = HEADING.exec(raw);
    if (titled !== null) {
      close();
      inherited = undefined;
      headingLines.add(number);
      heading = { text: (titled[2] ?? "").trim(), line: number, used: false };
      return;
    }
    const marker = LIST_ITEM.exec(raw);
    if (marker !== null && !isMetadataBullet(raw)) {
      if (heading !== undefined) heading.used = true;
      if (open !== undefined && metadataOnly(open)) {
        // Labels above a list (any held ones are already in `open`): each
        // list item carries them.
        inherited = inheritFrom(open);
        open = undefined;
      }
      start("list", number, raw.slice(marker[0].length));
      return;
    }
    if (marker !== null && open?.kind === "list") {
      // A metadata bullet joins the list item it follows.
      if (open.blank) push(open, "", number);
      open.blank = false;
      push(open, raw, number);
      return;
    }
    if (open?.kind === "list") {
      if (INDENTED.test(raw) || !open.blank) {
        if (open.blank) push(open, "", number);
        open.blank = false;
        push(open, raw.replace(/^ {1,4}|^\t/, ""), number);
        return;
      }
      close();
    }
    if (open !== undefined) {
      push(open, raw, number);
      return;
    }
    startHeading(raw, number);
  });
  close();
  if (pending !== undefined) built.push({ ...pending, inherited: undefined });

  return built.map((block, index) => {
    const body = block.lines.join("\n").replace(/\s+$/, "");
    const own = labelsOf(block);
    const shots = own.flatMap((label) =>
      label.name === "screenshot" ? (screenshotRef(label.value) ?? []) : [],
    );
    const prose = block.lines
      .map((line, at) => {
        if (headingLines.has(block.sources[at] ?? 0)) return line;
        let cursor = 0;
        let rest = "";
        for (const label of labelsInLine(line))
          if (label.name === "screenshot") {
            rest += line.slice(cursor, label.start);
            cursor = label.end;
          }
        return `${rest}${line.slice(cursor)}`;
      })
      .join("\n");
    return {
      id: `item-${index + 1}`,
      line: block.line,
      ...(block.section === undefined ? {} : { section: block.section }),
      text: body,
      images: dedupe([
        ...shots,
        ...imageReferences(prose),
        ...(block.inherited?.screenshots ?? []),
      ]),
      labels: [...(block.inherited?.labels ?? []), ...own],
    };
  });
}
