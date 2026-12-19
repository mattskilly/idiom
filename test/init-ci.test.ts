import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { parse } from "yaml";
import { run } from "../src/cli.js";
import type { InitConfirmationRequest } from "../src/confirmation.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function project() {
  const directory = await mkdtemp(join(tmpdir(), "idiom-init-ci-"));
  directories.push(directory);
  return directory;
}

async function init(
  directory: string,
  args: string[],
  confirm?: (request: InitConfirmationRequest) => Promise<boolean>,
) {
  const out: string[] = [];
  const err: string[] = [];
  const status = await run(
    ["node", "idiom", "--project", directory, "init", ...args],
    {
      stdout: (value) => out.push(value),
      stderr: (value) => err.push(value),
      ...(confirm ? { confirm } : {}),
    },
  );
  return { status, out: out.join(""), err: err.join("") };
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

test("nothing is written without a yes", async () => {
  const directory = await project();
  const gitlab = join(directory, ".gitlab-ci.yml");
  // No terminal and no --yes: the diff and the --yes hint only.
  const offered = await init(directory, ["--ci", "gitlab"]);
  expect(offered.status, offered.err).toBe(0);
  expect(offered.out).toContain(
    "Idiom CI recipe (gitlab): create .gitlab-ci.yml",
  );
  expect(offered.out).toContain("+  stage: test");
  expect(offered.out).toContain("idiom init --ci gitlab --yes");
  expect(await exists(gitlab)).toBe(false);
  expect(
    (await init(directory, ["--ci", "gitlab", "--dry-run", "--yes"])).status,
  ).toBe(0);
  expect(await exists(gitlab)).toBe(false);
  // At a prompt: no writes nothing; yes writes after seeing the diff.
  const requests: InitConfirmationRequest[] = [];
  const declined = await init(
    directory,
    ["--ci", "gitlab"],
    async (request) => {
      requests.push(request);
      return false;
    },
  );
  expect(declined.out).toContain("No files changed.");
  expect(await exists(gitlab)).toBe(false);
  await init(directory, ["--ci", "gitlab"], async (request) => {
    requests.push(request);
    return true;
  });
  expect(requests[1]).toMatchObject({
    kind: "apply-ci-recipe",
    path: ".gitlab-ci.yml",
    diff: expect.stringContaining("+  stage: test"),
  });
  expect(parse(await readFile(gitlab, "utf8")).idiom.stage).toBe("test");
});

test("--yes merges GitLab, writes an executable script, and leaves an unmarked CircleCI file alone", async () => {
  const directory = await project();
  const existing = "build:\n  script: [make]\n";
  await writeFile(join(directory, ".gitlab-ci.yml"), existing);
  expect((await init(directory, ["--ci", "gitlab", "--yes"])).status).toBe(0);
  const merged = await readFile(join(directory, ".gitlab-ci.yml"), "utf8");
  expect(merged.startsWith(existing)).toBe(true);
  expect(parse(merged).build).toEqual({ script: ["make"] });

  expect((await init(directory, ["--ci", "generic", "--yes"])).status).toBe(0);
  const script = join(directory, "scripts/idiom-ci.sh");
  expect((await stat(script)).mode & 0o111).toBe(0o111);

  await mkdir(join(directory, ".circleci"));
  const circle = join(directory, ".circleci/config.yml");
  await writeFile(circle, "version: 2.1\n");
  const manual = await init(directory, ["--ci", "circleci", "--yes"]);
  expect(manual.status).toBe(1);
  expect(manual.out).toContain("store_artifacts:");
  expect(manual.err).toContain("Idiom does not manage it; nothing was written");
  expect(await readFile(circle, "utf8")).toBe("version: 2.1\n");
});

test("--ci combines only with --yes and --dry-run, and names a known provider", async () => {
  const directory = await project();
  for (const args of [
    ["--ci", "gitlab", "--wire"],
    ["--ci", "gitlab", "--validate"],
    ["--ci", "jenkins"],
  ]) {
    const result = await init(directory, args);
    expect(result.status, args.join(" ")).not.toBe(0);
  }
  expect(await exists(join(directory, ".gitlab-ci.yml"))).toBe(false);
});

test("GitLab: a spec: header file is merged; a file it cannot edit prints the job and says why", async () => {
  const directory = await project();
  const gitlab = join(directory, ".gitlab-ci.yml");
  const header = "spec:\n  inputs:\n    target: {default: web}\n---\n";
  await writeFile(gitlab, `${header}build:\n  script: [make]\n`);
  const merged = await init(directory, ["--ci", "gitlab", "--yes"]);
  expect(merged.status, merged.err).toBe(0);
  expect((await readFile(gitlab, "utf8")).startsWith(header)).toBe(true);

  const three = "a: 1\n---\nb: 1\n---\nc: 1\n";
  await writeFile(gitlab, three);
  const refused = await init(directory, ["--ci", "gitlab", "--yes"]);
  expect(refused.status).toBe(1);
  expect(refused.out).toContain("stage: test");
  expect(refused.err).toContain(
    ".gitlab-ci.yml has 3 YAML documents; Idiom edits a pipeline with at most a `spec:` header before it; nothing was written",
  );
  expect(refused.err).not.toMatch(/multiple documents/);
  expect(await readFile(gitlab, "utf8")).toBe(three);

  const alias = "build:\n  script: *missing\n";
  await writeFile(gitlab, alias);
  const unresolved = await init(directory, ["--ci", "gitlab", "--yes"]);
  expect(unresolved.status).toBe(1);
  expect(unresolved.out).toContain("idiom check --gate");
  expect(unresolved.err).toContain(
    ".gitlab-ci.yml is not valid YAML (line 2); nothing was written",
  );
  expect(unresolved.err).not.toMatch(/Unresolved alias/);
  expect(await readFile(gitlab, "utf8")).toBe(alias);
});

test("a project path with a line break is refused and nothing is written", async () => {
  const repository = await project();
  execFileSync("git", ["init", "--quiet"], { cwd: repository });
  const nested = join(repository, "apps", "a\nb");
  await mkdir(nested, { recursive: true });
  const refused = await init(nested, ["--ci", "generic", "--yes"]);
  expect(refused.status).not.toBe(0);
  expect(refused.err).toContain(
    "The project path has a line break or control character",
  );
  expect(await exists(join(repository, "scripts/idiom-ci.sh"))).toBe(false);
});
