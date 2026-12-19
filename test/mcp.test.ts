import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import {
  type CallToolResult,
  InMemoryTransport,
} from "@modelcontextprotocol/server";
import { afterEach, expect, test, vi } from "vitest";
import type { BrowserSession } from "../src/capture/types.js";
import { contextCommand } from "../src/commands/context.js";
import { initProject } from "../src/commands/init.js";
import { readAcknowledgements } from "../src/decisions/log.js";
import { INTERFACE_VERSION } from "../src/interface/version.js";
import { evidencePath } from "../src/mcp/evidence.js";
import { toolError } from "../src/mcp/execution.js";
import { createIdiomMcpServer } from "../src/mcp/server.js";
import { writeUnruledDecisions } from "../src/rulings/artifacts.js";
import { findingSchema } from "../src/schemas/finding.js";
import {
  mcpClient,
  outputValidators,
  toolData,
  validateToolResult,
} from "./mcp-support.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function root() {
  const path = await mkdtemp(join(tmpdir(), "idiom mcp "));
  cleanups.push(() => rm(path, { recursive: true, force: true }));
  return path;
}
async function connect(options: Parameters<typeof createIdiomMcpServer>[0]) {
  const session = await mcpClient(options);
  cleanups.push(session.close);
  return session.client;
}
const call = (
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
) => client.callTool({ name, arguments: args }) as Promise<CallToolResult>;

test("uninitialized server advertises exactly thirty described strict schemas and survives tool errors", async () => {
  const directory = await root();
  const client = await connect({ project: directory });
  expect(client.getServerCapabilities()?.experimental?.idiom).toEqual({
    interfaceVersion: INTERFACE_VERSION,
  });
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    "idiom_approve",
    "idiom_approved",
    "idiom_baseline",
    "idiom_brief_attach",
    "idiom_brief_decide",
    "idiom_brief_export",
    "idiom_brief_plan",
    "idiom_brief_record",
    "idiom_brief_triage",
    "idiom_check",
    "idiom_choose",
    "idiom_context",
    "idiom_coverage",
    "idiom_decide",
    "idiom_design_add",
    "idiom_doctor",
    "idiom_fix_plan",
    "idiom_flows",
    "idiom_init",
    "idiom_issue",
    "idiom_learn",
    "idiom_next",
    "idiom_quick",
    "idiom_ready",
    "idiom_setup_prompt",
    "idiom_steer",
    "idiom_sweep",
    "idiom_tickets",
    "idiom_verdict",
    "idiom_verify",
  ]);
  for (const tool of tools) {
    expect(tool.description?.length).toBeGreaterThan(70);
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.inputSchema.additionalProperties).toBe(false);
  }
  const quick = tools.find((tool) => tool.name === "idiom_quick");
  expect(quick?.inputSchema.required).toEqual(["url"]);
  for (const route of [
    "public page",
    "zero configuration",
    "idiom_check",
    "idiom_fix_plan",
    "idiom_verify",
  ]) {
    expect(quick?.description).toContain(route);
  }
  expect(quick?.inputSchema.properties).not.toHaveProperty("design");
  const check = tools.find((tool) => tool.name === "idiom_check");
  for (const route of [
    "configured flow",
    "intended designs",
    "idiom_design_add",
    "idiom_choose",
    "idiom_fix_plan",
    "idiom_verify",
  ]) {
    expect(check?.description).toContain(route);
  }
  expect(quick?.inputSchema.properties).toMatchObject({
    viewports: {
      type: "array",
      minItems: 1,
      items: { enum: ["desktop", "mobile"] },
    },
    probe: { type: "boolean" },
    probeBudgetMs: { type: "integer", maximum: 600000 },
  });
  expect(quick?.description).toContain("safely probes controls");
  expect(
    tools.find((tool) => tool.name === "idiom_verify")?.inputSchema.properties,
  ).toMatchObject({
    findings: {
      type: "array",
      minItems: 1,
      items: { required: ["id", "runId"] },
    },
  });
  expect(
    tools.find((tool) => tool.name === "idiom_decide")?.inputSchema.properties,
  ).toMatchObject({
    decision: {
      enum: [
        "accept",
        "reject",
        "acknowledge",
        "unacknowledge",
        "add-step",
        "drift",
      ],
    },
    reference: { type: "string" },
    until: { type: "string" },
    token: { type: "string" },
  });
  for (const name of ["idiom_context", "idiom_flows", "idiom_check"]) {
    const error = await call(
      client,
      name,
      name === "idiom_check" ? { flow: "checkout" } : {},
    );
    expect(error.isError).toBe(true);
    expect(error.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "text",
          text: expect.stringContaining("idiom init"),
        }),
      ]),
    );
  }
  for (const args of [{}, { url: "https://example.com", flow: "checkout" }]) {
    const error = await call(client, "idiom_verdict", args);
    expect(error.isError).toBe(true);
    expect(JSON.stringify(error.content)).toContain("{ url }");
  }
  await initProject({ project: directory, yes: true });
  expect(
    toolData<{ brief: string }>(await call(client, "idiom_context")).brief,
  ).toContain("Design");
});

test("invalid inputs are tool errors; missing/empty flows differ from malformed manifests", async () => {
  const directory = await root();
  await initProject({ project: directory, yes: true });
  const client = await connect({
    cwd: join(directory, "sub directory"),
    project: "..",
  });
  for (const [name, args] of [
    ["idiom_quick", {}],
    ["idiom_quick", { url: "file:///etc/passwd" }],
    ["idiom_quick", { url: "https://example.com", viewports: [] }],
    [
      "idiom_quick",
      { url: "https://example.com", viewports: ["mobile", "mobile"] },
    ],
    ["idiom_quick", { url: "https://example.com", probeBudgetMs: 0 }],
    ["idiom_quick", { url: "https://example.com", probeBudgetMs: -1 }],
    ["idiom_quick", { url: "https://example.com", probeBudgetMs: 1.5 }],
    ["idiom_quick", { url: "https://example.com", probeBudgetMs: 600001 }],
    ["idiom_quick", { url: "https://example.com", probe: "yes" }],
    [
      "idiom_quick",
      { url: "https://example.com", probe: false, probeBudgetMs: 1000 },
    ],
    ["idiom_check", { flow: "../escape" }],
    ["idiom_check", { flow: "checkout", states: ["cart", "cart"] }],
    ["idiom_context", { project: directory }],
    ["idiom_fix_plan", { flow: "checkout", top: 0 }],
    ["idiom_fix_plan", {}],
    ["idiom_fix_plan", { flow: "checkout", from: "x" }],
    ["idiom_decide", { id: "finding-1", decision: "accept", reason: "  " }],
    ["idiom_tickets", { out: "/tmp/elsewhere" }],
    ["idiom_tickets", { out: "../elsewhere" }],
    ["idiom_sweep", { flow: "checkout", emitTickets: "/tmp/triage" }],
    ["idiom_choose", { id: "finding-1", reference: "figma", reason: " " }],
    ["idiom_baseline", { action: "show", from: "run-1" }],
    ["idiom_baseline", { action: "show", latest: true }],
    ["idiom_coverage", { crawl: "file:///etc/passwd" }],
    ["idiom_init", { flows: true, project: "/elsewhere" }],
    ["idiom_design_add", { state: "home", source: "../outside.html" }],
    ["idiom_learn", { observation: "  " }],
    ["idiom_learn", { observation: "too tight", screenshot: "/tmp/x.png" }],
    [
      "idiom_verify",
      { flow: "checkout", findings: [{ id: "finding-1", runId: "../x" }] },
    ],
  ] as const)
    expect(
      (await call(client, name, args)).isError,
      `${name} ${JSON.stringify(args)}`,
    ).toBe(true);
  const flows = join(directory, ".idiom/flows");
  await rm(flows, { recursive: true });
  expect(toolData(await call(client, "idiom_flows"))).toEqual({
    interfaceVersion: INTERFACE_VERSION,
    flows: [],
    guidance: "Call idiom_init with flows:true (or run idiom init --flows)",
  });
  const { mkdir } = await import("node:fs/promises");
  await mkdir(flows);
  expect(toolData(await call(client, "idiom_flows"))).toMatchObject({
    flows: [],
  });
  await writeFile(join(flows, "broken.json"), "{");
  const malformed = await call(client, "idiom_flows");
  expect(malformed.isError).toBe(true);
  expect(JSON.stringify(malformed)).toContain("malformed JSON");
  expect((await call(client, "idiom_context")).isError).not.toBe(true);
});

test.each([
  "Executable doesn't exist: browser. Run playwright install",
  "EADDRINUSE: configured port pinned",
])(
  "capture failure has recovery and does not kill protocol: %s",
  async (message) => {
    const client = await connect({
      project: await root(),
      dependencies: {
        quick: {
          browserLauncher: async () => {
            throw new Error(message);
          },
        },
      },
    });
    const error = await call(client, "idiom_quick", {
      url: "https://example.com",
    });
    expect(error.isError).toBe(true);
    expect(JSON.stringify(error.content)).toContain(
      message.startsWith("Executable")
        ? "npx playwright install chromium"
        : "Free the configured port",
    );
    expect((await client.listTools()).tools).toHaveLength(30);
  },
);

test.each([
  ["EADDRINUSE: address already in use 127.0.0.1:3107", true],
  ["configured port 3107 is in use", true],
  [
    "Quick capture failed: navigation: net::ERR_FAILED. Report: /Users/x/idiom-quick-reports/run/report.md",
    false,
  ],
  ["Support for the report is busy", false],
])("port advice only for a port failure: %s", (message, port) => {
  const text = JSON.stringify(toolError(new Error(message)).content);
  expect(text.includes("Free the configured port")).toBe(port);
});

test("a screenshot timeout never gets port or server advice", () => {
  const text = JSON.stringify(
    toolError(
      new Error(
        "page.screenshot: Timeout 6270ms exceeded. Report: /Users/x/idiom-quick-reports/run/report.md",
      ),
    ).content,
  );
  expect(text).toContain("longer than its time allowance");
  expect(text).toContain(
    "30000 ms for one shot plus 30000 ms per additional tile",
  );
  expect(text).toContain("capped at 120000 ms");
  expect(text).toContain("one shared allowance across all tiles");
  expect(text).toContain(
    "fixed shared allowance with screenshotTimeoutMs per state",
  );
  expect(text).not.toMatch(/Free the configured port|server settings/);
});

function slowShotLauncher(
  fails: (tuple: {
    viewport: { name: string };
    colorScheme?: string | undefined;
  }) => boolean,
) {
  return async () =>
    ({
      version: "Mock Chromium",
      async capture(tuple) {
        if (fails(tuple))
          return {
            ok: false,
            stage: "screenshot",
            message:
              "screenshot out of time: 640 ms of the 30000 ms screenshot allowance left after 3 of 4 tiles; each tile needs at least 1000 ms",
            console: [],
            mismatches: [],
            startedAt: "2026-10-26T00:00:00.000Z",
            endedAt: "2026-10-26T00:00:01.000Z",
          };
        return {
          ok: true,
          status: 200,
          dom: "<!doctype html><html><body><h1>Quick</h1></body></html>",
          screenshot: Buffer.from("png"),
          console: [{ type: "error", text: "boom" }],
          axe: { violations: [] },
          observations: {
            version: 1,
            viewport: { width: 1, height: 1 },
            document: {
              scrollWidth: 1,
              scrollHeight: 1,
              clientWidth: 1,
              clientHeight: 1,
            },
            elements: [],
            headings: [],
            tokens: { status: "not-configured" },
          },
          mismatches: [],
          startedAt: "2026-10-26T00:00:00.000Z",
          endedAt: "2026-10-26T00:00:01.000Z",
        };
      },
      async close() {},
    }) satisfies BrowserSession;
}

test("idiom_quick keeps the completed tuples' findings when one screenshot runs out of time", async () => {
  // A report path under "Users" reproduced the port-advice regex bug.
  const project = join(await root(), "Users", "someone");
  await mkdir(project, { recursive: true });
  const partialClient = await connect({
    project,
    dependencies: {
      quick: {
        browserLauncher: slowShotLauncher(
          (tuple) =>
            tuple.viewport.name === "mobile" && tuple.colorScheme === "dark",
        ),
        environment: {},
      },
    },
  });
  const validators = outputValidators(
    (await partialClient.listTools()).tools as Parameters<
      typeof outputValidators
    >[0],
  );
  const partial = await call(partialClient, "idiom_quick", {
    url: "https://example.com",
    probe: false,
  });
  expect(partial.isError).not.toBe(true);
  validateToolResult(validators, "idiom_quick", partial);
  const data = toolData(partial) as {
    findings: unknown[];
    counts: { captures: { passed: number; failed: number } };
    captureFailures: Array<Record<string, unknown>>;
  };
  expect(data.findings.length).toBeGreaterThan(0);
  expect(data.counts.captures).toMatchObject({ passed: 3, failed: 1 });
  expect(data.captureFailures).toEqual([
    expect.objectContaining({
      state: "page-1",
      viewport: "mobile",
      colorScheme: "dark",
      stage: "screenshot",
      outOfTime: true,
    }),
  ]);
  const text = JSON.stringify(partial.content);
  expect(text).toContain("Coverage gaps: 1 of 4 captures failed");
  expect(text).toContain("too slow to capture in its time allowance");
  expect(text).not.toMatch(/Free the configured port|server settings/);

  const noneClient = await connect({
    project,
    dependencies: {
      quick: { browserLauncher: slowShotLauncher(() => true), environment: {} },
    },
  });
  const none = await call(noneClient, "idiom_quick", {
    url: "https://example.com",
    probe: false,
  });
  expect(none.isError).toBe(true);
  const error = JSON.stringify(none.content);
  expect(error).toContain("Quick capture failed: 4 of 4 captures failed");
  expect(error).toContain("/Users/someone/idiom-quick-reports/");
  expect(error).toContain("too slow to capture in its time allowance");
  expect(error).not.toMatch(/Free the configured port|server settings/);
});

test("evidence refuses traversal and symlink escapes", async () => {
  const directory = await root();
  const other = await root();
  await writeFile(join(other, "private.png"), "private");
  await symlink(join(other, "private.png"), join(directory, "crop.png"));
  await expect(evidencePath(directory, "../escape")).rejects.toThrow("escapes");
  await expect(evidencePath(directory, "crop.png")).rejects.toThrow(
    "symlink escapes",
  );
});

test("a persistent SDK session cancels active and queued work, closes late launchers, and serves the next call", async () => {
  const directory = await root();
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  let release!: (browser: BrowserSession) => void;
  const pending = new Promise<BrowserSession>((resolve) => {
    release = resolve;
  });
  const launcher = vi.fn(async () => {
    enter();
    return pending;
  });
  const server = createIdiomMcpServer({
    project: directory,
    dependencies: { quick: { browserLauncher: launcher } },
  });
  const client = new Client(
    { name: "cancellation-test", version: "1" },
    { supportedProtocolVersions: ["2025-11-25"] },
  );
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  const activeAbort = new AbortController();
  const queuedAbort = new AbortController();
  const progress: number[] = [];
  const active = client.callTool(
    { name: "idiom_quick", arguments: { url: "https://example.com" } },
    {
      signal: activeAbort.signal,
      onprogress: (event) => progress.push(event.progress),
    },
  );
  const activeRejected = expect(active).rejects.toThrow();
  await entered;
  const queued = client.callTool(
    { name: "idiom_quick", arguments: { url: "https://example.com" } },
    { signal: queuedAbort.signal },
  );
  const queuedRejected = expect(queued).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 10));
  queuedAbort.abort();
  activeAbort.abort();
  await Promise.all([activeRejected, queuedRejected]);
  const close = vi.fn(async () => {});
  release({ version: "late", capture: vi.fn(), close });
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(launcher).toHaveBeenCalledOnce();
  expect(progress.length).toBeGreaterThan(0);
  expect(
    progress.every(
      (value, index) => index === 0 || value > (progress[index - 1] ?? 0),
    ),
  ).toBe(true);
  const error = await call(client, "idiom_flows");
  expect(error.isError).toBe(true);
  expect((await client.listTools()).tools).toHaveLength(30);
  expect(
    await readFile(join(directory, "missing"), "utf8").catch(() => "absent"),
  ).toBe("absent");
});

test("closing a session waits for a tool call the client gave up on", async () => {
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let finished = false;
  const session = await mcpClient({
    project: await root(),
    dependencies: {
      quick: {
        // The capture never answers; cancelling it closes the browser,
        // which the run awaits before the tool call settles.
        browserLauncher: async () => ({
          version: "gated",
          capture: () => {
            started();
            return new Promise<never>(() => {});
          },
          close: async () => {
            await gate;
            finished = true;
          },
        }),
      },
    },
  });
  const timedOut = expect(
    session.client.callTool(
      { name: "idiom_quick", arguments: { url: "https://example.com" } },
      { timeout: 50 },
    ),
  ).rejects.toThrow(/timed out/i);
  await entered;
  await timedOut;
  const closed = session.close();
  setTimeout(open, 20);
  await closed;
  expect(finished).toBe(true);
});

test("context projects configured tokens, rules, craft checks and design law through MCP", async () => {
  const directory = await root();
  await initProject({ project: directory, yes: true });
  const configPath = join(directory, ".idiom/project.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.design.tokensFile = "tokens.css";
  await writeFile(configPath, JSON.stringify(config));
  await writeFile(
    join(directory, "tokens.css"),
    ":root{--space-unit:8px;--brand:#123456}",
  );
  await writeFile(
    join(directory, "DESIGN.md"),
    "# Design law\nUse the 8px spacing scale.\n",
  );
  await writeFile(
    join(directory, ".idiom/rules.json"),
    JSON.stringify({
      version: 1,
      overrides: [
        {
          id: "brand",
          match: { category: "contrast" },
          action: "severity",
          severity: "minor",
          reason: "Brand palette",
        },
      ],
    }),
  );
  const client = await connect({ project: directory });
  const brief = toolData<{ brief: string }>(
    await call(client, "idiom_context"),
  ).brief;
  expect(brief).toContain("--space-unit: 8px");
  expect(brief).toContain("8px spacing scale");
  expect(brief).toContain("Brand palette");
  expect(brief).toContain("Craft checks");
  // One source: the MCP brief is the CLI brief.
  expect(brief).toBe(await contextCommand({ project: directory }));
});

test("activity without an MCP progress token emits no progress notifications", async () => {
  const server = createIdiomMcpServer({
    project: await root(),
    dependencies: {
      quick: {
        browserLauncher: async () => {
          throw new Error("expected launch failure");
        },
      },
    },
  });
  const client = new Client({ name: "no-progress", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  const notified = vi.fn();
  client.setNotificationHandler("notifications/progress", notified);
  expect(
    (await call(client, "idiom_quick", { url: "https://example.com" })).isError,
  ).toBe(true);
  expect(notified).not.toHaveBeenCalled();
});

test("idiom_quick probes by default, reports progress and returns the interaction", async () => {
  const directory = await root();
  const captured: Array<{
    probe?: boolean | undefined;
    budget?: number | undefined;
  }> = [];
  const browserLauncher = async () =>
    ({
      version: "Mock Chromium",
      async capture(tuple) {
        captured.push({
          probe: tuple.probe,
          budget: tuple.probePageBudgetMs,
        });
        if (tuple.probe)
          tuple.onProbeProgress?.({
            completed: 0,
            selector: "#go",
            phase: "observe",
          });
        return {
          ok: true,
          status: 200,
          dom: "<!doctype html><html><body><h1>Quick</h1></body></html>",
          screenshot: Buffer.from("png"),
          console: [],
          axe: { violations: [] },
          observations: {
            version: 1,
            viewport: { width: 1, height: 1 },
            document: {
              scrollWidth: 1,
              scrollHeight: 1,
              clientWidth: 1,
              clientHeight: 1,
            },
            elements: [],
            headings: [],
            tokens: { status: "not-configured" },
          },
          mismatches: [],
          startedAt: "2026-10-26T00:00:00.000Z",
          endedAt: "2026-10-26T00:00:01.000Z",
        };
      },
      async close() {},
    }) satisfies BrowserSession;
  const server = createIdiomMcpServer({
    project: directory,
    dependencies: { quick: { browserLauncher } },
  });
  const client = new Client(
    { name: "quick-probe-test", version: "1" },
    { supportedProtocolVersions: ["2025-11-25"] },
  );
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  const messages: string[] = [];
  const response = (await client.callTool(
    {
      name: "idiom_quick",
      arguments: { url: "https://example.com", probeBudgetMs: 2000 },
    },
    {
      onprogress: (event) => {
        if (event.message) messages.push(event.message);
      },
    },
  )) as CallToolResult;
  expect(response.isError).not.toBe(true);
  expect(captured.filter((tuple) => tuple.probe)).toEqual([
    { probe: true, budget: 2000 },
  ]);
  expect(messages.some((message) => message.startsWith("Probe #go"))).toBe(
    true,
  );
  expect(
    toolData<{ interaction: { status: string; budgetMs: number } }>(response)
      .interaction,
  ).toMatchObject({ status: "probed", budgetMs: 2000 });

  captured.length = 0;
  const off = await client.callTool({
    name: "idiom_quick",
    arguments: { url: "https://example.com", probe: false },
  });
  expect(captured.some((tuple) => tuple.probe)).toBe(false);
  expect(toolData<{ interaction: unknown }>(off).interaction).toEqual({
    status: "off",
  });
  expect(JSON.stringify((off as CallToolResult).content)).toContain(
    "probe off",
  );
});

test("idiom_decide answers a design system question by its ruling id", async () => {
  const directory = await root();
  await initProject({ project: directory, yes: true });
  const run = join(directory, ".idiom", "reports", "2026-10-27-check");
  await mkdir(run, { recursive: true });
  await writeUnruledDecisions(run, [
    {
      id: "ruling-1",
      fingerprint: "scale-print",
      choiceKey: "scale-cluster:v1 height 36px",
      question: "36px height appears 6 times on controls in main at desktop…",
      nearestLawExcerpt: "checks.scales.controlHeights: [32px, 40px]",
      occurrences: [
        { state: "editor", viewport: "desktop", screenshot: "editor/desktop" },
      ],
      candidates: [],
      scaleCluster: {
        property: "height",
        value: "36px",
        count: 6,
        distinctStates: 1,
        distinctElements: 6,
        context: {
          landmark: "main",
          component: "control",
          viewport: "desktop",
        },
        componentLabel: "controls",
        nearestSteps: { below: "32px", above: "40px", steps: ["32px", "40px"] },
        suggestedToken: "height-control-main",
        examples: [
          {
            state: "editor",
            viewport: "desktop",
            screenshot: "editor/desktop",
            selector: "#save",
          },
        ],
      },
    },
  ]);
  const client = await connect({ project: directory });
  const accepted = await call(client, "idiom_decide", {
    id: "ruling-1",
    decision: "accept",
    reason: "Looks right",
  });
  expect(accepted.isError).toBe(true);
  expect(JSON.stringify(accepted.content)).toContain(
    "answer it with add-step or drift",
  );
  const misrouted = await call(client, "idiom_decide", {
    id: "finding-1",
    decision: "drift",
    reason: "Not a question",
  });
  expect(misrouted.isError).toBe(true);
  expect(JSON.stringify(misrouted.content)).toContain(
    "answers a design system question",
  );
  const added = await call(client, "idiom_decide", {
    id: "ruling-1",
    decision: "add-step",
    token: "height-row",
    reason: "Dense rows are a real size.",
  });
  expect(added.isError).not.toBe(true);
  const law = await readFile(join(directory, "DESIGN.md"), "utf8");
  expect(law).toContain(
    "Add the `height-row` step: 36px height for control in main at desktop.",
  );
  expect(law).toContain("Reason: Dense rows are a real size.");
});

test("idiom_decide acknowledges a finding with a reference and removes it", async () => {
  const directory = await root();
  await initProject({ project: directory, yes: true });
  const run = join(directory, ".idiom", "reports", "2026-11-06-check");
  await mkdir(run, { recursive: true });
  await writeFile(
    join(run, "findings.json"),
    JSON.stringify([
      findingSchema.parse({
        id: "finding-1",
        fingerprint: "fp-1",
        createdAt: "2026-11-06T12:00:00.000Z",
        commit: "abc123",
        flow: "booking",
        state: "ready",
        viewport: "mobile",
        layer: "deterministic",
        category: "contrast",
        severity: "major",
        confidence: 1,
        rule: "idiom:contrast",
        evidence: { screenshots: [] },
        explanation: "Low contrast.",
        acceptance: ["Contrast meets 4.5:1."],
        verification: { kind: "deterministic-check", check: "contrast" },
        status: "open",
      }),
    ]),
  );
  const client = await connect({ project: directory });
  for (const [args, message] of [
    [{ decision: "acknowledge" }, "acknowledge requires a reference"],
    [
      { decision: "accept", reference: "ABC-1" },
      "reference is only used with acknowledge",
    ],
    [
      { decision: "unacknowledge", until: "2099-01-01" },
      "until is only used with acknowledge",
    ],
  ] as const) {
    const refused = await call(client, "idiom_decide", {
      id: "finding-1",
      reason: "Tracked",
      ...args,
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain(message);
  }
  expect(await readAcknowledgements(directory)).toEqual([]);
  const reason = "  Tracked in Jira  ";
  const acknowledged = await call(client, "idiom_decide", {
    id: "finding-1",
    decision: "acknowledge",
    reference: "ABC-123",
    until: "2099-01-01",
    reason,
  });
  expect(acknowledged.isError).not.toBe(true);
  expect(JSON.stringify(acknowledged.content)).toContain(
    "Acknowledged finding-1 for ABC-123 until 2099-01-01",
  );
  expect(await readAcknowledgements(directory)).toMatchObject([
    {
      decision: "acknowledge",
      findingId: "finding-1",
      reference: "ABC-123",
      until: "2099-01-01",
      note: reason,
      evidence: { severity: "major", rule: "idiom:contrast" },
    },
  ]);
  const removed = await call(client, "idiom_decide", {
    id: "finding-1",
    decision: "unacknowledge",
    reason: "Closed upstream",
  });
  expect(removed.isError).not.toBe(true);
  expect(JSON.stringify(removed.content)).toContain(
    "Removed the acknowledgement on finding-1 (ABC-123)",
  );
  expect((await readAcknowledgements(directory)).at(-1)).toMatchObject({
    decision: "unacknowledge",
    reference: "ABC-123",
  });
});
