import { expect, test } from "vitest";
import {
  DESIGN_VERDICT_VERSION,
  type DesignVerdict,
  type DesignVerdictFinding,
} from "../src/interface/contracts.js";
import {
  renderSummaryMarkdown,
  type SummaryChecked,
  summaryLinker,
} from "../src/report/summary-md.js";

const cwd = "/work/repo";
const link = summaryLinker({
  summaryFile: "/work/repo/.idiom/reports/summary.md",
  cwd,
});
const run = "/work/repo/.idiom/reports/run-1";
const finding = (
  n: number,
  overrides: Partial<DesignVerdictFinding> = {},
): DesignVerdictFinding => ({
  id: `f${n}`,
  rule: "idiom:contrast",
  severity: "major",
  blocking: true,
  flow: "site",
  where: "home/wide/light",
  measurement: `ratio 2.${n}:1`,
  fixedWhen: [],
  evidence: [`${run}/screens/home.png`, `${run}/crops/f${n}.png`],
  ...overrides,
});
const verdict = (overrides: Partial<DesignVerdict>): DesignVerdict => ({
  version: DESIGN_VERDICT_VERSION,
  status: "pass",
  failOn: "major",
  blocking: 0,
  findings: [],
  ...overrides,
});
const checked: SummaryChecked[] = [
  {
    flow: "site",
    summary: {
      reportPath: `${run}/report.html`,
      coverage: {
        flow: "site",
        purpose: "",
        declaredStateCount: 2,
        states: ["home", "detail"],
        viewports: [{ name: "wide", width: 800, height: 600 }],
        colorSchemes: ["light"],
        selectedTuples: 2,
        successfulTuples: 2,
        commits: [],
        limitations: [],
      },
      probeCoverage: { reached: 3, candidates: 4, routesProbed: 1, routes: 2 },
    },
  },
];
const render = (v: DesignVerdict, entries = checked) =>
  renderSummaryMarkdown({
    verdict: v,
    checked: entries,
    base: "a".repeat(40),
    head: "b".repeat(40),
    link,
    idiomVersion: "1.2.3",
  });

test("a failing run names its blocking findings first, with crop links, and stays bounded", () => {
  const findings = [
    finding(0, {
      blocking: false,
      severity: "minor",
      measurement: "<script> *star* [x](y)",
    }),
    ...Array.from({ length: 11 }, (_, n) => finding(n + 1)),
  ];
  const text = render(verdict({ status: "fail", blocking: 11, findings }));
  expect(text).toContain("## Idiom design check: Failed");
  expect(text).toContain(
    "11 new findings at or above major block this change.",
  );
  expect(text).toContain(
    `Base \`${"a".repeat(12)}\`, head \`${"b".repeat(12)}\`.`,
  );
  const lines = text.split("\n").filter((line) => line.startsWith("- **"));
  expect(lines).toHaveLength(10);
  expect(lines[0]).toBe(
    "- **major** · `idiom:contrast` · site home/wide/light — ratio 2.1:1 · [.idiom/reports/run-1/crops/f1.png](run-1/crops/f1.png)",
  );
  expect(text).toContain("- +2 more in the report");
  expect(text).toContain("1 of these does not block at major.");
  expect(text).toContain(
    "- site: 2 states, 2/2 captures judged (wide; light) · [report](run-1/report.html)",
  );
  expect(text).toContain(
    "Interaction probe reached 3 of 4 controls in 1 of 2 states.",
  );
  expect(text).toContain("Checked with [Idiom](https://idiom.build) 1.2.3.");
  expect(text).not.toContain("/work/repo");
  // The escaped minor finding is past the bound; render it alone.
  const escaped = render(
    verdict({
      status: "pass",
      findings: [findings[0] as DesignVerdictFinding],
    }),
  );
  expect(escaped).toContain("&lt;script&gt; \\*star\\* \\[x\\](y)");
  expect(escaped).not.toContain("<script>");
});

test("pass, gate skip, unjudged and not-covered state the verdict, not the exit code", () => {
  expect(render(verdict({}))).toContain(
    "## Idiom design check: Passed\n\nNo new findings at or above major.",
  );
  const skipped = render(
    verdict({ reason: "idiom gate: skipped — no UI changes" }),
    [],
  );
  expect(skipped).toContain("idiom gate: skipped — no UI changes");
  expect(skipped).toContain("### Coverage\n\nNothing was captured.");
  expect(
    render(verdict({ status: "unjudged", reason: "deferred: 2 capture(s)" })),
  ).toContain("## Idiom design check: Not judged\n\ndeferred: 2 capture(s)");
  // Dynamic routes, route groups and underscores stay literal; absolute
  // paths are still redacted.
  const notCovered = render(
    verdict({
      status: "not-covered",
      reason:
        "app/[slug]/page_view.tsx changed but no configured state renders it (see /home/me/app)",
      notCoveredFiles: [
        "app/[slug]/page_view.tsx",
        "app/(marketing)/page.tsx",
        "src/__tests__/a.tsx",
      ],
    }),
    [],
  );
  expect(notCovered).toContain("## Idiom design check: Not covered");
  expect(notCovered).toContain(
    "app/\\[slug\\]/page\\_view.tsx changed but no configured state renders it (see \\[local path\\]",
  );
  expect(notCovered).not.toContain("/home/me");
  expect(notCovered).toContain(
    "Not rendered by any configured state: `app/[slug]/page_view.tsx`, `app/(marketing)/page.tsx`, `src/__tests__/a.tsx`.",
  );
});

test("links point into a published artifact, or nowhere outside the working directory", () => {
  const published = summaryLinker({
    summaryFile: "/work/repo/out/s.md",
    cwd,
    artifactUrl: "https://ci.example/artifacts/file/",
  });
  expect(published(`${run}/crops/a b.png`)).toEqual({
    text: ".idiom/reports/run-1/crops/a b.png",
    href: "https://ci.example/artifacts/file/.idiom/reports/run-1/crops/a%20b.png",
  });
  expect(link("/elsewhere/crops/x.png")).toEqual({ text: "x.png" });
});

test("check refuses --artifact-url without --summary-md, a non-http URL, and --summary-md with --plan-only", async () => {
  const { run } = await import("../src/cli.js");
  for (const [args, message] of [
    [
      ["--gate", "--artifact-url", "https://ci.example/a"],
      "--artifact-url requires --summary-md",
    ],
    [
      ["--gate", "--summary-md", "s.md", "--artifact-url", "file:///tmp"],
      "--artifact-url must be an http(s) URL",
    ],
    [
      ["--gate", "--plan-only", "--summary-md", "s.md"],
      "--summary-md cannot be combined with --plan-only",
    ],
  ] as const) {
    const err: string[] = [];
    const status = await run(
      [
        "node",
        "idiom",
        "--project",
        "/nonexistent-idiom-project",
        "check",
        ...args,
      ],
      { stdout: () => undefined, stderr: (value) => err.push(value) },
    );
    expect(status).toBe(1);
    expect(err.join("")).toContain(message);
  }
});
