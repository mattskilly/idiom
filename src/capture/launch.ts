import { AsyncLocalStorage } from "node:async_hooks";
import { type Browser, chromium } from "playwright";
import { RunFailure } from "../errors.js";
import {
  type BrowserInstallDependencies,
  browserInstallDisabled,
  isMissingBrowserError,
  launchWithBrowserInstall,
  manualBrowserInstallCommand,
  writeStderrLine,
} from "./browser-install.js";

const notices = new AsyncLocalStorage<(line: string) => void>();
type LaunchOverride = BrowserInstallDependencies & {
  launch?: (() => Promise<Browser>) | undefined;
};
let testOverride: LaunchOverride | undefined;

/** Test-only seam; never changes an explicitly injected launch at a call site. */
export function setDefaultBrowserLaunchForTests(
  override?: LaunchOverride,
): void {
  testOverride = override;
}

export function withBrowserInstallNotices<T>(
  sink: (line: string) => void,
  work: () => Promise<T>,
): Promise<T> {
  return notices.run(sink, work);
}

/** Default Chromium for commands outside the capture runtime. */
export async function launchDefaultChromium(
  options: { headless?: boolean } = {},
): Promise<Browser> {
  const deps = testOverride;
  const env = deps?.env ?? process.env;
  const interactive =
    deps?.interactive?.() ??
    Boolean(process.stdin.isTTY || process.stderr.isTTY);
  try {
    return await launchWithBrowserInstall(
      deps?.launch ??
        (() => chromium.launch({ headless: options.headless ?? true })),
      {
        ...deps,
        env,
        interactive: () => interactive,
        notify: deps?.notify ?? notices.getStore() ?? writeStderrLine,
      },
    );
  } catch (error) {
    if (error instanceof RunFailure) throw error;
    if (
      isMissingBrowserError(error) &&
      browserInstallDisabled(env, interactive)
    ) {
      throw new RunFailure({
        stage: "capture",
        cause: "browser-install",
        headline: "Browser missing; automatic browser installation is disabled",
        detail: error instanceof Error ? error.message : String(error),
        hint: manualBrowserInstallCommand(),
      });
    }
    throw error;
  }
}
