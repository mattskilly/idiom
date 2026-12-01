import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildBaselineRecord } from "../src/baseline/record.js";
import { runCapture } from "../src/capture/run.js";
import {
  checksConfigFrom,
  runDeterministicChecks,
} from "../src/checks/registry.js";
import { run as runCli } from "../src/cli.js";
import { loadCaptureRun } from "../src/review/artifacts.js";
import { flowSchema } from "../src/schemas/flow.js";
import { projectSchema, type StressProfile } from "../src/schemas/project.js";
import { applyStressSubstitution } from "../src/stress/dom.js";
import { validateProject } from "../src/validation.js";
import { fixtureCommand } from "./support/fixture-server.js";

const server = join(import.meta.dirname, "fixtures/stress/server.mjs");
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "idiom-stress-"));
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve) =>
    reservation.listen(0, "127.0.0.1", resolve),
  );
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  return address.port;
}

async function stressRun(options: {
  label: string;
  states: string[];
  profiles: StressProfile[];
  stress?: Record<string, unknown>;
}) {
  const projectDirectory = join(directory, options.label);
  await mkdir(join(projectDirectory, ".idiom", "flows"), { recursive: true });
  const port = await freePort();
  const project = projectSchema.parse({
    version: 1,
    app: { name: "Fixture", framework: "other" },
    server: {
      build: "node -e 0",
      start: fixtureCommand(server),
      readyUrl: `http://127.0.0.1:${port}/card`,
      port,
      env: {},
    },
    viewports: [{ name: "desktop", width: 1440, height: 900 }],
    capture: { settleMs: 0 },
    checks: {
      probe: { enabled: false },
      ...(options.stress === undefined ? {} : { stress: options.stress }),
    },
    design: {},
    model: { provider: "anthropic", model: "unused" },
  });
  const flow = flowSchema.parse({
    id: "fixture",
    title: "Fixture",
    setup: [],
    intent: [],
    states: options.states.map((id) => ({
      id,
      description: id,
      url: `/${id}`,
      expect: { status: 200 },
    })),
  });
  await writeFile(
    join(projectDirectory, ".idiom", "project.json"),
    JSON.stringify(project),
  );
  await writeFile(
    join(projectDirectory, ".idiom", "flows", "fixture.json"),
    JSON.stringify(flow),
  );
  await writeFile(
    join(projectDirectory, ".gitignore"),
    "capture-*/\n.idiom/reports/\n",
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: projectDirectory,
      encoding: "utf8",
    }).trim();
  git("init", "-q", "-b", "main");
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
  const commit = git("rev-parse", "HEAD");
  const captured = await runCapture({
    projectDirectory,
    port,
    project,
    flow,
    out: `.idiom/reports/capture-${options.label}`,
    stress: options.profiles,
    dependencies: {
      snapshotSource: async () => ({ commit, dirty: false }),
      inheritedEnvironment: { PATH: process.env.PATH },
      readHost: () => ({
        load: [0, 0, 0] as [number, number, number],
        coreCount: 8,
      }),
      measureReadyUrl: async () => 1,
    },
  });
  const loaded = await loadCaptureRun({
    runDirectory: captured.runDirectory,
    expectedFlow: flow.id,
  });
  const record = loaded.record;
  if (record === undefined) throw new Error("no run record");
  const checks = runDeterministicChecks(
    loaded.tuples,
    record.selected.map(
      (tuple) => `${tuple.state}\0${tuple.viewport}\0${tuple.colorScheme}`,
    ),
    checksConfigFrom(project.checks),
  );
  const found = checks.candidates.map((entry) => ({
    state: entry.tuple.state,
    viewport: entry.tuple.viewport,
    profile: entry.tuple.stress?.profile,
    injection: entry.tuple.stress?.injection,
    rule: entry.candidate.rule,
    selector: entry.candidate.selectorHint,
  }));
  return { captured, loaded, record, found, projectDirectory };
}

const layoutRules = new Set([
  "idiom:text-clipped",
  "idiom:element-content-clipped",
  "idiom:document-horizontal-overflow",
  "idiom:text-occlusion",
  "idiom:elements-overlap",
]);

test("stress profiles catch what normal capture passes, labelled by profile, and leave pre-existing defects alone", async () => {
  const { captured, record, loaded, found, projectDirectory } = await stressRun(
    {
      label: "dom",
      states: ["card", "rtl", "zoom", "broken"],
      profiles: ["long-text", "rtl", "zoom-200"],
    },
  );
  expect(record.stress?.profiles).toEqual(["long-text", "rtl", "zoom-200"]);
  expect(
    record.viewports.find((v) => v.name === "stress-zoom-200-desktop"),
  ).toMatchObject({ width: 720, height: 450 });
  expect(loaded.tuples.filter((tuple) => tuple.stress)).toHaveLength(12);

  // The normal capture: only the deliberately broken label.
  const normal = found.filter(
    (entry) => entry.profile === undefined && layoutRules.has(entry.rule),
  );
  expect([...new Set(normal.map((entry) => entry.state))]).toEqual(["broken"]);

  // long-text: the card name clips, by DOM substitution.
  const longText = found.filter(
    (entry) => entry.state === "card" && entry.profile === "long-text",
  );
  expect(longText).toContainEqual(
    expect.objectContaining({
      injection: "dom",
      rule: "idiom:text-clipped",
      selector: expect.stringContaining("name"),
    }),
  );
  const cardDom = await readFile(
    join(
      captured.runDirectory,
      loaded.tuples
        .find(
          (tuple) =>
            tuple.state === "card" && tuple.stress?.profile === "long-text",
        )
        ?.artifactPaths.find((path) => path.endsWith("dom.html")) ?? "",
    ),
    "utf8",
  );
  expect(cardDom).toContain("AdaAdaAda Lovelace Ada Lovelace Ada Lovelace");
  expect(cardDom).toContain("<nav>");
  expect(cardDom).toContain("Nov 30, 2026");

  // rtl: the subject runs under the badge pinned with physical `right`.
  expect(
    found.filter(
      (entry) =>
        entry.state === "rtl" &&
        entry.profile === "rtl" &&
        layoutRules.has(entry.rule),
    ).length,
  ).toBeGreaterThan(0);

  // zoom-200: a 900px minimum overflows the halved viewport.
  expect(found).toContainEqual(
    expect.objectContaining({
      state: "zoom",
      profile: "zoom-200",
      injection: "viewport",
      rule: "idiom:document-horizontal-overflow",
    }),
  );
  expect(
    found.some(
      (entry) => entry.state === "zoom" && entry.profile === undefined,
    ),
  ).toBe(false);

  // Already broken: no stress tuple re-reports the clipped label.
  const brokenRules = new Set(
    normal.map((entry) => `${entry.rule}\0${entry.selector}`),
  );
  expect(
    found.filter(
      (entry) =>
        entry.state === "broken" &&
        entry.profile !== undefined &&
        brokenRules.has(`${entry.rule}\0${entry.selector}`),
    ),
  ).toEqual([]);

  // Reuse the evidence so this exercises check, reports and baseline handling
  // without another browser capture. One-off stress findings stay new.
  for (let attempt = 0; attempt < 2; attempt++) {
    const output: string[] = [];
    const errors: string[] = [];
    const code = await runCli(
      [
        "node",
        "idiom",
        "check",
        "fixture",
        "--project",
        projectDirectory,
        "--from",
        basename(captured.runDirectory),
        "--json",
        "--fail-on",
        "major",
      ],
      {
        stdout: (line) => output.push(line),
        stderr: (line) => errors.push(line),
      },
    );
    expect(code, errors.join("\n")).toBe(1);
    expect(output.join("\n"), errors.join("\n")).not.toBe("");
    const summary = JSON.parse(output.join("\n"));
    expect(summary.findings).toContainEqual(
      expect.objectContaining({
        stress: { profile: "long-text", injection: "dom" },
      }),
    );
  }
  const baseline = JSON.parse(
    await readFile(
      join(projectDirectory, ".idiom/baselines/fixture.json"),
      "utf8",
    ),
  );
  const recorded = baseline.records.flatMap(
    (record: { tuples: Array<{ viewport: string }> }) => record.tuples,
  );
  expect(recorded.length).toBeGreaterThan(0);
  expect(
    recorded.every(
      (tuple: { viewport: string }) => !tuple.viewport.startsWith("stress-"),
    ),
  ).toBe(true);
  const validated = await validateProject({
    project: projectDirectory,
    flow: "fixture",
  });
  validated.project.checks.stress = { gate: true };
  const gated = await buildBaselineRecord({
    validated,
    flow: validated.flows[0]!.flow,
    runDirectory: captured.runDirectory,
  });
  expect(
    gated.record.tuples.filter((tuple) => tuple.viewport.startsWith("stress-")),
  ).toHaveLength(12);
  const report = await readFile(
    join(captured.runDirectory, "report.md"),
    "utf8",
  );
  expect(report).toContain("stress: long-text (DOM substitution)");
}, 240_000);

test("a fixture hook replaces DOM substitution for the profiles it covers", async () => {
  const { captured, loaded, found } = await stressRun({
    label: "hook",
    states: ["card"],
    profiles: ["long-text"],
    stress: { fixture: { param: "stress" } },
  });
  expect(found).toContainEqual(
    expect.objectContaining({
      profile: "long-text",
      injection: "data",
      rule: "idiom:text-clipped",
    }),
  );
  const tuple = loaded.tuples.find((entry) => entry.stress !== undefined);
  const dom = await readFile(
    join(
      captured.runDirectory,
      tuple?.artifactPaths.find((path) => path.endsWith("dom.html")) ?? "",
    ),
    "utf8",
  );
  expect(dom).toContain("Bartholomew Featherstonehaugh-Worthington");
  expect(dom).not.toContain("AdaAdaAda");
}, 240_000);

test("DOM fallbacks preserve masked, editable and structural content", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<nav><ul><li>Home</li></ul></nav>
      <ul id="items"><li>Ada</li></ul><ul id="private"><li>Secret</li></ul>
      <input id="optional" value="Ada"><input id="required" required value="Ada">
      <textarea id="notes">Notes</textarea><div contenteditable><input value="Edit"></div>
      <p id="amount">-$12,000.50 and 42%</p><p id="date">2026-11-30 at 10:30</p>
      <p id="version">v1.2.3</p><code>123</code>`);
    await applyStressSubstitution(page, "huge-numbers", ["#private"]);
    expect(await page.locator("#amount").textContent()).toBe(
      "-$987,654,321.50 and 987,654,321%",
    );
    expect(await page.locator("#date").textContent()).toBe(
      "2026-11-30 at 10:30",
    );
    expect(await page.locator("#version").textContent()).toBe("v1.2.3");
    expect(await page.locator("code").textContent()).toBe("123");
    await applyStressSubstitution(page, "empty", ["#private"]);
    expect(await page.locator("#items li").count()).toBe(0);
    expect(await page.locator("nav li").textContent()).toBe("Home");
    expect(await page.locator("#private li").textContent()).toBe("Secret");
    expect(await page.locator("#optional").inputValue()).toBe("");
    expect(await page.locator("#notes").inputValue()).toBe("");
    expect(await page.locator("#required").inputValue()).toBe("Ada");
    expect(await page.locator("[contenteditable] input").inputValue()).toBe(
      "Edit",
    );
    await applyStressSubstitution(page, "long-text", ["#private"]);
    expect(await page.locator("#private li").textContent()).toBe("Secret");
    expect(await page.locator("[contenteditable] input").inputValue()).toBe(
      "Edit",
    );
  } finally {
    await browser.close();
  }
});
