import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { afterEach, expect, test } from "vitest";
import { initProject } from "../src/commands/init.js";
import { planWiring } from "../src/wiring/plan.js";
import type { WiringDependencies } from "../src/wiring/types.js";

const fixtures = join(import.meta.dirname, "fixtures", "autobuild-versions");
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

const seams: WiringDependencies = {
  git: async () => {
    throw new Error("not git");
  },
  environment: { PATH: "" },
};

/** A project on one Autobuild version, wired with every Autobuild surface. */
async function wire(version: string): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "idiom-autobuild-versions-")),
  );
  directories.push(root);
  await initProject({ project: root, yes: true, write: () => {} });
  await writeFile(
    join(root, "autobuild.toml"),
    await readFile(join(fixtures, `input-${version}.toml`), "utf8"),
  );
  await mkdir(join(root, "node_modules", "@defrex", "autobuild"), {
    recursive: true,
  });
  await writeFile(
    join(root, "node_modules", "@defrex", "autobuild", "package.json"),
    JSON.stringify({ name: "@defrex/autobuild", version }),
  );
  const projectFile = join(root, ".idiom", "project.json");
  const project = JSON.parse(await readFile(projectFile, "utf8"));
  project.agent = { uiGlobs: ["src/ui/**", "src/pages/**"] };
  await writeFile(projectFile, JSON.stringify(project));
  await writeFile(
    join(root, ".idiom", "flows", "checkout.json"),
    JSON.stringify({
      id: "checkout",
      title: "checkout",
      intent: [],
      setup: [],
      states: [{ id: "home", description: "Home", url: "/", expect: {} }],
    }),
  );
  const plan = await planWiring(
    root,
    { designReview: true, offerGate: true },
    { ...seams, interactive: true, confirm: async () => true },
    {
      selected: [
        "autobuild-gate",
        "autobuild-baseline",
        "autobuild-verifier",
        "autobuild-landing",
      ],
      nightly: false,
    },
  );
  const write = plan.writes.find((entry) => entry.path === "autobuild.toml");
  if (write?.content === undefined)
    throw new Error("autobuild.toml was not written");
  return write.content;
}

async function golden(version: string): Promise<string> {
  const wired = await wire(version);
  if (process.env.IDIOM_WRITE_GOLDEN)
    await writeFile(join(fixtures, `expected-${version}.toml`), wired);
  expect(wired).toBe(
    await readFile(join(fixtures, `expected-${version}.toml`), "utf8"),
  );
  return wired;
}

test("Autobuild 1.0.1 wiring matches its golden file", async () => {
  const wired = await golden("1.0.1");
  expect(wired).toContain("[[landing]]");
  expect(wired).not.toContain("[[merge]]");
});

test("Autobuild 1.11.1 wiring writes [[merge]] with UI paths and a gate stage", async () => {
  const wired = parse(await golden("1.11.1"));
  expect(wired.landing).toBeUndefined();
  expect(wired.merge).toEqual([
    {
      label: "design-review",
      mode: "consent",
      paths: ["src/ui/**", "src/pages/**"],
    },
  ]);
  const verify = wired.verify as Record<string, unknown>;
  expect(verify.steps).toEqual([
    "typecheck",
    ["test", "lint"],
    "idiom-check",
    "idiom",
  ]);
});

test.skipIf(process.platform === "win32")(
  "the generated idiom-verify command finds the spec with and without AB_CONTEXT_DIR",
  async () => {
    const commands = parse(await wire("1.11.1")).commands as Record<
      string,
      string
    >;
    const command = commands["idiom-verify"];
    if (command === undefined) throw new Error("no idiom-verify command");
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "idiom-autobuild-command-")),
    );
    directories.push(root);
    const bin = join(root, "bin");
    await mkdir(bin);
    // A stub idiom that prints the file named after --spec.
    await writeFile(
      join(bin, "idiom"),
      '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do\n  if [ "$1" = "--spec" ]; then cat "$2"; exit 0; fi\n  shift\ndone\nexit 3\n',
      { mode: 0o755 },
    );
    await mkdir(join(root, ".ab", "verify-idiom"), { recursive: true });
    await writeFile(join(root, ".ab", "spec.md"), "legacy spec\n");
    await writeFile(
      join(root, ".ab", "verify-idiom", "spec.md"),
      "session spec\n",
    );
    const run = (extra: NodeJS.ProcessEnv) =>
      new Promise<string>((resolve, reject) => {
        const environment: NodeJS.ProcessEnv = {
          PATH: `${bin}:/usr/bin:/bin`,
          ...extra,
        };
        const child = execFile(
          "sh",
          ["-c", command],
          { cwd: root, env: environment, timeout: 10_000 },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
        child.stdin?.end();
      });
    expect(await run({})).toBe("legacy spec\n");
    expect(await run({ AB_CONTEXT_DIR: ".ab/verify-idiom" })).toBe(
      "session spec\n",
    );
  },
);
