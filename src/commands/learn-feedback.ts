import { mkdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type { TriageInvoker } from "../brief/model.js";
import { createTriageInvoker } from "../brief/model.js";
import { acknowledgements, judgments } from "../decisions/log.js";
import { readNamedDecisionLogEntries } from "../decisions/named.js";
import { IdiomError } from "../errors.js";
import { loadFeedbackKnowledge } from "../learn/feedback-knowledge.js";
import type { FeedbackKnowledge } from "../learn/feedback-knowledge-parse.js";
import { resolveFeedbackLabels } from "../learn/feedback-labels.js";
import {
  type DecisionText,
  type FeedbackEvidence,
  type FeedbackSources,
  type MappedFeedback,
  type MatchConfidence,
  mapFeedback,
  ruleEvidence,
} from "../learn/feedback-map.js";
import {
  applyModelMatches,
  feedbackModelJsonSchema,
  feedbackModelPrompt,
  modelCandidates,
} from "../learn/feedback-model.js";
import {
  type FeedbackImage,
  feedbackSlug,
  readFeedbackInput,
} from "../learn/feedback-read.js";
import {
  type FeedbackLearned,
  recordFeedbackMisses,
} from "../learn/feedback-record.js";
import { feedbackBody, feedbackKey } from "../learn/feedback-split.js";
import {
  type FeedbackDestination,
  type FeedbackTicketOutcome,
  type FeedbackTracker,
  feedbackLedgerPath,
  feedbackTicketTitle,
  fileFeedbackTickets,
  renderFeedbackTicket,
  resolveFeedbackDestination,
} from "../learn/feedback-tickets.js";
import { readRunEvidence } from "../learn/misses.js";
import { atomicWrite } from "../learn/write.js";
import { storedRunsNewestFirst } from "../review/artifacts.js";
import { findCatalogLineage, loadReviewCatalog } from "../review/catalog.js";
import { physicalPath } from "../tickets/target.js";
import { validateProject } from "../validation.js";
import { NIGHTLY_DEFAULT_LABELS } from "./nightly.js";

export type FeedbackDependencies = {
  /** Replaces the configured provider for `--model` (tests). */
  invoke?: TriageInvoker | undefined;
  /** Replaces the rule docs and released fixes matched against (tests). */
  knowledge?: FeedbackKnowledge | undefined;
  /** The environment the tracker and provider see; defaults to `process.env`. */
  environment?: NodeJS.ProcessEnv | undefined;
  clock?: (() => Date) | undefined;
};

export type FeedbackResultItem = {
  id: string;
  source: string;
  line: number;
  section?: string | undefined;
  key: string;
  quote: string;
  text: string;
  images: FeedbackImage[];
  refs: { flows: string[]; states: string[] };
  outcome: MappedFeedback["outcome"];
  confidence: MatchConfidence;
  via: MappedFeedback["via"];
  evidence: FeedbackEvidence;
  /**
   * A low-confidence deterministic match: too weak to rely on, so the item
   * is recorded and ticketed like a miss, with its possible evidence shown.
   */
  unconfirmed?: true | undefined;
  learned?: FeedbackLearned | undefined;
  ticket?:
    | FeedbackTicketOutcome
    | { status: "draft"; path: string }
    | undefined;
};

export type FeedbackResult = {
  dryRun: boolean;
  input: string;
  knowledge: {
    source: "bundled" | "repository" | "unavailable" | "injected";
    rules: number;
    fixes: number;
  };
  counts: {
    covered: number;
    decided: number;
    fixed: number;
    miss: number;
    notUi: number;
    /** Low-confidence matches recorded and ticketed like misses. */
    unconfirmed: number;
  };
  items: FeedbackResultItem[];
  summaryPath?: string | undefined;
  draftsDirectory?: string | undefined;
  filing?:
    | {
        tracker: "autobuild" | "directory";
        destination: string;
        triageState?: string | undefined;
        ledgerPath: string;
      }
    | undefined;
  model?:
    | {
        used: boolean;
        accepted: number;
        rejected: number;
        warning?: string | undefined;
      }
    | undefined;
};

type Validated = Awaited<ReturnType<typeof validateProject>>;

/** The decisions, the newest reviewed run's evidence and the flows. */
async function collectFeedbackSources(
  validated: Validated,
  knowledge: FeedbackKnowledge,
): Promise<FeedbackSources> {
  const { projectDirectory } = validated;
  const entries = await readNamedDecisionLogEntries(projectDirectory);
  const decided = [
    ...judgments(entries).map((entry) => ({
      findingId: entry.findingId,
      fingerprint: entry.fingerprint,
      decision: entry.decision,
      reason: entry.reason,
    })),
    ...acknowledgements(entries)
      .filter((entry) => entry.decision === "acknowledge")
      .map((entry) => ({
        findingId: entry.findingId,
        fingerprint: entry.fingerprint,
        decision: "acknowledge" as const,
        reason: entry.note ?? entry.reference,
      })),
  ];
  const catalog =
    decided.length === 0
      ? undefined
      : await loadReviewCatalog({ project: projectDirectory }).catch(
          () => undefined,
        );
  const decisions: DecisionText[] = decided.map((decision) => {
    let finding = "";
    if (catalog !== undefined)
      try {
        const latest = findCatalogLineage(catalog, decision.findingId).latest
          .finding;
        finding = `${latest.explanation} ${latest.rule ?? latest.category}`;
      } catch {
        /* A decision about a finding no stored run holds matches on its reason. */
      }
    return {
      ...decision,
      ...(decision.reason === undefined ? {} : { reason: decision.reason }),
      text: `${decision.reason ?? ""} ${finding}`.trim(),
    };
  });
  const reports = join(projectDirectory, ".idiom", "reports");
  let latestRun: FeedbackSources["latestRun"];
  for (const runId of await storedRunsNewestFirst(reports)) {
    const evidence = await readRunEvidence(join(reports, runId), runId);
    if (evidence !== undefined) {
      latestRun = { runId, evidence };
      break;
    }
  }
  return {
    rules: knowledge.rules,
    fixes: knowledge.fixes,
    decisions,
    ...(latestRun === undefined ? {} : { latestRun }),
    flows: validated.flows,
  };
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * `idiom learn --feedback <file|dir>`: split written feedback into items,
 * map each to covered, decided, fixed, miss or not-ui with its evidence,
 * record misses as human-found misses, and draft or file a triage ticket per
 * miss. Never promotes a ticket, never writes law or configuration.
 */
export async function learnFeedbackCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  path: string;
  flow?: string | undefined;
  dryRun?: boolean | undefined;
  fileTickets?: boolean | undefined;
  tracker?: FeedbackTracker | undefined;
  out?: string | undefined;
  triageState?: string | undefined;
  model?: boolean | undefined;
  dependencies?: FeedbackDependencies | undefined;
}): Promise<FeedbackResult> {
  const cwd = options.cwd ?? process.cwd();
  const dryRun = options.dryRun === true;
  const validated = await validateProject({
    project: options.project,
    cwd: options.cwd,
  });
  const { projectDirectory, project } = validated;
  if (
    options.flow !== undefined &&
    !validated.flows.some((record) => record.flow.id === options.flow)
  )
    throw new IdiomError(`no flow ${JSON.stringify(options.flow)}`);
  const dependencies = options.dependencies ?? {};
  const environment = dependencies.environment ?? process.env;
  const clock = dependencies.clock ?? (() => new Date());
  const input = await readFeedbackInput({
    input: options.path,
    cwd,
    projectDirectory,
  });
  const stateDirectory = validated.stateProjectDirectory ?? projectDirectory;
  const labels = [
    ...new Set([
      ...(project.nightly?.labels ?? NIGHTLY_DEFAULT_LABELS),
      "feedback",
    ]),
  ];
  // Resolve the destination before any write: a bad one records nothing.
  let destination: FeedbackDestination | undefined;
  if (options.fileTickets === true)
    destination = await resolveFeedbackDestination({
      projectDirectory,
      tracker: options.tracker ?? "auto",
      out: options.out,
      cwd,
      triageState: options.triageState,
      environment,
    });

  const loaded =
    dependencies.knowledge === undefined
      ? loadFeedbackKnowledge()
      : { ...dependencies.knowledge, source: "injected" as const };
  const sources = await collectFeedbackSources(validated, loaded);
  const resolutions = input.items.map((item) =>
    resolveFeedbackLabels(item.labels, validated.flows, options.flow),
  );
  const texts = input.items.map((item) => feedbackBody(item.text));
  let mapped = mapFeedback(
    input.items.map((item, index) => ({
      id: item.id,
      text: item.text,
      refs: resolutions[index]?.refs,
    })),
    sources,
  );

  let model: FeedbackResult["model"];
  if (options.model === true) {
    const asked = new Set(
      mapped.flatMap((item, index) =>
        item.outcome === "miss" || item.confidence === "low" ? [index] : [],
      ),
    );
    if (asked.size === 0) model = { used: false, accepted: 0, rejected: 0 };
    else {
      const candidates = modelCandidates(sources);
      const invoke =
        dependencies.invoke ??
        createTriageInvoker({
          model: project.model,
          projectDirectory,
          environment,
          schema: feedbackModelJsonSchema as unknown as Record<string, unknown>,
          maxTokens: 4_000,
        });
      try {
        const answer = await invoke(
          feedbackModelPrompt(
            [...asked].map((index) => ({
              index,
              text: texts[index] ?? "",
            })),
            candidates,
          ),
        );
        const applied = applyModelMatches({
          mapped,
          texts,
          asked,
          answer,
          candidates,
          reported: (rule) => ruleEvidence(rule, sources.latestRun),
        });
        mapped = applied.mapped;
        model = {
          used: true,
          accepted: applied.accepted,
          rejected: applied.rejected,
        };
      } catch (error) {
        model = {
          used: false,
          accepted: 0,
          rejected: 0,
          warning: `--model: ${errorText(error)}; kept the deterministic result`,
        };
      }
    }
  }

  const items: FeedbackResultItem[] = input.items.map((item, index) => {
    const map = mapped[index] as MappedFeedback;
    return {
      id: item.id,
      source: item.source,
      line: item.line,
      ...(item.section === undefined ? {} : { section: item.section }),
      key: feedbackKey(item.text),
      quote: map.quote,
      text: item.text,
      images: item.images,
      refs: map.refs,
      outcome: map.outcome,
      confidence: map.confidence,
      via: map.via,
      evidence: map.evidence,
      ...(unconfirmedMatch(map) ? { unconfirmed: true as const } : {}),
    };
  });
  // Misses, and matches too weak to rely on, are recorded and ticketed.
  const misses = items
    .map((item, index) => ({
      item,
      source: input.items[index],
      labelled: resolutions[index],
    }))
    .filter(({ item }) => item.outcome === "miss" || item.unconfirmed === true);
  const learned = await recordFeedbackMisses({
    projectDirectory,
    flows: validated.flows,
    flowId: options.flow,
    misses: misses.map(({ item, source, labelled }) => ({
      item: source as NonNullable<typeof source>,
      key: item.key,
      confidence: item.confidence,
      labelled,
    })),
    dryRun,
    clock,
  });
  misses.forEach(({ item }, index) => {
    item.learned = learned[index];
  });

  const entryOf = (item: FeedbackResultItem) =>
    item.learned !== undefined && "entry" in item.learned
      ? item.learned.entry
      : undefined;
  const reportDirectory = join(
    projectDirectory,
    ".idiom",
    "reports",
    "feedback",
    feedbackSlug(input),
  );
  const result: FeedbackResult = {
    dryRun,
    input: options.path,
    knowledge: {
      source: loaded.source,
      rules: loaded.rules.length,
      fixes: loaded.fixes.length,
    },
    counts: {
      covered: items.filter((item) => item.outcome === "covered").length,
      decided: items.filter((item) => item.outcome === "decided").length,
      fixed: items.filter((item) => item.outcome === "fixed").length,
      miss: items.filter((item) => item.outcome === "miss").length,
      notUi: items.filter((item) => item.outcome === "not-ui").length,
      unconfirmed: items.filter((item) => item.unconfirmed === true).length,
    },
    items,
    ...(model === undefined ? {} : { model }),
  };

  if (destination !== undefined) {
    const ledgerPath = feedbackLedgerPath(stateDirectory);
    // Tracker paths are physical (symlinks resolved): show them against the
    // physical project directory so they read as project-relative.
    const physicalProject = await physicalPath(projectDirectory);
    const outcomes = await fileFeedbackTickets({
      requests: misses.map(({ item, source }) => ({
        key: item.key,
        title: feedbackTicketTitle(item.text),
        body: renderFeedbackTicket({
          item: source as NonNullable<typeof source>,
          key: item.key,
          entry: entryOf(item),
          possible: possibleMatch(item),
          labels,
          frontMatter: destination.kind === "directory",
        }),
        flows: entryOf(item) === undefined ? [] : [entryOf(item)?.flow ?? ""],
      })),
      destination,
      projectDirectory: physicalProject,
      ledgerPath,
      labels,
      dryRun,
      now: clock,
    });
    misses.forEach(({ item }, index) => {
      item.ticket = outcomes[index];
    });
    result.filing = {
      tracker: destination.kind,
      destination:
        destination.kind === "directory"
          ? relative(physicalProject, destination.outputDirectory).startsWith(
              "..",
            )
            ? destination.outputDirectory
            : relative(physicalProject, destination.outputDirectory)
          : `autobuild ${destination.triageState}`,
      ...(destination.kind === "autobuild"
        ? { triageState: destination.triageState }
        : {}),
      ledgerPath: relative(projectDirectory, ledgerPath),
    };
  }

  if (!dryRun) {
    await mkdir(reportDirectory, { recursive: true });
    if (destination === undefined && misses.length > 0) {
      const drafts = join(reportDirectory, "tickets");
      await mkdir(drafts, { recursive: true });
      for (const { item, source } of misses) {
        // A directory's items are numbered per file: prefix the file's name.
        const prefix =
          input.kind === "file"
            ? ""
            : `${feedbackSlug({ ...input, kind: "file", path: item.source })}-`;
        const name = `${prefix}${item.id}.md`;
        const path = join(drafts, name);
        await atomicWrite(
          path,
          renderFeedbackTicket({
            item: source as NonNullable<typeof source>,
            key: item.key,
            entry: entryOf(item),
            possible: possibleMatch(item),
            labels,
            frontMatter: true,
          }),
        );
        item.ticket = {
          status: "draft",
          path: relative(projectDirectory, path),
        };
      }
      result.draftsDirectory = relative(projectDirectory, drafts);
    }
    const summaryPath = join(reportDirectory, "summary.md");
    result.summaryPath = relative(projectDirectory, summaryPath);
    await atomicWrite(
      join(reportDirectory, "summary.json"),
      `${JSON.stringify(result, null, 2)}\n`,
    );
    await atomicWrite(summaryPath, `${renderLearnFeedback(result)}\n`);
  }
  return result;
}

/** A low-confidence match made by text matching, not confirmed by a model. */
function unconfirmedMatch(map: MappedFeedback): boolean {
  return (
    map.via === "deterministic" &&
    map.confidence === "low" &&
    map.outcome !== "miss" &&
    map.outcome !== "not-ui"
  );
}

/** The weak match an unconfirmed item's ticket names, for whoever triages it. */
function possibleMatch(item: FeedbackResultItem): string | undefined {
  return item.unconfirmed === true
    ? `${item.outcome} by ${matchText(item.evidence)}`
    : undefined;
}

/** What was recorded and drafted or filed for an item, if anything. */
function actionText(item: FeedbackResultItem): string {
  const learned = item.learned;
  const recorded =
    learned === undefined
      ? ""
      : learned.status === "unplaced"
        ? `not recorded — ${learned.reason}`
        : learned.status !== "existing" &&
            learned.entry.placement?.via === "state"
          ? `${learned.id} — ${learned.placement}`
          : `${learned.id}${learned.status === "existing" ? " (already recorded)" : ""} (${learned.flow}/${learned.state})`;
  const ticket = item.ticket;
  const filed =
    ticket === undefined
      ? ""
      : ticket.status === "draft"
        ? `draft ${ticket.path}`
        : `${ticket.status === "would-file" ? "would file" : ticket.status === "created" ? "filed" : "already filed"} ${ticket.ticket}`;
  return [recorded, filed].filter((part) => part !== "").join("; ");
}

function evidenceText(item: FeedbackResultItem): string {
  if (item.evidence.kind === "none") return actionText(item);
  const match = matchText(item.evidence);
  if (item.unconfirmed !== true) return match;
  const action = actionText(item);
  return `${match} (low confidence; unconfirmed${action === "" ? "" : `, so recorded like a miss: ${action}`})`;
}

function matchText(evidence: FeedbackEvidence): string {
  switch (evidence.kind) {
    case "rule":
      return `rule ${evidence.rule}${
        evidence.reportedInLatestRun === null
          ? " (no reviewed run stored)"
          : evidence.reportedInLatestRun
            ? ` (reported in run ${evidence.runId})`
            : ` (not reported in run ${evidence.runId})`
      }`;
    case "decision":
      return `decision ${evidence.decision} ${evidence.findingId}${evidence.reason === undefined ? "" : ` — ${JSON.stringify(evidence.reason)}`}`;
    case "fix":
      return `CHANGELOG ${evidence.version}: ${evidence.title}`;
    case "not-ui":
      return evidence.reason;
    case "none":
      return "no match";
  }
}

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

export function renderLearnFeedback(result: FeedbackResult): string {
  const { counts } = result;
  const lines = [
    `Feedback: ${plural(result.items.length, "item")} — ${counts.covered} covered, ${counts.decided} decided, ${counts.fixed} fixed, ${counts.miss} miss, ${counts.notUi} not-ui${counts.unconfirmed === 0 ? "" : ` (${counts.unconfirmed} low-confidence match${counts.unconfirmed === 1 ? "" : "es"} recorded like ${counts.unconfirmed === 1 ? "a miss" : "misses"})`}.`,
  ];
  if (result.knowledge.source === "unavailable")
    lines.push(
      "Rule docs and changelog were unavailable; nothing could match as covered or fixed.",
    );
  if (result.model?.warning !== undefined) lines.push(result.model.warning);
  else if (result.model?.used)
    lines.push(
      `Model: ${result.model.accepted} match${result.model.accepted === 1 ? "" : "es"} accepted, ${result.model.rejected} rejected.`,
    );
  const width = Math.max(...result.items.map((item) => item.id.length), 6);
  for (const item of result.items) {
    const where = result.items.some((other) => other.source !== item.source)
      ? `${item.source}#`
      : "";
    lines.push(
      `${`${where}${item.id}`.padEnd(width)}  ${item.outcome.padEnd(7)}  ${JSON.stringify(item.quote)}  ${evidenceText(item)}${item.confidence === "low" && item.unconfirmed !== true ? " (low confidence)" : ""}${item.via === "model" ? " (model)" : ""}`,
    );
  }
  lines.push("");
  if (result.dryRun) {
    if (result.filing !== undefined)
      lines.push(`Would file into ${result.filing.destination}.`);
    lines.push("Dry run: no files changed.");
    return lines.join("\n");
  }
  if (result.summaryPath !== undefined)
    lines.push(`Summary: ${result.summaryPath}`);
  if (result.draftsDirectory !== undefined)
    lines.push(
      `Ticket drafts: ${result.draftsDirectory} (file them with --file-tickets).`,
    );
  if (result.filing !== undefined)
    lines.push(
      `Filed into ${result.filing.destination}; nothing was promoted.`,
    );
  lines.push(
    "Commit .idiom/learned.jsonl, .idiom/feedback-tickets.json and .idiom/proposals/states/.",
  );
  return lines.join("\n");
}
