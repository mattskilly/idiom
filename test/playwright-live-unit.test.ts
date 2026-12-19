import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  failsAt,
  isPreExisting,
  type LiveBaselineEntry,
  liveBaselinePath,
  readLiveBaseline,
  recordLiveBaseline,
} from "../src/playwright/baseline.js";
import { unjudgedStatesLine } from "../src/review/report.js";
import type { Project } from "../src/schemas/project.js";

// The live baseline reads only `baselines.directory` from the project.
const project = {} as Project;

const entry = (fingerprint: string, aliases: string[] = []) =>
  ({
    fingerprint,
    aliases,
    rule: "axe:color-contrast",
    selector: "#faint",
    severity: "major",
  }) satisfies LiveBaselineEntry;

test("a live baseline is per scheme, matched by fingerprint or alias", async () => {
  const root = await mkdtemp(join(tmpdir(), "idiom-live-unit-"));
  try {
    await recordLiveBaseline(root, project, "home", "light", [
      entry("a", ["old-a"]),
    ]);
    await recordLiveBaseline(root, project, "home", "dark", [entry("b")]);
    const baseline = await readLiveBaseline(root, project, "home");
    expect(baseline?.schemes.light).toEqual([entry("a", ["old-a"])]);
    expect(isPreExisting(baseline, "light", ["a"])).toBe(true);
    expect(isPreExisting(baseline, "light", ["new", "old-a"])).toBe(true);
    expect(isPreExisting(baseline, "light", ["b"])).toBe(false);
    expect(isPreExisting(baseline, "dark", ["b"])).toBe(true);
    expect(isPreExisting(undefined, "light", ["a"])).toBe(false);
    // Recording a scheme again replaces only that scheme.
    await recordLiveBaseline(root, project, "home", "light", []);
    expect(await readLiveBaseline(root, project, "home")).toMatchObject({
      schemes: { light: [], dark: [entry("b")] },
    });
    expect(
      JSON.parse(
        await readFile(liveBaselinePath(root, project, "home"), "utf8"),
      ).version,
    ).toBe(1);
    expect(() => liveBaselinePath(root, project, "../x")).toThrow(
      /invalid live state/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("failOn admits its own severity and anything more severe", () => {
  expect(failsAt("blocker", "major")).toBe(true);
  expect(failsAt("major", "major")).toBe(true);
  expect(failsAt("minor", "major")).toBe(false);
  expect(failsAt("info", "info")).toBe(true);
  expect(failsAt("major", "blocker")).toBe(false);
});

test("the coverage line names unjudged states in singular and plural", () => {
  expect(unjudgedStatesLine(["home"])).toBe(
    "Coverage: 1 state was not judged because its worker stopped first: home.",
  );
  expect(unjudgedStatesLine(["home", "settings (dark)"])).toBe(
    "Coverage: 2 states were not judged because their workers stopped first: home, settings (dark).",
  );
});
