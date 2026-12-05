import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { initProject } from "../src/commands/init.js";
import { appendDecision } from "../src/decisions/log.js";
import { pendingDecisions } from "../src/decisions/pending.js";
import {
  finalizeRun,
  judgeLivePage,
  type LiveRun,
  openRun,
} from "../src/playwright/index.js";
import { resolveRateRun } from "../src/rate/run.js";
import { loadReviewCatalog } from "../src/review/catalog.js";
import { FINDING_NAME_PATTERN } from "../src/review/names.js";
import type { Finding } from "../src/schemas/finding.js";

const pages: Record<string, string> = {
  "/faint": `<p id="faint" style="color:#bbb;background:#fff;font-size:16px">Faint words on white</p>`,
  "/fixed": `<p id="faint" style="color:#333;background:#fff;font-size:16px">Faint words on white</p>`,
  "/clean": `<p id="plain" style="color:#222;background:#fff;font-size:16px">Plain words</p>`,
  "/other": `<p id="dim" style="color:#bbb;background:#fff;font-size:16px">Dim words on white</p>`,
  "/both": `<p id="faint" style="color:#bbb;background:#fff;font-size:16px">Faint words on white</p><p id="dim" style="color:#bbb;background:#fff;font-size:16px">Dim words on white</p>`,
};

let browser: Browser;
let origin: string;
let server: Server;
const cleanups: Array<() => Promise<void>> = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const body = pages[request.url ?? ""];
    response.setHeader("content-type", "text/html");
    response.end(
      `<!doctype html><html lang="en"><head><title>Live</title></head><body style="background:#fff;margin:24px">${body ?? ""}</body></html>`,
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  await new Promise<void>((done) => server?.close(() => done()));
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "idiom-live-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await initProject({ project: root, yes: true, write: () => undefined });
  // The loading-stuck window holds every judgement for five seconds.
  const config = join(root, ".idiom", "project.json");
  const project = JSON.parse(await readFile(config, "utf8"));
  project.checks = { ...project.checks, loadingStuck: { enabled: false } };
  await writeFile(config, JSON.stringify(project));
  return root;
}

async function open(
  path: string,
  colorScheme: "light" | "dark" = "light",
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 800, height: 600 },
    colorScheme,
  });
  cleanups.push(() => context.close());
  const page = await context.newPage();
  await page.goto(`${origin}${path}`);
  return page;
}

async function findings(directory: string): Promise<Finding[]> {
  return JSON.parse(await readFile(join(directory, "findings.json"), "utf8"));
}

const contrast = (finding: Finding) => finding.rule === "axe:color-contrast";

test("a planted contrast problem fails, then passes once fixed", async () => {
  const root = await project();
  // A dark test page is judged light and handed back still dark.
  const page = await open("/faint", "dark");
  const failed = await judgeLivePage({ page, state: "home", project: root });
  expect(
    await page.evaluate(
      () => matchMedia("(prefers-color-scheme: dark)").matches,
    ),
  ).toBe(true);
  expect(failed.pass).toBe(false);
  const finding = failed.newFindings.find(
    (entry) => entry.rule === "axe:color-contrast",
  );
  expect(finding?.element).toContain("#faint");
  expect(finding?.measured).not.toBe("");
  expect(await stat(finding?.crop as string)).toBeTruthy();

  await page.goto(`${origin}/fixed`);
  const passed = await judgeLivePage({ page, state: "home", project: root });
  expect(passed).toMatchObject({ pass: true, newFindings: [] });
  // The test's page is left where the test put it.
  expect(page.url()).toBe(`${origin}/fixed`);
});

test("a finding decided as rejected no longer fails", async () => {
  const root = await project();
  const page = await open("/faint");
  const first = await judgeLivePage({ page, state: "home", project: root });
  expect(first.pass).toBe(false);
  for (const finding of (await findings(first.runDirectory)).filter(contrast))
    await appendDecision({
      projectDirectory: root,
      finding,
      decision: "reject",
      scope: "rule",
      reason: "brand grey, accepted",
    });
  const again = await judgeLivePage({ page, state: "home", project: root });
  expect(
    again.newFindings.filter((f) => f.rule === "axe:color-contrast"),
  ).toEqual([]);
});

test("update records the baseline; only new findings fail afterwards", async () => {
  const root = await project();
  const page = await open("/faint");
  const recorded = await judgeLivePage({
    page,
    state: "home",
    project: root,
    update: true,
  });
  expect(recorded.pass).toBe(true);
  expect(
    await stat(join(root, ".idiom", "baselines", "live", "home.json")),
  ).toBeTruthy();
  expect(
    await judgeLivePage({ page, state: "home", project: root }),
  ).toMatchObject({ pass: true, newFindings: [] });

  await page.goto(`${origin}/both`);
  const grown = await judgeLivePage({ page, state: "home", project: root });
  expect(grown.pass).toBe(false);
  expect(grown.newFindings.map((finding) => finding.element)).toEqual([
    expect.stringContaining("#dim"),
  ]);
});

test("concurrent judgements share one run; ids come from the project registry", async () => {
  const root = await project();
  const judgeTogether = async (states: Record<string, string>) => {
    const run = await openRun({ project: root });
    await Promise.all(
      Object.entries(states).map(async ([state, path]) =>
        judgeLivePage({ page: await open(path), state, run }),
      ),
    );
    await finalizeRun(run);
    return run;
  };
  const ids = async (run: LiveRun, state: string) =>
    (await findings(run.runDirectory))
      .filter((finding) => finding.state === state && contrast(finding))
      .map((finding) => finding.id);

  const first = await judgeTogether({ a: "/clean", b: "/faint" });
  const ledger = JSON.parse(
    await readFile(join(first.runDirectory, "live-run.json"), "utf8"),
  );
  expect(
    ledger.tuples.map((tuple: { state: string }) => tuple.state).sort(),
  ).toEqual(["a", "b"]);
  const entries = await readdir(first.runDirectory);
  expect(entries).toEqual(expect.arrayContaining(["a", "b", "report.html"]));
  expect(entries).not.toContain(".staging");
  const written = await findings(first.runDirectory);
  expect(written.some((finding) => finding.state === "b")).toBe(true);
  for (const finding of written)
    expect(finding.id).toMatch(FINDING_NAME_PATTERN);
  expect(new Set(written.map((f) => f.id)).size).toBe(written.length);

  // A different element in a later run, then the first page again.
  const second = await judgeTogether({ c: "/other" });
  const third = await judgeTogether({ b: "/faint" });
  await expect(pendingDecisions({ project: root })).resolves.toBeDefined();
  const catalog = await loadReviewCatalog({ project: root });
  expect(catalog.runs.map((run) => run.runId)).toEqual(
    expect.arrayContaining([first.runId, second.runId, third.runId]),
  );
  expect(await ids(third, "b")).toEqual(await ids(first, "b"));
  const firstIds = new Set(written.map((finding) => finding.id));
  for (const id of await ids(second, "c")) expect(firstIds.has(id)).toBe(false);
  expect(await stat(join(root, ".idiom", "finding-names.json"))).toBeTruthy();
  const rated = await resolveRateRun({ project: root, cwd: root });
  expect(rated.runId).toBe(third.runId);
  expect(rated.findings.some(contrast)).toBe(true);
});

test("a state id must be a plain name, judged once per run", async () => {
  const root = await project();
  const page = await open("/clean");
  await expect(
    judgeLivePage({ page, state: "a/b", project: root }),
  ).rejects.toThrow(/invalid live state/);
  const run = await openRun({ project: root });
  await judgeLivePage({ page, state: "home", run });
  await expect(judgeLivePage({ page, state: "home", run })).rejects.toThrow(
    /already judged/,
  );
});

test("finalizing twice keeps finding names and counts", async () => {
  // The fixture finalizes whenever its last worker leaves; a restarted
  // worker can rejoin and finalize the same run again.
  const root = await project();
  const run = await openRun({ project: root });
  await judgeLivePage({ page: await open("/faint"), state: "home", run });
  await finalizeRun(run);
  const named = (await findings(run.runDirectory))
    .filter(contrast)
    .map((finding) => finding.id);
  expect(named.length).toBeGreaterThan(0);
  await judgeLivePage({ page: await open("/other"), state: "settings", run });
  const again = await finalizeRun(run);
  const written = await findings(run.runDirectory);
  expect(
    written
      .filter((finding) => finding.state === "home" && contrast(finding))
      .map((finding) => finding.id),
  ).toEqual(named);
  expect(new Set(written.map((finding) => finding.state))).toEqual(
    new Set(["home", "settings"]),
  );
  expect(again.findingCount).toBe(written.length);
});
