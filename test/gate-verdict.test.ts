import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  createFixFixture,
  type FixFixture,
} from "../scripts/idiom-fix-fixture.mjs";
import { run } from "../src/cli.js";
import { checkGateJsonContract } from "../src/interface/surfaces.js";
import { latestReceiptRecord } from "../src/receipt/record.js";
import { conditionStorePath, openConditions } from "../src/unattended/store.js";
import { changedFixture } from "./changed-support.js";
import { fixtureCommand } from "./support/fixture-server.js";

const gateRanForm = checkGateJsonContract.options[2];

async function idiom(directory: string, args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const status = await run(["node", "idiom", "--project", directory, ...args], {
    cwd: directory,
    stdout: (value) => out.push(value),
    stderr: (value) => err.push(value),
  });
  const errText = err.join("\n");
  return {
    status,
    out: out.join("\n"),
    err: errText,
    // The tested commit comes first (check-tested.test.ts); the gate's own follow.
    errLines: errText
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("tested: ")),
  };
}

const storeOf = async (directory: string) =>
  openConditions(await conditionStorePath({ projectDirectory: directory }));

// The orders fixture: a committed baseline, and a build branch whose toolbar
// change plants a major spacing regression in a state that renders it.
let fixture: FixFixture;

beforeAll(async () => {
  fixture = await createFixFixture({
    idiom,
    start: fixtureCommand(join("server.mjs")),
  });
}, 120_000);
afterAll(async () => {
  await fixture?.cleanup();
});

const baselineFile = () =>
  join(fixture.directory, ".idiom", "baselines", "orders.json");

test("a regression against a baseline still exits 1, with no verdict", async () => {
  const response = await idiom(fixture.directory, [
    "check",
    "--gate",
    "--fail-on",
    "major",
    "--json",
  ]);
  expect(response.status, response.err).toBe(1);
  const output = JSON.parse(response.out);
  gateRanForm.parse(output);
  expect(output.verdict).toBeUndefined();
  expect(output.unjudgedFlows).toBeUndefined();
  expect(response.err).toMatch(/check failed: \d+ new\/open finding\(s\)/);
  expect(response.err).not.toContain("unjudged");
}, 120_000);

test("no baseline and no base capture: open majors do not gate; exit 3, or a pass under --deferred warn", async () => {
  const { directory, git } = fixture;
  const saved = await readFile(baselineFile(), "utf8");
  await rm(baselineFile());
  try {
    const handoff = join(directory, ".ab", "verdict-handoff");
    const args = [
      "check",
      "--gate",
      "--fail-on",
      "major",
      "--budget",
      "10s",
      "--json",
    ];
    const response = await idiom(directory, [...args, "--handoff", handoff]);
    expect(response.status, response.err).toBe(3);
    expect(
      (await latestReceiptRecord(join(directory, ".idiom/reports")))?.record,
    ).toMatchObject({ outcome: "not-judged", gate: { exitCode: 3 } });
    expect(response.errLines[0]).toMatch(
      /^idiom check --gate: unjudged: no baseline for orders .* — fix: idiom baseline advance orders/,
    );
    expect(response.errLines.at(-1)).toBe(response.errLines[0]);
    expect(response.err).not.toContain("check failed:");
    expect(response.err).not.toMatch(/^idiom gate: baseline:/m);
    const output = JSON.parse(response.out);
    gateRanForm.parse(output);
    expect(output).toMatchObject({
      verdict: "unjudged",
      unjudgedFlows: ["orders"],
      verdictReason: expect.stringContaining("no baseline for orders"),
    });
    expect(output.notCoveredFiles).toBeUndefined();
    expect(output.gate.comparisons.orders.mode).toBe("none");
    // The open major is still reported; it just does not gate.
    expect(
      output.checks[0].summary.findings.some(
        (finding: { severity: string }) => finding.severity === "major",
      ),
    ).toBe(true);
    expect(output.conditions).toEqual([
      expect.objectContaining({ key: "baseline:orders", verdict: "unjudged" }),
    ]);
    // The fix step gets no ungated targets.
    expect(output.handoff).toMatchObject({ targets: 0 });
    const round = JSON.parse(
      await readFile(join(handoff, "round-0", "handoff.json"), "utf8"),
    );
    expect(round.targets).toEqual([]);
    const stored = await storeOf(directory);
    expect(stored).toContainEqual(
      expect.objectContaining({
        key: "baseline:orders",
        verdict: "unjudged",
        line: expect.stringContaining("gate verdict unjudged"),
      }),
    );
    const doctor = await idiom(directory, ["doctor", "--json"]);
    expect(JSON.parse(doctor.out).conditions).toContainEqual(
      expect.objectContaining({ key: "baseline:orders", verdict: "unjudged" }),
    );

    const warned = await idiom(directory, [...args, "--deferred", "warn"]);
    expect(warned.status, warned.err).toBe(0);
    expect(
      (await latestReceiptRecord(join(directory, ".idiom/reports")))?.record,
    ).toMatchObject({ outcome: "not-judged", gate: { exitCode: 0 } });
    expect(warned.err).toMatch(
      /^Warning: idiom check --gate: unjudged: .*continuing because --deferred warn was selected\.$/m,
    );
  } finally {
    await rm(join(directory, ".ab"), { recursive: true, force: true });
    await writeFile(baselineFile(), saved);
    await git("checkout", "--", ".");
  }
}, 240_000);

test("a stale baseline and no base capture is unjudged, not judged against the old record", async () => {
  const { directory, git, commit } = fixture;
  const projectPath = join(directory, ".idiom", "project.json");
  const before = (await git("rev-parse", "HEAD")).trim();
  const project = JSON.parse(await readFile(projectPath, "utf8"));
  // Changes the checks configuration hash, not what any check reports.
  project.checks.probe.flowBudgetMs = 9_000;
  await writeFile(projectPath, `${JSON.stringify(project, null, 2)}\n`);
  await commit("Retune the probe budget");
  try {
    const args = [
      "check",
      "--gate",
      "--fail-on",
      "major",
      "--budget",
      "10s",
      "--json",
    ];
    const response = await idiom(directory, args);
    expect(response.status, response.err).toBe(3);
    expect(response.errLines[0]).toMatch(
      /^idiom check --gate: unjudged: .*stale/,
    );
    expect(response.errLines[0]).toContain("idiom baseline advance orders");
    expect(response.err).not.toContain("check failed:");
    const output = JSON.parse(response.out);
    gateRanForm.parse(output);
    expect(output).toMatchObject({
      verdict: "unjudged",
      unjudgedFlows: ["orders"],
    });
    expect(output.gate.comparisons.orders).toMatchObject({
      mode: "none",
      stale: true,
    });
    expect(await storeOf(directory)).toContainEqual(
      expect.objectContaining({ key: "baseline:orders", verdict: "unjudged" }),
    );
    const warned = await idiom(directory, [...args, "--deferred", "warn"]);
    expect(warned.status, warned.err).toBe(0);
  } finally {
    await git("reset", "--quiet", "--hard", before);
  }
}, 240_000);

// A Card that s1 renders, and an Unused component no state renders.
const gapFiles = {
  "components/Card.module.css": ".card { color: red; }\n",
  "components/Card.tsx":
    "import styles from './Card.module.css';\nexport function Card() { return <div className={styles.card} />; }\n",
  "app/r1/page.tsx":
    "import { Card } from '../../components/Card';\nexport default function Page() { return <main><Card /></main>; }\n",
  "components/Unused.tsx":
    'export function Unused() { return <aside className="unused-panel">a</aside>; }\n',
};
const unused = (text: string) =>
  `export function Unused() { return <aside className="unused-panel">${text}</aside>; }\n`;

// s1 renders the Card's module class; nothing renders the Unused panel.
const gapServer = `import { createServer } from "node:http";
createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  const card = req.url === "/r1" ? '<div class="Card_card__x1y2">Card</div>' : "";
  res.end(\`<!doctype html><html lang="en"><title>Gap fixture</title><body><main><h1>\${req.url}</h1>\${card}</main></body></html>\`);
}).listen(Number(process.env.PORT), "127.0.0.1");
`;

async function seededGapFixture() {
  const f = await changedFixture(gapFiles);
  await f.write("server.mjs", gapServer);
  const projectPath = join(f.directory, ".idiom", "project.json");
  const project = JSON.parse(await readFile(projectPath, "utf8"));
  project.server.start = fixtureCommand(join(f.directory, "server.mjs"));
  await writeFile(projectPath, JSON.stringify(project));
  await f.commit("a server that renders the card");
  // The first check records the baseline and the captures the plan reads.
  const seed = await idiom(f.directory, [
    "check",
    "site",
    "--fail-on",
    "never",
  ]);
  expect(seed.status, seed.err).toBe(0);
  await f.commit("seed");
  return f;
}

test("a change no captured state renders is not covered: exit 3, nothing judged", async () => {
  const f = await seededGapFixture();
  try {
    await f.write("components/Unused.tsx", unused("b"));
    const args = ["check", "--gate", "--fail-on", "minor", "--json"];
    const response = await idiom(f.directory, args);
    expect(response.status, response.err).toBe(3);
    expect(response.errLines[0]).toMatch(
      /^idiom check --gate: not covered: components\/Unused\.tsx — no captured state renders the changed surface \(<Unused> \.unused-panel\); nothing was judged — fix: add a state that shows it/,
    );
    expect(response.errLines[0]).not.toContain("also no baseline");
    expect(response.err).not.toContain("check failed:");
    const output = JSON.parse(response.out);
    gateRanForm.parse(output);
    expect(output).toMatchObject({
      verdict: "not-covered",
      notCoveredFiles: ["components/Unused.tsx"],
    });
    expect(output.unjudgedFlows).toBeUndefined();
    expect(output.conditions).toEqual([
      expect.objectContaining({ key: "coverage", verdict: "not-covered" }),
    ]);
    expect(await storeOf(f.directory)).toContainEqual(
      expect.objectContaining({
        key: "coverage",
        cause: "coverage",
        verdict: "not-covered",
      }),
    );
    const warned = await idiom(f.directory, [...args, "--deferred", "warn"]);
    expect(warned.status, warned.err).toBe(0);
  } finally {
    await f.cleanup();
  }
}, 180_000);

test("not covered and no baseline (the dogfood run): exit 3, never 2; both conditions tagged", async () => {
  const f = await seededGapFixture();
  try {
    await rm(join(f.directory, ".idiom", "baselines", "site.json"));
    await f.commit("drop the baseline");
    await f.write("components/Unused.tsx", unused("b"));
    const args = [
      "check",
      "--gate",
      "--fail-on",
      "major",
      "--budget",
      "10s",
      "--json",
    ];
    const response = await idiom(f.directory, args);
    expect(response.status, response.err).toBe(3);
    expect(response.errLines[0]).toMatch(
      /^idiom check --gate: not covered: components\/Unused\.tsx .*; also no baseline for site .*idiom baseline advance site/,
    );
    expect(response.err).not.toMatch(/^idiom gate: baseline:/m);
    const output = JSON.parse(response.out);
    gateRanForm.parse(output);
    expect(output).toMatchObject({
      verdict: "not-covered",
      notCoveredFiles: ["components/Unused.tsx"],
      unjudgedFlows: ["site"],
    });
    for (const where of [output.conditions, await storeOf(f.directory)]) {
      expect(where).toContainEqual(
        expect.objectContaining({ key: "baseline:site", verdict: "unjudged" }),
      );
      expect(where).toContainEqual(
        expect.objectContaining({ key: "coverage", verdict: "not-covered" }),
      );
    }
    const warned = await idiom(f.directory, [...args, "--deferred", "warn"]);
    expect(warned.status, warned.err).toBe(0);
  } finally {
    await f.cleanup();
  }
}, 180_000);

test("partial coverage still judges the covered change and warns about the gap", async () => {
  const f = await seededGapFixture();
  try {
    await f.write("components/Unused.tsx", unused("b"));
    await f.write("components/Card.module.css", ".card { color: blue; }\n");
    const response = await idiom(f.directory, [
      "check",
      "--gate",
      "--fail-on",
      "never",
      "--json",
    ]);
    expect(response.status, response.err).toBe(0);
    expect(response.err).toMatch(
      /^warning: coverage gap: no captured state renders the changed surface of components\/Unused\.tsx/m,
    );
    expect(response.errLines[0]).toMatch(/^idiom check --gate: \d+ state/);
    const output = JSON.parse(response.out);
    gateRanForm.parse(output);
    expect(output.verdict).toBeUndefined();
    expect(output.notCoveredFiles).toBeUndefined();
    expect(output.checks[0].status).toBe("checked");
  } finally {
    await f.cleanup();
  }
}, 180_000);

test("receipt I/O failure preserves the gate failure and emits one receipt warning", async () => {
  const root = join(fixture.directory, ".idiom/reports/.receipts"),
    saved = `${root}-saved`;
  await rename(root, saved);
  try {
    await writeFile(root, "not a directory");
    const response = await idiom(fixture.directory, [
      "check",
      "--gate",
      "--fail-on",
      "major",
      "--json",
    ]);
    expect(response.status, response.err).toBe(1);
    expect(
      response.errLines.filter((line) =>
        line.includes("receipt could not be recorded"),
      ),
    ).toHaveLength(1);
    expect(response.err).toContain("check failed:");
  } finally {
    await rm(root, { force: true });
    await rename(saved, root);
  }
}, 120_000);
