import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect, test } from "vitest";
import { designDriftCheck } from "../src/checks/design-drift.js";
import { observePage } from "../src/checks/observe.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type { ObservationArtifactV2 } from "../src/checks/types.js";
import { boardComponents } from "../src/design/components.js";
import { componentLabel } from "../src/design/markers.js";
import { resolveDesignSource } from "../src/design/source.js";
import { createQuickConfiguration } from "../src/quick/config.js";
import { captureLiteralPages, writeReviewReports } from "../src/quick/run.js";
import { loadCaptureRun } from "../src/review/artifacts.js";
import type { AppComponents } from "../src/schemas/design.js";

const fixtures = join(import.meta.dirname, "fixtures/design-markers");
const appComponents: AppComponents = {
  "Kit.Button": {
    attribute: "data-slot=button",
    variant: "data-variant",
    size: "data-size",
  },
  Badge: { classPrefix: "badge-", variant: "data-variant" },
};

test("a board's component markers reach the check, the evidence and the reports", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-markers-"));
  const app = await resolveDesignSource(join(fixtures, "app.html"), directory);
  try {
    const configuration = createQuickConfiguration([app.url], {
      design: join(fixtures, "board.html"),
      colorSchemes: ["light"],
      viewports: ["desktop"],
    });
    configuration.project.design.appComponents = appComponents;
    const capture = await captureLiteralPages({
      directory,
      finalDirectory: join(directory, "run"),
      configuration,
      checks: checksConfigFrom(),
      startedAt: new Date(),
      label: "test",
    });
    const loaded = await loadCaptureRun({
      runDirectory: capture.runDirectory,
      expectedFlow: configuration.flow.id,
    });
    const [tuple] = loaded.tuples;
    const design = tuple?.design;
    if (!tuple || design?.observations?.version !== 2)
      throw new Error("no design evidence");
    expect(design.unavailable).toBeUndefined();

    // Replaced, replaced by a wrapper filled later, and kept in place.
    const tagged = design.observations.elements.filter(
      (element) => element.attributes["data-idiom-component"],
    );
    expect(tagged.map((element) => element.tag)).toEqual([
      "button",
      "button",
      "x-import",
    ]);
    expect(
      boardComponents(design.observations).map((component) =>
        componentLabel(component),
      ),
    ).toEqual(["Button neutral icon-sm", "Button primary md", "Badge info"]);
    // Tagged in the served source, so before the board's own script.
    expect(
      await readFile(
        join(capture.runDirectory, design.descriptor.artifacts.dom ?? ""),
        "utf8",
      ),
    ).toContain('data-tagged="true"');
    const note =
      "component marker Link (line 14) was not found on a rendered element";
    expect(design.descriptor.notes).toEqual([note]);

    const judge = (components: AppComponents | undefined) => {
      const { candidates, coverage } = designDriftCheck.run({
        tuple,
        narrowViewport: false,
        config: { ...checksConfigFrom(), appComponents: components },
      });
      return {
        reason: coverage.reason,
        findings: candidates
          .filter(({ designDrift }) => designDrift?.property === "component")
          .map(({ severity, explanation }) => [severity, explanation]),
      };
    };
    expect(judge(appComponents)).toEqual({
      reason: note,
      findings: [
        [
          "major",
          "component: board: Button neutral icon-sm; build: no Button. Match: role-name.",
        ],
        [
          "minor",
          "component: board: Button primary md; build: Button secondary MD. Match: role-name.",
        ],
      ],
    });
    expect(judge(undefined)).toEqual({
      reason: `${note}; board components not compared (no design.appComponents entry): Button neutral icon-sm, Button primary md, Badge info`,
      findings: [],
    });
    // An entry added after the capture cannot be judged from it.
    const late = judge({ Button: { selector: "button" } });
    expect(late.findings).toEqual([]);
    expect(late.reason).toContain("recapture");

    const reports = await writeReviewReports(capture.runDirectory, {
      flow: configuration.flow.id,
      commit: "test",
      outcome: { kind: "deterministic-only" },
      tuples: loaded.tuples,
      findings: [],
      coverage: [],
      captureCoverage: [],
      suppressed: [],
    });
    for (const path of [reports.htmlReportPath, reports.reportPath]) {
      const report = await readFile(path, "utf8");
      expect(report).toContain(
        "Board components: Button neutral icon-sm, Button primary md, Badge info",
      );
      expect(report).toContain("Design note: component marker Link");
    }
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 60000);

test("app marks are read from the element, a wrapper or its only child", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<main>
      <h2 data-kit-title>Attribute</h2>
      <div class="x btn-ghost" data-kind="ghost"><button>Class above</button></div>
      <div id="below"><a class="kit" href="#">Selector below</a></div>
      <section><p>Plain</p><p>Text</p></section></main>`);
    const observe = async (components: AppComponents) =>
      (await observePage(page, { status: "not-configured" }, undefined, [], {
        designComparison: true,
        appComponents: components,
      })) as ObservationArtifactV2;
    const observed = await observe({
      Title: { attribute: "data-kit-title" },
      Button: { classPrefix: "btn-", variant: "data-kind", size: "data-size" },
      Link: { selector: "a.kit" },
    });
    expect(observed.componentSignatures).toEqual(["Title", "Button", "Link"]);
    const marks = (
      match: (element: (typeof observed.elements)[0]) => boolean,
    ) => observed.elements.find(match)?.components;
    expect(marks((e) => e.tag === "h2")).toEqual([{ name: "Title" }]);
    expect(marks((e) => e.tag === "button")).toEqual([
      { name: "Button", variant: "ghost" },
    ]);
    expect(marks((e) => e.selector === "#below")).toEqual([{ name: "Link" }]);
    expect(marks((e) => e.tag === "section")).toBeUndefined();
    await expect(observe({ Tab: { selector: "a[" } })).rejects.toThrow(
      "design.appComponents.Tab.selector",
    );
  } finally {
    await browser.close();
  }
}, 30000);
