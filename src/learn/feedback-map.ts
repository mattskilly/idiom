import type { FlowRecord } from "../validation.js";
import type { FixEntry, RuleDoc } from "./feedback-knowledge-parse.js";
import { feedbackBody } from "./feedback-split.js";
import { classifySentence, sentences } from "./harvest-classify.js";
import type { MissEvidence } from "./misses.js";

/**
 * Map each written feedback item to exactly one outcome — covered, decided,
 * fixed, miss or not-ui — by deterministic text matching over rule docs,
 * decisions, released fixes and the project's flow and state ids.
 */

export const feedbackOutcomes = [
  "covered",
  "decided",
  "fixed",
  "miss",
  "not-ui",
] as const;
export type FeedbackOutcome = (typeof feedbackOutcomes)[number];
export type MatchConfidence = "high" | "low";

export type FeedbackEvidence =
  | {
      kind: "rule";
      rule: string;
      /** null when no reviewed run is stored. */
      reportedInLatestRun: boolean | null;
      runId?: string | undefined;
    }
  | {
      kind: "decision";
      findingId: string;
      decision: "accept" | "reject" | "acknowledge";
      reason?: string | undefined;
    }
  | { kind: "fix"; version: string; title: string }
  | { kind: "not-ui"; reason: string }
  | { kind: "none" };

/** A recorded decision with the words it can be matched on. */
export type DecisionText = {
  findingId: string;
  fingerprint: string;
  decision: "accept" | "reject" | "acknowledge";
  reason?: string | undefined;
  /** The reason, the finding's latest explanation and its rule. */
  text: string;
};

export type FeedbackSources = {
  rules: RuleDoc[];
  fixes: FixEntry[];
  decisions: DecisionText[];
  latestRun?: { runId: string; evidence: MissEvidence[] } | undefined;
  flows: FlowRecord[];
};

export type MappableItem = {
  id: string;
  text: string;
  /** Flows and states the item names outside its words (its labelled lines). */
  refs?: { flows: string[]; states: string[] } | undefined;
};

export type MappedFeedback = {
  outcome: FeedbackOutcome;
  confidence: MatchConfidence;
  via: "deterministic" | "model";
  evidence: FeedbackEvidence;
  refs: { flows: string[]; states: string[] };
  quote: string;
};

/** Words that carry no meaning for matching. */
const STOPWORDS = new Set(
  `a about above after again all also am an and any are as at be because been
  before being below between both but by can could did do does doing down
  during each even ever every few for from further get gets got had has have
  having he her here hers him his how i if in into is it its itself just let
  like me more most my no nor not now of off on once only or other our ours
  out over own really same she should so some such than that the their theirs
  them then there these they this those through to too under until up us very
  was we were what when where which while who whom why will with would you
  your yours one two use used using make makes made seem seems feel feels
  look looks still way bit lot thing things think want wants need needs
  much many maybe something anything everything quite please`.split(/\s+/),
);

/**
 * Words so common in rule docs and UI talk that sharing them says nothing
 * about which rule a note means (see the plan's threshold risk).
 */
const GENERIC = new Set([
  "button",
  "text",
  "page",
  "element",
  "ui",
  "screen",
  "state",
  "flow",
  "idiom",
  "rule",
  "report",
  "finding",
  "user",
  "people",
  "content",
  "show",
  "shown",
]);

/**
 * Light stemming: plural and past endings. `-ing` is left alone: it turns
 * too many nouns ("heading", "spacing", "padding") into other words.
 */
function stem(word: string): string {
  if (word.length > 5 && word.endsWith("ed") && !word.endsWith("eed"))
    return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith("es") && /(?:ch|sh|x|ss)es$/.test(word))
    return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss"))
    return word.slice(0, -1);
  return word;
}

/** Lowercase content words, stemmed, without stopwords, generic UI words or image references. */
export function feedbackTokens(text: string): string[] {
  return (
    text
      .replace(
        /!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>|\S+\.(?:png|jpe?g|gif|webp)\b/gi,
        " ",
      )
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? []
  )
    .filter((word) => word.length >= 3 && !STOPWORDS.has(word))
    .map(stem)
    .filter((word) => !GENERIC.has(word) && !STOPWORDS.has(word));
}

/**
 * At least this weighted share of an item's words found in a candidate is a
 * match; below it, nothing. Tuned so a note restating a rule's own words in
 * different order matches, and one sharing a couple of common words does not.
 */
export const LOW_SCORE = 0.3;
/** At or above this share (and HIGH_SHARED words) a match is high confidence. */
export const HIGH_SCORE = 0.5;
/** A match always shares at least this many content words. */
export const MIN_SHARED = 2;
/** A high-confidence match shares at least this many. */
export const HIGH_SHARED = 3;

type Corpus = { weight: (token: string) => number };

/**
 * Inverse document frequency over every candidate: rarer words weigh more.
 * A word no candidate uses weighs 1, like a common one: it still dilutes a
 * long note's score, but an unusual name in it does not swamp the match.
 */
function corpus(documents: ReadonlyArray<ReadonlySet<string>>): Corpus {
  const frequency = new Map<string, number>();
  for (const document of documents)
    for (const token of document)
      frequency.set(token, (frequency.get(token) ?? 0) + 1);
  const total = documents.length + 1;
  return {
    weight: (token) => {
      const count = frequency.get(token);
      return count === undefined ? 1 : Math.log(1 + total / (1 + count));
    },
  };
}

export type Score = { score: number; shared: string[] };

/**
 * The weighted share of the item's words the candidate contains. A shared
 * word the candidate is named by (a rule id's words) counts twice, capped
 * at a full match.
 */
export function containment(
  item: ReadonlySet<string>,
  candidate: ReadonlySet<string>,
  weights: Corpus = { weight: () => 1 },
  named: ReadonlySet<string> = new Set(),
): Score {
  let all = 0;
  let found = 0;
  const shared: string[] = [];
  for (const token of item) {
    const weight = weights.weight(token);
    all += weight;
    if (candidate.has(token)) {
      found += named.has(token) ? 2 * weight : weight;
      shared.push(token);
    }
  }
  return { score: all === 0 ? 0 : Math.min(1, found / all), shared };
}

/**
 * A high-confidence match also leads the next candidate of its kind by this
 * much; a near tie between two rules is a guess, so it is marked low.
 */
export const HIGH_MARGIN = 0.1;

type Candidate<T> = {
  value: T;
  tokens: ReadonlySet<string>;
  named?: ReadonlySet<string> | undefined;
};

function best<T>(
  candidates: ReadonlyArray<Candidate<T>>,
  item: ReadonlySet<string>,
  weights: Corpus,
): { value: T; confidence: MatchConfidence } | undefined {
  const scored = candidates
    .map((candidate) => ({
      candidate,
      score: containment(item, candidate.tokens, weights, candidate.named),
    }))
    .filter(
      ({ score }) =>
        score.shared.length >= MIN_SHARED && score.score >= LOW_SCORE,
    )
    .sort((a, b) => b.score.score - a.score.score);
  const [top, next] = scored;
  if (top === undefined) return undefined;
  const high =
    top.score.score >= HIGH_SCORE &&
    top.score.shared.length >= HIGH_SHARED &&
    (next === undefined || top.score.score - next.score.score >= HIGH_MARGIN);
  return { value: top.candidate.value, confidence: high ? "high" : "low" };
}

const escapePattern = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether the words name an id: as a whole hyphen-delimited word. */
export function names(text: string, id: string): boolean {
  return new RegExp(
    `(?<![A-Za-z0-9_-])${escapePattern(id)}(?![A-Za-z0-9_-])`,
    "i",
  ).test(text);
}

/**
 * The rule id an item names literally: `idiom:<id>`, a backticked id, or a
 * hyphenated id as a word. A one-word id (`contrast`) is an ordinary word, so
 * it counts only prefixed or backticked.
 */
function namedRule(
  text: string,
  rules: readonly RuleDoc[],
): string | undefined {
  return rules.find(
    (rule) =>
      text.toLowerCase().includes(`idiom:${rule.id}`) ||
      text.includes(`\`${rule.id}\``) ||
      (rule.id.includes("-") && names(text, rule.id)),
  )?.id;
}

/** The flow and state ids the words name. */
export function feedbackRefs(
  text: string,
  flows: readonly FlowRecord[],
): { flows: string[]; states: string[] } {
  const flowIds = new Set<string>();
  const stateIds = new Set<string>();
  for (const record of flows) {
    if (names(text, record.flow.id)) flowIds.add(record.flow.id);
    for (const state of record.flow.states)
      if (names(text, state.id)) stateIds.add(state.id);
  }
  return { flows: [...flowIds], states: [...stateIds] };
}

/** The first 80 characters on one line. */
export function feedbackQuote(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= 80 ? line : `${line.slice(0, 79)}…`;
}

/** No sentence uses UI vocabulary. */
function aboutUi(text: string): boolean {
  return sentences(text).some((item) => classifySentence(item.read).uiHits > 0);
}

/**
 * Whether any sentence asks for a change (*should*, *too*, *can't*, *hard
 * to*, *missing*…). Against the full rule catalog, two shared words tie
 * almost any short note to some rule, so a low-confidence match also needs
 * the note to ask for something: praise ("love the new copy") and bare
 * description ("the page jumps when images load") stay misses rather than
 * become a wrong `covered`.
 */
function asksForChange(text: string): boolean {
  return sentences(text).some(
    (item) => classifySentence(item.read).signals > 0,
  );
}

export function ruleEvidence(
  rule: string,
  latestRun: FeedbackSources["latestRun"],
): Extract<FeedbackEvidence, { kind: "rule" }> {
  if (latestRun === undefined)
    return { kind: "rule", rule, reportedInLatestRun: null };
  return {
    kind: "rule",
    rule,
    reportedInLatestRun: latestRun.evidence.some(
      (item) =>
        item.category === rule ||
        item.rule === `idiom:${rule}` ||
        item.rule.startsWith(`idiom:${rule}:`) ||
        item.rule.startsWith(`idiom:${rule}/`),
    ),
    runId: latestRun.runId,
  };
}

type Verdict = {
  outcome: Exclude<FeedbackOutcome, "miss" | "not-ui">;
  confidence: MatchConfidence;
  evidence: FeedbackEvidence;
};

/**
 * Deterministic mapping, in a fixed order: not-ui, then decided, fixed and
 * covered (a high-confidence match in that order wins; else the first
 * low-confidence one), else miss.
 */
export function mapFeedback(
  items: readonly MappableItem[],
  sources: FeedbackSources,
): MappedFeedback[] {
  const decisionDocs = sources.decisions.map((value) => ({
    value,
    tokens: new Set(feedbackTokens(value.text)),
  }));
  // A fix is matched on its title and opening: the rest of a changelog entry
  // explains the change in words any note about the same area would share.
  const fixDocs = sources.fixes.map((value) => ({
    value,
    tokens: new Set(
      feedbackTokens(
        `${value.title} ${value.text
          .split(/(?<=[.!?])\s/)
          .slice(1, 3)
          .join(" ")}`,
      ),
    ),
  }));
  const ruleDocs = sources.rules.map((value) => ({
    value,
    named: new Set(feedbackTokens(value.id.replace(/-/g, " "))),
    tokens: new Set(
      feedbackTokens(
        `${value.id.replace(/-/g, " ")} ${value.catches} ${value.why}`,
      ),
    ),
  }));
  const weights = corpus([
    ...decisionDocs.map((doc) => doc.tokens),
    ...fixDocs.map((doc) => doc.tokens),
    ...ruleDocs.map((doc) => doc.tokens),
  ]);

  return items.map((item) => {
    // Matched on the words only: `Date:` and `Screenshot:` lines say nothing.
    const text = feedbackBody(item.text);
    const named = feedbackRefs(text, sources.flows);
    const refs = {
      flows: [...new Set([...named.flows, ...(item.refs?.flows ?? [])])],
      states: [...new Set([...named.states, ...(item.refs?.states ?? [])])],
    };
    const quote = feedbackQuote(text);
    const base = { via: "deterministic" as const, refs, quote };
    const rule = namedRule(text, sources.rules);
    if (
      !aboutUi(text) &&
      rule === undefined &&
      refs.flows.length === 0 &&
      refs.states.length === 0
    )
      return {
        ...base,
        outcome: "not-ui",
        confidence: "high",
        evidence: {
          kind: "not-ui",
          reason: "no UI words, and names no flow, state or rule",
        },
      };

    const tokens = new Set(feedbackTokens(text));
    const verdicts: Verdict[] = [];
    const namedDecision = sources.decisions.find(
      (decision) =>
        names(text, decision.findingId) ||
        (decision.fingerprint.length >= 8 &&
          text.includes(decision.fingerprint)),
    );
    const decided =
      namedDecision === undefined
        ? best(decisionDocs, tokens, weights)
        : { value: namedDecision, confidence: "high" as const };
    if (decided !== undefined)
      verdicts.push({
        outcome: "decided",
        confidence: decided.confidence,
        evidence: {
          kind: "decision",
          findingId: decided.value.findingId,
          decision: decided.value.decision,
          ...(decided.value.reason === undefined
            ? {}
            : { reason: decided.value.reason }),
        },
      });
    const fixed = best(fixDocs, tokens, weights);
    if (fixed !== undefined)
      verdicts.push({
        outcome: "fixed",
        confidence: fixed.confidence,
        evidence: {
          kind: "fix",
          version: fixed.value.version,
          title: fixed.value.title,
        },
      });
    const covered =
      rule === undefined
        ? best(ruleDocs, tokens, weights)
        : { value: { id: rule }, confidence: "high" as const };
    if (covered !== undefined)
      verdicts.push({
        outcome: "covered",
        confidence: covered.confidence,
        evidence: ruleEvidence(covered.value.id, sources.latestRun),
      });
    const chosen =
      verdicts.find((verdict) => verdict.confidence === "high") ??
      (asksForChange(text) ? verdicts[0] : undefined);
    if (chosen !== undefined) return { ...base, ...chosen };
    return {
      ...base,
      outcome: "miss",
      confidence: "high",
      evidence: { kind: "none" },
    };
  });
}
