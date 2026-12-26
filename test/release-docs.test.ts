import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
// @ts-expect-error The release helpers are plain Node ESM without declarations.
import * as lib from "../scripts/release-docs-lib.mjs";

const repositoryRoot = join(import.meta.dirname, "..");

const option = (long: string) => ({ long });
const PREVIOUS = {
  globalOptions: [option("--project")],
  commands: [
    { path: "check", options: [option("--json")] },
    { path: "brief", options: [] },
  ],
  rules: ["contrast"],
  mcp: { tools: [{ name: "idiom_check" }] },
};
const CURRENT = {
  ...PREVIOUS,
  commands: [
    { path: "check", options: [option("--json"), option("--list-all")] },
    { path: "brief", options: [] },
    { path: "brief gate", options: [option("--strict")] },
    { path: "approve", options: [option("--list")] },
  ],
  rules: ["contrast", "row-align"],
  mcp: { tools: [{ name: "idiom_check" }, { name: "idiom_approve" }] },
};
const current = lib.interfaceIndex(CURRENT);
const previous = lib.interfaceIndex(PREVIOUS);

const BODY = [
  "- `idiom approve <flow> --list` is new; `idiom check --json` is not.",
  "- `idiom brief gate --strict` exits 1. Run `bun install --frozen-lockfile`.",
  "- New `row-align`; `contrast` is fixed. The `idiom_approve` tool joins `idiom_check`.",
].join("\n");

const DOCS = {
  commands:
    "idiom approve <flow>\nidiom brief gate\n--list --strict and --list-all",
  rules: "### `contrast`\n\n### `row-align`\n",
  mcp: "`idiom_check` and `idiom_approve`",
  handwritten: new Map([
    ["README.md", "Use idiom approve. The row-align rule. idiom_approve."],
    ["site/index.html", "idiom brief gate"],
  ]),
  counted: new Map<string, string>(),
};

const check = (docs: Partial<typeof DOCS>, body = BODY) =>
  lib.checkReleaseDocs({
    label: "## [Unreleased]",
    body,
    current,
    previous,
    docs: { ...DOCS, ...docs },
  }).messages;

describe("release docs check", () => {
  test("extracts exactly what this release adds", () => {
    expect(lib.newItems(BODY, current, previous)).toEqual({
      commands: ["approve", "brief gate"],
      flags: ["--list", "--strict"],
      rules: ["row-align"],
      tools: ["idiom_approve"],
    });
  });

  test("new items missing from the reference docs fail with item and file", () => {
    expect(check({})).toEqual([]);
    expect(
      check({
        commands: "idiom brief gate --strict --list-all",
        rules: "### `contrast`\n\nrow-align",
        mcp: "idiom_approve",
      }),
    ).toEqual([
      "docs/commands.md: missing `idiom approve` (new command in CHANGELOG ## [Unreleased])",
      "docs/commands.md: missing `--list` (new flag in CHANGELOG ## [Unreleased])",
      "docs/rules.md: missing `row-align` (new rule in CHANGELOG ## [Unreleased])",
      "docs/mcp.md: missing `idiom_approve` (new MCP tool in CHANGELOG ## [Unreleased])",
    ]);
  });

  test("new commands, rules and tools need a hand-written mention; flags do not", () => {
    const messages = check({ handwritten: new Map([["README.md", "--list"]]) });
    expect(messages).toHaveLength(4);
    expect(messages[0]).toMatch(
      /^no mention of new command `idiom approve` in README\.md, site\/index\.html or site\/docs\/\*\.md/,
    );
    expect(messages.join("\n")).toContain("new rule `row-align`");
    expect(messages.join("\n")).toContain("new MCP tool `idiom_approve`");
    // A mention split by markup in the landing page counts.
    const html = lib.htmlText(
      "<code>idiom</code>&nbsp;<b>approve</b> <span>idiom brief\n gate</span> row-align idiom_approve",
    );
    expect(
      check({ handwritten: new Map([["site/index.html", html]]) }),
    ).toEqual([]);
  });

  test("release-docs-skip silences a missing mention, needs a reason, and is not extracted", () => {
    const skipped = `${BODY}\n\n<!-- release-docs-skip\n- \`idiom approve\`: plumbing\n- \`row-align\`: no headline\n- \`idiom_approve\`: covered elsewhere\n- \`idiom brief gate\`: internal\n-->`;
    expect(check({ handwritten: new Map() }, skipped)).toEqual([]);
    // Skips never cover the reference docs.
    expect(check({ rules: "", handwritten: new Map() }, skipped)).toEqual([
      "docs/rules.md: missing `row-align` (new rule in CHANGELOG ## [Unreleased])",
    ]);
    const bad = lib.parseSkips(
      "- note\n<!-- release-docs-skip\n- `idiom approve`\nnot an entry\n- `row-align`: ok\n-->",
    );
    expect([...bad.skips]).toEqual([["row-align", "ok"]]);
    expect(bad.errors).toHaveLength(2);
    expect(bad.errors[0]).toContain("`idiom approve` has no reason");
    expect(bad.errors[1]).toContain('cannot read "not an entry"');
    expect(lib.newItems(bad.body, current, previous).rules).toEqual([]);
  });

  test("prose counts must match the registered tools and the rules", () => {
    const counted = (text: string) =>
      check({ counted: new Map([["docs/commands.md", text]]) }, "");
    // CURRENT has 2 tools; DOCS.rules has 2 rule headings.
    expect(counted("x\nexposes eight local tools")).toEqual([
      'docs/commands.md:2: says "eight local tools" but 2 MCP tools are registered',
    ]);
    for (const ok of [
      "two MCP tools",
      "Two tools",
      "2 tools",
      "more than 1 measured checks",
      "at least two deterministic checks",
      "two checks and the tools and three craft checks",
    ])
      expect(counted(ok), ok).toEqual([]);
    expect(counted("more than two measured checks")).toHaveLength(1);
    expect(counted("at least three measured checks")).toHaveLength(1);
    expect(lib.parseNumber("twenty-one")).toBe(21);
    expect(lib.parseNumber("thirty two")).toBe(32);
    expect(lib.parseNumber("ninety")).toBe(90);
  });

  test("picks the section to check and the previous release", () => {
    const changelog =
      "# C\n\n## [Unreleased]\n\n- next\n\n## [v1.2.0] - 2030-01-02\n\n- b\n\n## [v1.1.0] - 2030-01-01\n\n- a\n";
    expect(lib.changelogSection(changelog)).toEqual({
      label: "## [Unreleased]",
      body: "- next",
      previous: "1.2.0",
    });
    expect(lib.changelogSection(changelog, "1.2.0")).toEqual({
      label: "## [v1.2.0] - 2030-01-02",
      body: "- b",
      previous: "1.1.0",
    });
    const empty = changelog.replace("- next\n\n", "");
    expect(lib.changelogSection(empty).label).toBe("## [v1.2.0] - 2030-01-02");
    expect(lib.changelogSection(empty, "1.1.0").previous).toBeUndefined();
    expect(() => lib.changelogSection(empty, "9.9.9")).toThrow(/v9\.9\.9/);
  });

  test("the real docs' counts agree with the interface and docs/rules.md", () => {
    const read = (file: string) =>
      readFileSync(join(repositoryRoot, file), "utf8");
    const site = readdirSync(join(repositoryRoot, "site/docs"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `site/docs/${name}`);
    const counted = new Map(
      ["README.md", "docs/commands.md", "docs/mcp.md", ...site].map((file) => [
        file,
        read(file),
      ]),
    );
    counted.set("site/index.html", lib.htmlText(read("site/index.html")));
    const snapshot = lib.interfaceIndex(
      JSON.parse(read("test/contract/interface.json")),
    );
    const claims: { kind: string }[] = [...counted.values()].flatMap(
      lib.countClaims,
    );
    expect(claims.some((claim) => claim.kind === "tools")).toBe(true);
    expect(claims.some((claim) => claim.kind === "checks")).toBe(true);
    expect(
      lib.checkReleaseDocs({
        label: "real",
        body: "",
        current: snapshot,
        previous: snapshot,
        docs: {
          commands: "",
          rules: read("docs/rules.md"),
          mcp: "",
          handwritten: new Map(),
          counted,
        },
      }).messages,
    ).toEqual([]);
  });
});
