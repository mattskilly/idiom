/**
 * Which projects a CI file runs Idiom's gate for, read from its commands.
 * Pure; works on any of the CI files (YAML or a shell script) without
 * parsing YAML, so hand-edited files that don't parse still read.
 *
 * Rules:
 * - Comment lines are dropped; a line ending in an unescaped `\` joins the
 *   next one.
 * - A YAML lead-in (`- `, `[`, `{`, `key: `) is stripped; a line under a prose
 *   key (`name`, `description`, `title`, `expose_as`, `displayName`, `label`)
 *   is never a command, except inside a flow mapping, where only that entry
 *   (up to the next `, `) is prose. A wholly quoted YAML scalar is unwrapped.
 * - The rest is read as shell words (quotes and backslashes honoured) split
 *   into simple commands at `;`, `&`, `|`, `(`, `)` and a YAML `, `. A
 *   command that is one quoted word with a space in it is a quoted YAML item
 *   (`script: ["npm ci", "idiom check"]`) and is read again as a command line.
 * - A command counts when, after reserved words (`if`, `!`, …), variable
 *   assignments, wrappers (`exec`, `env`, `timeout 600`, `xvfb-run -a`, …,
 *   with their options) and at most one package runner (`npx`, `pnpm exec`,
 *   `yarn run`, `pnpm --filter web exec`, …), its executable is Idiom
 *   (`idiom`, a path ending in `/idiom`, or after a runner the package name
 *   with an optional version) and its subcommand is `check`. Its project is
 *   the last `--project`.
 *
 * Known limits, each read as "not this project", never as a false credit: a
 * folded YAML scalar that splits a command over lines without backslashes; a
 * `--project "$VAR"` value is taken literally. The reader has no YAML
 * structure, so an `idiom check` line inside a prose block scalar
 * (`description: |`) still counts.
 */
import { PACKAGE_NAME } from "../update/notice.js";

type Word = { text: string; quoted: boolean };

const PROSE_KEYS = new Set([
  "name",
  "description",
  "title",
  "expose_as",
  "displayName",
  "label",
]);
const RESERVED = new Set([
  "if",
  "then",
  "else",
  "elif",
  "do",
  "while",
  "until",
  "!",
]);
/**
 * Commands that run the rest of the line: the options that take a value, and
 * how many plain words (a duration, say) come before the command.
 */
const WRAPPERS: Record<string, { valued: string[]; positional: number }> = {
  exec: { valued: ["-a"], positional: 0 },
  time: { valued: ["-f", "-o"], positional: 0 },
  command: { valued: [], positional: 0 },
  env: { valued: ["-u", "--unset", "-C", "--chdir"], positional: 0 },
  nohup: { valued: [], positional: 0 },
  nice: { valued: ["-n", "--adjustment"], positional: 0 },
  timeout: { valued: ["-s", "--signal", "-k", "--kill-after"], positional: 1 },
  sudo: { valued: ["-u", "-g", "-C", "-h", "-p", "-U"], positional: 0 },
  "xvfb-run": {
    valued: [
      "-s",
      "--server-args",
      "-n",
      "--server-num",
      "-e",
      "--error-file",
      "-f",
      "--auth-file",
      "-p",
      "--xauth-protocol",
      "-w",
      "--wait",
    ],
    positional: 0,
  },
};
const RUNNERS = new Set(["npx", "bunx", "pnpx"]);
const RUNNER_SUBCOMMANDS: Record<string, string[]> = {
  pnpm: ["exec", "dlx", "run"],
  yarn: ["exec", "dlx", "run"],
  npm: ["exec"],
  bun: ["x", "run"],
};
/** Runners that run a local bin without a subcommand (`pnpm idiom check`). */
const BARE_RUNNERS = new Set(["pnpm", "yarn"]);
const VALUED_RUNNER_OPTIONS = new Set([
  "-p",
  "--package",
  "-c",
  "--call",
  "--filter",
  "-F",
  "--dir",
  "-C",
  "--cwd",
  "--prefix",
  "--workspace",
]);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const KEY = /^[A-Za-z_][\w.-]*:$/;

/** Lines with comments dropped and backslash continuations joined. */
function logicalLines(text: string): string[] {
  const lines: string[] = [];
  let pending: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const joined = pending === undefined ? line : `${pending} ${line}`;
    const trailing = /\\*$/.exec(joined)?.[0].length ?? 0;
    if (trailing % 2 === 1) pending = joined.slice(0, -1);
    else {
      lines.push(joined);
      pending = undefined;
    }
  }
  if (pending !== undefined) lines.push(pending);
  return lines;
}

/**
 * The line without its YAML lead-in, or undefined under a prose key. Inside a
 * flow mapping the prose key is kept, so only its own entry is dropped (by
 * {@link gateProjects}) and a later `run: …` entry still reads.
 */
function withoutLeadIn(line: string): string | undefined {
  let rest = line;
  let flowMapping = false;
  for (;;) {
    const match =
      /^\s*(?:-(?=\s|$)|\[|(\{)|([A-Za-z_][\w.-]*):(?=\s|$))\s*/.exec(rest);
    if (match === null || match[0].length === 0) break;
    if (match[1] !== undefined) flowMapping = true;
    if (match[2] !== undefined && PROSE_KEYS.has(match[2])) {
      if (!flowMapping) return undefined;
      return rest.trimStart();
    }
    rest = rest.slice(match[0].length);
  }
  const double = /^"((?:[^"\\]|\\.)*)"\s*$/.exec(rest);
  if (double?.[1] !== undefined) return double[1].replace(/\\(["\\])/g, "$1");
  const single = /^'((?:[^']|'')*)'\s*$/.exec(rest);
  if (single?.[1] !== undefined) return single[1].replaceAll("''", "'");
  return rest;
}

/** Shell words, split into simple commands. */
function simpleCommands(line: string): Word[][] {
  const commands: Word[][] = [];
  let command: Word[] = [];
  let text: string | undefined;
  let quoted = false;
  const endWord = () => {
    if (text !== undefined) command.push({ text, quoted });
    text = undefined;
    quoted = false;
  };
  const endCommand = () => {
    endWord();
    if (command.length) commands.push(command);
    command = [];
  };
  for (let index = 0; index < line.length; index++) {
    const char = line[index] as string;
    if (char === "'") {
      const close = line.indexOf("'", index + 1);
      const end = close < 0 ? line.length : close;
      text = (text ?? "") + line.slice(index + 1, end);
      quoted = true;
      index = end;
    } else if (char === '"') {
      let value = "";
      index++;
      while (index < line.length && line[index] !== '"') {
        const next = line[index + 1];
        if (
          line[index] === "\\" &&
          next !== undefined &&
          '"\\$`'.includes(next)
        ) {
          value += next;
          index += 2;
        } else value += line[index++];
      }
      text = (text ?? "") + value;
      quoted = true;
    } else if (char === "\\") {
      text = (text ?? "") + (line[index + 1] ?? "");
      index++;
    } else if (char === "$" && line[index + 1] === "{") {
      const close = line.indexOf("}", index);
      const end = close < 0 ? line.length - 1 : close;
      text = (text ?? "") + line.slice(index, end + 1);
      index = end;
    } else if (char === "#" && text === undefined) break;
    else if (";&|()".includes(char)) endCommand();
    else if (char === "," && /^\s|^$/.test(line.slice(index + 1, index + 2)))
      endCommand();
    else if (/\s/.test(char) || "[]{}".includes(char)) endWord();
    else text = (text ?? "") + char;
  }
  endCommand();
  return commands;
}

const normalise = (value: string) => {
  const path = value.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  return path === "" ? "." : path;
};

/** Where the words after `from` stop being options (`--` is consumed). */
function skipOptions(words: Word[], from: number, valued: Set<string>) {
  let at = from;
  for (;;) {
    const word = words[at]?.text;
    if (word === undefined) return at;
    if (word === "--") return at + 1;
    if (!word.startsWith("-") || word === "-") return at;
    at += valued.has(word) ? 2 : 1;
  }
}

/** The projects a simple command runs Idiom's gate for. */
function gateProjects(words: Word[]): string[] {
  let at = 0;
  const text = (offset = 0) => words[at + offset]?.text;
  const plain = () => words[at] !== undefined && !words[at]?.quoted;
  if (plain() && KEY.test(text() ?? "")) {
    if (PROSE_KEYS.has((text() ?? "").slice(0, -1))) return [];
    at++;
  }
  const only = words[at];
  if (at === words.length - 1 && only?.quoted && /\s/.test(only.text))
    return simpleCommands(only.text).flatMap(gateProjects);
  const project = gateProject(words, at);
  return project === undefined ? [] : [project];
}

/** The project a simple command from `start` runs Idiom's gate for, if it does. */
function gateProject(words: Word[], start: number): string | undefined {
  let at = start;
  const text = (offset = 0) => words[at + offset]?.text;
  const plain = () => words[at] !== undefined && !words[at]?.quoted;
  for (;;) {
    const word = text();
    if (word === undefined) return undefined;
    const wrapper = plain() ? WRAPPERS[word] : undefined;
    if (wrapper !== undefined && Object.hasOwn(WRAPPERS, word))
      at =
        skipOptions(words, at + 1, new Set(wrapper.valued)) +
        wrapper.positional;
    else if (plain() && (RESERVED.has(word) || ASSIGNMENT.test(word))) at++;
    else break;
  }
  let runner = false;
  const first = text() ?? "";
  if (RUNNERS.has(first)) {
    runner = true;
    at++;
  } else if (RUNNER_SUBCOMMANDS[first] !== undefined) {
    const next = skipOptions(words, at + 1, VALUED_RUNNER_OPTIONS);
    if (RUNNER_SUBCOMMANDS[first]?.includes(words[next]?.text ?? "")) {
      runner = true;
      at = next + 1;
    } else if (BARE_RUNNERS.has(first)) {
      runner = true;
      at = next;
    }
  }
  if (runner)
    for (;;) {
      const word = text();
      if (word === undefined) return undefined;
      if (word === "--") {
        at++;
        break;
      }
      if (!word.startsWith("-")) break;
      at += VALUED_RUNNER_OPTIONS.has(word) ? 2 : 1;
    }
  const executable = text();
  if (executable === undefined) return undefined;
  const idiom =
    executable === "idiom" ||
    (executable.includes("/") && executable.split("/").at(-1) === "idiom") ||
    (runner &&
      (executable === PACKAGE_NAME ||
        executable.startsWith(`${PACKAGE_NAME}@`)));
  if (!idiom) return undefined;
  at++;
  let project = ".";
  let subcommand: string | undefined;
  for (; at < words.length; at++) {
    const word = text() as string;
    if (word === "--project") {
      const value = text(1);
      if (value !== undefined) project = normalise(value);
      at++;
    } else if (word.startsWith("--project="))
      project = normalise(word.slice("--project=".length));
    else if (word.startsWith("-")) continue;
    else if (subcommand === undefined) {
      subcommand = word;
      if (subcommand !== "check") return undefined;
    }
  }
  return subcommand === "check" ? project : undefined;
}

/**
 * The project each `idiom … check` command in a CI file names, distinct and
 * in order: `"."` when the command has no `--project`.
 */
export function ciRecipeProjects(text: string): string[] {
  const projects: string[] = [];
  for (const line of logicalLines(text)) {
    const rest = withoutLeadIn(line);
    if (rest === undefined) continue;
    for (const command of simpleCommands(rest))
      for (const project of gateProjects(command))
        if (!projects.includes(project)) projects.push(project);
  }
  return projects;
}
