import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { checkWithReview } from "../src/commands/check.js";
import { initProject } from "../src/commands/init.js";
import { nightlyCommand, renderNightly } from "../src/commands/nightly.js";
import { parseFigmaUrl } from "../src/design/figma/url.js";
import { projectSchema } from "../src/schemas/project.js";
import type { DriftFact } from "../src/system/drift.js";
import {
  checkFigmaDrift,
  countOldValueUses,
  type FigmaTokenChange,
  figmaDriftQuestion,
  renderFigmaDrift,
} from "../src/system/figma-drift.js";
import { runSystemLearning } from "../src/system/learn/run.js";
import {
  driftedFigma,
  FIGMA_FILE_URL,
  recordedFigma,
} from "./figma-support.js";
import { storedTuple } from "./system-support.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const ref = () => {
  const parsed = parseFigmaUrl(FIGMA_FILE_URL);
  if (!parsed) throw new Error("url");
  return parsed;
};
const config = async (root: string) =>
  JSON.parse(await readFile(join(root, ".idiom", "project.json"), "utf8"));

/** A project that learned the fixture file at version 4711. */
async function learned() {
  const root = await mkdtemp(join(tmpdir(), "idiom-figma-token-drift-"));
  roots.push(root);
  await initProject({ project: root, yes: true, write: () => {} });
  await runSystemLearning(root, {
    yes: true,
    dependencies: { write: () => {}, figma: recordedFigma() },
    source: { figma: ref() },
  });
  return root;
}

test("learning records the Figma source; re-learning a newer version updates its tokens in place", async () => {
  const root = await learned();
  expect((await config(root)).design.sources).toEqual([
    {
      kind: "figma",
      source: "https://www.figma.com/design/AbCdEf123",
      fileKey: "AbCdEf123",
      version: "4711",
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    },
  ]);
  // The command the drift question offers.
  const relearn = await runSystemLearning(root, {
    yes: true,
    dependencies: { write: () => {}, figma: await driftedFigma() },
    source: { figma: ref(), refresh: true },
  });
  expect(relearn.draft.summary).toContain(
    "Updated token color/accent: #143c78 → #334de6",
  );
  const after = await config(root);
  projectSchema.parse(after);
  const accents = after.design.tokens.filter(
    (t: { name: string; theme?: string }) =>
      t.name === "color/accent" && t.theme === undefined,
  );
  expect(accents).toEqual([
    expect.objectContaining({
      value: "#334de6",
      source: {
        path: ".idiom/designs/figma/AbCdEf123/variables/4712.json",
        key: "Colors/color/accent",
      },
    }),
  ]);
  expect(after.design.sources).toEqual([
    expect.objectContaining({ kind: "figma", version: "4712" }),
  ]);
}, 60000);

test("nightly asks the design-system question for a changed colour and leaves the gate alone", async () => {
  const root = await learned();
  await writeFile(
    join(root, ".idiom", "flows", "home.json"),
    JSON.stringify({
      id: "home",
      title: "Home",
      intent: [],
      setup: [],
      states: [{ id: "ready", description: "Ready", url: "/", expect: {} }],
    }),
  );
  // The latest complete capture renders the old accent on both viewports.
  for (const viewport of (await config(root)).viewports)
    await storedTuple({
      project: root,
      runId: "latest",
      viewport,
      startedAt: "2026-12-01T12:00:00.000Z",
      styles: { color: "rgb(20, 60, 120)" },
    });
  const check = (async (options: { flow: string }) => {
    const runDirectory = join(root, ".idiom", "reports", `${options.flow}-1`);
    await mkdir(runDirectory, { recursive: true });
    await writeFile(join(runDirectory, "findings.json"), "[]");
    return {
      summary: {
        flow: options.flow,
        runDirectory,
        reportPath: join(runDirectory, "report.md"),
        findings: [],
        blocking: 0,
      },
      review: {
        runDirectory,
        findingsPath: join(runDirectory, "findings.json"),
      },
    };
  }) as unknown as typeof checkWithReview;
  const result = await nightlyCommand({
    project: root,
    cwd: root,
    tracker: "directory",
    dryRun: true,
    dependencies: { check, figma: await driftedFigma() },
  });
  expect(result.figmaDrift).toEqual([
    expect.objectContaining({
      status: "drifted",
      learnedVersion: "4711",
      version: "4712",
      runId: "latest",
      changes: [
        expect.objectContaining({
          change: "changed",
          name: "color/accent",
          old: "#143c78",
          new: "#334de6",
          uses: 2,
        }),
      ],
    }),
  ]);
  const rendered = renderNightly(result);
  expect(rendered).toContain(
    "design system question: Figma changed 1 token since you learned them (color/accent: #143c78 → #334de6, 2 rendered uses of the old value)",
  );
  expect(rendered).toContain(
    "update: idiom system --learn https://www.figma.com/design/AbCdEf123 --refresh-design",
  );
  expect(rendered).toContain("rendered uses counted in run latest");
  // Advisory only: no condition, nothing unchecked, nothing filed.
  expect(result.conditions).toEqual([]);
  expect(result.unchecked).toEqual([]);
  expect(result.outcomes).toEqual([]);
}, 60000);

test("the same version reports nothing and never fetches variables", async () => {
  const root = await learned();
  const calls: string[] = [];
  const checks = await checkFigmaDrift(
    root,
    projectSchema.parse(await config(root)),
    { figma: recordedFigma({}, calls) },
  );
  expect(checks).toEqual([expect.objectContaining({ status: "current" })]);
  expect(calls.some((url) => url.includes("/variables/local"))).toBe(false);
  expect(renderFigmaDrift(checks)).toEqual([]);
}, 60000);

test("no FIGMA_TOKEN or no network skips with a note and never throws", async () => {
  const root = await learned();
  const project = projectSchema.parse(await config(root));
  const calls: string[] = [];
  const noToken = await checkFigmaDrift(root, project, {
    figma: { ...recordedFigma({}, calls), env: {} },
  });
  expect(noToken).toEqual([
    expect.objectContaining({
      status: "skipped",
      note: "Figma drift not checked for https://www.figma.com/design/AbCdEf123: FIGMA_TOKEN is not set",
    }),
  ]);
  expect(calls).toEqual([]);
  expect(renderFigmaDrift(noToken)).toEqual([
    `note: ${noToken[0]?.status === "skipped" ? noToken[0].note : ""}`,
  ]);
  const offline = await checkFigmaDrift(root, project, {
    figma: {
      env: { FIGMA_TOKEN: "t" },
      fetch: (async () => {
        throw new Error("getaddrinfo ENOTFOUND");
      }) as unknown as typeof fetch,
    },
  });
  expect(offline).toEqual([
    expect.objectContaining({
      status: "skipped",
      note: expect.stringContaining("Could not reach the Figma API"),
    }),
  ]);
}, 60000);

test("uses count rendered matches of the old value, scoped by theme", () => {
  const fact = (value: string, count: number, extra: Partial<DriftFact> = {}) =>
    ({
      kind: "color",
      value,
      count,
      selectors: [],
      coordinate: "home / ready / desktop / light",
      scheme: "light",
      ...extra,
    }) as DriftFact;
  const facts = [
    fact("rgb(20, 60, 120)", 3),
    fact("rgb(20, 60, 120)", 2, {
      coordinate: "home / ready / mobile / light",
    }),
    fact("rgb(1, 2, 3)", 9),
    fact("rgb(20, 60, 120)", 4, { scheme: "dark" }),
    fact("8px", 7, { kind: "radius" }),
  ];
  expect(countOldValueUses({ kind: "color", old: "#143c78" }, facts)).toBe(9);
  expect(
    countOldValueUses({ kind: "color", old: "#143c78", theme: "dark" }, facts),
  ).toBe(4);
  expect(countOldValueUses({ kind: "radius", old: "8px" }, facts)).toBe(7);
  expect(countOldValueUses({ kind: "other", old: "20px" }, facts)).toBe(
    undefined,
  );
});

test("the question names changed, new and removed tokens, themes, and caps at six", () => {
  const changed = (name: string, extra: Partial<FigmaTokenChange> = {}) =>
    ({
      change: "changed",
      name,
      key: name,
      kind: "color",
      old: "#3355ff",
      new: "#2f4fe0",
      ...extra,
    }) as FigmaTokenChange;
  expect(
    figmaDriftQuestion([
      changed("brand", { uses: 5 }),
      changed("radius-md", {
        kind: "radius",
        old: "8px",
        new: "10px",
        theme: "dark",
      }),
      {
        change: "added",
        name: "space-7",
        key: "space-7",
        kind: "spacing",
        new: "28px",
      },
      {
        change: "removed",
        name: "old",
        key: "old",
        kind: "color",
        old: "#000000",
      },
    ]),
  ).toBe(
    "Figma changed 4 tokens since you learned them (brand: #3355ff → #2f4fe0, 5 rendered uses of the old value; radius-md (dark): 8px → 10px; new: space-7 = 28px; removed: old)",
  );
  expect(
    figmaDriftQuestion(Array.from({ length: 8 }, (_, i) => changed(`t${i}`))),
  ).toMatch(/; t5: #3355ff → #2f4fe0; …and 2 more\)$/);
});
