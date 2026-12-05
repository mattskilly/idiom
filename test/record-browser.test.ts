import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { runCapture } from "../src/capture/run.js";
import { recordCommand } from "../src/commands/record.js";
import { validateCommand } from "../src/commands/validate.js";
import type { InitConfirmationRequest } from "../src/confirmation.js";
import { RunFailure } from "../src/errors.js";
import { flowSchema } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";

const PASSWORD = "hunter2-literal-9x";
let server: Server;
let port: number;
let flakyCount = 0;

const html = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><title>${title}</title></head><body>${body}</body></html>`;

const pages: Record<string, () => string> = {
  "/": () =>
    html("Home", '<main><h1>Home</h1><a href="/settings">Settings</a></main>'),
  "/settings": () =>
    html(
      "Settings",
      `<main><h1>Settings</h1>
<label for="name">Name</label><input id="name" name="name">
<label for="pw">Password</label><input id="pw" type="password" name="password">
<button type="button" id="open">Edit profile</button>
<div id="dialog" role="dialog" aria-labelledby="dialog-title" hidden><h2 id="dialog-title">Profile</h2><button type="button">Close</button></div>
</main>
<script>
document.getElementById("open").addEventListener("click", () => { document.getElementById("dialog").hidden = false; });
// An outside click closes the dialog, as many dialog libraries do.
document.addEventListener("mousedown", (event) => {
  const dialog = document.getElementById("dialog");
  if (!dialog.hidden && !dialog.contains(event.target) && event.target.id !== "open") dialog.hidden = true;
});
</script>`,
    ),
  "/flaky": () => {
    flakyCount += 1;
    return html(
      "Flaky",
      `<main><h1>Flaky</h1><button data-testid="go-${flakyCount}">Go</button></main>`,
    );
  },
  "/selectors": () =>
    html(
      "Selectors",
      `<main><h1>Selectors</h1>
<button data-testid="save-button">Save</button>
<button>Publish now</button>
<input id="nickname" placeholder="nick">
<input id="radix-:r3:" placeholder="gen">
</main>`,
    ),
  "/login": () => html("Sign in", "<main><h1>Sign in</h1></main>"),
};

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path === "/account") {
      if ((request.headers.cookie ?? "").includes("session=ok")) {
        response.setHeader("content-type", "text/html");
        return response.end(html("Account", "<main><h1>Account</h1></main>"));
      }
      response.writeHead(302, { location: "/login" });
      return response.end();
    }
    const render = pages[path];
    response.setHeader("content-type", "text/html");
    if (render === undefined) {
      response.statusCode = 404;
      return response.end(html("Missing", "<h1>Missing</h1>"));
    }
    response.end(render());
  });
  await new Promise<void>((accept) => server.listen(0, "127.0.0.1", accept));
  const address = server.address();
  if (address === null || typeof address === "string") throw Error("no port");
  port = address.port;
});

afterAll(async () => {
  await new Promise<void>((accept) => server?.close(() => accept()));
});

const projectJson = () => ({
  version: 1,
  app: { name: "Fixture", framework: "other" },
  server: {
    build: "node -e 0",
    start: "node -e 0",
    readyUrl: `http://127.0.0.1:${port}/`,
    port,
    env: {},
    reuse: true,
  },
  viewports: [{ name: "desktop", width: 900, height: 700 }],
  capture: { settleMs: 0 },
  checks: { loadingStuck: { enabled: false } },
  design: {},
  model: { provider: "anthropic", model: "unused" },
});

async function makeProject(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "idiom-record-"));
  await mkdir(join(directory, ".idiom"), { recursive: true });
  await writeFile(
    join(directory, ".idiom/project.json"),
    JSON.stringify(projectJson()),
  );
  return directory;
}

const toolbar = (page: Page, action: string) =>
  page.locator(`[data-idiom-action="${action}"]`).click();

async function mark(page: Page, name: string, dialog = false) {
  await toolbar(page, dialog ? "mark-dialog" : "mark");
  const field = page.locator('[data-idiom-field="name"]');
  await field.fill(name);
  await field.press("Enter");
  await expect
    .poll(() => page.locator("[data-idiom-naming]").isHidden())
    .toBe(true);
}

function deps(drive: (page: Page) => Promise<void>, launched?: () => void) {
  return {
    launch: () => {
      launched?.();
      return chromium.launch({ headless: true });
    },
    drive,
  };
}

const settingsDrive = async (page: Page) => {
  await page.getByRole("link", { name: "Settings" }).click();
  await page.waitForURL("**/settings");
  await page.getByLabel("Name", { exact: true }).fill("Ada Lovelace");
  await page.getByLabel("Password").fill(PASSWORD);
  await mark(page, "settings");
  await page.getByRole("button", { name: "Edit profile" }).click();
  await mark(page, "profile-dialog", true);
  // The toolbar never let the page's outside-click handler close the dialog.
  expect(await page.getByRole("dialog").isVisible()).toBe(true);
  await toolbar(page, "finish");
};

test("records clicks, typing and a dialog into a flow that validates, replays and captures; secrets stay env references; nothing is written without confirmation", async () => {
  const directory = await makeProject();
  try {
    // Declined: nothing written.
    const declined = await recordCommand({
      cwd: directory,
      flow: "settings",
      write: () => undefined,
      confirm: async () => false,
      dependencies: deps(settingsDrive),
    });
    expect(declined.written).toBe(false);
    expect(declined.states).toEqual(["settings", "profile-dialog"]);
    await expect(readdir(join(directory, ".idiom/flows"))).rejects.toThrow();

    // --yes: written, valid, and the password appears nowhere.
    const lines: string[] = [];
    const result = await recordCommand({
      cwd: directory,
      flow: "settings",
      yes: true,
      write: (line) => lines.push(line),
      dependencies: deps(settingsDrive),
    });
    expect(result.written).toBe(true);
    expect(result.replay).toEqual([]);
    expect(result.secrets).toEqual(["IDIOM_PASSWORD"]);
    const text = await readFile(
      join(directory, ".idiom/flows/settings.json"),
      "utf8",
    );
    expect(text).toContain("IDIOM_PASSWORD");
    expect(text).not.toContain(PASSWORD);
    expect(lines.join("\n")).not.toContain(PASSWORD);
    const flow = flowSchema.parse(JSON.parse(text));
    expect(flow.states.map((state) => state.id)).toEqual([
      "settings",
      "profile-dialog",
    ]);
    expect(flow.states[0]?.steps).toEqual([
      { action: "click", selector: 'role=link[name="Settings"]' },
      { action: "expectUrl", path: "/settings" },
      {
        action: "fill",
        selector: 'role=textbox[name="Name"]',
        value: "Ada Lovelace",
      },
      {
        action: "fill",
        selector: 'internal:label="Password"s',
        value: { env: "IDIOM_PASSWORD" },
      },
    ]);
    expect(flow.states[1]).toMatchObject({
      from: "settings",
      expect: { selectorPresent: ['role=dialog[name="Profile"]'] },
    });
    await expect(
      validateCommand({ cwd: directory, flow: "settings" }),
    ).resolves.toContain("settings");

    // The recorded flow captures both states through the normal pipeline.
    vi.stubEnv("IDIOM_PASSWORD", PASSWORD);
    try {
      const capture = await runCapture({
        projectDirectory: directory,
        project: projectSchema.parse(projectJson()),
        reuseServer: true,
        probeDisabled: true,
        flow,
        dependencies: {
          snapshotSource: async () => ({ commit: "fixture", dirty: false }),
          inheritedEnvironment: { PATH: process.env.PATH },
        },
      });
      expect(capture.counts).toMatchObject({ failed: 0, total: 2 });
      const entries = await readdir(capture.runDirectory, {
        recursive: true,
        withFileTypes: true,
      });
      for (const entry of entries)
        if (entry.isFile() && !entry.name.endsWith(".png"))
          expect(
            await readFile(join(entry.parentPath, entry.name), "utf8"),
          ).not.toContain(PASSWORD);
    } finally {
      vi.unstubAllEnvs();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a selector that does not replay is reported, with a suggestion, before the confirmation prompt", async () => {
  const directory = await makeProject();
  try {
    const lines: string[] = [];
    let seenAtPrompt = -1;
    const result = await recordCommand({
      cwd: directory,
      flow: "flaky",
      url: "/flaky",
      write: (line) => lines.push(line),
      confirm: async (request: InitConfirmationRequest) => {
        expect(request.kind).toBe("apply-recorded-flow");
        seenAtPrompt = lines.length;
        return false;
      },
      dependencies: deps(async (page) => {
        await page.getByRole("button", { name: "Go" }).click();
        await mark(page, "flaky");
        await toolbar(page, "finish");
      }),
    });
    expect(result.replay).toMatchObject([
      {
        state: "flaky",
        stepIndex: 1,
        selector: '[data-testid="go-1"]',
        suggestion: 'role=button[name="Go"]',
      },
    ]);
    const reported = lines.findIndex((line) =>
      line.startsWith("Replay: flaky step 1"),
    );
    expect(reported).toBeGreaterThanOrEqual(0);
    expect(reported).toBeLessThan(seenAtPrompt);
    expect(lines[reported]).toContain('Try selector role=button[name="Go"]');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("recording an existing signed-in flow uses its storage state for both recording and replay; a missing file fails before any browser", async () => {
  const directory = await makeProject();
  try {
    await mkdir(join(directory, ".auth"), { recursive: true });
    await writeFile(
      join(directory, ".auth/state.json"),
      JSON.stringify({
        cookies: [
          {
            name: "session",
            value: "ok",
            domain: "127.0.0.1",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: false,
            sameSite: "Lax",
          },
        ],
        origins: [],
      }),
    );
    await mkdir(join(directory, ".idiom/flows"), { recursive: true });
    const accountFlow = (storageState: string) =>
      `${JSON.stringify(
        {
          id: "account",
          title: "Account",
          intent: [],
          target: { kind: "web", storageState },
          setup: [],
          states: [{ id: "home", description: "Home", url: "/", expect: {} }],
        },
        null,
        2,
      )}\n`;
    await writeFile(
      join(directory, ".idiom/flows/account.json"),
      accountFlow(".auth/state.json"),
    );
    const result = await recordCommand({
      cwd: directory,
      flow: "account",
      url: "/account",
      yes: true,
      write: () => undefined,
      dependencies: deps(async (page) => {
        await mark(page, "profile");
        await toolbar(page, "finish");
      }),
    });
    expect(result.replay).toEqual([]);
    expect(result.diff).toMatch(/^-{3} a\/\.idiom\/flows\/account\.json/);
    expect(result.diff).not.toMatch(/^-\s/m);
    const flow = flowSchema.parse(
      JSON.parse(
        await readFile(join(directory, ".idiom/flows/account.json"), "utf8"),
      ),
    );
    expect(flow.states.at(-1)).toMatchObject({
      id: "profile",
      url: "/account",
      expect: {
        path: "/account",
        selectorPresent: ['role=heading[name="Account"]'],
      },
    });

    await writeFile(
      join(directory, ".idiom/flows/account.json"),
      accountFlow(".auth/missing.json"),
    );
    let launched = false;
    const failure = await recordCommand({
      cwd: directory,
      flow: "account",
      write: () => undefined,
      dependencies: deps(
        async () => undefined,
        () => {
          launched = true;
        },
      ),
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RunFailure);
    expect((failure as RunFailure).cause).toBe("invalid-config");
    expect(launched).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("selector priority: test id, then role and name, then a stable id; generated ids are skipped", async () => {
  const directory = await makeProject();
  try {
    const result = await recordCommand({
      cwd: directory,
      flow: "selectors",
      url: "/selectors",
      write: () => undefined,
      confirm: async () => true,
      dependencies: deps(async (page) => {
        await page.getByRole("button", { name: "Save" }).click();
        await page.getByRole("button", { name: "Publish now" }).click();
        await page.getByPlaceholder("nick").fill("ada");
        await page.getByPlaceholder("gen").fill("x");
        await mark(page, "selectors");
        await toolbar(page, "finish");
      }),
    });
    const flow = flowSchema.parse(
      JSON.parse(
        await readFile(join(directory, ".idiom/flows/selectors.json"), "utf8"),
      ),
    );
    expect(result.written).toBe(true);
    const selectors = flow.states[0]?.steps.map((step) =>
      "selector" in step ? step.selector : undefined,
    );
    expect(selectors?.slice(0, 3)).toEqual([
      '[data-testid="save-button"]',
      'role=button[name="Publish now"]',
      "#nickname",
    ]);
    expect(selectors?.[3]).not.toContain("radix");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
