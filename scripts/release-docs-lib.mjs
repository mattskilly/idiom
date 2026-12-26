// The release docs check for `bun run release:prepare` (and `--check`):
// every command, flag, rule and MCP tool a release's CHANGELOG section names
// as new must be in its reference doc and, except flags, mentioned in the
// README or a hand-written site page (or skipped with a reason); prose counts
// of MCP tools and measured checks must match the registered ones.
//
// "New" means: named in the section, in the current interface snapshot
// (test/contract/interface.json) and absent from the previous release's.
// Pure functions first; `runReleaseDocsCheck` is the only one doing IO.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const SNAPSHOT = "test/contract/interface.json";

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HEADING = /^## \[(.+?)\][^\n]*$/gm;
const DATED = /^v(\d+\.\d+\.\d+)$/;

/**
 * The CHANGELOG section a release check reads: `## [v<version>]` when given
 * and present, else a non-blank `## [Unreleased]`, else (no version given)
 * the newest dated section. `previous` is the next older release's version.
 */
export function changelogSection(changelog, version) {
  const headings = [...changelog.matchAll(HEADING)].map((match) => ({
    name: match[1],
    label: match[0].trim(),
    start: match.index,
    bodyStart: match.index + match[0].length,
  }));
  const section = (index) => {
    const heading = headings[index];
    const end = headings[index + 1]?.start ?? changelog.length;
    const previous = headings
      .slice(index + 1)
      .map((h) => DATED.exec(h.name)?.[1])
      .find(Boolean);
    return {
      label: heading.label,
      body: changelog.slice(heading.bodyStart, end).trim(),
      previous,
    };
  };
  if (version !== undefined) {
    const index = headings.findIndex((h) => h.name === `v${version}`);
    if (index !== -1) return section(index);
  }
  const unreleased = headings.findIndex((h) => h.name === "Unreleased");
  if (unreleased !== -1) {
    const found = section(unreleased);
    if (found.body !== "") return found;
  }
  if (version === undefined) {
    const dated = headings.findIndex((h) => DATED.test(h.name));
    if (dated !== -1) return section(dated);
  }
  throw new Error(
    version === undefined
      ? "CHANGELOG.md has no release notes to check: ## [Unreleased] is empty and there is no dated section"
      : `CHANGELOG.md has no ## [v${version}] section and ## [Unreleased] is empty`,
  );
}

const SKIP_BLOCK = /<!--\s*release-docs-skip\b([\s\S]*?)-->/g;
const SKIP_ENTRY = /^-\s+`([^`\n]+)`\s*(?::\s*(.*))?$/;

/**
 * Reads every `<!-- release-docs-skip … -->` block: one `- \`item\`: reason`
 * per line. Returns the skips, an error per unparsable line or missing
 * reason, and the body with the blocks removed.
 */
export function parseSkips(body) {
  const skips = new Map();
  const errors = [];
  for (const match of body.matchAll(SKIP_BLOCK)) {
    for (const raw of match[1].split("\n")) {
      const line = raw.trim();
      if (line === "") continue;
      const entry = SKIP_ENTRY.exec(line);
      if (!entry) {
        errors.push(
          `release-docs-skip: cannot read "${line}"; write one "- \`item\`: reason" per line`,
        );
        continue;
      }
      const reason = (entry[2] ?? "").trim();
      if (reason === "") {
        errors.push(
          `release-docs-skip: \`${entry[1]}\` has no reason; write "- \`${entry[1]}\`: reason"`,
        );
        continue;
      }
      skips.set(entry[1], reason);
    }
  }
  return { skips, errors, body: body.replace(SKIP_BLOCK, "") };
}

/** The commands, flags, rules and MCP tools an interface snapshot holds. */
export function interfaceIndex(snapshot = {}) {
  const commands = new Set();
  const flags = new Set();
  const flagNames = new Set();
  const addFlag = (path, long) => {
    if (!long) return;
    flags.add(`${path} ${long}`);
    flagNames.add(long);
  };
  for (const option of snapshot.globalOptions ?? []) addFlag("", option.long);
  for (const command of snapshot.commands ?? []) {
    commands.add(command.path);
    for (const option of command.options ?? [])
      addFlag(command.path, option.long);
  }
  return {
    commands,
    flags,
    flagNames,
    rules: new Set(snapshot.rules ?? []),
    tools: new Set((snapshot.mcp?.tools ?? []).map((tool) => tool.name)),
  };
}

const SPAN = /`([^`\n]+)`/g;
const FLAG = /(?<![\w-])--[a-z][a-z0-9-]*/g;
const TOOL = /\bidiom_[a-z0-9_]+\b/g;

/** The commands, flags, rules and tools `body` names that `previous` lacks. */
export function newItems(body, current, previous) {
  const found = {
    commands: new Set(),
    flags: new Set(),
    rules: new Set(),
    tools: new Set(),
  };
  for (const [, span] of body.matchAll(SPAN)) {
    const text = span.trim();
    if (text.startsWith("idiom ")) {
      const words = text.slice(6).trim().split(/\s+/);
      for (let length = Math.min(3, words.length); length > 0; length -= 1) {
        const path = words.slice(0, length).join(" ");
        if (!current.commands.has(path)) continue;
        if (!previous.commands.has(path)) found.commands.add(path);
        break;
      }
    }
    for (const [flag] of text.matchAll(FLAG)) {
      if (!current.flagNames.has(flag)) continue;
      const added = [...current.flags].some(
        (pair) => pair.endsWith(` ${flag}`) && !previous.flags.has(pair),
      );
      if (added) found.flags.add(flag);
    }
    if (current.rules.has(text) && !previous.rules.has(text))
      found.rules.add(text);
    for (const [tool] of text.matchAll(TOOL))
      if (current.tools.has(tool) && !previous.tools.has(tool))
        found.tools.add(tool);
  }
  return {
    commands: [...found.commands],
    flags: [...found.flags],
    rules: [...found.rules],
    tools: [...found.tools],
  };
}

const UNITS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = [
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
];
const NUMBER = `\\d+|(?:${TENS.join("|")})(?:[- ](?:${UNITS.slice(1, 10).join("|")}))?|${UNITS.join("|")}`;
const QUALIFIER = "(?:(more than|over|at least)\\s+)?";
const CLAIMS = [
  {
    kind: "tools",
    pattern: new RegExp(
      `\\b${QUALIFIER}(${NUMBER})\\s+(?:(?:local|MCP)\\s+)*tools\\b`,
      "gi",
    ),
  },
  {
    kind: "checks",
    pattern: new RegExp(
      `\\b${QUALIFIER}(${NUMBER})\\s+(?:(?:measured|deterministic)\\s+)+checks\\b`,
      "gi",
    ),
  },
];

export function parseNumber(text) {
  const word = text.toLowerCase();
  if (/^\d+$/.test(word)) return Number(word);
  const [first, second] = word.split(/[- ]/);
  const ten = TENS.indexOf(first);
  if (second === undefined) {
    if (ten !== -1) return (ten + 2) * 10;
    const small = UNITS.indexOf(first);
    return small === -1 ? undefined : small;
  }
  const one = UNITS.indexOf(second);
  return ten === -1 || one < 1 || one > 9 ? undefined : (ten + 2) * 10 + one;
}

/** Every prose count of MCP tools or measured checks in `text`, with its line. */
export function countClaims(text) {
  const claims = [];
  for (const { kind, pattern } of CLAIMS) {
    for (const match of text.matchAll(pattern)) {
      const n = parseNumber(match[2]);
      if (n === undefined) continue;
      claims.push({
        kind,
        n,
        qualifier: match[1]?.toLowerCase(),
        line: text.slice(0, match.index).split("\n").length,
        phrase: match[0].replace(/\s+/g, " "),
      });
    }
  }
  return claims.sort((a, b) => a.line - b.line);
}

/** HTML as readable text: tags dropped (their newlines kept), `&nbsp;` a space. */
export function htmlText(html) {
  return html
    .replace(/<[^>]*>/g, (tag) => tag.replace(/[^\n]/g, ""))
    .replace(/&nbsp;|&#160;/g, " ");
}

const commandMention = (path) =>
  new RegExp(
    `\\bidiom\\s+${path.split(" ").map(escapeRegExp).join("\\s+")}(?![\\w-])`,
  );
const flagMention = (flag) =>
  new RegExp(`(?<![\\w-])${escapeRegExp(flag)}(?![a-z0-9-])`);
const idMention = (id) =>
  new RegExp(`(?<![\\w-])${escapeRegExp(id)}(?![\\w-])`);
const ruleHeading = (id) => new RegExp(`^### \`${escapeRegExp(id)}\``, "m");
const RULE_HEADINGS = /^### `[^`\n]+`/gm;

const HANDWRITTEN = "README.md, site/index.html or site/docs/*.md";

/**
 * Every failure for a release section: reference docs (part 1), hand-written
 * mentions (part 2) and prose counts (part 3). `docs` holds the texts:
 * `{ commands, rules, mcp, handwritten: Map, counted: Map }`.
 */
export function checkReleaseDocs({ label, body, current, previous, docs }) {
  const { skips, errors, body: notes } = parseSkips(body);
  const items = newItems(notes, current, previous);
  const messages = [];

  const reference = [
    ...items.commands.map((path) => ({
      kind: "command",
      item: `idiom ${path}`,
      file: "docs/commands.md",
      found: commandMention(path).test(docs.commands),
    })),
    ...items.flags.map((flag) => ({
      kind: "flag",
      item: flag,
      file: "docs/commands.md",
      found: flagMention(flag).test(docs.commands),
    })),
    ...items.rules.map((id) => ({
      kind: "rule",
      item: id,
      file: "docs/rules.md",
      found: ruleHeading(id).test(docs.rules),
    })),
    ...items.tools.map((tool) => ({
      kind: "MCP tool",
      item: tool,
      file: "docs/mcp.md",
      found: docs.mcp.includes(`\`${tool}\``),
    })),
  ];
  for (const { kind, item, file, found } of reference)
    if (!found)
      messages.push(
        `${file}: missing \`${item}\` (new ${kind} in CHANGELOG ${label})`,
      );

  const handwritten = [...docs.handwritten.values()];
  const mentioned = (pattern) => handwritten.some((text) => pattern.test(text));
  const headline = [
    ...items.commands.map((path) => ({
      kind: "command",
      item: `idiom ${path}`,
      pattern: commandMention(path),
    })),
    ...items.rules.map((id) => ({
      kind: "rule",
      item: id,
      pattern: idMention(id),
    })),
    ...items.tools.map((tool) => ({
      kind: "MCP tool",
      item: tool,
      pattern: idMention(tool),
    })),
  ];
  for (const { kind, item, pattern } of headline)
    if (!skips.has(item) && !mentioned(pattern))
      messages.push(
        `no mention of new ${kind} \`${item}\` in ${HANDWRITTEN}; mention it, or list it under release-docs-skip in the changelog section with a reason`,
      );
  messages.push(...errors);

  const actual = {
    tools: current.tools.size,
    checks: (docs.rules.match(RULE_HEADINGS) ?? []).length,
  };
  const noun = {
    tools: "MCP tools are registered",
    checks: "rules are in docs/rules.md",
  };
  for (const [file, text] of docs.counted) {
    for (const claim of countClaims(text)) {
      const value = actual[claim.kind];
      const ok =
        claim.qualifier === "at least"
          ? value >= claim.n
          : claim.qualifier
            ? value > claim.n
            : value === claim.n;
      if (!ok)
        messages.push(
          `${file}:${claim.line}: says "${claim.phrase}" but ${value} ${noun[claim.kind]}`,
        );
    }
  }
  return { messages, items };
}

const REQUIRED = [
  "README.md",
  "docs/commands.md",
  "docs/rules.md",
  "docs/mcp.md",
  "site/index.html",
];

/**
 * Reads the repository (preferring `texts` for files given in memory) and
 * runs `checkReleaseDocs`. `section` overrides reading CHANGELOG.md. `run`
 * reads the previous release's snapshot with `git show`.
 * Returns `{ label, messages, items }`.
 */
export async function runReleaseDocsCheck({
  root,
  version,
  section,
  texts = new Map(),
  run,
}) {
  const messages = [];
  const read = async (file) =>
    texts.has(file)
      ? texts.get(file)
      : readFile(join(root, file), "utf8").catch(() => undefined);

  let chosen = section;
  if (chosen === undefined) {
    const changelog = await read("CHANGELOG.md");
    if (changelog === undefined)
      return {
        label: "CHANGELOG.md",
        messages: ["CHANGELOG.md: file is missing"],
        items: undefined,
      };
    try {
      chosen = changelogSection(changelog, version);
    } catch (error) {
      return {
        label: "CHANGELOG.md",
        messages: [error.message],
        items: undefined,
      };
    }
  }
  const { label, body, previous } = chosen;

  const snapshotText = await read(SNAPSHOT);
  if (snapshotText === undefined) messages.push(`${SNAPSHOT}: file is missing`);
  const current = interfaceIndex(snapshotText ? JSON.parse(snapshotText) : {});
  let before = interfaceIndex({});
  if (previous !== undefined) {
    const shown = run("git", ["show", `v${previous}:${SNAPSHOT}`], {
      capture: true,
    });
    if ((shown?.status ?? 1) === 0 && shown.stdout)
      before = interfaceIndex(JSON.parse(shown.stdout));
    else
      messages.push(
        `cannot read the interface snapshot at v${previous}; fetch the tag (git fetch origin tag v${previous})`,
      );
  }

  const files = new Map();
  for (const file of REQUIRED) {
    const text = await read(file);
    if (text === undefined) messages.push(`${file}: file is missing`);
    files.set(file, text ?? "");
  }
  const siteDocs = await readdir(join(root, "site/docs")).catch(() => []);
  for (const name of siteDocs.filter((n) => n.endsWith(".md")).sort()) {
    const file = `site/docs/${name}`;
    files.set(file, (await read(file)) ?? "");
  }
  const page = (file) =>
    file.endsWith(".html") ? htmlText(files.get(file)) : files.get(file);
  const siteFiles = [...files.keys()].filter((f) => f.startsWith("site/"));
  const handwritten = new Map(
    ["README.md", ...siteFiles].map((file) => [file, page(file)]),
  );
  const counted = new Map(
    ["README.md", "docs/commands.md", "docs/mcp.md", ...siteFiles].map(
      (file) => [file, page(file)],
    ),
  );

  if (messages.length > 0) return { label, messages, items: undefined };
  const result = checkReleaseDocs({
    label,
    body,
    current,
    previous: before,
    docs: {
      commands: files.get("docs/commands.md"),
      rules: files.get("docs/rules.md"),
      mcp: files.get("docs/mcp.md"),
      handwritten,
      counted,
    },
  });
  return { label, ...result };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One summary line for a passing check. */
export function summaryLine(items) {
  return `docs: ${plural(items.commands.length, "new command")}, ${plural(items.flags.length, "flag")}, ${plural(items.rules.length, "rule")}, ${plural(items.tools.length, "MCP tool")} checked; counts agree`;
}
