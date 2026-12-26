import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { appendRuling } from "../src/rulings/law.js";
import { askingRun, nameRulings, ruling } from "./ruling-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function project(names: number[]): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "idiom-ruling-import-"));
  directories.push(directory);
  await initProject({ project: directory, yes: true });
  await nameRulings(directory, names);
  return directory;
}

async function idiom(cwd: string, ...args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(["node", "idiom", ...args], {
    cwd,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    context: { gitTopology: async () => undefined },
  });
  return { code, stdout, stderr };
}

const logOf = (directory: string) =>
  readFile(join(directory, ".idiom", "decisions.jsonl"), "utf8").catch(
    () => "",
  );

test("import moves lost rulings into the log, once, and the brief then reads them", async () => {
  const directory = await project([1, 2]);
  // DESIGN.md has no blocks; another copy of it still does.
  await writeFile(
    join(directory, "old-design.md"),
    appendRuling(
      appendRuling("# Law\n", ruling(1)),
      ruling(2, { outcome: "no-rule", wording: undefined }),
    ),
  );
  const line =
    "2 rulings are named in .idiom/ruling-names.json, 0 could be read (design file: DESIGN.md, decision log: 0)";
  const lost = await idiom(directory, "context", "--require-rulings");
  expect(lost.code).toBe(2);
  expect(lost.stdout.split("\n")[0]).toBe(line);
  expect(lost.stderr).toContain(
    `${line}\nMissing: ruling-1, ruling-2\nFix: run idiom ruling import`,
  );

  const args = ["ruling", "import", "--from", "old-design.md"];
  const before = await logOf(directory);
  const dry = await idiom(directory, ...args, "--dry-run");
  expect(dry.stdout).toContain(
    "ruling-1: would import\nruling-2: would import",
  );
  expect(await logOf(directory)).toBe(before);

  const imported = await idiom(directory, ...args);
  expect(imported.code).toBe(0);
  expect(imported.stdout).toContain(
    "Imported 2 ruling(s) from old-design.md into .idiom/decisions.jsonl; 0 already there.",
  );
  const after = await logOf(directory);
  const again = await idiom(directory, ...args);
  expect(again.stdout).toContain("ruling-1: already in the decision log");
  expect(await logOf(directory)).toBe(after);

  const read = await idiom(directory, "context", "--require-rulings");
  expect(read.code).toBe(0);
  expect(read.stdout).toMatch(/^# Design brief\n/);
  expect(read.stdout).toContain("Rule number 1.");
  const json = JSON.parse((await idiom(directory, "context", "--json")).stdout);
  expect(json.brief).toMatch(/^# Design brief\n/);
  expect(json.rulings).toEqual({
    named: 2,
    read: 2,
    missing: [],
    open: [],
    unconfirmed: [],
    designFile: "DESIGN.md",
    fromDesignFile: 0,
    fromDecisionLog: 2,
  });
});

test("--require-rulings fails when some rulings are missing, also with --json, and ignores unanswered questions", async () => {
  const directory = await project([]);
  expect((await idiom(directory, "context", "--require-rulings")).code).toBe(0);

  await nameRulings(directory, [1, 2]);
  await askingRun(directory, "2026-08-01-a", "booking", [1, 2]);
  await askingRun(directory, "2026-08-02-a", "booking", [1]);
  const asked = await idiom(directory, "context", "--require-rulings");
  expect(asked.code).toBe(0);
  expect(asked.stdout).toMatch(
    /^Warning: 1 named ruling question\(s\) are unconfirmed \(ruling-2\)/,
  );
  expect(asked.stdout).toContain(
    "Scope: project-wide\nOpen ruling questions: 1 (ruling-1);",
  );

  await nameRulings(directory, [1, 2, 3, 4]);
  const design = join(directory, "DESIGN.md");
  await writeFile(design, appendRuling("# Law\n", ruling(3)));
  const some = await idiom(directory, "context", "--require-rulings", "--json");
  expect(some.code).toBe(2);
  expect(JSON.parse(some.stdout).rulings).toMatchObject({
    named: 2,
    read: 1,
    missing: ["ruling-4"],
  });
});

test("an import that conflicts with the project's law or names writes nothing", async () => {
  const directory = await project([1, 2]);
  await writeFile(
    join(directory, "DESIGN.md"),
    appendRuling("# Law\n", ruling(1)),
  );
  const before = await logOf(directory);
  const copy = join(directory, "copy.md");
  for (const [conflict, message] of [
    [ruling(1, { wording: "Another answer." }), "conflicting ruling"],
    [ruling(2, { fingerprint: "other" }), "ruling-names.json names print-2"],
  ] as const) {
    await writeFile(
      copy,
      [ruling(3), conflict].reduce(appendRuling, "# Law\n"),
    );
    const refused = await idiom(directory, "ruling", "import", "--from", copy);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(message);
  }
  expect(await logOf(directory)).toBe(before);
});

test("idiom ruling still requires --decision", async () => {
  const result = await idiom(await project([]), "ruling");
  expect(result.code).toBe(1);
  expect(result.stderr).toBe(
    "error: required option '--decision <id>' not specified\n",
  );
});
