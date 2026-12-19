import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { expect, test } from "vitest";
import { createBrowserLauncher } from "../src/capture/browser.js";
import { runCapture } from "../src/capture/run.js";
import { runDeterministicChecks } from "../src/checks/registry.js";
import { loadCaptureRun } from "../src/review/artifacts.js";
import { buildDeterministicDrafts } from "../src/review/findings.js";
import { renderReviewHtmlReport } from "../src/review/html-report.js";
import { renderReport } from "../src/review/report.js";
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

// The field-test sweep's BUSY true positives (reviewedTruePositives in
// test/state-jump-sweep.test.ts): buttons that change width while their
// request is pending. `idiom check` must report each through the product
// path, against its rest state, in the pending phase.
const busy = [
  ["orders-details", "/orders", "button.button.button--orders-details"],
  [
    "customers-tag",
    "/customers",
    "button.button.button--customers-tag.button--primary",
  ],
  [
    "settings-profile",
    "/settings",
    "button.button.button--primary.button--settings-profile",
  ],
  [
    "settings-password",
    "/settings",
    "button.button.button--primary.button--settings-password",
  ],
  [
    "settings-preferences",
    "/settings",
    "button.button.button--primary.button--settings-preferences",
  ],
  [
    "billing-card",
    "/billing",
    "button.button.button--billing-card.button--primary",
  ],
  [
    "billing-seat",
    "/billing",
    "button.button.button--billing-seat.button--primary",
  ],
  [
    "team-reinvite",
    "/team",
    "button.button.button--primary.button--team-reinvite",
  ],
  ["team-role", "/team", "button.button.button--primary.button--team-role"],
] as const;

test("capture observes a submit's pending phase and state-jump reports the sweep's busy buttons", {
  timeout: 240_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), "idiom-pending-"));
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
      viewports: [{ name: "desktop", width: 1280, height: 800 }],
      capture: { settleMs: 0, colorScheme: "light" },
      design: {},
      model: { provider: "anthropic", model: "unused" },
    });
    const flow = flowSchema.parse({
      id: "busy",
      title: "Busy buttons",
      intent: [],
      setup: [],
      states: busy.flatMap(([id, url]) => [
        {
          id: `${id}-rest`,
          description: `${id} at rest`,
          url,
          loadingSettleMs: 300,
          probe: false,
          expect: {},
        },
        {
          id: `${id}-busy`,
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
    expect(result.counts).toEqual({
      passed: busy.length * 2,
      failed: 0,
      total: busy.length * 2,
    });
    const loaded = await loadCaptureRun({
      runDirectory: out,
      expectedFlow: flow.id,
    });
    const checked = runDeterministicChecks(loaded.tuples);
    const entries = checked.candidates.filter(
      ({ candidate }) =>
        candidate.rule === "idiom:state-jump" &&
        (candidate.verification?.params as { phase?: string } | undefined)
          ?.phase === "pending",
    );
    const pending = entries.map(({ candidate }) => candidate);
    const findings = buildDeterministicDrafts({
      runId: "fixture",
      entries,
    }).map((draft) => draft.finding);
    const reportOptions = {
      runId: "fixture",
      flow: flow.id,
      commit: "abc",
      findings,
      tuples: loaded.tuples,
      coverage: [],
      outcome: { kind: "deterministic-only" as const },
    };
    const markdown = renderReport(reportOptions);
    const html = renderReviewHtmlReport({
      ...reportOptions,
      screenshots: new Map(),
    });
    for (const [id, , button] of busy) {
      const found = pending.find(
        (candidate) =>
          candidate.selectorHint === button &&
          candidate.evidenceTuples?.[1]?.state === `${id}-busy`,
      );
      expect(found, id).toBeDefined();
      expect(found?.evidenceTuples?.[0]?.state).toBe(`${id}-rest`);
      expect(found?.explanation).toContain("while its request is pending");
      const delta = (
        found?.verification?.params as
          | { delta: { dw: number; dh: number } }
          | undefined
      )?.delta;
      expect(
        Math.abs(delta?.dw ?? 0) + Math.abs(delta?.dh ?? 0),
      ).toBeGreaterThan(1);
      // Evidence is the rest-page screenshot and the screenshot taken while the
      // request was pending, which shows the busy state, not the finished one.
      const finding = findings.find(
        (candidate) =>
          candidate.state === `${id}-busy` &&
          candidate.fingerprint !== undefined &&
          candidate.explanation === found?.explanation,
      );
      const [restShot, pendingShot] = finding?.evidence.screenshots ?? [];
      // The page just before the step, the page the boxes were measured on.
      expect(restShot, id).toMatch(
        new RegExp(`${id}-busy/.*pending-1-rest\\.png$`),
      );
      const restBytes = await readFile(join(out, restShot as string));
      expect(PNG.sync.read(restBytes).width).toBeGreaterThan(0);
      expect(pendingShot, id).toMatch(
        new RegExp(`${id}-busy/.*pending-1\\.png$`),
      );
      const pendingBytes = await readFile(join(out, pendingShot as string));
      const finishedBytes = await readFile(
        join(
          out,
          (pendingShot as string).replace(/pending-1\.png$/, "screenshot.png"),
        ),
      );
      expect(PNG.sync.read(pendingBytes).width).toBeGreaterThan(0);
      expect(pendingBytes.equals(finishedBytes)).toBe(false);
      expect(markdown).toContain(`[${pendingShot}](${pendingShot})`);
      expect(html).toMatch(
        new RegExp(
          `data-review-evidence="[^"]*${id}-busy/[^"]*pending-1\\.png`,
        ),
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
