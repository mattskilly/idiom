// `@mattskilly/idiom` from the packed tarball, installed beside the user's
// own `@playwright/test`, with fixture apps that real `playwright test` runs.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  copyFile,
  cp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { initProject } from "../../src/commands/init.js";

const execFileAsync = promisify(execFile);
export const repositoryRoot = join(import.meta.dirname, "..", "..");
export const PLAYWRIGHT_TIMEOUT = 180_000;

/** This commit's bundles, in the packed payload's dist/. */
export const BUNDLES = [
  "cli.js",
  "main.js",
  "playwright.js",
  "playwright-reporter.js",
];

/**
 * The packed payload under `<temporary>/node_modules/@mattskilly/idiom`, with
 * this commit's bundles in its dist/ and its runtime dependencies nested
 * beneath it as the shrinkwrap installs them, plus the user's own runner.
 */
export async function installPackedIdiom(temporary: string) {
  const modules = join(temporary, "node_modules");
  const idiomRoot = join(modules, "@mattskilly", "idiom");
  const tarball = join(temporary, "idiom.tgz");
  await execFileAsync(
    "bun",
    ["pm", "pack", "--ignore-scripts", "--filename", tarball],
    { cwd: repositoryRoot },
  );
  const extracted = join(temporary, "extracted");
  await mkdir(extracted);
  await execFileAsync("tar", ["-xzf", tarball, "-C", extracted]);
  await mkdir(dirname(idiomRoot), { recursive: true });
  await execFileAsync("mv", [join(extracted, "package"), idiomRoot]);
  await mkdir(join(idiomRoot, "dist"), { recursive: true });
  for (const name of BUNDLES) {
    const built = join(repositoryRoot, "build", name);
    await access(built).catch(() => {
      throw new Error(`${built} is missing: run bun run build first`);
    });
    await copyFile(built, join(idiomRoot, "dist", name));
  }
  const metadata = JSON.parse(
    await readFile(join(repositoryRoot, "package.json"), "utf8"),
  ) as { dependencies: Record<string, string> };
  // Playwright is copied, not symlinked: Idiom's nested runtime and the
  // user's runner are separate real paths, as in a real install, so Node's
  // realpath dedupe can't hide a second runner.
  const copied = ["playwright", "playwright-core"];
  for (const dependency of Object.keys(metadata.dependencies)) {
    const destination = join(idiomRoot, "node_modules", dependency);
    await mkdir(dirname(destination), { recursive: true });
    if (copied.includes(dependency)) continue;
    await symlink(
      join(repositoryRoot, "node_modules", dependency),
      destination,
    );
  }
  for (const name of copied)
    await copyPackage(name, join(idiomRoot, "node_modules", name));
  for (const name of ["@playwright/test", ...copied])
    await copyPackage(name, join(modules, name));
  return { modules, idiomRoot };
}

async function copyPackage(name: string, destination: string) {
  const source = await realpath(join(repositoryRoot, "node_modules", name));
  await mkdir(dirname(destination), { recursive: true });
  await cp(source, destination, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
  });
}

/**
 * Install a second `@playwright/test` under Idiom's own node_modules, the
 * layout that makes Playwright refuse to load. Returns its remover.
 */
export async function addSecondRunner(
  idiomRoot: string,
): Promise<() => Promise<void>> {
  const destination = join(idiomRoot, "node_modules", "@playwright", "test");
  await copyPackage("@playwright/test", destination);
  return () => rm(destination, { recursive: true, force: true });
}

const page = (body: string) =>
  `<!doctype html><html lang="en"><head><title>Fixture</title></head><body style="background:#fff;margin:24px"><main>${body}</main></body></html>`;

/**
 * A signed-in app: `/login` sets a session cookie and redirects to `/home`;
 * `/home` and `/settings` need it; `/gallery` does not.
 */
export async function startAppServer(options: {
  /** Whether `/home`'s greeting has the planted contrast problem. */
  faint: () => boolean;
}): Promise<{ origin: string; close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    const signedIn = /(?:^|;\s*)session=ok/.test(request.headers.cookie ?? "");
    const send = (body: string) => {
      response.setHeader("content-type", "text/html");
      response.end(page(body));
    };
    if (request.url === "/login" && request.method === "POST") {
      response.writeHead(303, {
        "set-cookie": "session=ok; Path=/",
        location: "/home",
      });
      response.end();
      return;
    }
    if (request.url === "/login")
      return send(
        `<form method="post" action="/login"><label>Email <input name="email" type="email"></label> <button type="submit">Sign in</button></form>`,
      );
    if (request.url === "/gallery")
      return send(
        `<p style="color:#222;background:#fff;font-size:16px">Gallery</p>`,
      );
    if (!signedIn) {
      response.writeHead(303, { location: "/login" });
      response.end();
      return;
    }
    if (request.url === "/home")
      return send(
        `<p id="faint" style="color:${options.faint() ? "#bbb" : "#333"};background:#fff;font-size:16px">Welcome back</p>`,
      );
    if (request.url === "/settings")
      return send(
        `<p id="plain" style="color:#222;background:#fff;font-size:16px">Settings</p>`,
      );
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export const signIn = `
async function signIn(page) {
  await page.goto("/home");
  await page.getByLabel("Email").fill("a@example.com");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/home");
}`;

/** An app beside the shared node_modules, with its own Idiom project. */
export async function playwrightApp(
  temporary: string,
  modules: string,
  name: string,
  specs: Record<string, string>,
): Promise<string> {
  const root = join(temporary, name);
  await mkdir(root);
  await symlink(modules, join(root, "node_modules"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name, private: true, type: "module" }),
  );
  await initProject({ project: root, yes: true, write: () => undefined });
  // The loading-stuck window holds every judgement for five seconds.
  const config = join(root, ".idiom", "project.json");
  const project = JSON.parse(await readFile(config, "utf8"));
  project.checks = { ...project.checks, loadingStuck: { enabled: false } };
  await writeFile(config, JSON.stringify(project));
  await writeFile(
    join(root, "playwright.config.mjs"),
    `export default {
  testDir: "tests",
  reporter: "list",
  retries: 0,
  workers: Number(process.env.APP_WORKERS ?? 1),
  fullyParallel: true,
  use: { baseURL: process.env.APP_URL, browserName: "chromium", viewport: { width: 800, height: 600 } },
};
`,
  );
  await mkdir(join(root, "tests"));
  for (const [file, body] of Object.entries(specs)) {
    const path = join(root, "tests", file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }
  return root;
}

/** The environment a child process gets: this process's, without Vitest's. */
export function childEnvironment(
  env: Record<string, string>,
): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith("VITEST") &&
        !key.startsWith("TEST_") &&
        !key.startsWith("IDIOM_PLAYWRIGHT_") &&
        key !== "NODE_OPTIONS" &&
        key !== "IDIOM_UPDATE" &&
        key !== "CI",
    ),
  );
  return { ...inherited, IDIOM_NO_BROWSER_INSTALL: "1", ...env };
}

/** Run a Node script in `cwd` and collect its exit code and output. */
export function runNode(
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      args,
      {
        cwd,
        env: childEnvironment(env),
        timeout: PLAYWRIGHT_TIMEOUT - 10_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const output = `${stdout}\n${stderr}`;
        if (error === null) return resolve({ code: 0, output });
        if (typeof error.code === "number")
          return resolve({ code: error.code, output });
        reject(Object.assign(error, { output }));
      },
    );
  });
}

/** `playwright test` in an app, against `origin`. */
export function runPlaywrightTests(
  root: string,
  origin: string,
  env: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  return runNode(
    [join(root, "node_modules", "@playwright", "test", "cli.js"), "test"],
    root,
    { APP_URL: origin, ...env },
  );
}
