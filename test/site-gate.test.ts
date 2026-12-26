import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
// @ts-expect-error The site gate is a dependency-free Node module.
import * as siteGate from "../scripts/site-gate.mjs";

const cli = "/x/dist/cli.js";

async function trackedProject() {
  const root = await mkdtemp(join(tmpdir(), "site-gate-dirty-"));
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git(["init", "--quiet"]);
  await mkdir(join(root, ".idiom"));
  const decisions = join(root, ".idiom/decisions.jsonl");
  const registry = join(root, ".idiom/finding-names.json");
  const original = '{"reason":"committed decision"}\n';
  await writeFile(decisions, original);
  await writeFile(registry, "{}\n");
  git(["add", ".idiom"]);
  git([
    "-c",
    "user.name=Site gate test",
    "-c",
    "user.email=site-gate@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "Initial registry and decisions",
  ]);
  return { root, git, decisions, registry, original };
}

type Outcome = number | { status: number; reason?: string };

// A temp repo's git, for the reads a real-git test needs.
const readIn = (root: string) => async (args: string[]) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();

function harness(statuses: Outcome[], restoreStatus = 0) {
  const cleanup = vi.fn(async () => {});
  const calls: { command: string; args: string[] }[] = [];
  const lines: string[] = [];
  const queue = [...statuses];
  const run = vi.fn(async (command: string, args: string[]) => {
    calls.push({ command, args });
    if (command === "git")
      return { status: args[0] === "checkout" ? restoreStatus : 0 };
    const next = queue.shift() ?? 0;
    return typeof next === "number" ? { status: next } : next;
  });
  const record = vi.fn(async (_line: string) => {});
  return {
    cleanup,
    calls,
    lines,
    gateCalls: () => calls.filter((call) => call.command !== "git"),
    restoreCalls: () => calls.filter((call) => call.args[0] === "checkout"),
    record,
    options: {
      build: async () => ({ cli, cleanup }),
      run,
      log: (line: string) => lines.push(line),
      read: async (args: string[]) =>
        args.includes("--abbrev-ref") ? "ab/test" : "abc1234",
      record,
    },
  };
}

const {
  appendFailure,
  reasonFromStderr,
  runSiteAdvance,
  runSiteGate,
  spawnStatus,
} = siteGate;

describe("site gate", () => {
  test.each([
    [[0], 0, 1],
    [[1], 1, 1],
    [[2], 2, 1],
    [[3, 0], 0, 2],
    [[3, 1], 1, 2],
    [[3, 2], 2, 2],
  ])(
    "statuses %j end in %i after %i gate runs",
    async (statuses, final, runs) => {
      const gate = harness(statuses);
      expect(await runSiteGate(gate.options)).toBe(final);
      expect(gate.gateCalls()).toHaveLength(runs);
      expect(gate.cleanup).toHaveBeenCalledOnce();
      expect(gate.restoreCalls()).toEqual([
        {
          command: "git",
          args: ["checkout", "--", ".idiom/finding-names.json"],
        },
      ]);
    },
  );

  test("runs the shipped recipe with this checkout's CLI", async () => {
    const gate = harness([0]);
    await runSiteGate(gate.options);
    expect(gate.gateCalls()[0]).toEqual({
      command: process.execPath,
      args: [cli, "check", "--gate", "--fail-on", "major"],
    });
  });

  test("passes with a warning when the retry defers too", async () => {
    const gate = harness([3, 3]);
    expect(await runSiteGate(gate.options)).toBe(0);
    expect(gate.gateCalls()).toHaveLength(2);
    expect(gate.lines.join("\n")).toMatch(/retrying once/);
    expect(gate.lines.join("\n")).toMatch(
      /^warning: idiom-check deferred twice/m,
    );
  });

  test("a CLI build failure is a setup failure with no gate run", async () => {
    const gate = harness([0]);
    const status = await runSiteGate({
      ...gate.options,
      build: async () => {
        throw new Error("tsup failed");
      },
    });
    expect(status).toBe(2);
    expect(gate.gateCalls()).toEqual([]);
    expect(gate.restoreCalls()).toEqual([]);
    expect(gate.lines.join("\n")).toMatch(/could not build the CLI/);
  });

  test("a failed restore turns a pass into a failure", async () => {
    const gate = harness([0], 1);
    expect(await runSiteGate(gate.options)).toBe(1);
    expect(gate.lines.join("\n")).toMatch(/could not restore/);
  });

  test("a failed restore keeps a failing status as it is", async () => {
    const gate = harness([1], 1);
    expect(await runSiteGate(gate.options)).toBe(1);
  });

  test("a failed preflight Git command refuses before building or restoring", async () => {
    const gate = harness([0]);
    const build = vi.fn(gate.options.build);
    expect(
      await runSiteGate({
        ...gate.options,
        build,
        run: async () => ({ status: 128 }),
      }),
    ).toBe(2);
    expect(build).not.toHaveBeenCalled();
    expect(gate.lines.join("\n")).toMatch(/could not check/);
    expect(gate.cleanup).not.toHaveBeenCalled();
  });

  test.each(["unstaged", "staged", "index differs but worktree matches HEAD"])(
    "preserves pre-existing %s decisions and refuses before building",
    async (state) => {
      const { root, git, decisions, original } = await trackedProject();
      try {
        const edited = '{"reason":"new decision must survive"}\n';
        await writeFile(decisions, edited);
        if (state !== "unstaged") git(["add", ".idiom/decisions.jsonl"]);
        if (state === "index differs but worktree matches HEAD")
          await writeFile(decisions, original);
        const before = await readFile(decisions, "utf8");
        const indexBefore = git(["show", ":.idiom/decisions.jsonl"]);
        const statusBefore = git(["status", "--porcelain"]);
        const build = vi.fn();
        const log = vi.fn();
        const run = vi.fn(async (command: string, args: string[]) => ({
          status: spawnSync(command, args, { cwd: root }).status,
        }));

        const record = vi.fn();
        expect(
          await runSiteGate({ build, run, log, read: readIn(root), record }),
        ).toBe(2);
        expect(build).not.toHaveBeenCalled();
        expect(run.mock.calls.every(([command]) => command === "git")).toBe(
          true,
        );
        expect(run.mock.calls.some(([, args]) => args[0] === "checkout")).toBe(
          false,
        );
        expect(log).toHaveBeenCalledWith(
          expect.stringContaining("commit or stash"),
        );
        expect(await readFile(decisions, "utf8")).toBe(before);
        expect(git(["show", ":.idiom/decisions.jsonl"])).toBe(indexBefore);
        expect(git(["status", "--porcelain"])).toBe(statusBefore);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  test("a clean run restores its registry without reverting other edits made during the run", async () => {
    const { root, git, decisions, registry } = await trackedProject();
    const gate = harness([0]);
    try {
      const edited = '{"reason":"decision recorded while the gate runs"}\n';
      const run = async (command: string, args: string[]) => {
        if (command === process.execPath) {
          await writeFile(registry, '{"newFinding":"finding-1"}\n');
          await writeFile(decisions, edited);
          return { status: 0 };
        }
        return { status: spawnSync(command, args, { cwd: root }).status };
      };
      expect(
        await runSiteGate({ ...gate.options, run, read: readIn(root) }),
      ).toBe(0);
      expect(gate.cleanup).toHaveBeenCalledOnce();
      expect(await readFile(registry, "utf8")).toBe("{}\n");
      expect(await readFile(decisions, "utf8")).toBe(edited);
      expect(git(["diff", "--name-only"])).toBe(".idiom/decisions.jsonl\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("idiom-advance", () => {
  const advance = (statuses: number[], build?: () => Promise<unknown>) => {
    const h = harness(statuses);
    return {
      ...h,
      result: runSiteAdvance({
        ...h.options,
        ...(build === undefined ? {} : { build }),
      }),
    };
  };

  test("advances the main tip, then this build's head, with this checkout's CLI", async () => {
    const h = advance([0, 0]);
    expect(await h.result).toBe(0);
    expect(h.gateCalls()).toEqual([
      {
        command: process.execPath,
        args: [cli, "baseline", "advance", "--fetch"],
      },
      {
        command: process.execPath,
        args: [cli, "baseline", "advance", "--target", "HEAD"],
      },
    ]);
    expect(h.cleanup).toHaveBeenCalledOnce();
  });

  test("still advances the head when the main tip fails, and reports the first failure", async () => {
    const h = advance([1, 2]);
    expect(await h.result).toBe(1);
    expect(h.gateCalls()).toHaveLength(2);
    expect(h.cleanup).toHaveBeenCalledOnce();
  });

  test("reports a head failure after a main-tip success", async () => {
    expect(await advance([0, 2]).result).toBe(2);
  });

  test("a CLI build failure runs nothing", async () => {
    const h = advance([], async () => {
      throw new Error("tsup exited with 1");
    });
    expect(await h.result).toBe(2);
    expect(h.gateCalls()).toEqual([]);
    expect(h.restoreCalls()).toEqual([]);
    expect(h.lines.join("\n")).toContain("could not build the CLI");
  });

  test("restores the finding-name registry once, after both advances", async () => {
    const h = advance([0, 0]);
    expect(await h.result).toBe(0);
    expect(h.restoreCalls()).toEqual([
      { command: "git", args: ["checkout", "--", ".idiom/finding-names.json"] },
    ]);
    expect(h.calls.at(-1)?.args[0]).toBe("checkout");
  });

  test("a failed restore fails an otherwise passing advance", async () => {
    const h = harness([0, 0], 1);
    expect(await runSiteAdvance(h.options)).toBe(1);
    expect(h.lines.join("\n")).toContain(
      "idiom-advance: could not restore tracked .idiom/finding-names.json",
    );
  });

  test("leaves the worktree clean after the CLI rewrites the registry", async () => {
    const { root, git, registry } = await trackedProject();
    const h = harness([0, 0]);
    try {
      const run = async (command: string, args: string[]) => {
        if (command === process.execPath) {
          await writeFile(registry, '{"newFinding":"finding-1"}\n');
          return { status: 0 };
        }
        return { status: spawnSync(command, args, { cwd: root }).status };
      };
      expect(
        await runSiteAdvance({ ...h.options, run, read: readIn(root) }),
      ).toBe(0);
      expect(await readFile(registry, "utf8")).toBe("{}\n");
      expect(git(["status", "--porcelain"])).toBe("");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("refuses pre-existing tracked .idiom edits before building", async () => {
    const { root, git, decisions } = await trackedProject();
    try {
      const edited = '{"reason":"new decision must survive"}\n';
      await writeFile(decisions, edited);
      const build = vi.fn();
      const log = vi.fn();
      const run = vi.fn(async (command: string, args: string[]) => ({
        status: spawnSync(command, args, { cwd: root }).status,
      }));
      const record = vi.fn();
      expect(
        await runSiteAdvance({ build, run, log, read: readIn(root), record }),
      ).toBe(2);
      expect(build).not.toHaveBeenCalled();
      expect(run.mock.calls.some(([, args]) => args[0] === "checkout")).toBe(
        false,
      );
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(/^idiom-advance: .*commit or stash/),
      );
      expect(await readFile(decisions, "utf8")).toBe(edited);
      expect(git(["diff", "--name-only"])).toBe(".idiom/decisions.jsonl\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("site-gate failure reasons", () => {
  const last = (lines: string[]) => lines.at(-1) ?? "";

  test("reasonFromStderr picks the CLI headline over trailing notices and Fix lines", () => {
    expect(
      reasonFromStderr(
        "Probe 1/4\nidiom: baseline advance failed: 1 tuple(s) failed\nnotice: cache kept\nFix: rerun on an idle host\n",
      ),
    ).toBe("idiom: baseline advance failed: 1 tuple(s) failed");
    expect(reasonFromStderr("progress\nsomething broke\nFix: do x")).toBe(
      "something broke",
    );
    expect(reasonFromStderr("")).toBeUndefined();
    expect(reasonFromStderr(`idiom: ${"x".repeat(500)}`)?.length).toBe(300);
  });

  const failed = /^idiom-check: failed \(exit (\d+)\): /;
  test.each<[string, Outcome[], number, number, string]>([
    [
      "CLI 1",
      [{ status: 1, reason: "idiom: 2 major" }],
      0,
      1,
      "found findings at or above major, or the check failed: idiom: 2 major",
    ],
    [
      "CLI 2",
      [{ status: 2, reason: "idiom: no server" }],
      0,
      2,
      "the gate could not run: idiom: no server",
    ],
    ["deferred then 1", [3, 1], 0, 1, "found findings at or above major"],
    [
      "deferred then 2",
      [3, { status: 2, reason: "Error: boom" }],
      0,
      2,
      "the gate could not run: Error: boom",
    ],
    ["unexpected code", [4], 0, 4, "idiom check --gate exited 4"],
    [
      "restore fails after a pass",
      [0],
      1,
      1,
      "could not restore tracked .idiom/finding-names.json",
    ],
    [
      "restore fails after a failure",
      [{ status: 2, reason: "idiom: x" }],
      1,
      2,
      "the gate could not run: idiom: x; also could not restore",
    ],
  ])(
    "gate %s ends with one reason line",
    async (_name, statuses, restore, code, reason) => {
      const gate = harness(statuses, restore);
      expect(await runSiteGate(gate.options)).toBe(code);
      expect(last(gate.lines)).toMatch(failed);
      expect(last(gate.lines)).toContain(`(exit ${code}): `);
      expect(last(gate.lines)).toContain(reason);
      expect(gate.record).toHaveBeenCalledOnce();
      const line = String(gate.record.mock.lastCall?.[0]);
      expect(line).toContain(`idiom-check ab/test abc1234 exit ${code}: `);
      expect(line).toContain(reason);
    },
  );

  test("gate setup failures end with one reason line", async () => {
    const built = harness([0]);
    expect(
      await runSiteGate({
        ...built.options,
        build: async () => {
          throw new Error("tsup failed");
        },
      }),
    ).toBe(2);
    expect(last(built.lines)).toBe(
      "idiom-check: failed (exit 2): could not build the CLI (tsup failed)",
    );
    const git = harness([0]);
    expect(
      await runSiteGate({ ...git.options, run: async () => ({ status: 128 }) }),
    ).toBe(2);
    expect(last(git.lines)).toBe(
      "idiom-check: failed (exit 2): could not check tracked .idiom/ changes",
    );
    expect(built.record).toHaveBeenCalledOnce();
    expect(git.record).toHaveBeenCalledOnce();
  });

  test.each([[[0]], [[3, 0]], [[3, 3]]])(
    "gate %j passes with no reason line and no log",
    async (statuses) => {
      const gate = harness(statuses);
      expect(await runSiteGate(gate.options)).toBe(0);
      expect(gate.lines.join("\n")).not.toMatch(/failed \(exit/);
      expect(gate.record).not.toHaveBeenCalled();
    },
  );

  // What the CLI returns for `covered`, as for every other success.
  test("an advance whose runs exit 0 logs nothing", async () => {
    const h = harness([0, 0]);
    expect(await runSiteAdvance(h.options)).toBe(0);
    expect(h.lines.join("\n")).not.toMatch(/failed \(exit/);
    expect(h.record).not.toHaveBeenCalled();
  });

  test("advance names both failed runs, main tip first", async () => {
    const h = harness([
      { status: 1, reason: "idiom: fetch failed" },
      { status: 2, reason: "idiom: 1 tuple(s) failed: rules/desktop/light" },
    ]);
    expect(await runSiteAdvance(h.options)).toBe(1);
    expect(last(h.lines)).toBe(
      "idiom-advance: failed (exit 1): idiom baseline advance --fetch failed (exit 1): idiom: fetch failed; idiom baseline advance --target HEAD failed (exit 2): idiom: 1 tuple(s) failed: rules/desktop/light",
    );
    expect(h.record).toHaveBeenCalledOnce();
  });

  test("advance quotes the CLI reason for a head-only failure", async () => {
    const h = harness([
      0,
      { status: 2, reason: "idiom: 1 tuple(s) failed: rules/desktop/light" },
    ]);
    expect(await runSiteAdvance(h.options)).toBe(2);
    expect(last(h.lines)).toBe(
      "idiom-advance: failed (exit 2): idiom baseline advance --target HEAD failed (exit 2): idiom: 1 tuple(s) failed: rules/desktop/light",
    );
  });

  test("advance setup, child and restore failures end with one reason line", async () => {
    const built = harness([]);
    expect(
      await runSiteAdvance({
        ...built.options,
        build: async () => {
          throw new Error("tsup exited with 1");
        },
      }),
    ).toBe(2);
    expect(last(built.lines)).toBe(
      "idiom-advance: failed (exit 2): could not build the CLI (tsup exited with 1)",
    );

    const git = harness([]);
    expect(
      await runSiteAdvance({
        ...git.options,
        run: async () => ({ status: 128 }),
      }),
    ).toBe(2);
    expect(last(git.lines)).toBe(
      "idiom-advance: failed (exit 2): could not check tracked .idiom/ changes",
    );

    const threw = harness([]);
    const run = async (command: string) => {
      if (command === "git") return { status: 0 };
      throw new Error("spawn EAGAIN");
    };
    expect(await runSiteAdvance({ ...threw.options, run })).toBe(1);
    expect(last(threw.lines)).toBe(
      "idiom-advance: failed (exit 1): could not run idiom baseline advance --fetch (spawn EAGAIN); could not run idiom baseline advance --target HEAD (spawn EAGAIN)",
    );

    const restore = harness([0, 0], 1);
    expect(await runSiteAdvance(restore.options)).toBe(1);
    expect(last(restore.lines)).toBe(
      "idiom-advance: failed (exit 1): could not restore tracked .idiom/finding-names.json",
    );

    const pass = harness([0, 0]);
    expect(await runSiteAdvance(pass.options)).toBe(0);
    expect(pass.record).not.toHaveBeenCalled();
    expect(pass.lines.join("\n")).not.toMatch(/failed \(exit/);
  });

  test.each([
    ["gate", runSiteGate, "the gate"],
    ["advance", runSiteAdvance, "the advance"],
  ] as const)(
    "the %s refusal names every changed tracked .idiom file",
    async (_name, runner, what) => {
      const { root, git, decisions, registry } = await trackedProject();
      try {
        await writeFile(decisions, '{"reason":"unstaged"}\n');
        await writeFile(registry, '{"staged":true}\n');
        git(["add", ".idiom/finding-names.json"]);
        const build = vi.fn();
        const record = vi.fn();
        const lines: string[] = [];
        const run = vi.fn(async (command: string, args: string[]) => ({
          status: spawnSync(command, args, { cwd: root }).status,
        }));
        expect(
          await runner({
            build,
            run,
            log: (line: string) => lines.push(line),
            read: readIn(root),
            record,
          }),
        ).toBe(2);
        expect(build).not.toHaveBeenCalled();
        expect(run.mock.calls.some(([, args]) => args[0] === "checkout")).toBe(
          false,
        );
        const reason = `tracked .idiom/ files have uncommitted changes: .idiom/decisions.jsonl, .idiom/finding-names.json; commit or stash them before running ${what}`;
        expect(lines.at(-1)).toContain(`failed (exit 2): ${reason}`);
        expect(String(record.mock.lastCall?.[0])).toContain(reason);
        expect(await readFile(decisions, "utf8")).toBe(
          '{"reason":"unstaged"}\n',
        );
        expect(git(["diff", "--cached", "--name-only"])).toBe(
          ".idiom/finding-names.json\n",
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  test("the failure log lands under the git common dir; an unusable one changes nothing", async () => {
    const { root } = await trackedProject();
    try {
      const read = readIn(root);
      const common = await read(["rev-parse", "--absolute-git-dir"]);
      const h = harness([{ status: 2, reason: "idiom: no server" }]);
      const options = {
        ...h.options,
        read: async (args: string[]) =>
          args.includes("--git-common-dir") ? common : read(args),
        record: (line: string) => appendFailure(line, options.read),
      };
      expect(await runSiteGate(options)).toBe(2);
      const log = (
        await readFile(join(common, "idiom/site-gate/failures.log"), "utf8")
      ).split("\n");
      expect(log).toHaveLength(2);
      expect(log[0]).toMatch(
        /^\S+ idiom-check \S+ [0-9a-f]+ exit 2: the gate could not run: idiom: no server$/,
      );
      expect(log[1]).toBe("");

      for (const dir of ["", join(common, "HEAD")]) {
        const broken = harness([1]);
        const readBroken = async () => dir;
        expect(
          await runSiteGate({
            ...broken.options,
            read: readBroken,
            record: (line: string) => appendFailure(line, readBroken),
          }),
        ).toBe(1);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("spawnStatus tees stderr and keeps the closing reason", async () => {
    const write = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    try {
      expect(
        await spawnStatus(process.execPath, [
          "-e",
          'console.error("idiom: it broke"); console.error("Fix: rerun"); process.exit(2)',
        ]),
      ).toEqual({ status: 2, reason: "idiom: it broke" });
      expect(
        write.mock.calls.map(([chunk]) => String(chunk)).join(""),
      ).toContain("Fix: rerun");
    } finally {
      write.mockRestore();
    }
  });
});
