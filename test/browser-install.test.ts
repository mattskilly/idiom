import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { chromium } from "playwright";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createBrowserLauncher } from "../src/capture/browser.js";
import {
  BROWSER_INSTALL_START_LINE,
  browserInstallDisabled,
  installerArgv,
  launchWithBrowserInstall,
  manualBrowserInstallCommand,
  playwrightVersion,
  resetBrowserInstallForTests,
} from "../src/capture/browser-install.js";
import { runCapture } from "../src/capture/run.js";
import { captureLaunchOptions } from "../src/capture/scrollbars.js";
import { RunFailure } from "../src/errors.js";
import { runQuick } from "../src/quick/run.js";
import { flowSchema } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";
import { mcpClient } from "./mcp-support.js";
import { productionFixture } from "./production-support.js";

const START = "Installing the browser Idiom captures with (one time, ~150 MB)…";
const DONE =
  /^Browser installed \(Chromium for Playwright 1\.62\.1\) in \d+\.\ds\.$/;

const lockedVersion = async () =>
  (
    JSON.parse(
      await readFile(join(import.meta.dirname, "..", "package.json"), "utf8"),
    ) as { dependencies: { playwright: string } }
  ).dependencies.playwright;

const missing = () =>
  new Error(
    "browserType.launch: Executable doesn't exist at /x/chrome-headless-shell\nLooks like Playwright was just installed or updated.",
  );

const cleanups: Array<() => Promise<unknown>> = [];
beforeEach(() => resetBrowserInstallForTests());
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Fails once with Playwright's missing-browser error, then succeeds. */
function missingOnce<T>(then: () => Promise<T>) {
  let calls = 0;
  const launch = vi.fn(async () => {
    calls += 1;
    if (calls === 1) throw missing();
    return then();
  });
  return launch;
}

test("a missing browser installs once at the locked version, then launches", async () => {
  const launch = missingOnce(async () => "browser");
  const install = vi.fn(async (_version: string) => undefined);
  const notify = vi.fn();
  await expect(
    launchWithBrowserInstall(launch, { install, notify, env: {} }),
  ).resolves.toBe("browser");
  expect(await lockedVersion()).toBe("1.62.1");
  expect(playwrightVersion()).toBe(await lockedVersion());
  expect(install).toHaveBeenCalledTimes(1);
  expect(install.mock.calls[0]?.[0]).toBe(await lockedVersion());
  expect(BROWSER_INSTALL_START_LINE).toBe(START);
  expect(notify.mock.calls.map(([line]) => line)).toEqual([
    START,
    expect.stringMatching(DONE),
  ]);
  expect(launch).toHaveBeenCalledTimes(2);
});

test("concurrent launches that both miss install once", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const install = vi.fn(() => gate);
  const deps = { install, notify: () => undefined, env: {} };
  const first = launchWithBrowserInstall(
    missingOnce(async () => 1),
    deps,
  );
  const second = launchWithBrowserInstall(
    missingOnce(async () => 2),
    deps,
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();
  await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
  expect(install).toHaveBeenCalledTimes(1);
});

test.each([
  [{ IDIOM_NO_BROWSER_INSTALL: "1" }, false, false],
  [{ IDIOM_NO_BROWSER_INSTALL: "1" }, true, false],
  [{ CI: "true" }, false, false],
  [{ CI: "true" }, true, true],
  [{ IDIOM_NO_BROWSER_INSTALL: "0" }, false, true],
  [{ CI: "0" }, false, true],
  [{}, false, true],
])(
  "opt-outs: env %j interactive %s installs %s",
  async (env, tty, installs) => {
    const error = missing();
    const launch = vi.fn(async () => {
      if (launch.mock.calls.length === 1) throw error;
      return "browser";
    });
    const install = vi.fn(async (_version: string) => undefined);
    const result = launchWithBrowserInstall(launch, {
      env,
      interactive: () => tty,
      install,
      notify: () => undefined,
    });
    if (installs) await expect(result).resolves.toBe("browser");
    else await expect(result).rejects.toBe(error);
    expect(install).toHaveBeenCalledTimes(installs ? 1 : 0);
    expect(browserInstallDisabled(env, tty)).toBe(!installs);
  },
);

test("a failed install fails the run with the installer's error and the pinned manual line, and a later run retries", async () => {
  const launch = vi.fn(async () => {
    throw missing();
  });
  const install = vi.fn(async () => {
    throw new Error("getaddrinfo ENOTFOUND cdn.playwright.dev");
  });
  const failure = await launchWithBrowserInstall(launch, {
    install,
    notify: () => undefined,
    env: {},
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(RunFailure);
  const run = failure as RunFailure;
  expect(run.cause).toBe("browser-install");
  expect(run.stage).toBe("capture");
  expect(run.headline).toContain("getaddrinfo ENOTFOUND cdn.playwright.dev");
  expect(run.hint).toBe("npx playwright@1.62.1 install chromium");
  expect(manualBrowserInstallCommand()).toBe(run.hint);
  expect(launch).toHaveBeenCalledTimes(1);

  const retry = vi.fn(async () => undefined);
  await expect(
    launchWithBrowserInstall(
      missingOnce(async () => "ok"),
      {
        install: retry,
        notify: () => undefined,
        env: {},
      },
    ),
  ).resolves.toBe("ok");
  expect(retry).toHaveBeenCalledTimes(1);
});

test("other launch errors pass through without an install", async () => {
  const error = new Error("Target closed");
  const install = vi.fn(async (_version: string) => undefined);
  await expect(
    launchWithBrowserInstall(
      async () => {
        throw error;
      },
      { install, env: {} },
    ),
  ).rejects.toBe(error);
  expect(install).not.toHaveBeenCalled();
});

test("an abort during install stays an abort", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled by caller");
  const install = vi.fn(
    (_version: string, signal?: AbortSignal) =>
      new Promise<void>((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  const result = launchWithBrowserInstall(
    missingOnce(async () => "never"),
    { install, notify: () => undefined, env: {} },
    controller.signal,
  ).catch((error: unknown) => error);
  await new Promise((resolve) => setTimeout(resolve, 5));
  controller.abort(reason);
  const error = await result;
  expect(error).toBe(reason);
  expect(error).not.toBeInstanceOf(RunFailure);
});

test("the default installer is Playwright's own CLI from the resolved package", async () => {
  const argv = installerArgv();
  expect(argv.slice(1)).toEqual(["install", "chromium"]);
  expect(argv[0]).toMatch(/node_modules[\\/]playwright[\\/]cli\.js$/);
  await expect(access(argv[0] ?? "")).resolves.toBeUndefined();
});

test("a launcher with a bare stub launch never self-installs", async () => {
  const launcher = createBrowserLauncher({
    launch: async () => {
      throw missing();
    },
  });
  await expect(launcher()).rejects.toThrow("Executable doesn't exist");
});

async function fixturePage(): Promise<string> {
  const server: Server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(
      '<!doctype html><html lang="en"><head><title>Fixture</title></head><body><main><h1>Fixture</h1><p>Hello.</p></main></body></html>',
    );
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "idiom-browser-install-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("quick installs a missing browser, prints both lines on stderr, then reviews", async () => {
  const url = await fixturePage();
  const directory = await temporaryDirectory();
  const install = vi.fn(async (_version: string) => undefined);
  const launch = missingOnce(() => chromium.launch(captureLaunchOptions));
  const stderr: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  const result = await runQuick({
    urls: [url],
    cwd: directory,
    out: join(directory, "report"),
    dependencies: {
      environment: {},
      browserLauncher: createBrowserLauncher({
        launch,
        browserInstall: { install, env: {} },
      }),
    },
  });
  vi.mocked(process.stderr.write).mockRestore();
  expect(install).toHaveBeenCalledTimes(1);
  expect(install.mock.calls[0]?.[0]).toBe("1.62.1");
  expect(stderr).toContain(`${START}\n`);
  expect(stderr.some((line) => DONE.test(line.trimEnd()))).toBe(true);
  expect(result.counts.total).toBeGreaterThan(0);
  expect(result.counts.passed).toBe(result.counts.total);
}, 120_000);

test("quick fails with the install failure and reports nothing as a pass", async () => {
  const directory = await temporaryDirectory();
  const out = join(directory, "report");
  const failure = await runQuick({
    urls: ["http://127.0.0.1:9/"],
    cwd: directory,
    out,
    dependencies: {
      environment: {},
      browserLauncher: createBrowserLauncher({
        launch: async () => {
          throw missing();
        },
        browserInstall: {
          install: async () => {
            throw new Error("ENOSPC: no space left on device");
          },
          notify: () => undefined,
          env: {},
        },
      }),
    },
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(RunFailure);
  expect((failure as RunFailure).hint).toBe(
    "npx playwright@1.62.1 install chromium",
  );
  await expect(access(join(out, "report.md"))).rejects.toThrow();
});

test("opted out, capture fails exactly as before and never calls the installer", async () => {
  const f = await productionFixture();
  cleanups.push(() => rm(f.directory, { recursive: true, force: true }));
  const install = vi.fn(async (_version: string) => undefined);
  const project = projectSchema.parse(f.project);
  const flow = flowSchema.parse({
    ...f.flow,
    states: [{ ...f.flow.states[0], expect: {} }],
  });
  const failure = await runCapture({
    projectDirectory: f.directory,
    project,
    flow,
    dependencies: {
      browserLauncher: createBrowserLauncher({
        launch: async () => {
          throw missing();
        },
        browserInstall: { install, env: { IDIOM_NO_BROWSER_INSTALL: "1" } },
      }),
    },
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(RunFailure);
  expect((failure as RunFailure).cause).toBe("browser-launch");
  expect((failure as RunFailure).hint).toBe("npx playwright install chromium");
  expect(install).not.toHaveBeenCalled();
}, 120_000);

test("MCP carries the install line as progress and a text block, never in structured content", async () => {
  const url = await fixturePage();
  const project = await temporaryDirectory();
  const install = vi.fn(async (_version: string) => undefined);
  const session = await mcpClient({
    project,
    dependencies: {
      quick: {
        environment: {},
        browserLauncher: createBrowserLauncher({
          launch: missingOnce(() => chromium.launch(captureLaunchOptions)),
          browserInstall: { install, env: {} },
        }),
      },
    },
  });
  cleanups.push(session.close);
  const progress: string[] = [];
  const result = (await session.client.callTool(
    { name: "idiom_quick", arguments: { url } },
    { onprogress: (event) => progress.push(event.message ?? "") },
  )) as CallToolResult;
  expect(result.isError).not.toBe(true);
  expect(install).toHaveBeenCalledTimes(1);
  expect(progress).toContain(START);
  const texts = result.content
    .filter((block) => block.type === "text")
    .map((block) => (block as { text: string }).text);
  expect(texts.some((text) => text.startsWith(START))).toBe(true);
  expect(JSON.stringify(result.structuredContent ?? {})).not.toContain(
    "Installing the browser",
  );
  expect(JSON.stringify(result.structuredContent ?? {})).not.toContain(
    "Browser installed",
  );
}, 120_000);
