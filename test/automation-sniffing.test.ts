import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createBrowserLauncher } from "../src/capture/browser.js";
import type { BrowserSession, TupleResult } from "../src/capture/types.js";
import {
  checksConfigFrom,
  runDeterministicChecks,
} from "../src/checks/registry.js";
import type { CheckTuple } from "../src/checks/types.js";
import { flowSchema } from "../src/schemas/flow.js";
import { checksConfigSchema, projectSchema } from "../src/schemas/project.js";

let server: Server;
let baseUrl: string;
let browser: Browser;
let session: BrowserSession;
const fixtures = join(import.meta.dirname, "fixtures/automation-sniffing");

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const name = path.slice(1) || "clean.html";
    try {
      const body = await readFile(join(fixtures, name));
      response.setHeader(
        "Content-Type",
        name.endsWith(".js") ? "text/javascript" : "text/html",
      );
      response.end(body);
    } catch {
      response.statusCode = 404;
      response.end();
    }
  });
  // localhost: a secure context, so navigator.userAgentData exists.
  await new Promise<void>((accept) => server.listen(0, "127.0.0.1", accept));
  const address = server.address();
  if (address === null || typeof address === "string") throw Error("no port");
  baseUrl = `http://localhost:${address.port}`;
  browser = await chromium.launch();
  session = await createBrowserLauncher({
    launch: async () => browser,
    createAxe: () => ({ analyze: async () => ({ violations: [] }) }),
  })();
}, 60_000);

afterAll(async () => {
  await session?.close();
  await browser?.close().catch(() => undefined);
  await new Promise<void>((accept) => server?.close(() => accept()));
});

function projectWith(checks: Record<string, unknown> = {}) {
  return projectSchema.parse({
    version: 1,
    app: { name: "sniffing", framework: "other" },
    server: {
      build: "node -e 0",
      start: "node -e 0",
      readyUrl: "http://127.0.0.1:1/",
      port: 1,
      env: {},
    },
    viewports: [{ name: "desktop", width: 800, height: 600 }],
    capture: { settleMs: 50 },
    checks: { loadingStuck: { enabled: false }, ...checks },
    design: {},
    model: { provider: "anthropic", model: "unused" },
  });
}

async function capture(
  page: string,
  options: { checks?: Record<string, unknown>; probe?: boolean } = {},
) {
  const project = projectWith(options.checks);
  const flow = flowSchema.parse({
    id: "site",
    title: "Site",
    intent: [],
    setup: [],
    states: [{ id: "page", description: "Page", url: `/${page}`, expect: {} }],
  });
  const state = flow.states[0];
  const viewport = project.viewports[0];
  if (!state || !viewport) throw Error("fixture");
  const result = await session.capture({
    project,
    state,
    viewport,
    navigationUrl: `${baseUrl}/${page}`,
    probe: options.probe,
  });
  expect(result.ok, "message" in result ? result.message : "").toBe(true);
  return { result, project };
}

function check(
  result: TupleResult,
  project: ReturnType<typeof projectWith>,
  checks: Record<string, unknown> = {},
) {
  if (!result.ok) throw Error("capture failed");
  const tuple: CheckTuple = {
    flow: "site",
    state: "page",
    viewport: "desktop",
    width: 800,
    height: 600,
    metadataPath: "page/metadata.json",
    artifactPaths: ["page/observations.json"],
    commit: "fixture",
    createdAt: "2026-11-30T00:00:00.000Z",
    ...(result.documentUrl === undefined
      ? {}
      : { documentUrl: result.documentUrl }),
    observations: result.observations as CheckTuple["observations"],
    axe: { violations: [] },
    console: result.console,
    mismatches: [],
  };
  const config = checksConfigFrom(
    checksConfigSchema.parse({ ...project.checks, ...checks }),
  );
  return runDeterministicChecks([tuple], undefined, config);
}

const sniffing = (checked: ReturnType<typeof check>) =>
  checked.candidates
    .map(({ candidate }) => candidate)
    .filter((candidate) => candidate.rule === "idiom:automation-sniffing");

test("a page that hides an overflow under webdriver is reported, and the overflow is still captured", async () => {
  const { result, project } = await capture("hide-overflow.html");
  const checked = check(result, project);
  const found = sniffing(checked);
  expect(found).toHaveLength(1);
  expect(found[0]?.severity).toBe("major");
  expect(found[0]?.explanation).toMatch(
    /^\/app\.js:3:\d+ reads navigator\.webdriver/,
  );
  expect(found[0]?.fingerprintHint).toBe(
    "automation-sniffing:webdriver:/app.js",
  );
  // The block the app would have hidden was captured and judged.
  // The block the app would have hidden was captured and judged.
  const rules = checked.candidates.map(({ candidate }) => candidate.rule);
  expect(rules).toContain("idiom:document-horizontal-overflow");
  expect(result.ok && result.dom).not.toMatch(/display:\s*none/);
});

test("the HeadlessChrome token is found in a script's source and masked from the page", async () => {
  const { result, project } = await capture("user-agent.html");
  const found = sniffing(check(result, project));
  expect(found.map((candidate) => candidate.explanation)).toEqual([
    expect.stringMatching(
      /^\/ua\.js:2:\d+ names the HeadlessChrome user-agent token/,
    ),
  ]);
  if (!result.ok) throw Error("capture failed");
  // Both paragraphs are visible: neither the UA nor the brands say headless.
  expect(result.dom).not.toMatch(/display:\s*none/);
  const brands = /<p id="brands">([^<]*)<\/p>/.exec(result.dom)?.[1] ?? "";
  expect(brands).not.toBe("");
  expect(brands).not.toMatch(/headless/i);
});

test("a script that names an Idiom global is reported with the name", async () => {
  const { result, project } = await capture("global.html");
  const found = sniffing(check(result, project));
  expect(found).toHaveLength(1);
  expect(found[0]?.explanation).toMatch(
    /^\/global\.js:2:\d+ names Idiom's capture global __idiomSurface/,
  );
});

test("a clean page, probed, raises nothing: Idiom's own scripts and data blocks do not self-flag", async () => {
  const { result, project } = await capture("clean.html", { probe: true });
  const checked = check(result, project);
  expect(sniffing(checked)).toEqual([]);
  expect(
    checked.coverage.find(
      ({ coverage }) => coverage.check === "automation-sniffing",
    )?.coverage.status,
  ).toBe("ran");
});

test("with the check off, capture neither masks nor records", async () => {
  const off = { automationSniffing: { enabled: false } };
  const { result, project } = await capture("hide-overflow.html", {
    checks: off,
  });
  if (!result.ok) throw Error("capture failed");
  expect(result.observations).not.toHaveProperty("automationReads");
  expect(result.dom).toMatch(/display:\s*none/);
  const checked = check(result, project);
  expect(sniffing(checked)).toEqual([]);
  // The app hid the block, so the overflow went unseen.
  expect(
    checked.candidates.map(({ candidate }) => candidate.rule),
  ).not.toContain("idiom:document-horizontal-overflow");
  expect(
    checked.coverage.find(
      ({ coverage }) => coverage.check === "automation-sniffing",
    )?.coverage.status,
  ).toBe("skipped");
  const agent = await capture("user-agent.html", { checks: off });
  if (!agent.result.ok) throw Error("capture failed");
  expect(agent.result.dom).toMatch(/display:\s*none/);
});
