import { describe, expect, test } from "vitest";
import { bareInvocation } from "../src/next/index.js";
import {
  formatAge,
  MAX_RECOMMENDATIONS,
  recommend,
} from "../src/next/recommend.js";
import type { FlowReportSignal, NextSignals } from "../src/next/signals.js";

function signals(overrides: Partial<NextSignals> = {}): NextSignals {
  return {
    project: { found: true, directory: "/p", valid: true },
    flows: { ids: ["home"] },
    server: { up: false, url: null, probed: [], budgetMs: 300 },
    git: {
      repository: true,
      dirty: false,
      uiFiles: { count: 0, paths: [] },
      uiFilesSinceReport: { count: 0, paths: [] },
      changedBase: null,
    },
    report: { newest: null, latest: null, flows: [] },
    baselines: { present: ["home"], missing: [] },
    unattended: { open: [] },
    ...overrides,
  };
}

function report(
  flow: string,
  open: Partial<FlowReportSignal["open"]> = {},
): FlowReportSignal {
  return {
    flow,
    runId: "2026-11-28T10-00-00-000Z",
    completedAt: "2026-11-28T10:00:00.000Z",
    ageMs: 3 * 3_600_000,
    commit: "abc",
    dirty: false,
    open: { blocker: 0, major: 0, minor: 0, ...open },
  };
}

const reported = (...flows: FlowReportSignal[]) => ({
  report: {
    newest: flows[0] ?? null,
    latest:
      flows[0] === undefined
        ? null
        : {
            flow: flows[0].flow,
            runId: flows[0].runId,
            completedAt: flows[0].completedAt,
            ageMs: flows[0].ageMs,
            commit: flows[0].commit,
            dirty: flows[0].dirty,
            scope: "full" as const,
          },
    flows,
  },
});

const commands = (input: NextSignals) =>
  recommend(input).map((entry) => entry.command);

describe("recommend", () => {
  const scenarios: Array<[string, NextSignals, string]> = [
    [
      "empty repo, no server",
      signals({
        project: { found: false, directory: null, valid: false },
        flows: { ids: [] },
        baselines: { present: [], missing: [] },
      }),
      "idiom init",
    ],
    [
      "empty repo, server up",
      signals({
        project: { found: false, directory: null, valid: false },
        flows: { ids: [] },
        server: {
          up: true,
          url: "http://localhost:5173/",
          probed: [],
          budgetMs: 300,
        },
      }),
      "idiom quick http://localhost:5173/",
    ],
    [
      "invalid project",
      signals({
        project: {
          found: true,
          directory: "/p",
          valid: false,
          error: ".idiom/project.json: server: Required\nmore",
        },
      }),
      "idiom validate",
    ],
    [
      "project with no flows",
      signals({ flows: { ids: [] } }),
      "idiom init --flows",
    ],
    [
      "flows but no baseline",
      signals({ baselines: { present: [], missing: ["home"] } }),
      "idiom baseline record home",
    ],
    [
      "UI changes since the last report",
      signals({
        ...reported(report("home")),
        git: {
          repository: true,
          dirty: true,
          uiFiles: { count: 2, paths: ["src/App.tsx", "src/b.css"] },
          uiFilesSinceReport: { count: 2, paths: ["src/App.tsx", "src/b.css"] },
          changedBase: null,
        },
      }),
      "idiom check --changed",
    ],
    [
      "UI changes committed since the last report",
      signals({
        ...reported(report("home")),
        git: {
          repository: true,
          dirty: false,
          uiFiles: { count: 0, paths: [] },
          uiFilesSinceReport: { count: 1, paths: ["src/App.tsx"] },
          changedBase: "0123456789abcdef0123456789abcdef01234567",
        },
      }),
      "idiom check --changed=0123456789ab",
    ],
    [
      "open major findings",
      signals(reported(report("home", { major: 2 }))),
      "idiom fix home",
    ],
    [
      "an unattended condition",
      signals({
        ...reported(report("home")),
        unattended: {
          open: [
            {
              key: "app-start",
              cause: "app-start",
              line: "idiom nightly: app did not start",
              flows: ["home"],
            },
          ],
        },
      }),
      "idiom doctor",
    ],
    ["flow without a report", signals(), "idiom check home"],
    [
      "only advisory conditions",
      signals({
        ...reported(report("home")),
        unattended: {
          open: [
            {
              key: "probe:home",
              cause: "probe",
              line: "probe note",
              flows: ["home"],
              advisory: true,
            },
          ],
        },
      }),
      "idiom doctor",
    ],
    [
      "nothing pending",
      signals(reported(report("home", { minor: 4 }))),
      "idiom check --changed",
    ],
    [
      "nothing pending outside git",
      signals({
        ...reported(report("home")),
        git: {
          repository: false,
          dirty: false,
          uiFiles: { count: 0, paths: [] },
          uiFilesSinceReport: null,
          changedBase: null,
        },
      }),
      "idiom check home",
    ],
  ];

  test.each(scenarios)("%s", (_name, input, first) => {
    const result = recommend(input);
    expect(result[0]?.command).toBe(first);
    expect(result.length).toBeGreaterThanOrEqual(1);
    expect(result.length).toBeLessThanOrEqual(MAX_RECOMMENDATIONS);
    for (const entry of result) expect(entry.reason.length).toBeGreaterThan(0);
    expect(new Set(result.map((entry) => entry.command)).size).toBe(
      result.length,
    );
  });

  test("no project and no server offers init, then quick by URL", () => {
    expect(
      commands(
        signals({
          project: { found: false, directory: null, valid: false },
          flows: { ids: [] },
        }),
      ),
    ).toEqual(["idiom init", "idiom quick <url>"]);
  });

  test("an invalid project's reason is the error's first line", () => {
    const [first] = recommend(
      signals({
        project: {
          found: true,
          directory: "/p",
          valid: false,
          error: "first line\nsecond",
        },
      }),
    );
    expect(first?.reason).toBe("first line");
  });

  test("UI changes and open majors: check --changed, then fix, then verify", () => {
    expect(
      commands(
        signals({
          ...reported(report("home", { major: 1 })),
          git: {
            repository: true,
            dirty: true,
            uiFiles: { count: 1, paths: ["src/App.tsx"] },
            uiFilesSinceReport: { count: 1, paths: ["src/App.tsx"] },
            changedBase: null,
          },
        }),
      ),
    ).toEqual([
      "idiom check --changed",
      "idiom fix home",
      "idiom verify home --spec <ticket-or-spec>",
    ]);
  });

  test("the flow with the most blocker and major findings is fixed first", () => {
    expect(
      commands(
        signals({
          flows: { ids: ["a", "b"] },
          ...reported(
            report("a", { major: 1 }),
            report("b", { blocker: 1, major: 2 }),
          ),
        }),
      ).slice(0, 2),
    ).toEqual(["idiom fix b", "idiom verify b --spec <ticket-or-spec>"]);
  });

  test("several conditions name the newest and count the rest", () => {
    const [first] = recommend(
      signals({
        unattended: {
          open: [
            { key: "a", cause: "app-start", line: "newest", flows: [] },
            { key: "b", cause: "baseline", line: "older", flows: [] },
          ],
        },
      }),
    );
    expect(first).toEqual({
      command: "idiom doctor",
      reason: "newest (+1 more open)",
    });
  });

  test("the reason for UI changes names the count and age", () => {
    const [first] = recommend(
      signals({
        ...reported(report("home")),
        git: {
          repository: true,
          dirty: true,
          uiFiles: { count: 3, paths: [] },
          uiFilesSinceReport: { count: 3, paths: [] },
          changedBase: null,
        },
      }),
    );
    expect(first?.reason).toBe(
      "3 UI files changed since the last report, 3h ago",
    );
  });
});

test("formatAge", () => {
  expect(formatAge(5_000)).toBe("5s");
  expect(formatAge(12 * 60_000)).toBe("12m");
  expect(formatAge(3 * 3_600_000)).toBe("3h");
  expect(formatAge(3 * 86_400_000)).toBe("3d");
});

test.each<[string[], ReturnType<typeof bareInvocation>]>([
  [[], { json: false }],
  [["--json"], { json: true }],
  [["--project", "x"], { json: false, project: "x" }],
  [["--project=x", "--json"], { json: true, project: "x" }],
  [["--json", "--json"], undefined],
  [["--project"], undefined],
  [["--help"], undefined],
  [["-h"], undefined],
  [["help"], undefined],
  [["-V"], undefined],
  [["--jsn"], undefined],
  [["check"], undefined],
])("bareInvocation(%j)", (args, expected) => {
  expect(bareInvocation(args)).toEqual(expected);
});
