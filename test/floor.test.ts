import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { bulletIds, parseFloor } from "../src/context/floor.js";
import { floorKindLines } from "../src/context/floor-kinds.js";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFile(join(root, path), "utf8");

async function rules() {
  const text = await read("docs/rules.md");
  return [
    ...text.matchAll(/^### `([^`]+)`\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/gm),
  ].map((match) => {
    const body = match[2] as string;
    const entry = (label: string) =>
      new RegExp(`^- \\*\\*${label}:\\*\\* *(.*)$`, "m").exec(body)?.[1] ?? "";
    return {
      id: match[1] as string,
      severity: entry("Severity"),
      configure: entry("Configure or decide"),
    };
  });
}

const floorSource = () => read("templates/idiom/floor.md");

test("every cited rule id has a section in docs/rules.md", async () => {
  const known = new Set((await rules()).map((rule) => rule.id));
  const { bullets } = parseFloor(await floorSource());
  expect(bullets.length).toBeGreaterThan(0);
  for (const bullet of bullets) expect(bullet.ids.length).toBeGreaterThan(0);
  expect(
    bullets.flatMap((bullet) => bullet.ids).filter((id) => !known.has(id)),
  ).toEqual([]);
  const kindIds = Object.values(floorKindLines).flat().flatMap(bulletIds);
  expect(kindIds.length).toBeGreaterThan(0);
  expect(kindIds.filter((id) => !known.has(id))).toEqual([]);
});

test("each surface kind has 3-5 short one-line bullets that cite rule ids", () => {
  for (const [kind, lines] of Object.entries(floorKindLines)) {
    expect(lines.length, kind).toBeGreaterThanOrEqual(3);
    expect(lines.length, kind).toBeLessThanOrEqual(5);
    for (const line of lines) {
      expect(line.startsWith("- ")).toBe(true);
      expect(line).not.toContain("\n");
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(200);
      expect(bulletIds(line).length).toBeGreaterThan(0);
    }
    expect(Buffer.byteLength(lines.join("\n")), kind).toBeLessThanOrEqual(700);
  }
});

test("every major-severity rule in the default gate is cited", async () => {
  // Required: the Severity entry mentions "major" anywhere as a whole word,
  // and the Configure entry does not start with "Opt-in". "Mentions", not
  // "starts with": a rule such as native-control is minor in general but
  // major in one case, runs by default, and so can fail the default gate.
  const required = (await rules())
    .filter(
      (rule) =>
        /\bmajor\b/.test(rule.severity) && !rule.configure.startsWith("Opt-in"),
    )
    .map((rule) => rule.id);
  expect(required.length).toBeGreaterThanOrEqual(40);
  expect(required).toEqual(
    expect.arrayContaining(["native-control", "contrast", "clipped-text"]),
  );
  expect(required).not.toContain("design-drift");
  expect(required).not.toContain("frame");
  // The base floor, or a surface kind's lines (alarm-at-rest is major only
  // on a declared operate surface).
  const cited = new Set([
    ...parseFloor(await floorSource()).bullets.flatMap((bullet) => bullet.ids),
    ...Object.values(floorKindLines).flat().flatMap(bulletIds),
  ]);
  expect(required.filter((id) => !cited.has(id))).toEqual([]);
});

test("the spec's named rules are all cited", async () => {
  const cited = new Set(
    parseFloor(await floorSource()).bullets.flatMap((bullet) => bullet.ids),
  );
  const named = [
    "loading-state-missing",
    "loading-stuck",
    "empty-state",
    "error-state-missing",
    "retry-blocked",
    "selected-state",
    "disabled-highlight",
    "contrast",
    "focus-visible",
    "target-size",
    "line-length",
    "heading-structure",
    "layout-shift",
    "interaction-shift",
    "error-text",
    "copy-lint",
    "clipped-text",
    "element-overlap",
    "token-drift",
    "scale-conformance",
  ];
  expect(named.filter((id) => !cited.has(id))).toEqual([]);
});

test("the floor stays short: 60 lines, 3,950 bytes, one line per bullet", async () => {
  const source = await floorSource();
  expect(source.trimEnd().split("\n").length).toBeLessThanOrEqual(60);
  expect(Buffer.byteLength(source)).toBeLessThanOrEqual(3950);
  const lines = source.split("\n");
  for (const [index, line] of lines.entries())
    if (line.startsWith("- "))
      expect(
        lines[index + 1] === "" || lines[index + 1]?.startsWith("- "),
      ).toBe(true);
  const parsed = parseFloor(source);
  expect(parsed.lines[0]).toBe("### Every surface handles its states");
  expect(parsed.lines.some((line) => line.startsWith("# "))).toBe(false);
});

test("craft lines the brief no longer repeats are cited in the floor", async () => {
  const cited = new Set(
    parseFloor(await floorSource()).bullets.flatMap((bullet) => bullet.ids),
  );
  const moved = [
    "duplicate-entry",
    "glyph-icon",
    "icon-meaning",
    "numeric-align",
    "disclosure-affordance",
    "empty-frame",
    "native-scrollbar",
    "control-gap",
    "negative-spacing",
    "text-centering",
    "invented-content",
  ];
  expect(moved.filter((id) => !cited.has(id))).toEqual([]);
});

test("both generated references/floor.md copies equal the template", async () => {
  const source = await floorSource();
  for (const base of ["skills/idiom", "plugins/claude/skills/idiom"])
    expect(await read(`${base}/references/floor.md`)).toBe(source);
});
