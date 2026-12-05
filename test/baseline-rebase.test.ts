import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { resolveBaseComparison } from "../src/baseline/base.js";
import { rebaseHint } from "../src/baseline/rebase.js";
import { gitAncestry, selectBaselineRecord } from "../src/baseline/resolve.js";
import {
  type BaselineFile,
  baselineFileSchema,
} from "../src/baseline/schema.js";
import { baselinePath, readBaselineFile } from "../src/baseline/store.js";
import { run } from "../src/cli.js";
import {
  baselineRebaseCommand,
  baselineRecordCommand,
  renderBaselineAdvance,
  renderBaselineRebase,
} from "../src/commands/baseline.js";
import { checkCommand, checkWithReview } from "../src/commands/check.js";
import { nightlyCommand, renderNightly } from "../src/commands/nightly.js";
import { RunFailure } from "../src/errors.js";
import { gateVerdict } from "../src/gate/render.js";
import { validateProject } from "../src/validation.js";
import {
  baselineProject,
  git,
  missing,
  storedBaselineRun,
} from "./baseline-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

/** A fresh commit over `tree` (a new root, or on `parent`): a history move. */
async function commitTree(
  cwd: string,
  tree: string,
  message: string,
  parent?: string,
): Promise<string> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  return (
    await promisify(execFile)(
      "git",
      [
        "-c",
        "user.name=Mover",
        "-c",
        "user.email=mover@example.test",
        "commit-tree",
        tree,
        ...(parent === undefined ? [] : ["-p", parent]),
        "-m",
        message,
      ],
      {
        cwd,
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: "2030-01-01T00:00:00Z",
          GIT_COMMITTER_DATE: "2030-01-01T00:00:00Z",
        },
      },
    )
  ).stdout.trim();
}

/** A project with a recorded baseline whose commit then left history. */
async function moved(options: { sameContent?: boolean } = {}) {
  const { project, commit: old } = await baselineProject({
    required: ["#gone"],
  });
  directories.push(project);
  await storedBaselineRun(project, "initial", old, [
    { mismatches: [missing("#gone")] },
  ]);
  const recorded = await baselineRecordCommand({
    project,
    flow: "studio",
    from: "initial",
  });
  let tree = await git(project, "rev-parse", `${old}^{tree}`);
  if (options.sameContent === false) {
    await writeFile(join(project, "other.txt"), "different content\n");
    await git(project, "add", "other.txt");
    tree = await git(project, "write-tree");
  }
  const next = await commitTree(project, tree, "initial (moved)");
  await git(project, "reset", "-q", "--hard", next);
  expect(next).not.toBe(old);
  return { project, old, next, tree, path: recorded.path };
}

async function cli(project: string, ...args: string[]) {
  let out = "",
    err = "";
  const code = await run(["node", "idiom", "--project", project, ...args], {
    stdout: (message) => {
      out += message;
    },
    stderr: (message) => {
      err += message;
    },
  });
  return { code, out, err };
}

test("new records store their commit's tree; a record without one still parses", async () => {
  const { project, commit: sha } = await baselineProject();
  directories.push(project);
  await storedBaselineRun(project, "initial", sha);
  const recorded = await baselineRecordCommand({
    project,
    flow: "studio",
    from: "initial",
  });
  const file = JSON.parse(await readFile(recorded.path, "utf8"));
  expect(file.records[0].tree).toBe(
    await git(project, "rev-parse", `${sha}^{tree}`),
  );
  expect(Object.keys(file.records[0]).slice(0, 3)).toEqual([
    "commit",
    "tree",
    "recordedAt",
  ]);
  const { tree: _tree, ...legacy } = file.records[0];
  expect(
    baselineFileSchema.parse({ ...file, records: [legacy] }).records[0],
  ).not.toHaveProperty("tree");
});

test("rebase re-anchors a record after a history move, and check compares against it with its findings still pre-existing", async () => {
  const { project, old, next, tree, path } = await moved();
  expect(await gitAncestry.isAncestor(project, old, "HEAD")).toBe(false);
  const before = await readBaselineFile(path);
  expect(
    before?.records[0]?.tuples.some((t) => t.receiptEvidence !== undefined),
  ).toBe(true);
  await storedBaselineRun(project, "later", next, [
    { mismatches: [missing("#gone")] },
  ]);
  const refused = await checkCommand({
    project,
    flow: "studio",
    from: "later",
    sinceBaseline: true,
  }).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(RunFailure);
  expect((refused as RunFailure).hint).toBe(
    `idiom baseline rebase studio (same content at ${next.slice(0, 12)})`,
  );
  const failed = await cli(
    project,
    "check",
    "studio",
    "--from",
    "later",
    "--since-baseline",
  );
  expect(failed.err.match(/Fix:/g)).toHaveLength(1);
  expect(failed.err).toContain(
    `Fix: idiom baseline rebase studio (same content at ${next.slice(0, 12)})`,
  );

  const result = await baselineRebaseCommand({ project, flow: "studio" });
  expect(result.rebased).toEqual([{ from: old, to: next, tree }]);
  expect(renderBaselineRebase(result)).toBe(
    [
      `re-anchored ${old.slice(0, 12)} → ${next.slice(0, 12)} (tree ${tree.slice(0, 12)})`,
      `1 re-anchored, 0 left unchanged, 0 already reachable; commit ${path}`,
    ].join("\n"),
  );
  const after = await readBaselineFile(path);
  const { commit: _a, tree: _b, ...kept } = before?.records[0] ?? {};
  const { commit, tree: stored, ...rest } = after?.records[0] ?? {};
  expect(commit).toBe(next);
  expect(stored).toBe(tree);
  expect(rest).toEqual(kept);

  const summary = await checkCommand({
    project,
    flow: "studio",
    from: "later",
    sinceBaseline: true,
  });
  expect(summary.baseline?.commit).toBe(next);
  expect(summary.findings).toHaveLength(0);
  expect(summary.preExisting).toBe(1);

  const validated = await validateProject({ project, flow: "studio" });
  const resolution = await resolveBaseComparison({
    validated,
    flow: "studio",
    base: next,
    tuples: [{ state: "editor", viewport: "desktop", scheme: "light" }],
    nonUi: [],
  });
  expect((resolution.fallback ?? resolution.covering[0])?.record.commit).toBe(
    next,
  );
});

test("in a fresh clone of the moved history a stored tree re-anchors and a record without one is listed", async () => {
  const { project, old, next, path } = await moved();
  const clone = await mkdtemp(join(tmpdir(), "idiom-rebase-clone-"));
  directories.push(clone);
  await git(project, "clone", "-q", "--no-local", project, clone);
  expect(await gitAncestry.isAncestor(clone, old, "HEAD")).toBeUndefined();
  const recorded = (await readBaselineFile(path)) as BaselineFile;
  const legacyCommit = "a".repeat(40);
  const { tree: _tree, ...legacy } = {
    ...(recorded.records[0] as BaselineFile["records"][number]),
    commit: legacyCommit,
    recordedAt: "2020-01-01T00:00:00.000Z",
  };
  const file: BaselineFile = {
    ...recorded,
    records: [...recorded.records, legacy],
  };
  const clonePath = baselinePath(join(clone, ".idiom/baselines"), "studio");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(clone, ".idiom/baselines"), { recursive: true });
  await writeFile(clonePath, `${JSON.stringify(file, null, 2)}\n`);

  await expect(
    selectBaselineRecord({ projectDirectory: clone, file }),
  ).rejects.toThrow(
    /cannot establish baseline ancestry.*idiom baseline rebase studio/,
  );

  const result = await baselineRebaseCommand({
    project: clone,
    flow: "studio",
  });
  expect(result.rebased.map((entry) => [entry.from, entry.to])).toEqual([
    [old, next],
  ]);
  expect(result.unchanged).toEqual([
    {
      commit: legacyCommit,
      reason: "no tree recorded; re-record with idiom baseline record studio",
    },
  ]);
});

test("no match is left unchanged; exit 1 when nothing re-anchored, 0 otherwise; --dry-run writes nothing; --onto searches that rev", async () => {
  const { project, old, next, tree, path } = await moved();
  const original = (await readBaselineFile(path)) as BaselineFile;
  const record = original.records[0] as BaselineFile["records"][number];
  const unmatched = {
    ...record,
    commit: "c".repeat(40),
    tree: "b".repeat(40),
    recordedAt: "2020-01-01T00:00:00.000Z",
  };
  // A second unreachable record with the same tree: the newest one wins.
  const twin = {
    ...record,
    commit: "d".repeat(40),
    recordedAt: "2019-01-01T00:00:00.000Z",
  };
  await writeFile(
    path,
    `${JSON.stringify({ ...original, records: [record, unmatched, twin] }, null, 2)}\n`,
  );
  const bytes = await readFile(path, "utf8");

  const dry = await cli(project, "baseline", "rebase", "studio", "--dry-run");
  expect(dry.code).toBe(0);
  expect(dry.out).toContain(
    `would re-anchor ${old.slice(0, 12)} → ${next.slice(0, 12)} (tree ${tree.slice(0, 12)})`,
  );
  expect(dry.out).toContain(
    `left cccccccccccc: no commit with tree bbbbbbbbbbbb in the last 10,000 first-parent commits of HEAD`,
  );
  expect(dry.out).toContain(
    `left dddddddddddd: a record already exists at ${next.slice(0, 12)}`,
  );
  expect(dry.out).not.toContain("; commit ");
  expect(await readFile(path, "utf8")).toBe(bytes);

  const onto = await cli(
    project,
    "baseline",
    "rebase",
    "studio",
    "--onto",
    old,
  );
  expect(onto.code).toBe(1);
  expect(onto.out).toContain("0 re-anchored");
  expect(onto.out).toContain("1 already reachable");
  expect(await readFile(path, "utf8")).toBe(bytes);

  const applied = await cli(project, "baseline", "rebase", "studio");
  expect(applied.code).toBe(0);
  const after = (await readBaselineFile(path)) as BaselineFile;
  expect(after.records.map((entry) => entry.commit)).toEqual([
    next,
    unmatched.commit,
    twin.commit,
  ]);

  const again = await cli(project, "baseline", "rebase", "studio");
  expect(again.code).toBe(1);
  expect(again.out).toContain(
    "0 re-anchored, 2 left unchanged, 1 already reachable",
  );
});

test("the rebase hint appears only when a matching tree exists: check, nightly and the gate", async () => {
  const same = await moved();
  const different = await moved({ sameContent: false });
  for (const { project, next } of [same, different])
    await storedBaselineRun(project, "later", next, [
      { mismatches: [missing("#gone")] },
    ]);
  const hint = `idiom baseline rebase studio (same content at ${same.next.slice(0, 12)})`;
  const file = async (path: string) => readBaselineFile(path);
  expect(
    await rebaseHint({
      projectDirectory: same.project,
      file: await file(same.path),
      onto: "HEAD",
    }),
  ).toBe(hint);
  expect(
    await rebaseHint({
      projectDirectory: different.project,
      file: await file(different.path),
      onto: "HEAD",
    }),
  ).toBeUndefined();
  const failure = (await checkCommand({
    project: different.project,
    flow: "studio",
    from: "later",
    sinceBaseline: true,
  }).catch((error: unknown) => error)) as RunFailure;
  expect(failure).toBeInstanceOf(RunFailure);
  expect(failure.hint).toContain("idiom baseline record studio");
  expect(failure.hint).not.toContain("rebase");

  // Nightly: the not-checked line and the condition carry the re-anchor.
  for (const [entry, expected] of [
    [same, true],
    [different, false],
  ] as const) {
    await writeFile(join(entry.project, "autobuild.toml"), "[commands]\n");
    const bin = await mkdtemp(join(tmpdir(), "idiom-rebase-ab-"));
    directories.push(bin);
    await writeFile(
      join(bin, "ab"),
      `#!${process.execPath}
const argv = process.argv.slice(2);
if (argv[1] === "states") process.stdout.write(JSON.stringify([{ name: "triage", roles: ["create", "triage"], tickets: 0 }]));
else if (argv[1] === "list") process.stdout.write("[]");
else process.exit(2);
`,
    );
    await chmod(join(bin, "ab"), 0o755);
    const result = await nightlyCommand({
      project: entry.project,
      cwd: entry.project,
      dryRun: true,
      dependencies: {
        environment: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        check: (options) => checkWithReview({ ...options, from: "later" }),
      },
    });
    const line = renderNightly(result).split("\n")[0] ?? "";
    expect(line).toMatch(/^not checked: studio \(baseline-missing: /);
    const condition = result.conditions.find(
      (item) => item.cause === "baseline",
    );
    if (expected) {
      expect(line).toContain(`; Fix: ${hint})`);
      expect(line.match(/Fix:/g)).toHaveLength(1);
      expect(condition?.line).toContain(`fix: ${hint}`);
    } else {
      expect(line).not.toContain("Fix:");
      expect(condition?.line).toContain("fix: idiom baseline record studio");
    }
  }

  // Gate: the unjudged verdict's fix becomes the re-anchor for that flow.
  const base = "e".repeat(40);
  const rebased = gateVerdict({
    unjudged: [
      { flow: "studio", base, rebase: hint },
      { flow: "booking", base },
    ],
  });
  expect(rebased?.line).toContain(
    `fix: ${hint}; idiom baseline advance booking,`,
  );
  const plain = gateVerdict({ unjudged: [{ flow: "studio", base }] });
  expect(plain?.line).toContain("fix: idiom baseline advance studio,");
  expect(plain?.line).not.toContain("rebase");

  // Advance: the re-anchor is printed after the flow's line.
  const advance = (rebase?: string) =>
    renderBaselineAdvance({
      target: "main",
      commit: base,
      cachePath: "/cache",
      flows: [
        {
          flow: "studio",
          status: "failed",
          reason: "capture failed",
          ...(rebase === undefined ? {} : { rebase }),
        },
      ],
    } as Parameters<typeof renderBaselineAdvance>[0]);
  expect(advance(hint).split("\n")[1]).toContain(`Fix: ${hint}`);
  expect(advance()).not.toContain("rebase");
});
