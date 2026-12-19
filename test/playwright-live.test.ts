import { spawnSync } from "node:child_process";
import {
  cp,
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
import { findOrphanedLiveRuns } from "../src/playwright/recover.js";
import {
  beginLiveState,
  openRun as openRunAs,
  readLedger,
  readRunProcesses,
} from "../src/playwright/run.js";
import { announcement } from "../src/playwright/session.js";
import { hostIdentity } from "../src/process-identity.js";
import { resolveRateRun } from "../src/rate/run.js";
import { escapeHtml } from "../src/report/html.js";
import { startReviewServer } from "../src/report/review-server.js";
import { loadReviewCatalog } from "../src/review/catalog.js";
import { FINDING_NAME_PATTERN } from "../src/review/names.js";
import { unjudgedStatesLine } from "../src/review/report.js";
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

test("a judge in a shared run its opener left records itself, so the run is not recovered under it", async () => {
  const root = await project();
  const exited = spawnSync(process.execPath, ["-e", ""]).pid as number;
  const run = await openRunAs({ project: root, pid: exited });
  await judgeLivePage({ page: await open("/clean"), state: "home", run });
  expect(
    (await readRunProcesses(run)).map((entry) => entry.record),
  ).toContainEqual(
    expect.objectContaining({
      pid: process.pid,
      host: hostIdentity(),
      startedAt: expect.any(String),
    }),
  );
  expect(await findOrphanedLiveRuns({ projectDirectory: root })).toEqual([]);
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

test("a stopped judgement's unwritten schemes are unfinished; written ones are not", async () => {
  const cwd = await project();
  const run = await openRun({ cwd });
  await judgeLivePage({
    page: await open("/clean"),
    state: "clean",
    colorSchemes: ["light"],
    run,
  });
  // A judgement that returns clears its mark.
  expect(await readdir(join(run.runDirectory, ".pending"))).toEqual([]);
  // Stopped after writing light, before dark; after writing its only scheme;
  // and before writing anything.
  await beginLiveState(run, "clean", ["light", "dark"]);
  await beginLiveState(run, "clean", ["light"]);
  await beginLiveState(run, "home", ["light"]);
  const done = await finalizeRun(run);
  expect(done.unfinished).toEqual(["clean (dark)", "home"]);
  expect(
    (await readLedger(run)).unfinished?.map(({ state, colorSchemes }) => ({
      state,
      colorSchemes,
    })),
  ).toEqual([
    { state: "clean", colorSchemes: ["dark"] },
    { state: "home", colorSchemes: ["light"] },
  ]);
  expect(await readdir(run.runDirectory)).not.toContain(".pending");
});

const reports = async (run: LiveRun) =>
  Promise.all(
    ["report.md", "report.html"].map((name) =>
      readFile(join(run.runDirectory, name), "utf8"),
    ),
  );

test("a state published before its worker died is judged, not unfinished", async () => {
  const run = await openRun({ cwd: await project() });
  await judgeLivePage({ page: await open("/clean"), state: "clean", run });
  // Killed between publishing and clearing its intent.
  await beginLiveState(run, "clean", ["light"]);
  const done = await finalizeRun(run);
  expect(done.unfinished).toEqual([]);
  const ledger = await readLedger(run);
  expect(ledger.unfinished).toBeUndefined();
  expect(ledger.tuples.map((tuple) => tuple.state)).toEqual(["clean"]);
  for (const report of await reports(run))
    expect(report).not.toContain("stopped first");
});

test("every finalize agrees on the unfinished list until a restarted worker writes the state", async () => {
  const run = await openRun({ cwd: await project() });
  await judgeLivePage({ page: await open("/clean"), state: "clean", run });
  await beginLiveState(run, "home", ["light"]);
  const line = unjudgedStatesLine(["home"]);
  const expectAgreement = async (unfinished: string[]) => {
    const done = await finalizeRun(run);
    const ledger = await readLedger(run);
    expect(done.unfinished).toEqual(unfinished);
    expect(ledger.unfinished?.map((entry) => entry.state)).toEqual(
      unfinished.length === 0 ? undefined : unfinished,
    );
    const said = announcement({ run, done, tuples: ledger.tuples.length });
    const [markdown, html] = await reports(run);
    if (unfinished.length > 0) {
      expect(said).toContain("1 state unfinished: home");
      expect(markdown).toContain(line);
      expect(html).toContain(escapeHtml(line));
    } else {
      expect(said).not.toContain("unfinished");
      expect(markdown).not.toContain("stopped first");
      expect(html).not.toContain("stopped first");
    }
    return done;
  };
  await expectAgreement(["home"]);
  // Nothing written since: the second finalize names the same state.
  await expectAgreement(["home"]);
  // A restarted worker judges it; the next finalize drops it everywhere.
  await judgeLivePage({ page: await open("/faint"), state: "home", run });
  const done = await expectAgreement([]);
  expect(done.findingCount).toBeGreaterThan(0);
  expect(
    (await findings(run.runDirectory)).some(
      (finding) => finding.state === "home",
    ),
  ).toBe(true);
});

test("a state moved in before its ledger write is unfinished, not judged, until a retry judges it", async () => {
  const cwd = await project();
  const run = await openRun({ cwd });
  await judgeLivePage({ page: await open("/clean"), state: "clean", run });
  // A worker killed between moving `home` into the run and writing the
  // ledger: its directory is there, the ledger never lists it.
  const scratch = await openRun({ cwd });
  await judgeLivePage({
    page: await open("/faint"),
    state: "home",
    run: scratch,
  });
  await cp(join(scratch.runDirectory, "home"), join(run.runDirectory, "home"), {
    recursive: true,
  });
  await rm(scratch.runDirectory, { recursive: true });
  const line = unjudgedStatesLine(["home"]);
  const expectHomeUnfinished = async () => {
    const done = await finalizeRun(run);
    expect(done.unfinished).toEqual(["home"]);
    const [markdown, html] = await reports(run);
    expect(markdown).toContain(line);
    expect(markdown).toContain("## clean");
    expect(markdown).not.toContain("## home");
    expect(html).toContain(escapeHtml(line));
    expect(html).toContain("<h2>clean</h2>");
    expect(html).not.toContain("<h2>home</h2>");
    expect(
      (await findings(run.runDirectory)).some(
        (finding) => finding.state === "home",
      ),
    ).toBe(false);
    return html;
  };
  // With its intent file, and without one (a standalone judgement).
  const remove = await beginLiveState(run, "home", ["light"]);
  await expectHomeUnfinished();
  await remove();
  const ledger = await readLedger(run);
  await writeFile(
    join(run.runDirectory, "live-run.json"),
    JSON.stringify({ ...ledger, unfinished: undefined }),
  );
  const html = await expectHomeUnfinished();
  // `report --review` serves what finalize wrote.
  const server = await startReviewServer({
    projectDirectory: cwd,
    runId: run.runId,
    runDirectory: run.runDirectory,
    reportPath: join(run.runDirectory, "report.html"),
  });
  cleanups.push(() => server.close());
  const served = await (await fetch(server.url)).text();
  expect(served).toContain(escapeHtml(line));
  expect(served).not.toContain("<h2>home</h2>");
  expect(html).not.toContain("<h2>home</h2>");

  // A retry replaces the stray and is judged with its own evidence.
  await judgeLivePage({ page: await open("/faint"), state: "home", run });
  const done = await finalizeRun(run);
  expect(done.unfinished).toEqual([]);
  const home = (await findings(run.runDirectory)).filter(
    (finding) => finding.state === "home",
  );
  expect(home.some(contrast)).toBe(true);
  for (const finding of home)
    for (const path of [
      ...finding.evidence.screenshots,
      ...(finding.evidence.artifacts ?? []),
    ])
      expect(await stat(join(run.runDirectory, path))).toBeTruthy();
});

test("a run with only unfinished states still gets a report", async () => {
  const run = await openRun({ cwd: await project() });
  await beginLiveState(run, "home", ["light"]);
  const done = await finalizeRun(run);
  expect(done.htmlReportPath).toBe(join(run.runDirectory, "report.html"));
  for (const report of await reports(run))
    expect(report).toContain(escapeHtml(unjudgedStatesLine(["home"])));
});
