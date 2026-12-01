import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { collectChanges } from "../src/changed/git.js";
import { run } from "../src/cli.js";
import { type DigestRecord, writeDigestRecord } from "../src/digest/record.js";
import { INTERFACE_VERSION } from "../src/interface/version.js";
import { collectSignals, type NextDependencies } from "../src/next/signals.js";
import { mcpClient } from "./mcp-support.js";

const exec = promisify(execFile);
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const NOW = new Date("2026-11-29T12:00:00.000Z");
const REPORTED_AT = "2026-11-29T09:00:00.000Z";
const RUN_ID = "2026-11-29T09-00-00-000Z";

async function temp(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "idiom-next-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Answers only port 3000; every other URL is refused. Records each call. */
function fakeFetch(answering: string[] = []) {
  const calls: Array<{ url: string; method: string | undefined }> = [];
  const get = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method });
    if (answering.some((prefix) => url.startsWith(prefix)))
      return new Response("ok");
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  return { get, calls };
}

const dependencies = (
  answering: string[] = [],
  extra: Partial<NextDependencies> = {},
) => {
  const fake = fakeFetch(answering);
  return {
    calls: fake.calls,
    next: {
      fetch: fake.get,
      now: () => NOW,
      interactive: false,
      ...extra,
    } satisfies NextDependencies,
  };
};

async function git(directory: string, ...args: string[]) {
  await exec("git", args, { cwd: directory });
}

async function project(
  directory: string,
  options: { flows?: string[]; baselines?: string[]; readyUrl?: string } = {},
) {
  const template = JSON.parse(
    await readFile(
      new URL("../templates/project.json", import.meta.url),
      "utf8",
    ),
  );
  template.app.name = "fixture";
  if (options.readyUrl !== undefined)
    template.server.readyUrl = options.readyUrl;
  await mkdir(join(directory, ".idiom", "flows"), { recursive: true });
  await writeFile(
    join(directory, ".idiom", "project.json"),
    JSON.stringify(template, null, 2),
  );
  for (const flow of options.flows ?? [])
    await writeFile(
      join(directory, ".idiom", "flows", `${flow}.json`),
      JSON.stringify({ id: flow }),
    );
  for (const flow of options.baselines ?? []) {
    await mkdir(join(directory, ".idiom", "baselines"), { recursive: true });
    await writeFile(
      join(directory, ".idiom", "baselines", `${flow}.json`),
      JSON.stringify({ version: 1, records: [] }),
    );
  }
}

async function repository(directory: string) {
  await mkdir(join(directory, "src"), { recursive: true });
  await writeFile(join(directory, "src", "App.tsx"), "export const App = 1;\n");
  await writeFile(join(directory, ".gitignore"), ".idiom/reports/\n");
  await git(directory, "init", "-q");
  await git(directory, "config", "user.email", "fixture@example.com");
  await git(directory, "config", "user.name", "Fixture");
  await git(directory, "add", "-A");
  await git(directory, "commit", "-q", "-m", "fixture");
  return (
    await exec("git", ["rev-parse", "HEAD"], { cwd: directory })
  ).stdout.trim();
}

async function digest(
  directory: string,
  flow: string,
  commit: string,
  severity: "major" | "minor" = "minor",
  run: {
    runId?: string;
    completedAt?: string;
    dirty?: boolean;
    scope?: "full" | "partial";
  } = {},
) {
  const runId = run.runId ?? RUN_ID;
  const runDirectory = join(directory, ".idiom", "reports", runId);
  await mkdir(runDirectory, { recursive: true });
  const record: DigestRecord = {
    version: 1,
    flow,
    runId,
    completedAt: run.completedAt ?? REPORTED_AT,
    commit,
    dirty: run.dirty ?? false,
    reportPath: "report.md",
    configHash: "checks",
    scope: run.scope ?? "full",
    coverage: { selected: 1, captured: ["start/desktop"], problems: [] },
    occurrences: [
      {
        id: "finding-1",
        fingerprint: "f",
        where: "start/desktop",
        state: "start",
        viewport: "desktop",
        category: "layout",
        severity,
        problem: "Overlapping header",
        disposition: "open",
        score: 8,
        impactReasons: [],
      },
    ],
  };
  await writeDigestRecord(runDirectory, record);
}

/** Every path, `.git` included, with its size and mtime. */
async function snapshot(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const visit = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const info = await stat(path);
      out[path] = `${info.size}:${info.mtimeMs}`;
      if (entry.isDirectory()) await visit(path);
    }
  };
  const info = await stat(root);
  out[root] = `${info.mtimeMs}`;
  await visit(root);
  return out;
}

async function bare(
  cwd: string,
  next: NextDependencies,
  args: string[] = [],
): Promise<{ code: number; text: string; elapsed: number }> {
  let text = "";
  const started = performance.now();
  const code = await run(["node", "idiom", ...args], {
    cwd,
    stdout: (message) => {
      text += message;
    },
    stderr: (message) => {
      text += message;
    },
    next,
  });
  return { code, text, elapsed: performance.now() - started };
}

type Report = {
  interfaceVersion: number;
  recommendations: Array<{ command: string; reason: string }>;
  signals: Record<string, unknown> & {
    server: { up: boolean };
    git: {
      uiFilesSinceReport: { count: number } | null;
      changedBase: string | null;
    };
    report: {
      newest: { runId: string; open: { major: number } } | null;
      latest: Record<string, unknown> | null;
    };
  };
};

async function bareJson(cwd: string, next: NextDependencies) {
  const before = await snapshot(cwd);
  const result = await bare(cwd, next);
  expect(await snapshot(cwd), "a bare idiom writes nothing").toEqual(before);
  expect(result.code).toBe(0);
  expect(result.elapsed).toBeLessThan(1000);
  const report = JSON.parse(result.text) as Report;
  expect(report.interfaceVersion).toBe(INTERFACE_VERSION);
  expect(report.recommendations.length).toBeGreaterThanOrEqual(1);
  expect(report.recommendations.length).toBeLessThanOrEqual(3);
  return report;
}

describe("a bare idiom on fixtures", () => {
  test("empty repo, no server: init first, every probe a GET", async () => {
    const directory = await temp();
    const { next, calls } = dependencies();
    const report = await bareJson(directory, next);
    expect(report.recommendations[0]?.command).toBe("idiom init");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(calls.map((call) => call.url)).toContain("http://localhost:3000/");
  });

  test("empty repo, server up: quick the running page", async () => {
    const directory = await temp();
    const { next } = dependencies(["http://localhost:3000/"]);
    const report = await bareJson(directory, next);
    expect(report.recommendations.map((entry) => entry.command)).toEqual([
      "idiom quick http://localhost:3000/",
      "idiom init",
    ]);
  });

  test("project with no flows: init --flows", async () => {
    const directory = await temp();
    await project(directory);
    const { next, calls } = dependencies();
    const report = await bareJson(directory, next);
    expect(report.recommendations[0]?.command).toBe("idiom init --flows");
    // A project probes only its own readyUrl.
    expect(calls.map((call) => call.url)).toEqual(["http://127.0.0.1:3000/"]);
  });

  test("flows but no baseline: record one", async () => {
    const directory = await temp();
    await project(directory, { flows: ["home"] });
    const report = await bareJson(directory, dependencies().next);
    expect(report.recommendations[0]?.command).toBe(
      "idiom baseline record home",
    );
  });

  test("UI changes since the last report: check --changed", async () => {
    const directory = await temp();
    await project(directory, { flows: ["home"], baselines: ["home"] });
    const commit = await repository(directory);
    await digest(directory, "home", commit);
    await writeFile(
      join(directory, "src", "App.tsx"),
      "export const App = 2;\n",
    );
    // Docs never count as UI.
    await writeFile(join(directory, "notes.md"), "draft\n");
    const report = await bareJson(directory, dependencies().next);
    expect(report.recommendations[0]?.command).toBe("idiom check --changed");
    expect(report.signals.git.uiFilesSinceReport).toEqual({
      count: 1,
      paths: ["src/App.tsx"],
    });
    expect(report.recommendations[0]?.reason).toBe(
      "1 UI file changed since the last report, 3h ago",
    );
  });

  test("UI committed on the default branch: check --changed from the report's commit", async () => {
    const directory = await temp();
    await project(directory, { flows: ["home"], baselines: ["home"] });
    await git(directory, "init", "-q", "-b", "main");
    const commit = await repository(directory);
    await digest(directory, "home", commit);
    await writeFile(
      join(directory, "src", "App.tsx"),
      "export const App = 2;\n",
    );
    await git(directory, "commit", "-q", "-am", "ui change");
    const report = await bareJson(directory, dependencies().next);
    expect(report.signals.git.changedBase).toBe(commit);
    expect(report.recommendations[0]).toEqual({
      command: `idiom check --changed=${commit.slice(0, 12)}`,
      reason: "1 UI file changed since the last report, 3h ago",
    });
    // The named base puts the committed file in --changed's own change set.
    const changes = await collectChanges(directory, commit.slice(0, 12));
    expect(changes.files.map((file) => file.path)).toContain("src/App.tsx");
  });

  test("a newer partial check clears check --changed until the next UI edit", async () => {
    const directory = await temp();
    await project(directory, { flows: ["home"], baselines: ["home"] });
    const commit = await repository(directory);
    await digest(directory, "home", commit, "major");
    const app = join(directory, "src", "App.tsx");
    await writeFile(app, "export const App = 2;\n");
    const edited = new Date("2026-11-29T11:00:00.000Z");
    await utimes(app, edited, edited);
    // The `check --changed` run that the recommendation asked for, from the dirty tree.
    await digest(directory, "home", commit, "minor", {
      runId: "2026-11-29T11-59-00-000Z",
      completedAt: "2026-11-29T11:59:00.000Z",
      dirty: true,
      scope: "partial",
    });
    const after = await bareJson(directory, dependencies().next);
    expect(after.recommendations[0]?.command).not.toBe("idiom check --changed");
    expect(after.signals.git.uiFilesSinceReport?.count).toBe(0);
    expect(after.signals.report.latest).toMatchObject({
      runId: "2026-11-29T11-59-00-000Z",
      scope: "partial",
      ageMs: 60_000,
    });
    // Open counts still come from the full run, not the partial one.
    expect(after.signals.report.newest?.runId).toBe(RUN_ID);
    expect(after.signals.report.newest?.open.major).toBe(1);

    await writeFile(app, "export const App = 3;\n");
    const again = new Date("2026-11-29T11:59:30.000Z");
    await utimes(app, again, again);
    const edit = await bareJson(directory, dependencies().next);
    expect(edit.recommendations[0]).toEqual({
      command: "idiom check --changed",
      reason: "1 UI file changed since the last report, 1m ago",
    });
  });

  test("open major findings: fix, then verify", async () => {
    const directory = await temp();
    await project(directory, { flows: ["home"], baselines: ["home"] });
    const commit = await repository(directory);
    await digest(directory, "home", commit, "major");
    const report = await bareJson(directory, dependencies().next);
    expect(report.recommendations.map((entry) => entry.command)).toEqual([
      "idiom fix home",
      "idiom verify home --spec <ticket-or-spec>",
    ]);
  });

  test("an unattended condition: doctor", async () => {
    const directory = await temp();
    await project(directory, { flows: ["home"], baselines: ["home"] });
    await mkdir(join(directory, ".idiom", "reports"), { recursive: true });
    await writeFile(
      join(directory, ".idiom", "reports", "conditions.json"),
      JSON.stringify({
        version: 1,
        conditions: [
          {
            key: "app-start",
            cause: "app-start",
            flows: ["home"],
            line: "idiom nightly: app-start: the server never answered — fix: idiom doctor",
            mode: "nightly",
            firstSeen: REPORTED_AT,
            lastSeen: REPORTED_AT,
            runs: 1,
          },
        ],
      }),
    );
    const report = await bareJson(directory, dependencies().next);
    expect(report.recommendations[0]).toEqual({
      command: "idiom doctor",
      reason:
        "idiom nightly: app-start: the server never answered — fix: idiom doctor",
    });
  });

  test("a run still marked running is not a report, and is left alone", async () => {
    const directory = await temp();
    await project(directory, { flows: ["home"], baselines: ["home"] });
    const commit = await repository(directory);
    await digest(directory, "home", commit, "major");
    await writeFile(
      join(directory, ".idiom", "reports", RUN_ID, "run.json"),
      JSON.stringify({
        status: "running",
        owner: { pid: 2 ** 22 + 1, hostname: "gone", startedAt: REPORTED_AT },
      }),
    );
    const report = await bareJson(directory, dependencies().next);
    expect(report.recommendations[0]?.command).toBe("idiom check home");
  });

  test("creates no .idiom/reports where there was none", async () => {
    const directory = await temp();
    await project(directory, { flows: ["home"] });
    await repository(directory);
    await bareJson(directory, dependencies().next);
    await expect(stat(join(directory, ".idiom", "reports"))).rejects.toThrow();
  });
});

describe("output", () => {
  test("a terminal gets text; --json in a terminal gets JSON", async () => {
    const directory = await temp();
    const { next } = dependencies([], { interactive: true });
    const text = await bare(directory, next);
    expect(text.code).toBe(0);
    expect(text.text).toContain("idiom init");
    expect(text.text).toContain("Nothing runs until you type it.");
    expect(() => JSON.parse(text.text)).toThrow();
    const json = await bare(directory, next, ["--json"]);
    expect(JSON.parse(json.text).recommendations[0].command).toBe("idiom init");
  });

  test("--project names the project from elsewhere", async () => {
    const outside = await temp();
    const directory = await temp();
    await project(directory, { flows: ["home"] });
    for (const args of [
      ["--project", directory],
      [`--project=${directory}`, "--json"],
    ]) {
      const result = await bare(outside, dependencies().next, args);
      expect(JSON.parse(result.text).recommendations[0].command).toBe(
        "idiom baseline record home",
      );
    }
  });

  test("--help is still commander's help, and the bare run is not", async () => {
    const directory = await temp();
    const { next } = dependencies([], { interactive: true });
    const help = await bare(directory, next, ["--help"]);
    expect(help.text).toContain("Start here");
    expect((await bare(directory, next, ["help"])).text).toBe(help.text);
    const bareRun = await bare(directory, next);
    expect(bareRun.text).not.toContain("Start here");
    expect(bareRun.text).not.toBe(help.text);
  });

  test("an unknown root flag still reaches commander", async () => {
    const directory = await temp();
    const result = await bare(directory, dependencies().next, ["--jsn"]);
    expect(result.code).not.toBe(0);
    expect(result.text).toContain("unknown option");
  });
});

describe("server probe", () => {
  test("a probe that never answers ends inside the budget", async () => {
    const directory = await temp();
    const calls: string[] = [];
    const hanging = ((_input: string | URL | Request, init?: RequestInit) => {
      calls.push(init?.method ?? "");
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
    }) as typeof fetch;
    const started = performance.now();
    const signals = await collectSignals({
      cwd: directory,
      dependencies: { fetch: hanging, now: () => NOW },
    });
    expect(performance.now() - started).toBeLessThan(300 + 250);
    expect(signals.server.up).toBe(false);
    expect(calls.every((method) => method === "GET")).toBe(true);
  });

  test("a fetch that ignores the abort still cannot hold the run", async () => {
    const directory = await temp();
    const never = (() =>
      new Promise<Response>(() => undefined)) as typeof fetch;
    const started = performance.now();
    const signals = await collectSignals({
      cwd: directory,
      dependencies: { fetch: never, now: () => NOW, probeBudgetMs: 100 },
    });
    expect(performance.now() - started).toBeLessThan(100 + 250);
    expect(signals.server.up).toBe(false);
  });

  test("a real server at the configured readyUrl is up", async () => {
    const methods: string[] = [];
    const server = createServer((request, response) => {
      methods.push(request.method ?? "");
      response.end("ok");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    cleanups.push(
      () => new Promise<void>((done) => server.close(() => done())),
    );
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("no port");
    const directory = await temp();
    await project(directory, {
      readyUrl: `http://127.0.0.1:${address.port}/`,
    });
    const signals = await collectSignals({
      cwd: directory,
      dependencies: { now: () => NOW },
    });
    expect(signals.server).toMatchObject({
      up: true,
      url: `http://127.0.0.1:${address.port}/`,
    });
    expect(methods).toEqual(["GET"]);
  });
});

test("idiom_next returns the same object the bare run prints", async () => {
  const directory = await temp();
  await project(directory, { flows: ["home"], baselines: ["home"] });
  const commit = await repository(directory);
  await digest(directory, "home", commit, "major");
  const { next } = dependencies();
  const cli = JSON.parse((await bare(directory, next)).text);
  const session = await mcpClient({
    project: directory,
    dependencies: { next },
  });
  cleanups.push(session.close);
  const response = await session.client.callTool({
    name: "idiom_next",
    arguments: {},
  });
  expect(response.isError).not.toBe(true);
  expect(response.structuredContent).toEqual(cli);
});

test("idiom_next works on an uninitialized binding", async () => {
  const directory = await temp();
  const session = await mcpClient({
    project: directory,
    dependencies: { next: dependencies().next },
  });
  cleanups.push(session.close);
  const response = await session.client.callTool({
    name: "idiom_next",
    arguments: {},
  });
  expect(
    (response.structuredContent as Report).recommendations[0]?.command,
  ).toBe("idiom init");
});
