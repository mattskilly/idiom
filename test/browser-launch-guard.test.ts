import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "..");
const allowed = new Map([
  ["src/capture/launch.ts", 1],
  ["src/capture/browser.ts", 1],
  ["src/hosted/runner.ts", 1],
]);
function bareLaunches(source: string): number {
  return [...source.matchAll(/\bchromium\s*\.\s*launch\w*\s*\(/g)].length;
}
test("default Chromium launches use launchDefaultChromium or an existing wrapped/provisioned launcher", async () => {
  const files = await readdir(join(root, "src"), {
    recursive: true,
    withFileTypes: true,
  });
  const found = new Map<string, number>();
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith(".ts")) continue;
    const path = join(file.parentPath, file.name);
    const count = bareLaunches(await readFile(path, "utf8"));
    if (count) found.set(relative(root, path), count);
  }
  for (const file of new Set([...found.keys(), ...allowed.keys()])) {
    expect(
      found.get(file) ?? 0,
      `${file}: use launchDefaultChromium for default browser launches`,
    ).toBe(allowed.get(file) ?? 0);
  }
});
test.each([
  "chromium.launch({ headless: true })",
  "chromium\n . launch ({});",
  "chromium.launchPersistentContext('/tmp')",
  "chromium.launchServer({})",
])("guard detects a new bare launch: %s", (source) => {
  expect(bareLaunches(source)).toBe(1);
});
