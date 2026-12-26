import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  autobuildFeatures,
  autobuildUpgradeCommand,
  compareVersions,
  detectAutobuildVersion,
  TESTED_AUTOBUILD,
  testedAutobuild,
} from "../src/autobuild/version.js";

const root = "/work/app";
const installed = (version: string) =>
  JSON.stringify({ name: "@defrex/autobuild", version });
function files(map: Record<string, string>) {
  return async (path: string) => {
    const value = map[path];
    if (value === undefined) throw new Error("ENOENT");
    return value;
  };
}
const noAb = {
  environment: { PATH: "/bin" },
  platform: "linux" as const,
  executable: async () => false,
};
const withAb = {
  environment: { PATH: "/bin" },
  platform: "linux" as const,
  executable: async (path: string) => path === "/bin/ab",
};
const modules = (directory: string) =>
  join(directory, "node_modules", "@defrex", "autobuild", "package.json");

test("node_modules wins, here or in an ancestor", async () => {
  const run = vi.fn(async () => "autobuild 9.9.9");
  expect(
    await detectAutobuildVersion(root, {
      ...withAb,
      run,
      read: files({
        [modules(root)]: installed("1.11.1"),
        [join(root, "package.json")]: JSON.stringify({
          devDependencies: { "@defrex/autobuild": "1.0.1" },
        }),
      }),
    }),
  ).toEqual({ version: "1.11.1", source: "node_modules" });
  expect(
    await detectAutobuildVersion(root, {
      ...withAb,
      run,
      read: files({ [modules("/work")]: installed("1.0.1") }),
    }),
  ).toEqual({ version: "1.0.1", source: "node_modules" });
  expect(run).not.toHaveBeenCalled();
});

test("package.json takes an exact, caret or tilde version only", async () => {
  const read = (range: string, field = "devDependencies") =>
    files({
      [join(root, "package.json")]: JSON.stringify({
        [field]: { "@defrex/autobuild": range },
      }),
    });
  for (const [range, version] of [
    ["1.11.1", "1.11.1"],
    ["^1.8.0", "1.8.0"],
    ["~1.1.0", "1.1.0"],
  ] as const)
    expect(
      await detectAutobuildVersion(root, { ...noAb, read: read(range) }),
    ).toEqual({ version, source: "package.json" });
  expect(
    await detectAutobuildVersion(root, {
      ...noAb,
      read: read("1.10.0", "dependencies"),
    }),
  ).toEqual({ version: "1.10.0", source: "package.json" });
  for (const range of [">=1.0.0", "latest", "1.x", "workspace:*"])
    expect(
      await detectAutobuildVersion(root, { ...noAb, read: read(range) }),
    ).toBeUndefined();
});

test("ab --version runs only when ab is on PATH, and failures are unknown", async () => {
  const read = files({});
  const run = vi.fn(async () => "autobuild 1.0.1\nplugin API 1.8.0\n");
  expect(await detectAutobuildVersion(root, { ...noAb, read, run })).toBe(
    undefined,
  );
  expect(run).not.toHaveBeenCalled();
  expect(await detectAutobuildVersion(root, { ...withAb, read, run })).toEqual({
    version: "1.0.1",
    source: "ab",
  });
  const timeout = async () => {
    throw Object.assign(new Error("timed out"), { killed: true });
  };
  expect(
    await detectAutobuildVersion(root, { ...withAb, read, run: timeout }),
  ).toBeUndefined();
  expect(
    await detectAutobuildVersion(root, {
      ...withAb,
      read,
      run: async () => "no version here",
    }),
  ).toBeUndefined();
});

test.each([
  ["ab 2.1.1\n", "2.1.1"],
  ["autobuild 1.11.1\nplugin API 1.11.0\n", "1.11.1"],
])("both majors are found from every source: %j", async (output, version) => {
  expect(
    await detectAutobuildVersion(root, {
      ...withAb,
      read: files({}),
      run: async () => output,
    }),
  ).toEqual({ version, source: "ab" });
  expect(
    await detectAutobuildVersion(root, {
      ...noAb,
      read: files({ [modules(root)]: installed(version) }),
    }),
  ).toEqual({ version, source: "node_modules" });
  expect(
    await detectAutobuildVersion(root, {
      ...noAb,
      read: files({
        [join(root, "package.json")]: JSON.stringify({
          devDependencies: { "@defrex/autobuild": version },
        }),
      }),
    }),
  ).toEqual({ version, source: "package.json" });
});

test("the suite never reads the host's Autobuild version", async () => {
  // Pinned by test/support/autobuild-version-global.ts.
  const bare = await mkdtemp(join(tmpdir(), "idiom-autobuild-version-"));
  try {
    expect(await detectAutobuildVersion(bare)).toEqual({
      version: "1.11.1",
      source: "ab",
    });
  } finally {
    await rm(bare, { recursive: true, force: true });
  }
});

test("feature thresholds", () => {
  const off = {
    known: false,
    mergeRules: false,
    stages: false,
    mergePaths: false,
    contextDir: false,
    schema2: false,
  };
  expect(autobuildFeatures(undefined)).toEqual(off);
  expect(autobuildFeatures("not a version")).toEqual(off);
  expect(autobuildFeatures("1.0.1")).toEqual({ ...off, known: true });
  const v11 = {
    known: true,
    mergeRules: true,
    stages: true,
    mergePaths: false,
    contextDir: true,
    schema2: false,
  };
  expect(autobuildFeatures("1.1.0")).toEqual(v11);
  expect(autobuildFeatures("1.7.0")).toEqual(v11);
  expect(autobuildFeatures("1.8.0")).toEqual({ ...v11, mergePaths: true });
  expect(autobuildFeatures("1.11.1")).toEqual({ ...v11, mergePaths: true });
  for (const version of ["2.0.0", "2.1.1"])
    expect(autobuildFeatures(version)).toEqual({
      ...v11,
      mergePaths: true,
      schema2: true,
    });
  // A prerelease compares as its base version.
  expect(autobuildFeatures("1.1.0-rc.1")).toEqual(v11);
  expect(compareVersions("1.11.1-beta.2", "1.11.1")).toBe(0);
  expect(compareVersions("1.9.0", "1.11.1")).toBe(-1);
  expect(compareVersions("2.0.0", "1.11.1")).toBe(1);
});

test("each major has its own newest tested release", () => {
  expect(TESTED_AUTOBUILD).toBe("2.1.1");
  expect(testedAutobuild("2.0.0")).toBe("2.1.1");
  expect(testedAutobuild("1.0.1")).toBe("1.11.1");
  expect(testedAutobuild()).toBe("1.11.1");
});

test("the upgrade command follows where the version was found", () => {
  expect(autobuildUpgradeCommand("node_modules")).toBe(
    "bun add -d --exact @defrex/autobuild@1.11.1 && bun ab upgrade --no-self-update",
  );
  expect(autobuildUpgradeCommand("package.json")).toBe(
    autobuildUpgradeCommand("node_modules"),
  );
  expect(autobuildUpgradeCommand("ab")).toBe("ab upgrade --version 1.11.1");
});
