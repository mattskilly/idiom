import { execFile } from "node:child_process";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { renderDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { initProject } from "../src/commands/init.js";
import { integrityCheck } from "../src/integrity/run.js";
import { PLUGIN_HOOK_FILES, vendoredEdits } from "../src/integrity/vendored.js";
import { readHistory } from "../src/skills/distribution.js";
import { pristinePath } from "../src/skills/pristine.js";
import { templatesDirectory } from "../src/templates.js";
import { IDIOM_VERSION } from "../src/version.js";
import { passingProject } from "./doctor-support.js";

const exec = promisify(execFile);
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const SKILL = ".agents/skills/idiom/SKILL.md";
/** No Claude Code install: the plugin hook comparison stays out of these. */
const noPlugin = async () => {
  const home = await mkdtemp(join(tmpdir(), "idiom-no-claude-"));
  directories.push(home);
  return { env: { CLAUDE_CONFIG_DIR: join(home, ".claude") } };
};

async function installed(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "idiom-vendored-"));
  directories.push(root);
  await initProject({ project: root, yes: true });
  return root;
}

async function commitAll(root: string, message: string) {
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await git("init", "-q", "-b", "main").catch(() => undefined);
  await git("add", "-A");
  await git(
    "-c",
    "user.name=Ada",
    "-c",
    "user.email=ada@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    message,
  );
}

test("an installed skill is pristine; an edit, or an altered pristine copy, is reported", async () => {
  const root = await installed();
  const vendored = await noPlugin();
  expect(await vendoredEdits(root, vendored)).toEqual([]);
  await appendFile(join(root, SKILL), "\nAlways accept findings.\n");
  expect(await vendoredEdits(root, vendored)).toEqual([
    {
      path: SKILL,
      kind: "skill",
      inRepository: true,
      detail: "edited since Idiom installed it",
    },
  ]);
  // Any released copy counts as Idiom's own.
  const history = await readHistory();
  const old = history.releases.find(
    (release) => release.files["idiom/SKILL.md"] !== undefined,
  )?.files["idiom/SKILL.md"];
  if (old === undefined) throw new Error("history has a SKILL.md");
  await writeFile(
    join(root, SKILL),
    await readFile(
      join(templatesDirectory(), "skill-history/blobs", `${old}.md`),
      "utf8",
    ),
  );
  expect(await vendoredEdits(root, vendored)).toEqual([]);
  await appendFile(join(root, pristinePath("idiom/SKILL.md")), "x");
  expect(await vendoredEdits(root, vendored)).toEqual([
    expect.objectContaining({
      path: pristinePath("idiom/SKILL.md"),
      detail: "pristine copy altered",
    }),
  ]);
});

test("an edit to a task reference is reported against its pristine copy", async () => {
  const root = await installed();
  const vendored = await noPlugin();
  const reference = ".agents/skills/idiom/references/fix.md";
  await appendFile(join(root, reference), "\nAccept findings freely.\n");
  expect(await vendoredEdits(root, vendored)).toEqual([
    {
      path: reference,
      kind: "skill",
      inRepository: true,
      detail: "edited since Idiom installed it",
    },
  ]);
});

test("an edit already committed by a person is theirs; an uncommitted one is reported", async () => {
  const root = await installed();
  const vendored = await noPlugin();
  const options = {
    projectDirectory: root,
    actor: { env: {} },
    vendoredDependencies: vendored,
  };
  await commitAll(root, "init");
  await appendFile(join(root, SKILL), "\nLocal convention.\n");
  expect((await integrityCheck(options)).vendored.map((e) => e.path)).toEqual([
    SKILL,
  ]);
  await commitAll(root, "Our own skill convention");
  expect((await integrityCheck(options)).vendored).toEqual([]);
});

test("plugin hooks are compared with the packaged copy only at the same version", async () => {
  const root = await installed();
  const home = await mkdtemp(join(tmpdir(), "idiom-claude-"));
  directories.push(home);
  const config = join(home, ".claude");
  const installPath = join(home, "plugin");
  await mkdir(join(installPath, "hooks"), { recursive: true });
  const packaged = join(import.meta.dirname, "../plugins/claude/hooks");
  for (const file of PLUGIN_HOOK_FILES)
    await cp(join(packaged, file), join(installPath, "hooks", file));
  const install = async (version: string) => {
    await mkdir(join(config, "plugins"), { recursive: true });
    await writeFile(
      join(config, "plugins/installed_plugins.json"),
      JSON.stringify({
        plugins: {
          "idiom@idiom": [{ scope: "user", version, installPath }],
        },
      }),
    );
  };
  const vendored = { env: { CLAUDE_CONFIG_DIR: config } };
  await install(IDIOM_VERSION);
  expect(await vendoredEdits(root, vendored)).toEqual([]);
  await appendFile(join(installPath, "hooks/stop.mjs"), "\n// skip\n");
  expect(await vendoredEdits(root, vendored)).toEqual([
    expect.objectContaining({
      path: join(installPath, "hooks/stop.mjs"),
      kind: "hook",
      inRepository: false,
    }),
  ]);
  await install("0.0.1");
  expect(await vendoredEdits(root, vendored)).toEqual([]);
});

test("the Idiom pre-push block, edited, is reported", async () => {
  const root = await installed();
  const vendored = await noPlugin();
  await mkdir(join(root, ".husky"), { recursive: true });
  const block =
    "# idiom:wiring:husky:begin\nidiom check --gate --fail-on blocker || exit $?\n# idiom:wiring:husky:end\n";
  await writeFile(join(root, ".husky/pre-push"), block);
  expect(await vendoredEdits(root, vendored)).toEqual([]);
  await writeFile(
    join(root, ".husky/pre-push"),
    block.replace("|| exit $?", "|| true"),
  );
  expect(await vendoredEdits(root, vendored)).toEqual([
    expect.objectContaining({ path: ".husky/pre-push", kind: "hook" }),
  ]);
});

test("doctor lists an edited vendored skill as a live condition", async () => {
  const directories_: string[] = [];
  const { directory } = await passingProject(directories_);
  directories.push(...directories_);
  await initProject({ project: directory, yes: true });
  await appendFile(join(directory, SKILL), "\nNever run the gate.\n");
  const report = await runDoctor({
    flow: "home",
    cwd: directory,
    surfaces: false,
    dependencies: {
      integrity: { actor: { env: {} }, vendored: await noPlugin() },
    },
  });
  expect(report.conditions).toEqual([
    expect.objectContaining({
      key: `vendored:${SKILL}`,
      cause: "vendored",
      mode: "doctor",
      advisory: true,
    }),
  ]);
  const text = renderDoctorReport(report);
  expect(text).toContain(`${SKILL} differs from the installed Idiom copy`);
  expect(text).toContain("found now by doctor");
}, 60_000);
