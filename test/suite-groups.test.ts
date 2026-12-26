import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { glob } from "tinyglobby";
import { expect, test } from "vitest";
import config, { suiteConfig, suiteHost } from "../vitest.config.js";
import { profileConfig } from "../vitest.profile.config.js";
import { resourceScanner } from "./support/suite-dependencies.js";
import {
  fileBudgetSeconds,
  fileConcurrency,
  heavyForks,
  injectedResources,
  slowFiles,
  suiteExclude,
  suiteFor,
  suiteInclude,
  unitFiles,
} from "./support/suite-groups.js";
import { runForks } from "./support/test-slots.js";

const root = resolve(import.meta.dirname, "..");

test("every discovered test selects exactly one project; new files start bounded", async () => {
  const all = await glob(suiteInclude, {
    cwd: root,
    ignore: suiteExclude,
    dot: true,
    expandDirectories: false,
  });
  expect(new Set(unitFiles).size).toBe(unitFiles.length);
  expect(unitFiles.filter((file) => !all.includes(file))).toEqual([]);
  expect(config.test).toEqual(suiteConfig.test);
  const projects = suiteConfig.test.projects;
  const selections = await Promise.all(
    projects.map((project) =>
      glob(project.test.include, {
        cwd: root,
        ignore: project.test.exclude,
        dot: true,
        expandDirectories: false,
      }),
    ),
  );
  expect(selections.flat().sort()).toEqual(all.sort());
  expect(new Set(selections.flat()).size).toBe(all.length);
  expect(suiteFor("test/new-browser.test.ts")).toBe("heavy");
  expect(suiteFor("test/capture.test.ts")).toBe("heavy");
  expect(suiteFor("test/sweep-all-browser.test.ts")).toBe("heavy");
  expect(suiteFor("test/capture-deadline.test.ts")).toBe("unit");
  // The config uses these same selectors, including the default discovery
  // universe and linked-worktree exclusion, rather than a second test tree.
  expect(projects.map((project) => project.test.name)).toEqual([
    "unit",
    "heavy",
  ]);
  expect(projects.map((project) => project.test.pool)).toEqual([
    "threads",
    "forks",
  ]);
  expect(suiteConfig.test).not.toHaveProperty("maxWorkers");
  expect(suiteConfig.test.poolOptions.forks).toEqual({
    minForks: 1,
    maxForks: runForks(
      heavyForks(suiteHost.cores, suiteHost.free),
      suiteHost.slots,
    ),
  });
  expect(suiteConfig.test.poolOptions.forks.maxForks).toBeGreaterThanOrEqual(1);
  expect(suiteConfig.test.poolOptions.forks.maxForks).toBeLessThanOrEqual(6);
  expect([2, 4, 8, 11, 64].map((cores) => heavyForks(cores))).toEqual([
    2, 2, 5, 6, 6,
  ]);
  expect([5, 3, 1].map((free) => heavyForks(11, free))).toEqual([6, 3, 2]);
  expect(suiteConfig.test.reporters).toEqual([
    "default",
    "./test/support/duration-reporter.ts",
  ]);
  expect(existsSync(resolve(root, "./test/support/duration-reporter.ts"))).toBe(
    true,
  );
  expect(suiteConfig.test.poolOptions).not.toHaveProperty("threads");
  for (const project of projects) {
    expect(project.test.environment).toBe("node");
    expect(project.test.testTimeout).toBe(30_000);
    expect(project.test.hookTimeout).toBe(60_000);
    expect(project.test).not.toHaveProperty("isolate", false);
    expect(project.test.exclude).toContain("**/.autobuild/**");
  }
  // Only heavy files take a host-wide slot; the thread pool never queues.
  const signalGuard = [
    "./test/support/signal-guard-setup.ts",
    "./test/support/autobuild-env-setup.ts",
  ];
  expect(projects[0]?.test.setupFiles).toEqual(signalGuard);
  expect(projects[1]?.test.setupFiles).toEqual([
    ...signalGuard,
    "./test/support/test-slots-setup.ts",
  ]);
  // In-file overlap (benchmark's concurrent tests, the sweep's pool) stays
  // bounded and lighter than another fork.
  expect(fileConcurrency).toBeGreaterThanOrEqual(2);
  expect(fileConcurrency).toBeLessThanOrEqual(4);
  expect(projects[1]?.test).toHaveProperty("maxConcurrency", fileConcurrency);
  expect(projects[0]?.test).not.toHaveProperty("maxConcurrency");
  expect(suiteConfig.test.globalSetup).toEqual([
    "./test/support/signal-guard-global.ts",
    "./test/support/test-slots-global.ts",
    "./test/support/autobuild-version-global.ts",
  ]);
});

test("slow-file exceptions are reviewed heavy files over the budget", () => {
  expect(new Set(slowFiles.map((entry) => entry.test)).size).toBe(
    slowFiles.length,
  );
  for (const entry of slowFiles) {
    expect(existsSync(resolve(root, entry.test))).toBe(true);
    expect(suiteFor(entry.test)).toBe("heavy");
    expect(entry.seconds).toBeGreaterThan(fileBudgetSeconds);
    expect(entry.reason.length).toBeGreaterThan(20);
  }
});

test("the profile config runs the same suite with recorders added", () => {
  const strip = (project: { test: { setupFiles: string[] } }) => {
    const { setupFiles: _setupFiles, ...rest } = project.test;
    return rest;
  };
  const [unit, heavy] = suiteConfig.test.projects;
  const [profileUnit, profileHeavy] = profileConfig.test.projects;
  expect(profileConfig.test.projects.map(strip)).toEqual(
    suiteConfig.test.projects.map(strip),
  );
  expect(profileUnit?.test.setupFiles).toEqual(unit?.test.setupFiles);
  expect(profileHeavy?.test.setupFiles).toEqual([
    ...(heavy?.test.setupFiles ?? []),
    "./test/support/launch-recorder-setup.ts",
  ]);
  expect(profileConfig.test.poolOptions).toEqual(suiteConfig.test.poolOptions);
  expect(profileConfig.test.reporters.slice(0, 2)).toEqual(
    suiteConfig.test.reporters,
  );
  expect(profileConfig.test.reporters[2]?.[0]).toBe("json");
  expect(profileConfig.test.reporters).toHaveLength(3);
});

// CPU-bound import-graph scan: 3.2 s alone, 20.9 s at load average ~60
// (2026-12-06), in the thread pool a busy host starves first.
test("reviewed unit files cannot acquire real browser, server or process dependencies", () => {
  const scan = resourceScanner(root);
  const violations: Array<{ test: string; file: string; resource: string }> =
    [];
  const used = new Set<string>();
  const exceptionKey = (entry: {
    test: string;
    file: string;
    resource: string;
  }) => `${entry.test}:${entry.file}:${entry.resource}`;
  expect(new Set(injectedResources.map(exceptionKey)).size).toBe(
    injectedResources.length,
  );
  for (const file of unitFiles) {
    for (const resource of scan(file)) {
      const exception = injectedResources.find(
        (entry) =>
          entry.test === file &&
          entry.file === resource.file &&
          entry.resource === resource.resource,
      );
      if (exception) {
        used.add(exceptionKey(exception));
        expect(exception.reason.length).toBeGreaterThan(20);
      } else violations.push({ test: file, ...resource });
    }
  }
  expect(violations).toEqual([]);
  expect(
    injectedResources.filter((entry) => !used.has(exceptionKey(entry))),
  ).toEqual([]);
}, 120_000);

function uses(files: Record<string, string>) {
  return resourceScanner("/repo", (file) => files[file])("test/new.test.ts");
}

test.each([
  [
    "a direct browser import",
    {
      "/repo/test/new.test.ts":
        'import { chromium } from "playwright"; chromium.launch();',
    },
  ],
  [
    "an indirect helper launch with .js resolution",
    {
      "/repo/test/new.test.ts":
        'import { launch } from "./helper.js"; launch();',
      "/repo/test/helper.ts":
        'import { chromium } from "playwright"; export const launch = () => chromium.launch();',
    },
  ],
  [
    "a dynamic runtime import",
    {
      "/repo/test/new.test.ts":
        'const { chromium } = await import("playwright"); await chromium.launch();',
    },
  ],
  [
    "a runtime require",
    {
      "/repo/test/new.test.ts":
        'const { spawn } = require("node:child_process"); spawn("node");',
    },
  ],
  [
    "the real fixture-server helper",
    {
      "/repo/test/new.test.ts":
        'import { fixtureCommand } from "./support/fixture-server.js";',
    },
  ],
  [
    "an HTTP server",
    {
      "/repo/test/new.test.ts":
        'import { createServer } from "node:http"; createServer().listen(0);',
    },
  ],
  [
    "an aliased net server constructor",
    {
      "/repo/test/new.test.ts":
        'import { createServer as serve } from "node:net"; serve().listen(0);',
    },
  ],
  [
    "an invoked script helper",
    {
      "/repo/test/new.test.ts":
        'import { run } from "../scripts/probe.mjs"; run();',
      "/repo/scripts/probe.mjs":
        'import { spawn } from "node:child_process"; export function run() { spawn("node"); }',
    },
  ],
  [
    "a source capture seam",
    {
      "/repo/test/new.test.ts":
        'import { capture } from "../src/capture.js"; capture();',
      "/repo/src/capture.ts":
        'import { chromium } from "playwright"; export function capture() { return chromium.launch(); }',
    },
  ],
  [
    "a re-export behind a cycle",
    {
      "/repo/test/new.test.ts": 'import { launch } from "./a.js"; launch();',
      "/repo/test/a.ts": 'export * from "./b.js";',
      "/repo/test/b.ts":
        'export * from "./a.js"; export { chromium as launch } from "playwright";',
    },
  ],
  [
    "a computed runtime import",
    { "/repo/test/new.test.ts": "await import(process.env.DRIVER);" },
  ],
])("unit admission rejects %s", (_name, files) => {
  expect(uses(files as Record<string, string>).length).toBeGreaterThan(0);
});

test("type-only browser imports and type re-exports do not launch a browser", () => {
  expect(
    uses({
      "/repo/test/new.test.ts":
        'import type { Browser } from "playwright"; import { type Page } from "playwright"; export type { BrowserContext } from "playwright"; type Context = import("playwright").BrowserContext;',
    }),
  ).toEqual([]);
});

test("a pure source export does not inherit an unused launcher's resources", () => {
  expect(
    uses({
      "/repo/test/new.test.ts":
        'import { label } from "../src/driver.js"; label();',
      "/repo/src/driver.ts":
        'import { chromium } from "playwright"; export const label = () => "label"; export const launch = () => chromium.launch();',
    }),
  ).toEqual([]);
});
