import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  parseBunLock,
  renderShrinkwrap,
  shrinkwrapFromBunLock,
} from "../scripts/shrinkwrap.mjs";

const root = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");

type Entry = {
  name?: string;
  version: string;
  resolved: string;
  integrity: string;
  optional?: boolean;
  peer?: boolean;
  os?: string[];
  peerDependenciesMeta?: Record<string, { optional: boolean }>;
};

test("bun.lock converts to the npm lockfile of the runtime closure", () => {
  const lock = `{
  "lockfileVersion": 1,
  "workspaces": { "": { "name": "x", }, },
  "packages": {
    "@s/a": ["@s/a@1.0.0", "", { "dependencies": { "b": "^2", "gone": "^1" , }, "optionalDependencies": { "native": "1", "absent": "1" }, "peerDependencies": { "p": "*", "q": "*" }, "optionalPeers": ["q"] }, "sha512-a"],
    "b": ["b@2.0.0", "", { "dependencies": { "c": "^1" } }, "sha512-b"],
    "c": ["c@1.0.0", "", {}, "sha512-c"],
    "gone": ["gone@1.0.0", "", {}, "sha512-gone"],
    "b/c": ["c@1.5.0", "", {}, "sha512-c15"],
    "native": ["native@1.0.0", "", { "os": "darwin", "cpu": ["arm64"] }, "sha512-n"],
    "p": ["p@3.0.0", "", {}, "sha512-p"],
    "q": ["q@1.0.0", "", {}, "sha512-q"],
    "alias": ["@s/real@4.0.0", "https://example.test/r", {}, "sha512-r"],
    "dev": ["dev@1.0.0", "", {}, "sha512-d"],
    "text": ["text@1.0.0", "", { "bin": { "t": "a,}b" } }, "sha512-t"],
  },
}`;
  const shrinkwrap = shrinkwrapFromBunLock(lock, {
    name: "x",
    version: "9.0.0",
    dependencies: { "@s/a": "1.0.0", alias: "npm:@s/real@4.0.0", text: "1" },
    devDependencies: { dev: "1.0.0" },
    peerDependencies: { q: "^1" },
    peerDependenciesMeta: { q: { optional: true } },
  });
  const packages = shrinkwrap.packages as Record<string, Entry>;
  // The root carries its optional peer as npm writes it; the peer itself
  // and dev dependencies stay out of the runtime closure.
  expect(packages[""]).toMatchObject({
    name: "x",
    version: "9.0.0",
    peerDependencies: { q: "^1" },
    peerDependenciesMeta: { q: { optional: true } },
  });
  expect(Object.keys(packages).sort()).toEqual(
    [
      "",
      "node_modules/@s/a",
      "node_modules/alias",
      "node_modules/b",
      "node_modules/b/node_modules/c",
      "node_modules/gone",
      "node_modules/native",
      "node_modules/p",
      "node_modules/text",
    ].sort(),
  );
  expect(packages["node_modules/@s/a"]).toMatchObject({
    version: "1.0.0",
    resolved: "https://registry.npmjs.org/@s/a/-/a-1.0.0.tgz",
    integrity: "sha512-a",
    peerDependenciesMeta: { q: { optional: true } },
  });
  expect(packages["node_modules/b/node_modules/c"]?.version).toBe("1.5.0");
  expect(packages["node_modules/native"]).toMatchObject({
    os: ["darwin"],
    optional: true,
  });
  expect(packages["node_modules/p"]?.peer).toBe(true);
  expect(packages["node_modules/alias"]).toMatchObject({
    name: "@s/real",
    resolved: "https://example.test/r/@s/real/-/real-4.0.0.tgz",
  });
  // A comma inside a string survives the trailing-comma strip.
  expect(parseBunLock(lock).packages.text?.[2].bin.t).toBe("a,}b");
});

test("the committed npm-shrinkwrap.json is current (run bun run shrinkwrap)", () => {
  const expected = renderShrinkwrap(
    shrinkwrapFromBunLock(read("bun.lock"), JSON.parse(read("package.json"))),
  );
  expect(read("npm-shrinkwrap.json")).toBe(expected);
});

test("every runtime dependency ships at the version the tests ran on", () => {
  const lock = parseBunLock(read("bun.lock"));
  const packageJson = JSON.parse(read("package.json"));
  const shrinkwrap = JSON.parse(read("npm-shrinkwrap.json"));
  for (const [name, range] of Object.entries<string>(
    packageJson.dependencies,
  )) {
    const tested = String(lock.packages[name]?.[0]).split("@").pop();
    expect(shrinkwrap.packages[`node_modules/${name}`].version, name).toBe(
      tested,
    );
    // Exact pins too: Bun, pnpm, Yarn and local tarballs ignore shrinkwrap.
    expect(range.replace(/^npm:.*@/, ""), name).toBe(tested);
  }
  // The 0.26.0 drift: npm resolved smol-toml 1.9 against a 1.8 lockfile.
  expect(packageJson.dependencies).toHaveProperty("smol-toml");
});
