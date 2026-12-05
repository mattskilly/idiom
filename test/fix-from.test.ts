import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import formats from "ajv-formats";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { appendDecision } from "../src/decisions/log.js";
import { planFromRun } from "../src/fix/from.js";
import { judgeLivePage } from "../src/playwright/index.js";
import { runQuick } from "../src/quick/run.js";
import { readGroups } from "../src/review/groups.js";
import type { Finding } from "../src/schemas/finding.js";
import { mcpClient, toolData } from "./mcp-support.js";

const page = `<p id="faint" style="color:#bbb;background:#fff;font-size:16px">Faint words on white</p><p id="dim" style="color:#aaa;background:#fff;font-size:16px">Dim words on white</p>`;

let browser: Browser;
let server: Server;
let origin: string;
let quickDirectory: string;
let quickRun: string;
const roots: string[] = [];

async function temporary(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

beforeAll(async () => {
  server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(
      `<!doctype html><html lang="en"><head><title>From</title></head><body style="background:#fff;margin:24px">${page}</body></html>`,
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await chromium.launch({ headless: true });
  quickDirectory = await temporary("idiom-fix-from-quick-");
  const quick = await runQuick({
    urls: [origin],
    viewports: ["desktop"],
    probe: false,
    materializeAllDeterministic: true,
    project: quickDirectory,
  });
  quickRun = basename(quick.runDirectory);
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  await new Promise<void>((done) => server?.close(() => done()));
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function cli(argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(["node", "idiom", ...argv], {
    cwd: quickDirectory,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    fix: {
      check: () => {
        throw new Error("browser started");
      },
    },
  });
  return { code, stdout, stderr };
}

test("fix --from plans a stored quick run without capturing; MCP returns the same prompt", async () => {
  const findings: Finding[] = JSON.parse(
    await readFile(
      join(quickDirectory, "idiom-quick-reports", quickRun, "findings.json"),
      "utf8",
    ),
  );
  const ids = findings
    .filter(
      (finding) =>
        finding.layer === "deterministic" &&
        finding.category !== "missing-state",
    )
    .map((finding) => finding.id);
  expect(ids.length).toBeGreaterThanOrEqual(2);

  const { code, stdout, stderr } = await cli(["fix", "--from", quickRun]);
  expect(code, stderr).toBe(0);
  expect(stderr).not.toContain("Coverage note");
  expect(stdout).toContain(`Source run: ${quickRun} (no new capture).`);
  expect(stdout).toContain(`Verify by rerunning \`idiom quick ${origin}\``);
  // Ranked by the run's own issues, as idiom fix ranks a fresh snapshot.
  const assigned = (/Selected assignments: (.*)\./.exec(stdout)?.[1] ?? "")
    .split(", ")
    .filter(Boolean);
  expect(assigned.length).toBeGreaterThanOrEqual(2);
  expect(assigned.every((id) => ids.includes(id))).toBe(true);
  const positions = assigned.map((id) => stdout.indexOf(`# Finding ${id}`));
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(positions[0]).toBeGreaterThan(0);
  const run = join(quickDirectory, "idiom-quick-reports", quickRun);
  const { issues } = JSON.parse(
    await readFile(join(run, "mcp-detail.json"), "utf8"),
  ) as { issues: Array<{ groups: string[] }> };
  const groups = new Map(
    ((await readGroups(run)) ?? []).map((group) => [group.id, group]),
  );
  const rankedFirst = issues
    .flatMap((issue) => issue.groups)
    .flatMap((id) => groups.get(id)?.members.map((member) => member.id) ?? [])
    .find((id) => ids.includes(id));
  expect(assigned[0]).toBe(rankedFirst);

  const session = await mcpClient({ project: quickDirectory });
  try {
    const data = toolData<{
      prompt: string;
      sourceRun: string;
      next: {
        tool: string;
        sourceRun: string;
        arguments: Record<string, unknown>;
      };
      source: { kind: string };
    }>(
      await session.client.callTool({
        name: "idiom_fix_plan",
        arguments: { from: quickRun },
      }),
    );
    expect(data.prompt).toBe(stdout);
    expect(data).toMatchObject({
      sourceRun: quickRun,
      next: { tool: "idiom_quick", sourceRun: quickRun },
      source: { kind: "quick" },
    });
    // next must be callable as returned: it validates against idiom_quick's input.
    expect(data.next.arguments).toEqual({
      url: origin,
      viewports: ["desktop"],
    });
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    formats.default(ajv);
    const quickInput = session.tools.find((tool) => tool.name === "idiom_quick")
      ?.inputSchema as Record<string, unknown>;
    const valid = ajv.compile(quickInput);
    expect(valid(data.next.arguments), JSON.stringify(valid.errors)).toBe(true);
  } finally {
    await session.close();
  }
});

test("a live run gets the rerun-the-test line, names the source run and drops a rejected finding", async () => {
  const root = await temporary("idiom-fix-from-live-");
  await initProject({ project: root, yes: true, write: () => undefined });
  const config = join(root, ".idiom", "project.json");
  const project = JSON.parse(await readFile(config, "utf8"));
  project.checks = { ...project.checks, loadingStuck: { enabled: false } };
  await writeFile(config, JSON.stringify(project));
  const context = await browser.newContext({
    viewport: { width: 800, height: 600 },
  });
  try {
    const live = await context.newPage();
    await live.goto(origin);
    const judged = await judgeLivePage({
      page: live,
      state: "home",
      project: root,
    });
    const runId = basename(judged.runDirectory);
    const findings: Finding[] = JSON.parse(
      await readFile(join(judged.runDirectory, "findings.json"), "utf8"),
    );
    const contrast = findings.filter(
      (finding) => finding.rule === "axe:color-contrast",
    );
    expect(contrast.length).toBeGreaterThanOrEqual(2);

    const plan = await planFromRun({ runId, project: root });
    expect(plan.kind).toBe("live");
    expect(plan.prompt).toContain("npx playwright test <file>");
    expect(plan.prompt).toContain("toPassIdiom verifies");
    expect(plan.prompt).toContain("state(s) home");
    expect(plan.next).toMatchObject({ tool: "playwright", sourceRun: runId });

    const [rejected, kept] = contrast as [Finding, Finding];
    await appendDecision({
      projectDirectory: root,
      finding: rejected,
      decision: "reject",
      scope: "instance",
      reason: "brand grey",
    });
    const decided = await planFromRun({ runId, project: root });
    expect(decided.eligible.map(({ finding }) => finding.id)).not.toContain(
      rejected.id,
    );
    expect(decided.prompt).not.toContain(`${rejected.id}:`);
    expect(decided.prompt).not.toContain(`# Finding ${rejected.id}`);
    expect(decided.prompt).toContain(`# Finding ${kept.id}`);
  } finally {
    await context.close();
  }
});

test("an incomplete run still plans with a coverage note; unknown and path-like ids are refused", async () => {
  const copy = `${quickRun}-partial`;
  const reports = join(quickDirectory, "idiom-quick-reports");
  await cp(join(reports, quickRun), join(reports, copy), { recursive: true });
  // Drop the dark tuple's observations: that screen is no longer evidenced.
  const tuple = await findTuple(join(reports, copy));
  await rm(join(tuple, "observations.json"));
  const plan = await planFromRun({ runId: copy, project: quickDirectory });
  expect(plan.selected.length).toBeGreaterThan(0);
  expect(plan.coverage).toContain("Coverage note");
  expect(plan.prompt).toContain("Coverage note");

  await expect(
    planFromRun({ runId: "no-such-run", project: quickDirectory }),
  ).rejects.toThrow("unknown run no-such-run");
  await expect(
    planFromRun({ runId: "../x", project: quickDirectory }),
  ).rejects.toThrow("not a path");
});

async function findTuple(directory: string): Promise<string> {
  for (const entry of await readdir(directory, {
    withFileTypes: true,
    recursive: true,
  }))
    if (entry.isFile() && entry.name === "observations.json")
      return entry.parentPath;
  throw new Error(`no observations under ${directory}`);
}
