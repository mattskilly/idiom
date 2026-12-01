import { type Browser, chromium } from "playwright";
import { expect, vi } from "vitest";
import {
  type BrowserInstallDependencies,
  manualBrowserInstallCommand,
  resetBrowserInstallForTests,
} from "../../src/capture/browser-install.js";
import { setDefaultBrowserLaunchForTests } from "../../src/capture/launch.js";
import { RunFailure } from "../../src/errors.js";

export const missing = () =>
  new Error(
    "browserType.launch: Executable doesn't exist at /x/chrome-headless-shell\nLooks like Playwright was just installed or updated.",
  );
export const optOuts = [
  {
    label: "explicit opt-out",
    env: { IDIOM_NO_BROWSER_INSTALL: "1" },
    interactive: () => true,
  },
  { label: "CI without a TTY", env: { CI: "1" }, interactive: () => false },
];

export function armLaunch(
  launch: () => Promise<Browser>,
  overrides: BrowserInstallDependencies = {},
) {
  resetBrowserInstallForTests();
  const notices: string[] = [];
  const install = vi.fn(async () => undefined);
  const stub = vi.fn(launch);
  setDefaultBrowserLaunchForTests({
    launch: stub,
    install,
    env: {},
    interactive: () => true,
    notify: (line) => notices.push(line),
    ...overrides,
  });
  return { launch: stub, install, notices };
}
export function armMissingOnce(overrides: BrowserInstallDependencies = {}) {
  let calls = 0;
  return armLaunch(async () => {
    if (++calls === 1) throw missing();
    return chromium.launch({ headless: true });
  }, overrides);
}
export function armLaunchError(
  error: unknown,
  overrides: BrowserInstallDependencies = {},
) {
  return armLaunch(async () => {
    throw error;
  }, overrides);
}
export function disarm() {
  setDefaultBrowserLaunchForTests(undefined);
  resetBrowserInstallForTests();
}
export function expectInstallFailure(
  error: unknown,
): asserts error is RunFailure {
  expect(error).toBeInstanceOf(RunFailure);
  expect(error).toMatchObject({
    stage: "capture",
    cause: "browser-install",
    hint: manualBrowserInstallCommand(),
  });
}
