import { expect, test } from "vitest";
import type {
  DisclosureObservation,
  ObservationArtifactV2,
  ProbeDismissal,
  ProbeResult,
} from "../src/checks/types.js";
import {
  buildReviewCoverage,
  coverageObservations,
  renderCoverageMarkdown,
} from "../src/report/coverage.js";
import { flowSchema } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";
import { element, observation } from "./revealed-support.js";

// Capture builds its coverage from a per-tuple slice of the observations, so
// it never holds every state's evidence at once. The slice must say exactly
// what the full observations say.

const project = projectSchema.parse({
  version: 1,
  app: { name: "Shop", framework: "other" },
  server: {
    build: "true",
    start: "true",
    port: 3000,
    readyUrl: "http://localhost:3000/",
    env: {},
  },
  viewports: [{ name: "desktop", width: 800, height: 600 }],
  capture: {},
  design: {},
  model: { provider: "anthropic", model: "unused" },
});
const flow = flowSchema.parse({
  id: "shop",
  title: "Shop",
  setup: [],
  intent: [],
  states: ["a", "b", "c"].map((id) => ({
    id,
    description: id,
    expect: {},
    url: `/${id}`,
  })),
});

const disclosure = (
  name: string,
  extra: Partial<DisclosureObservation> = {},
): DisclosureObservation => ({
  selector: `#${name}`,
  path: `html > body > button.${name}`,
  id: `#${name}`,
  name,
  kind: "popup",
  open: false,
  ...extra,
});
const row = (selector: string, extra: Partial<ProbeResult> = {}) =>
  ({
    selector,
    name: selector,
    effects: ["dom"],
    persistent: false,
    status: "completed",
    ...extra,
  }) as ProbeResult;
const dismissal = (
  status: ProbeDismissal["status"],
  extra: Partial<ProbeDismissal> = {},
): ProbeDismissal => ({
  trigger: "html > body > button",
  root: "#panel",
  kind: "popup",
  status,
  tests: [],
  ...extra,
});
const inferred = (rects: number) => ({
  name: "dot",
  selector: ".dot",
  width: 8,
  height: 8,
  tolerance: { ratio: 0.15, px: 1, mode: "tighter" as const },
  rects: Array.from({ length: rects }, () => ({
    selector: ".dot",
    x: 0,
    y: 0,
    width: 8,
    height: 8,
  })),
  inferred: { source: "DESIGN.md:3", words: ["dot"] },
});

function rich(): ObservationArtifactV2[] {
  return [
    observation([element("#a"), element("#b")], {
      screenshot: {
        strategy: "full-page",
        scale: 1,
        width: 800,
        height: 4000,
        croppedFromHeight: 9000,
      },
      components: [inferred(2)],
      disclosures: [disclosure("attach"), disclosure("tips")],
      repeatedContainers: [
        { selector: "#list", kind: "list", name: "", items: 0 },
        { selector: "#grid", kind: "grid", name: "Grid", items: 4 },
      ],
      assumedContent: [{ selector: "#hero", text: "Lorem ipsum" }],
      focusFramesNotJudged: [
        { selector: "#map", name: "Map", origin: "https://maps.example" },
      ],
      probe: {
        status: "partial",
        stateReachTimeout: { kind: "readiness", timeoutMs: 5000 },
        results: [
          row("#tips"),
          row("#attach", { effects: [], skipped: "unsafe" }),
          row("#slow", { status: "timed-out", effects: [] }),
          row("#far", {
            status: "not-reached",
            effects: [],
            skipped: "not reached: flow probe budget exhausted",
          }),
          row("#other", {
            status: "not-reached",
            effects: [],
            skipped: "not reached: max controls",
          }),
          row("#menu", { dismissal: dismissal("tested") }),
          row("#menu2", {
            dismissal: dismissal("not-reached", {
              tests: [
                { method: "escape", outcome: "not-reached", reason: "budget" },
              ],
            }),
          }),
          row("#menu3", {
            reusedFrom: "b",
            dismissal: dismissal("partial", { reason: "iframe" }),
          }),
        ],
      },
    }),
    observation([element("#c")], {
      components: [inferred(1)],
      disclosures: [disclosure("filters", { open: true }), disclosure("tips")],
      repeatedContainers: [
        { selector: "#list", kind: "list", name: "Items", items: 0 },
      ],
      probe: { status: "timed-out", results: [] },
    }),
    observation([], { disclosures: [] }),
  ];
}

function coverage(slice: boolean) {
  const [a, b, c] = rich();
  const view = (value: ObservationArtifactV2 | undefined) =>
    slice ? coverageObservations(value) : value;
  return buildReviewCoverage({
    flow,
    project,
    commit: "abc",
    tuples: [
      {
        state: "a",
        viewport: "desktop",
        mismatches: [],
        observations: view(a),
      },
      {
        state: "b",
        viewport: "desktop",
        mismatches: [],
        observations: view(b),
      },
      {
        state: "c",
        viewport: "desktop",
        mismatches: [],
        observations: view(c),
        failure: { stage: "navigation", message: "gone" },
      },
    ],
  });
}

test("coverage over sliced observations equals coverage over the full ones", () => {
  const full = coverage(false);
  // The fixture reaches every section the slice must feed.
  expect(full.probeCoverage).toBeDefined();
  expect(full.disclosureCoverage?.status).toBe("ran");
  expect(full.emptyContainerCoverage).toBeDefined();
  expect(full.assumedContent).toBeDefined();
  expect(full.runDiagnostics?.join()).toContain("cropped");
  expect(full.limitations.join()).toContain('Component "dot"');
  expect(full.limitations).toContain(
    "The focus sweep did not judge controls inside 1 cross-origin iframe: #map (https://maps.example, state a); focus-visible, keyboard-trap and focus-obscured do not cover them.",
  );
  const sliced = coverage(true);
  expect(sliced).toEqual(full);
  expect(renderCoverageMarkdown(sliced)).toBe(renderCoverageMarkdown(full));
});

test("a slice drops the heavy arrays", () => {
  const [a] = rich();
  if (a?.probe === undefined) throw new Error("fixture lost its probe");
  const padding = "x".repeat(8 * 1024);
  a.elements = Array.from({ length: 1000 }, (_, i) =>
    element(`#e${i}`, { text: padding }),
  );
  for (const result of a.probe.results)
    result.effects = Array.from({ length: 500 }, () => padding) as never;
  expect(JSON.stringify(a).length).toBeGreaterThan(30 * 1024 * 1024);
  expect(JSON.stringify(coverageObservations(a)).length).toBeLessThan(
    256 * 1024,
  );
});

test("frames the focus sweep skipped make one Limitations line per flow", () => {
  const frames = (...selectors: string[]) =>
    observation([], {
      focusFramesNotJudged: selectors.map((selector) => ({
        selector,
        name: selector,
        origin: "https://x.example",
      })),
    });
  const lines = (states: Record<string, ObservationArtifactV2[]>) =>
    buildReviewCoverage({
      flow,
      project,
      commit: "abc",
      tuples: Object.entries(states).flatMap(([state, captures]) =>
        captures.map((observations) => ({
          state,
          viewport: "desktop",
          mismatches: [],
          observations,
        })),
      ),
    }).limitations.filter((line) => line.startsWith("The focus sweep"));
  expect(
    lines({ a: [frames("#map"), frames("#map")], b: [frames("#map", "#pay")] }),
  ).toEqual([
    "The focus sweep did not judge controls inside 2 cross-origin iframes: #map (https://x.example, state a); #pay (https://x.example, state b); focus-visible, keyboard-trap and focus-obscured do not cover them.",
  ]);
  // Another flow's coverage carries its own line, naming only its frames.
  expect(lines({ c: [frames("#chat")] })).toEqual([
    "The focus sweep did not judge controls inside 1 cross-origin iframe: #chat (https://x.example, state c); focus-visible, keyboard-trap and focus-obscured do not cover them.",
  ]);
  expect(lines({ a: [frames()] })).toEqual([]);
});
