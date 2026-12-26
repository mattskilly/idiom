import { parse, type TomlTable, type TomlValue } from "smol-toml";
import { autobuildKeySchema, gateCommand, noAutobuild2Form } from "./schema.js";

export { gateCommand } from "./schema.js";

type SourceTable = {
  name: string;
  headerStart: number;
  bodyStart: number;
  end: number;
};

export type AutobuildWiringPlan =
  | {
      kind: "ready";
      original: string;
      candidate: string;
      diff: string;
      complete: boolean;
      manualAddition: string;
    }
  | {
      kind: "manual";
      original: string;
      candidate: string;
      diff: string;
      complete: false;
      manualAddition: string;
      reason: string;
    };

const verifierFlow = "([A-Za-z0-9][A-Za-z0-9._-]*)";
/** The hydrated spec, from the build's context directory on every Autobuild. */
export const contextSpec = "${AB_CONTEXT_DIR:-.ab}/spec.md";
const contextCommandPattern = new RegExp(
  `^idiom verify ${verifierFlow} --spec \\$\\{AB_CONTEXT_DIR:-\\.ab\\}/spec\\.md --out \\.ab/idiom$`,
);
const legacyCommandPattern = new RegExp(
  `^idiom verify ${verifierFlow} --spec \\.ab/spec\\.md --out \\.ab/idiom$`,
);

function isRecord(value: TomlValue | undefined): value is TomlTable {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The finding verifier's command for one flow. */
export function verifierCommand(flow: string): string {
  return `idiom verify ${flow} --spec ${contextSpec} --out .ab/idiom`;
}

const normalizeWhitespace = (value: string) =>
  value
    .replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "")
    .split(/[\t\n\f\r ]+/)
    .join(" ");

/**
 * Which compatible form a verifier command has: reading the spec from the
 * context directory (every Autobuild), or from `.ab/spec.md` (1.0 only).
 */
export function verifierCommandForm(
  value: unknown,
): "context-dir" | "legacy" | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = normalizeWhitespace(value);
  if (contextCommandPattern.test(normalized)) return "context-dir";
  if (legacyCommandPattern.test(normalized)) return "legacy";
  return undefined;
}

/**
 * The step names `[verify].steps` selects, flattening Autobuild 1.1+ stages
 * (a nonempty array of names runs as one parallel stage). Undefined for any
 * other shape.
 */
export function verifyStepNames(steps: unknown): string[] | undefined {
  if (!Array.isArray(steps)) return undefined;
  const names: string[] = [];
  for (const step of steps) {
    if (typeof step === "string") names.push(step);
    else if (
      Array.isArray(step) &&
      step.length > 0 &&
      step.every((name) => typeof name === "string")
    )
      names.push(...step);
    else return undefined;
  }
  return names;
}

export function isCompatibleIdiomCommand(value: unknown): boolean {
  return verifierCommandForm(value) !== undefined;
}

/** The flow a compatible verifier command checks. */
export function verifierCommandFlow(value: unknown): string | undefined {
  if (verifierCommandForm(value) === undefined) return undefined;
  const normalized = normalizeWhitespace(value as string);
  return (contextCommandPattern.exec(normalized) ??
    legacyCommandPattern.exec(normalized))?.[1];
}

/**
 * Rewrite a legacy `[commands].idiom-verify` to read the spec from the
 * context directory. Flow, paths, comments and step selection are untouched;
 * any other source is returned unchanged.
 */
export function migrateVerifierCommand(source: string): string {
  let commands: TomlValue | undefined;
  try {
    commands = parse(source).commands;
  } catch {
    return source;
  }
  if (!isRecord(commands)) return source;
  const command = commands["idiom-verify"];
  if (verifierCommandForm(command) !== "legacy") return source;
  const flow = verifierCommandFlow(command);
  if (!flow) return source;
  try {
    return replaceScalar(
      source,
      "commands",
      "idiom-verify",
      JSON.stringify(verifierCommand(flow)),
    );
  } catch {
    return source;
  }
}

export function newlineOf(source: string): "\r\n" | "\n" {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

export function endsWithNewline(source: string): boolean {
  return source.endsWith("\n");
}

export function structuralMask(source: string): string {
  const output = [...source];
  let index = 0;
  let mode: "normal" | "comment" | "basic" | "literal" = "normal";
  let multiline = false;

  const blank = (position: number): void => {
    if (source[position] !== "\n" && source[position] !== "\r")
      output[position] = " ";
  };

  while (index < source.length) {
    const char = source[index];
    if (mode === "comment") {
      if (char === "\n") mode = "normal";
      else blank(index);
      index += 1;
      continue;
    }
    if (mode === "basic" || mode === "literal") {
      const quote = mode === "basic" ? '"' : "'";
      if (multiline && source.startsWith(quote.repeat(3), index)) {
        index += 3;
        mode = "normal";
        multiline = false;
        continue;
      }
      if (!multiline && char === quote) {
        index += 1;
        mode = "normal";
        continue;
      }
      if (mode === "basic" && char === "\\") {
        blank(index);
        if (index + 1 < source.length) blank(index + 1);
        index += 2;
        continue;
      }
      blank(index);
      index += 1;
      continue;
    }
    if (char === "#") {
      blank(index);
      mode = "comment";
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      const quoteMode = char === '"' ? "basic" : "literal";
      multiline = source.startsWith(char.repeat(3), index);
      mode = quoteMode;
      const count = multiline ? 3 : 1;
      index += count;
      continue;
    }
    index += 1;
  }
  return output.join("");
}

function sourceLines(source: string): Array<{
  start: number;
  end: number;
  next: number;
  text: string;
}> {
  const lines: Array<{
    start: number;
    end: number;
    next: number;
    text: string;
  }> = [];
  let start = 0;
  while (start < source.length) {
    const newline = source.indexOf("\n", start);
    const next = newline === -1 ? source.length : newline + 1;
    let end = newline === -1 ? source.length : newline;
    if (end > start && source[end - 1] === "\r") end -= 1;
    lines.push({ start, end, next, text: source.slice(start, end) });
    start = next;
  }
  return lines;
}

function analyzeTables(source: string): {
  mask: string;
  tables: SourceTable[];
} {
  const mask = structuralMask(source);
  const headers: Array<{
    name: string | undefined;
    start: number;
    next: number;
  }> = [];
  for (const line of sourceLines(mask)) {
    const trimmed = line.text.trim();
    if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) continue;
    const supported = /^\[([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\]$/.exec(
      trimmed,
    );
    headers.push({ name: supported?.[1], start: line.start, next: line.next });
  }
  const tables: SourceTable[] = [];
  for (let index = 0; index < headers.length; index += 1) {
    const header = headers[index];
    if (header === undefined) continue;
    if (header.name === undefined) continue;
    tables.push({
      name: header.name,
      headerStart: header.start,
      bodyStart: header.next,
      end: headers[index + 1]?.start ?? source.length,
    });
  }
  return { mask, tables };
}

export function uniqueTable(
  source: string,
  name: string,
): SourceTable | undefined {
  const matches = analyzeTables(source).tables.filter(
    (table) => table.name === name,
  );
  if (matches.length > 1)
    throw new Error(`the [${name}] table is declared more than once`);
  return matches[0];
}

export function assignmentValueSpan(
  source: string,
  tableName: string,
  key: string,
): { start: number; end: number } | undefined {
  const analysis = analyzeTables(source);
  const table = analysis.tables.find((entry) => entry.name === tableName);
  if (table === undefined) return undefined;
  const matches: Array<{ start: number; end: number }> = [];
  for (const line of sourceLines(
    analysis.mask.slice(table.bodyStart, table.end),
  )) {
    const match = new RegExp(`^\\s*${key.replaceAll("-", "\\-")}\\s*=`).exec(
      line.text,
    );
    if (match === null) continue;
    let start = table.bodyStart + line.start + match[0].length;
    while (/\s/.test(analysis.mask[start] ?? "")) start += 1;
    if (analysis.mask[start] !== "[")
      matches.push({ start, end: table.bodyStart + line.end });
    else {
      let depth = 0;
      let end = -1;
      for (let index = start; index < table.end; index += 1) {
        if (analysis.mask[index] === "[") depth += 1;
        if (analysis.mask[index] === "]") {
          depth -= 1;
          if (depth === 0) {
            end = index + 1;
            break;
          }
        }
      }
      if (end === -1)
        throw new Error(`${tableName}.${key} has no complete array`);
      matches.push({ start, end });
    }
  }
  if (matches.length > 1)
    throw new Error(`${tableName}.${key} is declared more than once`);
  return matches[0];
}

export function addTableAtEnd(
  source: string,
  header: string,
  body: string[],
): string {
  const newline = newlineOf(source);
  const finalNewline = endsWithNewline(source);
  const block = [`[${header}]`, ...body].join(newline);
  if (source.length === 0) return block;
  const withoutFinal = finalNewline ? source.slice(0, -newline.length) : source;
  return `${withoutFinal}${newline}${newline}${block}${finalNewline ? newline : ""}`;
}

export function addAssignmentToTable(
  source: string,
  tableName: string,
  assignment: string,
): string {
  const table = uniqueTable(source, tableName);
  if (table === undefined)
    return addTableAtEnd(source, tableName, [assignment]);
  const newline = newlineOf(source);
  const body = source.slice(table.bodyStart, table.end);
  const trailingWhitespace = /[\t\r\n ]*$/.exec(body);
  const position = table.bodyStart + (trailingWhitespace?.index ?? body.length);
  const prefix = source.slice(0, position);
  const separator = endsWithNewline(prefix) ? "" : newline;
  const suffix = source.slice(position);
  const terminator =
    /^[\t ]*\r?\n/.test(suffix) || table.end === source.length ? "" : newline;
  return `${prefix}${separator}${assignment}${terminator}${suffix}`;
}

function insertVerifyParent(source: string, stepName: string): string {
  const analysis = analyzeTables(source);
  const child = analysis.tables.find((table) =>
    table.name.startsWith("verify."),
  );
  const childNames = analysis.tables
    .map((table) => /^verify\.([A-Za-z0-9_-]+)$/.exec(table.name)?.[1])
    .filter((name): name is string => name !== undefined);
  const selected = [...new Set([...childNames, stepName])];
  const newline = newlineOf(source);
  if (child === undefined)
    return addTableAtEnd(source, "verify", [
      `steps = [${selected.map((name) => JSON.stringify(name)).join(", ")}]`,
    ]);
  return `${source.slice(0, child.headerStart)}[verify]${newline}steps = [${selected.map((name) => JSON.stringify(name)).join(", ")}]${newline}${newline}${source.slice(child.headerStart)}`;
}

export function appendIdiomToArray(
  source: string,
  span: { start: number; end: number },
  stepName: string,
): string {
  const array = source.slice(span.start, span.end);
  const mask = structuralMask(array);
  let last = mask.length - 2;
  while (last > 0 && /\s/.test(mask[last] ?? "")) last -= 1;
  if (last === 0)
    return `${source.slice(0, span.start + 1)}${JSON.stringify(stepName)}${source.slice(span.start + 1)}`;

  const close = array.length - 1;
  const closeLineStart = Math.max(array.lastIndexOf("\n", close - 1) + 1, 0);
  const beforeClose = mask.slice(closeLineStart, close).trim();
  if (!array.includes("\n") || beforeClose.length > 0) {
    const insertion = `${mask[last] === "," ? "" : ","} ${JSON.stringify(stepName)}`;
    const absolute = span.start + last + 1;
    return `${source.slice(0, absolute)}${insertion}${source.slice(absolute)}`;
  }

  const newline = newlineOf(source);
  const lastLineStart = Math.max(array.lastIndexOf("\n", last - 1) + 1, 0);
  const lastLine = array.slice(lastLineStart, last + 1);
  const indent = /^\s*/.exec(lastLine)?.[0] ?? "  ";
  let updated = array;
  if (mask[last] !== ",")
    updated = `${updated.slice(0, last + 1)},${updated.slice(last + 1)}`;
  const adjustedCloseLineStart = closeLineStart + (mask[last] === "," ? 0 : 1);
  updated = `${updated.slice(0, adjustedCloseLineStart)}${indent}${JSON.stringify(stepName)}${newline}${updated.slice(adjustedCloseLineStart)}`;
  return `${source.slice(0, span.start)}${updated}${source.slice(span.end)}`;
}

function splitLines(value: string): string[] {
  if (value.length === 0) return [];
  const lines = value.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function createAutobuildDiff(
  original: string,
  candidate: string,
  path = "autobuild.toml",
): string {
  if (original === candidate) return "";
  const before = splitLines(original);
  const after = splitLines(candidate);
  const rows = before.length + 1;
  const columns = after.length + 1;
  const lengths = Array.from({ length: rows }, () =>
    Array<number>(columns).fill(0),
  );
  const lengthAt = (left: number, right: number): number =>
    lengths[left]?.[right] ?? 0;
  for (let left = before.length - 1; left >= 0; left -= 1)
    for (let right = after.length - 1; right >= 0; right -= 1)
      (lengths[left] as number[])[right] =
        before[left] === after[right]
          ? lengthAt(left + 1, right + 1) + 1
          : Math.max(lengthAt(left + 1, right), lengthAt(left, right + 1));

  const changes: Array<{ kind: " " | "+" | "-"; line: string }> = [];
  let left = 0;
  let right = 0;
  while (left < before.length || right < after.length) {
    if (before[left] === after[right]) {
      changes.push({ kind: " ", line: before[left] as string });
      left += 1;
      right += 1;
    } else if (
      right < after.length &&
      (left === before.length ||
        lengthAt(left, right + 1) > lengthAt(left + 1, right))
    ) {
      changes.push({ kind: "+", line: after[right] as string });
      right += 1;
    } else {
      changes.push({ kind: "-", line: before[left] as string });
      left += 1;
    }
  }
  const context = 3;
  const windows: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < changes.length; index += 1) {
    if (changes[index]?.kind === " ") continue;
    const start = Math.max(0, index - context);
    const end = Math.min(changes.length, index + context + 1);
    const previous = windows.at(-1);
    if (previous !== undefined && start <= previous.end) previous.end = end;
    else windows.push({ start, end });
  }

  const hunks = windows.map((window) => {
    const preceding = changes.slice(0, window.start);
    const selected = changes.slice(window.start, window.end);
    const oldStart =
      preceding.filter((change) => change.kind !== "+").length + 1;
    const newStart =
      preceding.filter((change) => change.kind !== "-").length + 1;
    const oldCount = selected.filter((change) => change.kind !== "+").length;
    const newCount = selected.filter((change) => change.kind !== "-").length;
    const body = selected
      .map((change) => `${change.kind}${change.line}`)
      .join("\n");
    return `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n${body}`;
  });
  return `--- ${original ? `a/${path}` : "/dev/null"}\n+++ b/${path}\n${hunks.join("\n")}\n`;
}

function manualPlan(
  original: string,
  manualAddition: string,
  reason: string,
): AutobuildWiringPlan {
  return {
    kind: "manual",
    original,
    candidate: original,
    diff: "",
    complete: false,
    manualAddition,
    reason,
  };
}

export function isValidAutobuildPath(path: unknown): path is string {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(path)
  )
    return false;
  return path.split("/").every((segment) => {
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      /[[\]{}!\\]/.test(segment)
    )
      return false;
    return !segment.includes("**") || segment === "**";
  });
}

export function planAutobuildWiring(
  original: string,
  manualAddition: string,
): AutobuildWiringPlan {
  if (autobuildKeySchema(original) === "2.x")
    return manualPlan(
      original,
      manualAddition,
      noAutobuild2Form(
        /^\[verify\.idiom-check\]/m.test(manualAddition)
          ? "autobuild-gate"
          : "autobuild-verifier",
      ),
    );
  try {
    const document = parse(original);
    const template = parse(manualAddition);
    const tc = template.commands;
    const tv = template.verify;
    if (!isRecord(tc) || !isRecord(tv))
      throw new Error("Invalid shipped template");
    const stepName = Object.keys(tv).find((key) => key !== "steps");
    if (!stepName || !isRecord(tv[stepName]))
      throw new Error("Invalid shipped step");
    const expected = tv[stepName];
    const gate = stepName === "idiom-check";
    const commandKey = gate ? "idiom-check" : "idiom-verify";
    const expectedCommand = tc[commandKey];
    if (typeof expectedCommand !== "string")
      throw new Error("Invalid shipped command");
    const commands = document.commands;
    const verify = document.verify;
    if (commands !== undefined && !isRecord(commands))
      throw new Error("[commands] is not a table");
    if (verify !== undefined && !isRecord(verify))
      throw new Error("[verify] is not a table");
    const command = commands?.[commandKey];
    const normalized =
      typeof command === "string"
        ? command
            .replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "")
            .split(/[\t\n\f\r ]+/)
            .join(" ")
        : command;
    if (
      command !== undefined &&
      (gate
        ? normalized !== gateCommand &&
          normalized !== "idiom check --gate --fail-on major"
        : !isCompatibleIdiomCommand(command))
    )
      throw new Error(
        `[commands].${commandKey} is owned by a different or incompatible command`,
      );
    const steps = verify?.steps;
    const names = verifyStepNames(steps);
    if (steps !== undefined && names === undefined)
      throw new Error(
        "verify.steps is not a list of step names or stages of step names",
      );
    const count = (names ?? []).filter((step) => step === stepName).length;
    if (count > 1)
      throw new Error(`verify.steps selects "${stepName}" more than once`);
    const existing = verify?.[stepName];
    if (
      existing !== undefined &&
      (!isRecord(existing) ||
        (gate
          ? !(
              (existing.kind === "check" && existing.command === commandKey) ||
              (existing.kind === "agent" &&
                (existing.skill === "idiom-verify" ||
                  existing.skill === "idiom-fix"))
            ) ||
            Object.keys(existing).some(
              (key) =>
                ![
                  "kind",
                  "command",
                  "skill",
                  "paths",
                  "always",
                  "afterReconcile",
                  "failFast",
                ].includes(key),
            ) ||
            (existing.kind === "agent" && existing.command !== undefined) ||
            (existing.kind === "check" && existing.skill !== undefined)
          : existing.kind !== expected.kind ||
            existing.skill !== "idiom-verify") ||
        (existing.paths !== undefined &&
          (!Array.isArray(existing.paths) ||
            !existing.paths.length ||
            !existing.paths.every(isValidAutobuildPath))))
    )
      throw new Error(
        `[verify.${stepName}] is owned by a different or incompatible verify step`,
      );
    let candidate = original;
    if (command === undefined)
      candidate = addAssignmentToTable(
        candidate,
        "commands",
        `${commandKey} = ${JSON.stringify(expectedCommand)}`,
      );
    else if (gate && normalized !== gateCommand)
      candidate = replaceScalar(
        candidate,
        "commands",
        commandKey,
        JSON.stringify(gateCommand),
      );
    if (!count) {
      if (uniqueTable(candidate, "verify") === undefined)
        candidate = insertVerifyParent(candidate, stepName);
      else if (steps === undefined)
        candidate = addAssignmentToTable(
          candidate,
          "verify",
          `steps = [${JSON.stringify(stepName)}]`,
        );
      else {
        const span = assignmentValueSpan(candidate, "verify", "steps");
        if (!span) throw new Error("verify.steps has no patchable source span");
        candidate = appendIdiomToArray(candidate, span, stepName);
      }
    }
    if (existing === undefined)
      candidate = addTableAtEnd(
        candidate,
        `verify.${stepName}`,
        Object.entries(expected).map(
          ([key, value]) => `${key} = ${JSON.stringify(value)}`,
        ),
      );
    else if (
      gate &&
      isRecord(existing) &&
      existing.kind === "check" &&
      existing.paths !== undefined
    ) {
      // Old check-step template: its paths could skip UI changes. On the agent
      // step, paths is a deliberate opt-in (skip agent start-up) and is kept.
      const span = assignmentValueSpan(
        candidate,
        `verify.${stepName}`,
        "paths",
      );
      if (!span) throw new Error("paths has no patchable source span");
      const start = candidate.lastIndexOf("\n", span.start) + 1;
      candidate =
        candidate.slice(0, start) +
        candidate
          .slice(span.end)
          .replace(/^[ \t]*(?=\r?\n)/, "")
          .replace(/^\r?\n/, "");
    }
    if (gate && isRecord(existing) && existing.kind === "check") {
      candidate = replaceScalar(
        candidate,
        `verify.${stepName}`,
        "kind",
        '"agent"',
      );
      const span = assignmentValueSpan(
        candidate,
        `verify.${stepName}`,
        "command",
      );
      if (!span) throw new Error("command has no patchable source span");
      const start = candidate.lastIndexOf("\n", span.start) + 1;
      const line = candidate.slice(start, span.start);
      candidate =
        candidate.slice(0, start) +
        line.replace(/command(\s*=\s*)$/, "skill$1") +
        JSON.stringify(expected.skill) +
        candidate
          .slice(span.end)
          .replace(
            /^/,
            candidate.slice(span.start, span.end).match(/([ \t]*#.*)$/)?.[1] ??
              "",
          );
    }
    if (!endsWithNewline(original) && endsWithNewline(candidate))
      candidate = candidate.slice(0, -newlineOf(candidate).length);
    const after = parse(candidate);
    const ac = after.commands;
    const av = after.verify;
    if (
      !isRecord(ac) ||
      !isRecord(av) ||
      (verifyStepNames(av.steps) ?? []).filter((step) => step === stepName)
        .length !== 1 ||
      !isRecord(av[stepName]) ||
      av[stepName].kind !== expected.kind ||
      (gate
        ? (ac[commandKey] !== gateCommand && normalized !== gateCommand) ||
          !(
            av[stepName].skill === expected.skill ||
            (isRecord(existing) &&
              existing.kind === "agent" &&
              av[stepName].skill === existing.skill)
          ) ||
          (av[stepName].paths !== undefined &&
            !(isRecord(existing) && existing.kind === "agent"))
        : !isCompatibleIdiomCommand(ac[commandKey]) ||
          av[stepName].skill !== "idiom-verify")
    )
      throw new Error("Patched configuration did not validate semantically");
    if (endsWithNewline(candidate) !== endsWithNewline(original))
      throw new Error("Patch changed trailing-newline convention");
    return {
      kind: "ready",
      original,
      candidate,
      diff: createAutobuildDiff(original, candidate),
      complete: original === candidate,
      manualAddition,
    };
  } catch (error) {
    return manualPlan(
      original,
      manualAddition,
      `Autobuild configuration could not be edited safely: ${(error as Error).message}`,
    );
  }
}

function replaceScalar(
  source: string,
  table: string,
  key: string,
  value: string,
): string {
  const span = assignmentValueSpan(source, table, key);
  if (!span) throw new Error(`${table}.${key} has no patchable source span`);
  // Preserve comments, including # inside quoted scalar values.
  const tail = source.slice(span.start, span.end);
  const match = /^("(?:[^"\\]|\\.)*"|'[^']*')([ \t]*(?:#.*)?)$/.exec(tail);
  if (!match)
    throw new Error(`${table}.${key} has an unsupported scalar shape`);
  return (
    source.slice(0, span.start) + value + match[2] + source.slice(span.end)
  );
}

export function renameVerifierReferences(source: string): string {
  const document = parse(source);
  if (!isRecord(document.verify)) return source;
  let candidate = source;
  for (const [name, step] of Object.entries(document.verify)) {
    if (isRecord(step) && step.skill === "ab-verify-idiom")
      candidate = replaceScalar(
        candidate,
        `verify.${name}`,
        "skill",
        '"idiom-verify"',
      );
  }
  const after = parse(candidate);
  if (
    isRecord(after.verify) &&
    Object.values(after.verify).some(
      (step) => isRecord(step) && step.skill === "ab-verify-idiom",
    )
  )
    throw new Error("Unpatchable legacy reference");
  return candidate;
}

/** The finalize step that advances the gate's baseline as builds land. */
export const baselineCommand = "idiom baseline advance --fetch";
export const baselineStep = "idiom-baseline";
export const baselineFinalizeAddition = `[commands]
${baselineStep} = "${baselineCommand}"

[finalize]
steps = ["${baselineStep}"]

[finalize.${baselineStep}]
kind = "check"
command = "${baselineStep}"
`;

const normalizeCommand = (value: unknown) =>
  typeof value === "string"
    ? value
        .replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "")
        .split(/[\t\n\f\r ]+/)
        .join(" ")
    : value;

/**
 * Insert a table after the last of a family (`finalize`, `finalize.*`), right
 * after its last assignment, so comments that introduce the next section stay
 * with it.
 */
function addTableAfterFamily(
  source: string,
  family: string,
  header: string,
  body: string[],
): string {
  const analysis = analyzeTables(source);
  const anchor = analysis.tables
    .filter(
      (table) => table.name === family || table.name.startsWith(`${family}.`),
    )
    .at(-1);
  if (anchor === undefined) return addTableAtEnd(source, header, body);
  const newline = newlineOf(source);
  let last = anchor.end - 1;
  while (last >= anchor.bodyStart && /\s/.test(analysis.mask[last] ?? ""))
    last -= 1;
  if (last < anchor.bodyStart) last = anchor.headerStart;
  const lineFeed = source.indexOf("\n", last);
  let position = lineFeed === -1 ? source.length : lineFeed;
  if (position > 0 && source[position - 1] === "\r") position -= 1;
  const block = [`[${header}]`, ...body].join(newline);
  return `${source.slice(0, position)}${newline}${newline}${block}${position === source.length && endsWithNewline(source) ? newline : ""}${source.slice(position)}`;
}

/**
 * Wire `idiom baseline advance --fetch` as an Autobuild finalize check step.
 * Throws, with a reason, when the configuration cannot be edited safely or
 * already holds a different command or step under the same name.
 */
export function planBaselineFinalize(original: string): {
  candidate: string;
} {
  if (autobuildKeySchema(original) === "2.x")
    throw new Error(noAutobuild2Form("autobuild-baseline"));
  const document = parse(original);
  const commands = document.commands;
  const finalize = document.finalize;
  if (commands !== undefined && !isRecord(commands))
    throw new Error("[commands] is not a table");
  if (finalize !== undefined && !isRecord(finalize))
    throw new Error("[finalize] is not a table");
  const command = commands?.[baselineStep];
  if (command !== undefined && normalizeCommand(command) !== baselineCommand)
    throw new Error(
      `[commands].${baselineStep} is owned by a different command`,
    );
  const steps = finalize?.steps;
  if (
    steps !== undefined &&
    (!Array.isArray(steps) || steps.some((step) => typeof step !== "string"))
  )
    throw new Error("finalize.steps is not a string array");
  const count = Array.isArray(steps)
    ? steps.filter((step) => step === baselineStep).length
    : 0;
  if (count > 1)
    throw new Error(`finalize.steps selects "${baselineStep}" more than once`);
  const existing = finalize?.[baselineStep];
  if (
    existing !== undefined &&
    (!isRecord(existing) ||
      existing.kind !== "check" ||
      existing.command !== baselineStep ||
      Object.keys(existing).some((key) => key !== "kind" && key !== "command"))
  )
    throw new Error(
      `[finalize.${baselineStep}] is owned by a different finalize step`,
    );
  let candidate = original;
  if (command === undefined)
    candidate = addAssignmentToTable(
      candidate,
      "commands",
      `${baselineStep} = ${JSON.stringify(baselineCommand)}`,
    );
  if (!count) {
    if (uniqueTable(candidate, "finalize") === undefined)
      candidate = addTableAfterFamily(candidate, "finalize", "finalize", [
        `steps = [${JSON.stringify(baselineStep)}]`,
      ]);
    else if (steps === undefined)
      candidate = addAssignmentToTable(
        candidate,
        "finalize",
        `steps = [${JSON.stringify(baselineStep)}]`,
      );
    else {
      const span = assignmentValueSpan(candidate, "finalize", "steps");
      if (!span) throw new Error("finalize.steps has no patchable source span");
      candidate = appendIdiomToArray(candidate, span, baselineStep);
    }
  }
  if (existing === undefined)
    candidate = addTableAfterFamily(
      candidate,
      "finalize",
      `finalize.${baselineStep}`,
      ['kind = "check"', `command = ${JSON.stringify(baselineStep)}`],
    );
  if (!endsWithNewline(original) && endsWithNewline(candidate))
    candidate = candidate.slice(0, -newlineOf(candidate).length);
  const after = parse(candidate);
  const ac = after.commands;
  const af = after.finalize;
  if (
    !isRecord(ac) ||
    normalizeCommand(ac[baselineStep]) !== baselineCommand ||
    !isRecord(af) ||
    !Array.isArray(af.steps) ||
    af.steps.filter((step) => step === baselineStep).length !== 1 ||
    !isRecord(af[baselineStep]) ||
    af[baselineStep].kind !== "check" ||
    af[baselineStep].command !== baselineStep
  )
    throw new Error("Patched configuration did not validate semantically");
  if (endsWithNewline(candidate) !== endsWithNewline(original))
    throw new Error("Patch changed trailing-newline convention");
  return { candidate };
}

/** The fix step's one-line `skill` swap, with what it does as a comment. */
export const fixSkillLine =
  'skill = "idiom-fix"  # fixes up to 3 new major findings per round, 3 rounds';

/** The gate snippet with the fix step's skill in place of the verifier's. */
export function fixStepAddition(gateTemplate: string): string {
  return gateTemplate.replace(/^skill = "idiom-verify"$/m, fixSkillLine);
}

/**
 * Turn the Idiom gate into the fix step: the `[verify.idiom-check]` agent
 * step runs the `idiom-fix` skill instead of `idiom-verify`, with the same
 * command, role key and step order. An unwired gate is wired first; a custom
 * `idiom-check` (a check step or another skill) is never rewritten.
 */
export function planFixStep(
  original: string,
  gateTemplate: string,
): AutobuildWiringPlan {
  const addition = fixStepAddition(gateTemplate);
  if (autobuildKeySchema(original) === "2.x")
    return manualPlan(original, addition, noAutobuild2Form("autobuild-fix"));
  let existing: TomlValue | undefined;
  try {
    const verify = parse(original).verify;
    existing = isRecord(verify) ? verify["idiom-check"] : undefined;
  } catch (error) {
    return manualPlan(
      original,
      addition,
      `Autobuild configuration could not be edited safely: ${(error as Error).message}`,
    );
  }
  if (
    existing !== undefined &&
    !(
      isRecord(existing) &&
      existing.kind === "agent" &&
      (existing.skill === "idiom-verify" || existing.skill === "idiom-fix")
    )
  )
    return manualPlan(
      original,
      addition,
      'a custom idiom-check step is not rewritten; set skill = "idiom-fix" on an agent [verify.idiom-check] step by hand',
    );
  const gate = planAutobuildWiring(original, gateTemplate);
  if (gate.kind === "manual") return { ...gate, manualAddition: addition };
  try {
    let candidate = gate.candidate;
    const step = parse(candidate).verify as TomlTable;
    if ((step["idiom-check"] as TomlTable).skill !== "idiom-fix") {
      const span = assignmentValueSpan(
        candidate,
        "verify.idiom-check",
        "skill",
      );
      if (!span) throw new Error("skill has no patchable source span");
      const start = candidate.lastIndexOf("\n", span.start) + 1;
      const indent = /^[ \t]*/.exec(candidate.slice(start))?.[0] ?? "";
      candidate = `${candidate.slice(0, start)}${indent}${fixSkillLine}${candidate.slice(span.end)}`;
    }
    const after = parse(candidate);
    const av = after.verify;
    if (
      !isRecord(av) ||
      !isRecord(av["idiom-check"]) ||
      av["idiom-check"].kind !== "agent" ||
      av["idiom-check"].skill !== "idiom-fix"
    )
      throw new Error("Patched configuration did not validate semantically");
    if (endsWithNewline(candidate) !== endsWithNewline(original))
      throw new Error("Patch changed trailing-newline convention");
    return {
      kind: "ready",
      original,
      candidate,
      diff: createAutobuildDiff(original, candidate),
      complete: original === candidate,
      manualAddition: addition,
    };
  } catch (error) {
    return manualPlan(
      original,
      addition,
      `Autobuild configuration could not be edited safely: ${(error as Error).message}`,
    );
  }
}
