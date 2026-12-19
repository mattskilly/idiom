import { readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
import {
  initValidateJsonContract,
  runFailureJsonContract,
} from "../src/interface/surfaces.js";
import { INTERFACE_VERSION, jsonPayload } from "../src/interface/version.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function idiom(...args: string[]) {
  const cwd = await mkdtemp(join(tmpdir(), "idiom-json-"));
  directories.push(cwd);
  let stdout = "";
  let stderr = "";
  const code = await run(["node", "idiom", ...args], {
    cwd,
    stdout: (message) => {
      stdout += message;
    },
    stderr: (message) => {
      stderr += message;
    },
  });
  return { code, stdout, stderr };
}

// Every `--json` emitter lives in the CLI or a command module, so the guard
// discovers them: a module added under src/commands/ is covered the day it
// lands.
const emitters = [
  "src/cli.ts",
  ...readdirSync(new URL("../src/commands/", import.meta.url))
    .filter((name) => name.endsWith(".ts"))
    .map((name) => `src/commands/${name}`),
].sort();

/** Modules that pretty-print into a file or template, never to stdout. */
const prettyOutsideStdout: Record<string, { count: number; reason: string }> = {
  "src/commands/design.ts": { count: 1, reason: "writes a design entry file" },
  "src/commands/init.ts": {
    count: 1,
    reason: "seeds brief references into a template",
  },
  "src/commands/learn-feedback.ts": {
    count: 1,
    reason: "writes summary.json",
  },
  "src/commands/learn-misses.ts": {
    count: 1,
    reason: "writes a fixture expectation file",
  },
  "src/commands/review.ts": {
    count: 1,
    reason: "writes baseline-comparison.json",
  },
};

describe("jsonPayload", () => {
  it("puts interfaceVersion first and keeps every key", () => {
    const parsed = JSON.parse(jsonPayload({ flow: "home", ok: true }));
    expect(Object.keys(parsed)).toEqual(["interfaceVersion", "flow", "ok"]);
    expect(parsed).toEqual({
      interfaceVersion: INTERFACE_VERSION,
      flow: "home",
      ok: true,
    });
  });
});

describe("--json emitters", () => {
  it("discovers every command module, and every allowance names one", () => {
    expect(emitters).toEqual(
      expect.arrayContaining([
        "src/commands/check-cli.ts",
        "src/commands/check-cli-changed.ts",
        "src/commands/check-cli-flow.ts",
        "src/commands/check-cli-gate.ts",
      ]),
    );
    for (const file of Object.keys(prettyOutsideStdout))
      expect(emitters, file).toContain(file);
  });

  it.each(emitters)(
    "%s pretty-prints stdout JSON only through jsonPayload",
    async (file) => {
      const source = await readFile(
        new URL(`../${file}`, import.meta.url),
        "utf8",
      );
      const pretty = source.match(/,\s*null,\s*2,?\s*\)/g) ?? [];
      expect(pretty).toHaveLength(prettyOutsideStdout[file]?.count ?? 0);
    },
  );

  it("init --validate --json carries interfaceVersion and meets its contract", async () => {
    const result = await idiom("init", "--validate", "--json");
    expect(result.code).toBe(2);
    const payload = JSON.parse(result.stdout);
    expect(payload).toMatchObject({
      interfaceVersion: INTERFACE_VERSION,
      ready: false,
    });
    expect(initValidateJsonContract.safeParse(payload).success).toBe(true);
  });

  it("check --json prints the run-failure envelope with interfaceVersion", async () => {
    const result = await idiom("check", "home", "--json");
    expect(result.code).toBe(2);
    const payload = JSON.parse(result.stdout);
    expect(payload).toMatchObject({
      interfaceVersion: INTERFACE_VERSION,
      flow: "home",
      failure: { stage: "preflight", cause: "no-project" },
    });
    expect(runFailureJsonContract.safeParse(payload).success).toBe(true);
  });
});
