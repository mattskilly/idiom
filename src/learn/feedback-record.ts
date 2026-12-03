import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { IdiomError } from "../errors.js";
import {
  type LearnedEntry,
  type LearnedFeedback,
  learnedEntrySchema,
} from "../schemas/learned.js";
import type { FlowRecord } from "../validation.js";
import { candidateFor } from "./candidate.js";
import { observationEntry } from "./draft.js";
import {
  type LabelResolution,
  resolveFeedbackWords,
  type WordsResolution,
} from "./feedback-labels.js";
import type { MatchConfidence } from "./feedback-map.js";
import type { SourcedFeedbackItem } from "./feedback-read.js";
import { feedbackBody } from "./feedback-split.js";
import { sentences } from "./harvest-classify.js";
import { type Interpretation, interpretObservation } from "./interpret.js";
import { readLearnedLog } from "./misses.js";
import { type Placement, placeObservation } from "./place.js";
import { atomicWrite } from "./write.js";

export type FeedbackLearned =
  | {
      status: "recorded" | "would-record";
      id: string;
      flow: string;
      state: string;
      placement: string;
      proposal?: string | undefined;
      entry: LearnedEntry;
    }
  | {
      status: "existing";
      id: string;
      flow: string;
      state: string;
      entry: LearnedEntry;
    }
  | { status: "unplaced"; reason: string };

export type MissToRecord = {
  item: SourcedFeedbackItem;
  key: string;
  confidence: MatchConfidence;
  /** Where the item's labelled lines say it is. */
  labelled?: LabelResolution | undefined;
};

/** The first measurable reading of any sentence, else a ruling. */
function interpretText(text: string): Interpretation {
  for (const { text: sentence } of sentences(text)) {
    const interpretation = interpretObservation(sentence);
    if (interpretation.kind !== "ruling") return interpretation;
  }
  return { kind: "ruling" };
}

const PNG = /\.png$/i;

const LABEL_NAMES = { surface: "Surface", flow: "Flow", state: "State" };

/** The nearest states and the way out, shared by both refusals. */
function unplacedHint(
  closest: ReadonlyArray<{ target: string; score: number }> | undefined,
): string {
  const near =
    closest === undefined || closest.length === 0
      ? "no state shares its words"
      : `closest: ${closest.map(({ target, score }) => `${target} ${Math.round(score * 100)}%`).join(", ")}`;
  return `(${near}); pass --flow <id>, or name the state in a State: <id> line`;
}

/** Why a note whose labelled lines resolve to nothing is not recorded. */
function unresolvedReason(labelled: LabelResolution): string {
  const lines = labelled.tried
    .map(({ label, text }) => `${LABEL_NAMES[label]}: ${JSON.stringify(text)}`)
    .join(", ");
  const several = labelled.tried.length > 1;
  return `the note's ${lines} name${several ? "" : "s"} no single flow or state here ${unplacedHint(labelled.closest)}`;
}

/** Why a note with no placing label, whose words name nothing, is not recorded. */
function unplacedWordsReason(words: WordsResolution): string {
  return `the note's words name no flow or state here ${unplacedHint(words.closest)}`;
}

/**
 * Record each missed feedback item as an open human-found miss in
 * `.idiom/learned.jsonl`, as `learn --harvest` records a correction: placed
 * on a flow state (the state its labelled lines name, else by its first PNG,
 * else its words, only when they name a state or hold at least half a
 * state's significant words), with a rule candidate and the feedback item as
 * provenance. With a flow known (`--flow`, or a label or the words naming
 * one), an item placed nowhere else drafts a state in it. An item already
 * recorded (same key) is `existing`; one whose place is in doubt is
 * `unplaced` and not recorded. A dry run writes nothing.
 */
export async function recordFeedbackMisses(options: {
  projectDirectory: string;
  flows: FlowRecord[];
  flowId?: string | undefined;
  misses: readonly MissToRecord[];
  dryRun: boolean;
  clock: () => Date;
}): Promise<FeedbackLearned[]> {
  const { projectDirectory, dryRun } = options;
  const existing = new Map(
    (await readLearnedLog(projectDirectory, { strict: true }))
      .filter((entry) => entry.feedback !== undefined)
      .map((entry) => [entry.feedback?.key, entry] as const),
  );
  const logPath = join(projectDirectory, ".idiom", "learned.jsonl");
  const readLog = async () => {
    try {
      return await readFile(logPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  };
  let nextNumber =
    (await readLog()).split("\n").filter((line) => line.trim() !== "").length +
    1;
  const reserved = new Set<string>();
  const results: FeedbackLearned[] = [];
  for (const { item, key, confidence, labelled } of options.misses) {
    const prior = existing.get(key);
    if (prior !== undefined) {
      results.push({
        status: "existing",
        id: prior.id,
        flow: prior.flow,
        state: prior.state,
        entry: prior,
      });
      continue;
    }
    // Labelled lines that name no place here: refuse rather than guess the
    // nearest state. An explicit --flow places it inside that flow instead.
    if (
      options.flowId === undefined &&
      labelled !== undefined &&
      labelled.tried.length > 0 &&
      labelled.flowId === undefined
    ) {
      results.push({ status: "unplaced", reason: unresolvedReason(labelled) });
      continue;
    }
    const id = `learned-${nextNumber}`;
    const observation = item.text;
    const image = item.images.find(
      (candidate) => !candidate.missing && PNG.test(candidate.path),
    );
    // The words, held to the labels' bar: `Date:`, `Screenshot:` and
    // `Catalog row:` values don't count.
    const words = resolveFeedbackWords(
      feedbackBody(item.text),
      options.flows,
      options.flowId ?? labelled?.flowId,
    );
    const knownFlow = options.flowId ?? labelled?.flowId ?? words.flowId;
    const place = (screenshot?: string) =>
      placeObservation({
        projectDirectory,
        flows: options.flows,
        // A label (or the words) naming only a flow narrows placement to it.
        flowId: knownFlow,
        observation,
        ...(screenshot === undefined ? {} : { screenshot }),
        learnedId: id,
        reserved,
        words: false,
      });
    // A note that names its state is placed there: more reliable than
    // screenshot similarity or words. An explicit --flow still wins.
    const stated = options.flows.find(
      (record) =>
        labelled?.stateId !== undefined &&
        record.flow.id === labelled.flowId &&
        (options.flowId === undefined || options.flowId === labelled.flowId),
    );
    let placed: Placement;
    if (stated !== undefined && labelled?.stateId !== undefined)
      placed = {
        matched: {
          flow: stated,
          state: labelled.stateId,
          placement: {
            via: "state",
            ...(labelled.viewport === undefined
              ? {}
              : { viewport: labelled.viewport }),
          },
          message: `${LABEL_NAMES[labelled.evidence?.label ?? labelled.source ?? "state"]}: ${JSON.stringify(labelled.evidence?.text ?? "")} → ${stated.flow.id}/${labelled.stateId}`,
        },
      };
    else {
      try {
        placed = await place(image?.path);
      } catch (error) {
        // An unreadable screenshot never blocks recording the words.
        if (image === undefined || !(error instanceof IdiomError)) throw error;
        placed = await place();
      }
      const wordsRecord = options.flows.find(
        (record) => record.flow.id === words.flowId,
      );
      if (
        placed.ambiguous !== undefined ||
        placed.matched?.placement.via === "screenshot"
      ) {
        // A screenshot match beats the words; doubt stays doubt.
      } else if (words.stateId !== undefined && wordsRecord !== undefined)
        placed = {
          matched: {
            flow: wordsRecord,
            state: words.stateId,
            placement: { via: "words", tokens: words.tokens },
            message: `Placed on ${wordsRecord.flow.id}/${words.stateId} from the words (${words.tokens.join(", ")}).`,
          },
        };
      else if (knownFlow === undefined) {
        results.push({
          status: "unplaced",
          reason: unplacedWordsReason(words),
        });
        continue;
      }
    }
    if (placed.ambiguous !== undefined) {
      results.push({ status: "unplaced", reason: placed.ambiguous.message });
      continue;
    }
    const { proposed, matched } = placed;
    if (proposed !== undefined) reserved.add(proposed.stateId);
    const interpretation = interpretText(observation);
    const attached = item.images.find((candidate) => !candidate.missing);
    const screenshotPath =
      attached === undefined
        ? undefined
        : join(
            projectDirectory,
            ".idiom",
            "learned",
            `${id}${extname(attached.path).toLowerCase() || ".png"}`,
          );
    const feedback: LearnedFeedback = {
      source: item.source,
      item: item.id,
      line: item.line,
      key,
      ...(item.section === undefined || item.section.trim() === ""
        ? {}
        : { section: item.section }),
      ...(item.images.length === 0
        ? {}
        : { images: item.images.map((candidate) => candidate.display) }),
      confidence,
    };
    const entry = learnedEntrySchema.parse({
      version: 1,
      id,
      recordedAt: options.clock().toISOString(),
      flow: proposed?.flowId ?? matched?.flow.flow.id,
      state: proposed?.stateId ?? matched?.state,
      observation,
      kind: "observation",
      target: {
        file:
          proposed !== undefined
            ? proposed.proposal.displayPath
            : relative(projectDirectory, matched?.flow.file ?? ""),
      },
      entry: observationEntry(interpretation),
      candidate: candidateFor(interpretation, observation),
      placement: (proposed ?? matched)?.placement,
      ...(screenshotPath === undefined
        ? {}
        : { screenshot: relative(projectDirectory, screenshotPath) }),
      feedback,
    });
    if (!dryRun) {
      if (attached !== undefined && screenshotPath !== undefined) {
        await mkdir(dirname(screenshotPath), { recursive: true });
        await copyFile(attached.path, screenshotPath);
      }
      if (proposed !== undefined)
        await atomicWrite(proposed.proposal.path, proposed.proposal.content);
      const before = await readLog();
      await atomicWrite(
        logPath,
        `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${JSON.stringify(entry)}\n`,
      );
    }
    existing.set(key, entry);
    nextNumber += 1;
    results.push({
      status: dryRun ? "would-record" : "recorded",
      id,
      flow: entry.flow,
      state: entry.state,
      placement: (proposed ?? matched)?.message ?? "",
      ...(proposed === undefined
        ? {}
        : { proposal: proposed.proposal.displayPath }),
      entry,
    });
  }
  return results;
}
