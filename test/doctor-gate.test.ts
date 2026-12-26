import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { run } from "../src/cli.js";
import { gateDoctorProblems, gateDoctorVerdict } from "../src/doctor/gate.js";
import {
  classifyGateCommand,
  readGateWiring,
  wrapperProbeCommand,
} from "../src/doctor/gate-wiring.js";
import { doctorGateJsonContract } from "../src/interface/contracts.js";
import { changedFixture } from "./changed-support.js";
import { nameRulings } from "./ruling-support.js";
import { AUTOBUILD_2_CONFIG } from "./support/autobuild-2-config.js";
import { fixtureEvalCommand } from "./support/fixture-server.js";
import { removeTempDirectory } from "./support/temp-directory.js";

const host = {
  readHost: () => ({
    load: [0, 0, 0] as [number, number, number],
    coreCount: 11,
  }),
};

async function doctor(directory: string, flags: string[]) {
  const out: string[] = [],
    err: string[] = [];
  const status = await run(
    ["node", "idiom", "--project", directory, "doctor", ...flags],
    {
      stdout: (value) => out.push(value),
      stderr: (value) => err.push(value),
      review: { capture: host },
    },
  );
  const text = out.join("\n").trimEnd();
  return { status, out: text, lines: text.split("\n"), err: err.join("\n") };
}
const json = async (directory: string, flags: string[] = []) => {
  const result = await doctor(directory, ["--gate", "--json", ...flags]);
  return {
    status: result.status,
    report: doctorGateJsonContract.parse(JSON.parse(result.out)),
  };
};

// A component whose changed code names no class or component: the plan
// selects its route's state without a coverage gap.
const labelFiles = {
  "components/label.ts": "export const label = 'a';\n",
  "components/Card.tsx":
    "import { label } from './label';\nexport function Card() { return <div>{label}</div>; }\n",
  "app/r1/page.tsx":
    "import { Card } from '../../components/Card';\nexport default function Page() { return <main><Card /></main>; }\n",
};
const wired = (command: string) =>
  `[commands]\nidiom-check = ${JSON.stringify(command)}\n\n[verify]\nsteps = ["idiom-check"]\n\n[verify.idiom-check]\nkind = "check"\ncommand = "idiom-check"\n`;
const CLI = "idiom check --gate --fail-on major --deferred warn";
const REFUSAL =
  "Use validate, capture, or review; check is not available in builds.";

async function fixture(
  autobuild: string | undefined,
  files: Record<string, string> = {},
) {
  const f = await changedFixture({
    ...labelFiles,
    ...(autobuild === undefined ? {} : { "autobuild.toml": autobuild }),
    ...files,
  });
  await f.write("components/label.ts", "export const label = 'b';\n");
  return f;
}

test("a wrapper that refuses check is reported verbatim, with a fix", async () => {
  const f = await fixture(
    wired("node scripts/idiom.mjs check --gate --fail-on major"),
    {
      "scripts/idiom.mjs": `if (process.argv.includes("check")) { console.error(${JSON.stringify(REFUSAL)}); process.exit(1); }\n`,
    },
  );
  try {
    const text = await doctor(f.directory, ["--gate"]);
    expect(text.status).toBe(1);
    expect(text.out).toContain(
      "autobuild.toml [commands].idiom-check: node scripts/idiom.mjs check --gate --fail-on major (wrapper: scripts/idiom.mjs)",
    );
    expect(text.lines.at(-2)).toBe(
      `gate: wrapper refuses check (scripts/idiom.mjs: "${REFUSAL}")`,
    );
    expect(text.lines.at(-1)).toMatch(/^Fix: .*\[commands\]\.idiom-check/);
    expect(text.err).toContain("gate: wrapper refuses check");
    const { status, report } = await json(f.directory);
    expect(status).toBe(1);
    expect(report.verdict.kind).toBe("wrapper-refuses");
    expect(report.wrapper).toMatchObject({
      command:
        "node scripts/idiom.mjs check --gate --fail-on major --plan-only",
      outcome: "refuses",
      exitCode: 1,
      message: REFUSAL,
    });
  } finally {
    await f.cleanup();
  }
});

test("a wrapper that accepts the probe falls through to the plan", async () => {
  const f = await fixture(wired("node scripts/ok.mjs"), {
    "scripts/ok.mjs": "process.exit(0);\n",
  });
  try {
    const { report } = await json(f.directory);
    expect(report.wrapper).toMatchObject({
      outcome: "accepts",
      command: "node scripts/ok.mjs check --gate --plan-only",
    });
    expect(report.verdict.kind).toBe("ready");
  } finally {
    await f.cleanup();
  }
});

test("a changed route no state covers is not covered, even when the gate would skip", async () => {
  const f = await changedFixture({ "autobuild.toml": wired(CLI) });
  try {
    await f.write(
      "app/r9/page.tsx",
      "export default function Page() { return <main />; }\n",
    );
    const text = await doctor(f.directory, ["--gate"]);
    expect(text.status).toBe(1);
    expect(text.out).toContain("  app/r9/page.tsx: not covered");
    expect(text.lines.at(-2)).toBe("gate: not covered: app/r9/page.tsx");
    expect(text.lines.at(-1)).toMatch(/^Fix: add a state whose url renders/);
    const { report } = await json(f.directory);
    expect(report.plan).toMatchObject({ notCovered: ["app/r9/page.tsx"] });
  } finally {
    await f.cleanup();
  }
});

test("an estimate over the budget is reported with the numbers", async () => {
  const f = await fixture(wired(CLI));
  try {
    const path = join(f.directory, ".idiom/project.json");
    const project = JSON.parse(await readFile(path, "utf8"));
    project.checks.gate = { budgetMs: 1000 };
    await writeFile(path, JSON.stringify(project));
    const text = await doctor(f.directory, ["--gate"]);
    expect(text.status).toBe(1);
    expect(text.lines.at(-2)).toMatch(
      /^gate: over budget \(est\. \S+ of 1\.0s budget\)$/,
    );
    expect(text.lines.at(-1)).toMatch(/^Fix: raise checks\.gate\.budgetMs/);
    const { report } = await json(f.directory);
    expect(report.plan).toMatchObject({ overBudget: true, budgetMs: 1000 });
    expect(
      "estimateMs" in report.plan ? report.plan.estimateMs : 0,
    ).toBeGreaterThan(1000);
  } finally {
    await f.cleanup();
  }
});

test("a ready gate names its states; a non-UI change says the gate skips", async () => {
  const f = await fixture(wired(CLI));
  try {
    const text = await doctor(f.directory, ["--gate"]);
    expect(text.status, text.out).toBe(0);
    expect(text.out).toContain("Selected: site/s1 (import)");
    expect(text.lines.at(-1)).toMatch(
      /^gate: ready \(1 state, est\. \S+ of 3m00s\)$/,
    );
    const { status, report } = await json(f.directory);
    expect(status).toBe(0);
    expect(report.ready).toBe(true);
    expect(report.plan).toMatchObject({
      states: [{ flow: "site", state: "s1", rank: "import" }],
      baselines: [{ flow: "site", comparison: "base-capture" }],
    });
    await f.commit("label");
    await f.write("README.md", "# changed\n");
    const skip = await doctor(f.directory, ["--gate"]);
    expect(skip.status).toBe(0);
    expect(skip.lines.at(-1)).toMatch(
      /^gate: ready \(no UI changes since \w+; the gate skips\)$/,
    );
  } finally {
    await f.cleanup();
  }
});

test("no Autobuild step and no Action is not wired; gate-only flags need --gate", async () => {
  const f = await fixture(undefined);
  try {
    const text = await doctor(f.directory, ["--gate"]);
    expect(text.status).toBe(1);
    expect(text.lines.slice(-2)).toEqual([
      "gate: not wired (no idiom-check step in autobuild.toml and no workflow uses the Idiom Action)",
      "Fix: idiom init --wire",
    ]);
    for (const flags of [["--start"], ["--changed", "HEAD"]]) {
      const refused = await doctor(f.directory, flags);
      expect(refused.status).toBe(1);
      expect(refused.err).toContain(`${flags[0]} requires --gate`);
    }
  } finally {
    await f.cleanup();
  }
});

test("gate commands classify as the Idiom CLI or a wrapper", async () => {
  for (const command of [
    "idiom check --gate --fail-on major",
    "npx @mattskilly/idiom check --gate",
    "FOO=1 idiom check --gate",
    "node node_modules/@mattskilly/idiom/build/cli.js check --gate",
  ])
    expect(classifyGateCommand(command), command).toEqual({
      resolves: "idiom-cli",
      runsGate: true,
    });
  expect(classifyGateCommand("idiom check site")).toEqual({
    resolves: "idiom-cli",
    runsGate: false,
  });
  expect(classifyGateCommand("bun scripts/idiom.ts check --gate")).toEqual({
    resolves: "wrapper",
    runsGate: true,
    label: "scripts/idiom.ts",
  });
  expect(classifyGateCommand("node scripts/site-gate.mjs")).toMatchObject({
    resolves: "wrapper",
    label: "scripts/site-gate.mjs",
  });
  expect(wrapperProbeCommand("w check --gate")).toBe(
    "w check --gate --plan-only",
  );
  expect(wrapperProbeCommand("w check")).toBe("w check --gate --plan-only");
  expect(wrapperProbeCommand("w")).toBe("w check --gate --plan-only");
});

test("a workflow using the Idiom Action counts as wiring", async () => {
  const f = await changedFixture({
    ".github/workflows/idiom.yml":
      "jobs:\n  gate:\n    steps:\n      - uses: mattskilly/idiom@v0.26.2\n",
  });
  try {
    expect((await readGateWiring(f.directory)).sources).toEqual([
      {
        source: "github-action",
        path: ".github/workflows/idiom.yml",
        command: "uses: mattskilly/idiom@v0.26.2",
        resolves: "idiom-cli",
        runsGate: true,
      },
    ]);
  } finally {
    await f.cleanup();
  }
});

test("the first failing condition is the verdict; every one stays in problems", () => {
  const plan = {
    base: "abc",
    skipped: false,
    changedUiFiles: [],
    flows: ["site"],
    states: [{ flow: "site", state: "s1", rank: "route" }],
    notCovered: ["a.tsx", "b.tsx", "c.tsx", "d.tsx"],
    estimateMs: 400_000,
    budgetMs: 180_000,
    overBudget: true,
    skippedWork: 0,
    baselines: [{ flow: "site", baseline: false, comparison: "none" }],
  };
  const problems = gateDoctorProblems({
    wiring: { sources: [], problems: [] },
    plan,
    server: { ok: false, ms: 10, failure: { step: "ready", detail: "503" } },
  });
  expect(problems.map((problem) => problem.kind)).toEqual([
    "not-wired",
    "server",
    "not-covered",
    "over-budget",
    "unjudged",
  ]);
  expect(problems[2]?.line).toBe(
    "gate: not covered: a.tsx, b.tsx, c.tsx, +1 more",
  );
  expect(gateDoctorVerdict(problems, plan).kind).toBe("not-wired");
  expect(
    gateDoctorVerdict(
      gateDoctorProblems({
        wiring: { sources: [], problems: [] },
        plan: { error: "no flow" },
      }),
      { error: "no flow" },
    ).line,
  ).toBe("gate: cannot plan (no flow)");
});

test("--start times the configured server, and reports one that does not start", async () => {
  const f = await fixture(wired(CLI));
  try {
    // Plain doctor fails on an unreadable ruling; it does not stop the server.
    await nameRulings(f.directory, [1]);
    const started = await json(f.directory, ["--start"]);
    expect(started.status).toBe(0);
    expect(started.report.server).toMatchObject({ ok: true });
    expect(started.report.server?.ms).toBeGreaterThan(0);
    const path = join(f.directory, ".idiom/project.json");
    const project = JSON.parse(await readFile(path, "utf8"));
    project.server.start = fixtureEvalCommand("process.exit(3)");
    await writeFile(path, JSON.stringify(project));
    const text = await doctor(f.directory, ["--gate", "--start"]);
    expect(text.status).toBe(1);
    expect(text.lines.find((line) => line.startsWith("gate: "))).toMatch(
      /^gate: server does not start \(/,
    );
  } finally {
    await f.cleanup();
  }
}, 60_000);

test("on Autobuild 2 the gate is the [verify].commands entry", async () => {
  const root = await mkdtemp(join(tmpdir(), "idiom-gate-2-"));
  onTestFinished(() => removeTempDirectory(root));
  const plan = { error: "unused" };
  const line = async () => {
    const wiring = await readGateWiring(root);
    const problem = gateDoctorProblems({ wiring, plan }).find(
      ({ kind }) => kind === "not-wired",
    );
    return { wiring, problem };
  };
  for (const [path, fix] of [
    [
      ".autobuild/autobuild.toml",
      `add "${CLI}" to [verify].commands in .autobuild/autobuild.toml`,
    ],
    [
      "autobuild.toml",
      `add "${CLI}" to [verify].commands in autobuild.toml, or idiom init --wire`,
    ],
  ] as const) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), AUTOBUILD_2_CONFIG);
    expect((await line()).problem).toMatchObject({
      line: "gate: not wired (no Idiom gate in [verify].commands and no workflow uses the Idiom Action)",
      fix,
    });
    await writeFile(
      join(root, path),
      `[verify]\ncommands = ["npm test", "${CLI}"]\n`,
    );
    const wired = await line();
    expect(wired.problem).toBeUndefined();
    expect(wired.wiring.sources).toEqual([
      {
        source: "autobuild",
        path,
        command: CLI,
        resolves: "idiom-cli",
        runsGate: true,
        schema: "2.x",
      },
    ]);
  }
});
