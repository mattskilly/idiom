import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { type Browser, chromium, type Page } from "playwright";
import { afterEach, expect, test, vi } from "vitest";
import { runComparableResearch } from "../src/brief/comparable-research.js";
import { captureReferenceUrl } from "../src/capture/browser.js";
import {
  BROWSER_INSTALL_START_LINE,
  manualBrowserInstallCommand,
} from "../src/capture/browser-install.js";
import { launchDefaultChromium } from "../src/capture/launch.js";
import { createIsolatedTokenSession } from "../src/checks/token-resolver.js";
import { run } from "../src/cli.js";
import { RunFailure } from "../src/errors.js";
import { openFlowBrowser } from "../src/flows/browser.js";
import { matchObserved } from "../src/learn/silence.js";
import { resolveSubject } from "../src/learn/target.js";
import { addReference } from "../src/references/run.js";
import { projectSchema } from "../src/schemas/project.js";
import { normalizeInBrowser } from "../src/system/learn/normalize.js";
import { mcpClient } from "./mcp-support.js";
import { storedRun, studioProject } from "./stored-run-support.js";
import {
  armLaunchError,
  armMissingOnce,
  disarm,
  expectInstallFailure,
  missing,
  optOuts,
} from "./support/missing-browser.js";

const directories: string[] = [];
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  disarm();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await Promise.all(
    directories.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function temp() {
  const directory = await mkdtemp(join(tmpdir(), "idiom-install-sites-"));
  directories.push(directory);
  return directory;
}
const project = projectSchema.parse({
  version: 1,
  app: { name: "fixture", framework: "other" },
  server: {
    build: "true",
    start: "true",
    readyUrl: "http://127.0.0.1:3000",
    port: 3000,
    env: {},
  },
  viewports: [{ name: "desktop", width: 640, height: 480 }],
  capture: { settleMs: 0 },
  design: {},
  model: { provider: "anthropic", model: "unused" },
  brief: {
    references: [
      {
        name: "Alpha",
        tier: "bar",
        note: "compact toolbar",
        pages: [{ url: "http://127.0.0.1:3000/", surface: "toolbar" }],
      },
      {
        name: "Beta",
        tier: "bar",
        note: "compact toolbar",
        pages: [{ url: "http://127.0.0.1:3000/", surface: "toolbar" }],
      },
    ],
  },
});
const viewport = project.viewports[0];
if (!viewport) throw new Error("missing fixture viewport");
async function localPage() {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>Fixture</title><h1>First use</h1>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}
const detachedPage = {
  context: () => ({ browser: () => null }),
} as unknown as Page;
const sites = [
  {
    name: "captureReferenceUrl",
    run: async (launch?: () => Promise<Browser>) =>
      captureReferenceUrl({
        url: await localPage(),
        project,
        viewport,
        launch,
      }),
  },
  {
    name: "resolveSubject",
    run: async (launch?: () => Promise<Browser>) =>
      resolveSubject({
        html: '<span class="override-dots"></span>',
        subject: "override dots",
        launch,
      }),
  },
  {
    name: "matchObserved",
    run: async (launch?: () => Promise<Browser>) => {
      const domPath = join(await temp(), "dom.html");
      await writeFile(domPath, '<span class="dot"></span>');
      return matchObserved({
        domPath,
        selector: ".dot",
        observed: [".dot"],
        launch,
      });
    },
  },
  {
    name: "normalizeInBrowser",
    run: async (launch?: () => Promise<Browser>) =>
      normalizeInBrowser([{ kind: "spacing", value: "8px" }], launch),
  },
  {
    name: "openFlowBrowser",
    run: async (launch?: () => Promise<Browser>) => {
      const inspector = await openFlowBrowser(
        project,
        launch ? { launch } : {},
      );
      await inspector.close();
    },
  },
  {
    name: "createIsolatedTokenSession",
    run: async () => {
      const session = createIsolatedTokenSession(detachedPage);
      try {
        await session.get();
      } finally {
        await session.close();
      }
    },
  },
];
for (const site of sites) {
  test(`${site.name}: missing browser installs and retries once`, async () => {
    const armed = armMissingOnce();
    await site.run();
    expect(armed.launch).toHaveBeenCalledTimes(2);
    expect(armed.install).toHaveBeenCalledTimes(1);
    expect(armed.notices).toEqual([
      BROWSER_INSTALL_START_LINE,
      expect.stringMatching(/^Browser installed /),
    ]);
  });
  test(`${site.name}: other launch errors survive`, async () => {
    const armed = armLaunchError(new Error("boom"));
    await expect(site.run()).rejects.toThrow("boom");
    expect(armed.launch).toHaveBeenCalledTimes(1);
    expect(armed.install).not.toHaveBeenCalled();
  });
  for (const optOut of optOuts)
    test(`${site.name}: ${optOut.label}`, async () => {
      const error = missing();
      const armed = armLaunchError(error, optOut);
      const failure = await site.run().catch((error: unknown) => error);
      expectInstallFailure(failure);
      expect(failure.detail).toBe(error.message);
      expect(armed.launch).toHaveBeenCalledTimes(1);
      expect(armed.install).not.toHaveBeenCalled();
      expect(armed.notices).toEqual([]);
    });
  if (site.name !== "createIsolatedTokenSession")
    test(`${site.name}: injected launch bypasses install`, async () => {
      const armed = armMissingOnce();
      const error = missing();
      await expect(
        site.run(async () => {
          throw error;
        }),
      ).rejects.toBe(error);
      expect(armed.launch).not.toHaveBeenCalled();
      expect(armed.install).not.toHaveBeenCalled();
    });
}
test("a shared token browser bypasses the default launch", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const armed = armMissingOnce();
    const session = createIsolatedTokenSession({
      context: () => ({ browser: () => browser }),
    } as unknown as Page);
    try {
      await session.get();
    } finally {
      await session.close();
    }
    expect(armed.launch).not.toHaveBeenCalled();
    expect(armed.install).not.toHaveBeenCalled();
  } finally {
    await browser.close();
  }
});
test.each([{}, { IDIOM_NO_BROWSER_INSTALL: "1" }])(
  "helper preserves unrelated errors by identity with env %j",
  async (env) => {
    const error = new Error("boom");
    armLaunchError(error, { env });
    await expect(launchDefaultChromium()).rejects.toBe(error);
  },
);
test("helper preserves existing typed failures by identity", async () => {
  const failure = new RunFailure({
    stage: "capture",
    cause: "browser-install",
    headline: "Executable doesn't exist",
    hint: "original hint",
  });
  armLaunchError(failure, { env: { IDIOM_NO_BROWSER_INSTALL: "1" } });
  await expect(launchDefaultChromium()).rejects.toBe(failure);
});
const callers = [
  {
    name: "captureReferenceUrl",
    run: async () =>
      captureReferenceUrl({ url: "http://127.0.0.1:3000/", project, viewport }),
  },
  {
    name: "addReference",
    run: async () => {
      const directory = await temp();
      return addReference({
        projectDirectory: directory,
        cwd: directory,
        project,
        name: "first-use",
        note: "First-use test",
        polarity: "reference",
        url: "http://127.0.0.1:3000/",
        viewport: "desktop",
      });
    },
  },
  {
    name: "comparable research",
    run: async () => {
      const directory = await temp();
      return runComparableResearch({
        projectDirectory: directory,
        cwd: directory,
        project,
        request: "compact toolbar",
      });
    },
  },
];
for (const caller of callers) {
  test(`${caller.name}: failed install retains typed failure and manual fix`, async () => {
    armLaunchError(missing(), {
      install: async () => {
        throw new Error("offline");
      },
    });
    const failure = await caller.run().catch((error: unknown) => error);
    expectInstallFailure(failure);
    expect(failure.detail).toContain("offline");
  });
  for (const optOut of optOuts)
    test(`${caller.name}: ${optOut.label} retains manual fix`, async () => {
      const armed = armLaunchError(missing(), optOut);
      expectInstallFailure(await caller.run().catch((error: unknown) => error));
      expect(armed.install).not.toHaveBeenCalled();
      expect(armed.notices).toEqual([]);
    });
}
test("reference CLI emits the pinned manual fix and exit 2 on opt-out", async () => {
  const { project: directory } = await studioProject(directories);
  armLaunchError(missing(), optOuts[0]);
  const stdout: string[] = [],
    stderr: string[] = [];
  expect(
    await run(
      [
        "node",
        "idiom",
        "--project",
        directory,
        "reference",
        "add",
        "first-use",
        "--url",
        "http://127.0.0.1:3000/",
        "--viewport",
        "desktop",
        "--note",
        "First use",
      ],
      {
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      },
    ),
  ).toBe(2);
  expect(stderr.join("")).toContain(`Fix: ${manualBrowserInstallCommand()}`);
  expect(stdout).toEqual([]);
});
test("default notice sink writes both lines to stderr and leaves stdout clean", async () => {
  armMissingOnce({ notify: undefined });
  const stdout = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true);
  const stderr = vi
    .spyOn(process.stderr, "write")
    .mockImplementation(() => true);
  const browser = await launchDefaultChromium();
  await browser.close();
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr.mock.calls.map(([line]) => line)).toEqual([
    `${BROWSER_INSTALL_START_LINE}\n`,
    expect.stringMatching(/^Browser installed .*\n$/),
  ]);
});
test("MCP learn carries default-launch notices in progress and text, outside structured content", async () => {
  const { project: directory, commit } = await studioProject(directories);
  await storedRun(directory, "2026-11-05T12-00-00-000Z", commit, [
    {
      state: "editor",
      html: "before.html",
      content:
        '<span class="override-dots" style="width:4px;height:4px;display:inline-block"></span>',
    },
  ]);
  const session = await mcpClient({
    project: directory,
    dependencies: { learn: { gitTopology: async () => undefined } },
  });
  cleanups.push(session.close);
  const armed = armMissingOnce({ notify: undefined });
  const progress: string[] = [];
  const result = (await session.client.callTool(
    {
      name: "idiom_learn",
      arguments: {
        observation: "override dots should be 8px",
        state: "editor",
      },
    },
    { onprogress: (event) => progress.push(event.message ?? "") },
  )) as CallToolResult;
  expect(result.isError).not.toBe(true);
  expect(armed.install).toHaveBeenCalledTimes(1);
  expect(progress).toContain(BROWSER_INSTALL_START_LINE);
  const texts = result.content
    .filter((block) => block.type === "text")
    .map((block) => block.text);
  expect(
    texts.filter((text) => text.startsWith(BROWSER_INSTALL_START_LINE)),
  ).toHaveLength(1);
  expect(JSON.stringify(result.structuredContent)).not.toMatch(
    /Installing the browser|Browser installed/,
  );
});
