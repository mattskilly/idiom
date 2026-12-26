import { deterministicCheckIds } from "../checks/types.js";
import { feedbackTokens } from "./feedback-map.js";
import { RULE_KEYWORDS } from "./rule-keywords.js";

/** At or above this score, a clear lead is stored as the row's check. */
export const INFER_THRESHOLD = 0.5;
/** An inferred check shares at least this many words with the row. */
export const INFER_MIN_SHARED = 2;
/** An inferred check leads the runner-up by at least this much. */
export const INFER_MARGIN = 0.1;
/** At or above this score, a check is worth suggesting. */
export const SUGGEST_THRESHOLD = 0.3;
export const SUGGEST_MAX = 3;

export type CheckInference = {
  /** The one check the words clearly match, or none. */
  checks: string[];
  /** Weaker matches, best first; never repeats `checks`. */
  suggestedChecks: string[];
};

/** Modal and quantifier words a rule uses whatever it is about. */
const FILLER = new Set(
  "must never always every least most keep stay each both one own".split(" "),
);

/** The topic words of a text: what a row and a check are matched on. */
export const inferenceTokens = (text: string): Set<string> =>
  new Set(feedbackTokens(text).filter((word) => !FILLER.has(word)));

const VOCABULARY = deterministicCheckIds.map((id) => ({
  id,
  words: inferenceTokens(
    `${id.replace(/-/g, " ")} ${RULE_KEYWORDS[id].join(" ")}`,
  ),
}));

/** How many checks use each word: a widely shared word says less. */
const FREQUENCY = new Map<string, number>();
for (const { words } of VOCABULARY)
  for (const word of words) FREQUENCY.set(word, (FREQUENCY.get(word) ?? 0) + 1);

const weight = (word: string): number =>
  Math.min(1, Math.max(0.5, 2 / (FREQUENCY.get(word) ?? 1)));

type Score = { score: number; shared: number };

function scoreOf(
  text: ReadonlySet<string>,
  vocabulary: ReadonlySet<string>,
): Score {
  const shared = [...text].filter((word) => vocabulary.has(word));
  return {
    score:
      text.size === 0
        ? 0
        : shared.reduce((sum, word) => sum + weight(word), 0) / text.size,
    shared: shared.length,
  };
}

/**
 * The shipped check a row's own words describe, for a row that names none:
 * the weighted share of its words found among each check's id words and
 * keywords. Reads the rule alone and with the observation, and keeps the
 * better of the two: the observation often has the plain words, but a long one
 * dilutes a clear rule.
 */
export function inferChecks(row: {
  rule: string;
  observation: string;
}): CheckInference {
  const rule = inferenceTokens(row.rule);
  const both = new Set([...rule, ...inferenceTokens(row.observation)]);
  // The sort is stable, so ties keep registry order.
  const ranked = VOCABULARY.map(({ id, words }) => {
    const alone = scoreOf(rule, words);
    const together = scoreOf(both, words);
    return { id, ...(together.score > alone.score ? together : alone) };
  })
    .filter(({ score }) => score >= SUGGEST_THRESHOLD)
    .sort((a, b) => b.score - a.score);
  const [top, next] = ranked;
  const inferred =
    top !== undefined &&
    top.score >= INFER_THRESHOLD &&
    top.shared >= INFER_MIN_SHARED &&
    top.score - (next?.score ?? 0) >= INFER_MARGIN;
  return {
    checks: inferred ? [top.id] : [],
    suggestedChecks: (inferred ? ranked.slice(1) : ranked)
      .slice(0, SUGGEST_MAX)
      .map(({ id }) => id),
  };
}
