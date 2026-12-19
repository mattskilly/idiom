import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  type ArtifactTuple,
  writeTupleArtifacts,
} from "../src/capture/artifacts.js";
import {
  isSpilled,
  readTupleHandoff,
  TupleSpill,
  writeTupleHandoff,
} from "../src/capture/spill.js";
import type {
  ParkedResult,
  RetainedResult,
  TupleResult,
} from "../src/capture/types.js";
import {
  linkRecording,
  recordingKey,
} from "../src/checks/temporal-evidence.js";
import type {
  ActionTimelineArtifact,
  ObservationArtifact,
} from "../src/checks/types.js";
import { flowSchema } from "../src/schemas/flow.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});
async function directory() {
  const path = await mkdtemp(join(tmpdir(), "idiom-spill-"));
  directories.push(path);
  return path;
}

function result(): RetainedResult {
  return {
    ok: true,
    status: 200,
    dom: "<main>héllo</main>",
    screenshot: Buffer.from([137, 80, 78, 71, 1, 2, 3]),
    console: [{ type: "log", text: "hi" }],
    axe: { violations: [{ id: "color-contrast", nodes: [] }] },
    mismatches: [],
    startedAt: "2026-11-28T00:00:00Z",
    endedAt: "2026-11-28T00:00:00Z",
  };
}

const home = { id: "home", description: "Home", url: "/", expect: {} };
const flow = flowSchema.parse({
  id: "site",
  title: "Site",
  setup: [],
  intent: [],
  states: [home],
});
function tuple(value: RetainedResult): ArtifactTuple {
  const [state] = flow.states;
  if (state === undefined) throw new Error("fixture flow has no state");
  return {
    flow,
    state,
    viewport: { name: "wide", width: 800, height: 600 },
    colorScheme: "light",
    result: value,
  };
}

async function files(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      out[relative(root, path)] = (await readFile(path)).toString("base64");
    }
  return out;
}

test("park replaces payloads with handles that read back byte for byte, once", async () => {
  const root = join(await directory(), ".spill");
  const spill = new TupleSpill(root);
  const parked = result();
  await spill.park("home\0wide\0light", parked);
  expect(isSpilled(parked.screenshot)).toBe(true);
  expect(isSpilled(parked.dom)).toBe(true);
  expect(isSpilled(parked.axe)).toBe(true);
  if (!isSpilled(parked.screenshot) || !isSpilled(parked.dom))
    throw new Error("not parked");
  expect(await spill.read(parked.screenshot)).toEqual(result().screenshot);
  expect((await spill.read(parked.dom)).toString("utf8")).toBe(
    "<main>héllo</main>",
  );
  expect(parked.dom.bytes).toBe(Buffer.byteLength("<main>héllo</main>"));
  const handles = { ...parked };
  // Parking again leaves the handles alone.
  await spill.park("home\0wide\0light", parked);
  expect(parked.screenshot).toBe(handles.screenshot);
  expect(parked.axe).toBe(handles.axe);
  await spill.dispose();
  await expect(access(root)).rejects.toThrow();
  // A disposed spill parks nothing.
  const late = result();
  await spill.park("late", late);
  expect(Buffer.isBuffer(late.screenshot)).toBe(true);
  await expect(access(root)).rejects.toThrow();
});

test("a spilled tuple writes the same artifacts as an in-memory one", async () => {
  const base = await directory();
  const options = {
    source: { commit: "c".repeat(40), dirty: false },
    browserVersion: "test",
    fallbackTimestamp: "2026-11-28T00:00:00Z",
  };
  const memory = join(base, "memory");
  const withPending = (): RetainedResult => ({
    ...result(),
    pendingScreenshots: [
      { stepIndex: 2, screenshot: Buffer.from([137, 80, 78, 71, 7]) },
      {
        stepIndex: 2,
        screenshot: Buffer.from([137, 80, 78, 71, 8]),
        kind: "rest",
      },
    ],
  });
  await writeTupleArtifacts({
    ...options,
    stagingDirectory: memory,
    tuple: tuple(withPending()),
  });
  const spill = new TupleSpill(join(base, ".spill"));
  const parked = withPending();
  await spill.park("home\0wide\0light", parked);
  expect(isSpilled(parked.pendingScreenshots?.[0]?.screenshot)).toBe(true);
  const disk = join(base, "disk");
  await writeTupleArtifacts({
    ...options,
    stagingDirectory: disk,
    tuple: tuple(parked),
  });
  const written = await files(memory);
  expect(Object.keys(written)).toEqual(
    expect.arrayContaining([
      "home/wide/screenshot.png",
      "home/wide/pending-2.png",
      "home/wide/pending-2-rest.png",
      "home/wide/dom.html",
      "home/wide/axe.json",
    ]),
  );
  expect(await files(disk)).toEqual(written);
});

test("parked evidence loads back as the same JSON with every recording key", async () => {
  const root = join(await directory(), ".spill");
  const spill = new TupleSpill(root);
  const motion = linkRecording({ name: "open menu", selector: "#m" }, "rec-m");
  const action = linkRecording(
    { id: "t1", source: "probe-click", name: "Menu", selector: "#m" },
    "rec-t",
  );
  const observations = {
    version: 2,
    elements: [{ selector: "#m" }],
    motion: { actions: [motion] },
  } as unknown as ObservationArtifact;
  const timelines = {
    version: 1,
    status: "ran",
    actions: [action],
  } as unknown as ActionTimelineArtifact;
  const parked: ParkedResult = { ...result(), observations, timelines };
  await spill.parkEvidence("home\0wide\0light", parked);
  expect(isSpilled(parked.observations)).toBe(true);
  expect(isSpilled(parked.timelines)).toBe(true);
  const loaded = await spill.loadEvidence(parked);
  expect(JSON.stringify(loaded.observations)).toBe(
    JSON.stringify(observations),
  );
  expect(JSON.stringify(loaded.timelines)).toBe(JSON.stringify(timelines));
  const [loadedMotion] = (
    loaded.observations as unknown as { motion: { actions: object[] } }
  ).motion.actions;
  const [loadedAction] = loaded.timelines?.actions ?? [];
  if (!loadedMotion || !loadedAction) throw new Error("evidence lost");
  expect(recordingKey(loadedMotion)).toBe("rec-m");
  expect(recordingKey(loadedAction)).toBe("rec-t");
  // The carrier property never reaches loaded evidence.
  expect(Object.getOwnPropertyNames(loadedAction).join()).toBe(
    Object.getOwnPropertyNames(action).join(),
  );
  // A second park overwrites the earlier evidence.
  const changed: ParkedResult = {
    ...parked,
    timelines: { ...timelines, actions: [] },
  };
  await spill.parkEvidence("home\0wide\0light", changed);
  expect((await spill.loadEvidence(changed)).timelines?.actions).toEqual([]);
  // A disposed spill parks nothing.
  await spill.dispose();
  const late: ParkedResult = { ...result(), observations };
  await spill.parkEvidence("late", late);
  expect(late.observations).toBe(observations);
  await expect(access(root)).rejects.toThrow();
});

test("a tuple result handed across processes reads back with payloads and recording keys", async () => {
  const out = join(await directory(), "handoff");
  const observations = linkRecording(
    { schemaVersion: 1, elements: [] },
    "recording-1",
  ) as unknown as ObservationArtifact;
  const pending = Buffer.from([137, 80, 78, 71, 9]);
  const rest = Buffer.from([137, 80, 78, 71, 10]);
  const captured = {
    ...result(),
    observations,
    pendingScreenshots: [
      { stepIndex: 3, screenshot: pending },
      { stepIndex: 3, screenshot: rest, kind: "rest" },
    ],
  } as TupleResult;
  await writeTupleHandoff(captured, out);
  // Pending bytes travel as their own file, never inside result.json.
  expect(await readFile(join(out, "pending-3.png"))).toEqual(pending);
  expect(await readFile(join(out, "pending-3-rest.png"))).toEqual(rest);
  // The pending list stays pending-only, as older readers expect.
  expect(
    JSON.parse(await readFile(join(out, "result.json"), "utf8"))
      .pendingScreenshotSteps,
  ).toEqual([3]);
  expect(await readFile(join(out, "result.json"), "utf8")).not.toContain(
    '"screenshot"',
  );
  const read = await readTupleHandoff(out);
  expect(read.pendingScreenshots).toEqual([
    { stepIndex: 3, screenshot: pending },
    { stepIndex: 3, screenshot: rest, kind: "rest" },
  ]);
  expect(read).not.toHaveProperty("pendingScreenshotSteps");
  expect(read).not.toHaveProperty("pendingRestScreenshotSteps");
  expect(Buffer.isBuffer(read.screenshot)).toBe(true);
  expect(read.screenshot).toEqual(captured.screenshot);
  expect(read.dom).toBe("<main>héllo</main>");
  expect(read.axe).toEqual(captured.axe);
  expect(read.console).toEqual(captured.console);
  expect(recordingKey(read.observations as object)).toBe("recording-1");
});
