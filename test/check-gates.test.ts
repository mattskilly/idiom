import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
// @ts-expect-error The gate helpers are plain Node ESM without declarations.
import * as lib from "../scripts/check-gates-lib.mjs";
import { maintainerReportSchema } from "../src/schemas/maintainer-report.js";
import { isoWeek } from "../src/scorecard/weeks.js";

const repositoryRoot = join(import.meta.dirname, "..");
const NOW = Date.parse("2026-12-09T12:00:00.000Z"); // a Wednesday
const ctx = { now: NOW, latestVersion: "0.27.1" };
const daysAgo = (days: number) =>
  new Date(NOW - days * 86_400_000).toISOString();

const temps: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "check-gates-"));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

// Real `--weeks 3` shape: two complete ISO weeks and the current partial one.
const WEEK_BOUNDS = [
  {
    week: "2026-W48",
    start: "2026-11-23T00:00:00.000Z",
    end: "2026-11-30T00:00:00.000Z",
  },
  {
    week: "2026-W49",
    start: "2026-11-30T00:00:00.000Z",
    end: "2026-12-07T00:00:00.000Z",
  },
  {
    week: "2026-W50",
    start: "2026-12-07T00:00:00.000Z",
    end: "2026-12-14T00:00:00.000Z",
  },
];
const found = (idiom: number, director: number) => ({
  idiom,
  director,
  total: idiom + director,
  directorShare: idiom + director === 0 ? null : director / (idiom + director),
});
const accepted = (rate: number | null, n: number) => ({
  n,
  rate,
  accepted: rate === null ? 0 : Math.round(rate * n),
});
function scorecard(
  weeks: ReturnType<typeof found>[],
  acceptance: ReturnType<typeof accepted>[],
) {
  return {
    weeks: WEEK_BOUNDS.map((bounds, index) => ({ ...bounds, ...weeks[index] })),
    acceptance: {
      weeks: WEEK_BOUNDS.map((bounds, index) => ({
        ...bounds,
        ...acceptance[index],
      })),
    },
  };
}
const CARD = scorecard(
  [found(10, 10), found(12, 9), found(0, 30)],
  [accepted(0.5, 40), accepted(0.85, 40), accepted(0.1, 40)],
);

describe("shared rules", () => {
  test("combineParts: fail beats unmeasured, unmeasured beats holds", () => {
    const parts = (...statuses: string[]) =>
      statuses.map((status) => ({ status }));
    expect(lib.combineParts(parts("holds", "unmeasured", "fails"))).toBe(
      "fails",
    );
    expect(lib.combineParts(parts("holds", "unmeasured"))).toBe("unmeasured");
    expect(lib.combineParts(parts("holds", "holds"))).toBe("holds");
  });

  test("completeWeeks keeps ended weeks, oldest first, drops bad ends", () => {
    const weeks = [
      { end: WEEK_BOUNDS[2]?.end },
      { end: "not a date" },
      { end: WEEK_BOUNDS[1]?.end },
      { end: new Date(NOW).toISOString() },
    ];
    expect(
      lib.completeWeeks(weeks, NOW).map((week: { end: string }) => week.end),
    ).toEqual([WEEK_BOUNDS[1]?.end, new Date(NOW).toISOString()]);
  });

  test("chooseImport: override, single, most rows, none", () => {
    const rows = (...names: string[]) =>
      names.map((name) => JSON.stringify({ import: { name } })).join("\n");
    expect(lib.chooseImport(rows("a"), "x")).toBe("x");
    expect(lib.chooseImport(rows("a", "a"), undefined)).toBe("a");
    expect(lib.chooseImport(rows("a", "b", "b"), undefined)).toBe("b");
    expect(lib.chooseImport("{}\n", undefined)).toBeNull();
  });

  test("newestRunAt finds run ids in reports and .builds only", () => {
    const project = temp();
    const reports = join(project, ".idiom", "reports");
    mkdirSync(join(reports, "flow", "2026-12-01T10-00-00-000Z"), {
      recursive: true,
    });
    mkdirSync(join(reports, ".builds", "2026-12-03T09-30-15-250Z"), {
      recursive: true,
    });
    mkdirSync(join(reports, ".other", "2026-12-08T00-00-00-000Z"), {
      recursive: true,
    });
    mkdirSync(join(reports, "flow", "not-a-run"), { recursive: true });
    expect(lib.newestRunAt(project)).toBe("2026-12-03T09:30:15.250Z");
  });

  test("the scorecard call asks for three weeks as JSON", () => {
    const calls: string[][] = [];
    lib.loadScorecard("/p", (args: string[]) => {
      calls.push(args);
      return { status: 0, stdout: "{}" };
    });
    expect(calls[0]).toEqual(expect.arrayContaining(["scorecard", "--json"]));
    expect(calls[0]?.join(" ")).toContain("--weeks 3");
  });
});

describe("gate 1", () => {
  const replay = (catchRate: number) => ({
    replay: {
      caught: Math.round(catchRate * 64),
      measured: 64,
      unmeasured: 63,
      catchRate,
    },
    date: daysAgo(1),
  });
  test("holds, fails, unmeasured, stale", () => {
    expect(lib.evaluateGate1(replay(0.65), ctx).status).toBe("holds");
    const fails = lib.evaluateGate1(replay(0.4), ctx);
    expect(fails.status).toBe("fails");
    expect(fails.value).toContain("of 64 measured; 63 need a capability");
    expect(
      lib.evaluateGate1({ replay: { measured: 0, catchRate: null } }, ctx)
        .status,
    ).toBe("unmeasured");
    expect(lib.evaluateGate1({ reason: lib.NOT_CONFIGURED }, ctx).value).toBe(
      lib.NOT_CONFIGURED,
    );
    const stale = lib.evaluateGate1({ ...replay(0.65), date: daysAgo(8) }, ctx);
    expect(stale).toMatchObject({ status: "stale", lastStatus: "holds" });
    expect(stale.next).toContain("8 days old");
  });
});

describe("gate 2", () => {
  const evaluate = (card: unknown, date = daysAgo(1)) =>
    lib.evaluateGate2({ scorecard: card, date }, ctx);
  test("reads the newest complete week, never the partial one", () => {
    // The partial week's 10% would fail the gate.
    const holds = evaluate(CARD);
    expect(holds.status).toBe("holds");
    expect(holds.value).toBe("85% accepted at n=40");
  });
  test("fails on rate, fails on small n, unmeasured, stale", () => {
    const card = (rate: number | null, n: number) =>
      scorecard([], [accepted(0.9, 40), accepted(rate, n), accepted(0.9, 40)]);
    expect(evaluate(card(0.7, 40)).status).toBe("fails");
    const small = evaluate(card(0.85, 12));
    expect(small.status).toBe("fails");
    expect(small.value).toBe("rate 85% at n=12 (needs n ≥ 30)");
    expect(evaluate(card(null, 0)).status).toBe("unmeasured");
    expect(evaluate({ acceptance: { weeks: [WEEK_BOUNDS[2]] } }).value).toBe(
      "no complete week in the scorecard window",
    );
    expect(evaluate(CARD, daysAgo(9))).toMatchObject({
      status: "stale",
      lastStatus: "holds",
    });
  });
});

describe("gate 3", () => {
  const everyDay = [0, 1, 2, 3, 4, 5, 6].map(daysAgo);
  const budget = { kind: "gate-budget", wallMs: 92_000, passed: true };
  test("holds, fails, unmeasured, stale", () => {
    const holds = lib.evaluateGate3(
      { keptBuilds: everyDay, conditions: [], budget },
      ctx,
    );
    expect(holds.status).toBe("holds");
    expect(holds.notes?.[0]).toContain("which builds touched UI");
    expect(
      lib.evaluateGate3(
        { keptBuilds: everyDay.slice(1), conditions: [], budget },
        ctx,
      ).status,
    ).toBe("fails");
    const quiet = [
      { mode: "gate" },
      { mode: "nightly" },
      { mode: "watch", ticket: "file-1" },
    ];
    const loud = lib.evaluateGate3(
      { keptBuilds: everyDay, conditions: quiet, budget },
      ctx,
    );
    expect(loud.status).toBe("fails");
    expect(loud.value).toContain("1 quiet");
    expect(
      lib.evaluateGate3(
        { keptBuilds: everyDay, conditions: [], budget: null },
        ctx,
      ).next,
    ).toContain("--refresh 3");
    expect(lib.evaluateGate3({ reason: lib.NOT_CONFIGURED }, ctx).status).toBe(
      "unmeasured",
    );
    const old = [8, 9, 10].map(daysAgo);
    expect(
      lib.evaluateGate3({ keptBuilds: old, conditions: [], budget }, ctx),
    ).toMatchObject({
      status: "stale",
      lastStatus: "fails",
    });
  });
  test("parses measure-gate output into a budget measurement", () => {
    const out =
      "measure-gate: PASS\n\nGate run (x):\n  wall clock 92.3s (budget 180.0s)\n";
    expect(lib.parseMeasureGate(out, 0, NOW)).toMatchObject({
      wallMs: 92_300,
      passed: true,
    });
  });
});

describe("gate 4", () => {
  const evaluate = (weeks: ReturnType<typeof found>[], date = daysAgo(1)) =>
    lib.evaluateGate4({ scorecard: scorecard(weeks, []), date }, ctx);
  test("compares the two complete weeks, skipping the partial one", () => {
    // The partial week (director 30, Idiom 0) would fail the gate.
    const holds = lib.evaluateGate4({ scorecard: CARD, date: daysAgo(1) }, ctx);
    expect(holds.status).toBe("holds");
    expect(holds.value).toBe(
      "director share 50% → 43%; last week Idiom 12 vs director 9",
    );
  });
  test("fails, unmeasured, stale", () => {
    expect(evaluate([found(12, 9), found(10, 10), found(0, 0)]).status).toBe(
      "fails",
    );
    expect(evaluate([found(2, 8), found(4, 6), found(0, 0)]).status).toBe(
      "fails",
    );
    const one = evaluate([found(0, 0), found(12, 9), found(0, 0)]);
    expect(one.status).toBe("unmeasured");
    expect(one.value).toContain("previous week empty");
    expect(evaluate([found(12, 9), found(0, 0), found(0, 0)]).value).toBe(
      "no findings in the last complete week",
    );
    const short = lib.evaluateGate4(
      { scorecard: { weeks: [{ ...WEEK_BOUNDS[1], ...found(1, 1) }] } },
      ctx,
    );
    expect(short.value).toBe("needs two complete weeks; scorecard returned 1");
    expect(
      lib.evaluateGate4({ scorecard: CARD, date: daysAgo(8) }, ctx),
    ).toMatchObject({ status: "stale", lastStatus: "holds" });
  });
});

describe("gates 5-7 through evaluateAll", () => {
  function repo(
    options: { stability?: boolean; guide?: boolean; tracker?: boolean } = {},
  ) {
    const root = temp();
    if (options.stability !== false)
      write(join(root, "docs/stability.md"), "x");
    if (options.guide !== false)
      write(join(root, "docs/migrating-to-1.md"), "x");
    write(join(root, "test/interface-contract.test.ts"), "x");
    write(join(root, "test/contract/interface.json"), "{}");
    const tickets = join(root, "tickets");
    if (options.tracker !== false) {
      write(join(tickets, "done/file-309.md"), '+++\nid = "file-309"\n+++\n');
      write(join(tickets, "done/file-310.md"), '+++\nid = "file-310"\n+++\n');
    }
    return { root, tickets };
  }
  const run = (root: string, tickets: string, extra = {}) =>
    lib.evaluateAll({
      ...ctx,
      repoRoot: root,
      ticketsDir: tickets,
      gatesDoc: null,
      ...extra,
    });
  const gate = (results: { gate: number }[], id: number) =>
    results.find((item) => item.gate === id) as Record<string, unknown>;

  test("gate 5: holds, fails on a missing file, unmeasured without a tracker", () => {
    const ok = repo();
    expect(gate(run(ok.root, ok.tickets), 5).status).toBe("holds");
    const noStability = repo({ stability: false });
    expect(gate(run(noStability.root, noStability.tickets), 5).status).toBe(
      "fails",
    );
    const noGuide = repo({ guide: false });
    expect(gate(run(noGuide.root, noGuide.tickets), 5).status).toBe("fails");
    const noTracker = repo({ tracker: false });
    expect(gate(run(noTracker.root, noTracker.tickets), 5).status).toBe(
      "unmeasured",
    );
  });

  test("gate 6: holds, fails with the real 0.27.1 shape, unmeasured, stale", () => {
    const setups = (statuses: string[]) =>
      ["autobuild", "github-action", "claude-code", "codex", "cursor"].map(
        (id, index) => ({
          id,
          status: statuses[index],
        }),
      );
    const record = (version: string, statuses: string[]) => ({
      idiomVersion: version,
      measuredAt: daysAgo(1),
      setups: setups(statuses),
    });
    const passed = Array(5).fill("passed");
    expect(lib.evaluateGate6(record("0.27.1", passed), ctx).status).toBe(
      "holds",
    );
    const real = lib.evaluateGate6(
      record("0.27.1", [
        "passed",
        "passed",
        "not-run",
        "not-run",
        "manual-pending",
      ]),
      ctx,
    );
    expect(real.status).toBe("fails");
    expect(real.value).toBe(
      "2 of 5 passed (claude-code not-run, codex not-run, cursor manual-pending) on 0.27.1",
    );
    expect(real.next).toContain("--cursor-result");
    const { root, tickets } = repo();
    expect(gate(run(root, tickets), 6).status).toBe("unmeasured");
    expect(lib.evaluateGate6(record("0.26.0", passed), ctx)).toMatchObject({
      status: "stale",
      lastStatus: "holds",
    });
  });

  test("gate 7: holds, fails on an open high bug only, unmeasured, stale", () => {
    const { root, tickets } = repo();
    write(
      join(root, "docs/first-run.json"),
      JSON.stringify({
        version: 1,
        runs: [
          {
            measuredAt: daysAgo(1),
            idiomVersion: "0.27.1",
            passed: true,
            totalMs: 61_700,
          },
        ],
      }),
    );
    const surfaces = {
      records: [
        {
          gates: [
            {
              gate: 7,
              measurements: [
                { kind: "surfaces", version: "0.27.1", passed: true },
              ],
            },
          ],
        },
      ],
    };
    write(
      join(tickets, "ready/file-1.md"),
      '+++\nid = "file-1"\nlabels = ["bug"]\n+++\n',
    );
    write(
      join(tickets, "done/file-2.md"),
      '+++\nid = "file-2"\nlabels = ["bug", "high-severity"]\n+++\n',
    );
    expect(gate(run(root, tickets, { gatesDoc: surfaces }), 7).status).toBe(
      "holds",
    );
    expect(gate(run(root, tickets), 7)).toMatchObject({ status: "unmeasured" });
    write(
      join(tickets, "ready/file-3.md"),
      '+++\nid = "file-3"\nlabels = [\n  "bug",\n  "severity:high",\n]\n+++\n',
    );
    const fails = gate(run(root, tickets, { gatesDoc: surfaces }), 7);
    expect(fails.status).toBe("fails");
    expect(fails.value).toContain("open high-severity bugs: file-3");
    const later = gate(
      run(root, tickets, { gatesDoc: surfaces, latestVersion: "0.28.0" }),
      7,
    );
    expect(later).toMatchObject({ status: "stale", lastStatus: "fails" });
  });
});

describe("gate 7 review-only time", () => {
  const phased = {
    passed: true,
    idiomVersion: "0.27.1",
    totalMs: 46_500,
    steps: [
      {
        id: "first-finding",
        ms: 46_500,
        phases: [
          { id: "package-fetch", ms: 12_000 },
          { id: "browser-install", ms: 10_400 },
          { id: "review", ms: 24_100 },
        ],
      },
    ],
  };
  const legacy = {
    passed: true,
    idiomVersion: "0.25.1",
    totalMs: 49_028,
    steps: [
      { id: "install", ms: 6635 },
      { id: "browser", ms: 14_342 },
      { id: "first-finding", ms: 28_051 },
    ],
  };
  const unsplit = {
    passed: true,
    idiomVersion: "0.26.0",
    totalMs: 57_545,
    steps: [{ id: "first-finding", ms: 57_545 }],
  };
  const text = (firstRun: object) =>
    lib.evaluateGate7({ firstRun, surfaces: null, tickets: [] }, ctx)
      .value as string;

  test("prints review alone from the phases, the legacy step, or says it is not split", () => {
    expect(text(phased)).toContain(
      "first finding in 46.5s on 0.27.1 (review alone 24.1s)",
    );
    expect(text(legacy)).toContain("in 49.0s on 0.25.1 (review alone 28.1s)");
    expect(text(unsplit)).toContain("(review time not split)");
  });

  test("still judges the total against the target", () => {
    const slow = { ...phased, totalMs: 400_000 };
    const result = lib.evaluateGate7(
      {
        firstRun: slow,
        surfaces: { passed: true, version: "0.27.1" },
        tickets: [],
      },
      ctx,
    );
    expect(result.status).toBe("fails");
  });
});

describe("output names nothing from the dogfood", () => {
  test("a sentinel project, flow and import never reach the record, text or table", () => {
    const project = join(temp(), "zz-sentinel-project");
    write(join(project, ".idiom/project.json"), '{"name":"zz-sentinel-name"}');
    write(
      join(project, ".idiom/learned.jsonl"),
      `${JSON.stringify({ import: { name: "zz-sentinel-import" } })}\n`,
    );
    write(
      join(project, ".idiom/reports/conditions.json"),
      JSON.stringify({
        version: 1,
        conditions: [
          {
            mode: "gate",
            flows: ["zz-sentinel-flow"],
            line: "zz-sentinel-flow broke",
          },
        ],
      }),
    );
    const runIdiom = (args: string[]) =>
      args.includes("scorecard")
        ? {
            status: 0,
            stdout: JSON.stringify({
              ...CARD,
              pairs: [{ flow: "zz-sentinel-flow" }],
            }),
          }
        : {
            status: 1,
            stdout: "",
            stderr: `${project} zz-sentinel-import failed`,
          };
    const results = lib.evaluateAll({
      ...ctx,
      repoRoot: repositoryRoot,
      project,
      runIdiom,
      ticketsDir: null,
      gatesDoc: null,
    });
    expect(
      results.map((item: { status: string }) => item.status).slice(0, 4),
    ).toEqual(["unmeasured", "holds", "fails", "holds"]);
    const record = lib.buildRecord({ results, version: "0.27.1", now: NOW });
    const outputs = [
      JSON.stringify(results),
      JSON.stringify(record),
      lib.renderText(results, NOW),
      lib.renderTable(record),
    ].join("\n");
    expect(outputs).not.toMatch(/zz-sentinel/);
    expect(outputs).not.toContain(tmpdir());
  });
});

describe("record and docs", () => {
  test("appendRecord creates and appends; the generated section is idempotent", () => {
    const first = lib.appendRecord(undefined, { recordedAt: "a" });
    expect(
      JSON.parse(lib.appendRecord(first, { recordedAt: "b" })).records,
    ).toHaveLength(2);
    expect(first.endsWith("}\n")).toBe(true);
    const doc = `x\n${lib.GENERATED_START}\nold\n${lib.GENERATED_END}\ny`;
    const once = lib.replaceGeneratedSection(doc, "new");
    expect(lib.replaceGeneratedSection(once, "new")).toBe(once);
    expect(() => lib.replaceGeneratedSection("no markers", "new")).toThrow();
  });

  test("docs/roadmap.md shows the newest record of docs/gates.json", () => {
    const gatesText = readFileSync(
      join(repositoryRoot, "docs/gates.json"),
      "utf8",
    );
    expect(gatesText).not.toMatch(/\/Users\/|\/home\/|[A-Z]:\\\\/);
    const records = JSON.parse(gatesText).records;
    const page = readFileSync(join(repositoryRoot, "docs/roadmap.md"), "utf8");
    const start =
      page.indexOf(lib.GENERATED_START) + lib.GENERATED_START.length;
    const end = page.indexOf(lib.GENERATED_END);
    expect(page.slice(start, end).trim()).toBe(
      lib.renderTable(records[records.length - 1]).trim(),
    );
  });

  test("releases.md and package.json carry the check", () => {
    const releases = readFileSync(
      join(repositoryRoot, "docs/releases.md"),
      "utf8",
    );
    expect(releases).toContain("bun run check:gates");
    expect(releases).toMatch(
      /^\| Gate record \| `docs\/gates\.json` .* \| `bun run check:gates` \|$/m,
    );
    const scripts = JSON.parse(
      readFileSync(join(repositoryRoot, "package.json"), "utf8"),
    ).scripts;
    expect(scripts["check:gates"]).toBe("node scripts/check-gates.mjs");
  });
});

test("the script prints seven gates as JSON, exits 0 and records nothing with --no-record", () => {
  const record = join(repositoryRoot, "docs/gates.json");
  const before = {
    text: readFileSync(record, "utf8"),
    mtime: statSync(record).mtimeMs,
  };
  const env = { ...process.env };
  delete env.IDIOM_GATES_PROJECT;
  const out = spawnSync(
    "node",
    ["scripts/check-gates.mjs", "--json", "--no-record", "--tickets", temp()],
    { cwd: repositoryRoot, encoding: "utf8", env },
  );
  expect(out.status, out.stderr).toBe(0);
  const json = JSON.parse(out.stdout);
  expect(json.gates).toHaveLength(7);
  expect(
    json.gates.slice(0, 4).map((item: { status: string }) => item.status),
  ).toEqual(Array(4).fill("unmeasured"));
  expect(readFileSync(record, "utf8")).toBe(before.text);
  expect(statSync(record).mtimeMs).toBe(before.mtime);
});

describe("maintainer reports (--inbox)", () => {
  const A = "6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f";
  const B = "0d9e8f7a-6b5c-4d3e-8f21-0a9b8c7d6e5f";
  const validate = (doc: unknown) => {
    const parsed = maintainerReportSchema.safeParse(doc);
    return parsed.success ? parsed.data : null;
  };
  const run = (at: string, command = "check", mode?: string) => ({
    at,
    command,
    ...(mode ? { mode } : {}),
    exitCode: 0,
    wallMs: 1000,
    hostLoad: null,
    findings: [],
  });
  const week = (
    label: string,
    idiom: number,
    director: number,
    n: number,
    rate: number | null,
  ) => ({
    week: label,
    ...found(idiom, director),
    accepted: rate === null ? 0 : Math.round(rate * n),
    rejected: 0,
    acknowledged: 0,
    n,
    rate,
  });
  const WEEKS = [
    week("2026-W48", 10, 10, 40, 0.5),
    week("2026-W49", 12, 9, 40, 0.85),
    week("2026-W50", 0, 30, 40, 0.1),
  ];
  type Extra = Record<string, unknown>;
  type Gate = {
    status: string;
    value: string;
    next: string | null;
    notes?: string[];
    evidence: { source: string; date: string | null };
  };
  type Seven = [Gate, Gate, Gate, Gate, Gate, Gate, Gate];
  const report = (
    inbox: string,
    id: string,
    generatedAt: string,
    extra: Extra = {},
  ) => {
    const stamp = generatedAt.replace(/[-:.]/g, "");
    const file = `reports/${generatedAt.slice(0, 10)}/${id}-${stamp}.json`;
    write(
      join(inbox, file),
      JSON.stringify({
        version: 2,
        generatedAt,
        project: { id },
        client: {
          idiomVersion: "0.27.1",
          interfaceVersion: 1,
          node: "24.4.0",
          os: "darwin",
        },
        runs: [],
        ...extra,
      }),
    );
    return file;
  };
  const evaluate = (inbox: string, extra: Extra = {}) =>
    lib.evaluateAll({
      ...ctx,
      repoRoot: repositoryRoot,
      ticketsDir: null,
      gatesDoc: null,
      inbox,
      validateReport: validate,
      runIdiom: () => ({ status: 0, stdout: JSON.stringify(CARD) }),
      ...extra,
    }) as Seven;

  test("isoWeekEnd maps ISO week labels to the Monday that ends them", () => {
    expect(lib.isoWeekEnd("2026-W49")).toBe("2026-12-07T00:00:00.000Z");
    expect(lib.isoWeekEnd("2026-W01")).toBe("2026-01-05T00:00:00.000Z");
    // 2026 has 53 ISO weeks; the CLI's own week labels agree.
    expect(isoWeek(Date.parse("2026-12-31T12:00:00.000Z")).label).toBe(
      "2026-W53",
    );
    expect(lib.isoWeekEnd("2026-W53")).toBe("2027-01-04T00:00:00.000Z");
    expect(lib.isoWeekEnd("2025-W53")).toBeNull();
    expect(lib.isoWeekEnd("nope")).toBeNull();
  });

  test("loadInbox validates, counts invalid files and picks the project", () => {
    const inbox = temp();
    for (const days of [1, 2, 3]) report(inbox, A, daysAgo(days));
    report(inbox, B, daysAgo(2));
    for (const days of [20, 21, 22, 23]) report(inbox, B, daysAgo(days));
    write(join(inbox, "reports/2026-12-08/broken.json"), "{not json");
    write(
      join(inbox, "reports/2026-12-08/bad.json"),
      JSON.stringify({ version: 2, project: { id: "x" } }),
    );
    write(join(inbox, "reports/2026-12-08/notes.txt"), "ignored");
    const options = { validate, now: NOW };
    const chosen = lib.loadInbox(inbox, options);
    expect(
      chosen.reports.map(
        (entry: { report: { project: { id: string } } }) =>
          entry.report.project.id,
      ),
    ).toEqual(Array(3).fill(A));
    expect(chosen.invalid).toBe(2);
    expect(
      lib.loadInbox(inbox, { ...options, projectId: B }).reports,
    ).toHaveLength(5);
    expect(lib.loadInbox(inbox, { ...options, projectId: "zz" }).reason).toBe(
      "no maintainer reports for --inbox-project",
    );
    expect(lib.loadInbox(temp(), options).reason).toBe("inbox not reachable");
  });

  test("gates 2 and 4 read the newest scorecard's complete weeks", () => {
    const inbox = temp();
    report(inbox, A, daysAgo(5), {
      scorecard: { weeks: [week("2026-W49", 1, 1, 40, 0.1)] },
    });
    const newest = report(inbox, A, "2026-12-08T09:00:00.000Z", {
      scorecard: { weeks: WEEKS },
    });
    // A newer runs-only report carries no scorecard.
    report(inbox, A, "2026-12-09T08:00:00.000Z");
    const [, g2, , g4] = evaluate(inbox);
    // W50 was partial at send time; its 10% would fail gate 2.
    expect(g2).toMatchObject({
      status: "holds",
      value: "85% accepted at n=40",
    });
    expect(g2.evidence).toEqual({
      source: `maintainer reports: ${newest} (scorecard)`,
      date: "2026-12-08T09:00:00.000Z",
    });
    expect(g2.notes).toContain("source: maintainer reports");
    expect(g4).toMatchObject({
      status: "holds",
      value: "director share 50% → 43%; last week Idiom 12 vs director 9",
    });

    // Sent on Sunday of W49: W49 was still partial, so W48 is the last week.
    const early = temp();
    report(early, A, "2026-12-06T10:00:00.000Z", {
      scorecard: { weeks: WEEKS },
    });
    const [, e2, , e4] = evaluate(early);
    expect(e2.value).toBe("50% accepted at n=40");
    // No evidence from either source keeps today's text, plus the reason.
    expect(e4).toMatchObject({
      status: "unmeasured",
      value: lib.NOT_CONFIGURED,
    });
    expect(e4.notes).toContain(
      "maintainer reports: needs two complete weeks; scorecard returned 1",
    );
  });

  test("gate 3 counts check/verify run days and open conditions", () => {
    const build = (skip: number | null, conditions?: unknown[]) => {
      const inbox = temp();
      const days = [0, 1, 2, 3, 4, 5, 6].filter((day) => day !== skip);
      const files = days.map((day) =>
        report(inbox, A, daysAgo(day), {
          runs: [run(daysAgo(day), day % 2 ? "verify" : "check", "gate")],
        }),
      );
      // A resent run and a nightly run do not add days.
      report(inbox, A, daysAgo(0.1), {
        runs: [run(daysAgo(6)), run(daysAgo(9), "nightly")],
        decisions: [],
        ...(conditions ? { conditions } : {}),
      });
      return { inbox, newestRunFile: files[0] };
    };
    const budget = {
      records: [
        {
          gates: [
            {
              gate: 3,
              measurements: [
                { kind: "gate-budget", wallMs: 92_000, passed: true },
              ],
            },
          ],
        },
      ],
    };
    const full = build(null);
    const g3 = evaluate(full.inbox, { gatesDoc: budget })[2];
    expect(g3).toMatchObject({
      status: "holds",
      value:
        "7 of 7 days with a check or verify run; 0 open unattended condition(s); gate 92.0s of 180s",
    });
    expect(g3.evidence.source).toBe(
      `maintainer reports: ${full.newestRunFile} (check/verify runs); docs/gates.json gate-budget`,
    );
    expect(g3.evidence.date).toBe(daysAgo(0));
    const gap = evaluate(build(3).inbox, { gatesDoc: budget })[2];
    expect(gap.status).toBe("fails");
    expect(gap.value).toContain("6 of 7 days with a check or verify run");
    expect(gap.next).toContain("a check or verify run every day");
    const loud = evaluate(
      build(null, [
        { cause: "app-start", runs: 2 },
        { cause: "baseline", runs: 1 },
      ]).inbox,
      { gatesDoc: budget },
    )[2];
    expect(loud.status).toBe("fails");
    expect(loud.value).toContain("2 open unattended condition(s)");
  });

  test("both sources: the newer evidence wins and says so; neither keeps today's text", () => {
    const project = temp();
    write(join(project, ".idiom/project.json"), "{}");
    write(
      join(project, ".idiom/decisions.jsonl"),
      `${JSON.stringify({ recordedAt: daysAgo(3) })}\n`,
    );
    const inbox = temp();
    report(inbox, A, daysAgo(1), { scorecard: { weeks: WEEKS } });
    const newer = evaluate(inbox, { project })[1];
    expect(newer.evidence.source).toMatch(/^maintainer reports: /);
    expect(newer.notes).toContain(
      "source: maintainer reports (newer than --project)",
    );
    write(
      join(project, ".idiom/decisions.jsonl"),
      `${JSON.stringify({ recordedAt: daysAgo(0.5) })}\n`,
    );
    const older = evaluate(inbox, { project })[1];
    expect(older.evidence.source).toBe("dogfood: idiom scorecard");
    expect(older.notes).toContain(
      "source: --project (newer than maintainer reports)",
    );

    const empty = temp();
    write(join(empty, "reports/2026-12-08/bad.json"), "{}");
    const none = evaluate(empty);
    for (const item of none.slice(1, 4))
      expect(item).toMatchObject({
        status: "unmeasured",
        value: lib.NOT_CONFIGURED,
      });
  });

  test("gate 1 says it is not in maintainer reports", () => {
    const inbox = temp();
    report(inbox, A, daysAgo(1));
    const [g1] = evaluate(inbox);
    expect(g1).toMatchObject({
      status: "unmeasured",
      value: lib.NOT_CONFIGURED,
    });
    expect(g1.evidence.source).toMatch(/\(not in maintainer reports\)$/);
    const [plain] = evaluate(inbox, { inbox: undefined });
    expect(plain.evidence.source).toBe("dogfood: idiom learn --replay");
  });

  test("gate 1 reads the newest report carrying a replay, its largest import", () => {
    const entry = (
      at: string,
      total: number,
      captured: number,
      caught: number,
    ) => ({
      at,
      idiomVersion: "0.27.1",
      total,
      captured,
      caught,
      missed: captured - caught,
      needsCapability: total - captured,
    });
    const inbox = temp();
    report(inbox, A, daysAgo(3), {
      version: 3,
      replay: [entry(daysAgo(3), 50, 40, 10)],
    });
    const file = report(inbox, A, daysAgo(2), {
      version: 3,
      replay: [entry(daysAgo(2.5), 4, 4, 0), entry(daysAgo(2), 20, 15, 12)],
    });
    // A newer report without a replay does not hide the older one.
    report(inbox, A, daysAgo(1));
    const [g1] = evaluate(inbox);
    expect(g1).toMatchObject({
      status: "holds",
      value: "80% (12 of 15 measured; 5 need a capability)",
      evidence: {
        source: `maintainer reports: ${file} (replay, Idiom 0.27.1)`,
        date: daysAgo(2),
      },
    });
    expect(g1.notes).toContain("source: maintainer reports");

    const failing = temp();
    report(failing, A, daysAgo(1), {
      version: 3,
      replay: [entry(daysAgo(1), 10, 10, 5)],
    });
    expect(evaluate(failing)[0].status).toBe("fails");
    const stale = temp();
    report(stale, A, daysAgo(1), {
      version: 3,
      replay: [entry(daysAgo(9), 10, 10, 9)],
    });
    expect(evaluate(stale)[0]).toMatchObject({
      status: "stale",
      lastStatus: "holds",
    });
    const nothing = temp();
    report(nothing, A, daysAgo(1), {
      version: 3,
      replay: [entry(daysAgo(1), 5, 0, 0)],
    });
    const [none] = evaluate(nothing);
    expect(none.status).toBe("unmeasured");
    expect(none.notes).toContain("maintainer reports: no replayable rows");
  });

  test("output never names the inbox path", () => {
    const inbox = join(temp(), "zz-sentinel-inbox");
    report(inbox, A, daysAgo(1), {
      version: 3,
      scorecard: { weeks: WEEKS },
      runs: [run(daysAgo(1))],
      replay: [
        {
          at: daysAgo(1),
          idiomVersion: "0.27.1",
          total: 3,
          captured: 2,
          caught: 2,
          missed: 0,
          needsCapability: 1,
        },
      ],
    });
    const results = evaluate(inbox);
    expect(results[0].evidence.source).toMatch(/^maintainer reports: /);
    const record = lib.buildRecord({ results, version: "0.27.1", now: NOW });
    const outputs = [
      JSON.stringify(results),
      lib.renderText(results, NOW),
      lib.renderTable(record),
    ].join("\n");
    expect(outputs).not.toMatch(/zz-sentinel/);
    expect(outputs).not.toContain(tmpdir());
  });

  test("the script measures from an inbox with the network blocked", () => {
    const now = Date.now();
    const ago = (days: number) =>
      new Date(now - days * 86_400_000).toISOString();
    const inbox = temp();
    for (const day of [0, 1, 2, 3, 4, 5, 6])
      report(inbox, A, ago(day + 0.01), { runs: [run(ago(day + 0.01))] });
    report(inbox, A, ago(0), {
      scorecard: {
        weeks: [
          week(isoWeek(now - 14 * 86_400_000).label, 10, 10, 40, 0.5),
          week(isoWeek(now - 7 * 86_400_000).label, 12, 9, 40, 0.85),
        ],
      },
    });
    const preload = join(temp(), "no-network.mjs");
    write(
      preload,
      `import net from "node:net"; import tls from "node:tls"; import http from "node:http"; import https from "node:https"; import dns from "node:dns";
const block = () => { process.stderr.write("NETWORK-CALLED\\n"); throw new Error("network blocked"); };
globalThis.fetch = block;
net.Socket.prototype.connect = block; net.connect = block; net.createConnection = block;
tls.connect = block; http.request = block; http.get = block; https.request = block; https.get = block;
dns.lookup = block; dns.promises.lookup = block;
`,
    );
    const record = join(repositoryRoot, "docs/gates.json");
    const before = readFileSync(record, "utf8");
    const env = { ...process.env };
    delete env.IDIOM_GATES_PROJECT;
    delete env.IDIOM_GATES_INBOX;
    const out = spawnSync(
      "node",
      [
        "--import",
        pathToFileURL(preload).href,
        "scripts/check-gates.mjs",
        "--json",
        "--no-record",
        "--tickets",
        temp(),
        "--inbox",
        inbox,
      ],
      { cwd: repositoryRoot, encoding: "utf8", env },
    );
    expect(out.status, out.stderr).toBe(0);
    expect(out.stderr).not.toContain("NETWORK-CALLED");
    const gates = JSON.parse(out.stdout).gates;
    expect(gates[1]).toMatchObject({ status: "holds" });
    expect(gates[2].value).toMatch(/^7 of 7 days with a check or verify run/);
    expect(gates[3]).toMatchObject({ status: "holds" });
    expect(readFileSync(record, "utf8")).toBe(before);
  });
});
