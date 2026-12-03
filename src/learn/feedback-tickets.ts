import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { resolveSink } from "../commands/nightly.js";
import { IdiomError } from "../errors.js";
import type { AutobuildTracker } from "../nightly/autobuild.js";
import {
  type LedgerEntry,
  matchEntries,
  readLedger,
  writeLedger,
} from "../nightly/ledger.js";
import type { LearnedEntry } from "../schemas/learned.js";
import { indexTickets } from "../tickets/index.js";
import { fileTrackerFrom, resolveTicketTarget } from "../tickets/target.js";
import type { SourcedFeedbackItem } from "./feedback-read.js";

/** Where feedback tickets are recorded: apart from nightly's finding ledger. */
export const FEEDBACK_TICKETS_FILE = "feedback-tickets.json";

export const feedbackLedgerPath = (directory: string) =>
  join(directory, ".idiom", FEEDBACK_TICKETS_FILE);

const MARKER = "idiom-feedback-key";

export const feedbackMarker = (key: string) => `<!-- ${MARKER}: ${key} -->`;

/** `idiom-feedback-` and the key's 12 hex characters. */
export const feedbackTicketId = (key: string) =>
  `idiom-feedback-${key.replace(/^feedback:/, "")}`;

/** `Feedback: ` and the item's first sentence, at most 72 characters. */
export function feedbackTicketTitle(text: string): string {
  const first =
    text
      .replace(/\s+/g, " ")
      .trim()
      .split(/(?<=[.!?])\s/)[0] ?? "";
  const title = first.length <= 72 ? first : `${first.slice(0, 71)}…`;
  return `Feedback: ${title}`;
}

const quoteBlock = (text: string) =>
  text.split("\n").map((line) => (line.trim() === "" ? ">" : `> ${line}`));

/**
 * A spec-standard ticket for one missed feedback item: the problem with the
 * feedback quoted, what to build, acceptance criteria with a fixture idea,
 * out of scope, and a trailing key marker that makes filing idempotent.
 */
export function renderFeedbackTicket(options: {
  item: SourcedFeedbackItem;
  key: string;
  entry?: LearnedEntry | undefined;
  /** A match too weak to rely on (`covered by rule …`), named for triage. */
  possible?: string | undefined;
  labels: readonly string[];
  frontMatter: boolean;
}): string {
  const { item, key, entry } = options;
  const title = feedbackTicketTitle(item.text);
  const where =
    entry === undefined ? undefined : `${entry.flow}/${entry.state}`;
  const learned = entry?.id;
  const images = item.images.map(
    (image) => `- ${image.display}${image.missing ? " (missing)" : ""}`,
  );
  const lines = [
    ...(options.frontMatter
      ? [
          "+++",
          `id = ${JSON.stringify(feedbackTicketId(key))}`,
          `title = ${JSON.stringify(title)}`,
          `labels = ${JSON.stringify([...options.labels])}`,
          "+++",
          "",
        ]
      : []),
    "## Problem",
    "",
    `Written feedback that Idiom has no ${options.possible === undefined ? "" : "confident "}rule, decision or fix for (${item.source}, ${item.id}, line ${item.line}${item.section === undefined ? "" : `, under "${item.section}"`})${where === undefined ? "" : `; recorded as ${learned} on ${where}`}:`,
    "",
    ...quoteBlock(item.text),
    ...(options.possible === undefined
      ? []
      : [
          "",
          `Idiom matched it only weakly (${options.possible}, low confidence). Close this ticket if that match is right.`,
        ]),
    ...(images.length === 0 ? [] : ["", "Screenshots:", "", ...images]),
    "",
    "## What to build",
    "",
    ...(entry?.candidate === undefined
      ? ["A rule or check that reports what this feedback describes."]
      : [
          `Rule candidate: ${entry.candidate.rule} (${entry.candidate.kind}, ${entry.candidate.checkable}).`,
        ]),
    "",
    `Make Idiom report this${where === undefined ? "" : ` on ${where}`}, so the next person does not have to write it down.`,
    "",
    "## Acceptance criteria",
    "",
    `- [ ] A fixture reproduces the feedback (idea: \`idiom learn --fixture ${learned ?? "<learned-id>"} --out test/fixtures/human-misses\`).`,
    `- [ ] A fresh \`idiom check ${entry?.flow ?? "<flow>"}\` reports it.`,
    `- [ ] \`idiom learn --list\` shows ${learned ?? "the recorded miss"} covered.`,
    "",
    "## Out of scope",
    "",
    "- Other feedback items from the same document.",
    "- Promoting this ticket; a person decides that.",
    "",
    feedbackMarker(key),
    "",
  ];
  return lines.join("\n");
}

export type FeedbackDestination =
  | {
      kind: "directory";
      /** The tracker root. */
      root: string;
      /** `<root>/triage`. */
      outputDirectory: string;
    }
  | {
      kind: "autobuild";
      tracker: AutobuildTracker;
      triageState: string;
    };

export type FeedbackTracker = "auto" | "autobuild" | "directory";

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Where `--file-tickets` files: a directory tracker's triage (`--out`, else
 * the project's file tracker) or the autobuild tracker's triage state. Only
 * reads, so a dry run resolves it too and a bad destination fails before any
 * write. Never nightly's proposal folder.
 */
export async function resolveFeedbackDestination(options: {
  projectDirectory: string;
  tracker: FeedbackTracker;
  out?: string | undefined;
  cwd: string;
  triageState?: string | undefined;
  environment: NodeJS.ProcessEnv;
}): Promise<FeedbackDestination> {
  const directory = async (): Promise<FeedbackDestination> => {
    const target = await resolveTicketTarget({
      projectDirectory: options.projectDirectory,
      out: options.out,
      cwd: options.cwd,
    });
    return {
      kind: "directory",
      root: target.root,
      outputDirectory: target.outputDirectory,
    };
  };
  if (options.tracker === "directory" || options.out !== undefined)
    return directory();
  const resolved = await resolveSink({
    tracker: "autobuild",
    projectDirectory: options.projectDirectory,
    outDirectory: join(
      (await fileTrackerFrom(options.projectDirectory)).root,
      "triage",
    ),
    environment: options.environment,
    ...(options.triageState === undefined
      ? {}
      : {
          triageState: {
            name: options.triageState,
            source: "--triage-state" as const,
          },
        }),
  });
  if (resolved.sink?.kind === "autobuild")
    return {
      kind: "autobuild",
      tracker: resolved.sink.tracker,
      triageState: resolved.sink.triageState,
    };
  const reason = resolved.filing.reason ?? "the autobuild tracker is unusable";
  if (options.tracker === "autobuild") throw new IdiomError(reason);
  try {
    return await directory();
  } catch (error) {
    throw new IdiomError(
      `cannot file feedback tickets: autobuild tracker: ${reason}; directory tracker: ${errorText(error)}`,
    );
  }
}

export type FeedbackTicketOutcome =
  | { status: "created" | "would-file"; ticket: string }
  | { status: "unchanged"; ticket: string };

export type FeedbackTicketRequest = {
  key: string;
  title: string;
  body: string;
  flows: string[];
};

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Where a ticket path is shown: relative to the project when inside it. */
const shown = (path: string, projectDirectory: string) => {
  const inside = relative(projectDirectory, path);
  return inside.startsWith("..") ? path : inside;
};

/**
 * File one triage ticket per request, or find the one already filed: by the
 * ledger, else by the key marker in any ticket of the tracker (every state,
 * so a ticket a person already moved still counts). Never moves or updates
 * a ticket, and writes only to the triage directory and the ledger.
 */
export async function fileFeedbackTickets(options: {
  requests: readonly FeedbackTicketRequest[];
  destination: FeedbackDestination;
  projectDirectory: string;
  ledgerPath: string;
  labels: readonly string[];
  dryRun: boolean;
  now: () => Date;
}): Promise<FeedbackTicketOutcome[]> {
  const { destination } = options;
  const ledger = await readLedger(options.ledgerPath);
  let recovered: Map<string, string> | undefined;
  const recover = async (): Promise<Map<string, string>> => {
    if (recovered !== undefined) return recovered;
    const found = new Map<string, string>();
    const pattern = new RegExp(
      `<!-- ${MARKER}: (feedback:[0-9a-f]{12}) -->`,
      "g",
    );
    const scan = (body: string, ticket: string) => {
      for (const match of body.matchAll(pattern))
        if (match[1] !== undefined && !found.has(match[1]))
          found.set(match[1], ticket);
    };
    if (destination.kind === "autobuild") {
      const [label] = options.labels;
      if (label !== undefined)
        for (const ticket of await destination.tracker.listLabelled(label))
          scan(ticket.body, ticket.ref.id);
    } else
      for (const ticket of await indexTickets([destination.root]))
        scan(ticket.source, shown(ticket.path, options.projectDirectory));
    recovered = found;
    return found;
  };
  const sink = destination.kind;
  const outcomes: FeedbackTicketOutcome[] = [];
  let changed = false;
  for (const request of options.requests) {
    const identities = { ids: [request.key], fingerprints: [request.key] };
    const known = matchEntries(
      ledger.entries.filter((entry) => entry.sink === sink),
      identities,
    )[0];
    if (known !== undefined) {
      outcomes.push({ status: "unchanged", ticket: known.ticket });
      continue;
    }
    const at = options.now().toISOString();
    const record = (ticket: string): LedgerEntry => ({
      sink,
      ticket,
      findingIds: [request.key],
      fingerprints: [request.key],
      flows: request.flows,
      labels: [...options.labels],
      bodyDigest: digest(request.body),
      filedAt: at,
      updatedAt: at,
    });
    const existing = (await recover()).get(request.key);
    if (existing !== undefined) {
      outcomes.push({ status: "unchanged", ticket: existing });
      if (!options.dryRun) {
        ledger.entries.push(record(existing));
        changed = true;
      }
      continue;
    }
    if (destination.kind === "directory") {
      const path = join(
        destination.outputDirectory,
        `${feedbackTicketId(request.key)}.md`,
      );
      const ticket = shown(path, options.projectDirectory);
      if (options.dryRun) {
        outcomes.push({ status: "would-file", ticket });
        continue;
      }
      await mkdir(destination.outputDirectory, { recursive: true });
      try {
        await writeFile(path, request.body, { flag: "wx" });
        outcomes.push({ status: "created", ticket });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        outcomes.push({ status: "unchanged", ticket });
      }
      ledger.entries.push(record(ticket));
      changed = true;
      continue;
    }
    if (options.dryRun) {
      outcomes.push({
        status: "would-file",
        ticket: `autobuild ${destination.triageState}`,
      });
      continue;
    }
    const created = await destination.tracker.create({
      title: request.title,
      body: request.body,
      state: destination.triageState,
      labels: options.labels,
    });
    outcomes.push({ status: "created", ticket: created.ref.id });
    ledger.entries.push(record(created.ref.id));
    changed = true;
  }
  if (changed && !options.dryRun) await writeLedger(options.ledgerPath, ledger);
  return outcomes;
}
