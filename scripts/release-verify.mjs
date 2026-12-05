#!/usr/bin/env node
// Checks every docs/releases.md "Done when" surface for a published release,
// after the maintainer's `npm publish`, and runs the three record commands.
//
//   bun run release:verify                package.json's version
//   bun run release:verify 0.27.0         a given version
//   options: --no-records (skip measure:first-run, check:pipelines and
//            check:partner-kit)
//
// Surfaces: the workshop and public GitHub releases, the public README and
// manifests, npm `latest` and integrity against the public release asset, a
// fresh `npx … --version`, idiom.build's version.txt and idiom-source meta
// against the tag's commit (or origin/release), and the idiom.build pages.
// Then measure:first-run, check:pipelines (with --model-key-env when a model
// key is in the environment, so every setup that can run does) and
// check:partner-kit, which append their own records: commit those with the
// release record. Prints one table and exits 1 if any row failed.
//
// Needs network access and an authenticated `gh`. Each command is a child of
// this process; it never kills anything by name or pattern.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { formatTable, verifyRelease } from "./release-verify-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: { "no-records": { type: "boolean", default: false } },
  });
} catch (error) {
  console.error(`release:verify: ${error.message}`);
  process.exit(2);
}
const { values, positionals } = parsed;
const version =
  positionals[0] ??
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
if (positionals.length > 1 || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("usage: bun run release:verify [<version>] [--no-records]");
  process.exit(2);
}

const http = async (url) => {
  const response = await fetch(url, { redirect: "follow" });
  return {
    status: response.status,
    body: Buffer.from(await response.arrayBuffer()),
  };
};

const exec = (cmd, args, { env, inherit = false } = {}) => {
  const result = spawnSync(cmd, args, {
    cwd: root,
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
};

const npmCache = mkdtempSync(join(tmpdir(), "idiom-release-verify-"));
try {
  const { rows, exitCode } = await verifyRelease({
    version,
    http,
    exec,
    records: !values["no-records"],
    env: process.env,
    npmCache,
  });
  console.log("");
  console.log(`release:verify ${version}`);
  console.log(formatTable(rows));
  if (!values["no-records"])
    console.log(
      "\nCommit docs/first-run.json, docs/pipelines.json and docs/partner-kit.json with the release record.",
    );
  process.exitCode = exitCode;
} finally {
  rmSync(npmCache, { recursive: true, force: true });
}
