import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll } from "vitest";
import { run } from "../../src/cli.js";
import { checkCommand } from "../../src/commands/check.js";
import { initProject } from "../../src/commands/init.js";
import type { Finding } from "../../src/schemas/finding.js";
import { fixtureCommand } from "./fixture-server.js";
import { STATIC_LOADING_SETTLE_MS } from "./static-fixture.js";

const execute = promisify(execFile);
export const fixtures = resolve(import.meta.dirname, "..", "fixtures");
const directories: string[] = [];
afterAll(async () => {
  await Promise.all(
    directories.map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((accept) => server.listen(0, "127.0.0.1", accept));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await new Promise<void>((accept) => server.close(() => accept()));
  return address.port;
}

/**
 * A project serving `page.html` (first `page`, from fixtures/approved-look)
 * at two viewports, with one `tiles` flow and its `layout` state.
 */
export async function project(page = "tiles-before"): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "idiom-approve-"));
  directories.push(cwd);
  await initProject({ project: cwd, yes: true });
  const port = await freePort();
  await writeFile(
    join(cwd, ".idiom/project.json"),
    JSON.stringify({
      version: 1,
      app: { name: "approve fixture", framework: "other" },
      server: {
        build: "node -e 0",
        start: fixtureCommand(join(fixtures, "fix-loop/server.mjs")),
        readyUrl: `http://127.0.0.1:${port}`,
        port,
        env: { PORT: String(port) },
        startupTimeoutMs: 5000,
      },
      viewports: [
        { name: "desktop", width: 800, height: 600 },
        { name: "mobile", width: 390, height: 844 },
      ],
      capture: {},
      checks: { probe: { enabled: false } },
      design: {},
      model: { provider: "claude-code", model: "unused", maxFindings: 5 },
    }),
  );
  await rm(join(cwd, ".idiom/flows"), { recursive: true, force: true });
  await mkdir(join(cwd, ".idiom/flows"), { recursive: true });
  await writeFile(
    join(cwd, ".idiom/flows/tiles.json"),
    JSON.stringify({
      id: "tiles",
      title: "Layout tiles",
      intent: [],
      setup: [],
      states: [
        {
          id: "layout",
          description: "Layout tiles",
          url: "/",
          expect: {},
          loadingSettleMs: STATIC_LOADING_SETTLE_MS,
        },
      ],
    }),
  );
  await serve(cwd, page);
  await writeFile(join(cwd, ".gitignore"), ".idiom/reports/\n");
  await execute("git", ["init", "-q"], { cwd });
  await execute("git", ["add", "."], { cwd });
  await execute(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "commit",
      "-qm",
      "fixture",
    ],
    { cwd },
  );
  return cwd;
}

export async function serve(cwd: string, page: string) {
  await copyFile(
    join(fixtures, "approved-look", `${page}.html`),
    join(cwd, "page.html"),
  );
}

/** Run idiom in `cwd`; a non-zero exit throws with stderr. */
export async function cli(cwd: string, ...args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(["node", "idiom", "--project", cwd, ...args], {
    cwd,
    stdout: (s) => {
      stdout += s;
    },
    stderr: (s) => {
      stderr += s;
    },
  });
  if (code !== 0) throw new Error(`idiom ${args.join(" ")}: ${stderr}`);
  return JSON.parse(stdout);
}

/** The `approved-look` findings of a fresh check of the `tiles` flow. */
export async function approvedLookFindings(cwd: string): Promise<Finding[]> {
  const check = await checkCommand({ project: cwd, flow: "tiles", all: true });
  const findings: Finding[] = JSON.parse(
    await readFile(join(check.runDirectory, "findings.json"), "utf8"),
  );
  return findings.filter((finding) => finding.category === "approved-look");
}
