import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
// @ts-expect-error The first-run helpers are plain Node ESM without declarations.
import * as lib from "../scripts/first-run-lib.mjs";
// @ts-expect-error The step runner is plain Node ESM without declarations.
import { runStep } from "../scripts/process-step.mjs";
import {
  BROWSER_INSTALL_START_LINE,
  browserInstalledLine,
} from "../src/capture/browser-install.js";

// The first-run record splits the one line into phases on marker lines: the
// product's own self-install start and end lines, and a runner preload that
// marks Idiom's process start. These pin the markers to what really prints.

const root = mkdtempSync(join(tmpdir(), "idiom-first-run-marker-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("the install markers match the lines the product prints", () => {
  expect(lib.BROWSER_INSTALL_START_LINE).toBe(BROWSER_INSTALL_START_LINE);
  for (const ms of [0, 8049, 123_456])
    expect(browserInstalledLine("1.62.1", ms)).toMatch(
      lib.BROWSER_INSTALL_END_LINE,
    );
  expect(BROWSER_INSTALL_START_LINE).not.toMatch(lib.BROWSER_INSTALL_END_LINE);
});

test("the preload marks only a process whose entry is inside the installed package", () => {
  const preload = join(root, "marker.cjs");
  writeFileSync(preload, lib.markerPreloadSource());
  const pkg = join(root, "node_modules", "@mattskilly", "idiom", "build");
  mkdirSync(pkg, { recursive: true });
  const cli = join(pkg, "cli.js");
  writeFileSync(cli, 'process.stdout.write("ok")');
  const other = join(root, "other.js");
  writeFileSync(other, 'process.stdout.write("ok")');
  const env = lib.withMarkerPreload({ PATH: process.env.PATH }, preload);
  const run = (script: string) =>
    spawnSync(process.execPath, [script], { env, encoding: "utf8" });

  const idiom = run(cli);
  expect(idiom.stdout).toBe("ok");
  expect(idiom.stderr).toBe(`${lib.IDIOM_START_LINE}\n`);
  const elsewhere = run(other);
  expect(elsewhere.stdout).toBe("ok");
  expect(elsewhere.stderr).toBe("");
});

test("runStep hands each stderr line its arrival time", async () => {
  const seen: Array<{ line: string; ms: number }> = [];
  const result = await runStep(
    "marker",
    [
      process.execPath,
      "-e",
      'console.error("one"); setTimeout(() => { console.error("two"); console.log("done"); }, 50);',
    ],
    {
      env: { PATH: process.env.PATH },
      cwd: root,
      timeoutMs: 30_000,
      quiet: true,
      onStdoutLine: (line: string) => line === "done",
      onStderrLine: (line: string, ms: number) => seen.push({ line, ms }),
    },
  );
  expect(seen.map(({ line }) => line)).toEqual(["one", "two"]);
  expect(seen[1]?.ms).toBeGreaterThanOrEqual((seen[0]?.ms ?? 0) + 40);
  expect(result.ms).toBeGreaterThanOrEqual(seen[1]?.ms ?? 0);
});
