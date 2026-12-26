import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { checkCommand } from "../src/commands/check.js";
import { decideCommand } from "../src/commands/decide.js";
import { baselineProject, commit, git } from "./baseline-support.js";
import { fixtureCommand } from "./support/fixture-server.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("a live check leaves every tracked file as it found it", async () => {
  const {
    project: created,
    configPath,
    commit: initial,
  } = await baselineProject();
  roots.push(created);
  const project = await realpath(created);
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.server = {
    build: "true",
    start: fixtureCommand("server.mjs"),
    port: 3124,
    readyUrl: "http://127.0.0.1:3124",
    env: {},
  };
  config.capture = { settleMs: 0, maxMinutes: 1 };
  config.checks = { probe: { enabled: false } };
  await writeFile(configPath, JSON.stringify(config));
  await writeFile(
    join(project, "server.mjs"),
    'import http from "node:http"; import {readFileSync} from "node:fs"; http.createServer((q,r)=>{ r.setHeader("Content-Type","text/html"); r.end(readFileSync("page.html")); }).listen(Number(process.env.PORT),"127.0.0.1");',
  );
  const page = (extra: string) =>
    writeFile(
      join(project, "page.html"),
      `<!doctype html><html lang="en"><title>Studio</title><style>body{color:#182030;background:#fff}p{color:#ccc}</style><main><h1 id="required">Studio</h1>${extra}</main></html>`,
    );
  await page("<p>Too faint to read</p>");
  // A project from before the scaffold ignored /agent-hooks/.
  await writeFile(join(project, ".idiom/.gitignore"), "reports/\n");
  await writeFile(
    join(project, ".idiom/finding-renames.jsonl"),
    '{"from":"finding-90","to":"finding-91","fingerprint":"old"}\n',
  );
  const triage = join(project, ".autobuild/tickets/triage");
  await mkdir(triage, { recursive: true });
  await writeFile(join(triage, "tracked.md"), "A ticket.\n");
  await commit(project, "app");
  const modified = () =>
    git(project, "status", "--porcelain", "--untracked-files=no");
  const check = () => checkCommand({ project, flow: "studio" });

  const first = await check();
  const recorded = first.baselineRecorded?.path as string;
  expect(recorded).toBe(join(project, ".idiom/baselines/studio.json"));
  expect(await modified()).toBe("");
  const names = first.preExistingFindings?.map((finding) => finding.id) ?? [];
  expect(names.length).toBeGreaterThan(0);

  // Committed, but recorded on a commit this history does not hold.
  const baseline = JSON.parse(await readFile(recorded, "utf8"));
  baseline.records[0].commit = await git(
    project,
    ...["-c", "user.name=Test", "-c", "user.email=test@example.test"],
    ...["commit-tree", "-m", "elsewhere", `${initial}^{tree}`],
  );
  await writeFile(recorded, JSON.stringify(baseline));
  await commit(project, "baseline");
  const second = await check();
  expect(await modified()).toBe("");
  expect(second.baselineRecorded).toBeUndefined();
  expect(second.baselineNotApplied).toMatch(
    /^baseline not applied: .*studio\.json is tracked by Git .*Fix: idiom baseline rebase studio /,
  );
  expect(second.findings.map((finding) => finding.id).sort()).toEqual(
    names.sort(),
  );

  // A command that writes the registry carries the check's names into it.
  const registry = join(project, ".idiom/finding-names.json");
  const name = names[0] as string;
  expect(await readFile(registry, "utf8")).not.toContain(name);
  await decideCommand({
    project,
    finding: name,
    accept: true,
    reason: "The text is too faint to read.",
  });
  expect(await readFile(registry, "utf8")).toContain(name);
}, 60_000);
