import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { IdiomError } from "../errors.js";
import { electronStateSchema, webStateSchema } from "../schemas/flow.js";
import type { LearnedPlacement } from "../schemas/learned.js";
import { resolveSurfaceKind, type SurfaceKind } from "../surface-kind.js";
import type { FlowRecord } from "../validation.js";
import { sentence } from "./candidate.js";
import { type ListedStateCapture, listStateCaptures } from "./capture.js";
import { subjectTokens } from "./interpret.js";
import {
  CONFIDENT_MARGIN,
  type Confidence,
  matchScreenshot,
  type ScoredCandidate,
} from "./match.js";

/** Words too common to place an observation on a state. */
const fillerWords = new Set([
  "a",
  "all",
  "and",
  "are",
  "as",
  "at",
  "be",
  "but",
  "by",
  "can",
  "do",
  "doe",
  "for",
  "from",
  "ha",
  "have",
  "here",
  "i",
  "in",
  "into",
  "is",
  "it",
  "its",
  "look",
  "make",
  "more",
  "much",
  "must",
  "need",
  "not",
  "of",
  "on",
  "one",
  "or",
  "our",
  "should",
  "so",
  "than",
  "there",
  "they",
  "to",
  "too",
  "very",
  "wa",
  "we",
  "when",
  "with",
  "would",
  "you",
]);

/** The observation's content words: lowercase, singular, no filler. */
export function contentTokens(text: string): string[] {
  return subjectTokens(text).filter((token) => !fillerWords.has(token));
}

type Candidate = ListedStateCapture & { key: string };

export type MatchedPlacement = {
  flow: FlowRecord;
  state: string;
  capture?: ListedStateCapture | undefined;
  placement: LearnedPlacement;
  /** One line for the human: where the observation was placed and why. */
  message: string;
};

export type StateProposal = {
  path: string;
  displayPath: string;
  content: string;
};

export type ProposedPlacement = {
  flowId: string;
  flow?: FlowRecord | undefined;
  stateId: string;
  /** The state id before it was made unique: what rows sharing a draft share. */
  base: string;
  proposal: StateProposal;
  placement: LearnedPlacement;
  message: string;
};

/** The flow is in doubt: learn names the candidates instead of guessing. */
export type AmbiguousPlacement = {
  /** `flow/state` keys, or flow ids when no state is in view. */
  candidates: string[];
  message: string;
};

export type Placement =
  | { matched: MatchedPlacement; proposed?: undefined; ambiguous?: undefined }
  | { proposed: ProposedPlacement; matched?: undefined; ambiguous?: undefined }
  | {
      ambiguous: AmbiguousPlacement;
      matched?: undefined;
      proposed?: undefined;
    };

const percent = (value: number) => `${Math.round(value * 100)}%`;

function tupleLabel(capture: ListedStateCapture): string {
  return `${capture.flow}/${capture.state} @ ${capture.viewport}${capture.colorScheme === undefined ? "" : ` (${capture.colorScheme})`}`;
}

type WordMatch =
  | { kind: "one"; flow: FlowRecord; state: string; tokens: string[] }
  | { kind: "tied"; candidates: Array<{ flow: FlowRecord; state: string }> };

/**
 * Equally good word matches: `tied` when they span two or more flows, else
 * nothing (a tie inside one flow places nowhere, as before).
 */
function tieAcrossFlows(
  items: Array<{ flow: FlowRecord; state: string }>,
): WordMatch | undefined {
  return new Set(items.map((item) => item.flow.flow.id)).size >= 2
    ? {
        kind: "tied",
        candidates: items.map(({ flow, state }) => ({ flow, state })),
      }
    : undefined;
}

/**
 * The one declared state the words name, if exactly one; the tied states
 * when the best word matches sit in different flows.
 */
function wordMatch(
  flows: FlowRecord[],
  observation: string,
): WordMatch | undefined {
  const tokens = new Set(contentTokens(observation));
  const states = flows.flatMap((flow) =>
    flow.flow.states.map((state) => ({ flow, state })),
  );
  // A state whose whole id appears in the words; the most specific wins.
  const named = states
    .map(({ flow, state }) => ({
      flow,
      state: state.id,
      tokens: subjectTokens(state.id.replace(/[-.]/g, " ")),
    }))
    .filter(
      (item) =>
        item.tokens.length > 0 &&
        item.tokens.every((token) => tokens.has(token)),
    )
    .sort((a, b) => b.tokens.length - a.tokens.length);
  const [first, second] = named;
  if (first !== undefined)
    return second === undefined || second.tokens.length < first.tokens.length
      ? { kind: "one", ...first }
      : tieAcrossFlows(
          named.filter((item) => item.tokens.length === first.tokens.length),
        );
  // Else the only state sharing two or more content words with its description.
  const described = states
    .map(({ flow, state }) => ({
      flow,
      state: state.id,
      tokens: [
        ...new Set(
          contentTokens(state.description).filter((token) => tokens.has(token)),
        ),
      ],
    }))
    .filter((item) => item.tokens.length >= 2);
  const [only] = described;
  return described.length === 1 && only !== undefined
    ? { kind: "one", ...only }
    : tieAcrossFlows(described);
}

/** The best-ranked capture of each flow state within the margin of the top. */
function contenders(
  ranked: ScoredCandidate<Candidate>[],
): ScoredCandidate<Candidate>[] {
  const top = ranked[0];
  if (top === undefined) return [];
  const seen = new Set<string>();
  return ranked.filter((scored) => {
    if (top.similarity - scored.similarity >= CONFIDENT_MARGIN) return false;
    if (seen.has(scored.candidate.key)) return false;
    seen.add(scored.candidate.key);
    return true;
  });
}

const flowsOf = (scored: ScoredCandidate<Candidate>[]) =>
  new Set(scored.map((item) => item.candidate.flow));

function screenshotAmbiguity(
  close: ScoredCandidate<Candidate>[],
  matched: boolean,
): AmbiguousPlacement {
  const listed = close.map(
    (item) => `${item.candidate.key} (${percent(item.similarity)})`,
  );
  return {
    candidates: close.map((item) => item.candidate.key),
    message: `The screenshot ${matched ? "matches" : "is closest to"} states in several flows: ${listed.join(", ")}; pass --flow <id> to choose.`,
  };
}

function slug(tokens: string[]): string {
  return tokens
    .slice(0, 4)
    .join("-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Where a draft state's id comes from. */
export type DraftName = {
  from: "state" | "surface" | "observation";
  text: string;
};

/**
 * The draft state id a name gives before it is made unique: a surface keeps
 * its own first four words, a description or observation its first four
 * content words. Empty when the text has no letters or digits to use.
 */
export function draftStateBase(name: DraftName): string {
  if (name.from !== "surface") return slug(contentTokens(name.text));
  return name.text
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "")
    .slice(0, 4)
    .join("-");
}

/** Drafts one pass may join, keyed by `sharedDraftKey`. */
export type SharedDrafts = ReadonlyMap<
  string,
  { stateId: string; displayPath: string }
>;

export const sharedDraftKey = (flowId: string, base: string): string =>
  `${flowId}\n${base}`;

/** Draft state ids on disk; with `fileNames`, the file names are taken too. */
async function proposedStateIds(
  directory: string,
  ownProposal: string | undefined,
  fileNames: boolean,
): Promise<Set<string>> {
  const ids = new Set<string>();
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return ids;
  }
  for (const name of names.filter(
    (name) => name.endsWith(".json") && name !== `${ownProposal}.json`,
  )) {
    if (fileNames) ids.add(name.slice(0, -".json".length));
    try {
      const value = JSON.parse(await readFile(join(directory, name), "utf8"));
      if (typeof value?.state?.id === "string") ids.add(value.state.id);
    } catch {
      /* An unreadable proposal reserves no state id. */
    }
  }
  return ids;
}

/**
 * The draft state id: the base, unique against the flow's declared states and
 * earlier proposals.
 */
async function uniqueStateId(options: {
  base: string;
  declared: ReadonlySet<string>;
  proposalsDirectory: string;
  /** State ids proposed earlier in the same pass, not yet on disk. */
  reserved?: ReadonlySet<string> | undefined;
  /** The learned id whose own proposal file does not reserve its id. */
  ownProposal?: string | undefined;
  /** The draft file is named after the state, so file names are taken too. */
  namesFile: boolean;
}): Promise<string> {
  const { base } = options;
  const taken = new Set([
    ...options.declared,
    ...(options.reserved ?? []),
    ...(await proposedStateIds(
      options.proposalsDirectory,
      options.ownProposal,
      options.namesFile,
    )),
  ]);
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1)
    if (!taken.has(`${base}-${suffix}`)) return `${base}-${suffix}`;
}

/** A draft state file's bytes. */
export function draftProposalContent(options: {
  projectDirectory: string;
  flow: FlowRecord | undefined;
  flowId: string;
  stateId: string;
  description: string;
  learnedId: string;
  observation: string;
  nearest?: ScoredCandidate<Candidate> | undefined;
  /** Every record a shared draft serves (`learn --import`). */
  rows?:
    | Array<{ learned: string; row: string; observation: string }>
    | undefined;
}): string {
  const { flow, flowId, nearest } = options;
  const state = draftState({
    flow,
    stateId: options.stateId,
    description: options.description,
    nearest:
      nearest !== undefined && nearest.candidate.flow === flowId
        ? nearest.candidate.state
        : undefined,
  });
  const surfaceKind = draftSurfaceKind(flow, state);
  const flowFile =
    flow === undefined
      ? undefined
      : relative(options.projectDirectory, flow.file);
  return `${JSON.stringify(
    {
      version: 1,
      learned: options.learnedId,
      flow: flowId,
      ...(flowFile === undefined ? {} : { file: flowFile }),
      observation: options.observation,
      ...(options.rows === undefined ? {} : { rows: options.rows }),
      ...(nearest === undefined
        ? {}
        : {
            nearest: {
              flow: nearest.candidate.flow,
              state: nearest.candidate.state,
              viewport: nearest.candidate.viewport,
              runId: nearest.candidate.runId,
              similarity: Math.round(nearest.similarity * 1000) / 1000,
            },
          }),
      surfaceKind,
      state,
      next: `Add \`state\` to ${flowFile === undefined ? "a flow's states" : `the states in ${flowFile}`}, keep its id, fill in the steps that reach it, check its surface kind (${surfaceKind.kind}: ${surfaceKind.reason}), then idiom capture ${flow === undefined ? "<flow>" : flowId}.`,
    },
    null,
    2,
  )}\n`;
}

/**
 * Where an observation with no named state applies: the stored capture its
 * screenshot matches, else the one state its words name, else the only
 * declared state, else a draft state the project can add. Never throws for a
 * missing state; reports ambiguity between flows instead of guessing.
 */
export async function placeObservation(options: {
  projectDirectory: string;
  flows: FlowRecord[];
  flowId?: string | undefined;
  observation: string;
  screenshot?: string | undefined;
  from?: string | undefined;
  learnedId: string;
  /** State ids proposed earlier in the same pass (`learn --import`). */
  reserved?: ReadonlySet<string> | undefined;
  /** Re-placing this learned id: its own proposal file reserves nothing. */
  ownProposal?: string | undefined;
  /** The words a draft state records, when `observation` adds a state hint. */
  text?: string | undefined;
  /**
   * An explicit draft state description (`NEW: …` in an import): skip
   * matching and draft this state.
   */
  proposeState?: string | undefined;
  /** What names a draft state; default `proposeState`, else `observation`. */
  name?: DraftName | undefined;
  /**
   * Drafts this pass may join instead of making its own. A new draft's file
   * is then named after its state, and the caller writes it.
   */
  shared?: SharedDrafts | undefined;
  /**
   * `false`: never place from the words; the caller places from the words
   * itself (`learn --feedback`). Default `true`.
   */
  words?: boolean | undefined;
}): Promise<Placement> {
  const { projectDirectory } = options;
  if (
    options.flowId !== undefined &&
    !options.flows.some((record) => record.flow.id === options.flowId)
  )
    throw new IdiomError(`no flow ${JSON.stringify(options.flowId)}`);
  const flows = options.flows.filter(
    (record) =>
      options.flowId === undefined || record.flow.id === options.flowId,
  );
  const flowById = new Map(flows.map((record) => [record.flow.id, record]));
  const declared = new Map(
    flows.map((record) => [
      record.flow.id,
      new Set(record.flow.states.map((state) => state.id)),
    ]),
  );

  let nearest: ScoredCandidate<Candidate> | undefined;
  let ranked: ScoredCandidate<Candidate>[] = [];
  let screenshotTried = false;
  const explicit = options.proposeState;
  if (options.screenshot !== undefined && explicit === undefined) {
    let bytes: Buffer;
    try {
      bytes = await readFile(options.screenshot);
    } catch (error) {
      throw new IdiomError(
        `cannot read --screenshot ${options.screenshot}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const candidates = (
      await listStateCaptures({
        projectDirectory,
        declared,
        flow: options.flowId,
        from: options.from,
      })
    ).map((capture) => ({
      ...capture,
      key: `${capture.flow}/${capture.state}`,
    }));
    if (candidates.length > 0) {
      screenshotTried = true;
      const match = await matchScreenshot({
        screenshot: bytes,
        label: options.screenshot,
        candidates,
      });
      ranked = match.ranked;
      nearest = match.ranked[0];
      const flow =
        match.best === undefined
          ? undefined
          : flowById.get(match.best.candidate.flow);
      if (match.best !== undefined && flow !== undefined) {
        const { candidate, similarity, confidence } = match.best;
        const runnerUp = match.runnerUp;
        const close = contenders(match.ranked);
        if (confidence === "low" && flowsOf(close).size >= 2) {
          // Too close to call between flows: let the words settle it.
          if (options.words === false)
            return { ambiguous: screenshotAmbiguity(close, true) };
          const closeFlows = flowsOf(close);
          const words = wordMatch(
            flows.filter((record) => closeFlows.has(record.flow.id)),
            options.observation,
          );
          const named =
            words?.kind === "one"
              ? close.find(
                  (item) =>
                    item.candidate.key ===
                    `${words.flow.flow.id}/${words.state}`,
                )
              : undefined;
          const namedFlow =
            named === undefined
              ? undefined
              : flowById.get(named.candidate.flow);
          if (named === undefined || namedFlow === undefined)
            return { ambiguous: screenshotAmbiguity(close, true) };
          return {
            matched: {
              flow: namedFlow,
              state: named.candidate.state,
              capture: named.candidate,
              placement: placementFor(named.candidate, named.similarity, "low"),
              message: `Matched screenshot to ${tupleLabel(named.candidate)} (run ${named.candidate.runId}), ${percent(named.similarity)} similar, low confidence; the words name ${named.candidate.key} among ${close.map((item) => `${item.candidate.key} (${percent(item.similarity)})`).join(", ")}.`,
            },
          };
        }
        return {
          matched: {
            flow,
            state: candidate.state,
            capture: candidate,
            placement: placementFor(candidate, similarity, confidence),
            message: `Matched screenshot to ${tupleLabel(candidate)} (run ${candidate.runId}), ${percent(similarity)} similar, ${confidence} confidence${runnerUp === undefined ? "" : `; next closest ${tupleLabel(runnerUp.candidate)}, ${percent(runnerUp.similarity)}`}.`,
          },
        };
      }
    }
  }

  if (!screenshotTried && explicit === undefined) {
    const words =
      options.words === false
        ? undefined
        : wordMatch(flows, options.observation);
    if (words?.kind === "tied") {
      const keys = words.candidates.map(
        (item) => `${item.flow.flow.id}/${item.state}`,
      );
      return {
        ambiguous: {
          candidates: keys,
          message: `The words name states in several flows: ${keys.join(", ")}; pass --flow <id> to choose.`,
        },
      };
    }
    if (words !== undefined)
      return {
        matched: {
          flow: words.flow,
          state: words.state,
          placement: { via: "words", tokens: words.tokens },
          message: `Placed on ${words.flow.flow.id}/${words.state} from the words (${words.tokens.join(", ")}).`,
        },
      };
    const all = flows.flatMap((flow) =>
      flow.flow.states.map((state) => ({ flow, state: state.id })),
    );
    const only = all[0];
    if (all.length === 1 && only !== undefined)
      return {
        matched: {
          ...only,
          placement: { via: "only-state" },
          message: `Placed on ${only.flow.flow.id}/${only.state}, the only declared state.`,
        },
      };
  }

  // Nothing matches: a draft flow state the project can add, on the flow
  // `--flow` names, the only flow, or the flow the screenshot clearly leads.
  let flow: FlowRecord | undefined;
  if (flows.length === 1) flow = flows[0];
  else if (nearest !== undefined) {
    const lead = nearest;
    const otherFlow = ranked.find(
      (scored) => scored.candidate.flow !== lead.candidate.flow,
    );
    if (
      otherFlow === undefined ||
      lead.similarity - otherFlow.similarity >= CONFIDENT_MARGIN
    )
      flow = flowById.get(lead.candidate.flow);
  }
  if (flow === undefined && flows.length > 1) {
    const close = contenders(ranked);
    if (close.length > 0 && flowsOf(close).size >= 2)
      return { ambiguous: screenshotAmbiguity(close, false) };
    const ids = flows.map((record) => record.flow.id);
    return {
      ambiguous: {
        candidates: ids,
        message:
          explicit !== undefined
            ? `The new state does not say which flow it belongs to (${ids.join(", ")}); pass --flow <id>.`
            : `The words do not say which flow this is about (${ids.join(", ")}); pass --flow <id> or --state <id>.`,
      },
    };
  }
  const flowId = flow?.flow.id ?? "unplaced";
  const proposalsDirectory = join(
    projectDirectory,
    ".idiom",
    "proposals",
    "states",
  );
  const base =
    draftStateBase(
      options.name ?? {
        from: "observation",
        text: explicit ?? options.observation,
      },
    ) || options.learnedId;
  const joined = options.shared?.get(sharedDraftKey(flowId, base));
  const stateId =
    joined?.stateId ??
    (await uniqueStateId({
      base,
      declared: declared.get(flowId) ?? new Set(),
      proposalsDirectory,
      reserved: options.reserved,
      ownProposal: options.ownProposal,
      namesFile: options.shared !== undefined,
    }));
  const path =
    joined === undefined
      ? join(
          proposalsDirectory,
          `${options.shared === undefined ? options.learnedId : stateId}.json`,
        )
      : join(projectDirectory, joined.displayPath);
  const displayPath = relative(projectDirectory, path);
  const content = draftProposalContent({
    projectDirectory,
    flow,
    flowId,
    stateId,
    description: explicit ?? options.text ?? options.observation,
    learnedId: options.learnedId,
    observation: options.text ?? options.observation,
    nearest,
  });
  const why =
    explicit !== undefined
      ? "The state cell asks for a new state"
      : options.screenshot === undefined
        ? "No declared state matches the words"
        : !screenshotTried
          ? "No stored capture to match the screenshot against, and no declared state matches the words"
          : `No captured state matches the screenshot well enough${nearest === undefined ? "" : ` (closest ${tupleLabel(nearest.candidate)}, ${percent(nearest.similarity)})`}`;
  return {
    proposed: {
      flowId,
      flow,
      stateId,
      base,
      proposal: { path, displayPath, content },
      placement: { via: "proposed", proposal: displayPath },
      message: `${why}; recording the miss as open against a draft state ${flowId}/${stateId} — ${displayPath}.`,
    },
  };
}

/**
 * The draft's proposed surface kind: what it inherits from its flow. The
 * draft's `url` is only a reach point for the human to edit (the flow's first
 * URL, or "/"), never the new state's own route, so it is not classified, and
 * `state.surfaceKind` stays unset so pasting the draft declares nothing.
 */
function draftSurfaceKind(
  flow: FlowRecord | undefined,
  state: Record<string, unknown>,
): { kind: SurfaceKind; reason: string } {
  if (flow === undefined) return { kind: "operate", reason: "default" };
  const id = typeof state.id === "string" ? state.id : "";
  const resolved = resolveSurfaceKind(flow.flow, id);
  return {
    kind: resolved.kind,
    reason:
      resolved.source === "default"
        ? `default for ${flow.flow.id}`
        : `inherits ${flow.flow.id}`,
  };
}

function placementFor(
  capture: ListedStateCapture,
  similarity: number,
  confidence: Confidence,
): LearnedPlacement {
  return {
    via: "screenshot",
    similarity: Math.round(similarity * 1000) / 1000,
    confidence,
    viewport: capture.viewport,
    ...(capture.colorScheme === undefined
      ? {}
      : { colorScheme: capture.colorScheme }),
    runId: capture.runId,
  };
}

/**
 * The draft state: reached `from` the nearest captured state with steps to
 * fill in, else the flow's first URL, else its first state. Validated against
 * the flow's own state schema so pasting it yields a valid manifest.
 */
function draftState(options: {
  flow: FlowRecord | undefined;
  stateId: string;
  description: string;
  nearest: string | undefined;
}): Record<string, unknown> {
  const { flow } = options;
  const base = {
    id: options.stateId,
    description: sentence(options.description),
  };
  if (flow !== undefined && flow.flow.target.kind === "electron") {
    const state = { ...base, steps: [], expect: {} };
    electronStateSchema.parse(state);
    return state;
  }
  const states = flow?.flow.states ?? [];
  const firstUrl = states.find((state) => state.url !== undefined)?.url;
  const reach =
    options.nearest !== undefined
      ? { from: options.nearest }
      : firstUrl !== undefined
        ? { url: firstUrl }
        : states[0] !== undefined
          ? { from: states[0].id }
          : { url: "/" };
  const state = { ...base, ...reach, steps: [], expect: {} };
  webStateSchema.parse(state);
  return state;
}
