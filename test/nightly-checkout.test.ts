import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { baselineRecordCommand } from "../src/commands/baseline.js";
import { checkWithReview } from "../src/commands/check.js";
import {
  checkoutLine,
  resolveCheckout,
  staleWarning,
} from "../src/nightly/checkout.js";
import {
  baselineProject,
  commit,
  storedBaselineRun,
} from "./baseline-support.js";
import { fakeAbBin } from "./unattended-support.js";

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (
    await exec(
      "git",
      [
        "-c",
        "user.name=Checkout test",
        "-c",
        "user.email=checkout@example.test",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd },
    )
  ).stdout.trim();

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function scratch(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}
async function repository(branch = "main") {
  const directory = await scratch("idiom-checkout-");
  await git(directory, "init", "-q", "-b", branch);
  await git(directory, "commit", "-q", "--allow-empty", "-m", "one");
  return directory;
}
/** A bare origin whose `branch` is `ahead` commits past the project's HEAD. */
async function behindOrigin(project: string, ahead: number) {
  const branch = await git(project, "branch", "--show-current");
  const bare = await scratch("idiom-checkout-origin-");
  await git(bare, "init", "-q", "--bare");
  await git(project, "remote", "add", "origin", bare);
  await git(project, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  const other = await scratch("idiom-checkout-other-");
  await git(other, "clone", "-q", bare, ".");
  for (let index = 0; index < ahead; index += 1)
    await git(other, "commit", "-q", "--allow-empty", "-m", `fix ${index}`);
  await git(other, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
}

test("the checkout record fetches the base and counts how far HEAD is behind it", async () => {
  const project = await repository();
  await behindOrigin(project, 3);
  const head = await git(project, "rev-parse", "HEAD");
  // No origin/HEAD: the local main is HEAD itself, so origin/main is the base.
  const fallback = await resolveCheckout({ directory: project });
  expect(fallback).toEqual({
    head,
    base: "origin/main",
    baseCommit: await git(project, "rev-parse", "origin/main"),
    behind: 3,
    ahead: 0,
    fetched: true,
  });
  expect(staleWarning(fallback)).toBe(
    "checkout is 3 commits behind origin/main; findings may already be fixed there",
  );
  expect(checkoutLine(fallback as NonNullable<typeof fallback>)).toBe(
    `checkout: ${head.slice(0, 12)} vs origin/main (${fallback?.baseCommit?.slice(0, 12)}): 3 behind, 0 ahead`,
  );
  // The remote HEAD and an explicit nightly.base choose the same base.
  await git(project, "remote", "set-head", "origin", "main");
  expect(await resolveCheckout({ directory: project })).toEqual(fallback);
  expect(
    await resolveCheckout({ directory: project, base: "origin/main" }),
  ).toEqual(fallback);
  // A fetch that times out still counts against the tracking ref it has.
  const timedOut = await resolveCheckout({
    directory: project,
    fetch: async () => {
      throw Object.assign(new Error("killed"), { killed: true });
    },
    timeoutMs: 30_000,
  });
  expect(timedOut).toMatchObject({
    behind: 3,
    fetched: false,
    reason: "git fetch timed out after 30s",
  });
}, 30_000);

test("without a reachable remote the checks still get a record: fetched false with the reason, counted against a local ref", async () => {
  // No remote: a local main two commits past a detached HEAD.
  const local = await repository();
  await git(local, "commit", "-q", "--allow-empty", "-m", "two");
  await git(local, "commit", "-q", "--allow-empty", "-m", "three");
  await git(local, "checkout", "-q", "--detach", "HEAD~2");
  const record = await resolveCheckout({ directory: local });
  expect(record).toMatchObject({
    base: "main",
    behind: 2,
    ahead: 0,
    fetched: false,
    reason: "main is a local branch; nothing to fetch",
  });
  // An unreachable origin with a stale tracking ref.
  const offline = await repository();
  const tip = await git(offline, "rev-parse", "HEAD");
  await git(offline, "commit", "-q", "--allow-empty", "-m", "ahead");
  await git(offline, "update-ref", "refs/remotes/origin/main", "HEAD");
  await git(offline, "checkout", "-q", "--detach", tip);
  await git(
    offline,
    "remote",
    "add",
    "origin",
    join(offline, "missing-remote"),
  );
  const unreachable = await resolveCheckout({ directory: offline });
  expect(unreachable).toMatchObject({
    base: "origin/main",
    behind: 1,
    fetched: false,
    reason: expect.stringMatching(/\S/),
  });
  // No base at all, and no repository at all.
  const trunk = await repository("trunk");
  expect(await resolveCheckout({ directory: trunk })).toMatchObject({
    base: null,
    behind: null,
    ahead: null,
    fetched: false,
    reason: "no base branch found; set nightly.base",
  });
  expect(
    await resolveCheckout({ directory: await scratch("idiom-not-git-") }),
  ).toBeUndefined();
}, 30_000);

async function idiom(
  project: string,
  args: string[],
  nightly: NonNullable<Parameters<typeof run>[1]>["nightly"],
) {
  let out = "";
  let err = "";
  const code = await run(["node", "idiom", "--project", project, ...args], {
    cwd: project,
    stdout: (message) => {
      out += `${message}\n`;
    },
    stderr: (message) => {
      err += `${message}\n`;
    },
    nightly,
  });
  return { code, out, err, errLines: err.trim().split("\n").filter(Boolean) };
}

test("nightly on a stale checkout warns first, holds filing and exits 2; --file-stale files; requireCurrent checks nothing; a current checkout is unchanged", async () => {
  const { project, configPath } = await baselineProject();
  directories.push(project);
  await writeFile(join(project, "autobuild.toml"), "[commands]\n");
  const sha = await commit(project, "autobuild");
  await storedBaselineRun(project, "initial", sha);
  await baselineRecordCommand({ project, flow: "studio", from: "initial" });
  await commit(project, "baseline");
  await storedBaselineRun(project, "later", sha, [
    {
      html: await readFile(
        join(import.meta.dirname, "fixtures/root-causes/broken-token.html"),
        "utf8",
      ),
    },
  ]);
  const bin = await scratch("idiom-checkout-ab-");
  const ab = await fakeAbBin(bin);
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    ...ab.environment,
    PATH: `${bin}:${process.env.PATH}`,
  };
  delete environment.IDIOM_UNATTENDED_TRACKER;
  const checked: Array<Parameters<typeof checkWithReview>[0]> = [];
  const nightly = {
    environment,
    check: (options: Parameters<typeof checkWithReview>[0]) => {
      checked.push(options);
      return checkWithReview({ ...options, from: "later" });
    },
  };
  const creates = async () =>
    (await ab.store()).verbs.filter((verb) => verb === "create").length;
  const head = await git(project, "rev-parse", "HEAD");

  // Stale: origin/main is 3 commits ahead. Checked, warned, nothing filed.
  await behindOrigin(project, 3);
  const warning =
    "checkout is 3 commits behind origin/main; findings may already be fixed there";
  const stale = await idiom(
    project,
    ["nightly", "--severity", "minor", "--json"],
    nightly,
  );
  expect(stale.code, stale.err).toBe(2);
  expect(stale.errLines[0]).toBe(warning);
  const staleJson = JSON.parse(stale.out);
  expect(staleJson.checkout).toEqual({
    head,
    base: "origin/main",
    baseCommit: await git(project, "rev-parse", "origin/main"),
    behind: 3,
    ahead: 0,
    fetched: true,
    warning,
  });
  // Each check gets the record for its metadata.json.
  const { warning: _, ...record } = staleJson.checkout;
  expect(checked[0]?.checkout).toEqual(record);
  expect(staleJson.flows).toEqual([
    expect.objectContaining({ flow: "studio", status: "checked" }),
  ]);
  expect(staleJson.flows[0].newFindings).toBeGreaterThan(0);
  expect(staleJson.filing.status).toBe("held");
  expect(staleJson.outcomes).toEqual([]);
  expect(await creates()).toBe(0);
  await expect(readFile(staleJson.ledgerPath, "utf8")).rejects.toThrow();
  const text = await idiom(
    project,
    ["nightly", "--severity", "minor"],
    nightly,
  );
  expect(text.code).toBe(2);
  expect(text.out.split("\n")[0]).toBe(warning);
  expect(text.out).toContain("filing held: ");

  // --file-stale lifts the hold, still warns and still exits 2.
  const filedStale = await idiom(
    project,
    ["nightly", "--severity", "minor", "--json", "--file-stale"],
    nightly,
  );
  expect(filedStale.code).toBe(2);
  expect(filedStale.errLines[0]).toBe(warning);
  const filedJson = JSON.parse(filedStale.out);
  expect(filedJson.filing.status).toBe("filed");
  expect(filedJson.outcomes.map((o: { kind: string }) => o.kind)).toContain(
    "created",
  );
  expect(await creates()).toBeGreaterThan(0);

  // requireCurrent: nothing checked, nothing filed, exit 2 with the warning.
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.nightly = { requireCurrent: true };
  await writeFile(configPath, JSON.stringify(config));
  const calls = checked.length;
  const filed = await creates();
  const refused = await idiom(
    project,
    ["nightly", "--severity", "minor"],
    nightly,
  );
  expect(refused.code).toBe(2);
  expect(refused.out.split("\n")[0]).toBe(warning);
  expect(refused.errLines[0]).toBe(`nightly: nothing checked: ${warning}`);
  delete config.nightly;
  await writeFile(configPath, JSON.stringify(config));
  const flagged = await idiom(
    project,
    ["nightly", "--severity", "minor", "--json", "--require-current"],
    nightly,
  );
  expect(flagged.code).toBe(2);
  expect(JSON.parse(flagged.out).unchecked).toEqual([
    { flow: "studio", cause: "stale-checkout", detail: warning },
  ]);
  expect(checked.length).toBe(calls);
  expect(await creates()).toBe(filed);

  // Current: no warning, filing as usual, the checkout still recorded.
  await git(project, "merge", "-q", "--ff-only", "origin/main");
  const current = await idiom(
    project,
    ["nightly", "--severity", "minor", "--json"],
    nightly,
  );
  expect(current.code, current.err).toBe(0);
  expect(current.err).toBe("");
  const currentJson = JSON.parse(current.out);
  expect(currentJson.checkout).toMatchObject({
    base: "origin/main",
    behind: 0,
    fetched: true,
  });
  expect(currentJson.checkout.warning).toBeUndefined();
  expect(currentJson.filing).toEqual({ status: "filed" });
  expect(currentJson.outcomes.length).toBeGreaterThan(0);
}, 120_000);
