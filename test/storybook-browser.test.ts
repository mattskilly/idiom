import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium } from "playwright";
import { afterAll, expect, test } from "vitest";
import { createBrowserLauncher } from "../src/capture/browser.js";
import { runCapture } from "../src/capture/run.js";
import {
  PAGE_LEVEL_CHECKS,
  runDeterministicChecks,
} from "../src/checks/registry.js";
import { initProject } from "../src/commands/init.js";
import { loadCaptureRun } from "../src/review/artifacts.js";
import { loadFlows, loadProjectContext } from "../src/validation.js";

let directory: string | undefined;
let browser: Browser | undefined;
afterAll(async () => {
  await browser?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("a built Storybook's stories are captured component-sized and judged as components", async () => {
  directory = await mkdtemp(join(tmpdir(), "idiom-storybook-browser-"));
  await cp(join(import.meta.dirname, "fixtures/storybook"), directory, {
    recursive: true,
  });
  await initProject({ project: directory, yes: true, write: () => {} });
  // The app server is never built or started for a Storybook flow; this
  // project's own start command would fail if it were.
  const projectFile = join(directory, ".idiom/project.json");
  const config = JSON.parse(await readFile(projectFile, "utf8"));
  config.viewports = [{ name: "desktop", width: 1024, height: 768 }];
  config.server = { ...config.server, build: "exit 1", start: "exit 1" };
  config.capture = { ...config.capture, settleMs: 0 };
  config.checks = { ...config.checks, probe: { enabled: false } };
  await writeFile(projectFile, JSON.stringify(config));
  await writeFile(
    join(directory, ".idiom/flows/components.json"),
    JSON.stringify({
      id: "components",
      title: "Components",
      intent: [],
      setup: [],
      target: { kind: "storybook", staticDir: "storybook-static" },
    }),
  );
  const context = await loadProjectContext({ project: directory });
  const [record] = await loadFlows(context, undefined);
  if (record === undefined) throw new Error("no flow");
  expect(record.flow.states).toHaveLength(2);
  browser = await chromium.launch({ headless: true });
  const capture = await runCapture({
    projectDirectory: directory,
    project: context.project,
    flow: record.flow,
    dependencies: {
      snapshotSource: async () => ({ commit: "fixture", dirty: false }),
      browserLauncher: createBrowserLauncher({
        launch: async () => browser as Browser,
      }),
    },
  });
  expect(capture.counts.failed).toBe(0);
  const loaded = await loadCaptureRun({
    runDirectory: capture.runDirectory,
    expectedFlow: "components",
  });
  expect(loaded.tuples.map((tuple) => tuple.state).sort()).toEqual([
    "components-button--primary",
    "components-card--default",
  ]);
  const result = runDeterministicChecks(loaded.tuples);
  const contrast = (state: string) =>
    result.candidates.filter(
      ({ tuple, candidate }) =>
        tuple.state === state && candidate.category === "contrast",
    );
  expect(contrast("components-card--default").length).toBeGreaterThan(0);
  expect(contrast("components-button--primary")).toEqual([]);
  for (const tuple of loaded.tuples) {
    const coverage = new Map(
      result.coverage
        .filter((entry) => entry.tuple === tuple)
        .map(({ coverage }) => [coverage.check, coverage.status]),
    );
    for (const check of PAGE_LEVEL_CHECKS)
      expect(coverage.get(check)).toBe("not-applicable");
    expect(coverage.get("contrast")).toBe("ran");
    const geometry =
      tuple.observations?.version === 2
        ? tuple.observations.screenshot
        : undefined;
    expect(geometry?.strategy).toBe("component");
    expect(geometry?.height).toBeLessThan(768);
    expect(geometry?.width).toBeLessThan(1024);
  }
}, 180_000);
