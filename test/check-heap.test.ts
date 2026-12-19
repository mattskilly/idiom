import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import type {
  BrowserLauncher,
  BrowserTuple,
  TupleResult,
} from "../src/capture/types.js";
import type { ObservationArtifactV2 } from "../src/checks/types.js";
import { checkChanged } from "../src/commands/check-changed.js";
import { EVIDENCE_CACHE_ENTRIES } from "../src/review/evidence.js";
import { changedFixture } from "./changed-support.js";
import { element, observation } from "./revealed-support.js";

// Capture parks each settled state's evidence on disk; the check phase used to
// load every state's observations back at once to compare states, so it became
// the run's peak. Checks now read each state's evidence on demand. This test is
// also the rerunnable measurement: it prints both phases' peaks.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/**
 * One state's observations: ~3 MB of distinct element text over few
 * elements, so the per-state summaries checks and ranking keep stay small.
 */
function largeObservations(state: string): ObservationArtifactV2 {
  return observation(
    Array.from({ length: 30 }, (_, index) =>
      element(`#e${index}`, {
        tag: "p",
        interactive: false,
        visible: false,
        // A fresh flat string per element: no two states share their text.
        text: Buffer.alloc(100 * 1024, `${state} e${index} `).toString(),
      }),
    ),
    {
      viewport: { width: 800, height: 600 },
      document: {
        scrollWidth: 800,
        scrollHeight: 600,
        clientWidth: 800,
        clientHeight: 600,
      },
    },
  );
}
const PAYLOAD = JSON.stringify(largeObservations("s0")).length;

type Peaks = {
  capture: number;
  checks: number;
  /** Most states' observations alive at once during checks. */
  liveObservations: number;
  units: number;
};

async function measure(states: number): Promise<Peaks> {
  const f = await changedFixture({}, states);
  try {
    for (let index = 0; index < states; index++)
      await f.write(
        `app/r${index}/page.tsx`,
        "export default function Page() { return <article />; }\n",
      );
    const peaks: Peaks = {
      capture: 0,
      checks: 0,
      liveObservations: 0,
      units: 0,
    };
    const heapUsed = () => {
      gc();
      return process.memoryUsage().heapUsed;
    };
    const seen: WeakRef<object>[] = [];
    const launcher: BrowserLauncher = async () => ({
      version: "Heap fixture",
      close: async () => {},
      capture: async (tuple: BrowserTuple): Promise<TupleResult> => {
        peaks.capture = Math.max(peaks.capture, heapUsed());
        return {
          ok: true,
          status: 200,
          dom: "<main></main>",
          screenshot: Buffer.alloc(0),
          console: [],
          axe: { violations: [] },
          observations: largeObservations(tuple.state.id),
          mismatches: [],
          startedAt: "2026-12-02T00:00:00.000Z",
          endedAt: "2026-12-02T00:00:00.000Z",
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
        checkHeap: {
          onUnit(unit) {
            peaks.units += 1;
            if (unit.kind === "tuple" && unit.pass === "deterministic") {
              const observations = unit.tuple.observations;
              if (observations !== undefined)
                seen.push(new WeakRef(observations));
            }
            peaks.checks = Math.max(peaks.checks, heapUsed());
            peaks.liveObservations = Math.max(
              peaks.liveObservations,
              seen.filter((ref) => ref.deref() !== undefined).length,
            );
          },
        },
      },
    });
    expect(result.selection.selected).toHaveLength(states);
    const entry = result.checks[0];
    if (entry?.status !== "checked") throw new Error("flow not checked");
    expect(entry.summary.erroredStates ?? []).toEqual([]);
    expect(seen).toHaveLength(states);
    return peaks;
  } finally {
    await f.cleanup();
  }
}

test("check-phase heap stays flat as states with large observations grow (10 vs 40 states)", async () => {
  const small = await measure(10);
  const large = await measure(40);
  const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  console.info(
    `observations ${mb(PAYLOAD)}/state; capture heapUsed ${mb(small.capture)} → ${mb(large.capture)}; check heapUsed ${mb(small.checks)} → ${mb(large.checks)} over ${small.units} → ${large.units} units`,
  );
  // 30 more states would add ~30 payloads (~90 MB) if every state's evidence
  // stayed. The delta tracks host load, not retention (2026-12-06): 3.3–4.4 MB
  // alone, up to 7.7 MB with six copies at once, 10.2 MB in a full suite beside
  // another. Six payloads (~18 MB) clears that and stays 5× below the
  // regression; the structural bound below is the exact guard.
  expect(large.checks - small.checks).toBeLessThan(6 * PAYLOAD);
  // Released structurally: no more states' observations alive than the cache holds.
  expect(large.liveObservations).toBeLessThanOrEqual(EVIDENCE_CACHE_ENTRIES);
}, 240_000);
