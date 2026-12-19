import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { runQuick } from "../src/quick/run.js";
import {
  measureHost,
  type QuickSpeedBaseline,
  quickSpeedCeiling,
  slowerHost,
} from "./support/quick-speed.js";

// `idiom quick` on the first-run sample must not get meaningfully slower.
// A bare wall-clock limit would flake on a shared host, so the ceiling is
// the committed baseline x 1.5, scaled up when this host measures clearly
// slower than at the baseline or loaded enough that quick's probe stretches
// its own waits (test/support/quick-speed.ts). Record a new baseline
// on an idle host with IDIOM_RECORD_QUICK_BASELINE=1 (keep the slowest of a
// few idle runs) when quick gets deliberately slower or faster.

const baselinePath = join(
  import.meta.dirname,
  "fixtures",
  "quick-speed-baseline.json",
);

const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("the ceiling scales with a clearly slower host only, and a >50% slower quick exceeds it", () => {
  const baseline = { quickMs: 10_000, cpuMs: 5 };
  const idle = { cpuMs: 5, probeFactor: 1 };
  const same = quickSpeedCeiling(baseline, idle);
  expect(same).toEqual({ ceilingMs: 15_000, hostRatio: 1 });
  expect(16_000).toBeGreaterThan(same.ceilingMs);
  expect(quickSpeedCeiling(baseline, { ...idle, cpuMs: 2 }).ceilingMs).toBe(
    15_000,
  );
  expect(quickSpeedCeiling(baseline, { ...idle, cpuMs: 7 }).ceilingMs).toBe(
    15_000,
  );
  expect(quickSpeedCeiling(baseline, { ...idle, cpuMs: 10 }).ceilingMs).toBe(
    30_000,
  );
  expect(
    quickSpeedCeiling(baseline, { ...idle, probeFactor: 2.5 }).ceilingMs,
  ).toBe(37_500);
});

test("quick on the first-run sample stays within its load-adjusted ceiling", async () => {
  const page = await readFile(
    join(
      import.meta.dirname,
      "..",
      "scripts",
      "fixtures",
      "first-run",
      "index.html",
    ),
  );
  const server: Server = createServer((request, response) => {
    request.resume();
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(page);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address() as AddressInfo;
  const directory = await mkdtemp(join(tmpdir(), "idiom-quick-speed-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));

  const before = measureHost();
  const times: number[] = [];
  for (const name of ["first", "second"]) {
    const started = performance.now();
    const result = await runQuick({
      urls: [`http://127.0.0.1:${port}/`],
      cwd: directory,
      out: join(directory, name),
    });
    times.push(performance.now() - started);
    expect(result.findingCount).toBeGreaterThanOrEqual(1);
  }
  const host = slowerHost(before, measureHost());
  const quickMs = Math.min(...times);

  if (process.env.IDIOM_RECORD_QUICK_BASELINE === "1") {
    const baseline: QuickSpeedBaseline & Record<string, unknown> = {
      quickMs: Math.round(quickMs),
      cpuMs: Math.round(host.cpuMs * 100) / 100,
      measuredAt: new Date().toISOString(),
      machine: { cpuModel: cpus()[0]?.model ?? null, cpuCount: cpus().length },
      note: "Recorded on an idle host by IDIOM_RECORD_QUICK_BASELINE=1 bunx vitest run test/quick-speed.test.ts; keep the slowest of a few idle runs.",
    };
    await writeFile(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    return;
  }

  const baseline = JSON.parse(
    await readFile(baselinePath, "utf8"),
  ) as QuickSpeedBaseline;
  const { ceilingMs, hostRatio } = quickSpeedCeiling(baseline, host);
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  expect(
    quickMs,
    `quick took ${times.map(seconds).join(" and ")} (best ${seconds(quickMs)}); baseline ${seconds(baseline.quickMs)} on cpu ${baseline.cpuMs}ms; now cpu ${host.cpuMs.toFixed(2)}ms, probe factor ${host.probeFactor} → host x${hostRatio.toFixed(2)}, ceiling ${seconds(ceilingMs)}`,
  ).toBeLessThanOrEqual(ceilingMs);
}, 180_000);
