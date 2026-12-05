import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IDIOM_PACKAGE_ROOT } from "../version.js";
import {
  type FeedbackKnowledge,
  parseChangelogFixes,
  parseRuleDocs,
} from "./feedback-knowledge-parse.js";

export type {
  FeedbackKnowledge,
  FixEntry,
  RuleDoc,
} from "./feedback-knowledge-parse.js";

// Replaced with a JSON string by tsup (rules.md and CHANGELOG.md read at
// build time); the package ships neither file.
declare const __IDIOM_FEEDBACK_KNOWLEDGE__: string;

export type LoadedKnowledge = FeedbackKnowledge & {
  source: "bundled" | "repository" | "unavailable";
};

/**
 * What `learn --feedback` matches against: the rule docs and released fixes
 * embedded at build time, else (running from source) the repository's own
 * docs/rules.md and CHANGELOG.md, else nothing, said so in the summary.
 */
export function loadFeedbackKnowledge(): LoadedKnowledge {
  if (typeof __IDIOM_FEEDBACK_KNOWLEDGE__ === "string") {
    const value = JSON.parse(__IDIOM_FEEDBACK_KNOWLEDGE__) as FeedbackKnowledge;
    return { ...value, source: "bundled" };
  }
  try {
    return {
      rules: parseRuleDocs(
        readFileSync(join(IDIOM_PACKAGE_ROOT, "docs", "rules.md"), "utf8"),
      ),
      fixes: parseChangelogFixes(
        readFileSync(join(IDIOM_PACKAGE_ROOT, "CHANGELOG.md"), "utf8"),
      ),
      source: "repository",
    };
  } catch {
    return { rules: [], fixes: [], source: "unavailable" };
  }
}
