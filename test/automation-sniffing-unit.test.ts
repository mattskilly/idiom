import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  executableScriptType,
  scanScriptSource,
} from "../src/capture/automation-reads.js";
import {
  automationSniffingCheck,
  scriptKey,
} from "../src/checks/automation-sniffing.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type {
  AutomationReadObservation,
  CheckTuple,
  GeometryScan,
} from "../src/checks/types.js";
import { checksConfigSchema } from "../src/schemas/project.js";

test("the source scan finds the first headless token and Idiom global, with 1-based positions and counts", () => {
  const source = [
    "const a = 1;",
    "if (/HeadlessChrome/.test(navigator.userAgent)) hide();",
    "  window.__idiomSurface && x(); // headlesschrome",
    "window.__idiomProbe;",
  ].join("\n");
  expect(scanScriptSource(source)).toEqual([
    { marker: "headless-user-agent", line: 2, column: 6, count: 2 },
    {
      marker: "idiom-global",
      line: 3,
      column: 10,
      name: "__idiomSurface",
      count: 2,
    },
  ]);
  expect(scanScriptSource("const ok = navigator.userAgent;")).toEqual([]);
  // A token assembled at run time is out of reach, by design.
  expect(scanScriptSource('"Headless" + "Chrome"')).toEqual([]);
});

test("only executable script types are scanned inline", () => {
  for (const type of [
    "",
    "module",
    "text/javascript",
    " Application/JavaScript ",
  ])
    expect(executableScriptType(type)).toBe(true);
  for (const type of ["application/json", "application/ld+json", "importmap"])
    expect(executableScriptType(type)).toBe(false);
});

test("script keys are origin-relative and survive a rebuilt bundle name", () => {
  const page = "http://localhost:3000/pricing";
  expect(
    scriptKey({ url: "http://localhost:3000/assets/app-3f9a2b1c.js" }, page),
  ).toBe("/assets/app-*.js");
  expect(
    scriptKey({ url: "http://localhost:3000/assets/app-0d1e2f3a4b.js" }, page),
  ).toBe("/assets/app-*.js");
  expect(
    scriptKey({ url: "https://cdn.example.com/bot/v2.js?key=1" }, page),
  ).toBe("https://cdn.example.com/bot/v2.js");
  expect(
    scriptKey({ url: "http://localhost:3000/pricing", inline: true }, page),
  ).toBe("/pricing (inline script)");
});

function tuple(
  automationReads: GeometryScan<AutomationReadObservation> | undefined,
): CheckTuple {
  return {
    flow: "site",
    state: "page",
    viewport: "desktop",
    width: 800,
    height: 600,
    metadataPath: "page/metadata.json",
    artifactPaths: [],
    commit: "fixture",
    createdAt: "2026-11-30T00:00:00.000Z",
    documentUrl: "http://localhost:3000/pricing",
    observations: {
      version: 2,
      elements: [],
      ...(automationReads === undefined ? {} : { automationReads }),
    } as unknown as CheckTuple["observations"],
    axe: { violations: [] },
    console: [],
    mismatches: [],
  };
}

const config = (enabled = true) =>
  checksConfigFrom(
    checksConfigSchema.parse({ automationSniffing: { enabled } }),
  );

test("one major candidate per marker and script, located, with a stable fingerprint", () => {
  const result = automationSniffingCheck.run({
    tuple: tuple({
      status: "ran",
      records: [
        {
          marker: "webdriver",
          url: "http://localhost:3000/assets/app-3f9a2b1c.js",
          line: 14,
          column: 7,
          count: 3,
        },
        {
          marker: "idiom-global",
          url: "https://cdn.example.com/bot.js",
          line: 31,
          column: 2,
          name: "__idiomSurface",
          count: 1,
        },
      ],
    }),
    tuples: [],
    config: config(),
  } as never);
  expect(result.coverage.status).toBe("ran");
  expect(
    result.candidates.map((c) => [
      c.severity,
      c.rule,
      c.selectorHint,
      c.fingerprintHint,
    ]),
  ).toEqual([
    [
      "major",
      "idiom:automation-sniffing",
      "webdriver | /assets/app-*.js",
      "automation-sniffing:webdriver:/assets/app-*.js",
    ],
    [
      "major",
      "idiom:automation-sniffing",
      "idiom-global | https://cdn.example.com/bot.js",
      "automation-sniffing:idiom-global:https://cdn.example.com/bot.js",
    ],
  ]);
  expect(result.candidates[0]?.explanation).toMatch(
    /^\/assets\/app-\*\.js:14:7 reads navigator\.webdriver \(3 reads during capture\)/,
  );
  expect(result.candidates[1]?.explanation).toContain("__idiomSurface");
});

test("disabled is skipped, an older capture is unavailable, a partial scan says so", () => {
  expect(
    automationSniffingCheck.run({
      tuple: tuple({ status: "ran", records: [] }),
      tuples: [],
      config: config(false),
    } as never).coverage.status,
  ).toBe("skipped");
  expect(
    automationSniffingCheck.run({
      tuple: tuple(undefined),
      tuples: [],
      config: config(),
    } as never).coverage,
  ).toMatchObject({
    status: "unavailable",
    reason: expect.stringMatching(/recapture/),
  });
  expect(
    automationSniffingCheck.run({
      tuple: tuple({
        status: "partial",
        reason: "script scan did not finish in time",
        records: [],
      }),
      tuples: [],
      config: config(),
    } as never).coverage.status,
  ).toBe("unavailable");
});

async function sources(directory: string): Promise<string[]> {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

test("every global Idiom injects into a page starts __idiom and a capital, so the scan names it", async () => {
  const root = join(import.meta.dirname, "..", "src");
  const files = [
    ...(await sources(join(root, "capture"))),
    ...(await sources(join(root, "checks"))),
  ];
  const names = new Set<string>();
  for (const file of files)
    for (const match of (await readFile(file, "utf8")).matchAll(
      /\b__idiom\w+/g,
    ))
      names.add(match[0]);
  expect(names.size).toBeGreaterThan(10);
  for (const name of names) expect(name).toMatch(/^__idiom[A-Z]/);
});
