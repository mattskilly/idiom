import { expect, test } from "vitest";
import { textSettingsFor } from "../src/capture/text-settings.js";
import { observationArtifactSchema } from "../src/checks/artifact-schema.js";
import { runDeterministicChecks } from "../src/checks/registry.js";
import type {
  ObservationArtifactV2,
  TextOcclusionObservation,
  TextSettingObservation,
} from "../src/checks/types.js";
import { projectSchema } from "../src/schemas/project.js";
import { element, observation, tupleOf } from "./revealed-support.js";

const occlusion: TextOcclusionObservation = {
  text: "#label",
  cover: "#badge",
  ratio: 0.5,
  samples: 10,
  covered: 5,
  rect: { x: 0, y: 0, width: 120, height: 24 },
};

const base = (extra: Partial<ObservationArtifactV2> = {}) =>
  observation([element("#label")], { textOcclusions: [], ...extra });

const withSettings = (
  observations: ObservationArtifactV2,
  textSettings: TextSettingObservation[],
) => tupleOf({ ...observations, textSettings });

const observed = (
  setting: "spacing" | "resize",
  extra: Partial<ObservationArtifactV2>,
): TextSettingObservation => ({
  setting,
  status: "observed",
  elapsedMs: 120,
  screenshot: `text-${setting}.png`,
  observation: base(extra),
});

const occlusions = (tuple: ReturnType<typeof tupleOf>) =>
  runDeterministicChecks([tuple])
    .candidates.map((entry) => entry.candidate)
    .filter((candidate) => candidate.rule === "idiom:text-occlusion");

test("a breakage new under a text setting is reported once, labelled and scoped", () => {
  const found = occlusions(
    withSettings(base(), [
      observed("spacing", { textOcclusions: [occlusion] }),
      observed("resize", { textOcclusions: [occlusion] }),
    ]),
  );
  expect(found).toHaveLength(2);
  const [spacing, resize] = found;
  expect(spacing?.explanation).toMatch(
    /^Under text spacing \(WCAG 1\.4\.12\): /,
  );
  expect(spacing?.fingerprintHint).toBe(
    "text-spacing | text-occlusion:#label:#badge",
  );
  expect(spacing?.verification.params?.textSetting).toBe("spacing");
  expect(spacing?.acceptance[0]).toMatch(
    /, under text spacing \(WCAG 1\.4\.12\)\.$/,
  );
  expect(resize?.explanation).toMatch(/^At 200% text size \(WCAG 1\.4\.4\): /);
});

test("a breakage the default settings already show is not repeated", () => {
  const found = occlusions(
    withSettings(base({ textOcclusions: [occlusion] }), [
      observed("spacing", { textOcclusions: [occlusion] }),
    ]),
  );
  expect(found).toHaveLength(1);
  expect(found[0]?.verification.params?.textSetting).toBeUndefined();
});

test("an unavailable pass reports nothing and adds no coverage", () => {
  const plain = runDeterministicChecks([tupleOf(base())]);
  const result = runDeterministicChecks([
    withSettings(base(), [
      {
        setting: "spacing",
        status: "unavailable",
        elapsedMs: 3,
        reason: "boom",
      },
    ]),
  ]);
  const rules = (entries: typeof plain.candidates) =>
    entries.map((entry) => entry.candidate.fingerprintHint);
  expect(rules(result.candidates)).toEqual(rules(plain.candidates));
  const observedOnly = runDeterministicChecks([
    withSettings(base(), [
      observed("spacing", { textOcclusions: [occlusion] }),
    ]),
  ]);
  expect(observedOnly.coverage.length).toBe(plain.coverage.length);
});

test("text settings run at the widest viewport unless configured", () => {
  const project = (capture: Record<string, unknown> = {}) =>
    projectSchema.parse({
      version: 1,
      app: { name: "App", framework: "other" },
      server: {
        build: "true",
        start: "true",
        port: 3000,
        readyUrl: "http://localhost:3000/",
        env: {},
      },
      capture,
      design: {},
      model: { provider: "anthropic", model: "unused" },
    });
  const desktop = { name: "desktop", width: 1440 };
  const mobile = { name: "mobile", width: 390 };
  const unset = project();
  expect("textSpacing" in unset.capture).toBe(false);
  expect(textSettingsFor(unset, desktop)).toEqual(["spacing", "resize"]);
  expect(textSettingsFor(unset, mobile)).toEqual([]);
  expect(textSettingsFor(unset, { ...desktop, intermediate: true })).toEqual(
    [],
  );
  const scoped = project({ textSpacing: true, textResize: ["mobile"] });
  expect(textSettingsFor(scoped, mobile)).toEqual(["spacing", "resize"]);
  expect(textSettingsFor(scoped, desktop)).toEqual(["spacing"]);
  expect(
    textSettingsFor(
      project({ textSpacing: false, textResize: false }),
      desktop,
    ),
  ).toEqual([]);
  expect(() => project({ textSpacing: ["tablet"] })).toThrow(
    /unknown project viewport \\"tablet\\"/,
  );
  expect(() => project({ textResize: "yes" })).toThrow();
});

test("observations carry text settings one level deep", () => {
  const record = observed("spacing", {});
  expect(
    observationArtifactSchema.safeParse({ ...base(), textSettings: [record] })
      .success,
  ).toBe(true);
  const nested = {
    ...record,
    observation: { ...base(), textSettings: [record] },
  };
  expect(
    observationArtifactSchema.safeParse({ ...base(), textSettings: [nested] })
      .success,
  ).toBe(false);
});
