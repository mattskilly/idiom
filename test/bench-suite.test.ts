import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
// @ts-expect-error The benchmark helpers are plain Node ESM without declarations.
import * as lib from "../bench/lib.mjs";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const json = (path: string) => JSON.parse(read(path));

type Arm = "with" | "without";
const finding = (rule: string, severity: string, group?: string) => ({
  rule,
  severity,
  ...(group ? { groupKey: group } : {}),
  explanation: rule,
  evidence: { screenshots: [] },
});
const scored = (blindId: string, problems: number, majorPlus = 0) => ({
  blindId,
  status: "scored",
  wallMs: 60000,
  turns: 10,
  turnEnd: { lines: [], blocks: 0 },
  score: {
    findings: problems,
    problems,
    majorPlus,
    byRule: { "idiom:contrast": { problems, findings: problems } },
    bySeverity: {},
  },
});
const results = (salt = "salt") => ({
  version: 1,
  runId: "2026-11-30T00-00-00-000Z",
  salt,
  startedAt: "2026-11-30T00:00:00.000Z",
  finishedAt: "2026-11-30T00:20:00.000Z",
  config: {
    agent: "claude",
    model: "claude-opus-5-5",
    idiom: { mode: "local", version: "0.25.1" },
  },
  tasks: {
    a: {
      title: "Task A",
      with: scored("a1", 1, 0),
      without: scored("a2", 4, 2),
    },
    b: { title: "Task B", with: scored("b1", 2), without: scored("b2", 2) },
    c: {
      title: "Task C",
      with: { blindId: "c1", status: "timeout", reason: "over 10 min" },
      without: scored("c2", 3),
    },
  },
});

describe("suite", () => {
  test("the committed task manifest is 10–20 tasks with briefs, designs and a guarded starter", () => {
    const tasks = lib.validateTasks(json("bench/tasks.json"));
    expect(tasks.length).toBeGreaterThanOrEqual(10);
    expect(tasks.length).toBeLessThanOrEqual(20);
    for (const task of tasks)
      for (const path of [task.brief, task.design].filter(Boolean))
        expect(statSync(join(root, "bench", path)).size).toBeGreaterThan(0);
    expect(
      lib
        .selectTasks(tasks, { tasks: 3 })
        .map((task: { id: string }) => task.id),
    ).toEqual(tasks.slice(0, 3).map((task: { id: string }) => task.id));
    expect(() => lib.selectTasks(tasks, { only: ["nope"] })).toThrow(
      /unknown task/,
    );
    expect(() => lib.validateTasks({ tasks: tasks.slice(0, 9) })).toThrow();
    expect(read("bench/starter/next.config.mjs")).toMatch(
      /devIndicators:\s*false/,
    );
  });

  test("one prompt serves both arms; the local plugin rewrites only its MCP server", () => {
    const template = read("bench/prompt.md");
    const prompt = lib.renderPrompt(template, {
      brief: "B",
      url: "http://localhost:1",
    });
    expect(prompt).toContain("http://localhost:1");
    expect(prompt).not.toMatch(/idiom/i);
    const manifest = json("plugins/claude/.claude-plugin/plugin.json");
    const local = lib.localPluginManifest(manifest, "/repo/build/cli.js");
    expect(local.mcpServers.idiom).toEqual({
      type: "stdio",
      command: "node",
      args: ["/repo/build/cli.js", "mcp"],
    });
    const { mcpServers: _a, ...rest } = local;
    const { mcpServers: _b, ...original } = manifest;
    expect(rest).toEqual(original);
  });

  test("DEFAULT_MODEL is the implement model", () => {
    if (!existsSync(join(root, "autobuild.toml"))) return;
    const section = read("autobuild.toml").split("[roles.implement]")[1] ?? "";
    expect(section.match(/^model = "([^"]+)"/m)?.[1]).toBe(lib.DEFAULT_MODEL);
  });
});

describe("pairing and resume", () => {
  test("each task is one with job and one without job; only scored or broken arms are final", () => {
    const pairs = lib.planPairs([{ id: "a" }, { id: "b" }]);
    expect(pairs).toEqual([
      { task: "a", arm: "with" },
      { task: "a", arm: "without" },
      { task: "b", arm: "with" },
      { task: "b", arm: "without" },
    ]);
    const state = {
      tasks: {
        a: {
          with: { status: "scored" },
          without: { status: "broken" },
        },
        b: { with: { status: "failed" }, without: { status: "invalid" } },
        c: { with: { status: "timeout" } },
      },
    };
    const jobs = lib.planPairs([
      { id: "a" },
      { id: "b" },
      { id: "c" },
      { id: "d" },
    ]);
    expect(lib.pendingJobs(state, jobs)).toEqual(jobs.slice(2));
    // Raising the cap adds only the new task's jobs.
    const finished = { tasks: { a: state.tasks.a } };
    expect(
      lib.pendingJobs(finished, lib.planPairs([{ id: "a" }, { id: "e" }])),
    ).toEqual([
      { task: "e", arm: "with" },
      { task: "e", arm: "without" },
    ]);
  });

  test("the fingerprint changes with anything that changes the measurement", () => {
    const base = {
      agent: "claude",
      model: "m",
      idiom: "local",
      promptHash: "p",
      tasksHash: "t",
      starterHash: "s",
      scorer: "q",
    };
    const print = lib.runFingerprint(base);
    expect(lib.runFingerprint({ ...base })).toBe(print);
    for (const key of Object.keys(base))
      expect(lib.runFingerprint({ ...base, [key]: "other" })).not.toBe(print);
    expect(
      lib.runFingerprint({
        ...base,
        scorer: { command: "quick", identity: "old" },
      }),
    ).not.toBe(
      lib.runFingerprint({
        ...base,
        scorer: { command: "quick", identity: "new" },
      }),
    );
  });

  test("totals use complete pairs only and list the rest", () => {
    expect(lib.pairOutcome("a", scored("x", 1), scored("y", 1)).status).toBe(
      "complete",
    );
    expect(
      lib.pairOutcome("a", scored("x", 1), { status: "invalid" }),
    ).toMatchObject({
      status: "incomplete",
    });
    const summary = lib.summarize(results(), undefined);
    expect(summary.pairs).toBe(2);
    expect(summary.totals.with.problems).toBe(3);
    expect(summary.totals.without.problems).toBe(6);
    expect(summary.incomplete).toEqual([
      { task: "c", reason: "with: timeout (over 10 min)" },
    ]);
  });
});

describe("blinding", () => {
  test("blind ids and the pair order are stable per salt and hide the arm", () => {
    expect(lib.blindId("s", "a", "with")).toMatch(/^[0-9a-f]{8}$/);
    expect(lib.blindId("s", "a", "with")).toBe(lib.blindId("s", "a", "with"));
    expect(lib.blindId("s", "a", "with")).not.toBe(
      lib.blindId("s", "a", "without"),
    );
    expect(lib.blindId("s", "a", "with")).not.toBe(
      lib.blindId("t", "a", "with"),
    );
    const orders = new Set(
      Array.from({ length: 20 }, (_, i) =>
        lib.pairOrder("s", `task-${i}`).join(),
      ),
    );
    expect(orders.size).toBe(2);
    expect(lib.pairOrder("s", "a")).toEqual(lib.pairOrder("s", "a"));
    const queue = lib.ratingQueue(results(), { ratings: {} });
    expect(queue.map((item: { task: string }) => item.task)).toEqual([
      "a",
      "b",
    ]);
    const text = JSON.stringify(queue);
    expect(text).not.toMatch(/"with"|"without"|"arm"/);
    expect(lib.RATE_PAGE).not.toMatch(/\b(with|without|arm|idiom)\b/i);
  });

  test("a choice resolves through the hidden order and is judged against Idiom's score", () => {
    const run = results();
    const [left] = lib.pairOrder(run.salt, "a") as Arm[];
    const leftPicked = lib.applyRating(undefined, run, "a", "left", "", "t");
    expect(leftPicked.ratings.a.preferred).toBe(left);
    // Idiom scored "with" lower on task a.
    expect(leftPicked.ratings.a.rating).toBe(
      left === "with" ? "right" : "wrong",
    );
    expect(
      lib.applyRating(undefined, run, "a", "unsure").ratings.a.rating,
    ).toBe("unsure");
    // Task b is a tie in Idiom's score.
    expect(
      lib.applyRating(undefined, run, "b", "right").ratings.b.rating,
    ).toBeNull();
    expect(() => lib.applyRating(undefined, run, "c", "left")).toThrow();
    expect(() => lib.applyRating(undefined, run, "a", "with")).toThrow();
    expect(
      lib
        .ratingQueue(run, leftPicked)
        .map((item: { task: string }) => item.task),
    ).toEqual(["b"]);
  });
});

describe("transcripts and scoring", () => {
  const init = (plugins: string[], tools: string[] = []) =>
    JSON.stringify({
      type: "system",
      subtype: "init",
      plugins: plugins.map((source) => ({
        name: source.split("@")[0],
        source,
      })),
      skills: plugins.some((p) => p.startsWith("idiom"))
        ? ["idiom:idiom"]
        : ["dataviz"],
      mcp_servers: [],
      tools,
    });

  test("sessionMetrics reads turns and turn-end lines; armIntegrity checks each arm", () => {
    const stream = [
      init(["idiom@inline", "x@builtin"]),
      JSON.stringify({
        type: "system",
        subtype: "hook_response",
        hook_event: "Stop",
        output: JSON.stringify({
          decision: "block",
          reason:
            "idiom: FAIL 1 of 1 state\nRound 1 of 3.\nReport: /r/report.md\nFix these.",
        }),
      }),
      JSON.stringify({
        type: "system",
        subtype: "hook_response",
        hook_event: "Stop",
        output: "",
      }),
      "not json",
      JSON.stringify({ type: "result", num_turns: 5, duration_ms: 1000 }),
    ].join("\n");
    const metrics = lib.sessionMetrics(stream);
    expect(metrics.turns).toBe(5);
    expect(metrics.turnEnd).toEqual({
      lines: ["idiom: FAIL 1 of 1 state"],
      blocks: 1,
      reports: ["/r/report.md"],
    });
    expect(
      lib.sessionMetrics(
        JSON.stringify({
          type: "result",
          is_error: true,
          result: "Usage limit reached\nRetry later",
        }),
      ).error,
    ).toBe("Usage limit reached");
    expect(lib.armIntegrity("with", metrics.init).ok).toBe(true);
    expect(lib.armIntegrity("without", metrics.init).ok).toBe(false);
    const bare = lib.sessionMetrics(init(["x@builtin"])).init;
    expect(lib.armIntegrity("without", bare).ok).toBe(true);
    expect(lib.armIntegrity("with", bare).ok).toBe(false);
    const tool = lib.sessionMetrics(
      init([], ["mcp__plugin_idiom_idiom__idiom_quick"]),
    ).init;
    expect(lib.armIntegrity("without", tool).problems).toHaveLength(1);
    expect(
      lib.reportOrigins("## Limits\n\n- http://localhost:4891/\n"),
    ).toEqual(["http://localhost:4891"]);
    expect(
      lib.foreignOrigins("http://localhost:4891", [
        "http://127.0.0.1:4891",
        "http://localhost:3000",
      ]),
    ).toEqual(["http://localhost:3000"]);
  });

  test("countProblems counts one rule + element across captures as one problem", () => {
    const score = lib.countProblems([
      finding("idiom:contrast", "major", "g1"),
      finding("idiom:contrast", "minor", "g1"),
      finding("idiom:contrast", "minor", "g1"),
      finding("idiom:contrast", "minor", "g1"),
      finding("idiom:contrast", "minor", "g2"),
      finding("axe:region", "blocker"),
      finding("axe:region", "blocker"),
    ]);
    expect(score).toMatchObject({
      findings: 7,
      problems: 3,
      majorPlus: 2,
      byRule: {
        "idiom:contrast": { problems: 2, findings: 5 },
        "axe:region": { problems: 1, findings: 2 },
      },
      bySeverity: { blocker: 1, major: 1, minor: 1, info: 0 },
    });
  });

  test("a score covers every detected finding, never a capped list", () => {
    const all = Array.from({ length: 7 }, (_, index) =>
      finding(`idiom:rule-${index}`, "minor"),
    );
    const response = { counts: { findings: 7 } };
    expect(lib.scoreArm(response, all)).toMatchObject({
      detected: 7,
      findings: 7,
      problems: 7,
    });
    // A top-five list cannot pass for the whole page.
    expect(() => lib.scoreArm(response, all.slice(0, 5))).toThrow(
      /5 of 7 detected/,
    );
    expect(lib.SCORER.tool).toBe("idiom_quick");
  });

  test("a score requires four successful captures and their screenshots", () => {
    const captures: Record<
      string,
      { metadata: { status: number; failure: unknown }; screenshot: boolean }
    > = Object.fromEntries(
      ["desktop/light", "desktop/dark", "mobile/light", "mobile/dark"].map(
        (key) => [
          key,
          { metadata: { status: 200, failure: null }, screenshot: true },
        ],
      ),
    );
    expect(lib.scoreIntegrity(captures)).toEqual([]);
    captures["mobile/dark"] = {
      metadata: { status: 200, failure: { stage: "navigation" } },
      screenshot: true,
    };
    captures["desktop/light"] = {
      metadata: { status: 200, failure: null },
      screenshot: false,
    };
    delete captures["mobile/light"];
    expect(lib.scoreIntegrity(captures)).toEqual([
      "desktop/light",
      "mobile/light",
      "mobile/dark",
    ]);
  });
});

describe("summary", () => {
  test("renders the table, totals and caveats, then the human rates once rated", () => {
    const run = results();
    const text = lib.renderSummary(lib.summarize(run, undefined));
    expect(text).toContain(
      "| Task | Problems without | Problems with | Major+ without | Major+ with |",
    );
    expect(text).toContain("| Task A | 4 | 1 | 2 | 0 |");
    expect(text).toContain("| **Total** | **6** | **3** | **2** | **0** |");
    expect(text).toContain("`claude-opus-5-5`");
    expect(text).toContain("2026-11-30 to 2026-11-30");
    expect(text).toContain("**Pairs:** 2 complete, 1 incomplete");
    expect(text).toContain("(50% fewer with Idiom)");
    expect(text).toContain("not yet rated: 0 of 2 pairs");
    expect(text).toContain("every deterministic finding");
    let ratings = lib.applyRating(undefined, run, "a", "unsure");
    const [left] = lib.pairOrder(run.salt, "b") as Arm[];
    ratings = lib.applyRating(
      ratings,
      run,
      "b",
      left === "with" ? "left" : "right",
    );
    const rated = lib.renderSummary(lib.summarize(run, ratings));
    expect(rated).toContain(
      "preferred the with-Idiom page in 1 of 1 decided pairs (100%)",
    );
    expect(rated).toContain("1 pair(s) Idiom scored as a tie");
  });

  test("docs/benchmark.md shows the committed result", () => {
    const page = read("docs/benchmark.md");
    const start =
      page.indexOf(lib.GENERATED_START) + lib.GENERATED_START.length;
    const end = page.indexOf(lib.GENERATED_END);
    expect(page.slice(start, end).trim()).toBe(
      lib
        .renderSummary(
          lib.summarize(
            json("docs/benchmark/results.json"),
            json("docs/benchmark/ratings.json"),
          ),
        )
        .trim(),
    );
  });
});
