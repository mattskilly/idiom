import { expect, test } from "vitest";
import {
  runDeterministicChecks,
  stressChecks,
} from "../src/checks/registry.js";
import type { CheckTuple } from "../src/checks/types.js";

function tuple(
  viewport: string,
  overflow: boolean,
  stress?: CheckTuple["stress"],
): CheckTuple {
  return {
    flow: "home",
    state: "home",
    viewport,
    width: 800,
    height: 600,
    colorScheme: "light",
    colorSchemeAxis: true,
    commit: "c",
    createdAt: "2026-11-30T00:00:00Z",
    metadataPath: "metadata.json",
    artifactPaths: [],
    console: [],
    mismatches: [],
    ...(stress ? { stress } : {}),
    observations: {
      version: 2,
      viewport: { width: 800, height: 600 },
      document: {
        scrollWidth: overflow ? 1000 : 800,
        scrollHeight: 600,
        clientWidth: 800,
        clientHeight: 600,
      },
      elements: [],
      headings: [],
      maskMembership: [],
      tokens: { status: "not-configured" },
      layoutShift: {
        status: "ran",
        score: 0.5,
        entries: [{ value: 0.5, startTime: 1000, sources: ["main"] }],
      },
    },
  };
}

test("stress reports only newly caused defects through the layout/contrast/shift set", () => {
  const stress = tuple("stress-long-text-desktop", true, {
    profile: "long-text",
    injection: "dom",
    base: "desktop",
  });
  const base = tuple("desktop", false);
  const result = runDeterministicChecks([base, stress]);
  expect(
    result.candidates
      .filter((entry) => entry.tuple === stress)
      .map((entry) => entry.candidate.rule),
  ).toContain("idiom:document-horizontal-overflow");
  const allowed = new Set(stressChecks.map((check) => check.id));
  expect(
    result.coverage
      .filter((entry) => entry.tuple === stress)
      .every((entry) => allowed.has(entry.coverage.check)),
  ).toBe(true);
  expect(
    result.coverage.find(
      (entry) =>
        entry.tuple === stress && entry.coverage.check === "layout-shift",
    )?.coverage,
  ).toMatchObject({
    status: "skipped",
    reason: expect.stringContaining("DOM substitution"),
  });
  expect(
    runDeterministicChecks([tuple("desktop", true), stress]).candidates.filter(
      (entry) => entry.tuple === stress,
    ),
  ).toEqual([]);
  expect(
    runDeterministicChecks([stress]).candidates.map(
      (entry) => entry.candidate.rule,
    ),
  ).toContain("idiom:document-horizontal-overflow");
});

test("layout shift remains measurable for fixture hooks, RTL before load and viewport stress", () => {
  for (const tag of [
    { profile: "long-text", injection: "data", base: "desktop" },
    { profile: "rtl", injection: "dom", base: "desktop" },
    { profile: "zoom-200", injection: "viewport", base: "desktop" },
  ] as const) {
    const stressed = tuple(`stress-${tag.profile}-desktop`, false, tag);
    expect(
      runDeterministicChecks([stressed]).candidates.map(
        (entry) => entry.candidate.rule,
      ),
    ).toContain("idiom:layout-shift");
  }
});
