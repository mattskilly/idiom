#!/usr/bin/env node
// Prepares the source commit for a release: every edit in docs/releases.md
// "Prepare the tag", deterministically.
//
//   bun run release:prepare 0.27.0              edit, regenerate and check
//   bun run release:prepare 0.27.0 --dry-run     print the diff, write nothing
//   bun run release:prepare --check [version]   only the release docs check
//   options: --date YYYY-MM-DD (default today, local time), --no-fetch
//
// It bumps the version in every file the doc lists (and only those, failing
// on a listed file with no old version to replace), advances the smoke pair
// and the Done-when X, moves the Unreleased notes in CHANGELOG.md and
// docs/upgrading.md, advances the skill-history count in
// test/skill-pristine.test.ts, then runs contract:update (failing when the
// interface changed since the previous tag and the release has no
// ### Interface notes), the shrinkwrap, skill-history and generated-skill
// generators, check:plugins and the release-ancestor check. Before any of
// that it runs the release docs check (scripts/release-docs-lib.mjs): every
// command, flag, rule and MCP tool the release notes add is documented, and
// prose counts agree; `--check` runs only that, on the Unreleased section or
// the named version's. It commits nothing: review the diff, then commit the
// source commit by hand.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runReleaseDocsCheck, summaryLine } from "./release-docs-lib.mjs";
import { prepareRelease, ReleaseError } from "./release-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      date: { type: "string" },
      "no-fetch": { type: "boolean", default: false },
    },
  });
} catch (error) {
  console.error(`release:prepare: ${error.message}`);
  process.exit(2);
}
const { values, positionals } = parsed;
const usage = () => {
  console.error(
    "usage: bun run release:prepare <version> [--dry-run] [--date YYYY-MM-DD] [--no-fetch]\n       bun run release:prepare --check [version]",
  );
  process.exit(2);
};
if (
  values.check
    ? positionals.length > 1 || values["dry-run"]
    : positionals.length !== 1
)
  usage();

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
    // The interface snapshot is over spawnSync's 1 MiB default.
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
};

if (values.check) {
  const { label, messages, items } = await runReleaseDocsCheck({
    root,
    version: positionals[0],
    run,
  });
  if (messages.length > 0) {
    console.error(`release:prepare --check: ${label}`);
    for (const message of messages) console.error(`  - ${message}`);
    process.exit(1);
  }
  console.log(`release:prepare --check: ${label}`);
  console.log(`  ${summaryLine(items)}`);
  process.exit(0);
}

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
