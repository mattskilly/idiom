import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { RunFailure } from "../errors.js";

/**
 * The browser installs itself: when a capture launch finds no Chromium at the
 * locked Playwright revision, Idiom runs the same Playwright installer it
 * would ask the user to run, once per machine, then launches again.
 */

const require = createRequire(import.meta.url);

let version: string | undefined;

/** The Playwright version Idiom resolved: the lockfile's pin. */
export function playwrightVersion(): string {
  version ??= (require("playwright/package.json") as { version: string })
    .version;
  return version;
}

/** The manual install line, pinned to the locked version. */
export function manualBrowserInstallCommand(
  pinned: string = playwrightVersion(),
): string {
  return `npx playwright@${pinned} install chromium`;
}

export const BROWSER_INSTALL_START_LINE =
  "Installing the browser Idiom captures with (one time, ~150 MB)…";

export function browserInstalledLine(pinned: string, ms: number): string {
  return `Browser installed (Chromium for Playwright ${pinned}) in ${(ms / 1000).toFixed(1)}s.`;
}

/** Playwright's own wording when the browser binary is not installed. */
export function isMissingBrowserError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Executable doesn't exist/i.test(message);
}

// Same rule as src/update/notice.ts: set, non-empty, and not 0/false.
const enabled = (value: string | undefined): boolean =>
  value !== undefined &&
  value.trim() !== "" &&
  !["0", "false"].includes(value.trim().toLowerCase());

const defaultInteractive = (): boolean =>
  Boolean(process.stdin.isTTY || process.stderr.isTTY);

/** `IDIOM_NO_BROWSER_INSTALL`, or `CI` without a TTY, keeps the fail-fast hint. */
export function browserInstallDisabled(
  env: Record<string, string | undefined> = process.env,
  interactive: boolean = defaultInteractive(),
): boolean {
  if (enabled(env.IDIOM_NO_BROWSER_INSTALL)) return true;
  return enabled(env.CI) && !interactive;
}

/** The argv after `node`: Playwright's own CLI from the exact package Idiom resolved. */
export function installerArgv(): string[] {
  const cli = join(
    dirname(require.resolve("playwright/package.json")),
    "cli.js",
  );
  return [cli, "install", "chromium"];
}

class InstallerError extends Error {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message);
    this.name = "InstallerError";
  }
}

const OUTPUT_LINES = 40;

/** Runs the installer with piped stdio: stdout carries MCP's JSON-RPC, so nothing is forwarded. */
function defaultInstall(_pinned: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const lines: string[] = [];
    let partial = "";
    const keep = (chunk: Buffer) => {
      const text = partial + chunk.toString("utf8");
      const split = text.split(/\r?\n|\r/);
      partial = split.pop() ?? "";
      for (const line of split) if (line.trim() !== "") lines.push(line);
      if (lines.length > OUTPUT_LINES)
        lines.splice(0, lines.length - OUTPUT_LINES);
    };
    const output = () =>
      [...lines, ...(partial.trim() === "" ? [] : [partial])].join("\n");
    const child = spawn(process.execPath, installerArgv(), {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const abort = () => {
      // Only our own child, by its handle.
      child.kill();
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    child.once("error", (error) => {
      signal?.removeEventListener("abort", abort);
      reject(new InstallerError(error.message, output()));
    });
    child.once("close", (code, killed) => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) return;
      if (code === 0) resolve();
      else {
        const tail = output();
        const first = tail
          .split("\n")
          .map((line) => line.trim())
          .find((line) => line !== "" && !/^\s*at /.test(line));
        reject(
          new InstallerError(
            first ??
              `the Playwright installer exited with ${code ?? `signal ${killed}`}`,
            tail,
          ),
        );
      }
    });
  });
}

export type BrowserInstallDependencies = {
  env?: Record<string, string | undefined> | undefined;
  interactive?: (() => boolean) | undefined;
  install?:
    | ((version: string, signal?: AbortSignal) => Promise<void>)
    | undefined;
  notify?: ((line: string) => void) | undefined;
  monotonicNow?: (() => number) | undefined;
};

let pending: Promise<void> | undefined;

export function resetBrowserInstallForTests(): void {
  pending = undefined;
}

export function writeStderrLine(line: string): void {
  process.stderr.write(`${line}\n`);
}

function installFailure(error: unknown): RunFailure {
  const message = error instanceof Error ? error.message : String(error);
  const first =
    message
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "") ?? "no message";
  const output = error instanceof InstallerError ? error.output : message;
  return new RunFailure({
    stage: "capture",
    cause: "browser-install",
    headline: `capture failed to start: browser install — ${first}`,
    detail: output,
    hint: manualBrowserInstallCommand(),
  });
}

/** Installs at most once per process at a time; a failure clears the memo so a later run retries. */
function installOnce(
  deps: BrowserInstallDependencies,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (pending) return pending;
  const pinned = playwrightVersion();
  const notify = deps.notify ?? writeStderrLine;
  const clock = deps.monotonicNow ?? (() => performance.now());
  const install = deps.install ?? defaultInstall;
  const run = (async () => {
    notify(BROWSER_INSTALL_START_LINE);
    const started = clock();
    await install(pinned, signal);
    notify(browserInstalledLine(pinned, Math.max(0, clock() - started)));
  })();
  pending = run;
  run.catch(() => {
    if (pending === run) pending = undefined;
  });
  return run;
}

/**
 * Launch; on Playwright's missing-executable error (and install allowed),
 * install the locked browser once and launch once more.
 */
export async function launchWithBrowserInstall<T>(
  launch: () => Promise<T>,
  deps: BrowserInstallDependencies = {},
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await launch();
  } catch (error) {
    if (!isMissingBrowserError(error)) throw error;
    const interactive = (deps.interactive ?? defaultInteractive)();
    if (browserInstallDisabled(deps.env ?? process.env, interactive))
      throw error;
    try {
      await installOnce(deps, signal);
    } catch (installError) {
      if (signal?.aborted) throw signal.reason;
      throw installFailure(installError);
    }
    signal?.throwIfAborted();
    return launch();
  }
}
