import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { isPortOpen } from "../src/capture/process.js";
import { serversDirectory } from "../src/capture/server-registry.js";
import { run } from "../src/cli.js";
import { renderDoctorReport, runDoctor } from "../src/commands/doctor.js";
import type { FigmaVariables } from "../src/design/figma/types.js";
import { type DoctorReport, diskCheck } from "../src/doctor/run.js";
import { RUN_FAILURE_EXIT_CODE } from "../src/errors.js";
import { openRun } from "../src/playwright/run.js";
import { GB } from "../src/report/directory-size.js";
import {
  figmaTokenDigest,
  figmaVariableTokens,
} from "../src/system/learn/figma.js";
import { neverReadyProject, passingProject } from "./doctor-support.js";
import { driftedFigma, figmaFixture, throwingFigma } from "./figma-support.js";
import { mcpClient, toolData } from "./mcp-support.js";
import { askingRun, nameRulings } from "./ruling-support.js";

// Doctor boots a real fixture server once. Each test proves the port is
// released afterwards, so doctor never leaks a process.

const directories: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const passing = () => passingProject(directories);
const neverReady = () => neverReadyProject(directories);

test("the fixture app passes every server step and releases its port", async () => {
  const { directory, port } = await passing();
  // A live test run whose runner was killed: doctor finishes it.
  const exited = spawnSync(process.execPath, ["-e", ""]).pid as number;
  const orphan = await openRun({ cwd: directory, pid: exited });
  const report = await runDoctor({ flow: "home", cwd: directory });
  expect(report.liveRunRecovery).toEqual({
    recovered: [
      {
        runId: orphan.runId,
        reason: "stopped",
        findingCount: 0,
        unfinished: [],
        reportPath: join(orphan.runDirectory, "report.html"),
      },
    ],
    failed: [],
  });
  expect(renderDoctorReport(report)).toContain(
    `Idiom recovered run ${orphan.runId}, left unfinished by a stopped test run: 0 findings`,
  );
  // A failure of recovery itself names no run.
  const failed = renderDoctorReport({
    ...report,
    liveRunRecovery: {
      recovered: [],
      failed: [{ step: "recovery", message: "disk full" }],
    },
  });
  expect(failed).toContain(
    "idiom: could not recover unfinished runs: disk full",
  );
  expect(failed).not.toContain("could not recover run ");
  expect(report.ok).toBe(true);
  expect(report.failure).toBeUndefined();
  const status = Object.fromEntries(
    report.steps.map((step) => [step.id, step.status]),
  );
  expect(status).toMatchObject({
    config: "pass",
    registry: "pass",
    port: "pass",
    setup: "skip",
    build: "pass",
    start: "pass",
    ready: "pass",
    shutdown: "pass",
  });
  // Not a Git worktree: a warning, never a failure.
  expect(status.tree).toBe("warn");
  for (const step of report.steps) expect(step.ms).toBeTypeOf("number");
  expect(await isPortOpen(port)).toBe(false);
  expect(renderDoctorReport(report).split("\n")[0]).toBe(
    "idiom doctor home: ok",
  );
});

test("doctor asks the Figma drift question with a token, notes the skip without one, and stays ok", async () => {
  const { directory } = await passing();
  const configPath = join(directory, ".idiom", "project.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const { tokens } = figmaVariableTokens(
    (await figmaFixture("variables.json")) as FigmaVariables,
    ".idiom/designs/figma/AbCdEf123/variables/4711.json",
  );
  config.design = {
    tokens,
    sources: [
      {
        kind: "figma",
        source: "https://www.figma.com/design/AbCdEf123",
        fileKey: "AbCdEf123",
        version: "4711",
        digest: figmaTokenDigest(tokens),
      },
    ],
  };
  await writeFile(configPath, JSON.stringify(config));
  const drifted = await runDoctor({
    cwd: directory,
    surfaces: false,
    dependencies: { figma: await driftedFigma() },
  });
  expect(drifted.ok).toBe(true);
  expect(drifted.steps.find((step) => step.id === "config")?.detail).toContain(
    "tokens learned from figma https://www.figma.com/design/AbCdEf123 (version 4711)",
  );
  expect(drifted.figmaDrift).toEqual([
    expect.objectContaining({ status: "drifted", version: "4712" }),
  ]);
  expect(renderDoctorReport(drifted)).toContain(
    "design system question: Figma changed 1 token since you learned them (color/accent: #143c78 → #334de6)",
  );
  const offline = await runDoctor({
    cwd: directory,
    surfaces: false,
    dependencies: { figma: throwingFigma },
  });
  expect(offline.ok).toBe(true);
  expect(renderDoctorReport(offline)).toContain(
    "note: Figma drift not checked for https://www.figma.com/design/AbCdEf123: FIGMA_TOKEN is not set",
  );
});

test("a server that never becomes ready fails the start step with the readiness hint", async () => {
  const { directory, port } = await neverReady();
  const configPath = join(directory, ".idiom", "project.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.design.sources = [
    { kind: "claude-design", source: "design/index.html" },
  ];
  await writeFile(configPath, JSON.stringify(config));
  const report = await runDoctor({ flow: "home", cwd: directory });
  expect(report.ok).toBe(false);
  expect(report.steps.find((step) => step.id === "config")?.detail).toContain(
    "tokens learned from claude-design design/index.html",
  );
  const start = report.steps.find((step) => step.id === "start");
  expect(start?.status).toBe("fail");
  expect(start?.detail).toMatch(/^server failed to start: timeout/);
  expect(start?.hint).toContain("server.readyUrl");
  expect(report.steps.find((step) => step.id === "ready")?.status).toBe("skip");
  expect(report.failure).toMatchObject({
    stage: "server",
    cause: "server-timeout",
  });
  expect(await isPortOpen(port)).toBe(false);
  expect(renderDoctorReport(report)).toContain("fix: make server.readyUrl");
});

test("an invalid project fails config and skips the rest", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-doctor-empty-"));
  directories.push(directory);
  const report = await runDoctor({ cwd: directory });
  expect(report.ok).toBe(false);
  expect(report.failure).toMatchObject({
    stage: "preflight",
    cause: "no-project",
  });
  expect(report.failure?.hint).toContain("idiom init");
  expect(
    report.steps.filter((step) => step.status === "skip").map((s) => s.id),
  ).toEqual([
    "registry",
    "rulings",
    "tree",
    "disk",
    "port",
    "setup",
    "build",
    "start",
    "ready",
    "shutdown",
  ]);
});

test("the disk step warns under 5 GB free, fails under 1 GB, and names the kept build runs' size", async () => {
  const check = (freeBytes: () => Promise<number>) =>
    diskCheck({
      idiomDirectory: "/p/.idiom",
      keptRunsRoot: "/p/.idiom/reports/.builds",
      freeBytes,
      directoryBytes: async () => 9.5 * GB,
    });
  expect(await check(async () => 5 * GB)).toEqual({
    status: "pass",
    detail: "5.0 GB free on the volume holding .idiom/",
  });
  expect(await check(async () => 3 * GB)).toEqual({
    status: "warn",
    detail:
      "3.0 GB free on the volume holding .idiom/; kept build runs (.idiom/reports/.builds) use 9.5 GB",
    hint: "free disk space: remove old runs from /p/.idiom/reports/.builds, or lower buildRuns.maxGB in .idiom/project.json",
  });
  expect((await check(async () => GB)).status).toBe("warn");
  expect((await check(async () => 0.5 * GB)).status).toBe("fail");
  expect(
    await check(async () => {
      throw new Error("not supported");
    }),
  ).toEqual({
    status: "skip",
    detail: "free space could not be read: not supported",
  });
});

test("doctor fails on a nearly full disk but still runs the server steps", async () => {
  const { directory } = await passing();
  const report = await runDoctor({
    cwd: directory,
    surfaces: false,
    dependencies: {
      disk: {
        freeBytes: async () => 0.5 * GB,
        directoryBytes: async () => 9.5 * GB,
      },
    },
  });
  expect(report.ok).toBe(false);
  expect(report.failure).toMatchObject({
    stage: "preflight",
    cause: "disk-low",
  });
  expect(report.steps.find((step) => step.id === "disk")).toMatchObject({
    status: "fail",
    detail: expect.stringContaining("(.idiom/reports/.builds) use 9.5 GB"),
  });
  expect(report.steps.find((step) => step.id === "shutdown")?.status).toBe(
    "pass",
  );
  expect(renderDoctorReport(report)).toContain("fix: free disk space:");
});

test("with no project, doctor still reports where Idiom runs and why nothing fires", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-doctor-empty-"));
  directories.push(directory);
  const home = await mkdtemp(join(tmpdir(), "idiom-doctor-home-"));
  directories.push(home);
  const report = await runDoctor({
    cwd: directory,
    dependencies: { surfaces: { home, environment: { PATH: "" } } },
  });
  expect(report.ok).toBe(false);
  expect(report.surfaces).toMatchObject({
    initialized: false,
    notice:
      "No .idiom/project.json: Claude Code hooks and the Autobuild gate are inactive until you run idiom init.",
  });
  const rendered = renderDoctorReport(report);
  expect(rendered).toContain(
    "\n\nWhere Idiom runs:\n  ! No .idiom/project.json",
  );
  expect(rendered).toContain("✗ missing         Agent instruction (AGENTS.md)");

  // Surfaces never change the exit code.
  const stdout: string[] = [];
  expect(
    await run(["node", "idiom", "doctor", "--json"], {
      cwd: directory,
      stdout: (message) => stdout.push(message),
      stderr: () => undefined,
    }),
  ).toBe(RUN_FAILURE_EXIT_CODE);
  const json = JSON.parse(stdout.join("")) as DoctorReport;
  expect(json.surfaces?.initialized).toBe(false);
  expect(
    (await runDoctor({ cwd: directory, surfaces: false })).surfaces,
  ).toBeUndefined();
});

test("the CLI exits 0 on a passing app and 2 on a failing one; --json parses", async () => {
  const good = await passing();
  const stdout: string[] = [];
  expect(
    await run(["node", "idiom", "doctor", "home", "--json"], {
      cwd: good.directory,
      stdout: (message) => stdout.push(message),
      stderr: () => undefined,
    }),
  ).toBe(0);
  const json = JSON.parse(stdout.join("")) as DoctorReport;
  expect(json.ok).toBe(true);
  expect(json.surfaces?.initialized).toBe(true);
  expect(json.surfaces?.entries).toHaveLength(22);
  for (const id of [
    "autobuild-plan",
    "autobuild-implement",
    "autobuild-code-review",
  ])
    expect(json.surfaces?.entries).toContainEqual(
      expect.objectContaining({ id, status: "not-applicable" }),
    );

  const bad = await neverReady();
  const stderr: string[] = [];
  expect(
    await run(["node", "idiom", "doctor", "home"], {
      cwd: bad.directory,
      stdout: () => undefined,
      stderr: (message) => stderr.push(message),
    }),
  ).toBe(RUN_FAILURE_EXIT_CODE);
  expect(stderr.join("").split("\n")[0]).toMatch(
    /^server failed to start: timeout after 1500ms/,
  );
});

test("MCP idiom_doctor returns the structured report", async () => {
  const { directory } = await passing();
  const session = await mcpClient({ project: directory });
  cleanups.push(session.close);
  const report = toolData<DoctorReport>(
    await session.client.callTool({
      name: "idiom_doctor",
      arguments: { flow: "home" },
    }),
  );
  expect(report.ok).toBe(true);
  expect(report.steps.map((step) => step.id)).toContain("shutdown");
  for (const id of [
    "autobuild-plan",
    "autobuild-implement",
    "autobuild-code-review",
  ])
    expect(report.surfaces?.entries).toContainEqual(
      expect.objectContaining({ id, status: "not-applicable" }),
    );
});

test("doctor stops a leftover server first and reports it in JSON, text and stderr", async () => {
  const { directory } = await passing();
  const fresh = await runDoctor({ flow: "home", cwd: directory });
  expect(fresh).not.toHaveProperty("leftovers");
  const identity = { start: "Mon Nov  3 10:00:00 2026", args: "node x" };
  const leftover = async () => {
    await mkdir(serversDirectory(directory), { recursive: true });
    await writeFile(
      join(serversDirectory(directory), "4321.json"),
      JSON.stringify({
        version: 1,
        pid: 4321,
        pgid: 4321,
        port: 3107,
        host: "127.0.0.1",
        command: "node x",
        project: directory,
        startedAt: "2026-11-03T10:00:00.000Z",
        process: identity,
        owner: { pid: 999, start: "gone" },
      }),
    );
    const table = new Map([[4321, identity]]);
    return {
      inspect: async (pid: number) => table.get(pid),
      kill: (pid: number) => {
        table.delete(Math.abs(pid));
      },
      isPortOpen: async () => false,
      sleep: async () => undefined,
    };
  };
  const message =
    "Stopped a leftover application server (pid 4321, port 3107) from an earlier run.";

  const messages: string[] = [];
  const report = await runDoctor({
    flow: "home",
    cwd: directory,
    dependencies: {
      process: { serverRegistry: await leftover() },
      onLeftoverServer: (line) => messages.push(line),
    },
  });
  expect(report.ok).toBe(true);
  expect(report.leftovers).toEqual([
    { pid: 4321, port: 3107, command: "node x", outcome: "stopped" },
  ]);
  expect(messages).toEqual([message]);
  expect(renderDoctorReport(report).split("\n")[1]).toBe(message);

  // --json keeps stdout to the payload; the line goes to stderr.
  const stdout: string[] = [];
  const stderr: string[] = [];
  expect(
    await run(["node", "idiom", "doctor", "home", "--json"], {
      cwd: directory,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      capture: { process: { serverRegistry: await leftover() } },
    }),
  ).toBe(0);
  expect(JSON.parse(stdout.join("")).leftovers).toHaveLength(1);
  expect(stdout.join("")).not.toContain("Stopped a leftover");
  expect(stderr.join("")).toContain(message);
});

test("doctor fails on a missing ruling, and only warns about unconfirmed ones and headings without markers", async () => {
  const { directory } = await passing();
  await nameRulings(directory, [1]);
  await askingRun(directory, "2026-08-01-a", "home", [1]);
  await askingRun(directory, "2026-08-02-a", "home", []);
  await writeFile(
    join(directory, "DESIGN.md"),
    "# Law\n\n## Recorded ruling: ruling-1\n\nFilled chips.\n",
  );
  const rulings = (report: DoctorReport) =>
    report.steps
      .filter((step) => step.id === "rulings")
      .map(({ status, detail }) => ({ status, detail }));
  const warned = await runDoctor({ cwd: directory, surfaces: false });
  expect(warned.ok).toBe(true);
  const warnings = [
    {
      status: "warn",
      detail: "1 named ruling question(s) unconfirmed: ruling-1",
    },
    {
      status: "warn",
      detail:
        "1 ruling heading without markers in DESIGN.md: the block markers were removed; restore them or run idiom ruling import --from <file>",
    },
  ];
  expect(rulings(warned)).toEqual(warnings);

  await nameRulings(directory, [1, 2]);
  const failed = await runDoctor({ cwd: directory, surfaces: false });
  expect(failed.ok).toBe(false);
  expect(failed.failure).toMatchObject({
    cause: "rulings-unreadable",
    hint: expect.stringContaining("idiom ruling import"),
  });
  expect(rulings(failed)).toEqual([
    {
      status: "fail",
      detail:
        "1 ruling is named in .idiom/ruling-names.json, 0 could be read (design file: DESIGN.md, decision log: 0); Missing: ruling-2",
    },
    ...warnings,
  ]);
});
