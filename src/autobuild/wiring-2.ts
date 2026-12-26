import { parse, type TomlTable, type TomlValue } from "smol-toml";
import { readAutobuild2Gate } from "../doctor/gate-wiring.js";
import { sameToml } from "../wiring/toml.js";
import { autobuildKeyMarkers, gateCommand } from "./schema.js";
import {
  addAssignmentToTable,
  addTableAtEnd,
  appendIdiomToArray,
  assignmentValueSpan,
  endsWithNewline,
  newlineOf,
  uniqueTable,
} from "./wiring.js";

/**
 * The Autobuild 2 form of the gate: one shell string in `[verify].commands`,
 * plus `[commands].setup` when a project has none, so a fresh build worktree
 * has `idiom` installed. Comments, order and every other key are kept.
 */
export type Autobuild2Plan =
  | {
      kind: "ready";
      candidate: string;
      gate: "added" | "present";
      setup: "added" | "present" | "not-detected";
    }
  | { kind: "manual"; reason: string; addition: string };

/** What to add by hand when a config cannot be edited safely. */
export const autobuild2GateAddition = `[verify]\ncommands = [${JSON.stringify(gateCommand)}]\n`;

const isTable = (value: TomlValue | undefined): value is TomlTable =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Date);

function addToTable(
  source: string,
  document: TomlTable,
  table: "verify" | "commands",
  assignment: string,
): string {
  if (document[table] === undefined)
    return addTableAtEnd(source, table, [assignment]);
  if (uniqueTable(source, table) === undefined)
    throw new Error(`[${table}] is not a standard table`);
  return addAssignmentToTable(source, table, assignment);
}

/** The document without the two keys this planner may change. */
function otherKeys(document: TomlTable): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...document };
  for (const [table, key] of [
    ["verify", "commands"],
    ["commands", "setup"],
  ] as const) {
    const value = document[table];
    if (!isTable(value)) continue;
    const { [key]: _, ...others } = value;
    // An absent table and one holding only our key mean the same.
    if (Object.keys(others).length) rest[table] = others;
    else delete rest[table];
  }
  return rest;
}

/** Pure: the config text with the gate wired, or why it was left alone. */
export function planAutobuild2Gate(
  source: string,
  options: { setup?: string | undefined },
): Autobuild2Plan {
  try {
    const document = parse(source);
    const { entries, single, gate } = readAutobuild2Gate(document);
    const { commands } = document;
    if (commands !== undefined && !isTable(commands))
      throw new Error("[commands] is not a table");
    let candidate = source;
    if (gate === undefined) {
      const list = `commands = [${JSON.stringify(gateCommand)}]`;
      // A new `commands` key would override the project's own command.
      if (single)
        throw new Error(
          `[verify].command is the single-command form; change it to commands = [${JSON.stringify(entries[0])}, ${JSON.stringify(gateCommand)}]`,
        );
      const span = assignmentValueSpan(source, "verify", "commands");
      candidate = span
        ? appendIdiomToArray(source, span, gateCommand)
        : addToTable(source, document, "verify", list);
    }
    const setup =
      commands?.setup !== undefined
        ? "present"
        : options.setup
          ? "added"
          : "not-detected";
    if (setup === "added")
      candidate = addToTable(
        candidate,
        document,
        "commands",
        `setup = ${JSON.stringify(options.setup)}`,
      );
    if (candidate !== source && source !== "") {
      const newline = newlineOf(source);
      if (endsWithNewline(source) && !endsWithNewline(candidate))
        candidate += newline;
      else if (!endsWithNewline(source) && endsWithNewline(candidate))
        candidate = candidate.slice(0, -newline.length);
    }
    // The edit changed exactly the keys it meant to, and nothing else.
    const after = parse(candidate);
    const written = readAutobuild2Gate(after);
    if (
      !sameToml(
        written.entries,
        gate === undefined ? [...entries, gateCommand] : entries,
      ) ||
      !sameToml(
        isTable(after.commands) ? after.commands.setup : undefined,
        setup === "added" ? options.setup : commands?.setup,
      ) ||
      !sameToml(otherKeys(after), otherKeys(document)) ||
      !sameToml(
        autobuildKeyMarkers(candidate).v1,
        autobuildKeyMarkers(source).v1,
      )
    )
      throw new Error("the edit would change more than the Idiom gate");
    return {
      kind: "ready",
      candidate,
      gate: gate === undefined ? "added" : "present",
      setup,
    };
  } catch (error) {
    return {
      kind: "manual",
      reason: `Autobuild configuration could not be edited safely: ${(error as Error).message}`,
      addition: autobuild2GateAddition,
    };
  }
}
