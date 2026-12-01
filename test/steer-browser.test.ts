import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { baselineProject, commit } from "./baseline-support.js";
import { freePort } from "./doctor-support.js";
import { mcpClient, toolData } from "./mcp-support.js";
import { fixtureCommand } from "./support/fixture-server.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const page = (outer: number, inner: number) =>
  `<!doctype html><html lang="en"><head><title>Steer</title><style>body{margin:0;background:#fff;color:#111;font:16px sans-serif}main{max-width:600px;margin:0 auto;padding:${outer}px}.card{padding:${inner}px;border:1px solid #ccc}</style></head><body><main><h1>Steer</h1><div class="card"><p>One card of text.</p></div></main></body></html>`;

type Steered = {
  changes: Array<{ dimension: string; from: number; to: number }>;
  next: { tool: string; arguments: Record<string, unknown> } | null;
};
type Verified = {
  success: boolean;
  steer: {
    direction: { met: boolean };
    offSystem: Array<{ value: number; selector: string }>;
  };
};

test("idiom_steer plans along the declared scale and idiom_verify proves it", async () => {
  const setup = await baselineProject({
    states: ["editor"],
    required: [],
    maxFindings: 1,
  });
  cleanups.push(() => rm(setup.project, { recursive: true, force: true }));
  const config = JSON.parse(await readFile(setup.configPath, "utf8"));
  const port = await freePort();
  config.server = {
    build: "node -e 0",
    start: fixtureCommand("server.mjs"),
    port,
    readyUrl: `http://127.0.0.1:${port}`,
    env: {},
  };
  config.capture.settleMs = 0;
  config.checks = {
    probe: { enabled: false },
    scales: { spacing: [4, 8, 12, 16, 24, 32, 48] },
  };
  await writeFile(setup.configPath, JSON.stringify(config));
  await writeFile(join(setup.project, "page.html"), page(16, 8));
  await writeFile(
    join(setup.project, "server.mjs"),
    `import {createServer} from 'node:http'; import {readFile} from 'node:fs/promises';
createServer(async (req,res)=>{res.setHeader('content-type','text/html');res.end(await readFile('page.html'));}).listen(Number(process.env.PORT),'127.0.0.1');`,
  );
  const flowPath = join(setup.project, ".idiom/flows/studio.json");
  const flow = JSON.parse(await readFile(flowPath, "utf8"));
  for (const state of flow.states as Array<Record<string, unknown>>) {
    state.loadingSettleMs = 50;
    state.url = "/";
  }
  await writeFile(flowPath, JSON.stringify(flow));
  await commit(setup.project, "Steer application");
  const { client, close } = await mcpClient({ project: setup.project });
  cleanups.push(close);

  const steered = toolData<Steered>(
    await client.callTool({
      name: "idiom_steer",
      arguments: { verb: "airier", flow: "studio" },
    }),
  );
  expect(
    steered.changes.map(({ dimension, from, to }) => [dimension, from, to]),
  ).toEqual([
    ["spacing", 16, 24],
    ["spacing", 8, 12],
  ]);
  if (steered.next === null) throw new Error("Expected a plan");
  expect(steered.next.tool).toBe("idiom_verify");

  await writeFile(join(setup.project, "page.html"), page(24, 12));
  const verified = toolData<Verified>(
    await client.callTool({
      name: "idiom_verify",
      arguments: steered.next.arguments,
    }),
  );
  expect(verified.steer.direction.met, JSON.stringify(verified)).toBe(true);
  expect(verified.steer.offSystem).toEqual([]);
  expect(verified.success).toBe(true);

  await writeFile(join(setup.project, "page.html"), page(24, 13));
  const offScale = toolData<Verified>(
    await client.callTool({
      name: "idiom_verify",
      arguments: steered.next.arguments,
    }),
  );
  expect(offScale.success).toBe(false);
  expect(offScale.steer.offSystem).toEqual([
    expect.objectContaining({ value: 13, selector: "div.card" }),
  ]);
}, 300_000);
