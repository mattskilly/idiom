import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { serverAnswers } from "../src/capture/process.js";
import { run } from "../src/cli.js";
import { planGate } from "../src/gate/plan.js";
import { checkGateJsonContract } from "../src/interface/surfaces.js";

const [gateSkipForm, gatePlanOnlyForm, gateRanForm] =
  checkGateJsonContract.options;

import { conditionStorePath, openConditions } from "../src/unattended/store.js";
import { changedFixture } from "./changed-support.js";
import {
  fixtureCommand,
  fixtureEvalCommand,
  spawnFixtureServer,
} from "./support/fixture-server.js";

async function cli(directory: string, flags: string[]) {
  const out: string[] = [],
    err: string[] = [];
  const status = await run(
    ["node", "idiom", "--project", directory, "check", ...flags],
    { stdout: (value) => out.push(value), stderr: (value) => err.push(value) },
  );
  return {
    status,
    out: out.join("\n"),
    err: err.join("\n"),
    // The tested commit comes first (check-tested.test.ts); the gate's own follow.
    errLines: err.filter((line) => !line.startsWith("tested: ")),
  };
}

const cardFiles = {
  "components/Card.module.css": ".card { color: rgb(10, 10, 10); }\n",
  "components/Card.tsx":
    "import styles from './Card.module.css';\nexport function Card() { return <div className={styles.card} />; }\n",
  "app/r1/page.tsx":
    "import { Card } from '../../components/Card';\nexport default function Page() { return <main><Card /></main>; }\n",
};

async function widen(f: Awaited<ReturnType<typeof changedFixture>>) {
  const path = join(f.directory, ".idiom/project.json");
  const project = JSON.parse(await readFile(path, "utf8"));
  project.viewports = [
    { name: "wide", width: 800, height: 600 },
    { name: "narrow", width: 400, height: 700 },
  ];
  project.colorSchemes = ["light", "dark"];
  await writeFile(path, JSON.stringify(project));
  await f.commit("two viewports and schemes");
}

test("a non-UI diff skips in under a second, before any graph, server or browser", async () => {
  const f = await changedFixture({});
  try {
    await f.write("README.md", "# changed\n");
    await mkdir(join(f.directory, "test"), { recursive: true });
    await f.write("test/x.test.ts", "export {};\n");
    let selected = 0;
    const started = performance.now();
    const plan = await planGate({
      project: f.directory,
      dependencies: {
        select: async () => {
          selected += 1;
          throw new Error("the import graph must not be built");
        },
      },
    });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(selected).toBe(0);
    expect(plan.skipped).toBe(true);
    const started2 = performance.now();
    const response = await cli(f.directory, ["--gate"]);
    expect(performance.now() - started2).toBeLessThan(1000);
    expect(response.status, response.err).toBe(0);
    expect(response.out.trim()).toMatch(
      /^no UI changes since [0-9a-f]{12}; skipped$/,
    );
    const json = await cli(f.directory, ["--gate", "--json"]);
    gateSkipForm.parse(JSON.parse(json.out));
    expect(JSON.parse(json.out).gate).toMatchObject({
      skipped: true,
      reason: "no UI changes",
      head: (await f.git("rev-parse", "HEAD")).trim(),
      resolvedBase: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
    await expect(access(join(f.directory, "audit.txt"))).rejects.toThrow();
  } finally {
    await f.cleanup();
  }
}, 30_000);

test("a CSS-only change to one component gates only the state that renders it, at one viewport and scheme", async () => {
  const f = await changedFixture(cardFiles);
  try {
    await widen(f);
    await f.write(
      "components/Card.module.css",
      ".card { color: rgb(200, 10, 10); }\n",
    );
    const plan = await planGate({
      project: f.directory,
      dependencies: {
        readHost: () => ({
          load: [0, 0, 0] as [number, number, number],
          coreCount: 11,
        }),
      },
    });
    if (plan.skipped) throw new Error(plan.line);
    expect(plan.graph.complete).toBe(true);
    expect(
      plan.files.find((file) => file.path === "components/Card.module.css"),
    ).toMatchObject({ ui: true, kind: "import", routes: ["/r1"] });
    expect(plan.tuples).toEqual([
      { flow: "site", state: "s1", viewport: "wide", scheme: "light" },
    ]);
    const response = await cli(f.directory, [
      "--gate",
      "--json",
      "--fail-on",
      "never",
      // The CLI reads the real host load; a generous budget keeps a busy
      // machine from scaling estimates past it and skipping base capture.
      "--budget",
      "30m",
      // No stored capture shows the surface yet: the verdict is not covered.
      "--deferred",
      "warn",
    ]);
    expect(response.status, response.err).toBe(0);
    const output = JSON.parse(response.out);
    gateRanForm.parse(output);
    expect(output.verdict).toBe("not-covered");
    expect(output.notCoveredFiles).toEqual(["components/Card.module.css"]);
    expect(output.gate.plan.tuples).toHaveLength(1);
    expect(output.gate.skippedWork).toEqual([]);
    expect(output.checks[0].summary.coverage).toMatchObject({
      selectedTuples: 1,
      states: ["s1"],
    });
    expect(output.checks[0].summary.gate.plan).toContain(
      "idiom check --gate: 1 state × 1 viewport",
    );
    expect(response.errLines[0]).toMatch(
      /^idiom check --gate: not covered: components\/Card\.module\.css/,
    );
    expect(response.errLines[1]).toContain("idiom check --gate: 1 state");
    expect(response.errLines.at(-1)?.trim()).toMatch(
      /^Warning: idiom check --gate: not covered: .*continuing because --deferred warn was selected\.$/,
    );
    expect(response.err).toMatch(/^Timing: .*slowest: /m);
    const audit = await readFile(join(f.directory, "audit.txt"), "utf8");
    expect(audit).toContain("/r1");
    expect(audit).not.toContain("/r0");
    expect(
      await readFile(output.checks[0].summary.reportPath, "utf8"),
    ).toContain("### Build gate");
  } finally {
    await f.cleanup();
  }
}, 120_000);

test("a responsive change widens to every viewport; the over-budget plan trims and reports it", async () => {
  const f = await changedFixture(cardFiles);
  try {
    await widen(f);
    await f.write(
      "components/Card.module.css",
      ".card { color: red; }\n@media (max-width: 500px) { .card { color: blue; } }\n",
    );
    const wide = await planGate({
      project: f.directory,
      budgetMs: 3_600_000,
      dependencies: {
        readHost: () => ({
          load: [0, 0, 0] as [number, number, number],
          coreCount: 11,
        }),
      },
    });
    if (wide.skipped) throw new Error(wide.line);
    expect(wide.tuples.map((tuple) => tuple.viewport)).toEqual([
      "wide",
      "narrow",
    ]);
    const response = await cli(f.directory, [
      "--gate",
      "--budget",
      "10s",
      "--json",
      "--fail-on",
      "never",
    ]);
    // No baseline and no time to capture the base: nothing to compare with,
    // and no stored capture shows the surface. A verdict (3), not a break (2).
    expect(response.status, response.err).toBe(3);
    expect(response.errLines[0]).toMatch(
      /^idiom check --gate: not covered: components\/Card\.module\.css .*; also no baseline for site /,
    );
    const output = JSON.parse(response.out);
    expect(output.verdict).toBe("not-covered");
    expect(output.unjudgedFlows).toEqual(["site"]);
    expect(output.conditions).toContainEqual(
      expect.objectContaining({ key: "baseline:site", verdict: "unjudged" }),
    );
    expect(output.conditions).toContainEqual(
      expect.objectContaining({ key: "coverage", verdict: "not-covered" }),
    );
    expect(output.gate.budgetMs).toBe(10_000);
    expect(
      output.gate.skippedWork.map((skip: { kind: string }) => skip.kind),
    ).toContain("viewport");
    expect(response.err).toMatch(/skipped: viewport site @ narrow/);
    expect(output.checks[0].summary.coverage.selectedTuples).toBe(1);
    expect(output.checks[0].summary.gate.skippedWork.length).toBeGreaterThan(0);
  } finally {
    await f.cleanup();
  }
}, 60_000);

test("reuse-server captures a running server and never starts one", async () => {
  const f = await changedFixture(cardFiles);
  // A committed baseline: the unstartable base worktree is never captured.
  const recorded = await run(
    ["node", "idiom", "--project", f.directory, "baseline", "record", "site"],
    { stdout: () => undefined, stderr: () => undefined },
  );
  expect(recorded).toBe(0);
  await f.commit("record baseline");
  const project = JSON.parse(
    await readFile(join(f.directory, ".idiom/project.json"), "utf8"),
  );
  const server = await spawnFixtureServer(
    join(import.meta.dirname, "fixtures/faster-checks/server.mjs"),
    {
      env: { PORT: String(f.port), AUDIT_FILE: join(f.directory, "audit.txt") },
    },
  );
  try {
    for (let i = 0; i < 100; i++) {
      if (await serverAnswers(project.server.readyUrl)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // A start command that cannot run proves capture never starts it.
    project.server.start = 'node -e "process.exit(3)"';
    project.server.build = 'node -e "process.exit(4)"';
    await writeFile(
      join(f.directory, ".idiom/project.json"),
      JSON.stringify(project),
    );
    await f.commit("unstartable server");
    await f.write(
      "components/Card.module.css",
      ".card { color: rgb(1, 2, 3); }\n",
    );
    const response = await cli(f.directory, [
      "--gate",
      "--reuse-server",
      "--json",
      "--fail-on",
      "never",
      "--deferred",
      "warn",
    ]);
    expect(response.status, response.err).toBe(0);
    const output = JSON.parse(response.out);
    expect(output.gate.server).toMatchObject({
      mode: "reused",
      verified: false,
    });
    expect(response.errLines[1]).toContain("server reused (unverified:");
    expect(output.checks[0].summary.timings.start.status).toBe("reused");
    expect(output.checks[0].summary.timings.build.status).toBe("reused");
    expect(output.gate.timing.phases.serverStart.status).toBe("reused");
  } finally {
    await server.stop();
    await f.cleanup();
  }
}, 60_000);

test("every plain check ends with the Timing line and carries the breakdown in --json", async () => {
  const f = await changedFixture({});
  try {
    const response = await cli(f.directory, [
      "site",
      "--json",
      "--fail-on",
      "never",
    ]);
    expect(response.status, response.err).toBe(0);
    const summary = JSON.parse(response.out);
    expect(summary.timing).toMatchObject({
      probeIncludedInCapture: true,
      phases: {
        build: { status: "measured" },
        serverStart: { status: "measured" },
        capture: { status: "measured" },
      },
    });
    expect(summary.timing.totalMs).toBeGreaterThan(0);
    expect(response.errLines.at(-1)?.trim()).toMatch(
      /^Timing: [\d.hms]+ — build [^,]+, server start [^,]+, capture [^,]+, checks [^;]+; slowest: (build|server start|capture|probe|checks)$/,
    );
  } finally {
    await f.cleanup();
  }
}, 60_000);

test("the changed region is measured from the base: a second gate round still clicks what the change restyled", async () => {
  // The server renders Card.module.css into the page, so the stylesheet
  // change really restyles the submit (an ordinary, region-skippable control).
  const f = await changedFixture({
    ...cardFiles,
    "server.mjs": `import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
createServer(async (req, res) => {
  const css = await readFile(new URL("./components/Card.module.css", import.meta.url), "utf8");
  res.setHeader("Content-Type", "text/html");
  res.end(\`<!doctype html><html lang="en"><title>Region</title><style>\${css}</style><body><main><form onsubmit="return false"><button class="card" type="submit">Apply</button></form></main></body></html>\`);
}).listen(Number(process.env.PORT), "127.0.0.1");
`,
  });
  try {
    const path = join(f.directory, ".idiom/project.json");
    const project = JSON.parse(await readFile(path, "utf8"));
    project.server.start = fixtureCommand(join(f.directory, "server.mjs"));
    project.checks.probe = { enabled: true, waitMs: 0 };
    await writeFile(path, JSON.stringify(project));
    const base = await f.commit("probe on");
    const full = await cli(f.directory, ["site", "--fail-on", "never"]);
    expect(full.status, full.err).toBe(0);
    await f.write(
      "components/Card.module.css",
      ".card { color: rgb(200, 10, 10); }\n",
    );
    const submit = async (response: Awaited<ReturnType<typeof cli>>) => {
      expect(response.status, response.err).toBe(0);
      const output = JSON.parse(response.out);
      const run = dirname(output.checks[0].summary.reportPath);
      const observations = JSON.parse(
        await readFile(join(run, "s1", "wide", "observations.json"), "utf8"),
      );
      expect(observations.probe.results.length).toBeGreaterThan(0);
      return {
        region: output.gate.plan.states[0]?.region?.runId,
        result: observations.probe.results.find(
          (result: { name?: string }) => result.name === "Apply",
        ),
      };
    };
    const gate = ["--gate", "--changed", base, "--json", "--fail-on", "never"];
    const first = await submit(await cli(f.directory, gate));
    expect(first.region).toBeDefined();
    expect(first.result).toBeDefined();
    expect(first.result?.status).not.toBe("not-reached");
    // Round 2, same change: the dirty round-1 run must not become the
    // reference, or the restyled submit would match it and go unclicked.
    const second = await submit(await cli(f.directory, gate));
    expect(second.region).toBe(first.region);
    expect(second.result).toBeDefined();
    expect(second.result?.status).not.toBe("not-reached");
    expect(second.result?.skipped ?? "").not.toContain("gate: unchanged");
  } finally {
    await f.cleanup();
  }
}, 120_000);

test("--plan-only prints the plan or the skip and never starts a server or capture", async () => {
  const f = await changedFixture(cardFiles);
  try {
    await f.write(
      "components/Card.module.css",
      ".card { color: rgb(200, 10, 10); }\n",
    );
    const plan = await planGate({
      project: f.directory,
      dependencies: {
        readHost: () => ({
          load: [0, 0, 0] as [number, number, number],
          coreCount: 11,
        }),
      },
    });
    if (plan.skipped) throw new Error(plan.line);
    expect(plan.flows).toEqual(["site"]);
    expect(plan.allFlows).toEqual(["site"]);
    const response = await cli(f.directory, [
      "--gate",
      "--plan-only",
      "--json",
    ]);
    expect(response.status, response.err).toBe(0);
    const output = JSON.parse(response.out);
    gatePlanOnlyForm.parse(output);
    expect(output.gate).toMatchObject({
      planOnly: true,
      plan: { flows: ["site"], allFlows: ["site"] },
    });
    expect(output.gate.line).toContain("idiom check --gate: 1 state");
    expect(output.gate.plan.execution).toBeUndefined();
    const text = await cli(f.directory, ["--gate", "--plan-only"]);
    expect(text.status, text.err).toBe(0);
    expect(text.out).toContain("idiom check --gate: 1 state");
    expect(text.err).toBe("");
    await expect(access(join(f.directory, "audit.txt"))).rejects.toThrow();
    await f.commit("styled");
    const skipped = await cli(f.directory, [
      "--gate",
      "--plan-only",
      "--changed",
      "HEAD",
      "--json",
    ]);
    expect(skipped.status, skipped.err).toBe(0);
    expect(JSON.parse(skipped.out).gate).toMatchObject({
      skipped: true,
      allFlows: ["site"],
      line: expect.stringMatching(
        /^no UI changes since [0-9a-f]{12}; skipped$/,
      ),
    });
    const rejected = await cli(f.directory, ["site", "--plan-only"]);
    expect(rejected.status).not.toBe(0);
    expect(rejected.err).toContain("--plan-only requires --gate");
  } finally {
    await f.cleanup();
  }
}, 60_000);

test("a gate whose app cannot start exits 2 with one app-start line, and doctor's store lists it", async () => {
  const f = await changedFixture(cardFiles);
  try {
    const path = join(f.directory, ".idiom/project.json");
    const project = JSON.parse(await readFile(path, "utf8"));
    project.server.start = fixtureEvalCommand("process.exit(3)");
    project.server.build = "node -e 0";
    await writeFile(path, JSON.stringify(project));
    await f.commit("a server that exits at once");
    await f.write(
      "components/Card.module.css",
      ".card { color: rgb(4, 5, 6); }\n",
    );
    const response = await cli(f.directory, ["--gate", "--fail-on", "major"]);
    expect(response.status, response.err).toBe(2);
    const lines = response.errLines
      .map((line) => line.trim())
      .filter((line) => line.startsWith("idiom gate: "));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^idiom gate: app-start: site: server failed to start: .* — fix: .*idiom doctor site\b/,
    );
    expect(response.err).not.toMatch(/^Fix: /m);
    const open = await openConditions(
      await conditionStorePath({ projectDirectory: f.directory }),
    );
    expect(open).toEqual([
      expect.objectContaining({ key: "app-start", mode: "gate", runs: 1 }),
    ]);
  } finally {
    await f.cleanup();
  }
}, 60_000);

test("a change no captured state renders is a loud coverage gap, not a silent pass", async () => {
  const f = await changedFixture({
    ...cardFiles,
    "components/Unused.tsx":
      'export function Unused() { return <aside className="unused-panel">a</aside>; }\n',
  });
  try {
    const seed = await cli(f.directory, ["site", "--fail-on", "never"]);
    expect(seed.status, seed.err).toBe(0);
    await f.commit("seed");
    await f.write(
      "components/Unused.tsx",
      'export function Unused() { return <aside className="unused-panel">b</aside>; }\n',
    );
    const response = await cli(f.directory, ["--gate", "--plan-only"]);
    expect(response.status, response.err).toBe(0);
    expect(response.out).toContain(
      "surface: components/Unused.tsx: <Unused> .unused-panel",
    );
    expect(response.out).toMatch(
      /warning: coverage gap: no captured state renders the changed surface of components\/Unused\.tsx \(<Unused> \.unused-panel\); 2 state\(s\) had captures/,
    );
    expect(response.out).toMatch(/site\/s0 \(fallback\): .*surface absent/);
    const json = await cli(f.directory, ["--gate", "--plan-only", "--json"]);
    const plan = JSON.parse(json.out).gate.plan;
    expect(plan.coverageGap).toEqual({
      files: ["components/Unused.tsx"],
      tokens: ["<Unused>", ".unused-panel"],
      statesWithEvidence: 2,
      statesWithoutEvidence: [],
    });
    expect(
      plan.states.map((state: { surface: unknown }) => state.surface),
    ).toEqual([
      expect.objectContaining({ status: "absent" }),
      expect.objectContaining({ status: "absent" }),
    ]);
  } finally {
    await f.cleanup();
  }
}, 120_000);

test("a coverage gap names the draft state that opens the matching drawer", async () => {
  const drawer = (text: string) =>
    `export function SettingsDrawer() { return <aside className="settings-rows">${text}</aside>; }\n`;
  const f = await changedFixture({
    ...cardFiles,
    "components/SettingsDrawer.tsx": drawer("a"),
    "server.mjs": `import { createServer } from "node:http";
createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(\`<!doctype html><html lang="en"><title>Drawer</title><body><main><h1>\${req.url}</h1><button type="button" aria-expanded="false" aria-controls="settings-drawer">Settings</button><aside id="settings-drawer" hidden><a href="#rows">Rows</a><p>Row alignment</p></aside></main></body></html>\`);
}).listen(Number(process.env.PORT), "127.0.0.1");
`,
  });
  try {
    const path = join(f.directory, ".idiom/project.json");
    const project = JSON.parse(await readFile(path, "utf8"));
    project.server.start = fixtureCommand(join(f.directory, "server.mjs"));
    await writeFile(path, JSON.stringify(project));
    await f.commit("drawer server");
    const seed = await cli(f.directory, ["site", "--fail-on", "never"]);
    expect(seed.status, seed.err).toBe(0);
    await f.commit("seed");
    await f.write("components/SettingsDrawer.tsx", drawer("b"));

    const coverage: string[] = [];
    await run(
      [
        "node",
        "idiom",
        "--project",
        f.directory,
        "coverage",
        "--states",
        "--json",
      ],
      { stdout: (value) => coverage.push(value), stderr: () => {} },
    );
    const unrevealed = JSON.parse(coverage.join("\n")).flows[0].surfaces
      .unrevealed as Array<{ kind: string; suggestion: { id: string } }>;
    const expected = unrevealed.find((entry) => entry.kind === "disclosure");
    expect(expected).toBeDefined();
    const draft = expected?.suggestion;

    const json = await cli(f.directory, ["--gate", "--plan-only", "--json"]);
    expect(json.status, json.err).toBe(0);
    const suggestions = JSON.parse(json.out).gate.plan.coverageGap.suggestions;
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({ flow: "site", kind: "disclosure" });
    expect(suggestions[0].draft).toEqual(draft);

    const text = await cli(f.directory, ["--gate", "--plan-only"]);
    expect(text.out).toContain(`suggested: add state "${draft?.id}"`);
    expect(text.out).toContain(
      `site: add to "states": ${JSON.stringify(draft)}`,
    );

    const doctor = async (json: boolean) => {
      const out: string[] = [];
      await run(
        [
          "node",
          "idiom",
          "--project",
          f.directory,
          "doctor",
          "--gate",
          ...(json ? ["--json"] : []),
        ],
        { stdout: (value) => out.push(value), stderr: () => {} },
      );
      return out.join("\n");
    };
    expect(await doctor(false)).toContain(
      `Suggested states:\n  site: add to "states": ${JSON.stringify(draft)}`,
    );
    const report = JSON.parse(await doctor(true));
    expect(
      report.problems.find(
        (problem: { kind: string }) => problem.kind === "not-covered",
      )?.fix,
    ).toMatch(new RegExp(`^add state "${draft?.id}" to flow site `));
  } finally {
    await f.cleanup();
  }
}, 120_000);

test("a component-only change the captures cannot name is unconfirmed, not a coverage gap", async () => {
  const card = (text: string) =>
    `import { cn } from '../lib/cn';\nexport function Card({ className }: { className?: string }) {\n  return <div className={cn('card', className)}>${text}</div>;\n}\n`;
  const f = await changedFixture({
    "lib/cn.ts":
      "export const cn = (...names: unknown[]) => names.filter(Boolean).join(' ');\n",
    "components/Card.tsx": card("a"),
    "app/r1/page.tsx":
      "import { Card } from '../../components/Card';\nexport default function Page() { return <main><Card /></main>; }\n",
  });
  try {
    const seed = await cli(f.directory, ["site", "--fail-on", "never"]);
    expect(seed.status, seed.err).toBe(0);
    await f.commit("seed");
    await f.write("components/Card.tsx", card("b"));
    const response = await cli(f.directory, ["--gate", "--plan-only"]);
    expect(response.status, response.err).toBe(0);
    expect(response.out).toContain("surface: components/Card.tsx: <Card>");
    expect(response.out).toMatch(
      /site\/s1 \(import\): .*surface unknown \(the capture's inventory carries no component names\)/,
    );
    expect(response.out).toContain(
      "surface unconfirmed for components/Card.tsx (<Card>): the capture's inventory carries no component names",
    );
    expect(response.out).not.toContain("coverage gap");
    const json = await cli(f.directory, ["--gate", "--plan-only", "--json"]);
    const plan = JSON.parse(json.out).gate.plan;
    expect(plan.coverageGap).toBeUndefined();
    expect(
      plan.states.find((state: { state: string }) => state.state === "s1")
        .surface,
    ).toMatchObject({ status: "unknown" });
  } finally {
    await f.cleanup();
  }
}, 120_000);
