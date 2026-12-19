import { createHash, randomBytes } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { PNG } from "pngjs";
import { expect, test } from "vitest";
import { runCapture } from "../src/capture/run.js";
import { TIMELINE_LIMITS } from "../src/capture/timeline.js";
import type {
  BrowserLauncher,
  BrowserTuple,
  TupleResult,
} from "../src/capture/types.js";
import type {
  ActionTimeline,
  ActionTimelineArtifact,
} from "../src/checks/types.js";
import { checkChanged } from "../src/commands/check-changed.js";
import { flowSchema } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";
import { changedFixture } from "./changed-support.js";
import { observation } from "./revealed-support.js";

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

// 240 s is measured headroom, not a guess (2026-12-06, 11 cores): 7.2 s alone,
// 18.5 s at load average ~90 beside the benchmark and browser-capture suites,
// 30 s at ~190. Time goes to the run itself (check 2.1 s → 5.2 s for 10
// states, 4.7 s → 12.0 s for 40), a fifth of it the forced gc() per sample.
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

/**
 * One state's evidence: v2 observations with large element and probe output
 * and a large action timeline, ~3 MB of distinct strings per state.
 */
function evidence(state: string) {
  // A fresh flat string per call: no two states share their text.
  const text = (seed: string) =>
    Buffer.alloc(1024, `${state} ${seed} `).toString();
  const observations = observation([], {
    elements: Array.from({ length: 1000 }, (_, i) => ({
      selector: `#e${i}`,
      text: text(`e${i}`),
    })) as never,
    probe: {
      status: "ran",
      results: Array.from({ length: 50 }, (_, i) => ({
        selector: `#c${i}`,
        name: `control ${i}`,
        persistent: false,
        status: "completed" as const,
        effects: Array.from({ length: 20 }, (_, j) => text(`c${i}.${j}`)),
      })) as never,
    },
  });
  const timelines: ActionTimelineArtifact = {
    version: 1,
    status: "ran",
    limits: TIMELINE_LIMITS,
    truncated: { actions: 0 },
    actions: Array.from({ length: 1000 }, (_, i) => ({
      ...({} as ActionTimeline),
      id: `a${i}`,
      source: "probe-click",
      kind: "click",
      name: text(`a${i}`),
      requests: [],
    })) as never,
  };
  return { observations, timelines };
}

type EvidencePeak = {
  heapUsed: number;
  /** Earlier states' observations still alive at the last capture call. */
  liveAtLast: number;
  /** Observations still alive once every pass has finished. */
  liveAfterPasses: number;
};

async function measureEvidence(states: number): Promise<EvidencePeak> {
  const f = await changedFixture({}, states);
  try {
    const project = projectSchema.parse(
      JSON.parse(
        await readFile(join(f.directory, ".idiom/project.json"), "utf8"),
      ),
    );
    const flow = flowSchema.parse(
      JSON.parse(
        await readFile(join(f.directory, ".idiom/flows/site.json"), "utf8"),
      ),
    );
    const returned: WeakRef<object>[] = [];
    const digests = new Map<string, string>();
    const peak: EvidencePeak = {
      heapUsed: 0,
      liveAtLast: 0,
      liveAfterPasses: 0,
    };
    const alive = () => returned.filter((ref) => ref.deref()).length;
    const sample = () => {
      gc();
      peak.heapUsed = Math.max(peak.heapUsed, process.memoryUsage().heapUsed);
    };
    let hostReads = 0;
    const result = await runCapture({
      projectDirectory: f.directory,
      project,
      flow,
      dependencies: {
        readHost: () => {
          hostReads += 1;
          // The second read follows every pass and precedes the writers.
          if (hostReads === 2) {
            sample();
            peak.liveAfterPasses = alive();
          }
          return { load: [0, 0, 0], coreCount: 8 };
        },
        measureReadyUrl: async () => 1,
        browserLauncher: async () => ({
          version: "Heap fixture",
          close: async () => {},
          capture: async (tuple: BrowserTuple): Promise<TupleResult> => {
            sample();
            peak.liveAtLast = alive();
            const { observations, timelines } = evidence(tuple.state.id);
            returned.push(new WeakRef(observations), new WeakRef(timelines));
            // Only digests are kept; the test must not retain the evidence.
            digests.set(tuple.state.id, digest(observations, timelines));
            return {
              ok: true,
              status: 200,
              dom: "<main></main>",
              screenshot: SHOT,
              console: [],
              axe: { violations: [] },
              observations,
              timelines,
              mismatches: [],
              startedAt: "2026-12-01T00:00:00.000Z",
              endedAt: "2026-12-01T00:00:00.000Z",
            };
          },
        }),
      },
    });
    // The published run carries exactly what the browser returned.
    for (const id of ["s0", `s${states - 1}`]) {
      const tuple = join(result.runDirectory, id, "wide");
      const read = async (name: string) =>
        JSON.parse(await readFile(join(tuple, name), "utf8"));
      expect(
        digest(await read("observations.json"), await read("timelines.json")),
      ).toBe(digests.get(id));
    }
    await expect(access(join(result.runDirectory, ".spill"))).rejects.toThrow();
    return peak;
  } finally {
    await f.cleanup();
  }
}

function digest(observations: unknown, timelines: unknown): string {
  return createHash("sha1")
    .update(JSON.stringify([observations, timelines]))
    .digest("hex");
}

// 9.0 s alone, 29.3 s at load average ~90, 42 s at ~190 (2026-12-06).
test("capture heap stays flat as states with large observations and timelines grow (10 vs 40 states)", async () => {
  const small = await measureEvidence(10);
  const large = await measureEvidence(40);
  const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  const payload = JSON.stringify(Object.values(evidence("s0"))).length;
  console.info(
    `capture evidence heap: payload ${mb(payload)}/state; heapUsed ${mb(small.heapUsed)} → ${mb(large.heapUsed)}`,
  );
  // 30 more states would add ~30 payloads if every state's evidence stayed.
  expect(large.heapUsed - small.heapUsed).toBeLessThan(3 * payload);
  // Released structurally: at the last capture call at most one earlier
  // state's evidence (two objects) is alive, and none once passes finish.
  expect(large.liveAtLast).toBeLessThanOrEqual(2);
  expect(large.liveAfterPasses).toBe(0);
}, 240_000);
