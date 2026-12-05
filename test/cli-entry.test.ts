import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { RUN_FAILURE_EXIT_CODE } from "../src/errors.js";
import { INTERFACE_VERSION } from "../src/interface/version.js";
import { projectSchema } from "../src/schemas/project.js";
import {
  idiomSkillFileNames,
  readIdiomSkillTemplate,
} from "../src/templates.js";
import { IDIOM_VERSION } from "../src/version.js";

const repositoryRoot = join(import.meta.dirname, "..");
const buildCommit = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
  cwd: repositoryRoot,
  encoding: "utf8",
}).trim();
const builtEntry = join(repositoryRoot, "build", "cli.js");
let temporaryBin: string;
let linkedEntry: string;

type Invocation = {
  code: number;
  stdout: string;
  stderr: string;
};

async function invoke(
  entry: string,
  args: string[],
  closeStdin = false,
  cwd = repositoryRoot,
): Promise<Invocation> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [entry, ...args],
      { cwd, ...(closeStdin ? { timeout: 5000 } : {}) },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        if (typeof error.code !== "number") {
          reject(error);
          return;
        }
        resolve({ code: error.code, stdout, stderr });
      },
    );
    if (closeStdin) child.stdin?.end();
  });
}

beforeAll(async () => {
  temporaryBin = await mkdtemp(join(tmpdir(), "idiom-cli-entry-"));
  linkedEntry = join(temporaryBin, "idiom");
  await symlink(builtEntry, linkedEntry, "file");
});

afterAll(async () => {
  await rm(temporaryBin, { recursive: true, force: true });
});

test.each([
  "init",
  "validate",
  "capture",
  "reference",
  "review",
  "explore",
  "report",
  "decide",
  "ruling",
  "instruction",
  "tickets",
  "verify",
  "compare",
  "context",
  "system",
])(
  "linked %s --help reaches the command",
  async (command) => {
    const result = await invoke(linkedEntry, [command, "--help"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`Usage: idiom ${command}`);
    expect(result.stderr).toBe("");
  },
  60_000,
);

test("linked invocation propagates Commander's failure status", async () => {
  const result = await invoke(linkedEntry, ["validate", "--invalid-option"]);

  expect(result.code).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("unknown option '--invalid-option'");
}, 60_000);

test.each([
  { kind: "direct", flag: "--version" },
  { kind: "direct", flag: "-V" },
  { kind: "linked", flag: "--version" },
  { kind: "linked", flag: "-V" },
])(
  "$kind $flag reports the build source",
  async ({ kind, flag }) => {
    const result = await invoke(kind === "direct" ? builtEntry : linkedEntry, [
      flag,
    ]);

    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      `${IDIOM_VERSION} (${buildCommit.slice(0, 7)}) · interface ${INTERFACE_VERSION}\n`,
    );
    expect(result.stderr).toBe("");
  },
  60_000,
);

test.each(["direct", "linked"])(
  "%s init with closed non-TTY stdin completes without a flow offer",
  async (kind) => {
    const project = join(temporaryBin, `plain-init-${kind}`);
    const result = await invoke(
      kind === "direct" ? builtEntry : linkedEntry,
      ["init", "--project", project],
      true,
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      `Initialized ${project}: ${9 + idiomSkillFileNames.length} created`,
    );
    expect(result.stdout).not.toContain("Generate a site flow");
    expect(result.stderr).toBe("");
  },
  15_000,
);

test("linked init --yes writes the project scaffold", async () => {
  const project = await mkdtemp(join(tmpdir(), "idiom-cli-entry-project-"));
  try {
    const result = await invoke(
      linkedEntry,
      ["init", "--project", project, "--yes"],
      false,
      project,
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `Initialized ${project}: ${9 + idiomSkillFileNames.length} created`,
    );

    for (const name of ["PRODUCT.md", "DESIGN.md"]) {
      expect(await readFile(join(project, name), "utf8"), name).not.toBe("");
    }
    const parsed = projectSchema.parse(
      JSON.parse(
        await readFile(join(project, ".idiom", "project.json"), "utf8"),
      ),
    );
    expect(parsed.app.name).toBe(basename(project));
    expect(await readFile(join(project, ".idiom", ".gitignore"), "utf8")).toBe(
      "reports/\n/agent-hooks/\n",
    );
    for (const directory of [
      "flows",
      "references",
      "anti-references",
      "reports",
    ]) {
      expect(
        (await stat(join(project, ".idiom", directory))).isDirectory(),
        directory,
      ).toBe(true);
    }
    expect(
      await readFile(
        join(project, ".agents", "skills", "idiom", "SKILL.md"),
        "utf8",
      ),
    ).toBe(await readIdiomSkillTemplate());
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}, 60_000);

test.each([
  {
    args: ["init", "--wire", "--yes"],
    headline: "needs an initialized project",
    fix: "Fix: run idiom init first",
  },
  {
    args: [
      "init",
      "--yes",
      "--design-review",
      "--skip-wiring",
      "autobuild-landing",
    ],
    headline: "--design-review conflicts with --skip-wiring autobuild-landing",
    fix: "Fix: ",
  },
])(
  "$args.1 refusal prints a Fix line, not a stack trace",
  async ({ args, headline, fix }) => {
    const project = await mkdtemp(join(tmpdir(), "idiom-cli-entry-refusal-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: project });
      const result = await invoke(builtEntry, args, true, project);
      expect(result.code).toBe(RUN_FAILURE_EXIT_CODE);
      const lines = result.stderr.split("\n");
      expect(lines.some((line) => line.includes(headline))).toBe(true);
      expect(lines.some((line) => line.startsWith(fix))).toBe(true);
      expect(result.stderr).not.toMatch(/^\s+at /m);
      expect(result.stderr).not.toContain("Node.js v");
      for (const path of [".idiom", "AGENTS.md"])
        await expect(stat(join(project, path))).rejects.toMatchObject({
          code: "ENOENT",
        });
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  },
  60_000,
);
