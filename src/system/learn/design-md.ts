/**
 * Design tokens from a DESIGN.md in the shared design-file layout: YAML front
 * matter and fenced `yaml` blocks holding `colors`, `typography`, `rounded`,
 * `spacing` and `components` groups, or prose sections listing them. Pure:
 * anything it cannot read becomes a diagnostic, never a throw and never a
 * guess. Emitted values are literal CSS (references are resolved here).
 */
import { parse } from "yaml";
import {
  type InferredComponent,
  nameWords,
} from "../../checks/design-components.js";
import { type TokenKind, tokenIdentity } from "./schema.js";
import type { ExtractedToken } from "./types.js";

export type DesignMdResult = {
  tokens: ExtractedToken[];
  components: InferredComponent[];
  diagnostics: string[];
};

const MAX_TOKENS = 200;
const MAX_DEPTH = 20;

const hexColor = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const functionalColor =
  /^(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab)\(\s*[^()]*\)$/i;
const dimension = /^\d*\.?\d+(?:px|rem|em)$/;

/** A literal colour the capture can resolve: hex or a functional notation. */
export function isLiteralColor(value: string): boolean {
  return hexColor.test(value) || functionalColor.test(value);
}

type Tree = Record<string, unknown>;

const isTree = (value: unknown): value is Tree =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function merge(target: Tree, source: Tree, depth = 0): Tree {
  for (const [key, value] of Object.entries(source)) {
    const prior = target[key];
    target[key] =
      isTree(prior) && isTree(value) && depth < MAX_DEPTH
        ? merge({ ...prior }, value, depth + 1)
        : value;
  }
  return target;
}

/** The front matter and every fenced yaml block, merged in file order. */
function yamlTree(
  markdown: string,
  file: string,
  diagnostics: string[],
): { tree: Tree; prose: string } {
  const tree: Tree = {};
  const blocks: string[] = [];
  let prose = markdown;
  const front = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(
    markdown,
  );
  if (front) {
    blocks.push(front[1] as string);
    prose = markdown.slice(front[0].length);
  }
  for (const match of prose.matchAll(
    /^\s*(```|~~~)\s*ya?ml\s*\r?\n([\s\S]*?)\r?\n\s*\1\s*$/gim,
  ))
    blocks.push(match[2] as string);
  for (const block of blocks) {
    try {
      const parsed: unknown = parse(block);
      if (isTree(parsed)) merge(tree, parsed);
    } catch (error) {
      diagnostics.push(
        `${file}: skipped a YAML block that does not parse (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`,
      );
    }
  }
  return { tree, prose };
}

function lookup(tree: Tree, path: string): unknown {
  let node: unknown = tree;
  for (const segment of path.split(".")) {
    if (!isTree(node)) return undefined;
    node = node[segment];
  }
  return node;
}

/** A value with `{a.b.c}` references followed to a literal. */
function resolveReference(
  tree: Tree,
  value: unknown,
  trail: string[],
): { value: unknown } | { problem: string } {
  if (typeof value !== "string") return { value };
  const reference = /^\{([^{}]+)\}$/.exec(value.trim());
  if (!reference) return { value: value.trim() };
  const path = (reference[1] as string).trim();
  if (trail.includes(path)) return { problem: `cyclic reference {${path}}` };
  const target = lookup(tree, path);
  if (target === undefined)
    return { problem: `reference {${path}} names no value` };
  return resolveReference(tree, target, [...trail, path]);
}

/** Every leaf under a group, as [dot path, value]. */
function leaves(
  node: unknown,
  prefix: string,
  depth = 0,
): Array<[string, unknown]> {
  if (!isTree(node)) return [[prefix, node]];
  if (depth >= MAX_DEPTH) return [];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, `${prefix}.${key}`, depth + 1),
  );
}

function token(
  name: string,
  value: string,
  kind: TokenKind,
  file: string,
): ExtractedToken {
  return { name, value, kind, source: { path: file, key: name } };
}

/** A token value of one kind, or why it was skipped. */
function accept(
  kind: TokenKind,
  value: unknown,
): { value: string } | { problem: string } {
  if (kind === "color") {
    if (typeof value === "string" && isLiteralColor(value)) return { value };
    return {
      problem:
        typeof value === "string"
          ? `colour ${JSON.stringify(value)} is not a hex or functional colour`
          : "colour is not a string",
    };
  }
  if (typeof value === "number")
    return {
      problem: `bare number ${value} is a count or ratio, not a length`,
    };
  if (typeof value === "string" && dimension.test(value)) return { value };
  return {
    problem: `${JSON.stringify(value)} is not a px, rem or em dimension`,
  };
}

const groupKinds: Array<[string, TokenKind]> = [
  ["colors", "color"],
  ["rounded", "radius"],
  ["spacing", "spacing"],
];

const controlName = /button|input|select|control/i;

function px(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d*\.?\d+)px$/.exec(value);
  const parsed = match ? Number(match[1]) : Number.NaN;
  return parsed > 0 ? parsed : undefined;
}

function componentWords(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_.]+/g, " ")
    .trim()
    .toLowerCase();
}

function fromTree(
  tree: Tree,
  file: string,
  diagnostics: string[],
): { tokens: ExtractedToken[]; components: InferredComponent[] } {
  const tokens: ExtractedToken[] = [];
  const read = (path: string, raw: unknown, kind: TokenKind) => {
    const resolved = resolveReference(tree, raw, []);
    if ("problem" in resolved) {
      diagnostics.push(`${file}: ${path}: skipped, ${resolved.problem}`);
      return undefined;
    }
    const accepted = accept(kind, resolved.value);
    if ("problem" in accepted) {
      diagnostics.push(`${file}: ${path}: skipped, ${accepted.problem}`);
      return undefined;
    }
    tokens.push(token(path, accepted.value, kind, file));
    return accepted.value;
  };
  for (const [group, kind] of groupKinds)
    if (tree[group] !== undefined)
      for (const [path, raw] of leaves(tree[group], group))
        read(path, raw, kind);
  if (tree.typography !== undefined)
    for (const [path, raw] of leaves(tree.typography, "typography"))
      if (path.endsWith(".fontSize")) read(path, raw, "other");
  const components: InferredComponent[] = [];
  if (isTree(tree.components))
    for (const [name, spec] of Object.entries(tree.components)) {
      if (!isTree(spec)) continue;
      const value = (key: string) => {
        const resolved = resolveReference(tree, spec[key], []);
        return "value" in resolved ? resolved.value : undefined;
      };
      if (controlName.test(name) && spec.height !== undefined)
        read(`components.${name}.height`, spec.height, "control-height");
      const size = px(value("size"));
      const width = px(value("width")) ?? size;
      const height = px(value("height")) ?? size;
      if (width === undefined && height === undefined) continue;
      const words = componentWords(name);
      components.push({
        name: words,
        words: nameWords(words),
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
        source: file,
      });
    }
  return { tokens, components };
}

/* ---------- Prose sections ---------- */

type ProseKind = "color" | "spacing" | "radius";

function sectionKind(heading: string): ProseKind | undefined {
  if (/colou?r|palette/i.test(heading)) return "color";
  if (/shape|radius|radii|rounded/i.test(heading)) return "radius";
  if (/spacing|layout/i.test(heading)) return "spacing";
  return undefined;
}

const prefix: Record<ProseKind, string> = {
  color: "colors",
  spacing: "spacing",
  radius: "rounded",
};

function slug(name: string): string {
  return name
    .replace(/[*`]/g, "")
    .trim()
    .replace(/^--/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const valid = (kind: ProseKind, value: string) =>
  kind === "color" ? isLiteralColor(value) : dimension.test(value);

/** A value at the very start of `text`, optionally in backticks. */
function leadingValue(kind: ProseKind, text: string): string | undefined {
  const trimmed = text.trim();
  const ticked = /^`([^`]+)`/.exec(trimmed);
  const candidate = ticked
    ? (ticked[1] as string).trim()
    : (/^(?:[a-z]+\([^()]*\)|[^\s,;]+)/i.exec(trimmed)?.[0] ?? "");
  return valid(kind, candidate) ? candidate : undefined;
}

/** One name, not several (`a / b`, `a, b`). */
const singleName = (name: string) => name !== "" && !/[/,]|\band\b/.test(name);

function proseTokens(
  prose: string,
): Array<{ name: string; value: string; kind: ProseKind }> {
  const found: Array<{ name: string; value: string; kind: ProseKind }> = [];
  let section: ProseKind | undefined;
  let fenced = false;
  for (const line of prose.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = /^#{2,3}\s+(.*)$/.exec(line);
    if (heading) {
      section = sectionKind(heading[1] as string);
      continue;
    }
    if (/^#\s/.test(line)) {
      section = undefined;
      continue;
    }
    if (section === undefined) continue;
    const item = /^\s*[-*+]\s+(.*)$/.exec(line)?.[1];
    if (item !== undefined) {
      const entry =
        /^\*\*([^*]+)\*\*\s*\(\s*(`[^`]+`)\s*\)/.exec(item) ??
        /^\*\*([^*]+)\*\*\s*:\s*(.+)$/.exec(item) ??
        /^([^:*`]+?)\s*:\s*(.+)$/.exec(item);
      if (!entry) continue;
      const name = (entry[1] as string).trim();
      const value = leadingValue(section, entry[2] as string);
      if (singleName(name) && value !== undefined && slug(name) !== "")
        found.push({ name: slug(name), value, kind: section });
      continue;
    }
    const row = /^\s*\|(.+)\|\s*$/.exec(line)?.[1];
    if (row === undefined) continue;
    const cells = row.split("|").map((cell) => cell.trim());
    if (cells.length < 2 || cells.every((cell) => /^:?-+:?$/.test(cell)))
      continue;
    const name = (cells[0] as string).replace(/[*`]/g, "").trim();
    if (!singleName(name) || slug(name) === "") continue;
    for (const cell of cells.slice(1)) {
      const value = leadingValue(section, cell);
      if (
        value !== undefined &&
        value.length === cell.replace(/`/g, "").trim().length
      ) {
        found.push({ name: slug(name), value, kind: section });
        break;
      }
    }
  }
  return found;
}

/**
 * Tokens and component sizes from a DESIGN.md in the shared layout. Token
 * names and keys are dot paths (`colors.primary`); front matter and fenced
 * yaml win over a prose entry with the same key; at most 200 tokens.
 */
export function readDesignMd(
  markdown: string,
  file = "DESIGN.md",
): DesignMdResult {
  const diagnostics: string[] = [];
  const { tree, prose } = yamlTree(markdown, file, diagnostics);
  const structured = fromTree(tree, file, diagnostics);
  const tokens = new Map<string, ExtractedToken>();
  for (const entry of structured.tokens)
    if (!tokens.has(tokenIdentity(entry)))
      tokens.set(tokenIdentity(entry), entry);
  for (const entry of proseTokens(prose)) {
    const kind: TokenKind = entry.kind;
    const candidate = token(
      `${prefix[entry.kind]}.${entry.name}`,
      entry.value,
      kind,
      file,
    );
    if (!tokens.has(tokenIdentity(candidate)))
      tokens.set(tokenIdentity(candidate), candidate);
  }
  const all = [...tokens.values()];
  if (all.length > MAX_TOKENS)
    diagnostics.push(
      `${file}: read the first ${MAX_TOKENS} of ${all.length} tokens`,
    );
  return {
    tokens: all.slice(0, MAX_TOKENS),
    components: structured.components,
    diagnostics,
  };
}
