import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize, relative } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { parse } from "yaml";
// @ts-expect-error Release helpers run directly in Node without dependencies.
import { idiomSkillTemplateFiles } from "../scripts/check-plugins.mjs";
import { createProgram } from "../src/cli.js";
import {
  idiomSkillFileNames,
  readIdiomSkillFile,
  readIdiomSkillTemplate,
} from "../src/templates.js";

const root = join(import.meta.dirname, "..");
const guide = await readIdiomSkillFile("init.md");
const reference = (name: string) =>
  readIdiomSkillFile(`references/${name}.md` as never);
const layouts = {
  "templates/idiom": idiomSkillFileNames as readonly string[],
  "skills/idiom": [] as string[],
  "plugins/claude/skills/idiom": [] as string[],
};
for (const base of ["skills/idiom", "plugins/claude/skills/idiom"] as const)
  layouts[base] = idiomSkillFileNames.map((name) =>
    name === "SKILL.md" || name.startsWith("references/")
      ? name
      : `references/${name}`,
  );

test("every layout tells agents to show a state's design and cite its facts", async () => {
  for (const base of Object.keys(layouts)) {
    const build = await readFile(
      join(root, base, "references/build.md"),
      "utf8",
    );
    for (const text of [
      "idiom design show <state>",
      "Cite the board's control facts in the plan and in the pull request",
      "idiom check <flow> --states <state>",
    ])
      expect(build, base).toContain(text);
  }
});

test("every shipped router is a short entry with model-invocable front matter", async () => {
  expect([...idiomSkillFileNames]).toEqual(idiomSkillTemplateFiles);
  for (const base of Object.keys(layouts)) {
    const router = await readFile(join(root, base, "SKILL.md"));
    expect(router.byteLength, base).toBeLessThan(3000);
    expect(router.toString("utf8").split("\n").length, base).toBeLessThan(100);
  }
  const skill = await readIdiomSkillTemplate();
  expect(skill).toMatch(/^---\nname: idiom\n/);
  const description = /\ndescription: ([^\n]+)/.exec(skill)?.[1] ?? "";
  for (const route of [
    "public pages",
    "quick",
    "configured flows",
    "intended designs",
    "repairs",
    "fix-plan",
    "verify",
    "before writing a ticket, spec or code that adds or changes UI, or when a request involves a design decision",
  ])
    expect(description).toContain(route);
  expect(skill).not.toContain("disable-model-invocation");
  // The common path and honest exit stay visible without opening a reference.
  for (const text of [
    "`idiom_next` (CLI: a bare `idiom`)",
    "A bare `/idiom` is review mode",
    "`idiom check --changed`",
    "`idiom verify <flow> --spec <ticket-or-spec>`",
    "blocking measured or observed findings remain under the applicable configured gates",
    "human explicitly waives",
    "missing capture or verification evidence is not a clean pass",
    "grants no new repair or decision authority",
    "explicit modes take precedence",
    "ship anyway",
  ])
    expect(skill).toContain(text);
});

test("portable skill has standard discovery metadata and stays generated from the canonical source", async () => {
  const portable = await readFile(join(root, "skills/idiom/SKILL.md"), "utf8");
  const frontmatter = parse(portable.split("---\n")[1] ?? "");
  expect(Object.keys(frontmatter).sort()).toEqual(["description", "name"]);
  expect(frontmatter.name).toBe("idiom");
  expect(frontmatter.description.length).toBeLessThanOrEqual(1024);
  for (const trigger of [
    "UI is created or changed",
    "before declaring a UI task complete",
    "before a PR with UI changes",
  ])
    expect(frontmatter.description).toContain(trigger);
  // The Claude plugin root carries an identical copy of the whole tree.
  for (const file of layouts["skills/idiom"])
    expect(
      await readFile(join(root, "plugins/claude/skills/idiom", file), "utf8"),
      file,
    ).toBe(await readFile(join(root, "skills/idiom", file), "utf8"));
  await promisify(execFile)(
    process.execPath,
    ["scripts/generate-skill.mjs", "--check"],
    { cwd: root },
  );
});

test("each skill routes Playwright work to the live-page check instructions", async () => {
  for (const base of Object.keys(layouts)) {
    const router = await readFile(join(root, base, "SKILL.md"), "utf8");
    expect(router).toContain(
      "| `check <flow>`; Playwright tests; repair rounds | [references/check.md](references/check.md) |",
    );
    const check = await readFile(
      join(root, base, "references/check.md"),
      "utf8",
    );
    for (const instruction of [
      "## Drive with Playwright, judge with Idiom",
      'import { test, expect } from "@mattskilly/idiom/playwright";',
      'await expect(page).toPassIdiom({ state: "home" });',
      "rerun the same test",
      "Never update baselines, add masks or change thresholds just to pass",
    ])
      expect(check, base).toContain(instruction);
  }
});

test("every local link and support-file pointer resolves inside each shipped skill", async () => {
  for (const [base, files] of Object.entries(layouts)) {
    const skillRoot = join(root, base);
    for (const file of files) {
      const text = await readFile(join(skillRoot, file), "utf8");
      const targets = [
        ...[...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? ""),
        ...[
          ...text.matchAll(/`([^`\s]+\.md)` (?:beside|relative to) this file/g),
        ].map((m) => m[1] ?? ""),
      ].filter((target) => !/^[a-z]+:/.test(target));
      if (file === "SKILL.md") expect(targets.length).toBeGreaterThan(9);
      for (const target of targets) {
        const [path = "", fragment] = target.split("#");
        const resolved = normalize(join(dirname(file), path));
        expect(
          relative(".", resolved),
          `${base}/${file} -> ${target}`,
        ).not.toMatch(/^\.\./);
        expect(files, `${base}/${file} -> ${target}`).toContain(resolved);
        if (fragment) {
          const linked = await readFile(join(skillRoot, resolved), "utf8");
          const anchors = [...linked.matchAll(/^#+ (.+)$/gm)].map((m) =>
            (m[1] ?? "")
              .toLowerCase()
              .replace(/[^a-z0-9 -]/g, "")
              .replaceAll(" ", "-"),
          );
          expect(anchors, `${base}/${file} -> ${target}`).toContain(fragment);
        }
      }
    }
  }
  // Every task reference is routed from the router.
  const router = await readIdiomSkillTemplate();
  for (const file of idiomSkillFileNames)
    if (file.startsWith("references/")) expect(router).toContain(`(${file})`);
});

// Where each heading of the pre-split skill now lives. The frozen fixture,
// not the edited source, is the instruction contract.
const destinations: Record<string, string> = {
  "# /idiom": "common",
  "Before you spec UI": "brief",
  "Before you build UI": "build",
  "Verify mode": "verify",
  "Check mode": "check",
  "When the turn-end check blocks": "fix",
  "Init mode": "common",
  "Explore mode": "explore",
  "Sweep mode": "autobuild",
  "Review mode": "decisions",
};
const relocations: [string, string][] = [
  ["`init.md` beside this file", "`../init.md` relative to this file"],
  ["`floor.md` beside this file", "`../floor.md` relative to this file"],
];
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

test("every instruction of the pre-split skill survives under its heading", async () => {
  const fixture = await readFile(
    join(root, "test/fixtures/skill/monolithic-before-split.md"),
    "utf8",
  );
  const body = fixture.slice(fixture.indexOf("\n---\n", 4) + 5);
  const sections = body.split(/\n(?=## )/);
  const seen: string[] = [];
  for (const section of sections) {
    const [first = "", ...rest] = section.trim().split("\n");
    const heading = first.startsWith("## ") ? first.slice(3) : first;
    seen.push(heading);
    const name = destinations[heading];
    expect(name, heading).toBeDefined();
    const destination = await reference(name as string);
    if (first.startsWith("## "))
      expect(destination, heading).toContain(`\n${first}\n`);
    const target = squash(destination);
    for (const paragraph of rest.join("\n").split(/\n\s*\n/)) {
      if (!paragraph.trim()) continue;
      let expected = squash(paragraph);
      for (const [from, to] of relocations)
        expected = expected.replaceAll(from, to);
      // The turn-end follow-up intentionally supersedes the pre-split
      // paragraph's accept-as-waiver instruction; keep the historical fixture frozen.
      if (heading === "When the turn-end check blocks")
        expected = expected
          .replace(
            "then finish. When your own check",
            "then finish. Continuing Stops re-check repairs within the configured round limit. When your own check",
          )
          .replace(
            "--accept --reason",
            '--ack "User requested ship anyway" --reason',
          )
          .replace(
            "This is the one exception",
            "An accept means the finding needs a repair and does not waive it. This is the one exception",
          )
          .replace(
            "never accept one on your own initiative",
            "never acknowledge one on your own initiative",
          );
      expect(target, `${heading}: ${expected.slice(0, 80)}`).toContain(
        expected,
      );
    }
  }
  expect(seen).toEqual(Object.keys(destinations));
});

test("automatic invocation withholds completion for blockers without expanding repair authority", async () => {
  const common = await reference("common");
  for (const policy of [
    "blocking measured or observed findings remain",
    "applicable configured gates",
    "human explicitly waives",
    "outstanding findings and the human waiver",
    "missing capture or verification evidence is not a clean pass",
    "not that findings were fixed",
    "Suggestions alone are not blockers",
    "grants no new repair or decision authority",
    "automatic or natural-language invocation",
    "not a required host variable",
    "stop; do not enter the conversational review loop",
    "explicit reason for decisions",
    "prefer MCP tools",
    "never silently retry a tool error via CLI",
    "page review, explore, rulings, other learn modes, references, per-finding tickets",
    "Whenever a person points out a UI or UX problem, record it at once: call `idiom_learn`",
    "Then say back what was recorded",
    "idiom learn --corrections --batch --json",
    "A person's earlier edit is not consent",
  ])
    expect(common).toContain(policy);
  for (const tool of [
    "idiom_init",
    "idiom_design_add",
    "idiom_choose",
    "idiom_learn",
    "idiom_tickets",
    "idiom_sweep",
    "idiom_coverage",
    "idiom_baseline",
    "idiom_approve",
    "idiom_approved",
  ])
    expect(common).toContain(`\`${tool}\``);
  expect(await reference("decisions")).toContain("Never edit product code");
  const verify = await reference("verify");
  expect(verify).toContain("idiom verify <flow> --spec <ticket-or-spec>");
  expect(verify).toContain("Do not repair anything yourself");
  expect(verify).toContain("Verify mode owns verification only");
});

test("check-only skill generation detects drift without repairing it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-skill-sync-"));
  const exec = promisify(execFile);
  try {
    for (const file of [
      "scripts/generate-skill.mjs",
      "scripts/check-plugins.mjs",
      ...idiomSkillFileNames.map((name) => `templates/idiom/${name}`),
    ]) {
      await mkdir(dirname(join(directory, file)), { recursive: true });
      await copyFile(join(root, file), join(directory, file));
    }
    const script = join(directory, "scripts/generate-skill.mjs");
    await exec(process.execPath, [script]);
    const path = join(directory, "skills/idiom/references/fix.md");
    await writeFile(path, "stale reference\n");
    await expect(
      exec(process.execPath, [script, "--check"]),
    ).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining(
        "Portable skill drift: skills/idiom/references/fix.md",
      ),
    });
    expect(await readFile(path, "utf8")).toBe("stale reference\n");
    await writeFile(
      path,
      await readFile(join(root, "skills/idiom/references/fix.md")),
    );
    const missing = "plugins/claude/skills/idiom/references/decisions.md";
    await rm(join(directory, missing));
    await expect(
      exec(process.execPath, [script, "--check"]),
    ).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining(`Portable skill drift: ${missing}`),
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the skill resolves exploration from stored evidence", async () => {
  const skill = await reference("explore");
  const generation = skill.indexOf("idiom explore <flow> --state <state>");
  const artifact = skill.indexOf("exploration.json");
  const presentation = skill.indexOf("In A/B/C order");
  const resolution = skill.indexOf("idiom explore resolve <runId>");
  expect(generation).toBeGreaterThan(-1);
  expect(artifact).toBeGreaterThan(generation);
  expect(presentation).toBeGreaterThan(artifact);
  expect(resolution).toBeGreaterThan(presentation);
  expect(skill).toContain("Never infer a choice, offer refinement");
});

test("the review workflow preserves the CLI lifecycle, immutable capture and human decisions", async () => {
  const skill = await reference("decisions");
  const commands = [
    "idiom reference add <name> --url <url>",
    "idiom validate [flow]",
    "idiom capture <flow>",
    "idiom review <flow> --from <runId>",
    "unruled-decisions.json",
    "idiom ruling --decision <id> --candidate <n>",
    "idiom decide --list",
    "evidence.screenshots",
    "idiom decide --finding <id> --accept --reason <reason>",
    "idiom tickets --finding <id>...",
    "idiom instruction --finding <id>",
  ];
  let previous = -1;
  for (const command of commands) {
    const index = skill.indexOf(command);
    expect(index, command).toBeGreaterThan(previous);
    previous = index;
  }
  expect(skill).toContain(
    "Never route rulings through accept/reject or tickets",
  );
  expect(skill).toContain("start Autobuild");
});

test("the skill routes /idiom init to the guided initialization document", async () => {
  const common = await reference("common");
  expect(common).toContain("When `$ARGUMENTS` is `init`");
  expect(common).toContain("`../init.md` relative to this file");
  expect(common).toContain(
    "Setup is done when `idiom init --validate` prints `ready`",
  );
  expect(await readIdiomSkillTemplate()).toContain("[init.md](init.md)");
  expect(
    await readFile(join(root, "skills/idiom/references/common.md"), "utf8"),
  ).toContain("`init.md` beside this file");
  expect(guide).toContain(
    '`idiom init --validate` is the "setup is done"\nsignal',
  );
  expect(await reference("decisions")).toContain(
    "optional flow id — never `init`, `verify` or `check`",
  );
});

test("sweep stays triage-only and check and sweep keep severity-first order", async () => {
  const autobuild = await reference("autobuild");
  expect(autobuild).toContain(
    "sweep --all --emit-tickets .autobuild/tickets/triage",
  );
  expect(autobuild).toContain(
    "promote them, launch dispatch or implement cleanup",
  );
  expect(autobuild).toContain("idiom check --gate");
  for (const section of [await reference("check"), autobuild]) {
    expect(section).toMatch(/severity[- ]first/);
    expect(section).toContain(
      "prominence (salience × prominence) within a tier",
    );
  }
});

test("UI preparation precedes triage and repair recipes share a bounded loop", async () => {
  const brief = await reference("brief");
  const preparation = brief.slice(
    0,
    brief.indexOf("1. Call `idiom_brief_triage`"),
  );
  for (const state of [
    "empty",
    "zero",
    "loading",
    "error",
    "hover",
    "disabled",
  ])
    expect(preparation).toContain(state);
  expect(preparation).toContain('"id":"editor+menu"');
  expect(await reference("build")).toContain("then the Idiom design floor");
  const instruction =
    "Fix the top three findings in rank order (function before appearance), re-run, and stop after three rounds, reporting what remains.";
  for (const name of ["check", "fix"]) {
    const text = await reference(name);
    expect(text).toContain(instruction);
    expect(text).toContain("initial check is not a repair round");
  }
  const fix = await reference("fix");
  expect(fix).toContain(
    "only when the user tells you to ship despite a finding",
  );
  expect(fix).toContain("never acknowledge one on your own initiative");
  expect(fix).toContain('--ack "User requested ship anyway" --reason');
  expect(fix).toContain("Continuing Stops re-check repairs");
  expect(fix).toContain(
    "An accept means the finding needs a repair and does not waive it",
  );
  for (const file of [
    "docs/commands.md",
    "docs/configuration.md",
    "templates/autobuild.idiom.toml",
    "templates/idiom-verify/SKILL.md",
  ])
    expect(await readFile(join(root, file), "utf8")).toContain(instruction);
});

test("guided initialization scaffolds safely before it mines or asks", async () => {
  const phases = [
    "## Phase 0 — scaffold safely",
    "## Phase 1 — mine the repository first, ask nothing yet",
    "## Phase 2 — ask only what the code cannot answer",
    "## Phase 3 — capture the references",
    "## Phase 4 — draft both files",
    "## Phase 5 — hand it back",
  ];
  let previous = -1;
  for (const phase of phases) {
    const index = guide.indexOf(phase);
    expect(index, phase).toBeGreaterThan(previous);
    previous = index;
  }
  expect(guide).toContain("`idiom init --yes`");
  expect(guide).toContain("Never run `idiom init`\nwithout `--yes`");
  expect(guide).toContain(
    "`Preserved existing <file>` line marks a **human-owned**",
  );
  expect(guide).toContain("under\nfifteen minutes");
  expect(guide.split("\n").length).toBeLessThanOrEqual(150);
});

test("the interview asks only what the repository cannot answer", async () => {
  expect(guide).toContain("At most six questions");
  expect(guide).toContain("each must be underivable from");
  expect(guide).toContain("one to three links or screenshots");
  expect(guide).toContain("one to three they **dislike**");
  expect(guide).toContain("more than three liked");
  expect(guide).toContain("any taste quiz");
  expect(guide).toContain("any scoring");
  expect(guide).toContain("asking for adjectives instead of evidence");
  expect(guide).toContain("**an existing design language**");
  expect(guide).toContain("**none found**");
  expect(guide).toContain("**When Phase 1 found none**");
});

test("offered links become managed references at a configured viewport", async () => {
  expect(guide).toContain(
    "`idiom reference add <slug> --url <url> --viewport <viewport> --note",
  );
  expect(guide).toContain("`idiom reference add <slug> --file <path> --note");
  expect(guide).toContain("`--anti` for the disliked ones");
  expect(guide).toContain("read `viewports[].name` from `.idiom/project.json`");
  expect(guide).toContain("never invent the note");
  expect(guide).toContain("`--viewport` is required with `--url`");
  expect(guide).not.toContain("--viewport desktop");
});

test("every drafted claim carries its source and the files stay the human's", async () => {
  expect(guide).toContain("Every claim carries its source inline");
  expect(guide).toContain("explicit unknown, never guessed");
  expect(guide).toContain("they are the human's files to\ncorrect");
  expect(guide).toContain("never overwritten without explicit approval");
  expect(guide).toContain("Never edit product code");
  expect(guide).toContain("any other dispatcher");
});

test("the close runs only commands a freshly initialized project can pass", async () => {
  expect(guide.indexOf("Close with `idiom reference list`")).toBeGreaterThan(
    guide.indexOf("## Phase 5"),
  );
  for (const paragraph of guide.split("\n\n"))
    if (paragraph.includes("idiom validate"))
      expect(paragraph, "unconditional `idiom validate`").toContain("only if");
  expect(guide).toContain("no flow manifests found");
});

test("the interview names no command the CLI does not have", async () => {
  const registered = new Set(
    createProgram().commands.map((command) => command.name()),
  );
  const named = [...guide.matchAll(/`idiom ([a-z][a-z-]*)/g)].map(
    (match) => match[1],
  );
  expect(named.length).toBeGreaterThan(0);
  for (const command of new Set(named))
    expect([...registered], command).toContain(command);
});

test("all shipped routers send new projects through the start interview before UI code", async () => {
  for (const base of Object.keys(layouts)) {
    const router = await readFile(join(root, base, "SKILL.md"), "utf8");
    expect(router).toContain("no PRODUCT.md or DESIGN.md");
    expect(router.indexOf("references/start.md")).toBeLessThan(
      router.indexOf("references/build.md"),
    );
    const guide = await readFile(
      join(root, base, "references/start.md"),
      "utf8",
    );
    for (const text of [
      "idiom start --json",
      "idiom start --answers <file>",
      "one message",
      "Never answer for the person",
      ".idiom/decisions.jsonl",
    ])
      expect(guide).toContain(text);
  }
});

test("the skill tells agents when to approve a look and that approval needs the person's words", async () => {
  for (const base of Object.keys(layouts)) {
    const common = await readFile(
      join(root, base, "references/common.md"),
      "utf8",
    );
    expect(common, base).toMatch(/^- `idiom_approve` /m);
    expect(common, base).toMatch(/^- `idiom_approved` /m);
    for (const rule of [
      '"keep this"',
      "their words verbatim as `reason`",
      "at least 12 characters",
      "Never approve on your own judgment",
      "An `approved-look` finding",
      "restoring the approved look",
      "Re-approve only when the person asks",
    ])
      expect(common, base).toContain(rule);
    const fix = await readFile(join(root, base, "references/fix.md"), "utf8");
    expect(fix, base).toContain("`approved-look`");
    expect(fix, base).toContain("restoring the approved look");
  }
});
