import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { run as runCli } from "../src/cli.js";
import { decideCommand } from "../src/commands/decide.js";
import { initProject } from "../src/commands/init.js";
import {
  listReportsCommand,
  reviewReportCommand,
} from "../src/commands/report.js";
import { readNamedDecisionLog } from "../src/decisions/named.js";
import { planFromRun } from "../src/fix/from.js";
import { EvidenceStore } from "../src/mcp/evidence.js";
import { resolveRateRun } from "../src/rate/run.js";
import { directoryBytes, GB } from "../src/report/directory-size.js";
import {
  type BuildRunsConfig,
  holdKeptRun,
  keepBuildRuns,
  keptRunConflict,
  keptRunsRoot,
  listKeptRuns,
  pruneKeptRuns,
  renameKeptCollisions,
} from "../src/report/kept-runs.js";
import { resolveHtmlReport } from "../src/report/open.js";
import {
  applyReviewAction,
  loadReviewState,
} from "../src/report/review-state.js";
import { lineageDecision } from "../src/review/lifecycle.js";
import {
  FindingNameConflict,
  loadFindingNames,
  persistFindingNames,
} from "../src/review/names.js";
import { runReview } from "../src/review/run.js";
import { referenceQuestion } from "./decision-escalation-support.js";
import { mcpClient, toolData } from "./mcp-support.js";
import {
  cleanup,
  finding,
  GROUP_ID,
  NOW,
  noAgent,
  reviewFixture,
} from "./report-review-support.js";

const exec = promisify(execFile);
const directories: string[] = [];
afterEach(() => cleanup(directories));

const git = (cwd: string, ...args: string[]) =>
  exec("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
  }).then(({ stdout }) => stdout.trim());

async function temporary(label: string): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), label)));
  directories.push(directory);
  return directory;
}

/** An Idiom project committed to Git: the primary checkout. */
async function primaryCheckout(): Promise<string> {
  const primary = await temporary("idiom-kept-primary-");
  await initProject({ project: primary, yes: true });
  await git(primary, "init", "--quiet", "--initial-branch=main");
  await git(primary, "add", ".");
  await git(primary, "commit", "--quiet", "-m", "init");
  return primary;
}

async function linkedWorktree(primary: string, branch: string) {
  const path = join(await temporary("idiom-kept-linked-"), "tree");
  await git(primary, "worktree", "add", "--quiet", "-b", branch, path);
  return path;
}

/** A complete run with a digest in `project`, and its directory. */
async function buildRun(
  project: string,
  runId: string,
  options: { completedAt?: string; commit?: string } = {},
) {
  const commit = options.commit ?? "abc123";
  const fixture = await reviewFixture(directories, {
    project,
    runId,
    ...(options.commit === undefined
      ? {}
      : { findings: [{ ...finding("IDM-run-0001"), commit }] }),
  });
  await writeFile(
    join(fixture.runDirectory, "digest.json"),
    JSON.stringify({
      flow: "booking",
      completedAt: options.completedAt ?? "2026-12-01T09:00:00.000Z",
      commit,
    }),
  );
  return fixture.runDirectory;
}

const keep = (
  projectDirectory: string,
  runDirectories: string[],
  extra: {
    config?: BuildRunsConfig;
    now?: () => Date;
    copy?: (source: string, target: string) => Promise<void>;
    rename?: (source: string, target: string) => Promise<void>;
    lockWaitMs?: number;
    sizeOf?: (container: string) => Promise<number>;
  } = {},
) => {
  const warnings: string[] = [];
  return keepBuildRuns({
    projectDirectory,
    runDirectories,
    config: extra.config,
    now: extra.now,
    warn: (line) => warnings.push(line),
    dependencies: {
      copy: extra.copy,
      rename: extra.rename,
      lockWaitMs: extra.lockWaitMs,
      sizeOf: extra.sizeOf,
    },
  }).then(() => warnings);
};

const kept = (primary: string) => join(primary, ".idiom", "reports", ".builds");

const reason = "The tap target is too small on phones.";

const bookingFlow = async (project: string) => {
  await mkdir(join(project, ".idiom", "flows"), { recursive: true });
  await writeFile(
    join(project, ".idiom", "flows", "booking.json"),
    JSON.stringify({
      id: "booking",
      title: "Booking",
      intent: [],
      setup: [],
      viewports: ["mobile"],
      states: [{ id: "ready", description: "Ready", url: "/", expect: {} }],
    }),
  );
};

const decisions = async (project: string) =>
  (await readFile(join(project, ".idiom", "decisions.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

test("a linked worktree's run is kept in the primary, survives removal, and decides like a local run", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/x");
  const head = await git(linked, "rev-parse", "HEAD");
  const own = await buildRun(primary, "run-0");
  const run = await buildRun(linked, "run-1", {
    completedAt: "2026-12-01T10:00:00.000Z",
  });

  // In the primary checkout nothing is kept.
  expect(await keep(primary, [own])).toEqual([]);
  expect(await readdir(kept(primary)).catch(() => [])).toEqual([]);

  expect(await keep(linked, [run])).toEqual([]);
  // The build's own listing shows its run once, as its own.
  expect(
    (await listReportsCommand({ project: linked })).runs.map((item) => [
      item.runId,
      item.build,
    ]),
  ).toEqual([["run-1", undefined]]);
  const copy = join(kept(primary), "run-1", "run-1");
  expect(await readFile(join(copy, "findings.json"), "utf8")).toBe(
    await readFile(join(run, "findings.json"), "utf8"),
  );
  expect(
    JSON.parse(
      await readFile(join(kept(primary), "run-1", "build.json"), "utf8"),
    ),
  ).toMatchObject({
    runId: "run-1",
    flow: "booking",
    branch: "build/x",
    commit: head,
    worktree: linked,
  });
  // The primary's own newest run is unchanged by the kept one.
  expect((await resolveHtmlReport({ project: primary })).runId).toBe("run-0");

  await git(primary, "worktree", "remove", "--force", linked);
  const opened = await resolveHtmlReport({ project: primary, runId: "run-1" });
  expect(opened.build?.branch).toBe("build/x");
  expect(opened.reportRoot).toBe(join(kept(primary), "run-1"));

  // The same actions on a twin project's local run write the same log.
  const twin = await reviewFixture(directories);
  const actions = [
    { target: { finding: "IDM-run-0001" }, action: "accept", reason },
    { target: { group: GROUP_ID }, action: "reject", reason },
  ];
  for (const request of actions) {
    await applyReviewAction({
      projectDirectory: primary,
      runId: "run-1",
      runDirectory: copy,
      additionalReportRoots: [join(kept(primary), "run-1")],
      request,
      dependencies: { actor: noAgent, now: NOW },
    });
    await applyReviewAction({
      projectDirectory: twin.project,
      runId: "run-1",
      runDirectory: twin.runDirectory,
      request,
      dependencies: { actor: noAgent, now: NOW },
    });
  }
  const log = (project: string) =>
    readFile(join(project, ".idiom", "decisions.jsonl"), "utf8");
  expect((await log(primary)).trim().split("\n")).toHaveLength(4);
  expect(await log(primary)).toBe(await log(twin.project));
  const state = await loadReviewState({
    projectDirectory: primary,
    runId: "run-1",
    runDirectory: copy,
    additionalReportRoots: [join(kept(primary), "run-1")],
  });
  expect(Object.values(state.findings).every((item) => item.decision)).toBe(
    true,
  );

  // Listed beside the local run, with its branch.
  const listed = await listReportsCommand({ project: primary });
  expect(listed.runs.map((item) => [item.runId, item.build?.branch])).toEqual([
    ["run-1", "build/x"],
    ["run-0", undefined],
  ]);
  const out: string[] = [];
  expect(
    await runCli(["node", "idiom", "report", "--list", "--project", primary], {
      stdout: (line) => out.push(line),
      stderr: () => undefined,
    }),
  ).toBe(0);
  expect(out.join("")).toContain(
    `run-1  booking  build build/x @ ${head.slice(0, 7)}`,
  );
  expect(out.join("")).toContain("run-0  booking  this checkout");
});

test("pruning keeps the newest, drops the old, and never drops a run decided on", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/prune");
  const at = (minute: number) =>
    new Date(Date.parse("2026-12-01T09:00:00.000Z") + minute * 60_000);
  const keepRun = async (
    index: number,
    config: BuildRunsConfig,
    now = at(index),
  ) =>
    keep(
      linked,
      [
        await buildRun(linked, `run-${index}`, {
          commit: `c${index}`,
          completedAt: at(index).toISOString(),
        }),
      ],
      { config, now: () => now },
    );
  const runs = async () =>
    (await listKeptRuns(kept(primary))).map((item) => item.runId).sort();
  // One recurring finding in every run, each run at its own commit.
  for (const index of [1, 2, 3, 4]) await keepRun(index, { keep: 10 });
  const decided = (commit: string, minute: number) =>
    JSON.stringify({
      at: at(minute).toISOString(),
      commit,
      findingId: "IDM-run-0001",
      fingerprint: finding("IDM-run-0001").fingerprint,
      decision: "accept",
      scope: "instance",
      reason,
      actor: "human",
    });
  const logPath = join(primary, ".idiom", "decisions.jsonl");

  // An unreadable log removes nothing.
  await writeFile(logPath, "{not json\n");
  await keepRun(5, { keep: 2 });
  expect(await runs()).toEqual(["run-1", "run-2", "run-3", "run-4", "run-5"]);

  // A decision on c1 made before run-1 finished pins nothing.
  await writeFile(logPath, `${decided("c1", -30)}\n`);
  await keepRun(6, { keep: 5 });
  expect(await runs()).toEqual(["run-2", "run-3", "run-4", "run-5", "run-6"]);

  // Decided on run-2; runs that only repeat the finding go.
  await writeFile(logPath, `${decided("c1", -30)}\n${decided("c2", 30)}\n`);
  await keepRun(7, { keep: 2 });
  expect(await runs()).toEqual(["run-2", "run-6", "run-7"]);

  // Past the day window everything goes but the decided run.
  await keepRun(8, { keep: 10, days: 1 }, at(4 * 24 * 60));
  expect(await runs()).toEqual(["run-2", "run-8"]);

  await keepRun(9, { keep: 0 });
  expect(await runs()).toEqual(["run-2", "run-8"]);
});

test("kept runs past the total size cap go oldest first, in one line; held and decided runs stay but count", async () => {
  const at = (minute: number) =>
    new Date(Date.parse("2026-12-01T09:00:00.000Z") + minute * 60_000);
  const checkout = async (branch: string) => {
    const primary = await primaryCheckout();
    const linked = await linkedWorktree(primary, branch);
    return {
      primary,
      // Every run takes 2 GB.
      keepRun: async (index: number, config?: BuildRunsConfig) =>
        keep(
          linked,
          [
            await buildRun(linked, `run-${index}`, {
              commit: `c${index}`,
              completedAt: at(index).toISOString(),
            }),
          ],
          {
            ...(config === undefined ? {} : { config }),
            now: () => at(index),
            sizeOf: async () => 2 * GB,
          },
        ),
      runs: async () =>
        (await listKeptRuns(kept(primary))).map((item) => item.runId),
    };
  };

  // The default cap is 4 GB; exactly at it, nothing goes.
  const plain = await checkout("build/size");
  expect(await plain.keepRun(1)).toEqual([]);
  expect(await plain.keepRun(2)).toEqual([]);
  expect(await plain.keepRun(3)).toEqual([
    "idiom: kept build runs exceeded buildRuns.maxGB (4 GB): removed run-1; freed 2.0 GB",
  ]);
  expect(await plain.runs()).toEqual(["run-3", "run-2"]);
  // An unreadable container counts, and goes before any readable run.
  await mkdir(join(kept(plain.primary), "run-broken"));
  expect(await plain.keepRun(4, { maxGB: 2 })).toEqual([
    "idiom: kept build runs exceeded buildRuns.maxGB (2 GB): removed run-broken, run-2, run-3; freed 6.0 GB",
  ]);
  expect(await plain.runs()).toEqual(["run-4"]);

  // Under a reviewer run-1 stays, and its size still pushes run-2 out.
  const held = await checkout("build/size-held");
  await held.keepRun(1);
  const release = await holdKeptRun({
    projectDirectory: held.primary,
    runId: "run-1",
  });
  await held.keepRun(2);
  await held.keepRun(3);
  await release();
  expect(await held.runs()).toEqual(["run-3", "run-1"]);

  const decided = await checkout("build/size-decided");
  await decided.keepRun(1);
  await writeFile(
    join(decided.primary, ".idiom", "decisions.jsonl"),
    `${JSON.stringify({
      at: at(30).toISOString(),
      commit: "c1",
      findingId: "IDM-run-0001",
      fingerprint: finding("IDM-run-0001").fingerprint,
      decision: "accept",
      scope: "instance",
      reason,
      actor: "human",
    })}\n`,
  );
  await decided.keepRun(2);
  await decided.keepRun(3);
  expect(await decided.runs()).toEqual(["run-3", "run-1"]);
});

test("a directory's size covers nested files, and a missing one is 0", async () => {
  const directory = await temporary("idiom-directory-size-");
  await mkdir(join(directory, "a", "b"), { recursive: true });
  await writeFile(join(directory, "a", "b", "file"), "x".repeat(100_000));
  const size = await directoryBytes(directory);
  expect(size).toBeGreaterThanOrEqual(100_000);
  expect(size).toBeLessThan(200_000);
  expect(await directoryBytes(join(directory, "missing"))).toBe(0);
});

test("a failed keep is one warning line, never a throw, and leaves no stage", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/fail");
  const run = await buildRun(linked, "run-1");
  const full = Object.assign(new Error("no space left on device"), {
    code: "ENOSPC",
  });
  const warnings = await keep(linked, [run], {
    copy: async () => {
      throw full;
    },
  });
  expect(warnings).toEqual([
    "idiom: check run not kept in the primary checkout: no space left on device",
  ]);
  expect(await readdir(kept(primary))).toEqual([]);

  await mkdir(kept(primary), { recursive: true });
  await writeFile(join(primary, ".idiom", "reports", ".builds.lock"), "");
  const locked = await keep(linked, [run], { lockWaitMs: 50 });
  expect(locked).toHaveLength(1);
  expect(locked[0]).toMatch(/kept build runs is locked/);
  expect(await readdir(kept(primary))).toEqual([]);
});

test("concurrent keeps from two worktrees both land", async () => {
  const primary = await primaryCheckout();
  const [left, right] = await Promise.all([
    linkedWorktree(primary, "build/left"),
    linkedWorktree(primary, "build/right"),
  ]);
  const leftRun = await buildRun(left, "run-left");
  const rightRun = await buildRun(right, "run-right");
  expect(
    await Promise.all([keep(left, [leftRun]), keep(right, [rightRun])]),
  ).toEqual([[], []]);
  expect(
    (await listKeptRuns(await keptRunsRoot(primary)))
      .map((item) => item.build.branch)
      .sort(),
  ).toEqual(["build/left", "build/right"]);
});

/**
 * The primary checkout's registry gives `finding-2` (and any `also` names)
 * to other findings.
 */
const claimFindingTwo = (primary: string, also: string[] = []) =>
  claimNames(primary, ["finding-2", ...also]);

/** The primary checkout's registry gives `names` to other findings. */
const claimNames = (primary: string, names: string[]) =>
  writeFile(
    join(primary, ".idiom", "finding-names.json"),
    `${JSON.stringify({
      version: 1,
      next: Math.max(...names.map((name) => Number(name.slice(8)))) + 1,
      entries: names.map((name) => ({
        name,
        fingerprints: [`local-${name}`],
        legacyIds: [],
      })),
    })}\n`,
  );

const DEFERRED = finding("IDM-run-0004").fingerprint;

/**
 * A build's run naming three findings `finding-1..3`, and its group's
 * deferred member (named only in groups.json) `deferred`.
 */
const namedRun = async (linked: string, runId: string, deferred: string) => {
  const fixture = await reviewFixture(directories, {
    project: linked,
    runId,
    findings: [1, 2, 3].map((index) => ({
      ...finding(`IDM-run-000${index}`, ["ready", "empty", "error"][index - 1]),
      id: `finding-${index}`,
    })),
  });
  const path = join(fixture.runDirectory, "groups.json");
  const groups = JSON.parse(await readFile(path, "utf8"));
  for (const member of groups[0].members)
    if (member.fingerprint === DEFERRED) member.id = deferred;
  await writeFile(path, `${JSON.stringify(groups)}\n`);
  return fixture;
};

const groupMembers = async (runDirectory: string) =>
  JSON.parse(
    await readFile(join(runDirectory, "groups.json"), "utf8"),
  )[0].members.map((member: { id: string; fingerprint: string }) => [
    member.id,
    member.fingerprint,
  ]);

/** Serve a run's review until it is listening, then stop it. */
const review = (project: string, runId: string) => {
  const out: string[] = [];
  const controller = new AbortController();
  return reviewReportCommand({
    project,
    runId,
    dependencies: {
      review: {
        signal: controller.signal,
        interactive: false,
        onListening: () => controller.abort(),
      },
    },
    write: (line) => out.push(line),
    writeError: () => undefined,
  }).then(() => out);
};

test("a kept run whose names collide is renamed when kept, then decided under the new names", async () => {
  const primary = await primaryCheckout();
  await claimFindingTwo(primary);
  const linked = await linkedWorktree(primary, "build/clash");
  // The deferred member took the build's next name, the one the collision
  // gets here.
  const fixture = await namedRun(linked, "run-clash", "finding-4");
  const original = await readFile(
    join(fixture.runDirectory, "findings.json"),
    "utf8",
  );
  expect(await keep(linked, [fixture.runDirectory])).toEqual([]);

  const container = join(kept(primary), "run-clash");
  const copy = join(container, "run-clash");
  const print = finding("IDM-run-0002").fingerprint;
  const ids = JSON.parse(
    await readFile(join(copy, "findings.json"), "utf8"),
  ).map((item: { id: string }) => item.id);
  expect(ids).toEqual(["finding-1", "finding-4", "finding-3"]);
  for (const file of ["groups.json", "report.html"]) {
    const body = await readFile(join(copy, file), "utf8");
    expect(body).toContain("finding-4");
    expect(body).not.toMatch(/\bfinding-2\b/);
  }
  expect(
    JSON.parse(await readFile(join(container, "build.json"), "utf8")).renames,
  ).toEqual([
    { from: "finding-2", to: "finding-4", fingerprint: print },
    { from: "finding-4", to: "finding-5", fingerprint: DEFERRED },
  ]);
  expect(await groupMembers(copy)).toEqual([
    ["finding-4", print],
    ["finding-3", finding("IDM-run-0003").fingerprint],
    ["finding-5", DEFERRED],
  ]);
  expect(
    await readFile(join(fixture.runDirectory, "findings.json"), "utf8"),
  ).toBe(original);

  const out = await review(primary, "run-clash");
  expect(out[0]).toMatch(/^Reviewing run-clash at /);
  await applyReviewAction({
    projectDirectory: primary,
    runId: "run-clash",
    runDirectory: copy,
    additionalReportRoots: [container],
    request: { target: { group: GROUP_ID }, action: "accept", reason },
    dependencies: { actor: noAgent, now: NOW },
  });
  const decided = (
    await readFile(join(primary, ".idiom", "decisions.jsonl"), "utf8")
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .map((record) => [record.findingId, record.fingerprint]);
  expect(decided).toEqual(await groupMembers(copy));
});

test("a collision that appears after the keep is renamed at first review from the primary, refused (review and fix --from) from a worktree", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/late");
  const fixture = await namedRun(linked, "run-late", "finding-5");
  await keep(linked, [fixture.runDirectory]);
  const container = join(kept(primary), "run-late");
  expect(
    JSON.parse(await readFile(join(container, "build.json"), "utf8")).renames,
  ).toBeUndefined();

  // A gate in the primary that overlapped the build finishes later.
  // It names finding-5 too, which the run gives only to its deferred member.
  await claimFindingTwo(primary, ["finding-5"]);
  const other = await linkedWorktree(primary, "build/other");
  await expect(review(other, "run-late")).rejects.toThrow(
    "run run-late uses finding names this checkout gives to other findings, so it cannot be decided here; open it read-only with idiom report run-late, or review it from the primary checkout",
  );
  await expect(
    planFromRun({ project: other, runId: "run-late" }),
  ).rejects.toThrow(
    "run run-late uses finding names this checkout gives to other findings, so it cannot be planned from here; plan from the primary checkout",
  );
  await bookingFlow(other);
  const copy = join(container, "run-late");
  const bytes = await readFile(join(copy, "findings.json"), "utf8");
  await expect(
    runReview({
      project: other,
      flow: "booking",
      from: "run-late",
      deterministicOnly: true,
    }),
  ).rejects.toThrow(
    "run run-late uses finding names this checkout gives to other findings, so it cannot be reviewed from here; review it from the primary checkout",
  );
  expect(await readFile(join(copy, "findings.json"), "utf8")).toBe(bytes);

  const out = await review(primary, "run-late");
  expect(out[0]).toBe(
    "Renamed 2 finding name(s) this checkout uses for other findings: finding-2 → finding-6, finding-5 → finding-7",
  );
  expect(out[1]).toMatch(/^Reviewing run-late at /);
  expect(
    JSON.parse(await readFile(join(container, "build.json"), "utf8")).renames,
  ).toEqual([
    {
      from: "finding-2",
      to: "finding-6",
      fingerprint: finding("IDM-run-0002").fingerprint,
    },
    { from: "finding-5", to: "finding-7", fingerprint: DEFERRED },
  ]);
});

test("a kept run decided through the lineage's newest run stays pinned; one that only repeats it goes", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/latest");
  const keepAt = (index: number, config: BuildRunsConfig) =>
    buildRun(linked, `run-${index}`, { commit: `cbuild${index}` }).then((run) =>
      keep(linked, [run], {
        config,
        now: () => new Date(Date.parse("2026-12-01T10:00:00.000Z") + index),
      }),
    );
  await keepAt(1, { keep: 10 });
  await buildRun(primary, "run-5", {
    commit: "cmain",
    completedAt: "2026-12-01T09:30:00.000Z",
  });
  await decideCommand({
    project: primary,
    finding: "IDM-run-0001",
    accept: true,
    reason,
  });
  expect(
    JSON.parse(
      await readFile(join(primary, ".idiom", "decisions.jsonl"), "utf8"),
    ),
  ).toMatchObject({ decision: "accept", commit: "cmain" });
  await keepAt(2, { keep: 1 });
  await keepAt(3, { keep: 1 });
  expect(
    (await listKeptRuns(kept(primary))).map((item) => item.runId).sort(),
  ).toEqual(["run-1", "run-3"]);
});

test("an unreadable kept container ages out under the day bound with one line", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/broken");
  const born = new Date("2026-12-01T09:00:00.000Z");
  const broken = join(kept(primary), "broken");
  const noReport = join(kept(primary), "no-report");
  await mkdir(join(broken, "broken"), { recursive: true });
  await mkdir(join(noReport, "no-report"), { recursive: true });
  await writeFile(
    join(noReport, "build.json"),
    JSON.stringify({
      version: 1,
      runId: "no-report",
      commit: "c",
      worktree: linked,
      keptAt: born.toISOString(),
    }),
  );
  for (const path of [broken, noReport]) await utimes(path, born, born);
  const keepAt = async (index: number, hours: number) =>
    keep(linked, [await buildRun(linked, `run-${index}`)], {
      config: { days: 1 },
      now: () => new Date(born.getTime() + hours * 3_600_000),
    });

  expect(await keepAt(1, 1)).toEqual([]);
  expect((await readdir(kept(primary))).sort()).toEqual([
    "broken",
    "no-report",
    "run-1",
  ]);
  expect(await keepAt(2, 72)).toEqual([
    "idiom: removed unreadable kept run broken (no readable build.json or report.html) older than 1 days",
    "idiom: removed unreadable kept run no-report (no readable build.json or report.html) older than 1 days",
  ]);
  expect(await readdir(kept(primary))).toEqual(["run-2"]);
});

test("a finding decided on one build's run is decided on the next build's run", async () => {
  const primary = await primaryCheckout();
  const shared = finding("IDM-run-0001");
  const added = finding("IDM-run-0002", "empty");
  const runs: Record<string, string> = {};
  for (const [branch, findings] of [
    ["build/a", [shared]],
    ["build/b", [shared, added]],
  ] as const) {
    const linked = await linkedWorktree(primary, branch);
    const runId = `run-${branch.slice(-1)}`;
    const fixture = await reviewFixture(directories, {
      project: linked,
      runId,
      findings: [...findings],
    });
    await keep(linked, [fixture.runDirectory]);
    runs[runId] = join(kept(primary), runId);
  }
  const target = (runId: string) => ({
    projectDirectory: primary,
    runId,
    runDirectory: join(runs[runId] as string, runId),
    additionalReportRoots: [runs[runId] as string],
    dependencies: { actor: noAgent, now: NOW },
  });
  await applyReviewAction({
    ...target("run-a"),
    request: { target: { finding: shared.id }, action: "accept", reason },
  });
  const before = await loadReviewState(target("run-b"));
  expect(before.findings[shared.id]?.decision?.decision).toBe("accept");
  expect(before.findings[added.id]?.decision).toBeUndefined();
  const after = await applyReviewAction({
    ...target("run-b"),
    request: { target: { finding: added.id }, action: "reject", reason },
  });
  expect(after.findings[added.id]?.decision?.decision).toBe("reject");
});

test("a kept run decided from its review stays pinned when this checkout has a newer run of the finding", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/pin");
  const keepAt = (index: number, config: BuildRunsConfig) =>
    buildRun(linked, `run-${index}`, { commit: `cbuild${index}` }).then((run) =>
      keep(linked, [run], {
        config,
        now: () => new Date(Date.parse("2026-12-01T10:00:00.000Z") + index),
      }),
    );
  await keepAt(1, { keep: 10 });
  // After the merge, a newer run in this checkout sees the same finding.
  await buildRun(primary, "run-5", {
    commit: "cmain",
    completedAt: "2026-12-01T09:30:00.000Z",
  });
  const container = join(kept(primary), "run-1");
  await applyReviewAction({
    projectDirectory: primary,
    runId: "run-1",
    runDirectory: join(container, "run-1"),
    additionalReportRoots: [container],
    request: { target: { finding: "IDM-run-0001" }, action: "accept", reason },
    dependencies: { actor: noAgent, now: NOW },
  });
  expect(
    JSON.parse(
      await readFile(join(primary, ".idiom", "decisions.jsonl"), "utf8"),
    ),
  ).toMatchObject({ decision: "accept", commit: "cbuild1" });
  await keepAt(2, { keep: 1 });
  await keepAt(3, { keep: 1 });
  expect(
    (await listKeptRuns(kept(primary))).map((item) => item.runId).sort(),
  ).toEqual(["run-1", "run-3"]);
});

test("fix --from, rate and MCP evidence find a kept run by id, as report --list does", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/lookup");
  const run = await buildRun(linked, "run-kept");
  await keep(linked, [run]);
  await git(primary, "worktree", "remove", "--force", linked);
  // A container without build.json is neither listed nor found.
  await mkdir(join(kept(primary), "run-broken", "run-broken"), {
    recursive: true,
  });
  const copy = join(kept(primary), "run-kept", "run-kept");
  expect(
    (await listReportsCommand({ project: primary })).runs.map(
      (item) => item.runId,
    ),
  ).toEqual(["run-kept"]);

  const plan = await planFromRun({ project: primary, runId: "run-kept" });
  expect(plan).toMatchObject({ kind: "review", runDirectory: copy });
  expect(plan.selected.length).toBeGreaterThan(0);
  expect(plan.next).toMatchObject({ sourceRun: "run-kept" });
  expect(
    await resolveRateRun({ project: primary, cwd: primary, runId: "run-kept" }),
  ).toMatchObject({ runId: "run-kept", runDirectory: copy });

  await bookingFlow(primary);
  const store = new EvidenceStore(primary);
  // The fixture has no captures; the error names the kept copy it read.
  await expect(store.sourceRun("booking", "run-kept")).rejects.toThrow(
    `capture run has no tuple metadata: ${copy}`,
  );
  await store.rememberRun(plan.runDirectory);
  const [selected] = plan.selected;
  expect(
    (await store.lookup(selected?.finding.id ?? "")).run.runDirectory,
  ).toBe(copy);

  await expect(
    planFromRun({ project: primary, runId: "run-broken" }),
  ).rejects.toThrow("unknown run run-broken");
  await expect(
    resolveRateRun({ project: primary, cwd: primary, runId: "run-broken" }),
  ).rejects.toThrow('no run "run-broken"');
  await expect(store.sourceRun("booking", "run-broken")).rejects.toThrow(
    join(primary, ".idiom", "reports", "run-broken"),
  );
});

test("a deferred member's clash is refused from a worktree, renamed from the primary, and a group accept names each member once", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/deferred");
  const fixture = await namedRun(linked, "run-deferred", "finding-5");
  await keep(linked, [fixture.runDirectory]);
  // Only the deferred member, named in groups.json alone, clashes.
  await claimNames(primary, ["finding-5"]);
  const container = join(kept(primary), "run-deferred");
  const copy = join(container, "run-deferred");
  const other = await linkedWorktree(primary, "build/other");
  expect(
    await keptRunConflict({ projectDirectory: other, runDirectory: copy }),
  ).toEqual({ linked: true });
  await expect(review(other, "run-deferred")).rejects.toThrow(
    "cannot be decided here",
  );
  await expect(
    planFromRun({ project: other, runId: "run-deferred" }),
  ).rejects.toThrow("cannot be planned from here");

  await review(primary, "run-deferred");
  await applyReviewAction({
    projectDirectory: primary,
    runId: "run-deferred",
    runDirectory: copy,
    additionalReportRoots: [container],
    request: { target: { group: GROUP_ID }, action: "accept", reason },
    dependencies: { actor: noAgent, now: NOW },
  });
  const decided = (await decisions(primary)).map((record) => [
    record.findingId,
    record.fingerprint,
  ]);
  expect(decided).toEqual(await groupMembers(copy));
  expect(decided).toContainEqual(["finding-6", DEFERRED]);
  expect(new Set(decided.map(([id]) => id)).size).toBe(decided.length);
});

test("a failed swap while renaming a kept run puts the run back under its own name", async () => {
  const primary = await primaryCheckout();
  await claimFindingTwo(primary);
  const linked = await linkedWorktree(primary, "build/swap");
  const fixture = await namedRun(linked, "run-swap", "finding-4");
  const root = kept(primary);
  const container = join(root, "run-swap");
  const failing = async (source: string, target: string) => {
    // The staged copy's swap fails; moving the old container back works.
    if (
      target === container &&
      source.includes(`${root}/.tmp-`) &&
      !source.endsWith("-old")
    )
      throw new Error("injected rename failure");
    await rename(source, target);
  };
  const intact = async () => {
    expect((await listKeptRuns(root)).map((run) => run.runId)).toEqual([
      "run-swap",
    ]);
    expect(
      JSON.parse(
        await readFile(join(container, "run-swap", "findings.json"), "utf8"),
      ).map((item: { id: string }) => item.id),
    ).toEqual(["finding-1", "finding-2", "finding-3"]);
    expect(
      JSON.parse(await readFile(join(container, "build.json"), "utf8")).renames,
    ).toBeUndefined();
    expect(
      (await readdir(root)).filter((name) => name.startsWith(".tmp-")),
    ).toEqual([]);
    expect(await ledger(primary)).toEqual([]);
  };
  // Keeping swallows the failed rename by design; the run stays as copied.
  expect(
    await keep(linked, [fixture.runDirectory], { rename: failing }),
  ).toEqual([]);
  await intact();
  await expect(
    renameKeptCollisions({
      projectDirectory: primary,
      runId: "run-swap",
      dependencies: { rename: failing },
    }),
  ).rejects.toThrow("injected rename failure");
  await intact();
});

test("MCP idiom_decide and idiom_choose decide findings and groups only a kept run holds", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/mcp");
  const fixture = await namedRun(linked, "run-mcp", "finding-4");
  const question = await reviewFixture(directories, {
    project: linked,
    runId: "run-question",
    findings: [{ ...referenceQuestion(), id: "finding-6" }],
  });
  await keep(linked, [fixture.runDirectory, question.runDirectory]);
  await git(primary, "worktree", "remove", "--force", linked);
  const copy = join(kept(primary), "run-mcp", "run-mcp");
  const findings = JSON.parse(
    await readFile(join(copy, "findings.json"), "utf8"),
  );

  const { client, close } = await mcpClient({ project: primary });
  try {
    toolData(
      await client.callTool({
        name: "idiom_decide",
        arguments: { id: "finding-1", decision: "accept", reason },
      }),
    );
    toolData(
      await client.callTool({
        name: "idiom_decide",
        arguments: { id: GROUP_ID, decision: "accept", reason },
      }),
    );
    toolData(
      await client.callTool({
        name: "idiom_choose",
        arguments: { id: "finding-6", reference: "prototype", reason },
      }),
    );
  } finally {
    await close();
  }
  const [single, ...rest] = await decisions(primary);
  expect(single).toMatchObject({
    findingId: "finding-1",
    fingerprint: findings[0].fingerprint,
    commit: findings[0].commit,
  });
  const chosen = rest.pop();
  expect(rest.map((record) => [record.findingId, record.fingerprint])).toEqual(
    await groupMembers(copy),
  );
  expect(chosen).toMatchObject({
    findingId: "finding-6",
    fingerprint: referenceQuestion().fingerprint,
    designChoice: { reference: "prototype" },
  });
});

const ledger = async (primary: string) =>
  (
    await readFile(
      join(primary, ".idiom", "reports", "finding-renames.jsonl"),
      "utf8",
    ).catch(() => "")
  )
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));

/**
 * What merging a build brings into the primary checkout: its decision line
 * and its ticket, both naming the finding by the build's own name.
 */
const mergeBuildRecords = async (primary: string, id: string) => {
  const record = { ...finding("IDM-run-0002", "empty"), id };
  await writeFile(
    join(primary, ".idiom", "decisions.jsonl"),
    `${JSON.stringify({
      at: "2026-12-01T10:00:00.000Z",
      commit: record.commit,
      findingId: id,
      fingerprint: record.fingerprint,
      decision: "accept",
      scope: "instance",
      reason,
      actor: "human",
    })}\n`,
    { flag: "a" },
  );
  const triage = join(primary, ".autobuild", "tickets", "triage");
  await mkdir(triage, { recursive: true });
  const ticket = join(triage, "build.md");
  await writeFile(
    ticket,
    `\`\`\`idiom:finding\n${JSON.stringify(record)}\n\`\`\`\n`,
  );
  return ticket;
};

const nameOf = async (primary: string, fingerprint: string) =>
  (await loadFindingNames({ projectDirectory: primary })).registry.entries.find(
    (entry) => entry.fingerprints.includes(fingerprint),
  )?.name;

test("a kept run's renames go to the ledger, which outlives the run and maps the build's merged decision and ticket", async () => {
  const primary = await primaryCheckout();
  await claimFindingTwo(primary);
  // Committed by an earlier release: read, never written.
  const committed = join(primary, ".idiom", "finding-renames.jsonl");
  const earlier = `{"from":"finding-90","to":"finding-91","fingerprint":"old"}\n`;
  await writeFile(committed, earlier);
  const linked = await linkedWorktree(primary, "build/ledger");
  const fixture = await namedRun(linked, "run-clash", "finding-4");
  await keep(linked, [fixture.runDirectory]);
  const print = finding("IDM-run-0002").fingerprint;
  const recorded = [
    {
      from: "finding-2",
      to: "finding-4",
      fingerprint: print,
      runId: "run-clash",
    },
    {
      from: "finding-4",
      to: "finding-5",
      fingerprint: DEFERRED,
      runId: "run-clash",
    },
  ];
  expect(await ledger(primary)).toEqual(recorded);

  // Lost to a working-tree reset (or renamed by an older release): the next
  // keep restores it from the run's build.json.
  await rm(join(primary, ".idiom", "reports", "finding-renames.jsonl"));
  await keep(linked, [await buildRun(linked, "run-next")]);
  expect(await ledger(primary)).toEqual(recorded);

  await pruneKeptRuns({
    root: kept(primary),
    primaryProject: primary,
    keep: 0,
    days: 14,
    now: new Date(),
  });
  expect(await listKeptRuns(kept(primary))).toEqual([]);
  expect(await ledger(primary)).toEqual(recorded);
  expect(await readFile(committed, "utf8")).toBe(earlier);

  const ticket = await mergeBuildRecords(primary, "finding-2");
  const state = await loadFindingNames({ projectDirectory: primary });
  expect(state.ticketRenames).toEqual([
    { path: ticket, from: "finding-2", to: "finding-4", fingerprint: print },
  ]);
  expect(await nameOf(primary, print)).toBe("finding-4");
  expect(await nameOf(primary, "local-finding-2")).toBe("finding-2");

  // Every decision reader sees the merged accept on the finding it was made
  // on, not on the finding that owns its old name here.
  const [named] = await readNamedDecisionLog(primary, state);
  expect(named).toMatchObject({ findingId: "finding-4", fingerprint: print });
  const decided = await readNamedDecisionLog(primary);
  expect(
    lineageDecision({ ids: ["finding-4"], fingerprints: [print] }, decided),
  ).toMatchObject({ decision: "accept" });
  expect(
    lineageDecision(
      { ids: ["finding-2"], fingerprints: ["local-finding-2"] },
      decided,
    ),
  ).toBeUndefined();

  // The worktree that minted finding-2 still reads its decision as written.
  await persistFindingNames(
    await loadFindingNames({ projectDirectory: linked }),
  );
  await writeFile(
    join(linked, ".idiom", "decisions.jsonl"),
    await readFile(join(primary, ".idiom", "decisions.jsonl"), "utf8"),
  );
  expect(await readNamedDecisionLog(linked)).toMatchObject([
    { findingId: "finding-2", fingerprint: print },
  ]);
});

test("a late collision on a merged build's records names its fix, and that fix runs", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/late-merge");
  const fixture = await namedRun(linked, "run-late", "finding-5");
  await keep(linked, [fixture.runDirectory]);
  const print = finding("IDM-run-0002").fingerprint;
  // After the keep, the primary gives finding-2 to another finding and
  // already knows the build's as finding-9; then the build merges.
  await writeFile(
    join(primary, ".idiom", "finding-names.json"),
    `${JSON.stringify({
      version: 1,
      next: 10,
      entries: [
        { name: "finding-2", fingerprints: ["local"], legacyIds: [] },
        { name: "finding-9", fingerprints: [print], legacyIds: [] },
      ],
    })}\n`,
  );
  const ticket = await mergeBuildRecords(primary, "finding-2");
  const refusal = await loadFindingNames({ projectDirectory: primary }).catch(
    (error: unknown) => error,
  );
  expect(refusal).toBeInstanceOf(FindingNameConflict);
  expect((refusal as FindingNameConflict).fix).toBe(
    "run run-late, kept from a build, still names this finding finding-2; run idiom report --review run-late from the primary checkout to rename it, then rerun",
  );

  const out = await review(primary, "run-late");
  expect(out[0]).toBe(
    "Renamed 1 finding name(s) this checkout uses for other findings: finding-2 → finding-9",
  );
  expect(await ledger(primary)).toEqual([
    {
      from: "finding-2",
      to: "finding-9",
      fingerprint: print,
      runId: "run-late",
    },
  ]);
  expect(
    (await loadFindingNames({ projectDirectory: primary })).ticketRenames,
  ).toEqual([
    { path: ticket, from: "finding-2", to: "finding-9", fingerprint: print },
  ]);
});

/**
 * A run kept with no collision, after which the primary gives `finding-2` to
 * another finding and knows the run's as `finding-9`.
 */
const lateCollision = async (branch: string) => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, branch);
  const fixture = await namedRun(linked, "run-late", "finding-5");
  await keep(linked, [fixture.runDirectory]);
  const print = finding("IDM-run-0002").fingerprint;
  await writeFile(
    join(primary, ".idiom", "finding-names.json"),
    `${JSON.stringify({
      version: 1,
      next: 10,
      entries: [
        { name: "finding-2", fingerprints: ["local"], legacyIds: [] },
        { name: "finding-9", fingerprints: [print], legacyIds: [] },
      ],
    })}\n`,
  );
  const healed = [
    {
      from: "finding-2",
      to: "finding-9",
      fingerprint: print,
      runId: "run-late",
    },
  ];
  return { primary, linked, healed };
};

test("a late collision heals at the next keep, with no review", async () => {
  const { primary, linked, healed } = await lateCollision("build/heal");
  await keep(linked, [await buildRun(linked, "run-next")]);
  expect(await ledger(primary)).toEqual(healed);
  expect(
    (await listKeptRuns(kept(primary))).find((run) => run.runId === "run-late")
      ?.build.renames,
  ).toEqual(
    healed.map(({ from, to, fingerprint }) => ({ from, to, fingerprint })),
  );
});

test("a run an open review holds is left for its claim; a dead session's hold is not", async () => {
  const { primary, linked, healed } = await lateCollision("build/held");
  const release = await holdKeptRun({
    projectDirectory: primary,
    runId: "run-late",
  });
  await keep(linked, [await buildRun(linked, "run-next")]);
  expect(await ledger(primary)).toEqual([]);
  await release();
  const out = await review(primary, "run-late");
  expect(out[0]).toBe(
    "Renamed 1 finding name(s) this checkout uses for other findings: finding-2 → finding-9",
  );
  expect(await ledger(primary)).toEqual(healed);

  const dead = await lateCollision("build/dead-hold");
  const holds = join(kept(dead.primary), ".holds");
  await mkdir(holds, { recursive: true });
  await writeFile(join(holds, "run-late.99999999.json"), "{}\n");
  await keep(dead.linked, [await buildRun(dead.linked, "run-next")]);
  expect(await ledger(dead.primary)).toEqual(dead.healed);
  expect(await readdir(holds)).toEqual([]);
});

test("a kept run an open review holds is not pruned until the hold is gone", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/held-prune");
  await keep(linked, [await buildRun(linked, "run-a")]);
  const release = await holdKeptRun({
    projectDirectory: primary,
    runId: "run-a",
  });
  const prune = () =>
    pruneKeptRuns({
      root: kept(primary),
      primaryProject: primary,
      keep: 0,
      days: 14,
      now: new Date(),
    });
  await prune();
  expect((await listKeptRuns(kept(primary))).map((run) => run.runId)).toEqual([
    "run-a",
  ]);
  // A keep that would push it past `keep` leaves it too.
  await keep(linked, [await buildRun(linked, "run-b")], {
    config: { keep: 1 },
  });
  expect(
    (await listKeptRuns(kept(primary))).map((run) => run.runId).sort(),
  ).toEqual(["run-a", "run-b"]);
  await release();
  await prune();
  expect(await listKeptRuns(kept(primary))).toEqual([]);
});

test("a hold whose pid was reused, or whose foreign host is long gone, does not keep a run", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/stale-hold");
  const holds = join(kept(primary), ".holds");
  const at = new Date("2026-12-01T09:00:00.000Z");
  const recorded = "ps:Mon Jan  1 00:00:00 2024";
  const survives = async (
    runId: string,
    record: Record<string, unknown>,
    current: string,
    now: Date,
  ) => {
    await keep(linked, [await buildRun(linked, runId)]);
    await mkdir(holds, { recursive: true });
    await writeFile(
      join(holds, `${runId}.${process.pid}.json`),
      JSON.stringify({
        version: 1,
        pid: process.pid,
        at: at.toISOString(),
        ...record,
      }),
    );
    await pruneKeptRuns({
      root: kept(primary),
      primaryProject: primary,
      keep: 0,
      days: 3650,
      now,
      liveness: {
        host: "h",
        isAlive: () => true,
        startOf: async () => current,
      },
    });
    const left = (await listKeptRuns(kept(primary))).some(
      (run) => run.runId === runId,
    );
    if (!left) expect(await readdir(holds)).toEqual([]);
    await rm(join(kept(primary), runId), { recursive: true, force: true });
    await rm(holds, { recursive: true, force: true });
    return left;
  };
  const soon = new Date(at.getTime() + 60_000);
  const later = new Date(at.getTime() + 25 * 60 * 60 * 1000);
  // Same host: a reused pid has another start token.
  expect(
    await survives(
      "run-reused",
      { host: "h", startedAt: recorded },
      "ps:Tue Jan  2 00:00:00 2024",
      soon,
    ),
  ).toBe(false);
  expect(
    await survives(
      "run-same",
      { host: "h", startedAt: recorded },
      recorded,
      soon,
    ),
  ).toBe(true);
  // Another host: live until a day old.
  expect(await survives("run-far", { host: "other" }, recorded, soon)).toBe(
    true,
  );
  expect(await survives("run-gone", { host: "other" }, recorded, later)).toBe(
    false,
  );
});

test("MCP idiom_decide on a name a late collision renames decides it under the new name", async () => {
  const primary = await primaryCheckout();
  const linked = await linkedWorktree(primary, "build/mcp-late");
  const fixture = await namedRun(linked, "run-mcp-late", "finding-5");
  await keep(linked, [fixture.runDirectory]);
  await claimFindingTwo(primary, ["finding-5"]);
  const copy = join(kept(primary), "run-mcp-late", "run-mcp-late");
  const print = finding("IDM-run-0002").fingerprint;

  const { client, close } = await mcpClient({ project: primary });
  try {
    for (const id of ["finding-2", GROUP_ID])
      toolData(
        await client.callTool({
          name: "idiom_decide",
          arguments: { id, decision: "accept", reason },
        }),
      );
  } finally {
    await close();
  }
  const [single, ...members] = (await decisions(primary)).map((record) => [
    record.findingId,
    record.fingerprint,
  ]);
  expect(single).toEqual(["finding-6", print]);
  expect(members).toEqual(await groupMembers(copy));
  expect(members).toContainEqual(["finding-7", DEFERRED]);
  expect(await ledger(primary)).toEqual([
    {
      from: "finding-2",
      to: "finding-6",
      fingerprint: print,
      runId: "run-mcp-late",
    },
    {
      from: "finding-5",
      to: "finding-7",
      fingerprint: DEFERRED,
      runId: "run-mcp-late",
    },
  ]);
});
