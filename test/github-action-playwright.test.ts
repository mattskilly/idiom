import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
// @ts-expect-error The Action script runs directly in Node.
import { playwrightCli } from "../scripts/github-action/run.mjs";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function tools(layout: "hoisted" | "nested") {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "idiom-action-tools-")),
  );
  roots.push(root);
  const idiom = join(root, "node_modules/@mattskilly/idiom");
  await mkdir(idiom, { recursive: true });
  await writeFile(join(idiom, "package.json"), '{"name":"@mattskilly/idiom"}');
  const playwright =
    layout === "nested"
      ? join(idiom, "node_modules/playwright")
      : join(root, "node_modules/playwright");
  await mkdir(playwright, { recursive: true });
  await writeFile(
    join(playwright, "package.json"),
    '{"name":"playwright","exports":{"./package.json":"./package.json"}}',
  );
  return { root, cli: join(playwright, "cli.js") };
}

// 0.26.1 ships npm-shrinkwrap.json, so npm nests Idiom's dependencies.
test("finds Playwright's CLI nested under Idiom (shrinkwrapped install)", async () => {
  const { root, cli } = await tools("nested");
  expect(playwrightCli(root)).toBe(cli);
});

test("finds Playwright's CLI hoisted beside Idiom (older installs)", async () => {
  const { root, cli } = await tools("hoisted");
  expect(playwrightCli(root)).toBe(cli);
});
