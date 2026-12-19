import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { expect, test } from "vitest";
import { sweepFocusVisible } from "../src/capture/focus.js";
import { focusObscuredCheck } from "../src/checks/focus-obscured.js";
import { keyboardTrapCheck } from "../src/checks/keyboard-trap.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import { evidenceTuple } from "./blank-media-support.js";
// @ts-expect-error Fixture server is authored Node ESM.
import { fieldAppServer, ROUTES } from "./fixtures/field-app/server.mjs";
import {
  type FixtureServer,
  spawnFixtureServer,
} from "./support/fixture-server.js";

const root = join(import.meta.dirname, "fixtures");
const record = join(
  import.meta.dirname,
  "../docs/field-test/focus-keyboard.json",
);
const config = checksConfigFrom();
type Entry = {
  source: string;
  route: string;
  width: number;
  height: number;
  capture: string;
  stops: number;
  /** Focus sweep with both rules off, then on, in milliseconds. */
  sweepMs: { off: number; on: number };
  candidates: Array<{ rule: string; selector: string; explanation: string }>;
  reviewed: string;
};
/** Reviewed true positives the sweep may produce; none so far. */
const reviewedTruePositives: Array<{
  source: string;
  route: string;
  rule: string;
  selector: string;
  reason: string;
}> = [];
const reviewedReason = (
  entry: Pick<Entry, "source" | "route">,
  candidate: { rule: string; selector: string },
) =>
  reviewedTruePositives.find(
    (reviewed) =>
      reviewed.source === entry.source &&
      reviewed.route === entry.route &&
      reviewed.rule === candidate.rule &&
      reviewed.selector === candidate.selector,
  )?.reason;

async function freePort() {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("port");
  await new Promise<void>((r) => server.close(() => r()));
  return address.port;
}
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
};

// Opt-in record update (IDIOM_UPDATE_FOCUS_KEYBOARD_SWEEP=1) keeps ordinary
// runs read-only. Light only: the colour scheme does not move focus geometry.
test("keyboard-trap and focus-obscured precision sweep over the gate and field apps", {
  timeout: 600000,
}, async () => {
  let browser: Browser | undefined;
  let gate: FixtureServer | undefined;
  let field: { url: string; close(): Promise<void> } | undefined;
  const entries: Entry[] = [];
  const sweep = async (
    coordinate: Pick<Entry, "width" | "height">,
    reach: (page: Page) => Promise<void>,
    rules: boolean,
  ) => {
    if (!browser) throw Error("browser");
    const page = await browser.newPage({
      viewport: { width: coordinate.width, height: coordinate.height },
      reducedMotion: "reduce",
    });
    try {
      await reach(page);
      const started = performance.now();
      const result = await sweepFocusVisible(page, {
        maxStops: 200,
        ignore: [],
        keyboardTrap: { enabled: rules, ignore: [] },
        focusObscured: { enabled: rules, ignore: [] },
      });
      return { result, ms: performance.now() - started };
    } finally {
      await page.close();
    }
  };
  const inspect = async (
    coordinate: Pick<Entry, "source" | "route" | "width" | "height">,
    reach: (page: Page) => Promise<void>,
  ) => {
    try {
      const off = await sweep(coordinate, reach, false);
      const on = await sweep(coordinate, reach, true);
      const tuple = evidenceTuple();
      const observations = tuple.observations;
      if (observations === undefined || observations.version !== 2)
        throw Error("missing V2");
      tuple.observations = {
        ...observations,
        keyboardTrap: on.result.keyboardTrap,
        focusObscured: on.result.focusObscured,
      };
      const candidates = [keyboardTrapCheck, focusObscuredCheck]
        .flatMap(
          (check) =>
            check.run({ tuple, config, tuples: [tuple], narrowViewport: false })
              .candidates,
        )
        .map((c) => ({
          rule: c.rule,
          selector: c.selectorHint ?? "",
          explanation: c.explanation,
        }));
      const entry: Entry = {
        ...coordinate,
        capture:
          on.result.keyboardTrap?.status === "ran" &&
          on.result.focusObscured?.status === "ran"
            ? "ok"
            : `partial: ${on.result.focusVisible.status === "partial" ? on.result.focusVisible.reason : "trap test incomplete"}`,
        stops: on.result.focusVisible.records.length,
        sweepMs: { off: Math.round(off.ms), on: Math.round(on.ms) },
        candidates,
        reviewed: "no false positives",
      };
      const reasons = candidates.map((c) => reviewedReason(entry, c));
      if (candidates.length > 0)
        entry.reviewed = reasons.every((r) => r !== undefined)
          ? `true positive: ${[...new Set(reasons)].join("; ")}`
          : "review required";
      entries.push(entry);
    } catch (error) {
      entries.push({
        ...coordinate,
        capture: error instanceof Error ? error.message : String(error),
        stops: 0,
        sweepMs: { off: 0, on: 0 },
        candidates: [],
        reviewed: "capture failure is not a precision pass",
      });
    }
  };
  try {
    browser = await chromium.launch();
    const port = await freePort();
    const gateUrl = `http://127.0.0.1:${port}`;
    gate = await spawnFixtureServer(join(root, "gate-app/server.mjs"), {
      env: { PORT: String(port) },
      readyUrl: `${gateUrl}/ready`,
    });
    const gateFlow = JSON.parse(
      await readFile(join(root, "gate-app/.idiom/flows/app.json"), "utf8"),
    );
    const gateProject = JSON.parse(
      await readFile(join(root, "gate-app/.idiom/project.json"), "utf8"),
    );
    for (const state of gateFlow.states)
      for (const viewport of gateProject.viewports)
        await inspect(
          {
            source: "gate-app",
            route: state.url,
            width: viewport.width,
            height: viewport.height,
          },
          async (page) => {
            await page.goto(`${gateUrl}${state.url}`, { waitUntil: "load" });
            await page.waitForTimeout(100);
          },
        );
    field = await fieldAppServer();
    const fieldUrl = field?.url;
    if (!fieldUrl) throw Error("field server");
    for (const route of ROUTES as string[])
      for (const viewport of gateProject.viewports)
        await inspect(
          {
            source: "field-app",
            route,
            width: viewport.width,
            height: viewport.height,
          },
          async (page) => {
            await page.goto(`${fieldUrl}${route}`, { waitUntil: "load" });
            await page.waitForTimeout(200);
          },
        );
  } finally {
    await field?.close();
    await gate?.stop();
    await browser?.close();
    if (process.env.IDIOM_UPDATE_FOCUS_KEYBOARD_SWEEP === "1") {
      const ok = entries.filter((e) => e.capture === "ok");
      await writeFile(
        record,
        `${JSON.stringify(
          {
            description:
              "Fresh loads of every gate-app state and field-app route at the gate project's viewports (light only: the colour scheme does not move focus geometry), each swept twice by the real keyboard focus sweep: once with keyboard-trap and focus-obscured off, once on, then the two checks.",
            review: {
              captures: entries.length,
              captureFailures: entries.length - ok.length,
              candidates: entries.reduce(
                (sum, e) => sum + e.candidates.length,
                0,
              ),
              truePositives: entries.filter((e) =>
                e.reviewed.startsWith("true positive:"),
              ).length,
              medianStops: median(ok.map((e) => e.stops)),
              medianSweepMsOff: median(ok.map((e) => e.sweepMs.off)),
              medianSweepMsOn: median(ok.map((e) => e.sweepMs.on)),
              medianAddedMsPerState: median(
                ok.map((e) => e.sweepMs.on - e.sweepMs.off),
              ),
            },
            entries,
          },
          null,
          2,
        )}\n`,
      );
    }
  }
  expect(entries.filter((e) => e.capture !== "ok")).toEqual([]);
  expect(
    entries.flatMap((e) =>
      e.candidates
        .filter((c) => reviewedReason(e, c) === undefined)
        .map((c) => `${e.source} ${e.route} ${e.width}: ${c.explanation}`),
    ),
  ).toEqual([]);
});
