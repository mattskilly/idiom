import type { FlowRecord } from "../validation.js";
import { feedbackTokens, names } from "./feedback-map.js";
import type { FeedbackLabel } from "./feedback-split.js";

type PlacingLabel = "surface" | "flow" | "state";

/**
 * Where a written catch says it is: its `Surface:`, `Flow:`, `State:` and
 * `Viewport:` lines matched against the project's flow ids, titles and
 * surfaces, state ids (and former ids) and declared viewports. Pure.
 *
 * A labelled line resolves to a state only on real evidence, in tiers, the
 * highest tier with any match winning:
 *
 * 1. named: the line (or one of its `/`, `›`, `,` segments) slugs to the
 *    state's id or a former id, so `standing confirm` names
 *    `standing-confirm`;
 * 2. word: the id appears in the line as a whole word;
 * 3. words: at least {@link LABEL_WORD_SHARE} of the line's significant
 *    words (less its flow's own id, title and surface words, which do not
 *    tell one of its states from another) appear in the state's id, former
 *    ids or declared description, and at least one of the shared words is
 *    not a generic UI word ({@link PLACEMENT_GENERIC}).
 *
 * Within the winning tier exactly one state (after flow narrowing) resolves;
 * in the words tier, a tie at the top share resolves nothing. Below the
 * floor nothing resolves, and `closest` lists the nearest states instead.
 */
export type LabelResolution = {
  flowId?: string | undefined;
  stateId?: string | undefined;
  viewport?: string | undefined;
  /** The label that named the resolved state, else the resolved flow. */
  source?: PlacingLabel | undefined;
  /** The line that resolved: its label, its text and `flow/state` (or flow). */
  evidence?: { label: PlacingLabel; text: string; target: string } | undefined;
  /** Every placing line present, resolved or not. */
  tried: Array<{ label: PlacingLabel; text: string }>;
  /**
   * When lines were tried and no flow resolved: up to three states by the
   * share of a line's words they hold, highest first, score > 0 only.
   */
  closest?: Array<{ target: string; score: number }> | undefined;
  /** Every flow and state a label names. */
  refs: { flows: string[]; states: string[] };
};

/** A line's words must be at least this share inside one state to resolve. */
export const LABEL_WORD_SHARE = 0.5;

/**
 * Generic UI words (stemmed, as {@link feedbackTokens} emits them): they
 * never place a note on a state by themselves, since almost every screen has
 * a selection, a control, a toolbar or a chip.
 */
export const PLACEMENT_GENERIC: ReadonlySet<string> = new Set([
  "selection",
  "control",
  "button",
  "page",
  "screen",
  "toolbar",
  "menu",
  "chip",
  "value",
  "text",
  "field",
  "input",
  "label",
  "icon",
  "link",
  "item",
  "list",
  "option",
  "panel",
  "view",
  "tab",
  "bar",
  "modal",
  "dialog",
  "popup",
  "component",
  "element",
  "area",
  "box",
  "section",
]);

/** The words that can place a note: {@link feedbackTokens} less generic UI words. */
export function placementTokens(text: string): string[] {
  return feedbackTokens(text).filter((token) => !PLACEMENT_GENERIC.has(token));
}

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** `booking / pick-time` → `booking`, `pick-time`, and the whole value. */
function parts(value: string): Set<string> {
  return new Set(
    [value, ...value.split(/[/›>→,|]|\s[-–—]\s/)]
      .map(slug)
      .filter((part) => part !== ""),
  );
}

const PLACING = new Set(["surface", "flow", "state"]);

const words = (value: string) => value.replace(/[-.]/g, " ");

/** The share of `label`'s tokens (less `skip`) that `tokens` holds. */
function share(
  label: readonly string[],
  tokens: ReadonlySet<string>,
  skip: ReadonlySet<string>,
): number {
  const own = label.filter((token) => !skip.has(token));
  if (own.length === 0) return 0;
  return own.filter((token) => tokens.has(token)).length / own.length;
}

type Hit = {
  record: FlowRecord;
  state: string;
  tier: number;
  share: number;
  /** The line's words (less its flow's) the state holds. */
  shared: string[];
  label: FeedbackLabel;
};

export function resolveFeedbackLabels(
  labels: readonly FeedbackLabel[],
  flows: readonly FlowRecord[],
  flowId?: string,
): LabelResolution {
  const placing = labels.filter((label) => PLACING.has(label.name));
  const tried = placing.map((label) => ({
    label: label.name as PlacingLabel,
    text: label.value,
  }));
  const tokensOf = new Map(
    placing.map((label) => [label, [...new Set(feedbackTokens(label.value))]]),
  );
  const nameOf = (ids: readonly string[]) =>
    placing.find((label) => {
      const split = parts(label.value);
      return ids.some((id) => split.has(slug(id)) || names(label.value, id));
    });
  const scoped = flows.filter(
    (record) => flowId === undefined || record.flow.id === flowId,
  );
  const namedFlows: Array<{ record: FlowRecord; by: FeedbackLabel }> = [];
  const hits: Hit[] = [];
  const refStates: string[] = [];
  for (const record of scoped) {
    const { flow } = record;
    const flowNames = [flow.id, flow.title, flow.surface ?? ""].filter(
      (id) => id !== "",
    );
    const by = nameOf(flowNames);
    if (by !== undefined) namedFlows.push({ record, by });
    const flowTokens = new Set(feedbackTokens(words(flowNames.join(" "))));
    for (const state of flow.states) {
      const ids = [state.id, ...(state.formerIds ?? [])];
      if (nameOf(ids) !== undefined) refStates.push(state.id);
      const stateTokens = new Set(
        feedbackTokens(`${words(ids.join(" "))} ${state.description ?? ""}`),
      );
      let best: Hit | undefined;
      for (const label of placing) {
        const split = parts(label.value);
        const tier = ids.some((id) => split.has(slug(id)))
          ? 3
          : ids.some((id) => names(label.value, id))
            ? 2
            : 1;
        const own = tokensOf.get(label) ?? [];
        const found = share(own, stateTokens, flowTokens);
        if (tier === 1 && found === 0) continue;
        const shared = own.filter(
          (token) => !flowTokens.has(token) && stateTokens.has(token),
        );
        if (
          best === undefined ||
          tier > best.tier ||
          (tier === best.tier && tier === 1 && found > best.share)
        )
          best = { record, state: state.id, tier, share: found, shared, label };
      }
      if (best !== undefined) hits.push(best);
    }
  }
  const refs = {
    flows: namedFlows.map(({ record }) => record.flow.id),
    states: [...new Set(refStates)],
  };
  const inFlows = (
    namedFlows.length === 0
      ? hits
      : hits.filter((hit) =>
          namedFlows.some(({ record }) => record === hit.record),
        )
  ).filter(
    (hit) =>
      hit.tier > 1 ||
      (hit.share >= LABEL_WORD_SHARE &&
        // Generic UI words alone (`selection control`) place nothing.
        hit.shared.some((token) => !PLACEMENT_GENERIC.has(token))),
  );
  const top = Math.max(0, ...inFlows.map((hit) => hit.tier));
  const topShare = Math.max(
    0,
    ...inFlows.filter((hit) => hit.tier === top).map((hit) => hit.share),
  );
  const winners = inFlows.filter(
    (hit) => hit.tier === top && (top > 1 || hit.share === topShare),
  );
  const pair = winners.length === 1 ? winners[0] : undefined;
  const flow =
    pair !== undefined
      ? { record: pair.record, by: pair.label }
      : namedFlows.length === 1
        ? namedFlows[0]
        : undefined;
  if (flow === undefined) {
    if (tried.length === 0) return { tried, refs };
    const closest = hits
      .filter((hit) => hit.share > 0)
      .map((hit, order) => ({ hit, order }))
      .sort((a, b) => b.hit.share - a.hit.share || a.order - b.order)
      .slice(0, 3)
      .map(({ hit }) => ({
        target: `${hit.record.flow.id}/${hit.state}`,
        score: Math.round(hit.share * 100) / 100,
      }));
    return { tried, closest, refs };
  }

  const state = flow.record.flow.states.find((item) => item.id === pair?.state);
  const declared = [
    ...(flow.record.flow.viewports ?? []),
    ...(state?.viewports ?? []),
  ];
  const viewport = labels
    .filter((label) => label.name === "viewport")
    .flatMap((label) => {
      const split = parts(label.value);
      return declared.filter((name) => split.has(slug(name)));
    })[0];
  const source = flow.by.name as PlacingLabel;
  return {
    flowId: flow.record.flow.id,
    ...(pair === undefined ? {} : { stateId: pair.state }),
    ...(viewport === undefined ? {} : { viewport }),
    source,
    evidence: {
      label: source,
      text: flow.by.value,
      target:
        pair === undefined
          ? flow.record.flow.id
          : `${flow.record.flow.id}/${pair.state}`,
    },
    tried,
    refs,
  };
}

/** Where a note's words alone place it, held to the same bar as its labels. */
export type WordsResolution = {
  flowId?: string | undefined;
  stateId?: string | undefined;
  /** The evidence: the state id's words found in a run, or the shared words. */
  tokens: string[];
  /** When no state resolves: up to three states by share, highest first. */
  closest?: Array<{ target: string; score: number }> | undefined;
};

const sequence = (value: string) =>
  value.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** Whether `run` appears as consecutive words in `within`. */
function holdsRun(within: readonly string[], run: readonly string[]): boolean {
  if (run.length === 0) return false;
  for (let at = 0; at + run.length <= within.length; at += 1)
    if (run.every((word, index) => within[at + index] === word)) return true;
  return false;
}

/**
 * Where a note's words place it, on real evidence only. Pure.
 *
 * - A state is named when the words of its id (or a former id) appear in a
 *   run in the text and one of them is not a generic UI word; a flow is
 *   named the same way by its id or title. The longest named state wins; a
 *   tie names nothing.
 * - Else the one state holding the top share, at least
 *   {@link LABEL_WORD_SHARE}, of its own significant words (id, former ids
 *   and description, less its flow's words and generic UI words) in the text.
 * - Named flows narrow the states considered; one named flow with no state
 *   resolves to that flow only.
 */
export function resolveFeedbackWords(
  text: string,
  flows: readonly FlowRecord[],
  flowId?: string,
): WordsResolution {
  const run = sequence(text);
  const textTokens = new Set(placementTokens(text));
  const scoped = flows.filter(
    (record) => flowId === undefined || record.flow.id === flowId,
  );
  const named = (value: string) => {
    const words = sequence(value);
    return holdsRun(run, words) && placementTokens(words.join(" ")).length > 0
      ? words
      : undefined;
  };
  const namedFlows = scoped.filter((record) =>
    [record.flow.id, record.flow.title].some(
      (value) => value !== undefined && named(value) !== undefined,
    ),
  );
  const considered = namedFlows.length === 0 ? scoped : namedFlows;
  const namedStates: Array<{
    record: FlowRecord;
    state: string;
    words: string[];
  }> = [];
  const scored: Array<{
    record: FlowRecord;
    state: string;
    share: number;
    shared: string[];
  }> = [];
  for (const record of considered) {
    const { flow } = record;
    const flowTokens = new Set(
      feedbackTokens(
        words([flow.id, flow.title, flow.surface ?? ""].join(" ")),
      ),
    );
    for (const state of flow.states) {
      const ids = [state.id, ...(state.formerIds ?? [])];
      const longest = ids
        .map(named)
        .filter((words) => words !== undefined)
        .sort((a, b) => b.length - a.length)[0];
      if (longest !== undefined)
        namedStates.push({ record, state: state.id, words: longest });
      const own = [
        ...new Set(
          placementTokens(`${words(ids.join(" "))} ${state.description ?? ""}`),
        ),
      ].filter((token) => !flowTokens.has(token));
      const shared = own.filter((token) => textTokens.has(token));
      scored.push({
        record,
        state: state.id,
        share: own.length === 0 ? 0 : shared.length / own.length,
        shared,
      });
    }
  }
  const resolved = (record: FlowRecord, state: string, tokens: string[]) => ({
    flowId: record.flow.id,
    stateId: state,
    tokens,
  });
  if (namedStates.length > 0) {
    const top = Math.max(...namedStates.map((item) => item.words.length));
    const winners = namedStates.filter((item) => item.words.length === top);
    const [only] = winners;
    if (winners.length === 1 && only !== undefined)
      return resolved(only.record, only.state, only.words);
  } else {
    const top = Math.max(0, ...scored.map((item) => item.share));
    const winners = scored.filter((item) => item.share === top);
    const [only] = winners;
    if (top >= LABEL_WORD_SHARE && winners.length === 1 && only !== undefined)
      return resolved(only.record, only.state, only.shared);
  }
  const [flow] = namedFlows;
  if (namedFlows.length === 1 && flow !== undefined)
    return { flowId: flow.flow.id, tokens: [] };
  const closest = scored
    .filter((item) => item.share > 0)
    .map((item, order) => ({ item, order }))
    .sort((a, b) => b.item.share - a.item.share || a.order - b.order)
    .slice(0, 3)
    .map(({ item }) => ({
      target: `${item.record.flow.id}/${item.state}`,
      score: Math.round(item.share * 100) / 100,
    }));
  return { tokens: [], closest };
}
