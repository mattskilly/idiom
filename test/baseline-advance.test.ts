import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test } from "vitest";
import { advanceBaselines } from "../src/baseline/advance.js";
import type {
  BaseCaptureOptions,
  BaseCaptureResult,
} from "../src/baseline/base.js";
import {
  baseCachePath,
  engineIdentity,
  readBaseCache,
  writeBaseCacheRecord,
} from "../src/baseline/base-cache.js";
import { checksConfigHash } from "../src/baseline/config-hash.js";
import { gitAncestry } from "../src/baseline/resolve.js";
import type { BaselineRecord } from "../src/baseline/schema.js";
import { type GitRead, readGit } from "../src/changed/git.js";
import { run } from "../src/cli.js";
import { validateProject } from "../src/validation.js";

const exec = promisify(execFile);

let directory: string;
const git = async (...args: string[]) =>
  (await exec("git", args, { cwd: directory })).stdout.trim();
const write = async (path: string, content: string) => {
  await mkdir(dirname(join(directory, path)), { recursive: true });
  await writeFile(join(directory, path), content);
};
const commit = async (message: string) => {
  await git("add", "-A");
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    message,
  );
  return git("rev-parse", "HEAD");
};

const project = (viewports = [{ name: "wide", width: 800, height: 600 }]) =>
  JSON.stringify({
    version: 1,
    app: { name: "Advance fixture", framework: "nextjs" },
    server: {
      build: "node -e 0",
      start: "node -e 0",
      port: 4999,
      readyUrl: "http://127.0.0.1:4999/ready",
      env: {},
    },
    viewports,
    colorSchemes: ["light"],
    checks: { probe: { enabled: false } },
    capture: { settleMs: 0 },
    design: {},
    model: { provider: "anthropic", model: "unused" },
  });
const flow = (states = ["s0", "s1"], viewports?: string[]) =>
  JSON.stringify({
    id: "site",
    title: "Site",
    setup: [],
    intent: [],
    ...(viewports === undefined ? {} : { viewports }),
    states: states.map((id) => ({
      id,
      description: id,
      url: `/${id}`,
      expect: {},
    })),
  });

let configHash: string;
let cachePath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "idiom-advance-"));
  await git("init", "--quiet", "--initial-branch=main");
  await write(".gitignore", ".idiom/reports/\n.idiom/cache/\n");
  await write(".idiom/project.json", project());
  await write(".idiom/flows/site.json", flow());
  await write("app/page.tsx", "export default 1;\n");
  await commit("initial");
  const validated = await validateProject({ project: directory });
  configHash = checksConfigHash(validated.project.checks);
  cachePath = await baseCachePath(directory, "site");
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

type CaptureCall = BaseCaptureOptions;
/** Records every call; captures each scoped tuple with no finding. */
function fakeCapture(
  options: { failed?: string[]; gate?: Promise<void>; throws?: string } = {},
) {
  const calls: CaptureCall[] = [];
  const capture = async (
    call: BaseCaptureOptions,
  ): Promise<BaseCaptureResult> => {
    calls.push(call);
    await options.gate;
    if (options.throws) throw new Error(options.throws);
    const states = call.scope.states?.split(",") ?? [];
    const viewports = call.scope.viewports?.split(",") ?? [];
    const tuples = states.flatMap((state) =>
      viewports
        .filter((viewport) => !options.failed?.includes(`${state}/${viewport}`))
        .map((viewport) => ({
          state,
          viewport,
          findings: [],
          receiptEvidence: (state === "s0" ? "a" : "b").repeat(64),
        })),
    );
    return {
      record: {
        commit: call.base,
        recordedAt: new Date().toISOString(),
        idiomVersion: "test",
        configHash,
        tuples,
      },
      failedTupleKeys: options.failed ?? [],
      ms: 1,
    };
  };
  return { calls, capture };
}

const advance = (
  capture: ReturnType<typeof fakeCapture>["capture"],
  extra: Partial<Parameters<typeof advanceBaselines>[0]> = {},
) =>
  advanceBaselines({
    project: directory,
    target: "main",
    ...extra,
    dependencies: {
      capture,
      lock: { pollMs: 5 },
      ...extra.dependencies,
    },
  });

const cacheCommits = async () =>
  (await readBaseCache(cachePath, "site")).map((record) => record.commit);

test("a failed or partial capture writes nothing and keeps the previous baseline", async () => {
  const first = await advance(fakeCapture().capture);
  expect(first.flows[0]?.status).toBe("advanced");
  expect(
    (await readBaseCache(cachePath, "site"))[0]?.tuples.map(
      (t) => t.receiptEvidence,
    ),
  ).toEqual(["a".repeat(64), "b".repeat(64)]);
  const previous = first.commit;
  await write("app/page.tsx", "export default 2;\n");
  const next = await commit("ui change");
  const before = await readFile(cachePath, "utf8");

  const partial = fakeCapture({ failed: ["s1/wide"] });
  const result = await advance(partial.capture);
  expect(result.commit).toBe(next);
  expect(result.flows[0]).toMatchObject({
    flow: "site",
    status: "failed",
    failedTuples: ["s1/wide"],
    previous,
  });
  expect(await readFile(cachePath, "utf8")).toBe(before);

  const thrown = await advance(
    fakeCapture({ throws: "server never ready" }).capture,
  );
  expect(thrown.flows[0]).toMatchObject({
    status: "failed",
    previous,
  });
  expect(thrown.flows[0]?.reason).toContain("server never ready");
  expect(await readFile(cachePath, "utf8")).toBe(before);
});

test("the CLI exits 2 and says so on stderr when a capture fails", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const status = await run(
    [
      "node",
      "idiom",
      "--project",
      directory,
      "baseline",
      "advance",
      "--target",
      "main",
    ],
    {
      stdout: (value) => out.push(value),
      stderr: (value) => err.push(value),
      baselineAdvance: {
        capture: fakeCapture({ failed: ["s1/wide"] }).capture,
        lock: { pollMs: 5 },
      },
    },
  );
  expect(status).toBe(2);
  expect(err.join("")).toContain("baseline advance failed for site at");
  expect(err.join("")).toContain("the previous baseline is unchanged");
  expect(out.join("")).toMatch(
    /FAILED site at [0-9a-f]{12}: 1 tuple\(s\) failed: s1\/wide; no baseline recorded yet/,
  );
  await expect(readFile(cachePath, "utf8")).rejects.toThrow();
});

/** An `advance.lock` held by this live process, with or without a claim. */
async function heldLock(claim?: Record<string, unknown>) {
  const path = join(dirname(cachePath), "advance.lock");
  const text = JSON.stringify({
    token: "holder",
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
    description: "target main",
    ...(claim === undefined
      ? {}
      : {
          data: {
            advance: {
              engine: engineIdentity(),
              configHash,
              flows: ["site"],
              ...claim,
            },
          },
        }),
  });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return { path, text };
}

/** Commits A (the first) and its descendant B, on main. */
async function twoCommits() {
  const a = await git("rev-parse", "HEAD");
  await write("app/page.tsx", "export default 2;\n");
  return { a, b: await commit("b") };
}

/** An advance at `target` holding the lock, stopped inside its capture. */
async function holdingAdvance(target: string) {
  let release: () => void = () => undefined;
  const slow = fakeCapture({
    gate: new Promise<void>((done) => {
      release = done;
    }),
  });
  const result = advance(slow.capture, { target });
  while (slow.calls.length === 0)
    await new Promise((done) => setTimeout(done, 5));
  return { result, release: () => release() };
}

test("a waiter the holder covers exits at once, capturing nothing", async () => {
  const { a, b } = await twoCommits();
  const lock = await heldLock({ commit: b });
  for (const target of [b, a]) {
    const spy = fakeCapture();
    const result = await advance(spy.capture, { target });
    expect(result.commit).toBe(target);
    expect(result.flows).toEqual([
      {
        flow: "site",
        status: "covered",
        coveredBy: b,
        reason: `another baseline advance is covering ${b.slice(0, 12)} (pid ${process.pid})`,
      },
    ]);
    expect(spy.calls).toHaveLength(0);
  }
  expect(await readFile(lock.path, "utf8")).toBe(lock.text);
  await expect(readFile(cachePath)).rejects.toThrow();
});

test("a waiter the holder does not cover waits as before", async () => {
  const { a, b } = await twoCommits();
  const cases: [string, Record<string, unknown> | undefined, boolean?][] = [
    ["an older version's lock", undefined],
    ["an older commit", { commit: a }],
    ["another engine", { commit: b, engine: "other" }],
    ["another checks configuration", { commit: b, configHash: "other" }],
    ["a flow it leaves out", { commit: b, flows: ["other"] }],
    ["--commit-file", { commit: b }, true],
  ];
  for (const [name, claim, commitFile] of cases) {
    await heldLock(claim);
    const spy = fakeCapture();
    await expect(
      advance(spy.capture, {
        commitFile,
        dependencies: {
          capture: spy.capture,
          lock: { pollMs: 5, waitMs: 20 },
        },
      }),
      name,
    ).rejects.toThrow(/another baseline advance holds .*; waited 20 ms/);
    expect(spy.calls, name).toHaveLength(0);
  }
});

test("a long wait asks git about each holder once", async () => {
  const { a } = await twoCommits();
  await heldLock({ commit: a });
  let asked = 0;
  await expect(
    advance(fakeCapture().capture, {
      dependencies: {
        lock: { pollMs: 1, waitMs: 50 },
        ancestry: {
          ...gitAncestry,
          isAncestor: async () => {
            asked += 1;
            return false;
          },
        },
      },
    }),
  ).rejects.toThrow("holds");
  expect(asked).toBe(1);
});

test("an uncovered waiter waits for the holder, then advances", async () => {
  const { a, b } = await twoCommits();
  const holder = await holdingAdvance(a);
  const quick = fakeCapture();
  const waiter = advance(quick.capture, { target: b });
  await new Promise((done) => setTimeout(done, 60));
  expect(quick.calls).toHaveLength(0);
  holder.release();
  expect((await holder.result).flows[0]?.status).toBe("advanced");
  expect((await waiter).flows[0]?.status).toBe("advanced");
  expect(quick.calls).toHaveLength(1);
  expect(await cacheCommits()).toEqual([b, a]);
});

test("a running advance covers an older target, which never overwrites it later", async () => {
  const { a, b } = await twoCommits();
  const holder = await holdingAdvance(b);
  const quick = fakeCapture();
  expect((await advance(quick.capture, { target: a })).flows[0]).toMatchObject({
    status: "covered",
    coveredBy: b,
  });
  holder.release();
  expect((await holder.result).flows[0]?.status).toBe("advanced");
  expect((await advance(quick.capture, { target: a })).flows[0]).toMatchObject({
    status: "superseded",
    supersededBy: b,
  });
  expect(quick.calls).toHaveLength(0);
  expect(await cacheCommits()).toEqual([b]);
});

test("an advance that waited takes the target as it is now, and claims that", async () => {
  const a = await git("rev-parse", "HEAD");
  // An older version's lock: never covering.
  const lock = await heldLock();
  let claimed: unknown;
  const fake = fakeCapture();
  let polled = false;
  const result = advance(fake.capture, {
    dependencies: {
      capture: async (call) => {
        claimed = JSON.parse(await readFile(lock.path, "utf8")).data.advance
          .commit;
        return fake.capture(call);
      },
      lock: {
        sleep: async () => {
          if (polled) return;
          polled = true;
          await twoCommits();
          await rm(lock.path);
        },
      },
    },
  });
  const { commit: advanced } = await result;
  const b = await git("rev-parse", "HEAD");
  expect(b).not.toBe(a);
  expect(advanced).toBe(b);
  expect(claimed).toBe(b);
  expect(await cacheCommits()).toEqual([b]);
});

test("a fetch that loses a race is retried; one that keeps failing is reported", async () => {
  const fetching = (failures: number) => {
    let attempts = 0;
    return {
      attempts: () => attempts,
      git: async (cwd: string, args: string[]) => {
        if (args[0] === "remote") return "origin\n";
        if (args[0] !== "fetch") return readGit(cwd, args);
        attempts += 1;
        if (attempts <= failures) throw new Error("cannot lock ref");
        return "";
      },
    };
  };
  await git("update-ref", "refs/remotes/origin/main", "HEAD");
  const run = (git: GitRead) =>
    advance(fakeCapture().capture, {
      target: "origin/main",
      fetch: true,
      dependencies: { capture: fakeCapture().capture, git },
    });
  const raced = fetching(1);
  expect((await run(raced.git)).fetched).toBe("fetched origin/main");
  expect(raced.attempts()).toBe(2);
  await expect(run(fetching(Infinity).git)).rejects.toThrow(
    "could not fetch origin/main: cannot lock ref",
  );
});

test("the CLI prints one line for a covered advance and exits 0", async () => {
  await write(
    ".idiom/flows/extra.json",
    flow().replace('"id":"site"', '"id":"extra"'),
  );
  const head = await commit("extra flow");
  await heldLock({ commit: head, flows: ["extra", "site"] });
  const cli = async (...flags: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const status = await run(
      [
        "node",
        "idiom",
        "--project",
        directory,
        "baseline",
        "advance",
        "--target",
        "main",
        ...flags,
      ],
      {
        stdout: (value) => out.push(value),
        stderr: (value) => err.push(value),
        baselineAdvance: { capture: fakeCapture().capture },
      },
    );
    return { status, out: out.join(""), err: err.join("") };
  };
  const text = await cli();
  expect(text).toMatchObject({ status: 0, err: "" });
  expect(text.out.trim()).toBe(
    `covered extra, site: another baseline advance is covering ${head.slice(0, 12)} (pid ${process.pid})`,
  );
  const json = await cli("--json");
  expect(json.status).toBe(0);
  expect(JSON.parse(json.out).flows[0].status).toBe("covered");
});

test("in order, each advance is recorded, newest first", async () => {
  const a = await git("rev-parse", "HEAD");
  await write("app/page.tsx", "export default 2;\n");
  const b = await commit("b");
  expect(
    (await advance(fakeCapture().capture, { target: a })).flows[0]?.status,
  ).toBe("advanced");
  expect(
    (await advance(fakeCapture().capture, { target: b })).flows[0]?.status,
  ).toBe("advanced");
  expect(await cacheCommits()).toEqual([b, a]);
});

test("a stored record that already speaks for the target is current: no capture", async () => {
  await advance(fakeCapture().capture);
  const again = fakeCapture();
  expect((await advance(again.capture)).flows[0]?.status).toBe("current");
  expect(again.calls).toHaveLength(0);
  // A non-UI commit leaves the previous capture current under the gate's rule.
  await write("docs/x.md", "notes\n");
  const c = await commit("docs only");
  const docs = fakeCapture();
  const result = await advance(docs.capture);
  expect(result.commit).toBe(c);
  expect(result.flows[0]?.status).toBe("current");
  expect(docs.calls).toHaveLength(0);
});

test("a flow that is not on the target yet is absent, not a failure", async () => {
  await write(
    ".idiom/flows/extra.json",
    flow().replace('"id":"site"', '"id":"extra"'),
  );
  const result = await advance(fakeCapture().capture);
  expect(result.flows.find((entry) => entry.flow === "extra")).toMatchObject({
    status: "absent",
    reason: "not on main yet",
  });
  expect(result.flows.find((entry) => entry.flow === "site")?.status).toBe(
    "advanced",
  );
});

test("a branch ahead of the target captures only what the target declares", async () => {
  // As in a finalize step: the working tree adds a state and a viewport.
  await write(
    ".idiom/project.json",
    project([
      { name: "wide", width: 800, height: 600 },
      { name: "narrow", width: 375, height: 700 },
    ]),
  );
  await write(".idiom/flows/site.json", flow(["s0", "s1", "s2"]));
  const spy = fakeCapture();
  const first = await advance(spy.capture);
  expect(first.flows[0]?.status).toBe("advanced");
  expect(spy.calls).toHaveLength(1);
  expect(spy.calls[0]?.scope.states?.split(",").sort()).toEqual(["s0", "s1"]);
  expect(spy.calls[0]?.scope.viewports).toBe("wide");
  const [stored] = await readBaseCache(cachePath, "site");
  expect(stored?.tuples.map((tuple) => tuple.state).sort()).toEqual([
    "s0",
    "s1",
  ]);
  const second = fakeCapture();
  expect((await advance(second.capture)).flows[0]?.status).toBe("current");
  expect(second.calls).toHaveLength(0);
});

test("a broken target configuration fails loudly, naming the file", async () => {
  await write(".idiom/project.json", "{ not json");
  await commit("broken");
  // The working tree is repaired; the target is still broken.
  await write(".idiom/project.json", project());
  const result = await advance(fakeCapture().capture);
  expect(result.flows[0]?.status).toBe("failed");
  expect(result.flows[0]?.reason).toContain(".idiom/project.json at main");
});

test("--commit-file with cache-only coverage writes the file without a capture", async () => {
  await advance(fakeCapture().capture);
  const spy = fakeCapture();
  const result = await advance(spy.capture, { commitFile: true });
  expect(result.flows[0]).toMatchObject({
    status: "advanced",
    reason: "from the base cache",
    capturedTuples: 0,
  });
  expect(spy.calls).toHaveLength(0);
  const file = JSON.parse(
    await readFile(join(directory, ".idiom/baselines/site.json"), "utf8"),
  );
  expect(file.records[0].commit).toBe(result.commit);
});

test("concurrent base-cache writes for different commits both survive", async () => {
  const record = (digit: string): BaselineRecord => ({
    commit: digit.repeat(40),
    recordedAt: new Date().toISOString(),
    idiomVersion: "test",
    configHash,
    tuples: [{ state: "s0", viewport: "wide", findings: [] }],
  });
  await Promise.all(
    ["a", "b", "c", "d"].map((digit) =>
      writeBaseCacheRecord(cachePath, "site", record(digit)),
    ),
  );
  expect((await cacheCommits()).sort()).toEqual(
    ["a", "b", "c", "d"].map((digit) => digit.repeat(40)),
  );
});
