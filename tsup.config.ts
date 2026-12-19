import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "tsup";
import {
  parseChangelogFixes,
  parseRuleDocs,
} from "./src/learn/feedback-knowledge-parse.js";

const repositoryRoot = fileURLToPath(new URL(".", import.meta.url));
let buildCommit: string;
try {
  buildCommit = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(buildCommit)) {
    throw new Error("Git returned an invalid full commit hash");
  }
} catch (cause) {
  throw new Error(
    "Cannot determine Idiom's build commit. Build from a Git checkout with a committed HEAD and Git on PATH.",
    { cause },
  );
}

// Set only by scripts/idiom-local.mjs (this repository's self-gate build): a
// fingerprint of the capture and check source that keys shared base records.
// Releases and development builds never set it; never export it in a release shell.
const engineIdentity = process.env.IDIOM_ENGINE_IDENTITY ?? "";
if (engineIdentity !== "" && !/^source:[0-9a-f]{20}$/.test(engineIdentity)) {
  throw new Error(
    `IDIOM_ENGINE_IDENTITY must be empty or source:<20 hex>, got ${JSON.stringify(engineIdentity)}`,
  );
}

// What `idiom learn --feedback` matches written feedback against: the rule
// docs and released fixes. The npm package ships neither file, so embed them.
const feedbackKnowledge = {
  rules: parseRuleDocs(
    readFileSync(join(repositoryRoot, "docs", "rules.md"), "utf8"),
  ),
  fixes: parseChangelogFixes(
    readFileSync(join(repositoryRoot, "CHANGELOG.md"), "utf8"),
  ),
};

export default defineConfig({
  // Development builds write the untracked build/; `bun run build:release` writes the tracked dist/ from this same config.
  // cli.js is the bin: a launcher that checks the Node version with no imports, then loads main.js.
  // playwright.js is the `@mattskilly/idiom/playwright` entry; `@playwright/test` stays a bare import of the user's copy (a peer, so external).
  // playwright-reporter.js is `@mattskilly/idiom/playwright/reporter`, the reporter `idiom init --from-playwright` and `idiom check` attach; it imports only types from Playwright.
  entry: {
    cli: "src/entry.ts",
    main: "src/cli.ts",
    playwright: "src/playwright/public.ts",
    "playwright-reporter": "src/playwright/reporter.ts",
  },
  format: ["esm"],
  target: "node22",
  // Four self-contained files: releases commit only dist/cli.js, dist/main.js, dist/playwright.js and dist/playwright-reporter.js, so dynamic imports must not split into chunks.
  splitting: false,
  outDir: "build",
  clean: true,
  define: {
    __IDIOM_BUILD_COMMIT__: JSON.stringify(buildCommit),
    __IDIOM_ENGINE_IDENTITY__: JSON.stringify(engineIdentity),
    __IDIOM_FEEDBACK_KNOWLEDGE__: JSON.stringify(
      JSON.stringify(feedbackKnowledge),
    ),
  },
});
