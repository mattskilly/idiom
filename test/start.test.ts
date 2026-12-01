import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { parseProductComparables } from "../src/brief/comparables.js";
import { run } from "../src/cli.js";
import { startCommand } from "../src/commands/start.js";
import { readIntentDecisions } from "../src/decisions/log.js";
import { parseReply } from "../src/start/answers.js";
import { learnStartFacts } from "../src/start/facts.js";
import { planInterview } from "../src/start/questions.js";
import { documentState } from "../src/start/render.js";
import { readTemplate } from "../src/templates.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
async function fixture() {
  const project = await mkdtemp(join(tmpdir(), "idiom-start-"));
  directories.push(project);
  await cp(join(import.meta.dirname, "fixtures/start/tailwind-new"), project, {
    recursive: true,
  });
  return project;
}
const read = (project: string, path: string) =>
  readFile(join(project, path), "utf8");
async function interview(project: string) {
  const output: string[] = [];
  await startCommand({ project, json: true, write: (s) => output.push(s) });
  return JSON.parse(output.join(""));
}
async function answer(project: string, text = "all recommended") {
  await writeFile(join(project, "reply.txt"), text);
  return startCommand({
    project,
    answers: join(project, "reply.txt"),
    json: true,
    dependencies: {
      actor: "human",
      now: () => new Date("2026-01-01T00:00:00Z"),
    },
  });
}
async function documents(project: string) {
  return Promise.all(
    ["PRODUCT.md", "DESIGN.md", ".idiom/decisions.jsonl"].map((path) =>
      read(project, path),
    ),
  );
}

test("--json learns Tailwind facts and offers a bounded interview without writing", async () => {
  const project = await fixture();
  const result = await interview(project);
  expect(result).toMatchSnapshot();
  expect(result.facts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ source: "tailwind.config.ts" }),
      expect.objectContaining({ id: "framework", value: "next" }),
    ]),
  );
  expect(result.questions.length).toBeLessThanOrEqual(10);
  for (const fact of result.facts)
    if (fact.answers)
      expect(result.questions.map((q: { id: string }) => q.id)).not.toContain(
        fact.answers,
      );
  for (const q of result.questions) {
    expect(q.recommended).toBeTruthy();
    expect(q.why).toBeTruthy();
  }
  await expect(read(project, "PRODUCT.md")).rejects.toThrow();
  await expect(read(project, ".idiom/decisions.jsonl")).rejects.toThrow();
});

test.each([{ family: "Inter" }, { family: ["Inter", "sans-serif"] }])(
  "Tailwind font-setting tuples preserve families and settings: $family",
  async ({ family }) => {
    const project = await fixture();
    const settings = {
      fontFeatureSettings: '"cv11"',
      fontVariationSettings: '"opsz" 32',
    };
    await writeFile(
      join(project, "tailwind.config.ts"),
      `export default ${JSON.stringify({
        theme: { extend: { fontFamily: { sans: [family, settings] } } },
      })};`,
    );
    const expected = [
      `fontFamily.sans: ${Array.isArray(family) ? family.join(", ") : family}`,
      `fontFeatureSettings.sans: ${settings.fontFeatureSettings}`,
      `fontVariationSettings.sans: ${settings.fontVariationSettings}`,
    ];
    await answer(project);
    for (const doc of (await documents(project)).slice(0, 2)) {
      for (const token of expected) expect(doc).toContain(token);
      expect(doc).not.toContain("[object Object]");
    }
    const brand = (await readIntentDecisions(project)).find(
      (record) => record.subject.question === "brand",
    )?.subject.answer;
    for (const token of expected) expect(brand).toContain(token);
    const second = await interview(project);
    expect(
      second.questions.find((q: { id: string }) => q.id === "brand"),
    ).toMatchObject({ recommended: brand, recorded: true });
  },
);

test.each(["dark", "accessibility", "product", "design"])(
  "learned facts are never asked: %s",
  async (variant) => {
    const project = await fixture();
    const suppressed: string[] = [];
    if (variant === "dark") {
      await writeFile(
        join(project, "theme.css"),
        ':root { --color-paper: white; } [data-theme="dark"] { --color-paper: black; }',
      );
      suppressed.push("themes");
    }
    if (variant === "accessibility") {
      await writeFile(
        join(project, "README.md"),
        "# Notes\n\nTarget: WCAG 2.1 AA.\n",
      );
      suppressed.push("accessibility");
    }
    if (variant === "product") {
      await writeFile(
        join(project, "PRODUCT.md"),
        "# Our product\n\n## Comparable products\n\n- Example | https://example.com | clear notes\n",
      );
      suppressed.push("audience", "job", "references");
    }
    if (variant === "design") {
      await writeFile(
        join(project, "DESIGN.md"),
        "# Our design\n\nQuiet and generous.\n",
      );
      suppressed.push(
        "feel",
        "density",
        "references",
        "anti-references",
        "brand",
        "accessibility",
        "themes",
      );
    }
    const plan = planInterview(await learnStartFacts(project));
    for (const fact of plan.facts)
      if (fact.answers)
        expect(plan.questions.map((q) => q.id)).not.toContain(fact.answers);
    for (const id of suppressed) {
      expect(plan.questions.map((q) => q.id)).not.toContain(id);
      expect(plan.facts.some((f) => f.answers === id)).toBe(true);
    }
  },
);

test("all recommended writes template sections and cited intent; second run is unchanged and offers revision", async () => {
  const project = await fixture();
  const first = await interview(project);
  const result = await answer(project);
  expect(result).toMatchObject({
    status: "written",
    written: ["PRODUCT.md", "DESIGN.md"],
    decisions: { recorded: first.questions.length },
  });
  const before = await documents(project);
  for (const [index, name] of ["PRODUCT.md", "DESIGN.md"].entries()) {
    const template = await readTemplate(name as "PRODUCT.md" | "DESIGN.md");
    for (const heading of template.match(/^## .+$/gm) ?? [])
      expect(before[index]).toContain(heading);
    expect(documentState(before[index], template)).toBe("managed");
  }
  expect(before[1]).toContain("## Tokens");
  expect(before[1]).toContain("colors.ink");
  expect(parseProductComparables(before[0] ?? "").warnings).toEqual([]);
  const records = await readIntentDecisions(project);
  expect(records).toHaveLength(first.questions.length);
  for (const record of records)
    expect(record.subject).toMatchObject({
      answer: first.questions.find(
        (q: { id: string }) => q.id === record.subject.question,
      ).recommended,
      source: "recommended",
    });
  const second = await interview(project);
  expect(second.status).toBe("recorded");
  expect(second.reply).toContain("To revise, answer by number");
  expect(
    second.questions.map((q: { recommended: string }) => q.recommended),
  ).toEqual(first.questions.map((q: { recommended: string }) => q.recommended));
  expect(
    second.facts.filter(
      (f: { id: string; source: string }) =>
        f.id === "accessibility" && /^(?:PRODUCT|DESIGN)\.md$/.test(f.source),
    ),
  ).toEqual([]);
  expect(
    second.questions.some((q: { id: string }) => q.id === "accessibility"),
  ).toBe(true);
  expect(await answer(project)).toMatchObject({
    status: "unchanged",
    unchanged: ["PRODUCT.md", "DESIGN.md"],
    decisions: { recorded: 0 },
  });
  expect(await documents(project)).toEqual(before);
  await writeFile(
    join(project, "DESIGN.md"),
    `${before[1]}\n## Recorded rulings\n\nKeep this ruling.\n`,
  );
  expect(await answer(project, "all recommended\n4: compact")).toMatchObject({
    decisions: { recorded: 1 },
  });
  expect(await read(project, "DESIGN.md")).toContain("compact");
  expect(await read(project, "DESIGN.md")).toContain("Keep this ruling.");
  expect(await readIntentDecisions(project)).toHaveLength(records.length + 1);
});

test("URL references remain revisable and never suppress themselves", async () => {
  const project = await fixture();
  const reference =
    "Example Editor | https://example.com | the calmest toolbar we know";
  await answer(project, `5: ${reference}\nall recommended`);
  const before = await documents(project);
  expect(parseProductComparables(before[0] ?? "").references[0]).toMatchObject({
    name: "Example Editor",
    url: "https://example.com/",
  });
  const second = await interview(project);
  expect(
    second.questions.find((q: { id: string }) => q.id === "references"),
  ).toMatchObject({ recommended: reference, recorded: true });
  expect(
    second.facts.some((f: { answers?: string }) => f.answers === "references"),
  ).toBe(false);
  await answer(project);
  expect(await documents(project)).toEqual(before);
  expect(await answer(project, "5: None yet\nall recommended")).toMatchObject({
    decisions: { recorded: 1 },
  });
  for (const doc of (await documents(project)).slice(0, 2))
    expect(doc).not.toContain("https://example.com");
});

test("suppressed facts reach both documents with sources and create no intent record", async () => {
  const project = await fixture();
  await writeFile(
    join(project, "theme.css"),
    ':root { --color-paper: white; } [data-theme="dark"] { --color-paper: black; }',
  );
  await writeFile(
    join(project, "README.md"),
    "# Notes\n\nTarget WCAG 2.1 AA.\n",
  );
  await answer(project);
  for (const doc of (await documents(project)).slice(0, 2)) {
    expect(doc).toContain("Light and dark");
    expect(doc).toContain("theme.css");
    expect(doc).toContain("WCAG 2.1 AA");
    expect(doc).toContain("README.md");
  }
  expect(
    (await readIntentDecisions(project)).map((r) => r.subject.question),
  ).not.toContain("themes");
  expect(
    (await readIntentDecisions(project)).map((r) => r.subject.question),
  ).not.toContain("accessibility");
  // A fact cannot suppress an answer that was previously recorded.
  const other = await fixture();
  await answer(other);
  await writeFile(join(other, "README.md"), "Target WCAG 2.1 AA.");
  const second = await interview(other);
  expect(
    second.questions.find((q: { id: string }) => q.id === "accessibility"),
  ).toMatchObject({ recommended: "WCAG 2.2 AA", recorded: true });
  expect(
    second.facts.find((f: { id: string }) => f.id === "accessibility"),
  ).not.toHaveProperty("answers");
});

test("human edits survive, scaffold is replaced, and two human documents are a read-only exit", async () => {
  const project = await fixture();
  await writeFile(
    join(project, "PRODUCT.md"),
    await readTemplate("PRODUCT.md"),
  );
  expect((await interview(project)).docs.product).toBe("scaffold");
  await answer(project);
  const edited = (await read(project, "DESIGN.md")).replace(
    "# Design context",
    "# My design context",
  );
  await writeFile(join(project, "DESIGN.md"), edited);
  expect(await answer(project)).toMatchObject({ preserved: ["DESIGN.md"] });
  expect(await read(project, "DESIGN.md")).toBe(edited);
  await writeFile(join(project, "PRODUCT.md"), "# My product\n");
  const before = await documents(project);
  expect(await interview(project)).toMatchObject({
    status: "existing",
    questions: [],
  });
  await answer(project);
  expect(await documents(project)).toEqual(before);
});

test("token extraction errors degrade to facts; an empty project still has recommendations", async () => {
  const project = await fixture();
  await writeFile(
    join(project, "tailwind.config.ts"),
    'throw new Error("broken config");',
  );
  const result = await interview(project);
  expect(
    result.facts.some((f: { value: string }) =>
      f.value.includes("Token sources found but unreadable"),
    ),
  ).toBe(true);
  const empty = join(project, "empty");
  await mkdir(empty);
  const blank = await interview(empty);
  expect(blank.questions).toHaveLength(9);
  for (const q of blank.questions) expect(q.recommended).toBeTruthy();
});

test("replies accept numbered forms, continuations and JSON ids; reject invalid and incomplete input", async () => {
  const questions = planInterview(
    await learnStartFacts(await fixture()),
  ).questions;
  expect(
    parseReply(
      "1: Team leads\nworking in the field\n2. Publish notes\n3) calm, exact, quiet\nALL RECOMMENDED",
      questions,
    )
      .slice(0, 3)
      .map((a) => a.answer),
  ).toEqual([
    "Team leads\nworking in the field",
    "Publish notes",
    "calm, exact, quiet",
  ]);
  expect(
    parseReply(
      '{"all":"recommended","answers":{"3":"quiet","density":"compact"}}',
      questions,
    )
      .slice(2, 4)
      .map((a) => a.answer),
  ).toEqual(["quiet", "compact"]);
  for (const [text, error] of [
    ["10: nope\nall recommended", "unknown"],
    ['{"answers":{"missing":"no"}}', "unknown"],
    ["1:\nall recommended", "empty"],
    ['{"answers":{"1":""}}', "empty"],
    ["1: people", "2, 3"],
    ['{"all":"recommended",', "invalid JSON"],
  ])
    expect(() => parseReply(text ?? "", questions)).toThrow(error);
});

test("CLI wires --json and --answers; invalid replies exit 1 without creating documents", async () => {
  const project = await fixture();
  const output: string[] = [],
    errors: string[] = [];
  const deps = {
    stdout: (s: string) => output.push(s),
    stderr: (s: string) => errors.push(s),
  };
  expect(
    await run(["node", "idiom", "start", "--project", project, "--json"], deps),
  ).toBe(0);
  expect(JSON.parse(output.join("")).status).toBe("new");
  await writeFile(join(project, "reply.txt"), "1: Team leads");
  expect(
    await run(
      [
        "node",
        "idiom",
        "start",
        "--project",
        project,
        "--answers",
        join(project, "reply.txt"),
      ],
      deps,
    ),
  ).toBe(1);
  expect(errors.join("")).toContain("unanswered start questions: 2, 3");
  await expect(read(project, "PRODUCT.md")).rejects.toThrow();
});

test("TTY reads a single reply after presenting every question", async () => {
  const project = await fixture();
  const output: string[] = [];
  const result = await startCommand({
    project,
    write: (s) => output.push(s),
    dependencies: {
      isTTY: true,
      actor: "human",
      reply: async () => {
        expect(output.join("\n")).toContain("9.");
        return "all recommended";
      },
    },
  });
  expect(result.status).toBe("written");
});
