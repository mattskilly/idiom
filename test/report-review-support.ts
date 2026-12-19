import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import type { CheckTuple } from "../src/checks/types.js";
import { initProject } from "../src/commands/init.js";
import type { ActorDependencies } from "../src/decisions/actor.js";
import {
  type ReviewServer,
  startReviewServer,
} from "../src/report/review-server.js";
import { renderReviewHtmlReport } from "../src/review/html-report.js";
import { type Finding, findingSchema } from "../src/schemas/finding.js";

export const GROUP_ID = "group-0123456789ab";
export const NOW = () => new Date("2026-12-01T10:00:00.000Z");

export const noAgent: ActorDependencies = {
  env: {},
  isDirectory: async () => false,
  exists: async () => false,
};

export function finding(id: string, state = "ready"): Finding {
  return findingSchema.parse({
    id,
    fingerprint: `${id}-fingerprint`,
    createdAt: "2026-11-30T12:00:00.000Z",
    commit: "abc123",
    flow: "booking",
    state,
    viewport: "mobile",
    layer: "deterministic",
    category: "target-size",
    severity: "major",
    confidence: 1,
    rule: "idiom:target-size",
    evidence: { screenshots: [] },
    explanation: `Problem in ${id}.`,
    acceptance: ["The control is at least 24 by 24 pixels."],
    verification: { kind: "deterministic-check", check: "target-size" },
    status: "open",
  });
}

export const group = (members: Finding[]) => ({
  id: GROUP_ID,
  key: "target-size|#cta",
  layer: "deterministic" as const,
  category: "target-size",
  rule: "idiom:target-size",
  severity: "major" as const,
  representative: members[0]?.id ?? "",
  members: members.map((member) => ({
    id: member.id,
    fingerprint: member.fingerprint,
    commit: member.commit,
    state: member.state,
    severity: member.severity,
    status: member.status,
    coordinates: [{ state: member.state, viewport: member.viewport }],
  })),
  coordinates: members.map((member) => ({
    state: member.state,
    viewport: member.viewport,
  })),
  states: members.map((member) => member.state),
  viewports: ["mobile"],
  colorSchemes: [],
});

/**
 * A project with one complete run "run-1": three findings, the last two in a
 * repeated group with a fourth member outside findings.json, and a report.html from the real review renderer.
 */
export async function reviewFixture(
  directories: string[],
  options: {
    findings?: Finding[];
    /** Run-relative PNG paths and their data URIs, inlined by the real renderer. */
    screenshots?: ReadonlyMap<string, string>;
    /** Write the run into this existing project instead of a new one. */
    project?: string;
    runId?: string;
  } = {},
): Promise<{ project: string; runDirectory: string; reportPath: string }> {
  let project = options.project;
  if (project === undefined) {
    project = await mkdtemp(join(tmpdir(), "idiom-report-review-"));
    directories.push(project);
    await initProject({ project, yes: true });
  }
  const runDirectory = join(
    project,
    ".idiom",
    "reports",
    options.runId ?? "run-1",
  );
  await mkdir(join(runDirectory, "crops"), { recursive: true });
  const findings = options.findings ?? [
    finding("IDM-run-0001"),
    finding("IDM-run-0002", "empty"),
    finding("IDM-run-0003", "error"),
  ];
  // The group's last member is past the review cap: in no findings.json.
  const groups =
    findings.length >= 3
      ? [group([...findings.slice(1), finding("IDM-run-0004", "busy")])]
      : [];
  await writeFile(
    join(runDirectory, "findings.json"),
    `${JSON.stringify(findings)}\n`,
  );
  await writeFile(
    join(runDirectory, "groups.json"),
    `${JSON.stringify(groups)}\n`,
  );
  await writeFile(join(runDirectory, "crops", "evidence.txt"), "evidence\n");
  for (const [path, source] of options.screenshots ?? []) {
    const destination = join(runDirectory, path);
    await mkdir(join(destination, ".."), { recursive: true });
    await writeFile(
      destination,
      Buffer.from(source.split(",")[1] ?? "", "base64"),
    );
  }
  const reportPath = join(runDirectory, "report.html");
  await writeFile(
    reportPath,
    renderReviewHtmlReport({
      flow: "booking",
      commit: "abc123",
      findings,
      groups,
      tuples: [...new Set(findings.map((item) => item.state))].map(
        (state) =>
          ({
            flow: "booking",
            state,
            viewport: "mobile",
            width: 390,
            height: 844,
            screenshotPath: options.screenshots?.has(
              `${state}/mobile/screenshot.png`,
            )
              ? `${state}/mobile/screenshot.png`
              : undefined,
            metadataPath: `${state}/mobile/metadata.json`,
            observations: {
              version: 1,
              viewport: { width: 390, height: 844 },
              elements: [],
            },
          }) as unknown as CheckTuple,
      ),
      coverage: [],
      screenshots: options.screenshots ?? new Map(),
      outcome: { kind: "deterministic-only" },
    }),
  );
  return { project, runDirectory, reportPath };
}

/** A per-user preference file inside a test project, so no test touches the real home. */
export const testPreferencesFile = (project: string) =>
  join(project, "user-config", "idiom", "preferences.json");

export async function cleanup(directories: string[]): Promise<void> {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
}

/**
 * Serves a fresh fixture for review and opens it in a new page, collecting
 * console errors, page errors and decide requests.
 */
export async function openReview(
  browser: Browser,
  directories: string[],
  servers: ReviewServer[],
  options: Parameters<typeof reviewFixture>[1] & {
    viewport?: { width: number; height: number };
    prepare?: (page: Page) => Promise<void>;
    /** The per-user preference file; defaults to one inside the fixture, never the real home. */
    preferencesFile?: string;
  } = {},
) {
  const fixture = await reviewFixture(directories, options);
  const preferencesFile =
    options.preferencesFile ?? testPreferencesFile(fixture.project);
  const server = await startReviewServer({
    projectDirectory: fixture.project,
    runId: "run-1",
    runDirectory: fixture.runDirectory,
    reportPath: fixture.reportPath,
    decide: { actor: noAgent, now: NOW },
    preferencesFile,
  });
  servers.push(server);
  const page = await browser.newPage(
    options.viewport === undefined ? {} : { viewport: options.viewport },
  );
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  const decides: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/decide")) decides.push(request.url());
  });
  await options.prepare?.(page);
  await page.goto(server.url);
  await page
    .locator(".review-summary")
    .filter({ hasText: /Review mode: \d|No findings/ })
    .waitFor();
  return { page, problems, decides, fixture, server, preferencesFile };
}

export const card = (page: Page, id: string) =>
  page.locator("article.finding").filter({
    has: page.locator("h4", { hasText: `${id}:` }),
  });
