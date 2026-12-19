// `idiom init --from-playwright` with a fixed discovery: what it prints and
// when it writes. The real test run is covered by playwright-flow-discovery.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { initFromPlaywright } from "../src/commands/init-playwright.js";
import type { InitConfirmationRequest } from "../src/confirmation.js";
import type { Discovery } from "../src/playwright/reporter.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "idiom-init-pw-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const discovery: Discovery = {
  version: 1,
  configDir: "/app",
  projects: [""],
  checkpoints: [
    {
      kind: "step",
      title: "profile",
      site: { file: "/app/tests/account.spec.ts", line: 10 },
      occurrence: 0,
      url: "http://127.0.0.1:3000/home",
      viewport: { width: 1440, height: 900 },
      project: "",
      baseURL: "http://127.0.0.1:3000",
      storageState: false,
      stepPath: ["profile"],
      file: "tests/account.spec.ts",
      line: 10,
      testTitle: "account",
      needsActions: true,
    },
  ],
  skipped: [],
  failures: [],
};
const discover = async () => discovery;

async function scaffold() {
  await initProject({ project: root, yes: true, write: () => undefined });
  return readdir(join(root, ".idiom", "flows"));
}

async function propose(
  options: Partial<Parameters<typeof initFromPlaywright>[0]> = {},
) {
  const lines: string[] = [];
  const result = await initFromPlaywright({
    project: root,
    write: (line) => lines.push(line),
    discover,
    ...options,
  });
  return { result, output: lines.join("\n") };
}

test("prints the diff and writes nothing without confirmation", async () => {
  const before = await scaffold();
  const { output, result } = await propose();
  expect(output).toContain("+++ b/.idiom/flows/account.json");
  expect(output).toContain('"playwright": "tests/account.spec.ts:10"');
  expect(output).toContain("Nothing written; rerun with --yes to apply.");
  expect(result.written).toEqual([]);
  expect(await readdir(join(root, ".idiom", "flows"))).toEqual(before);

  const asked: InitConfirmationRequest[] = [];
  const declined = await propose({
    confirm: async (request) => {
      asked.push(request);
      return false;
    },
  });
  expect(asked.map((request) => request.kind)).toEqual([
    "apply-playwright-flows",
  ]);
  expect(asked[0]?.prompt).toBe("Write 1 flow file? [y/N] ");
  expect(declined.output).toContain("Nothing written.");
  expect(await readdir(join(root, ".idiom", "flows"))).toEqual(before);
});

test("writes once confirmed, or with --yes without asking", async () => {
  await scaffold();
  const confirmed = await propose({ confirm: async () => true });
  expect(confirmed.result.written).toEqual([".idiom/flows/account.json"]);
  expect(confirmed.output).toContain("next: idiom check account");
  const written = JSON.parse(
    await readFile(join(root, ".idiom", "flows", "account.json"), "utf8"),
  );
  expect(written.states[0]).toMatchObject({
    id: "profile",
    url: "/home",
    source: { playwright: "tests/account.spec.ts:10" },
  });
  // Rerun over the written file: nothing to change.
  const again = await propose({ yes: true });
  expect(again.output).toContain(
    "Flows are up to date with your Playwright tests.",
  );

  await rm(join(root, ".idiom", "flows", "account.json"));
  const yes = await propose({
    yes: true,
    confirm: async () => {
      throw new Error("--yes must not ask");
    },
  });
  expect(yes.result.written).toEqual([".idiom/flows/account.json"]);
});

test("an uninitialized project is told to run idiom init first", async () => {
  await expect(propose()).rejects.toThrow(/run idiom init first/);
});

test("--from-playwright refuses other init modes", async () => {
  const stderr: string[] = [];
  const code = await run(
    ["node", "idiom", "init", "--from-playwright", "--flows"],
    { cwd: root, stdout: () => undefined, stderr: (line) => stderr.push(line) },
  );
  expect(code).not.toBe(0);
  expect(stderr.join("")).toContain(
    "--from-playwright cannot be combined with --flows",
  );
});
