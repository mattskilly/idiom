#!/usr/bin/env node
// Prepares the source commit for a release: every edit in docs/releases.md
// "Prepare the tag", deterministically.
//
//   bun run release:prepare 0.27.0              edit, regenerate and check
//   bun run release:prepare 0.27.0 --dry-run     print the diff, write nothing
//   options: --date YYYY-MM-DD (default today, local time), --no-fetch
//
// It bumps the version in every file the doc lists (and only those, failing
// on a listed file with no old version to replace), advances the smoke pair
// and the Done-when X, moves the Unreleased notes in CHANGELOG.md and
// docs/upgrading.md, advances the skill-history count in
// test/skill-pristine.test.ts, then runs contract:update (failing when the
// interface changed since the previous tag and the release has no
// ### Interface notes), the shrinkwrap, skill-history and generated-skill
// generators, check:plugins and the release-ancestor check. It commits
// nothing: review the diff, then commit the source commit by hand.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { prepareRelease, ReleaseError } from "./release-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean", default: false },
      date: { type: "string" },
      "no-fetch": { type: "boolean", default: false },
    },
  });
} catch (error) {
  console.error(`release:prepare: ${error.message}`);
  process.exit(2);
}
const { values, positionals } = parsed;
if (positionals.length !== 1) {
  console.error(
    "usage: bun run release:prepare <version> [--dry-run] [--date YYYY-MM-DD] [--no-fetch]",
  );
  process.exit(2);
}

const today = () => {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const run = (cmd, args, { capture = false } = {}) => {
  const result = spawnSync(cmd, args, {
    cwd: root,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
};

try {
  await prepareRelease({
    root,
    version: positionals[0],
    date: values.date ?? today(),
    dryRun: values["dry-run"],
    fetch: !values["no-fetch"],
    run,
    log: (line) => console.log(line),
  });
} catch (error) {
  if (!(error instanceof ReleaseError)) throw error;
  console.error(`release:prepare: ${error.message}`);
  process.exit(1);
}
