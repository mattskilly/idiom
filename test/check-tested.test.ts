import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { run } from "../src/cli.js";
import {
  resolveTested,
  retested,
  type TestedCommit,
  type TestedDependencies,
  testedText,
} from "../src/commands/check-tested.js";
import { checkChangedJsonContract } from "../src/interface/surfaces.js";
import {
  baselineProject,
  commit,
  git,
  storedBaselineRun,
} from "./baseline-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function scratch() {
  const directory = await mkdtemp(join(tmpdir(), "idiom-tested-"));
  directories.push(directory);
  return directory;
}
async function change(project: string, path: string, text = path) {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await writeFile(join(project, path), text);
  return await commit(project, `change ${path}`);
}
/** A clone at origin/main, and a push that moves origin past it. */
async function clone() {
  const [origin, upstream, project] = await Promise.all([
    scratch(),
    scratch(),
    scratch(),
  ]);
  await git(origin, "init", "-q", "--bare", "-b", "main");
  await git(upstream, "init", "-q", "-b", "main");
  await change(upstream, "src/app.css", "a\n");
  await git(upstream, "remote", "add", "origin", origin);
  await git(upstream, "push", "-q", "origin", "main");
  await git(project, "clone", "-q", origin, ".");
  await git(project, "config", "user.name", "Tested");
  await git(project, "config", "user.email", "tested@example.test");
  await git(project, "config", "commit.gpgsign", "false");
  return {
    project,
    advance: async (...paths: string[]) => {
      for (const path of paths) await change(upstream, path, `${path} new\n`);
      await git(upstream, "push", "-q", "origin", "main");
    },
  };
}
const noFetch = async () => {
  throw new Error("must not fetch");
};
const refusal = async (
  directory: string,
  expectBase = "origin/main",
  dependencies: TestedDependencies = {},
) =>
  (await resolveTested({ directory, expectBase, ...dependencies })).refusal
    ?.headline;
const sha = (directory: string, ref: string) =>
  git(directory, "rev-parse", ref);
const short = async (directory: string, ref: string) =>
  (await sha(directory, ref)).slice(0, 12);

test("a check names HEAD and its distance from the base, and never fetches for it", async () => {
  const { project, advance } = await clone();
  await advance("src/one.ts", "src/two.ts", "src/three.ts");
  // Origin moved; the refs here have not, and only a fetch would say so.
  const current = await resolveTested({ directory: project, fetch: noFetch });
  const head = await sha(project, "HEAD");
  expect(current).toEqual({
    tested: {
      commit: head,
      short: head.slice(0, 12),
      base: "origin/main",
      baseCommit: head,
      ahead: 0,
      behind: 0,
    },
  });
  await git(project, "fetch", "-q");
  const { tested } = await resolveTested({ directory: project });
  expect(testedText(tested)).toBe(
    `${head.slice(0, 12)} on origin/main (${await short(project, "origin/main")}): 3 behind, 0 ahead`,
  );
  // A stored or --ref run's own commit is counted against the same base.
  const older = await sha(project, "origin/main~1");
  expect(await retested(tested, older, project)).toEqual({
    ...tested,
    commit: older,
    short: older.slice(0, 12),
    behind: 1,
  });
  expect(testedText(await retested(tested, "f".repeat(40), project))).toBe(
    "ffffffffffff; not in this repository, so not compared with origin/main",
  );
}, 30_000);

test("without Git or a base branch the line says so", async () => {
  const text = async (directory: string) =>
    testedText((await resolveTested({ directory })).tested);
  const project = await scratch();
  expect(await text(project)).toBe("commit unknown (not a Git repository)");
  expect(await refusal(project)).toBe(
    "check: cannot confirm --expect-base origin/main: not a Git repository",
  );
  await git(project, "init", "-q", "-b", "trunk");
  const head = await change(project, "a.txt");
  expect(await text(project)).toBe(
    `${head.slice(0, 12)}; no base branch found`,
  );
}, 30_000);

test("--expect-base passes at the ref and with only .idiom/ commits on top, merged base included", async () => {
  const { project, advance } = await clone();
  expect(await refusal(project)).toBeUndefined();
  await change(project, ".idiom/project.json");
  await change(project, ".idiom/flows/a.json");
  expect(await refusal(project)).toBeUndefined();
  await advance("src/one.ts", "src/app.css");
  // The default fetch runs here, even for a remote's short name.
  expect(await refusal(project, "origin")).toMatch(/ 2 commits behind /);
  await git(project, "merge", "-q", "--no-edit", "origin/main");
  expect(await refusal(project)).toBeUndefined();
  // A SHA needs no network.
  expect(
    await refusal(project, await sha(project, "origin/main"), {
      fetch: noFetch,
    }),
  ).toBeUndefined();
}, 30_000);

test("--expect-base refuses a tree that is behind, unresolved or unconfirmed", async () => {
  const { project, advance } = await clone();
  await advance("src/one.ts", "src/two.ts", "src/three.ts");
  // A narrowed refspec must not leave the guard reading a stale ref.
  await git(
    project,
    "config",
    "remote.origin.fetch",
    "+refs/heads/other:refs/remotes/origin/other",
  );
  const head = await short(project, "HEAD");
  expect(await refusal(project)).toBe(
    `check: HEAD ${head} is 3 commits behind origin/main (${await short(project, "origin/main")}), 0 ahead; --expect-base requires HEAD to contain it`,
  );
  expect(await refusal(project, "nope")).toBe(
    "check: --expect-base nope does not resolve to a commit",
  );
  await git(project, "merge", "-q", "--ff-only", "origin/main");
  expect(await refusal(project, "origin/main", { fetch: noFetch })).toBe(
    `check: could not fetch origin/main (must not fetch); cannot confirm HEAD ${await short(project, "HEAD")} contains it`,
  );
}, 30_000);

test("--expect-base refuses any commit on top that touches files outside .idiom/", async () => {
  const { project, advance } = await clone();
  const start = await sha(project, "HEAD");
  const reset = () => git(project, "reset", "-q", "--hard", start);

  await change(project, ".idiom/a.json");
  const code = await change(project, "src/new.ts");
  // Undone at the end: every commit is judged, not only the final tree.
  await git(project, "revert", "--no-edit", "HEAD");
  expect(await refusal(project)).toBe(
    `check: HEAD ${await short(project, "HEAD")} is 3 commits ahead of origin/main (${start.slice(0, 12)}); commit ${(
      await sha(project, "HEAD")
    ).slice(0, 12)} changes files outside .idiom/ (src/new.ts)`,
  );
  await git(project, "reset", "-q", "--hard", code);
  expect(await refusal(project)).toContain(
    `commit ${code.slice(0, 12)} changes files outside .idiom/ (src/new.ts)`,
  );

  // A rename into .idiom/ removes a file outside it.
  await reset();
  await mkdir(join(project, ".idiom"));
  await git(project, "mv", "src/app.css", ".idiom/app.css");
  await commit(project, "move");
  expect(await refusal(project)).toContain("(src/app.css)");

  // A merge that edits a file itself, then one that drops the base's change.
  await reset();
  const overlay = await change(project, ".idiom/a.json");
  await advance("src/app.css");
  await git(project, "fetch", "-q");
  await git(project, "merge", "-q", "--no-commit", "--no-ff", "origin/main");
  await writeFile(join(project, "src/app.css"), "neither side\n");
  const merge = await commit(project, "merge with an edit");
  expect(await refusal(project)).toContain(
    `commit ${merge.slice(0, 12)} changes files outside .idiom/ (src/app.css)`,
  );
  await git(project, "reset", "-q", "--hard", overlay);
  await git(project, "merge", "-q", "--no-edit", "-s", "ours", "origin/main");
  expect(await refusal(project)).toContain(
    "its files differ from the base outside .idiom/ (src/app.css)",
  );
}, 30_000);

test("in a monorepo only the project's own .idiom/ is the overlay", async () => {
  const { project } = await clone();
  const app = join(project, "apps/web");
  await change(project, "apps/web/.idiom/project.json");
  expect(await refusal(app)).toBeUndefined();
  await change(project, ".idiom/project.json");
  expect(await refusal(app)).toContain(
    "changes files outside apps/web/.idiom/ (.idiom/project.json)",
  );
}, 30_000);

async function check(project: string, args: string[]) {
  const snapshotSource = vi.fn(async () => {
    throw new Error("capture must not start");
  });
  let out = "";
  let err = "";
  const code = await run(
    ["node", "idiom", "check", "--project", project, ...args],
    {
      cwd: project,
      stdout: (message) => {
        out += `${message}\n`;
      },
      stderr: (message) => {
        err += `${message}\n`;
      },
      capture: { snapshotSource },
    },
  );
  return { code, out, err: err.split("\n").filter(Boolean), snapshotSource };
}

test("idiom check: a refused base exits 2 before capture; a stored run names its own commit on stderr, in JSON and in the report", async () => {
  const { project, commit: first } = await baselineProject();
  directories.push(project);
  await storedBaselineRun(project, "stored", first);
  await change(project, "src/later.ts");
  await git(project, "branch", "ahead");
  await git(project, "reset", "-q", "--hard", first);

  const refused = await check(project, [
    "studio",
    "--expect-base",
    "ahead",
    "--json",
  ]);
  expect(refused.code).toBe(2);
  expect(refused.err[0]).toMatch(/^check: HEAD \w{12} is 1 commit behind /);
  expect(refused.err[1]).toMatch(/^Fix: update the checkout to ahead/);
  expect(JSON.parse(refused.out)).toMatchObject({
    flow: "studio",
    failure: { stage: "preflight", cause: "stale-tree" },
  });
  expect(refused.snapshotSource).not.toHaveBeenCalled();
  const conflict = await check(project, [
    "studio",
    "--from",
    "stored",
    "--expect-base",
    "ahead",
  ]);
  expect(conflict.code).toBe(1);
  expect(conflict.err[0]).toContain("--expect-base cannot be combined with");

  // HEAD moves on; the stored run's commit is what was tested.
  await git(project, "merge", "-q", "--ff-only", "ahead");
  const base = await sha(project, "main");
  const stored = await check(project, [
    "studio",
    "--from",
    "stored",
    "--all",
    "--json",
  ]);
  const line = `${first.slice(0, 12)} on main (${base.slice(0, 12)}): 1 behind, 0 ahead`;
  expect(stored.err.filter((entry) => entry.startsWith("tested: "))).toEqual([
    `tested: ${line}`,
  ]);
  const json = JSON.parse(stored.out);
  const tested: TestedCommit = {
    commit: first,
    short: first.slice(0, 12),
    base: "main",
    baseCommit: base,
    ahead: 0,
    behind: 1,
  };
  const id = json.coverage.states[0];
  expect(json.run).toEqual({
    tested,
    design: { states: 1, compared: 0, without: [id] },
  });
  expect(
    await readFile(join(project, ".idiom/reports/stored/report.md"), "utf8"),
  ).toContain(
    `Captured commit: \`${first}\`\nTested: \`${first.slice(0, 12)}\` on \`main\` (\`${base.slice(0, 12)}\`): 1 behind, 0 ahead\nDesign: 1 state, 0 compared with a design; without one: ${id}\n`,
  );

  // --changed carries HEAD's record at the top level, even with nothing to check.
  const changed = await check(project, ["--changed=HEAD", "--json"]);
  expect(changed.err[0]).toBe(
    `tested: ${base.slice(0, 12)} on main (${base.slice(0, 12)}): 0 behind, 0 ahead`,
  );
  expect(
    checkChangedJsonContract.parse(JSON.parse(changed.out)).run?.tested,
  ).toMatchObject({ commit: base, behind: 0 });
}, 120_000);
