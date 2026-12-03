import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { deterministicCheckIds } from "../src/checks/types.js";
import { loadFeedbackKnowledge } from "../src/learn/feedback-knowledge.js";
import {
  parseChangelogFixes,
  parseRuleDocs,
} from "../src/learn/feedback-knowledge-parse.js";

test("parseRuleDocs reads every check documented in docs/rules.md", async () => {
  const rules = parseRuleDocs(
    await readFile(new URL("../docs/rules.md", import.meta.url), "utf8"),
  );
  expect(rules.map((rule) => rule.id).sort()).toEqual(
    [...deterministicCheckIds].sort(),
  );
  expect(rules.every((rule) => rule.catches !== "")).toBe(true);
});

test("parseChangelogFixes keeps released fixes of false reports only", () => {
  const fixes = parseChangelogFixes(
    [
      "# Changelog",
      "",
      "## [Unreleased]",
      "",
      "- **`contrast` no longer reports hidden text.** Unreleased.",
      "",
      "## [v0.2.0] - 2026-11-01",
      "",
      "- **`element-overlap` no longer blocks a build on a pane resize handle.** A 3px handle",
      "  overlaps the pane next to it by design.",
      "- **A new rule.** A sweep found no false positives.",
      "- `idiom:image-distorted` no longer reports a sub-pixel stretch. Photos still report.",
      "",
      "### Interface",
      "",
      "## [v0.1.0] - 2026-10-01",
      "",
      "- **Fewer false alarms from the feel checks.** Shift attribution is stricter.",
    ].join("\n"),
  );
  expect(fixes).toEqual([
    {
      version: "v0.2.0",
      title:
        "`element-overlap` no longer blocks a build on a pane resize handle",
      text: "**`element-overlap` no longer blocks a build on a pane resize handle.** A 3px handle overlaps the pane next to it by design.",
    },
    {
      version: "v0.2.0",
      title: "`idiom:image-distorted` no longer reports a sub-pixel stretch",
      text: "`idiom:image-distorted` no longer reports a sub-pixel stretch. Photos still report.",
    },
    {
      version: "v0.1.0",
      title: "Fewer false alarms from the feel checks",
      text: "**Fewer false alarms from the feel checks.** Shift attribution is stricter.",
    },
  ]);
});

test("running from source falls back to the repository's rules and changelog", () => {
  const knowledge = loadFeedbackKnowledge();
  expect(knowledge.source).toBe("repository");
  expect(knowledge.rules.length).toBeGreaterThan(0);
  expect(knowledge.fixes.length).toBeGreaterThan(0);
});
