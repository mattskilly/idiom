import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { readDesignMd } from "../src/system/learn/design-md.js";
import { discoverSources } from "../src/system/learn/discover.js";
import { extractSources } from "../src/system/learn/extract.js";

const fixture = join(import.meta.dirname, "fixtures", "shared-design-file");
const values = (markdown: string) =>
  Object.fromEntries(
    readDesignMd(markdown).tokens.map((token) => [token.name, token.value]),
  );

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

test("front matter: nested groups, resolved references, kinds and component sizes", async () => {
  const read = readDesignMd(await readFile(join(fixture, "DESIGN.md"), "utf8"));
  const byName = Object.fromEntries(read.tokens.map((t) => [t.name, t]));
  expect(byName["colors.accent"]).toMatchObject({
    value: "#1a5fb4",
    kind: "color",
    source: { path: "DESIGN.md", key: "colors.accent" },
  });
  expect(byName["colors.neutral.muted"]?.value).toBe("rgb(92 92 99)");
  expect(byName["rounded.sm"]?.kind).toBe("radius");
  expect(byName["typography.headline.fontSize"]).toMatchObject({
    value: "2rem",
    kind: "other",
  });
  expect(byName["components.button-primary.height"]).toMatchObject({
    value: "40px",
    kind: "control-height",
  });
  // A bare number in spacing is a column count, never a length.
  expect(byName["spacing.gutter"]?.value).toBe("24px");
  expect(byName["spacing.columns"]).toBeUndefined();
  expect(read.diagnostics.join("\n")).toContain("spacing.columns");
  expect(read.components).toEqual([
    expect.objectContaining({ words: ["button", "primary"], height: 40 }),
  ]);
});

test("skips named colours and cyclic references with a diagnostic, never throws", () => {
  const read = readDesignMd(
    [
      "---",
      "colors:",
      "  named: rebeccapurple",
      "  a: '{colors.b}'",
      "  b: '{colors.a}'",
      "  ok: '#000'",
      "---",
      "```yaml",
      "rounded:",
      "  lg: 12px",
      "```",
      "---",
      "not: [valid",
    ].join("\n"),
  );
  expect(read.tokens.map((t) => t.name).sort()).toEqual([
    "colors.ok",
    "rounded.lg",
  ]);
  expect(read.diagnostics.join("\n")).toMatch(/colors\.named[\s\S]*cyclic/);
  expect(readDesignMd("---\ncolors: [\n---\n").tokens).toEqual([]);
});

test("prose sections: bullets and single-name table rows", () => {
  expect(
    values(
      [
        "## Colors",
        "- **Primary**: `#0055ff` for actions",
        "- **Ink** (`#111111`)",
        "- Surface: #ffffff",
        "- Brand / Accent: #ff0000",
        "",
        "| Token | Light | Use |",
        "| --- | --- | --- |",
        "| `--warn` | `#ffaa00` | warnings |",
        "| `--a` / `--b` | `#123456` | pair |",
        "## Shapes",
        "- Card: 12px corners",
        "## Spacing",
        "- Docs: a three-column grid of 13rem",
      ].join("\n"),
    ),
  ).toEqual({
    "colors.primary": "#0055ff",
    "colors.ink": "#111111",
    "colors.surface": "#ffffff",
    "colors.warn": "#ffaa00",
    "rounded.card": "12px",
  });
});

test("Idiom's own template states no tokens and is never a learn source", async () => {
  const template = await readFile(
    join(import.meta.dirname, "..", "templates", "DESIGN.md"),
    "utf8",
  );
  expect(readDesignMd(template).tokens).toEqual([]);
  const root = await mkdtemp(join(tmpdir(), "idiom-design-md-"));
  directories.push(root);
  await writeFile(join(root, "DESIGN.md"), template);
  expect(await discoverSources(root)).toEqual([]);
});

test("a root DESIGN.md in the shared layout is a learn source; a nested one is not", async () => {
  const root = await mkdtemp(join(tmpdir(), "idiom-design-md-"));
  directories.push(root);
  await cp(join(fixture, "DESIGN.md"), join(root, "DESIGN.md"));
  await mkdir(join(root, "docs"));
  await cp(join(fixture, "DESIGN.md"), join(root, "docs", "DESIGN.md"));
  const extraction = await extractSources(root);
  expect(extraction.sources).toEqual([
    { path: "DESIGN.md", kind: "design-md" },
  ]);
  expect(extraction.tokens.map((t) => t.name)).toContain("colors.primary");
});
