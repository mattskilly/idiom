// `idiom init --from-playwright` and `idiom check` on what it proposes, from
// the packed tarball, against real `playwright test` runs.
import { execFile } from "node:child_process";
import {
  access,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  installPackedIdiom,
  PLAYWRIGHT_TIMEOUT,
  playwrightApp,
  runNode,
  signIn,
  startAppServer,
} from "./support/playwright-app.js";

const execFileAsync = promisify(execFile);

let temporary: string;
let root: string;
let idiom: string;
let origin: string;
let closeServer: (() => Promise<void>) | undefined;

beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), "idiom-pw-discover-"));
  const { modules, idiomRoot } = await installPackedIdiom(temporary);
  idiom = join(idiomRoot, "dist", "cli.js");
  const server = await startAppServer({ faint: () => false });
  origin = server.origin;
  closeServer = server.close;
  // File paths are literal even though Playwright accepts regex CLI filters.
  // Reuse these captures to cover brackets and parentheses without extra runs.
  root = await playwrightApp(temporary, modules, "discovery", {
    "[gallery].spec.mjs": `import { test, expect } from "@mattskilly/idiom/playwright";
test("gallery", async ({ page }) => {
  await page.goto("/gallery");
  await expect(page.locator("main")).toHaveScreenshot("gallery.png");
});
test("evaluation", async ({ page }) => {
  await page.goto("/gallery");
  await page.evaluate(() => { document.querySelector("main").textContent = "Page evaluated"; });
  await expect(page).toHaveScreenshot("page-evaluated.png");
  await page.locator("main").evaluate(main => { main.textContent = "Locator evaluated"; });
  await expect(page.locator("main")).toHaveScreenshot("locator-evaluated.png");
});
test.describe("authenticated", () => {
  test.use({ storageState: { cookies: [{ name: "session", value: "ok", url: process.env.APP_URL }], origins: [] } });
  test("session", async ({ page }) => {
    await page.goto("/home");
    await expect(page).toHaveScreenshot("authenticated.png");
  });
});
`,
    "(account).spec.mjs": `import { appendFileSync, existsSync } from "node:fs";
import { test as base, expect, mergeTests } from "@mattskilly/idiom/playwright";
const test = mergeTests(base.extend({}).extend({}), base.extend({})).extend({});
${signIn}
test("account", async ({ page }) => {
  appendFileSync("account-runs.txt", "run\\n"); await page.goto("/login");
  await expect(async () => {
    await page.getByLabel("Email").fill("a@example.com");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/home");
    await expect(page).toHaveScreenshot("retry-login.png");
  }).toPass({ timeout: 2_000 });
  await expect(page).toHaveScreenshot("after-retry.png");
  await test.step("profile", async () => {
    await expect(page.getByText("Welcome back")).toBeVisible();
  });
  if (existsSync("broken")) throw new Error("planted failure before settings");
  await test.step("settings", async () => {
    await page.goto("/settings");
  });
});
`,
    "hooks.spec.mjs": `import { test, expect } from "@mattskilly/idiom/playwright";
${signIn}
test.describe("early hook", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await test.step("early-setup", async () => {
      await page.locator("main").evaluate(main => { main.textContent = "Early hook setup"; });
    });
  });
  test("early owner", async () => {});
});
test("unrelated", async ({ page }) => { await page.goto("/gallery"); });
test.describe("late hook", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await page.locator("main").evaluate(main => { main.textContent = "Late hook setup"; });
    await expect(page).toHaveScreenshot("late-setup.png");
  });
  test("late owner", async () => {});
});
`,
    "(shared)/helpers.ts": `import { expect, type Page } from "@mattskilly/idiom/playwright";
export async function screens(page: Page, role: string) {
  await page.goto("/gallery");
  await page.locator("main").evaluate((main, role) => { main.textContent = role + " first"; }, role);
  for (const name of ["first", "ignored-repeat"])
    await expect(page).toHaveScreenshot(role + "-" + name + ".png");
  await page.locator("main").evaluate((main, role) => { main.textContent = role + " second"; }, role);
  await expect(page).toHaveScreenshot(role + "-second.png");
}
`,
    "helpers.spec.ts": `import { test } from "@mattskilly/idiom/playwright"; import { appendFileSync } from "node:fs";
import { screens } from "./(shared)/helpers.js";
for (const role of ["admin", "customer"]) {
  test.describe(role + " (case)", () => {
    test("screen [shared].*", { tag: "@generated" }, async ({ page }) => {
      appendFileSync("case-runs.txt", role + "\\n");
      await screens(page, role);
    });
  });
}
`,
    "plain.spec.mjs": `import { test } from "@playwright/test";
test("plain", async ({ page }) => {
  await test.step("plain step", async () => {
    await page.goto("/gallery");
  });
});
`,
  });
  // Configured reporters must keep both their events and constructor options.
  const pwConfig = join(root, "playwright.config.mjs");
  await writeFile(
    pwConfig,
    (await readFile(pwConfig, "utf8")).replace(
      'reporter: "list"',
      'reporter: [["list"], ["./custom-reporter.cjs", { file: "custom-report.json", marker: "configured" }], ["json", { outputFile: "playwright-report.json" }]]',
    ),
  );
  await writeFile(
    join(root, "custom-reporter.cjs"),
    `
const { writeFileSync } = require("node:fs");
module.exports = class {
  constructor(options) { this.options = options; this.tests = []; }
  printsToStdio() { return false; }
  onTestEnd(test, result) { this.tests.push({ title: test.title, status: result.status }); }
  onEnd() { writeFileSync(this.options.file, JSON.stringify({ marker: this.options.marker, tests: this.tests })); }
};
`,
  );
  const config = join(root, ".idiom", "project.json");
  const project = JSON.parse(await readFile(config, "utf8"));
  project.server = {
    ...project.server,
    readyUrl: `${origin}/gallery`,
    port: Number(new URL(origin).port),
    reuse: true,
  };
  project.viewports = [{ name: "desktop", width: 800, height: 600 }];
  await writeFile(config, JSON.stringify(project, null, 2));
  for (const args of [
    ["init", "--quiet"],
    ["add", "-A"],
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qm",
      "app",
    ],
  ])
    await execFileAsync("git", args, { cwd: root });
}, PLAYWRIGHT_TIMEOUT);

afterAll(async () => {
  await closeServer?.();
  await rm(temporary, { recursive: true, force: true });
});

const cli = (...args: string[]) =>
  runNode([idiom, ...args], root, { APP_URL: origin });

test(
  "proposes a state per checkpoint, writes only with --yes, and check reaches sourced states through the test",
  async () => {
    const flows = join(root, ".idiom", "flows");
    const before = await readdir(flows);
    const proposed = await cli("init", "--from-playwright");
    expect(proposed.code, proposed.output).toBe(0);
    expect(proposed.output).toContain(
      "Nothing written; rerun with --yes to apply.",
    );
    expect(proposed.output).toMatch(
      /Skipped tests\/plain\.spec\.mjs:3 \(plain step\): import \{ test, expect \} from "@mattskilly\/idiom\/playwright"/,
    );
    expect(await readdir(flows)).toEqual(before);
    const custom = JSON.parse(
      await readFile(join(root, "custom-report.json"), "utf8"),
    );
    expect(custom.marker).toBe("configured");
    expect(custom.tests).toHaveLength(10);
    expect(
      custom.tests.every(
        (entry: { status: string }) => entry.status === "passed",
      ),
    ).toBe(true);
    expect(
      JSON.parse(await readFile(join(root, "playwright-report.json"), "utf8"))
        .stats.expected,
    ).toBe(10);
    // No snapshot was written by discovery.
    expect(await readdir(join(root, "tests"))).toEqual([
      "(account).spec.mjs",
      "(shared)",
      "[gallery].spec.mjs",
      "helpers.spec.ts",
      "hooks.spec.mjs",
      "plain.spec.mjs",
    ]);

    const applied = await cli("init", "--from-playwright", "--yes");
    expect(applied.code, applied.output).toBe(0);
    const gallery = JSON.parse(
      await readFile(join(flows, "gallery.json"), "utf8"),
    );
    expect(gallery.states).toEqual([
      expect.objectContaining({ id: "gallery", url: "/gallery" }),
      expect.objectContaining({
        id: "page-evaluated",
        url: "/gallery",
        source: {
          playwright: "tests/[gallery].spec.mjs:9",
          test: "tests/[gallery].spec.mjs:6",
          testId: expect.any(String),
        },
      }),
      expect.objectContaining({
        id: "locator-evaluated",
        url: "/gallery",
        source: {
          playwright: "tests/[gallery].spec.mjs:11",
          test: "tests/[gallery].spec.mjs:6",
          testId: expect.any(String),
        },
      }),
      expect.objectContaining({
        id: "authenticated",
        url: "/home",
        source: {
          playwright: "tests/[gallery].spec.mjs:17",
          test: "tests/[gallery].spec.mjs:15",
          testId: expect.any(String),
        },
      }),
    ]);
    expect(gallery.states[0]).not.toHaveProperty("source");
    const account = JSON.parse(
      await readFile(join(flows, "account.json"), "utf8"),
    );
    expect(
      account.states.map(
        (state: { id: string; url: string; source?: unknown }) => [
          state.id,
          state.url,
          state.source,
        ],
      ),
    ).toEqual([
      [
        "retry-login",
        "/home",
        {
          playwright: "tests/(account).spec.mjs:17",
          test: "tests/(account).spec.mjs:11",
          testId: expect.any(String),
        },
      ],
      [
        "after-retry",
        "/home",
        {
          playwright: "tests/(account).spec.mjs:19",
          test: "tests/(account).spec.mjs:11",
          testId: expect.any(String),
        },
      ],
      [
        "profile",
        "/home",
        {
          playwright: "tests/(account).spec.mjs:20",
          test: "tests/(account).spec.mjs:11",
          testId: expect.any(String),
        },
      ],
      [
        "settings",
        "/settings",
        {
          playwright: "tests/(account).spec.mjs:24",
          test: "tests/(account).spec.mjs:11",
          testId: expect.any(String),
        },
      ],
    ]);
    // Named helpers in parenthesized directories retain both actual assertion
    // sites for every generated case; a repeated site still contributes once.
    const helpers = JSON.parse(
      await readFile(join(flows, "helpers.json"), "utf8"),
    );
    expect(helpers.states).toHaveLength(4);
    for (const role of ["admin", "customer"]) {
      const states = helpers.states.filter((state: { id: string }) =>
        state.id.startsWith(role),
      );
      expect(states).toEqual(
        [6, 8].map((line, index) =>
          expect.objectContaining({
            id: `${role}-${index === 0 ? "first" : "second"}`,
            url: "/gallery",
            source: {
              playwright: `tests/(shared)/helpers.ts:${line}`,
              test: "tests/helpers.spec.ts:5",
              testId: expect.any(String),
            },
          }),
        ),
      );
      expect(states[0].source.testId).toBe(states[1].source.testId);
    }
    expect(helpers.states[0].source.testId).not.toBe(
      helpers.states[1].source.testId,
    );
    await execFileAsync("git", ["add", "-A"], { cwd: root });
    await execFileAsync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-qm",
        "flows",
      ],
      { cwd: root },
    );

    const checked = await cli("check", "account", "--all");
    const reports = join(root, ".idiom", "reports");
    const [run] = (await readdir(reports)).filter((name) =>
      /^\d{4}-/.test(name),
    );
    expect(run, checked.output).toBeDefined();
    for (const state of ["retry-login", "after-retry", "profile"]) {
      const tuple = join(reports, run as string, state, "desktop");
      await access(join(tuple, "screenshot.png"));
      expect(await readFile(join(tuple, "dom.html"), "utf8")).toContain(
        "Welcome back",
      );
    }
    const record = JSON.parse(
      await readFile(join(reports, run as string, "run.json"), "utf8"),
    );
    expect(record.status, checked.output).toBe("complete");

    // Replay must retain mutations and suite-level authentication, rather
    // than capturing the unmodified or signed-out page at the same URL.
    const checkedGallery = await cli("check", "gallery", "--all");
    const galleryRun = (await readdir(reports))
      .filter((name) => /^\d{4}-/.test(name))
      .sort()
      .at(-1);
    const galleryReport = join(reports, galleryRun as string);
    expect(
      JSON.parse(await readFile(join(galleryReport, "run.json"), "utf8"))
        .status,
      checkedGallery.output,
    ).toBe("complete");
    for (const [state, text] of [
      ["page-evaluated", "Page evaluated"],
      ["locator-evaluated", "Locator evaluated"],
      ["authenticated", "Welcome back"],
    ]) {
      expect(
        await readFile(
          join(galleryReport, state as string, "desktop", "dom.html"),
          "utf8",
        ),
      ).toContain(text);
      await access(
        join(galleryReport, state as string, "desktop", "screenshot.png"),
      );
    }

    // Hook checkpoints can precede every test declaration or follow an
    // unrelated test. Replay the owner recorded by discovery in both cases.
    const checkedHooks = await cli("check", "hooks", "--all");
    const hookRun = (await readdir(reports))
      .filter((name) => /^\d{4}-/.test(name))
      .sort()
      .at(-1);
    const hookReport = join(reports, hookRun as string);
    expect(
      JSON.parse(await readFile(join(hookReport, "run.json"), "utf8")).status,
      checkedHooks.output,
    ).toBe("complete");
    for (const [state, text] of [
      ["early-setup", "Early hook setup"],
      ["late-setup", "Late hook setup"],
    ]) {
      const tuple = join(hookReport, state as string, "desktop");
      await access(join(tuple, "screenshot.png"));
      expect(await readFile(join(tuple, "dom.html"), "utf8")).toContain(text);
    }

    await writeFile(join(root, "case-runs.txt"), "");
    const checkedHelpers = await cli("check", "helpers", "--all");
    expect(
      (await readFile(join(root, "case-runs.txt"), "utf8"))
        .trim()
        .split("\n")
        .sort(),
    ).toEqual(["admin", "admin", "customer", "customer"]);
    const helperRun = (await readdir(reports))
      .filter((name) => /^\d{4}-/.test(name))
      .sort()
      .at(-1);
    const helperReport = join(reports, helperRun as string);
    expect(
      JSON.parse(await readFile(join(helperReport, "run.json"), "utf8")).status,
      checkedHelpers.output,
    ).toBe("complete");
    for (const role of ["admin", "customer"]) {
      for (const screen of ["first", "second"]) {
        const tuple = join(helperReport, `${role}-${screen}`, "desktop");
        await access(join(tuple, "screenshot.png"));
        expect(await readFile(join(tuple, "dom.html"), "utf8")).toContain(
          `${role} ${screen}`,
        );
      }
    }

    // A test that fails before the checkpoint fails the tuple with its error.
    await writeFile(join(root, "broken"), "");
    const broken = await cli(
      "check",
      "account",
      "--all",
      "--states",
      "settings",
    );
    expect(broken.output).toContain("planted failure before settings");
  },
  PLAYWRIGHT_TIMEOUT * 2,
);

test(
  "a sourced state's viewports and colour schemes come from one test run and match per-tuple captures",
  async () => {
    await rm(join(root, "broken"), { force: true });
    const applied = await cli("init", "--from-playwright", "--yes");
    expect(applied.code, applied.output).toBe(0);
    const config = join(root, ".idiom", "project.json");
    const project = JSON.parse(await readFile(config, "utf8"));
    project.viewports = [
      { name: "desktop", width: 800, height: 600 },
      { name: "mobile", width: 390, height: 844 },
    ];
    project.colorSchemes = ["light", "dark"];
    await writeFile(config, JSON.stringify(project, null, 2));
    const flowPath = join(root, ".idiom", "flows", "account.json");
    const flow = JSON.parse(await readFile(flowPath, "utf8"));
    flow.viewports = ["desktop", "mobile"];
    flow.colorSchemes = ["light", "dark"];
    await writeFile(flowPath, JSON.stringify(flow, null, 2));
    await execFileAsync("git", ["add", "-A"], { cwd: root });
    await execFileAsync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-qm",
        "two viewports, two schemes",
      ],
      { cwd: root },
    );
    const reports = join(root, ".idiom", "reports");
    const marker = join(root, "account-runs.txt");
    /** One check of `state`; what it captured, comparable across runs. */
    const check = async (state: string, batch: "on" | "off") => {
      await writeFile(marker, "");
      const started = Date.now();
      const checked = await runNode(
        [idiom, "check", "account", "--all", "--states", state],
        root,
        { APP_URL: origin, IDIOM_PLAYWRIGHT_BATCH: batch },
      );
      // Evidence for the timing comparison; not asserted.
      console.log(
        `${state} at 2 x 2, batching ${batch}: ${(Date.now() - started) / 1000}s`,
      );
      const run = (await readdir(reports))
        .filter((name) => /^\d{4}-/.test(name))
        .sort()
        .at(-1) as string;
      const directory = join(reports, run);
      const record = JSON.parse(
        await readFile(join(directory, "run.json"), "utf8"),
      );
      const findings = JSON.parse(
        await readFile(join(directory, "findings.json"), "utf8"),
      );
      const tuples: Record<string, unknown> = {};
      for (const tuple of record.finalTuples as Array<{
        state: string;
        viewport: string;
        colorScheme: string;
      }>) {
        const at = join(
          directory,
          tuple.state,
          tuple.viewport,
          tuple.colorScheme,
        );
        const png = await readFile(join(at, "screenshot.png"));
        tuples[`${tuple.state}/${tuple.viewport}/${tuple.colorScheme}`] = {
          size: [png.readUInt32BE(16), png.readUInt32BE(20)],
          dom: await readFile(join(at, "dom.html"), "utf8"),
          findings: (
            (Array.isArray(findings) ? findings : findings.findings) as Array<{
              state: string;
              viewport: string;
              colorScheme?: string;
              rule?: string;
              category: string;
              fingerprint: string;
            }>
          )
            .filter(
              (finding) =>
                finding.state === tuple.state &&
                finding.viewport === tuple.viewport &&
                finding.colorScheme === tuple.colorScheme,
            )
            .map((finding) =>
              [finding.rule, finding.category, finding.fingerprint].join(" "),
            )
            .sort(),
        };
      }
      const runs = (await readFile(marker, "utf8")).split("\n").filter(Boolean);
      return {
        output: checked.output,
        status: record.status,
        runs: runs.length,
        tuples,
      };
    };
    const keys = (state: string) =>
      ["desktop/light", "desktop/dark", "mobile/light", "mobile/dark"]
        .map((tuple) => `${state}/${tuple}`)
        .sort();

    const batched = await check("profile", "on");
    const separate = await check("profile", "off");
    expect(batched.status, batched.output).toBe("complete");
    expect(Object.keys(batched.tuples).sort()).toEqual(keys("profile"));
    expect([batched.runs, separate.runs]).toEqual([1, 4]);
    expect(separate.status, separate.output).toBe("complete");
    expect(batched.tuples).toEqual(separate.tuples);

    // A checkpoint under toPass's own 2 s deadline: a batch cut off there is
    // finished tuple by tuple, so the result still equals the per-tuple one.
    const retried = await check("retry-login", "on");
    const retriedSeparately = await check("retry-login", "off");
    expect(retried.status, retried.output).toBe("complete");
    expect(retriedSeparately.status, retriedSeparately.output).toBe("complete");
    expect(Object.keys(retried.tuples).sort()).toEqual(keys("retry-login"));
    expect(retried.tuples).toEqual(retriedSeparately.tuples);
    for (const tuple of Object.values(retried.tuples))
      expect((tuple as { dom: string }).dom).toContain("Welcome back");
  },
  PLAYWRIGHT_TIMEOUT * 2,
);
