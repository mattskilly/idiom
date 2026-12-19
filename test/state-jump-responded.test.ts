import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createBrowserLauncher } from "../src/capture/browser.js";
import { runCapture } from "../src/capture/run.js";
import { runDeterministicChecks } from "../src/checks/registry.js";
import { loadCaptureRun } from "../src/review/artifacts.js";
import { flowSchema, isWebFlow } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";
import { fixtureCommand } from "./support/fixture-server.js";

async function freePort() {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("port");
  await new Promise<void>((r) => server.close(() => r()));
  return address.port;
}

// Three POST forms whose server answers `no-store` and whose page reads only
// `response.ok`: Chromium never finishes such a request, so the step drain
// must settle it once its body goes quiet. The state is then the responded
// phase: the done message renders beside the button at 390 px and the
// button's label wraps, which state-jump reports against the rest state.
const forms = [
  [
    "orders-note",
    "/orders",
    "button.button.button--orders-note.button--primary",
  ],
  [
    "billing-coupon",
    "/billing",
    "button.button.button--billing-coupon.button--primary",
  ],
  [
    "settings-notifications",
    "/settings",
    "button.button.button--primary.button--settings-notifications",
  ],
] as const;

test("capture reaches the responded phase of a form submit and state-jump reports the reflowed button", {
  timeout: 180_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), "idiom-responded-"));
  try {
    const port = await freePort();
    const project = projectSchema.parse({
      version: 1,
      app: { name: "field app", framework: "other" },
      server: {
        build: "node -e 0",
        start: fixtureCommand(
          join(import.meta.dirname, "fixtures/field-app/server.mjs"),
          ["--port", String(port)],
        ),
        port,
        readyUrl: `http://127.0.0.1:${port}/orders`,
        env: {},
      },
      viewports: [{ name: "mobile", width: 390, height: 844 }],
      capture: { settleMs: 0 },
      design: {},
      model: { provider: "anthropic", model: "unused" },
    });
    const flow = flowSchema.parse({
      id: "forms",
      title: "Form submits",
      intent: [],
      setup: [],
      states: forms.flatMap(([id, url]) => [
        {
          id: `${id}-rest`,
          description: `${id} at rest`,
          url,
          loadingSettleMs: 300,
          probe: false,
          expect: {},
        },
        {
          id: `${id}-done`,
          description: `${id} after submit`,
          from: `${id}-rest`,
          steps: [{ action: "click", selector: `button.button--${id}` }],
          loadingSettleMs: 300,
          probe: false,
          expect: {},
        },
      ]),
    });
    if (!isWebFlow(flow)) throw Error("expected web flow");
    const out = join(temporary, "run");
    const result = await runCapture({
      projectDirectory: temporary,
      project,
      flow,
      out,
      dependencies: {
        readHost: () => ({ load: [0, 0, 0], coreCount: 11 }),
        measureReadyUrl: async () => 1,
        browserLauncher: createBrowserLauncher({
          createAxe: () => ({ analyze: async () => ({ violations: [] }) }),
        }),
        snapshotSource: async () => ({ commit: "abc", dirty: false }),
        inheritedEnvironment: { PATH: process.env.PATH },
      },
    });
    expect(result.counts).toEqual({ passed: 6, failed: 0, total: 6 });
    const loaded = await loadCaptureRun({
      runDirectory: out,
      expectedFlow: flow.id,
    });
    const jumps = runDeterministicChecks(loaded.tuples)
      .candidates.map(({ candidate }) => candidate)
      .filter((candidate) => candidate.rule === "idiom:state-jump");
    for (const [id, , button] of forms) {
      const found = jumps.find(
        (candidate) =>
          candidate.selectorHint === button &&
          candidate.evidenceTuples?.[1]?.state === `${id}-done`,
      );
      expect(found, id).toBeDefined();
      expect(found?.evidenceTuples?.[0]?.state).toBe(`${id}-rest`);
      expect(found?.explanation).toMatch(/changes size from|shrinks from/);
      const delta = (
        found?.verification?.params as { delta: { dh: number } } | undefined
      )?.delta;
      expect(delta?.dh ?? 0).toBeGreaterThan(1);
    }
    // These buttons do not change while their request is pending: the
    // pending pass must not report a false busy jump for them.
    expect(
      jumps.filter(
        (candidate) =>
          (candidate.verification?.params as { phase?: string } | undefined)
            ?.phase === "pending",
      ),
    ).toEqual([]);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
