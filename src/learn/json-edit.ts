import { isDeepStrictEqual } from "node:util";

type JsonNode =
  | { kind: "object"; start: number; end: number; entries: Entry[] }
  | { kind: "array"; start: number; end: number; items: JsonNode[] }
  | { kind: "value"; start: number; end: number };
type Entry = { key: string; keyStart: number; node: JsonNode };

/** A path into a JSON document: object keys and array indexes. */
export type JsonPath = Array<string | number>;

function parse(source: string): JsonNode {
  let index = 0;
  const space = () => {
    while (/\s/.test(source[index] ?? "")) index += 1;
  };
  const string = (): string => {
    const start = index;
    index += 1;
    while (source[index] !== '"') {
      if (source[index] === "\\") index += 1;
      index += 1;
      if (index >= source.length) throw new Error("unterminated string");
    }
    index += 1;
    return JSON.parse(source.slice(start, index)) as string;
  };
  const value = (): JsonNode => {
    space();
    const start = index;
    const char = source[index];
    if (char === "{") {
      index += 1;
      const entries: Entry[] = [];
      space();
      if (source[index] === "}") {
        index += 1;
        return { kind: "object", start, end: index, entries };
      }
      for (;;) {
        space();
        const keyStart = index;
        const key = string();
        space();
        if (source[index] !== ":") throw new Error("expected :");
        index += 1;
        entries.push({ key, keyStart, node: value() });
        space();
        if (source[index] === ",") {
          index += 1;
          continue;
        }
        if (source[index] !== "}") throw new Error("expected }");
        index += 1;
        return { kind: "object", start, end: index, entries };
      }
    }
    if (char === "[") {
      index += 1;
      const items: JsonNode[] = [];
      space();
      if (source[index] === "]") {
        index += 1;
        return { kind: "array", start, end: index, items };
      }
      for (;;) {
        items.push(value());
        space();
        if (source[index] === ",") {
          index += 1;
          continue;
        }
        if (source[index] !== "]") throw new Error("expected ]");
        index += 1;
        return { kind: "array", start, end: index, items };
      }
    }
    if (char === '"') {
      string();
      return { kind: "value", start, end: index };
    }
    while (index < source.length && !/[\s,\]}]/.test(source[index] ?? ""))
      index += 1;
    if (index === start) throw new Error("unexpected token");
    return { kind: "value", start, end: index };
  };
  const root = value();
  space();
  if (index !== source.length) throw new Error("trailing content");
  return root;
}

function lineIndent(source: string, offset: number): string {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  return /^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? "";
}

function pretty(value: unknown, indent: string): string {
  return JSON.stringify(value, null, 2).split("\n").join(`\n${indent}`);
}

/** Insert one member after a container's last member, or into an empty one. */
function insertMember(
  source: string,
  container: { start: number; end: number },
  last: JsonNode | undefined,
  member: (indent: string, inline: boolean) => string,
): string {
  const outer = lineIndent(source, container.start);
  if (last === undefined) {
    const indent = `${outer}  `;
    return `${source.slice(0, container.start + 1)}\n${indent}${member(indent, false)}\n${outer}${source.slice(container.end - 1)}`;
  }
  const inline = !source.slice(container.start, container.end).includes("\n");
  if (inline)
    return `${source.slice(0, last.end)}, ${member("", true)}${source.slice(last.end)}`;
  const indent = lineIndent(source, last.start);
  return `${source.slice(0, last.end)},\n${indent}${member(indent, false)}${source.slice(last.end)}`;
}

/**
 * Append `item` to the array at `path` in a JSON document, creating missing
 * objects and the array, while leaving every other byte as written so the
 * human's diff shows only what was learned. Returns undefined when the text
 * cannot be edited in place; the caller then re-serialises.
 */
export function appendJsonArrayItem(
  source: string,
  path: Array<string | number>,
  item: unknown,
): string | undefined {
  let root: JsonNode;
  let expected: unknown;
  try {
    root = parse(source);
    expected = JSON.parse(source);
  } catch {
    return undefined;
  }
  let node: JsonNode = root;
  let cursor = expected as Record<string | number, unknown>;
  for (const [depth, segment] of path.entries()) {
    const rest = path.slice(depth + 1);
    const last = depth === path.length - 1;
    if (typeof segment === "number") {
      if (node.kind !== "array") return undefined;
      const next: JsonNode | undefined = node.items[segment];
      if (next === undefined) return undefined;
      node = next;
      cursor = cursor[segment] as Record<string | number, unknown>;
      continue;
    }
    if (node.kind !== "object") return undefined;
    const entry: Entry | undefined = node.entries.find(
      (candidate) => candidate.key === segment,
    );
    if (entry === undefined) {
      // Build the missing tail and add it as a new property here.
      if (rest.some((part) => typeof part === "number")) return undefined;
      let created: unknown = [item];
      for (const key of [...rest].reverse()) created = { [key]: created };
      cursor[segment] = created;
      const edited = insertMember(
        source,
        node,
        node.entries.at(-1)?.node,
        (indent, inline) =>
          `${JSON.stringify(segment)}: ${inline ? JSON.stringify(created) : pretty(created, indent)}`,
      );
      return verified(edited, expected);
    }
    node = entry.node;
    if (last) {
      if (node.kind !== "array") return undefined;
      const list = cursor[segment];
      if (!Array.isArray(list)) return undefined;
      list.push(item);
      const edited = insertMember(
        source,
        node,
        node.items.at(-1),
        (indent, inline) =>
          inline ? JSON.stringify(item) : pretty(item, indent),
      );
      return verified(edited, expected);
    }
    cursor = cursor[segment] as Record<string | number, unknown>;
  }
  return undefined;
}

function verified(edited: string, expected: unknown): string | undefined {
  try {
    return isDeepStrictEqual(JSON.parse(edited), expected) ? edited : undefined;
  } catch {
    return undefined;
  }
}

/** Set one object path, preserving all bytes outside the affected value. */
export function setJsonValue(
  source: string,
  path: string[],
  value: unknown,
): string | undefined {
  let node: JsonNode;
  let expected: Record<string, unknown>;
  try {
    node = parse(source);
    expected = JSON.parse(source);
  } catch {
    return undefined;
  }
  let cursor = expected;
  for (const [index, key] of path.entries()) {
    if (node.kind !== "object") return undefined;
    const entry = node.entries.find((e) => e.key === key);
    if (!entry) {
      let created = value;
      for (const part of path.slice(index + 1).reverse())
        created = { [part]: created };
      cursor[key] = created;
      return verified(
        insertMember(
          source,
          node,
          node.entries.at(-1)?.node,
          (indent, inline) =>
            `${JSON.stringify(key)}: ${inline ? JSON.stringify(created) : pretty(created, indent)}`,
        ),
        expected,
      );
    }
    if (index === path.length - 1) {
      cursor[key] = value;
      return verified(
        source.slice(0, entry.node.start) +
          pretty(value, lineIndent(source, entry.node.start)) +
          source.slice(entry.node.end),
        expected,
      );
    }
    node = entry.node;
    cursor = cursor[key] as Record<string, unknown>;
  }
  return undefined;
}

function parsed(source: string): JsonNode | undefined {
  try {
    JSON.parse(source);
    return parse(source);
  } catch {
    return undefined;
  }
}

function child(
  node: JsonNode | undefined,
  segment: string | number,
): JsonNode | undefined {
  if (typeof segment === "number")
    return node?.kind === "array" ? node.items[segment] : undefined;
  return node?.kind === "object"
    ? node.entries.find((entry) => entry.key === segment)?.node
    : undefined;
}

function nodeAt(
  root: JsonNode | undefined,
  path: JsonPath,
): JsonNode | undefined {
  return path.reduce(child, root);
}

/**
 * The shortest prefix of `path` the document does not have: the member an
 * append or set at `path` would create. Undefined when all of it exists.
 */
export function firstMissingPath(
  source: string,
  path: JsonPath,
): JsonPath | undefined {
  let node = parsed(source);
  for (const [depth, segment] of path.entries()) {
    node = child(node, segment);
    if (node === undefined) return path.slice(0, depth + 1);
  }
  return undefined;
}

/** The exact text of the value at `path`. */
export function jsonTextAt(source: string, path: JsonPath): string | undefined {
  const node = nodeAt(parsed(source), path);
  return node === undefined ? undefined : source.slice(node.start, node.end);
}

/** Put raw JSON `text` where the value at `path` is, keeping all other bytes. */
export function replaceJsonText(
  source: string,
  path: JsonPath,
  text: string,
): string | undefined {
  const node = nodeAt(parsed(source), path);
  if (node === undefined) return undefined;
  const edited = source.slice(0, node.start) + text + source.slice(node.end);
  return parsed(edited) === undefined ? undefined : edited;
}

/** Remove one member and the separator `insertMember` writes with it. */
function removeOne(source: string, path: JsonPath): string | undefined {
  const container = nodeAt(parsed(source), path.slice(0, -1));
  const segment = path.at(-1);
  if (container === undefined || container.kind === "value") return undefined;
  const spans =
    container.kind === "array"
      ? container.items.map(({ start, end }) => ({ start, end }))
      : container.entries.map(({ keyStart, node }) => ({
          start: keyStart,
          end: node.end,
        }));
  const index =
    container.kind === "array"
      ? segment
      : container.entries.findIndex((entry) => entry.key === segment);
  if (typeof index !== "number") return undefined;
  const span = spans[index];
  if (span === undefined) return undefined;
  const previous = spans[index - 1];
  const next = spans[index + 1];
  const [from, to] =
    previous !== undefined
      ? [previous.end, span.end]
      : next !== undefined
        ? [span.start, next.start]
        : [container.start + 1, container.end - 1];
  const expected: unknown = JSON.parse(source);
  const parent = path
    .slice(0, -1)
    .reduce<unknown>(
      (value, key) => (value as Record<string | number, unknown>)[key],
      expected,
    );
  if (Array.isArray(parent)) parent.splice(index, 1);
  else delete (parent as Record<string, unknown>)[segment as string];
  return verified(source.slice(0, from) + source.slice(to), expected);
}

/**
 * Remove the object member or array item at `path`, the inverse of
 * `appendJsonArrayItem` and `setJsonValue`: every other byte stays as written.
 * An emptied container stays as `[]` or `{}`, unless `pruneFrom` names the
 * member the earlier edit created; then the emptied containers from there down
 * go too. Returns undefined when the text cannot be edited in place.
 */
export function removeJsonMember(
  source: string,
  path: JsonPath,
  pruneFrom?: JsonPath | undefined,
): string | undefined {
  let edited = removeOne(source, path);
  if (pruneFrom === undefined) return edited;
  for (
    let parent = path.slice(0, -1);
    edited !== undefined &&
    parent.length >= pruneFrom.length &&
    isDeepStrictEqual(parent.slice(0, pruneFrom.length), pruneFrom);
    parent = parent.slice(0, -1)
  ) {
    const node = nodeAt(parse(edited), parent);
    const empty =
      (node?.kind === "array" && node.items.length === 0) ||
      (node?.kind === "object" && node.entries.length === 0);
    if (!empty) break;
    edited = removeOne(edited, parent);
  }
  return edited;
}

/** Remove item `index` of the array at `path`; see `removeJsonMember`. */
export function removeJsonArrayItem(
  source: string,
  path: JsonPath,
  index: number,
  pruneFrom?: JsonPath | undefined,
): string | undefined {
  return removeJsonMember(source, [...path, index], pruneFrom);
}
