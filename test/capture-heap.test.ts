import { randomBytes } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { PNG } from "pngjs";
import { expect, test } from "vitest";
import type {
  BrowserLauncher,
  BrowserTuple,
  TupleResult,
} from "../src/capture/types.js";
import { checkChanged } from "../src/commands/check-changed.js";
import { changedFixture } from "./changed-support.js";

// `check --changed` used to keep every captured state's screenshot, DOM and
// axe results on the heap until the run ended, so a large flow under probes
// ran out of memory. Each settled tuple's payload is now parked on disk.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** One state's payload: a ~3 MB PNG screenshot and a ~3 MB DOM string. */
const SHOT = (() => {
  const png = new PNG({ width: 1000, height: 780 });
  randomBytes(png.data.length).copy(png.data);
  for (let index = 3; index < png.data.length; index += 4)
    png.data[index] = 255;
  return PNG.sync.write(png, { deflateLevel: 0 });
})();
const DOM_BYTES = 3 * 1024 * 1024;
const PAYLOAD = SHOT.length + DOM_BYTES;
/**
 * The stated bound: 40 states may peak at most three payloads (~18 MB) above
 * 10. Retaining every payload adds ~30 × 6 MB; the slack covers payloads
 * still in flight when a loaded host samples a peak.
 */
const MARGIN = 3 * PAYLOAD;

type Peak = {
  heapUsed: number;
  arrayBuffers: number;
  /** Earlier screenshots still alive at the last capture call. */
  liveAtLast: number;
  captures: number;
};

async function measure(states: number): Promise<Peak> {
  const f = await changedFixture({}, states);
  try {
    for (let index = 0; index < states; index++)
      await f.write(
        `app/r${index}/page.tsx`,
        "export default function Page() { return <article />; }\n",
      );
    const shots: WeakRef<Buffer>[] = [];
    const doms = new Map<string, string>();
    const peak: Peak = {
      heapUsed: 0,
      arrayBuffers: 0,
      liveAtLast: 0,
      captures: 0,
    };
    const sample = () => {
      gc();
      const usage = process.memoryUsage();
      peak.heapUsed = Math.max(peak.heapUsed, usage.heapUsed);
      peak.arrayBuffers = Math.max(peak.arrayBuffers, usage.arrayBuffers);
      peak.liveAtLast = shots.filter((shot) => shot.deref()).length;
    };
    const launcher: BrowserLauncher = async () => ({
      version: "Heap fixture",
      close: async () => {},
      capture: async (tuple: BrowserTuple): Promise<TupleResult> => {
        sample();
        peak.captures += 1;
        const screenshot = Buffer.from(SHOT);
        shots.push(new WeakRef(screenshot));
        const marker = `<!-- ${tuple.state.id} -->`;
        const dom = `<html><body><main><h1>${tuple.state.id}</h1>${"x".repeat(DOM_BYTES)}</main></body></html>${marker}`;
        // Only a short fingerprint is kept; the test must not retain the DOM.
        doms.set(tuple.state.id, `${dom.length}:${marker}`);
        return {
          ok: true,
          status: 200,
          dom,
          screenshot,
          console: [],
          axe: { violations: [], passes: [], state: tuple.state.id },
          observations: {
            version: 1,
            viewport: { width: 800, height: 600 },
            document: {
              scrollWidth: 800,
              scrollHeight: 600,
              clientWidth: 800,
              clientHeight: 600,
            },
            elements: [],
            headings: [],
            tokens: { status: "not-configured" },
          },
          mismatches: [],
          startedAt: "2026-11-28T00:00:00.000Z",
          endedAt: "2026-11-28T00:00:00.000Z",
        };
      },
    });
    const result = await checkChanged({
      project: f.directory,
      changed: true,
      all: true,
      dependencies: {
        capture: {
          browserLauncher: launcher,
          readHost: () => ({ load: [0, 0, 0], coreCount: 8 }),
          measureReadyUrl: async () => 1,
        },
      },
    });
    sample();
    expect(result.selection.selected).toHaveLength(states);
    expect(peak.captures).toBe(states);
    const entry = result.checks[0];
    if (entry?.status !== "checked") throw new Error("flow not checked");
    const runDirectory = entry.summary.runDirectory;
    // The published run carries exactly what the browser returned.
    for (const id of ["s0", `s${states - 1}`]) {
      const tuple = join(runDirectory, id, "wide");
      const dom = await readFile(join(tuple, "dom.html"), "utf8");
      expect(`${dom.length}:<!-- ${id} -->`).toBe(doms.get(id));
      expect(dom.endsWith(`<!-- ${id} -->`)).toBe(true);
      expect((await readFile(join(tuple, "screenshot.png"))).equals(SHOT)).toBe(
        true,
      );
      expect(
        JSON.parse(await readFile(join(tuple, "axe.json"), "utf8")),
      ).toEqual({ violations: [], passes: [], state: id });
    }
    // The spill store never reaches the published run.
    await expect(access(join(runDirectory, ".spill"))).rejects.toThrow();
    return peak;
  } finally {
    await f.cleanup();
  }
}

test("check --changed heap stays flat as captured states grow (10 vs 40 states)", async () => {
  const small = await measure(10);
  const large = await measure(40);
  const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  console.info(
    `capture heap: payload ${mb(PAYLOAD)}/state; heapUsed ${mb(small.heapUsed)} → ${mb(large.heapUsed)}; arrayBuffers ${mb(small.arrayBuffers)} → ${mb(large.arrayBuffers)}`,
  );
  // 30 more states would add ~30 × 6 MB if every payload were retained.
  expect(large.heapUsed - small.heapUsed).toBeLessThan(MARGIN);
  expect(large.arrayBuffers - small.arrayBuffers).toBeLessThan(MARGIN);
  // Released structurally, not by luck: at the last capture call at most
  // one lane's earlier payload (plus the one in flight) is still alive.
  expect(large.liveAtLast).toBeLessThanOrEqual(2);
}, 240_000);
