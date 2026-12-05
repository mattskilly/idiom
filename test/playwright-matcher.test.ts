// `@mattskilly/idiom/playwright` from the packed tarball, installed beside
// the user's own `@playwright/test`, run by real `playwright test`.
import { execFile } from "node:child_process";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { initProject } from "../src/commands/init.js";

const execFileAsync = promisify(execFile);
const repositoryRoot = join(import.meta.dirname, "..");
const PLAYWRIGHT_TIMEOUT = 180_000;

let temporary: string;
let modules: string;
let idiomRoot: string;
let origin: string;
let server: Server;
let planted = true;

const page = (body: string) =>
  `<!doctype html><html lang="en"><head><title>Fixture</title></head><body style="background:#fff;margin:24px">${body}</body></html>`;

beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), "idiom-pw-matcher-"));
  modules = join(temporary, "node_modules");
  idiomRoot = join(modules, "@mattskilly", "idiom");

  // The packed payload, this commit's bundles in its dist/, and its runtime
  // dependencies nested beneath it as the shrinkwrap installs them.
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
  for (const name of ["cli.js", "main.js", "playwright.js"]) {
    const built = join(repositoryRoot, "build", name);
    await access(built).catch(() => {
      throw new Error(`${built} is missing: run bun run build first`);
    });
    await copyFile(built, join(idiomRoot, "dist", name));
  }
  const metadata = JSON.parse(
    await readFile(join(repositoryRoot, "package.json"), "utf8"),
  ) as { dependencies: Record<string, string> };
  for (const dependency of Object.keys(metadata.dependencies)) {
    const destination = join(idiomRoot, "node_modules", dependency);
    await mkdir(dirname(destination), { recursive: true });
    await symlink(
      join(repositoryRoot, "node_modules", dependency),
      destination,
    );
  }
  // The user's own test runner.
  await mkdir(join(modules, "@playwright"), { recursive: true });
  await symlink(
    join(repositoryRoot, "node_modules", "@playwright", "test"),
    join(modules, "@playwright", "test"),
  );

  server = createServer((request, response) => {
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
    if (!signedIn) {
      response.writeHead(303, { location: "/login" });
      response.end();
      return;
    }
    if (request.url === "/home")
      return send(
        `<p id="faint" style="color:${planted ? "#bbb" : "#333"};background:#fff;font-size:16px">Welcome back</p>`,
      );
    if (request.url === "/settings")
      return send(
        `<p id="plain" style="color:#222;background:#fff;font-size:16px">Settings</p>`,
      );
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, PLAYWRIGHT_TIMEOUT);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise<void>((done) => server?.close(() => done()));
  await rm(temporary, { recursive: true, force: true });
});

const signIn = `
async function signIn(page) {
  await page.goto("/home");
  await page.getByLabel("Email").fill("a@example.com");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/home");
}`;

/** An app beside the shared node_modules, with its own Idiom project. */
async function app(name: string, specs: Record<string, string>) {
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
  for (const [file, body] of Object.entries(specs))
    await writeFile(join(root, "tests", file), body);
  return root;
}

async function playwright(
  root: string,
  env: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith("VITEST") &&
        !key.startsWith("TEST_") &&
        key !== "NODE_OPTIONS" &&
        key !== "IDIOM_UPDATE" &&
        key !== "CI",
    ),
  );
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [join(root, "node_modules", "@playwright", "test", "cli.js"), "test"],
      {
        cwd: root,
        env: {
          ...inherited,
          IDIOM_NO_BROWSER_INSTALL: "1",
          APP_URL: origin,
          ...env,
        },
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

const liveRuns = async (root: string) =>
  (await readdir(join(root, ".idiom", "reports"))).filter((entry) =>
    /-live(?:-\d+)?$/.test(entry),
  );

test(
  "a signed-in page with a planted contrast problem fails with the finding, then passes once fixed",
  async () => {
    const root = await app("single", {
      "home.spec.mjs": `import { test, expect } from "@mattskilly/idiom/playwright";
${signIn}
test("home", async ({ page }) => {
  await signIn(page);
  await expect(page).toPassIdiom({ state: "home" });
});
`,
    });
    planted = true;
    const failed = await playwright(root);
    expect(failed.code, failed.output).not.toBe(0);
    expect(failed.output).not.toContain(
      "Requiring @playwright/test second time",
    );
    expect(failed.output).toContain("axe:color-contrast — ");
    expect(failed.output).toContain("#faint");
    expect(failed.output).toMatch(/measured: \S/);
    expect(failed.output).toMatch(/fix: \S/);
    const crop = failed.output.match(/crop: (\S+\.png)/)?.[1];
    expect(crop, failed.output).toBeDefined();
    expect(await stat(crop as string)).toBeTruthy();

    planted = false;
    const passed = await playwright(root);
    expect(passed.code, passed.output).toBe(0);

    // Recording a baseline accepts the planted problem from then on.
    planted = true;
    const recorded = await playwright(root, { IDIOM_UPDATE: "1" });
    expect(recorded.code, recorded.output).toBe(0);
    const accepted = await playwright(root);
    expect(accepted.code, accepted.output).toBe(0);
  },
  PLAYWRIGHT_TIMEOUT * 2,
);

test(
  "two workers write one run holding both states, announced once",
  async () => {
    planted = false;
    const barrier = join(temporary, "barrier");
    await mkdir(barrier);
    const spec = (
      state: string,
    ) => `import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@mattskilly/idiom/playwright";
${signIn}
test("${state}", async ({ page }, info) => {
  // Both tests wait for each other, so two workers must be running.
  writeFileSync(join(process.env.APP_BARRIER, String(info.workerIndex)), "");
  const until = Date.now() + 20_000;
  while (readdirSync(process.env.APP_BARRIER).length < 2 && Date.now() < until)
    await new Promise((done) => setTimeout(done, 50));
  await signIn(page);
  if ("${state}" !== "home") await page.goto("/${state}");
  await expect(page).toPassIdiom({ state: "${state}" });
});
`;
    const root = await app("workers", {
      "home.spec.mjs": spec("home"),
      "settings.spec.mjs": spec("settings"),
    });
    const result = await playwright(root, {
      APP_WORKERS: "2",
      APP_BARRIER: barrier,
    });
    expect(result.code, result.output).toBe(0);
    expect(await readdir(barrier)).toHaveLength(2);

    const runs = await liveRuns(root);
    expect(runs).toHaveLength(1);
    const runDirectory = join(root, ".idiom", "reports", runs[0] as string);
    const ledger = JSON.parse(
      await readFile(join(runDirectory, "live-run.json"), "utf8"),
    ) as { tuples: Array<{ state: string }> };
    expect(ledger.tuples.map((tuple) => tuple.state).sort()).toEqual([
      "home",
      "settings",
    ]);
    await access(join(runDirectory, "findings.json"));
    const announced = [...result.output.matchAll(/Idiom run (\S+):/g)].map(
      (match) => match[1],
    );
    expect(announced, result.output).toEqual([runs[0]]);
  },
  PLAYWRIGHT_TIMEOUT,
);

test("the entry resolves beside the user's @playwright/test with no second runner", async () => {
  const packed = JSON.parse(
    await readFile(join(idiomRoot, "package.json"), "utf8"),
  );
  expect(packed.peerDependencies["@playwright/test"]).toBeDefined();
  expect(packed.peerDependenciesMeta["@playwright/test"]).toEqual({
    optional: true,
  });
  expect(packed.dependencies["@playwright/test"]).toBeUndefined();
  const shrinkwrap = JSON.parse(
    await readFile(join(idiomRoot, "npm-shrinkwrap.json"), "utf8"),
  ) as { packages: Record<string, unknown> };
  expect(
    Object.keys(shrinkwrap.packages).filter((key) =>
      key.endsWith("node_modules/@playwright/test"),
    ),
  ).toEqual([]);

  // Through the exports map, and the runner it loads is the user's copy.
  const root = join(temporary, "resolve");
  await mkdir(root);
  await symlink(modules, join(root, "node_modules"));
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { createRequire } from "node:module";
const entry = import.meta.resolve("@mattskilly/idiom/playwright");
const runner = createRequire(entry).resolve("@playwright/test");
console.log(JSON.stringify({ entry, runner }));`,
    ],
    { cwd: root },
  );
  const resolved = JSON.parse(stdout) as { entry: string; runner: string };
  expect(resolved.entry).toMatch(/\/@mattskilly\/idiom\/dist\/playwright\.js$/);
  expect(await realpath(dirname(resolved.runner))).toBe(
    await realpath(join(modules, "@playwright", "test")),
  );
  // Exactly one runner in the install: the user's.
  const copies: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (path.endsWith("/@playwright/test")) copies.push(path);
      if (entry.isDirectory()) await walk(path);
    }
  };
  await walk(modules);
  expect(copies).toEqual([join(modules, "@playwright", "test")]);

  const bundle = await readFile(
    join(idiomRoot, "dist", "playwright.js"),
    "utf8",
  );
  expect(bundle).toMatch(/from "@playwright\/test"/);
  expect(bundle).not.toMatch(/["']playwright\/test["']/);
  expect(bundle).not.toContain("__pw_initiator__");
});
