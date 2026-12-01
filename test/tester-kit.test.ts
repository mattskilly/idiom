import { existsSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Command, Option } from "commander";
import { expect, test } from "vitest";
import { createProgram } from "../src/cli.js";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFile(join(root, path), "utf8");
const kit = await read("docs/tester-kit.md");
const metadata = JSON.parse(await read("package.json"));
const readme = await read("README.md");
const plugin = JSON.parse(
  await read("plugins/claude/.claude-plugin/plugin.json"),
);
const claude = JSON.parse(await read(".claude-plugin/marketplace.json"));
const codex = JSON.parse(await read(".agents/plugins/marketplace.json"));
const source = metadata.repository.url.match(/github\.com\/(.+)\.git$/)[1];
const installer = `npx skills add ${source} --skill idiom`;
const mcp = `codex mcp add idiom -- ${plugin.mcpServers.idiom.command} ${plugin.mcpServers.idiom.args.join(" ")}`;
const installations = [
  `/plugin marketplace add ${source}`,
  `/plugin install ${plugin.name}@${claude.name}`,
  `codex plugin marketplace add ${source}`,
  `codex plugin add ${plugin.name}@${codex.name}`,
  mcp,
  installer,
];

function section(document: string, heading: string, level = 2): string {
  const marker = `${"#".repeat(level)} ${heading}\n`;
  const start = document.indexOf(marker);
  if (start < 0) throw new Error(`Missing section: ${heading}`);
  return document
    .slice(start + marker.length)
    .split(new RegExp(`\n#{1,${level}} `))[0] as string;
}

// Only single-line commands are authored here. Every shell/slash fence line is
// executable; prose templates are blockquotes so unknown executables fail closed.
function examples(document: string): string[] {
  const result: string[] = [];
  let fence: string | undefined;
  for (const line of document.split("\n")) {
    if (line.startsWith("```")) {
      fence = fence === undefined ? line.slice(3) : undefined;
    } else if (fence !== undefined) {
      if (["sh", "text"].includes(fence) && line.trim())
        result.push(line.trim());
    } else {
      for (const match of line.matchAll(/`([^`]+)`/g)) {
        const span = match[1] as string;
        if (/^(?:npx|idiom|codex|\/plugin)(?:\s|$)/.test(span))
          result.push(span);
      }
    }
  }
  return result;
}

const program = createProgram();

// Inspect Commander metadata only: parsing the live program would run hooks,
// including report collection. No onboarding command or action runs in this test.
function validateIdiom(args: string[]): string {
  let command = program;
  const lineage: Command[] = [program];
  const seen = new Set<Option>();
  const operands: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index] as string;
    if (token.startsWith("-")) {
      const [flag, assigned] = token.split("=", 2);
      const option = lineage
        .flatMap((item) => item.options)
        .find((item) => item.long === flag || item.short === flag);
      if (!option) throw new Error(`Unknown flag: ${token}`);
      seen.add(option);
      if (option.required || option.optional) {
        const next = args[index + 1];
        if (assigned === undefined && next && !next.startsWith("-")) index++;
        else if (option.required && !assigned)
          throw new Error(`Missing value: ${flag}`);
      } else if (assigned !== undefined) {
        throw new Error(`Unexpected value: ${flag}`);
      }
    } else if (command.commands.length > 0) {
      const child = command.commands.find(
        (item) => item.name() === token || item.aliases().includes(token),
      );
      if (!child) throw new Error(`Unknown command: ${token}`);
      command = child;
      lineage.push(child);
    } else {
      operands.push(token);
    }
  }
  if (command === program || command.commands.length > 0)
    throw new Error("Missing command");
  for (const option of lineage.flatMap((item) => item.options)) {
    if (option.mandatory && !seen.has(option))
      throw new Error(`Missing required option: ${option.long}`);
  }
  const positional = command.registeredArguments;
  if (operands.length < positional.filter((item) => item.required).length)
    throw new Error("Missing argument");
  if (
    !positional.some((item) => item.variadic) &&
    operands.length > positional.length
  )
    throw new Error("Unexpected argument");
  return lineage
    .slice(1)
    .map((item) => item.name())
    .join(" ");
}

function validateExample(example: string): string {
  // Quotes may enclose a single path/placeholder; this is not a shell parser.
  const words = (example.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((word) =>
    word.replace(/^(["'])(.*)\1$/, "$2"),
  );
  if (words[0] === "idiom") return validateIdiom(words.slice(1));
  if (words[0] === "npx" && words[1] === metadata.name)
    return validateIdiom(words.slice(2));
  if (!installations.includes(example))
    throw new Error(`Unknown installation example: ${example}`);
  if (example === mcp)
    return validateIdiom(words.slice(words.lastIndexOf("idiom") + 1));
  return "installation";
}

function validateInstallerPrerequisite(document: string): void {
  const entry = section(document, "Any agent", 3);
  if (!entry.includes(installer) || !/Node 22\.20\.0 or newer/.test(entry))
    throw new Error("Any-agent installer needs Node 22.20.0 or newer");
}

test("every kit command matches live CLI operands/options and checked installation sources", async () => {
  const commands = examples(kit);
  expect(commands.length).toBeGreaterThan(0);
  const checked = commands.map(validateExample);
  for (const name of ["quick", "rate", "init", "report", "mcp"])
    expect(checked).toContain(name);
  for (const invocation of [
    "quick http://localhost:3000",
    "init --yes",
    "report --on",
    "report --show",
    "report --off",
  ])
    expect(commands).toContain(`npx ${metadata.name} ${invocation}`);
  // Quick prints a report file; the rating example must select its containing
  // original run directory, even after repairs create a newer run.
  const review = section(kit, "Review, fix, and verify");
  const originalReport = review.match(
    /`(idiom-quick-reports\/[^`]+\/report\.html)`/,
  );
  expect(originalReport).not.toBeNull();
  const rateExamples = commands.filter((command) =>
    command.startsWith(`npx ${metadata.name} rate`),
  );
  expect(rateExamples).toEqual([
    `npx ${metadata.name} rate ${dirname(originalReport?.[1] ?? "")}`,
  ]);
  for (const example of installations) {
    expect(commands).toContain(example);
    expect(readme).toContain(example);
  }
  expect(plugin.mcpServers.idiom.args).toEqual([
    "-y",
    `--package=https://github.com/${source}/releases/download/v${metadata.version}/mattskilly-idiom-${metadata.version}.tgz`,
    "idiom",
    "mcp",
  ]);
  expect(
    claude.plugins.some((item: { name: string }) => item.name === plugin.name),
  ).toBe(true);
  expect(
    codex.plugins.some((item: { name: string }) => item.name === plugin.name),
  ).toBe(true);
  expect(await read("skills/idiom/SKILL.md")).toMatch(/^name: idiom$/m);
  expect(kit).toContain(`Node ${metadata.engines.node.slice(2)} or newer`);
  validateInstallerPrerequisite(kit);
});

test("the documentation validator rejects broken commands and understating installer prerequisites", () => {
  // Provider contract verified 2026-12-01: skills@1.9.1 engines.node >=22.20.0.
  // https://raw.githubusercontent.com/vercel-labs/skills/main/package.json
  // https://registry.npmjs.org/skills/latest (offline tests; no network dependency).
  expect(
    examples("Run `idiom quick URL` or `npx @mattskilly/idiom rate RUN`."),
  ).toEqual(["idiom quick URL", "npx @mattskilly/idiom rate RUN"]);
  for (const example of [
    "idiom nonexistent",
    "npx @mattskilly/idiom quick https://example.com --nonexistent",
    "idiom quick https://example.com --out",
    "idiom quick",
    "idiom reference add sample --url https://example.com",
    "idiom baseline nonexistent",
    "npm install nonexistent",
    mcp.replace("idiom mcp", "idiom nonexistent"),
  ])
    expect(() => validateExample(example), example).toThrow();
  expect(
    validateExample(
      "idiom --project PROJECT quick https://example.com --out OUTPUT",
    ),
  ).toBe("quick");
  expect(validateExample('idiom rate "RUN DIRECTORY"')).toBe("rate");
  expect(validateExample("idiom reference list")).toBe("reference list");
  expect(() =>
    validateInstallerPrerequisite(kit.replace("Node 22.20.0", "Node 22.12")),
  ).toThrow();
  expect(() =>
    validateInstallerPrerequisite(
      kit.replace("Node 22.20.0 or newer", "a current runtime"),
    ),
  ).toThrow();
});

function questions(document: string): string[] {
  return [...document.matchAll(/^\d\. (.+\?)$/gm)].map(
    (match) => match[1] as string,
  );
}

async function checkLinks(path: string, document: string): Promise<void> {
  for (const match of document.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = (match[1] as string).split("#")[0] as string;
    if (!target || /^(?:https?|mailto):/.test(target)) continue;
    await access(join(root, dirname(path), target));
    // Internal workshop docs are absent from public snapshots.
    expect(target).not.toMatch(
      /(?:roadmap|validation-plan|session-handoff)\.md/,
    );
  }
}

test("the ordered, public-safe kit has working links and matching workshop entry points/questions", async () => {
  const headings = [
    "Choose your start",
    "Review, fix, and verify",
    "Rate the original findings",
    "Optional report-back",
    "After a week",
    "Reach us",
  ];
  expect([...kit.matchAll(/^## (.+)$/gm)].map((match) => match[1])).toEqual(
    headings,
  );
  expect([...kit.matchAll(/^### (.+)$/gm)].map((match) => match[1])).toEqual([
    "Terminal",
    "Claude Code plugin",
    "Codex",
    "Any agent",
    "GitHub-synced, no terminal",
  ]);
  const opening = kit.split("\n\n")[1] as string;
  expect(opening.match(/\.(?: |$)/g)).toHaveLength(2);
  expect(opening).toContain("design skill you already use");
  const rating = section(kit, headings[2] as string);
  for (const phrase of [
    "original",
    "your own terminal",
    "outside the agent session",
    "No terminal",
    "older release",
    "Finding ID / rule",
    "Brief reason",
  ])
    expect(rating).toContain(phrase);
  for (const key of ["y", "n", "u", "s", "q"])
    expect(rating).toContain(`\`${key}\``);
  expect(kit).toContain("https://idiom.build/docs/github-no-terminal");
  await access(join(root, "site/docs/github-no-terminal.md"));
  expect(kit).toContain("https://github.com/mattskilly/idiom/issues/new");
  // Split the prohibited names so the public snapshot guard does not read them
  // in this test itself; same convention as fix-skill-template.test.ts.
  expect(kit).not.toMatch(
    /say[\s_-]?when|builder[\s_-]?core|unb[o]unce|ub-builde[r]|impeccabl[e]|taste-?skil[l]|tastechec[k]|design-dn[a]|claude-50[1]/i,
  );
  await checkLinks("docs/tester-kit.md", kit);
  const week = questions(section(kit, "After a week"));
  expect(week).toHaveLength(4);
  for (const path of ["docs/roadmap.md", "docs/validation-plan.md"]) {
    if (!existsSync(join(root, path))) continue;
    const document = await read(path);
    expect(document).toContain("](tester-kit.md)");
    await access(join(root, dirname(path), "tester-kit.md"));
    expect(document).toContain("before 1.0");
    expect(document).not.toMatch(
      /Outside users move to the first goal after 1\.0|\*\*After 1\.0:\*\* five outside/,
    );
    if (path.endsWith("validation-plan.md"))
      expect(questions(section(document, "Outside design partners"))).toEqual(
        week,
      );
  }
});
