import { expect, test } from "vitest";
import { deterministicCheckIds } from "../src/checks/types.js";
import {
  inferChecks,
  inferenceTokens,
  SUGGEST_MAX,
} from "../src/learn/infer-checks.js";
import { RULE_KEYWORDS } from "../src/learn/rule-keywords.js";

const infer = (rule: string, observation = "") =>
  inferChecks({ rule, observation });

test("a rule in plain words infers the check it describes; weaker matches are only suggested", () => {
  const touch = infer("touch targets must be at least 44px");
  expect(touch.checks).toEqual(["target-size"]);
  expect(touch.suggestedChecks).not.toContain("target-size");
  expect(infer("Hover never shifts layout")).toEqual({
    checks: ["interaction-shift"],
    suggestedChecks: ["layout-shift"],
  });
  // The rule alone says too little; the observation has the plain words.
  expect(
    infer(
      "Every control is at least 24px in both directions",
      "The undo and redo buttons are tiny tap targets",
    ).checks,
  ).toEqual(["target-size"]);
});

test("an unrelated sentence, or one incidental shared word, matches nothing", () => {
  for (const rule of [
    "The meeting was moved to Tuesday because the caterer cancelled.",
    "Dragging a block should show a drop indicator",
    "",
  ])
    expect(infer(rule)).toEqual({ checks: [], suggestedChecks: [] });
});

test("a match under the threshold, on one word, or in a near tie is suggested, never inferred", () => {
  expect(infer("Labels never truncate mid-word")).toEqual({
    checks: [],
    suggestedChecks: ["clipped-text"],
  });
  expect(infer("Colors come from the palette").checks).toEqual([]);
  expect(infer("Text never overlaps")).toEqual({
    checks: [],
    suggestedChecks: ["element-overlap"],
  });
  expect(infer("A label is centred on the control it names")).toEqual({
    checks: [],
    suggestedChecks: ["a11y-label", "text-centering"],
  });
  // Five checks use the word; only the first few are offered.
  expect(infer("Label").suggestedChecks).toHaveLength(SUGGEST_MAX);
});

test("every shipped check has an entry, and every keyword is one word the matcher keeps", () => {
  expect(Object.keys(RULE_KEYWORDS)).toEqual([...deterministicCheckIds]);
  const dead = Object.entries(RULE_KEYWORDS).flatMap(([id, words]) =>
    words
      .filter(
        (word) => !/^[a-z0-9]+$/.test(word) || inferenceTokens(word).size !== 1,
      )
      .map((word) => `${id}: ${word}`),
  );
  expect(dead).toEqual([]);
});
