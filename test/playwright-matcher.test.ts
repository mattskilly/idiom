// `@mattskilly/idiom/playwright` from the packed tarball, installed beside
// the user's own `@playwright/test`, run by real `playwright test`.
import { execFile, spawn, spawnSync } from "node:child_process";
import {
  access,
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
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  addSecondRunner,
  childEnvironment,
  installPackedIdiom,
  PLAYWRIGHT_TIMEOUT,
  playwrightApp,
  repositoryRoot,
  runPlaywrightTests,
  signIn,
  startAppServer,
} from "./support/playwright-app.js";

const execFileAsync = promisify(execFile);

let temporary: string;
let modules: string;
let idiomRoot: string;
let origin: string;
let closeServer: (() => Promise<void>) | undefined;
let planted = true;

beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), "idiom-pw-matcher-"));
  ({ modules, idiomRoot } = await installPackedIdiom(temporary));
  const server = await startAppServer({ faint: () => planted });
  origin = server.origin;
  closeServer = server.close;
}, PLAYWRIGHT_TIMEOUT);

afterAll(async () => {
  await closeServer?.();
  await rm(temporary, { recursive: true, force: true });
});

const app = (name: string, specs: Record<string, string>) =>
  playwrightApp(temporary, modules, name, specs);
const playwright = (root: string, env: Record<string, string> = {}) =>
  runPlaywrightTests(root, origin, env);

const liveRuns = async (root: string) =>
  (await readdir(join(root, ".idiom", "reports"))).filter((entry) =>
    /-live(?:-\d+)?$/.test(entry),
  );

test(
  "the guide's unchanged config and signed-in test judge the reached page",
  async () => {
    const guide = await readFile(
      join(repositoryRoot, "site/docs/use-idiom-in-playwright-tests.md"),
      "utf8",
    );
    const block = (language: string, file: string) => {
      const blocks = [
        ...guide.matchAll(/^```([^\n]*)\n([\s\S]*?)^```$/gm),
      ].filter((match) => match[1] === `${language} title="${file}"`);
      expect(
        blocks,
        `expected exactly one guide block for ${file}`,
      ).toHaveLength(1);
      return blocks[0]?.[2] as string;
    };
    const root = await app("guide", {
      "home.spec.ts": block("ts", "tests/home.spec.ts"),
    });
    await writeFile(
      join(root, "playwright.config.mjs"),
      block("js", "playwright.config.mjs"),
    );
    try {
      planted = false;
      const passed = await playwright(root);
      expect(passed.code, passed.output).toBe(0);
      const runs = await liveRuns(root);
      expect(runs).toHaveLength(1);
      const runDirectory = join(root, ".idiom", "reports", runs[0] as string);
      const ledger = JSON.parse(
        await readFile(join(runDirectory, "live-run.json"), "utf8"),
      ) as { tuples: Array<{ state: string }> };
      expect(ledger.tuples.map((tuple) => tuple.state)).toEqual(["home"]);
      await access(join(runDirectory, "report.html"));
      await access(join(runDirectory, "findings.json"));
      expect(
        passed.output.match(/Idiom run \S+:/g),
        passed.output,
      ).toHaveLength(1);

      // The runner was killed outright: the run never finished. The next
      // `playwright test` finishes it beside its own run.
      for (const name of ["findings.json", "report.md", "report.html"])
        await rm(join(runDirectory, name));
      const exited = spawnSync(process.execPath, ["-e", ""]).pid as number;
      await mkdir(join(runDirectory, ".processes"));
      await writeFile(join(runDirectory, ".processes", String(exited)), "");

      planted = true;
      const failed = await playwright(root);
      expect(failed.code, failed.output).not.toBe(0);
      expect(failed.output).toContain("axe:color-contrast — ");
      expect(failed.output).toContain("#faint");
      expect(failed.output).toContain(`Idiom recovered run ${runs[0]}`);
      expect(
        failed.output.match(/Idiom run \S+:/g),
        failed.output,
      ).toHaveLength(1);
      await access(join(runDirectory, "report.html"));
      await access(join(runDirectory, "findings.json"));
    } finally {
      planted = true;
    }
  },
  PLAYWRIGHT_TIMEOUT * 2,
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

const ledgerOf = async (root: string) => {
  const runs = await liveRuns(root);
  expect(runs).toHaveLength(1);
  const runDirectory = join(root, ".idiom", "reports", runs[0] as string);
  const ledger = JSON.parse(
    await readFile(join(runDirectory, "live-run.json"), "utf8"),
  ) as {
    tuples: Array<{ state: string }>;
    unfinished?: Array<{ state: string }>;
  };
  return { runId: runs[0] as string, runDirectory, ledger };
};

const threeStates = (
  middle: string,
) => `import { test, expect } from "@mattskilly/idiom/playwright";
${signIn}
test("home", async ({ page }) => {
  await signIn(page);
  await expect(page).toPassIdiom({ state: "home" });
});
test("settings", async ({ page }) => {
  await signIn(page);
  await page.goto("/settings");
${middle}
});
test("gallery", async ({ page }) => {
  await page.goto("/gallery");
  await expect(page).toPassIdiom({ state: "gallery" });
});
`;

test(
  "a failed test restarts the worker, and the run is announced once, after the last test",
  async () => {
    planted = false;
    const root = await app("restart", {
      "states.spec.mjs":
        threeStates(`  await expect(page).toPassIdiom({ state: "settings" });
  throw new Error("planted failure");`),
    });
    const result = await playwright(root);
    expect(result.code, result.output).not.toBe(0);
    const { runId, runDirectory, ledger } = await ledgerOf(root);
    expect(ledger.tuples.map((tuple) => tuple.state).sort()).toEqual([
      "gallery",
      "home",
      "settings",
    ]);
    await access(join(runDirectory, "findings.json"));
    const announced = [...result.output.matchAll(/Idiom run (\S+):/g)];
    expect(
      announced.map((match) => match[1]),
      result.output,
    ).toEqual([runId]);
    const lastTest = result.output.search(/›\s*gallery/);
    expect(lastTest, result.output).toBeGreaterThan(-1);
    expect(announced[0]?.index).toBeGreaterThan(lastTest);
  },
  PLAYWRIGHT_TIMEOUT,
);

test(
  "a worker killed mid-judgement still yields a finalized run naming its state unfinished",
  async () => {
    planted = false;
    const root = await app("killed", {
      "states.spec.mjs": `import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
${threeStates(`  // Die at the judgement's first page read once its intent is complete on
  // disk: after the state is marked begun, before anything is captured.
  const reports = join(process.cwd(), ".idiom", "reports");
  const begun = () => {
    let runs = [];
    try { runs = readdirSync(reports); } catch {}
    for (const run of runs) {
      let names = [];
      try { names = readdirSync(join(reports, run, ".pending")); } catch {}
      for (const name of names)
        try {
          if (JSON.parse(readFileSync(join(reports, run, ".pending", name), "utf8")).state === "settings")
            return true;
        } catch {}
    }
    return false;
  };
  for (const method of ["url", "viewportSize"]) {
    const original = page[method].bind(page);
    page[method] = (...args) => {
      if (begun()) process.kill(process.pid, "SIGKILL");
      return original(...args);
    };
  }
  await expect(page).toPassIdiom({ state: "settings" });`)}`,
    });
    const result = await playwright(root);
    expect(result.code, result.output).not.toBe(0);
    const { runId, runDirectory, ledger } = await ledgerOf(root);
    expect(ledger.tuples.map((tuple) => tuple.state).sort()).toEqual([
      "gallery",
      "home",
    ]);
    expect(ledger.unfinished?.map((entry) => entry.state)).toEqual([
      "settings",
    ]);
    await access(join(runDirectory, "findings.json"));
    await access(join(runDirectory, "report.html"));
    const entries = await readdir(runDirectory);
    expect(entries).not.toContain(".staging");
    expect(entries).not.toContain(".pending");
    const announced = result.output.match(/Idiom run \S+:.*/g) ?? [];
    expect(announced, result.output).toHaveLength(1);
    expect(announced[0]).toContain(runId);
    expect(announced[0]).toContain("unfinished: settings");
  },
  PLAYWRIGHT_TIMEOUT,
);

test(
  "a runner held open after a failure (the HTML reporter's served report) finalizes when signalled",
  async () => {
    planted = false;
    const root = await app("held", {
      "states.spec.mjs":
        threeStates(`  await expect(page).toPassIdiom({ state: "settings" });
  throw new Error("planted failure");`),
    });
    // Like the HTML reporter after a failed run: onExit serves until killed,
    // with a browser opener still running.
    await writeFile(
      join(root, "hold.mjs"),
      `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
export default class {
  onExit() {
    // A child that outlives the run, like \`open --wait-apps\`; it leaves
    // when the runner is gone.
    spawn(process.execPath, ["-e", \`setInterval(() => { try { process.kill(\${process.pid}, 0); } catch { process.exit(); } }, 200);\`], { stdio: "ignore" });
    createServer().listen(0, () => writeFileSync("held", ""));
    return new Promise(() => {});
  }
}
`,
    );
    const config = join(root, "playwright.config.mjs");
    await writeFile(
      config,
      (await readFile(config, "utf8")).replace(
        'reporter: "list"',
        'reporter: [["list"], ["./hold.mjs"]]',
      ),
    );
    const runner = spawn(
      process.execPath,
      [join(root, "node_modules", "@playwright", "test", "cli.js"), "test"],
      { cwd: root, env: childEnvironment({ APP_URL: origin }) },
    );
    let output = "";
    runner.stdout.on("data", (chunk) => {
      output += chunk;
    });
    runner.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const ended = new Promise<NodeJS.Signals | null>((resolve) =>
      runner.on("close", (_code, signal) => resolve(signal)),
    );
    try {
      await expect
        .poll(
          () =>
            access(join(root, "held")).then(
              () => true,
              () => false,
            ),
          {
            timeout: PLAYWRIGHT_TIMEOUT - 30_000,
            interval: 100,
          },
        )
        .toBe(true);
      expect(output).not.toMatch(/Idiom run /);
      runner.kill("SIGINT");
      expect(await ended, output).toBe("SIGINT");
    } finally {
      runner.kill("SIGKILL");
    }
    const { runId, runDirectory, ledger } = await ledgerOf(root);
    expect(ledger.tuples.map((tuple) => tuple.state).sort()).toEqual([
      "gallery",
      "home",
      "settings",
    ]);
    await access(join(runDirectory, "report.html"));
    expect(await readdir(runDirectory)).not.toContain(".staging");
    const announced = [...output.matchAll(/Idiom run (\S+):/g)];
    expect(
      announced.map((match) => match[1]),
      output,
    ).toEqual([runId]);
  },
  PLAYWRIGHT_TIMEOUT,
);

test(
  "the entry resolves beside the user's @playwright/test with no second runner",
  async () => {
    const packed = JSON.parse(
      await readFile(join(idiomRoot, "package.json"), "utf8"),
    );
    // The peer range is the minor this repository tests, the same runner the
    // install below holds.
    const repository = JSON.parse(
      await readFile(join(repositoryRoot, "package.json"), "utf8"),
    );
    const tested = repository.devDependencies["@playwright/test"] as string;
    expect(tested).toMatch(/^\d+\.\d+\.\d+$/);
    expect(repository.dependencies.playwright).toBe(tested);
    expect(packed.peerDependencies["@playwright/test"]).toBe(
      `^${tested.split(".").slice(0, 2).join(".")}.0`,
    );
    expect(
      JSON.parse(
        await readFile(
          join(modules, "@playwright", "test", "package.json"),
          "utf8",
        ),
      ).version,
    ).toBe(tested);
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
    expect(resolved.entry).toMatch(
      /\/@mattskilly\/idiom\/dist\/playwright\.js$/,
    );
    const userRunner = join(modules, "@playwright", "test");
    expect(await realpath(dirname(resolved.runner))).toBe(
      await realpath(userRunner),
    );
    // Idiom's nested Playwright is its own copy, so nothing dedupes a second runner.
    expect(
      await realpath(join(idiomRoot, "node_modules", "playwright")),
    ).not.toBe(await realpath(join(modules, "playwright")));
    // Exactly one runner in the install: the user's.
    const runners = async () => {
      const copies: string[] = [];
      const walk = async (directory: string): Promise<void> => {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name);
          if (path.endsWith("/@playwright/test")) copies.push(path);
          if (entry.isDirectory()) await walk(path);
        }
      };
      await walk(modules);
      return copies.sort();
    };
    expect(await runners()).toEqual([userRunner]);

    // A second runner under Idiom is found, and Playwright refuses to run.
    const removeSecond = await addSecondRunner(idiomRoot);
    try {
      expect(await runners()).toHaveLength(2);
      const second = await execFileAsync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { createRequire } from "node:module";
console.log(createRequire(import.meta.resolve("@mattskilly/idiom/playwright")).resolve("@playwright/test"));`,
        ],
        { cwd: root },
      );
      expect(await realpath(dirname(second.stdout.trim()))).not.toBe(
        await realpath(userRunner),
      );
      const app = await playwrightApp(temporary, modules, "second-runner", {
        "home.spec.mjs": `import { test, expect } from "@mattskilly/idiom/playwright";
test("home", async ({ page }) => {
  await page.goto("/gallery");
  await expect(page).toPassIdiom({ state: "home" });
});
`,
      });
      const refused = await playwright(app);
      expect(refused.code, refused.output).not.toBe(0);
      expect(refused.output).toMatch(
        /Requiring @playwright\/test second time|No tests found/,
      );
    } finally {
      await removeSecond();
    }

    const bundle = await readFile(
      join(idiomRoot, "dist", "playwright.js"),
      "utf8",
    );
    expect(bundle).toMatch(/from "@playwright\/test"/);
    expect(bundle).not.toMatch(/["']playwright\/test["']/);
    expect(bundle).not.toContain("__pw_initiator__");
  },
  PLAYWRIGHT_TIMEOUT,
);
