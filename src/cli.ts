import {
  Command,
  CommanderError,
  InvalidArgumentError,
  Option,
} from "commander";
import {
  baselineStaleWarning,
  renderBaselineComparison,
} from "./baseline/render.js";
import { renderAsk } from "./brief/ask.js";
import { gateJson, renderGate } from "./brief/gate.js";
import {
  briefInstructionLines,
  offerBriefInstruction,
} from "./brief/instruction.js";
import { lintJson, renderLint } from "./brief/lint.js";
import { devServerWarning } from "./capture/dev-server.js";
import { parsePort } from "./capture/port.js";
import type { CaptureDependencies } from "./capture/run.js";
import {
  combineCheckTimings,
  renderGateTimingLine,
  renderTimingLine,
  renderTimings,
} from "./capture/timings.js";
import {
  advanceFailed,
  advanceFailureLines,
  baselineAdvanceCommand,
  baselineRebaseCommand,
  baselineRecordCommand,
  renderBaselineAdvance,
  renderBaselineRebase,
  renderBaselineRecord,
  renderBaselineTiming,
} from "./commands/baseline.js";
import { bisectCommand } from "./commands/bisect.js";
import {
  BRIEF_LIST_ARRAY_REMOVED,
  type BriefDependencies,
  briefAttachCommand,
  briefAttachJson,
  briefComparablesCommand,
  briefDecideCommand,
  briefDecideJson,
  briefExportCommand,
  briefExportJson,
  briefGateCommand,
  briefLintCommand,
  briefListCommand,
  briefPlanCommand,
  briefRecordCommand,
  briefRecordJson,
  briefResearchCommand,
  briefShowCommand,
  briefTriageCommand,
  renderBriefAttach,
  renderBriefDecide,
  renderBriefExport,
  renderBriefLint,
  renderBriefList,
  renderBriefResearch,
  renderComparableResearch,
} from "./commands/brief.js";
import { captureCommand } from "./commands/capture.js";
import { checkCommand, renderCheckSummary } from "./commands/check.js";
import {
  type ChangedCheckResult,
  checkChanged,
  renderChangedSelection,
} from "./commands/check-changed.js";
import { checkGate, integrityConditions } from "./commands/check-gate.js";
import {
  aggregateProbeCoverage,
  changedCheckJson,
  checkJson,
  gatePlanOnlyJson,
  gateRunJson,
  gateSkipJson,
} from "./commands/check-json.js";
import { compareCommand } from "./commands/compare.js";
import {
  type ContextDependencies,
  contextCommand,
} from "./commands/context.js";
import {
  coverageCommand,
  renderCoverage,
  stateCoverageCommand,
} from "./commands/coverage.js";
import {
  contractRemovalCommand,
  type DecideDependencies,
  decideCommand,
  ratifyCommand,
  repeatedChangeCommand,
} from "./commands/decide.js";
import { addDesignCommand } from "./commands/design.js";
import {
  renderDoctorReport,
  renderGateDoctor,
  runDoctor,
  runGateDoctor,
} from "./commands/doctor.js";
import {
  type EscalationsDependencies,
  escalationsCommand,
} from "./commands/escalations.js";
import {
  type ExploreDependencies,
  exploreCommand,
} from "./commands/explore.js";
import { exploreResolveCommand } from "./commands/explore-resolve.js";
import { fixCommand } from "./commands/fix.js";
import {
  gatedEntries,
  gateExit,
  handleErrored,
  handleVerdict,
} from "./commands/gate-exit.js";
import {
  type Confirmation,
  defaultConfirmation,
  initProject,
  initSummaryLines,
} from "./commands/init.js";
import { offerAgentSetup } from "./commands/init-agent.js";
import {
  initValidate,
  initValidateProblem,
  renderInitValidate,
} from "./commands/init-validate.js";
import { instructionCommand } from "./commands/instruction.js";
import { type LearnDependencies, learnCommand } from "./commands/learn.js";
import {
  learnCorrectionsCommand,
  renderLearnCorrections,
} from "./commands/learn-corrections.js";
import {
  learnFeedbackCommand,
  renderLearnFeedback,
} from "./commands/learn-feedback.js";
import {
  learnConfirmCommand,
  learnHarvestCommand,
  renderConfirm,
  renderHarvest,
} from "./commands/learn-harvest.js";
import {
  learnImportCommand,
  learnReplayCommand,
  renderLearnImport,
  renderLearnReplay,
  replayUnmeasuredMessage,
} from "./commands/learn-import.js";
import {
  learnCoveredCommand,
  learnFixtureCommand,
  learnListCommand,
  renderLearnList,
} from "./commands/learn-misses.js";
import { nightlyCommand, renderNightly } from "./commands/nightly.js";
import { quickCommand } from "./commands/quick.js";
import { receiptCommand } from "./commands/receipt.js";
import { type RecordDependencies, recordCommand } from "./commands/record.js";
import {
  addReferenceCommand,
  listReferencesCommand,
  removeReferenceCommand,
} from "./commands/reference.js";
import { reportCommand } from "./commands/report.js";
import { pageReviewCommand, reviewCommand } from "./commands/review.js";
import { type RulingDependencies, rulingCommand } from "./commands/ruling.js";
import { scorecardCommand } from "./commands/scorecard.js";
import { type StartDependencies, startCommand } from "./commands/start.js";
import { steerCommand } from "./commands/steer.js";
import { renderSweepSummary, sweepCommand } from "./commands/sweep.js";
import { systemCommand } from "./commands/system.js";
import { clusterTicketsCommand, ticketsCommand } from "./commands/tickets.js";
import { renderTurnEnd, turnEndCommand } from "./commands/turn-end.js";
import {
  projectFilesFailed,
  projectFilesRefused,
  renderUpgrade,
  upgradeCommand,
  upgradeFailed,
  upgradeHintLine,
} from "./commands/upgrade.js";
import { validateCommand } from "./commands/validate.js";
import { verifyCommand } from "./commands/verify.js";
import { probeReachLine } from "./coverage/probe.js";
import { renderStateCoverage } from "./coverage/states.js";
import type { CritiqueProcessRunner } from "./critique/process.js";
import { digestFlows } from "./digest/build.js";
import { renderDigest } from "./digest/render.js";
import { renderTrend } from "./digest/trend.js";
import {
  DecisionNeeded,
  DeferredCheck,
  IdiomError,
  RUN_FAILURE_EXIT_CODE,
  RunFailure,
  UnattendedFailure,
} from "./errors.js";
import { severityGateEligible } from "./findings/gate.js";
import { planFromRun } from "./fix/from.js";
import { writeHandoffRound } from "./fix/handoff/write.js";
import { renderFixSummary } from "./fix/report.js";
import type { FixDependencies } from "./fix/run.js";
import type { GenerateFlow } from "./flows/generate.js";
import { gateVerdict, renderGatePlan } from "./gate/render.js";
import { applyHelp } from "./help.js";
import { EXIT_CODES, jsonPayload } from "./interface/version.js";
import { correctionSettings } from "./learn/corrections/origin.js";
import { claimBatch, renderCorrections } from "./learn/corrections/present.js";
import { humanFoundLine, summarizeMisses } from "./learn/misses.js";
import { commandFacts } from "./maintainer-report/collect.js";
import { setReportConsent, showReport } from "./maintainer-report/command.js";
import {
  consentLine,
  offerReportConsent,
} from "./maintainer-report/consent.js";
import {
  createReportSession,
  type MaintainerReportDependencies,
  type ReportSession,
} from "./maintainer-report/session.js";
import { bareInvocation, nextSteps } from "./next/index.js";
import { renderNext } from "./next/render.js";
import type { NextDependencies } from "./next/signals.js";
import { nightlySchedule } from "./nightly/schedule.js";
import {
  findOptionalProjectDirectory,
  findProjectDirectory,
  resolveProjectArgument,
} from "./project.js";
import {
  describeQuickCaptureFailures,
  QuickCaptureFailed,
  quickCaptureAdvice,
} from "./quick/failures.js";
import { interactionTail } from "./quick/interaction.js";
import type { QuickDependencies } from "./quick/run.js";
import { createRateHint, type RateHint } from "./rate/hint.js";
import { type RateDependencies, rateRun } from "./rate/run.js";
import { recordGateReceipt } from "./receipt/build.js";
import { withRecordNotes } from "./records/unknown.js";
import type { ReferenceDependencies } from "./references/run.js";
import type { OpenReportDependencies } from "./report/open.js";
import { advisoryCount } from "./review/advisory.js";
import type { PageReviewDependencies } from "./review/page.js";
import type { ReviewOutcome } from "./review/report.js";
import type { ReviewDependencies } from "./review/run.js";
import { type PageFocusArea, pageFocusAreas } from "./schemas/finding.js";
import {
  type CritiqueProvider,
  type StressProfile,
  stressProfiles,
} from "./schemas/project.js";
import {
  SETUP_AGENTS,
  type SetupAgent,
  type SetupAgentLauncher,
} from "./setup/agents.js";
import { collectSetupFacts } from "./setup/facts.js";
import { setupPrompt } from "./setup/prompt.js";
import type { UpgradeDependencies } from "./skills/upgrade.js";
import type { SteerDependencies } from "./steer/run.js";
import { isSteerVerb, steerVerbs } from "./steer/types.js";
import { isStressProfile } from "./stress/select.js";
import type { SystemRunDependencies } from "./system/run.js";
import { renderClusterTicketsResult } from "./tickets/emit.js";
import {
  breakingConditions,
  type ClearedScope,
  type Condition,
  ConditionsRaised,
  conditionLine,
  integrityCleared,
} from "./unattended/condition.js";
import { reportConditions } from "./unattended/file.js";
import {
  checkForUpdate,
  renderUpdateNotice,
  type UpdateCheckDependencies,
  type UpdateNotice,
} from "./update/notice.js";
import {
  type SelfUpdateDependencies,
  selfUpdate,
} from "./update/self-update.js";
import { validateProject } from "./validation.js";
import type { VerifyDependencies } from "./verify/run.js";
import { IDIOM_VERSION_DISPLAY } from "./version.js";
import { renderWatchEvent, runWatch, WATCH_MIN_POLL_MS } from "./watch/loop.js";
import {
  installWatchService,
  serviceInstallCommands,
  uninstallWatchService,
  watchService,
} from "./watch/service.js";
import { WIRING_SURFACES, type WiringDependencies } from "./wiring/types.js";

export type ProgramDependencies = {
  start?: StartDependencies;
  cwd?: string;
  stdout?: (message: string) => void;
  stderr?: (message: string) => void;
  confirm?: Confirmation;
  generateFlows?: GenerateFlow;
  capture?: CaptureDependencies;
  reference?: ReferenceDependencies;
  review?: ReviewDependencies;
  decide?: DecideDependencies;
  /** Test seam for the integrity check (gate, decide --ratify, doctor). */
  integrity?: {
    actor?: import("./decisions/actor.js").ActorDependencies | undefined;
    vendored?:
      | import("./integrity/vendored.js").VendoredDependencies
      | undefined;
  };
  bisect?: import("./attribution/bisect.js").BisectDependencies;
  /** Test seam for baseline advance: the base capture and lock timing. */
  baselineAdvance?: {
    capture?: typeof import("./baseline/base.js").captureBaseRecord;
    lock?: Partial<import("./baseline/lock.js").LockOptions>;
  };
  /** Test seam for nightly: the per-flow check, clock and environment. */
  nightly?: import("./commands/nightly.js").NightlyOptions["dependencies"];
  /** Test seam for watch: its steps, clock, sleep and the service manager. */
  watch?:
    | (import("./watch/loop.js").WatchOptions["dependencies"] & {
        platform?: NodeJS.Platform | undefined;
        home?: string | undefined;
        uid?: number | undefined;
        run?: import("./watch/service.js").ServiceRun | undefined;
      })
    | undefined;
  /** Test seam for escalations: the `ab` runner, environment, clock and lock. */
  escalations?: EscalationsDependencies;
  brief?: BriefDependencies;
  /** Test seam for record: browser launch, scripted driving and server. */
  record?: RecordDependencies;
  explore?: ExploreDependencies;
  ruling?: RulingDependencies;
  learn?: LearnDependencies;
  /** Test seam for correction learning: clock, Git reader and actor. */
  corrections?: import("./commands/learn-corrections.js").CorrectionsDependencies;
  verify?: VerifyDependencies;
  report?: OpenReportDependencies;
  context?: ContextDependencies;
  /** Test seam for turn-end: the check, quick, fetch and environment. */
  turnEnd?: import("./agent/turn-end.js").TurnEndDependencies;
  quick?: QuickDependencies;
  fix?: FixDependencies;
  page?: PageReviewDependencies;
  system?: SystemRunDependencies;
  upgrade?: UpgradeDependencies;
  /** Test seam for upgrade's CLI step: install detection, registry, runners. */
  selfUpdate?: SelfUpdateDependencies;
  updateCheck?: UpdateCheckDependencies;
  /** Test seam for reports to the maintainers: fetch, environment, clock, queue. */
  maintainerReport?: MaintainerReportDependencies;
  /** Test seam for init wiring: selection, PATH/Git lookups, write hook. */
  wiring?: WiringDependencies;
  /** Test seam for a bare `idiom`: the probe, clock, terminal and git reader. */
  next?: NextDependencies;
  /** Test seam for steer: the snapshot it plans from, and the clock. */
  steer?: SteerDependencies;
  /** Test seam for rate and its hint: terminals, environment, key reader. */
  rate?: RateDependencies & { stderrIsTTY?: boolean | undefined };
  /** Test seam for agent-led setup after init: probe runner, launcher, environment. */
  setupAgent?: {
    probe?: CritiqueProcessRunner;
    launch?: SetupAgentLauncher;
    environment?: NodeJS.ProcessEnv;
  };
};

/** Commands that tell people a newer Idiom exists. */
const UPDATE_NOTICE_COMMANDS = new Set(["init", "check", "review", "doctor"]);

/**
 * The update check for one invocation: started before the action so a cold
 * fetch overlaps the command's work, rendered by `run()` after all output.
 */
type UpdateNotices = {
  start(project: string | undefined, json: boolean): void;
  /** Spreads `update` into a JSON result only when a newer version exists. */
  withUpdate<T extends object>(
    value: T,
  ): Promise<T | (T & { update: UpdateNotice })>;
  finish(write: (message: string) => void): Promise<void>;
  /** Waits out a started check, cache write included, without rendering. */
  settled(): Promise<void>;
};

function createUpdateNotices(dependencies: ProgramDependencies): UpdateNotices {
  let pending: Promise<UpdateNotice | undefined> | undefined;
  let json = false;
  return {
    start(project, jsonMode) {
      json = jsonMode;
      pending ??= checkForUpdate({
        ...dependencies.updateCheck,
        project,
        cwd: dependencies.cwd,
      });
    },
    async withUpdate(value) {
      const update = await pending;
      return update === undefined ? value : { ...value, update };
    },
    async finish(write) {
      if (pending === undefined || json) return;
      const notice = await pending;
      if (notice !== undefined) write(renderUpdateNotice(notice));
    },
    async settled() {
      await pending;
    },
  };
}

type SharedOptions = { project?: string };

function lineWriter(
  write: (message: string) => void,
): (message: string) => void {
  return (message) => write(message.endsWith("\n") ? message : `${message}\n`);
}

/**
 * With --json, a run that could not happen still prints machine-readable
 * output on stdout; the failure is then rethrown for stderr and the exit code.
 */
class PartialCheckFailure extends Error {}

async function withFailureJson<T>(
  json: boolean | undefined,
  flow: string | undefined,
  writeOut: (message: string) => void,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (json === true && error instanceof RunFailure)
      writeOut(
        jsonPayload({
          ...(flow === undefined ? {} : { flow }),
          failure: error.failureJson(),
        }),
      );
    throw error;
  }
}

/** --focus values, space- or comma-separated, checked against the known areas. */
function writeFallbackWarning(
  writeErr: (message: string) => void,
  outcome: ReviewOutcome,
): void {
  if (outcome.kind === "full" && outcome.fallback !== undefined)
    writeErr(
      `Warning: Model critique used fallback provider ${outcome.fallback.to} after ${outcome.fallback.from} failed: ${outcome.fallback.reason}`,
    );
}

function parseFocus(values: string[] | undefined): PageFocusArea[] | undefined {
  if (values === undefined) return undefined;
  const areas = values.flatMap((value) =>
    value
      .split(",")
      .map((area) => area.trim())
      .filter((area) => area !== ""),
  );
  for (const area of areas)
    if (!(pageFocusAreas as readonly string[]).includes(area))
      throw new IdiomError(
        `unknown --focus area ${JSON.stringify(area)}; choose from ${pageFocusAreas.join(", ")}`,
      );
  return areas as PageFocusArea[];
}

function parsePositiveInt(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 1)
    throw new InvalidArgumentError("must be a positive integer");
  return parsed;
}

function parseNonNegativeInt(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed))
    throw new InvalidArgumentError("must be a non-negative integer");
  return parsed;
}

/** `90s`, `3m`, `2m30s`, `180000ms`, or bare milliseconds; always positive. */
// Shared by init and upgrade, so the surface ids stay one list.
function skipWiringOption(): Option {
  return new Option(
    "--skip-wiring <surface>",
    "leave one wiring surface unchanged (repeatable)",
  )
    .choices(WIRING_SURFACES)
    .argParser((value: string, previous: string[] = []) => {
      if (!(WIRING_SURFACES as readonly string[]).includes(value))
        throw new InvalidArgumentError(
          `Allowed choices are ${WIRING_SURFACES.join(", ")}.`,
        );
      return [...previous, value];
    });
}

export function parseDuration(value: string): number {
  const trimmed = value.trim();
  let ms: number;
  if (/^\d+$/.test(trimmed)) ms = Number(trimmed);
  else {
    const match = /^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+)s)?(?:(\d+)ms)?$/.exec(
      trimmed,
    );
    if (!match || trimmed === "")
      throw new InvalidArgumentError(
        "must be a duration such as 90s, 3m, 2m30s or 180000ms",
      );
    const [, hours, minutes, seconds, millis] = match;
    ms =
      Number(hours ?? 0) * 3_600_000 +
      Number(minutes ?? 0) * 60_000 +
      Number(seconds ?? 0) * 1000 +
      Number(millis ?? 0);
  }
  if (!Number.isSafeInteger(ms) || ms < 1)
    throw new InvalidArgumentError("must be a positive duration");
  return ms;
}

function parsePortOption(value: string): number {
  return parsePort(value, "--port");
}

function parseMaxFindings(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1)
    throw new IdiomError(
      `--max-findings must be a positive integer; received ${JSON.stringify(value)}`,
    );
  return parsed;
}

export function createProgram(
  dependencies: ProgramDependencies = {},
  notices: UpdateNotices = createUpdateNotices(dependencies),
  reports?: ReportSession,
  rateHint?: RateHint,
): Command {
  const writeOut = lineWriter(
    dependencies.stdout ?? ((message) => process.stdout.write(message)),
  );
  const writeErr = lineWriter(
    dependencies.stderr ?? ((message) => process.stderr.write(message)),
  );
  const captureDependencies = (
    supplied?: CaptureDependencies,
  ): CaptureDependencies => {
    const callbacks = new Set([
      dependencies.capture?.onProbeProgress,
      supplied?.onProbeProgress,
    ]);
    const leftoverCallbacks = new Set([
      dependencies.capture?.onLeftoverServer,
      supplied?.onLeftoverServer,
    ]);
    return {
      ...dependencies.capture,
      ...supplied,
      onLifecycleDiagnostic: (message) => {
        for (const callback of new Set([
          dependencies.capture?.onLifecycleDiagnostic,
          supplied?.onLifecycleDiagnostic,
        ]))
          callback?.(message);
        writeErr(message);
      },
      onLeftoverServer: (message) => {
        for (const callback of leftoverCallbacks) callback?.(message);
        writeErr(message);
      },
      onProbeProgress: (event) => {
        for (const callback of callbacks) callback?.(event);
        writeErr(
          `Probe ${event.state ?? "pending"}/${event.viewport ?? "pending"}/${event.colorScheme ?? "pending"}: ${event.completed} done; ${event.selector} (${event.phase})`,
        );
      },
    };
  };
  const reviewDependencies: ReviewDependencies = {
    ...dependencies.review,
    capture: captureDependencies(dependencies.review?.capture),
  };
  const program = new Command()
    .name("idiom")
    .description("A repo-native design acceptance loop for product UI")
    .version(IDIOM_VERSION_DISPLAY)
    .addOption(new Option("--project <dir>", "target project directory"))
    .configureOutput({ writeOut, writeErr });
  const { withUpdate } = notices;
  /** init and upgrade ask once; a failure here never fails either command. */
  const askReportConsent = async (
    projectDirectory: string,
    interactive: boolean,
  ): Promise<void> => {
    try {
      const line = consentLine(
        await offerReportConsent({
          projectDirectory,
          interactive,
          confirm: dependencies.confirm ?? defaultConfirmation,
          env: dependencies.maintainerReport?.env ?? process.env,
        }),
      );
      if (line !== undefined) writeOut(line);
    } catch {}
  };
  program.hook("preAction", (_root, action) => {
    if (reports !== undefined) {
      const names: string[] = [];
      for (
        let command: Command | null = action;
        command !== null && command !== program;
        command = command.parent
      )
        names.unshift(command.name());
      reports.start(
        commandFacts(
          names.join("-"),
          action.parent === program
            ? action.opts<{ gate?: unknown; changed?: unknown }>()
            : {},
        ),
        action.optsWithGlobals<SharedOptions>().project,
      );
    }
    if (action.parent === program)
      rateHint?.start(action.name(), {
        json: action.opts<{ json?: boolean }>().json === true,
        project: action.optsWithGlobals<SharedOptions>().project,
        out: action.opts<{ out?: string }>().out,
      });
    if (action.parent !== program || !UPDATE_NOTICE_COMMANDS.has(action.name()))
      return;
    notices.start(
      action.optsWithGlobals<SharedOptions>().project,
      action.opts<{ json?: boolean }>().json === true,
    );
  });

  program
    .command("start")
    .description(
      "interview for design intent; write PRODUCT.md, DESIGN.md and decisions",
    )
    .option("--json", "print learned facts and questions, or the write report")
    .option(
      "--answers <file>",
      "complete or revise the interview from a reply file",
    )
    .action(async (_options, command: Command) => {
      const options = command.optsWithGlobals<
        SharedOptions & { json?: boolean; answers?: string }
      >();
      await startCommand({
        ...options,
        cwd: dependencies.cwd,
        dependencies: dependencies.start,
        write: writeOut,
      });
    });

  program
    .command("init")
    .description("scaffold PRODUCT.md, DESIGN.md, and .idiom without data loss")
    .option("--yes", "accept scaffold defaults without prompting")
    .option(
      "--flows",
      "generate a site flow from filesystem and running local routes",
    )
    .option("--surface <id>", "project surface for the generated site flow")
    .option(
      "--validate",
      "check that setup is done without changing anything; exits 0 when ready, 2 when not",
    )
    .option(
      "--flow <id>",
      "with --validate: the flow to boot (default: the first flow)",
    )
    .option(
      "--json",
      "with --validate: print { ready, validate, doctor, surfaces }",
    )
    .addOption(
      new Option(
        "--agent <name>",
        "launch this coding agent for setup without asking",
      ).choices(SETUP_AGENTS),
    )
    // Defined after --agent so the default stays undefined: neither flag given.
    .option("--no-agent", "skip agent-led setup")
    .option(
      "--print-setup-prompt",
      "print only the agent setup prompt and exit",
    )
    .option(
      "--wire",
      "on an initialized project, only detect and wire agent files, CI, hooks and Autobuild",
    )
    .option("--dry-run", "print the wiring plan and change nothing")
    .addOption(skipWiringOption())
    .option(
      "--git-hook",
      "opt in to a pre-push idiom check --gate --fail-on blocker in husky or lefthook",
    )
    .option(
      "--nightly",
      "opt in to a scheduled idiom nightly in the generated GitHub workflow",
    )
    .option(
      "--advance-baseline",
      "opt in to a GitHub job that advances the committed baseline on every push to the default branch",
    )
    .option(
      "--design-review",
      "opt in to an Autobuild consent merge rule for tickets labelled design-review",
    )
    .action(async (_options, command: Command) => {
      const local = command.opts<{
        wire?: boolean;
        dryRun?: boolean;
        skipWiring?: string[];
        gitHook?: boolean;
        nightly?: boolean;
        advanceBaseline?: boolean;
        designReview?: boolean;
        yes?: boolean;
        flows?: boolean;
        surface?: string;
        validate?: boolean;
        flow?: string;
        json?: boolean;
        agent?: SetupAgent | false;
        printSetupPrompt?: boolean;
      }>();
      const shared = command.optsWithGlobals<
        SharedOptions & { yes?: boolean }
      >();
      const wiringFlags =
        local.wire === true ||
        local.dryRun === true ||
        local.skipWiring !== undefined ||
        local.gitHook === true ||
        local.nightly === true ||
        local.advanceBaseline === true ||
        local.designReview === true;
      if (
        wiringFlags &&
        (local.validate === true || local.printSetupPrompt === true)
      )
        throw new IdiomError(
          "--wire, --dry-run, --skip-wiring, --git-hook, --nightly, --advance-baseline and --design-review cannot be combined with --validate or --print-setup-prompt",
        );
      if (
        local.wire === true &&
        (local.flows === true ||
          local.surface !== undefined ||
          local.agent !== undefined)
      )
        throw new IdiomError(
          "--wire only wires; it cannot be combined with --flows, --surface, --agent or --no-agent",
        );
      if (
        local.validate === true &&
        (local.yes === true ||
          local.flows === true ||
          local.surface !== undefined ||
          local.agent !== undefined ||
          local.printSetupPrompt === true)
      )
        throw new IdiomError(
          "--validate cannot be combined with --yes, --flows, --surface, --agent, --no-agent or --print-setup-prompt",
        );
      if (
        local.printSetupPrompt === true &&
        (local.yes === true ||
          local.flows === true ||
          local.surface !== undefined ||
          local.agent !== undefined ||
          local.flow !== undefined ||
          local.json === true)
      )
        throw new IdiomError(
          "--print-setup-prompt cannot be combined with other init options",
        );
      if (
        local.validate !== true &&
        (local.flow !== undefined || local.json === true)
      )
        throw new IdiomError("--flow and --json apply only with --validate");
      if (local.validate === true) {
        const report = await initValidate({
          project: shared.project,
          cwd: dependencies.cwd,
          flow: local.flow,
          dependencies: {
            process: dependencies.capture?.process,
            inheritedEnvironment: dependencies.capture?.inheritedEnvironment,
          },
        });
        if (local.json === true) writeOut(jsonPayload(report));
        else for (const line of renderInitValidate(report)) writeOut(line);
        const problem = initValidateProblem(report);
        if (problem !== undefined)
          throw new RunFailure({
            stage: problem.stage,
            cause: problem.cause,
            headline: problem.headline,
            hint: problem.hint,
          });
        return;
      }
      if (local.printSetupPrompt === true) {
        const facts = await collectSetupFacts(
          resolveProjectArgument(shared.project, dependencies.cwd),
        );
        writeOut(setupPrompt(facts));
        return;
      }
      const result = await initProject({
        project: shared.project,
        cwd: dependencies.cwd,
        yes: local.yes,
        flows: local.flows,
        surface: local.surface,
        generateFlows: dependencies.generateFlows,
        confirm: dependencies.confirm,
        write: writeOut,
        wiring: {
          wire: local.wire,
          dryRun: local.dryRun,
          skipWiring: local.skipWiring,
          gitHook: local.gitHook,
          nightly: local.nightly,
          advanceBaseline: local.advanceBaseline,
          designReview: local.designReview,
        },
        wiringDependencies: dependencies.wiring,
      });
      for (const line of initSummaryLines(result)) writeOut(line);
      if (result.mode !== undefined) return;
      const outcome = await offerAgentSetup({
        projectDirectory: result.projectDirectory,
        wiring: result.wiring,
        agent: local.agent,
        yes: local.yes === true,
        interactive:
          dependencies.confirm !== undefined ||
          (process.stdin.isTTY === true && process.stdout.isTTY === true),
        confirm: dependencies.confirm ?? defaultConfirmation,
        write: writeOut,
        environment: dependencies.setupAgent?.environment ?? process.env,
        probe: dependencies.setupAgent?.probe,
        launch: dependencies.setupAgent?.launch,
      });
      if (outcome.kind === "unavailable")
        throw new IdiomError(`--agent ${outcome.agent}: ${outcome.reason}`);
      await askReportConsent(
        result.projectDirectory,
        local.yes !== true &&
          (dependencies.confirm !== undefined ||
            (process.stdin.isTTY === true && process.stdout.isTTY === true)),
      );
    });

  program
    .command("upgrade")
    .description(
      "update the Idiom CLI, then its vendored skills and project file formats, keeping local customization",
    )
    .option("--no-agent", "leave overlapping edits for manual resolution")
    .option(
      "--no-self-update",
      "merge skills without updating the Idiom CLI first",
    )
    .option(
      "--dry-run",
      "report proposed changes without writing or calling a model",
    )
    .option("--json", "print a structured upgrade report")
    .option(
      "--yes",
      "apply every offered wiring change without prompting (prints the same diffs)",
    )
    .addOption(skipWiringOption())
    .action(async (_options, command: Command) => {
      const options = command.optsWithGlobals<
        SharedOptions & {
          agent: boolean;
          selfUpdate: boolean;
          dryRun?: boolean;
          json?: boolean;
          yes?: boolean;
          skipWiring?: string[];
        }
      >();
      const cli = await selfUpdate(
        {
          project: options.project,
          cwd: dependencies.cwd,
          dryRun: options.dryRun,
          selfUpdate: options.selfUpdate,
          // Everything after `node idiom`, global options included. Commander
          // records the parsed argv as `rawArgs` but leaves it out of its types.
          args: (program as Command & { rawArgs: string[] }).rawArgs.slice(2),
          write: options.json ? undefined : writeOut,
        },
        dependencies.selfUpdate,
      );
      if (cli.kind === "failed") {
        if (options.json)
          writeOut(jsonPayload({ cli: { ...cli.cli, error: cli.message } }));
        throw new IdiomError(cli.message);
      }
      if (cli.kind === "handoff") {
        // The replaced CLI already reported; pass its exit code through.
        if (cli.exitCode !== 0)
          throw new CommanderError(
            cli.exitCode,
            "idiom.upgrade-handoff",
            "The updated Idiom CLI's upgrade did not succeed",
          );
        return;
      }
      if (!options.json) for (const line of cli.lines) writeOut(line);
      const report = await upgradeCommand(
        {
          project: options.project,
          cwd: dependencies.cwd,
          agent: options.agent,
          dryRun: options.dryRun,
          interactive:
            options.json !== true &&
            (dependencies.confirm !== undefined ||
              process.stdin.isTTY === true),
          confirm: dependencies.confirm ?? defaultConfirmation,
          // A no-op under --json: --yes prints its diffs only to people.
          write: options.json ? () => {} : writeOut,
          yes: options.yes,
          skipWiring: options.skipWiring,
        },
        dependencies.upgrade,
      );
      const skipped = new Set(options.skipWiring ?? []);
      const briefInstruction = await offerBriefInstruction({
        projectDirectory: report.projectDirectory,
        interactive:
          options.dryRun !== true &&
          (options.yes === true ||
            (options.json !== true &&
              (dependencies.confirm !== undefined ||
                process.stdin.isTTY === true))),
        confirm: options.yes
          ? async () => true
          : (dependencies.confirm ?? defaultConfirmation),
        skip: (path) =>
          (path === "AGENTS.md" && skipped.has("agents")) ||
          (path === "CLAUDE.md" && skipped.has("claude")),
      });
      if (options.json)
        writeOut(jsonPayload({ ...report, cli: cli.cli, briefInstruction }));
      else {
        writeOut(
          [renderUpgrade(report), ...briefInstructionLines(briefInstruction)]
            .filter((text) => text !== "")
            .join("\n"),
        );
        const hint = upgradeHintLine(report, briefInstruction, options);
        if (hint !== undefined) writeOut(hint);
      }
      if (!options.json)
        await askReportConsent(
          report.projectDirectory,
          options.dryRun !== true &&
            options.yes !== true &&
            (dependencies.confirm !== undefined ||
              process.stdin.isTTY === true),
        );
      if (projectFilesRefused(report)) {
        const refused =
          report.projectFiles?.files.filter(
            (file) => file.outcome === "refused",
          ).length ?? 0;
        throw new CommanderError(
          1,
          "idiom.upgrade-newer-format",
          `${refused} project file${refused === 1 ? " uses" : "s use"} a newer format than Idiom ${report.installedVersion} understands; update Idiom, then run idiom upgrade again`,
        );
      }
      if (projectFilesFailed(report))
        throw new CommanderError(
          1,
          "idiom.upgrade-migration-failed",
          "A project file could not be migrated; its original is unchanged",
        );
      if (upgradeFailed(report))
        throw new CommanderError(
          1,
          "idiom.upgrade-conflicted",
          "Skill upgrade has unresolved conflicts",
        );
    });

  program
    .command("mcp")
    .description("serve Idiom tools over MCP stdio")
    .action(async (_options, command: Command) => {
      const { mcpCommand } = await import("./commands/mcp.js");
      await mcpCommand({
        project: command.optsWithGlobals<SharedOptions>().project,
        cwd: dependencies.cwd,
      });
    });

  program
    .command("quick")
    .description("review explicit public URLs without Idiom configuration")
    .argument("<url...>", "one or more HTTP(S) URLs from the same origin")
    .option("--out <dir>", "exact output directory (must not exist)")
    .option(
      "--design <source>",
      "intended design image, HTML file/directory, site URL or Figma frame URL",
    )
    .option(
      "--probe-budget <ms>",
      "per-page interaction probe budget in milliseconds (default 45000)",
    )
    .option("--no-probe", "skip the interaction probe (static review)")
    .option(
      "--json",
      "print report paths, findingCount and the design verdict as JSON",
    )
    .action(
      async (
        urls: string[],
        options: {
          out?: string;
          design?: string;
          probe?: boolean;
          probeBudget?: string;
          json?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await quickCommand({
          urls,
          design: options.design,
          probe: options.probe,
          probeBudgetMs: options.probeBudget,
          project: shared.project,
          cwd: dependencies.cwd,
          out: options.out,
          dependencies: dependencies.quick,
        });
        // Same outcome as idiom_quick: partial captures keep their findings
        // and name the gaps; nothing captured is an error.
        if (result.counts.passed === 0)
          throw new QuickCaptureFailed(
            result.captureFailures,
            result.counts.total,
            result.reportPath,
          );
        if (options.json === true) {
          writeOut(
            jsonPayload(
              await withUpdate({
                runDirectory: result.runDirectory,
                reportPath: result.reportPath,
                htmlReportPath: result.htmlReportPath,
                findingsPath: result.findingsPath,
                findingCount: result.findingCount,
                counts: result.counts,
                interaction: result.interaction,
                captureFailures: result.captureFailures,
                designVerdict: result.designVerdict,
                ...(result.designSource === undefined
                  ? {}
                  : { designSource: result.designSource }),
              }),
            ),
          );
          return;
        }
        const gaps =
          result.captureFailures.length === 0
            ? ""
            : ` — ${describeQuickCaptureFailures(result.captureFailures, result.counts.total)}. ${quickCaptureAdvice(result.captureFailures)}`;
        writeOut(
          `Quick review: ${result.findingCount} finding(s), ${result.counts.total} capture(s) — ${interactionTail(result.interaction)}${gaps} — Markdown: ${result.reportPath} — HTML: ${result.htmlReportPath}`,
        );
      },
    );

  program
    .command("capture")
    .description("capture every state and viewport in a flow")
    .argument("<flow>", "flow manifest id")
    .option(
      "--ref <commit-ish>",
      "build and capture a fixed commit in a temporary detached worktree",
    )
    .option("--prod", "capture a fresh production build")
    .option(
      "--states <ids>",
      "capture only these exact state ids (comma separated)",
    )
    .option(
      "--viewports <names>",
      "capture only these viewport names (comma separated)",
    )
    .option(
      "--schemes <schemes>",
      "capture only these colour schemes (comma separated)",
    )
    .option(
      "--port <port>",
      "serve the application on this port instead of a free one",
      parsePortOption,
    )
    .option(
      "--out <dir>",
      "exact output directory, relative to the invoking directory (must not exist)",
    )
    .option(
      "--refresh-design",
      "refetch pinned Figma frames instead of reusing .idiom/designs",
    )
    .action(
      async (
        flow: string,
        options: {
          out?: string;
          ref?: string;
          refreshDesign?: boolean;
          prod?: boolean;
          port?: number;
          states?: string;
          viewports?: string;
          schemes?: string;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await captureCommand({
          flow,
          ref: options.ref,
          project: shared.project,
          out: options.out,
          scope: {
            states: options.states,
            viewports: options.viewports,
            schemes: options.schemes,
          },
          prod: options.prod,
          port: options.port,
          refreshDesign: options.refreshDesign,
          cwd: dependencies.cwd,
          dependencies: captureDependencies(),
        });
        writeOut(
          `Captured ${flow}: ${result.counts.passed} passed, ${result.counts.failed} failed, ${result.counts.total} total — ${result.reportPath}`,
        );
        writeErr(renderTimings(result.timings));
        if (result.scope?.devServer !== undefined)
          writeErr(devServerWarning(flow, result.scope.devServer));
        if (result.counts.failed > 0) {
          throw new IdiomError(
            `capture completed with ${result.counts.failed} failed tuple(s); see ${result.reportPath}`,
          );
        }
      },
    );

  const reference = program
    .command("reference")
    .description("manage visual references and anti-references");

  reference
    .command("add")
    .description("add a URL capture or local image to the reference catalog")
    .argument("<name>", "lowercase slug used to address the reference")
    .option("--url <url>", "capture a URL")
    .option("--file <path>", "copy a local image")
    .option("--viewport <name>", "configured viewport name for URL capture")
    .requiredOption("--note <text>", "what to take from or avoid in the image")
    .option("--anti", "store as an anti-reference")
    .action(
      async (
        name: string,
        options: {
          url?: string;
          file?: string;
          viewport?: string;
          note: string;
          anti?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const stored = await addReferenceCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          name,
          ...options,
          dependencies: dependencies.reference,
        });
        writeOut(`Stored ${stored.label} — ${stored.metadata.note}`);
      },
    );

  reference
    .command("list")
    .description("list managed references and anti-references")
    .action(async (_options, command: Command) => {
      const shared = command.optsWithGlobals<SharedOptions>();
      const entries = await listReferencesCommand({
        project: shared.project,
        cwd: dependencies.cwd,
      });
      if (entries.length === 0) {
        writeOut("No managed references.");
        return;
      }
      for (const entry of entries) {
        const provenance =
          entry.metadata.sourceKind === "url"
            ? `${entry.metadata.source} · ${entry.metadata.capturedAt} · ${entry.metadata.viewport.name} ${entry.metadata.viewport.width}x${entry.metadata.viewport.height}`
            : entry.metadata.source;
        writeOut(`${entry.label} — ${entry.metadata.note} — ${provenance}`);
      }
    });

  reference
    .command("remove")
    .description("remove one managed reference")
    .argument("<name>", "managed reference name")
    .option("--anti", "remove an anti-reference")
    .action(
      async (name: string, options: { anti?: boolean }, command: Command) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const removed = await removeReferenceCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          name,
          anti: options.anti,
        });
        writeOut(`Removed ${removed.label}`);
      },
    );

  program
    .command("design")
    .description("Configure intended designs (HTML, images or Figma frames)")
    .command("add <state> <source>")
    .description(
      "Attach an intended design (a local HTML file/directory, prototype URL, PNG/JPEG/WebP image, or Figma frame URL) to an authored state",
    )
    .option("--flow <id>", "disambiguate the state across flow manifests")
    .option(
      "--name <name>",
      "add or replace a named reference, keeping the state's other references",
    )
    .option(
      "--viewport <name>",
      "compare this reference only at this project viewport",
    )
    .action(
      async (
        state: string,
        source: string,
        options: { flow?: string; name?: string; viewport?: string },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await addDesignCommand({
          state,
          source,
          name: options.name,
          viewport: options.viewport,
          flow: options.flow,
          project: shared.project,
          cwd: dependencies.cwd,
        });
        writeOut(
          `${result.changed ? "Set" : "Kept"} design for ${state}: ${result.source}`,
        );
      },
    );

  const baselineCommand = program
    .command("baseline")
    .description("record compact deterministic finding baselines");
  for (const name of ["record <flow>", "accept [flow]"]) {
    baselineCommand
      .command(name)
      .description(
        "record a clean captured commit; commit the resulting baseline file",
      )
      .option("--prod", "capture a fresh production build")
      .option(
        "--port <port>",
        "serve the application on this port instead of a free one",
        parsePortOption,
      )
      .option("--from <runId>", "use an existing immutable capture")
      .option("--latest", "use the newest fully passing capture at HEAD")
      .option(
        "--resume",
        "continue the newest interrupted capture of this flow at the same commit and configuration",
      )
      .option(
        "--out <directory>",
        "write JSON and pixel baselines to this directory",
      )
      .option(
        "--isolated-registry",
        "ignore the primary checkout's finding names (throwaway worktrees)",
      )
      .option("--json", "print machine-readable record metadata")
      .action(
        async (
          flow: string | undefined,
          options: {
            prod?: boolean;
            port?: number;
            from?: string;
            latest?: boolean;
            resume?: boolean;
            json?: boolean;
            out?: string;
            isolatedRegistry?: boolean;
          },
          command: Command,
        ) => {
          const shared = command.optsWithGlobals<SharedOptions>();
          const result = await withFailureJson(
            options.json,
            flow,
            writeOut,
            () =>
              baselineRecordCommand({
                flow,
                out: options.out,
                project: shared.project,
                cwd: dependencies.cwd,
                prod: options.prod,
                port: options.port,
                from: options.from,
                latest: options.latest,
                resume: options.resume,
                isolatedRegistry: options.isolatedRegistry,
                dependencies: reviewDependencies,
              }),
          );
          writeOut(
            options.json === true
              ? jsonPayload(result)
              : renderBaselineRecord(result),
          );
          const timing = renderBaselineTiming(result);
          if (options.json !== true && timing !== "") writeErr(timing);
          if ("findingNameWarning" in result)
            writeErr(result.findingNameWarning);
        },
      );
  }

  baselineCommand
    .command("advance [flow]")
    .description(
      "advance the base the gate compares with to the target branch tip, for every flow that needs it (shared, untracked base cache)",
    )
    .option(
      "--target <ref>",
      "branch or commit to record (default: the remote HEAD, else main or master)",
    )
    .option(
      "--commit-file",
      "also write the committed baseline file (for a job that commits it on the target branch)",
    )
    .option(
      "--fetch",
      "fetch the target's remote branch first (for a post-merge or finalize step)",
    )
    .option(
      "--wait <duration>",
      "wait this long for another advance to finish (default 30m)",
      parseDuration,
    )
    .option("--prod", "capture a fresh production build")
    .option("--json", "print machine-readable record metadata")
    .action(
      async (
        flow: string | undefined,
        options: {
          target?: string;
          commitFile?: boolean;
          fetch?: boolean;
          wait?: number;
          prod?: boolean;
          json?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await withFailureJson(options.json, flow, writeOut, () =>
          baselineAdvanceCommand({
            flow,
            target: options.target,
            commitFile: options.commitFile,
            fetch: options.fetch,
            waitMs: options.wait,
            project: shared.project,
            cwd: dependencies.cwd,
            prod: options.prod,
            dependencies: reviewDependencies,
            advance: dependencies.baselineAdvance,
          }),
        );
        writeOut(
          options.json === true
            ? jsonPayload(result)
            : renderBaselineAdvance(result),
        );
        if (advanceFailed(result)) {
          // Loud: a finalize step or CI job records the non-zero exit.
          for (const line of advanceFailureLines(result)) writeErr(line);
          throw new CommanderError(
            EXIT_CODES["run-failure"],
            "idiom.baseline-advance-failed",
            "baseline advance failed; the previous baseline is unchanged",
          );
        }
      },
    );

  baselineCommand
    .command("rebase <flow>")
    .description(
      "re-anchor baseline records whose commit left history to a commit with the same tree",
    )
    .option(
      "--onto <rev>",
      "rev whose first-parent history is searched (default HEAD)",
    )
    .option("--dry-run", "print each re-anchor and write nothing")
    .action(
      async (
        flow: string,
        options: { onto?: string; dryRun?: boolean },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await baselineRebaseCommand({
          flow,
          onto: options.onto,
          dryRun: options.dryRun,
          project: shared.project,
          cwd: dependencies.cwd,
        });
        writeOut(renderBaselineRebase(result));
        if (result.rebased.length === 0)
          throw new CommanderError(
            EXIT_CODES.failed,
            "idiom.baseline-rebase-none",
            "nothing was re-anchored",
          );
      },
    );

  program
    .command("review")
    .description(
      "review a captured flow, or a single page with --page, with deterministic and model critique",
    )
    .argument("[flow]", "flow manifest id (omit with --page)")
    .option("--deterministic-only", "run no model or external detector")
    .option("--from <runId>", "review an existing immutable capture")
    .option(
      "--latest",
      "review the newest fully passing capture of this flow at HEAD",
    )
    .option(
      "--since-baseline",
      "compare with the newest recorded baseline reachable from HEAD; gate new deterministic findings only",
    )
    .option("--json", "print machine-readable review results")
    .option(
      "--fail-on-judged",
      "include judged suggestions in severity gates",
      false,
    )
    .addOption(
      new Option(
        "--fail-on <severity>",
        "with --since-baseline, fail on new findings at least this severe",
      )
        .choices(["blocker", "major", "minor", "never"])
        .default("major"),
    )
    .option(
      "--design <source>",
      "with --page, intended HTML file/directory or prototype URL",
    )
    .option("--page <url>", "review one rendered page without a flow")
    .option(
      "--brief <file>",
      "with --page, the brief: source of truth for the offer and claims",
    )
    .option(
      "--direction <file>",
      "with --page, the art direction to hold sections to",
    )
    .option(
      "--focus <area...>",
      `with --page, critique focus areas (${pageFocusAreas.join(", ")})`,
    )
    .option(
      "--frame <reference...>",
      "with --page, reference frames: image or text files, or literal text",
    )
    .option(
      "--out <dir>",
      "with --page, exact output directory (must not exist)",
    )
    .addOption(
      new Option(
        "--provider <provider>",
        "with --page, critique provider",
      ).choices(["claude-code", "anthropic", "codex"]),
    )
    .option("--model <id>", "with --page, critique model")
    .option(
      "--max-findings <n>",
      "with --page, material findings to report (default 10)",
    )
    .option(
      "--isolated-registry",
      "ignore the primary checkout's finding names (throwaway worktrees)",
    )
    .option(
      "--refresh-design",
      "refetch pinned Figma frames instead of reusing .idiom/designs",
    )
    .action(
      async (
        flow: string | undefined,
        options: {
          refreshDesign?: boolean;
          isolatedRegistry?: boolean;
          from?: string;
          latest?: boolean;
          deterministicOnly?: boolean;
          sinceBaseline?: boolean;
          json?: boolean;
          failOnJudged: boolean;
          failOn: "blocker" | "major" | "minor" | "never";
          page?: string;
          design?: string;
          brief?: string;
          direction?: string;
          focus?: string[];
          frame?: string[];
          out?: string;
          provider?: CritiqueProvider;
          model?: string;
          maxFindings?: string;
        },
        command: Command,
      ) => {
        if (options.page === undefined && flow === undefined)
          throw new IdiomError(
            "review needs a flow id, or --page <url> to review a single page",
          );
        if (options.page !== undefined && flow !== undefined)
          throw new IdiomError(
            "review takes a flow id or --page <url>, not both",
          );
        if (options.page !== undefined) {
          for (const [flag, used] of [
            ["--from", options.from !== undefined],
            ["--latest", options.latest === true],
            ["--since-baseline", options.sinceBaseline === true],
          ] as const)
            if (used)
              throw new IdiomError(
                `${flag} reviews a stored flow capture and cannot be combined with --page`,
              );
          if (
            command.getOptionValueSource("failOn") === "cli" ||
            options.failOnJudged
          )
            throw new IdiomError(
              "--fail-on gates new findings against a flow baseline and cannot be combined with --page",
            );
          const shared = command.optsWithGlobals<SharedOptions>();
          const result = await pageReviewCommand({
            url: options.page,
            design: options.design,
            refreshDesign: options.refreshDesign,
            brief: options.brief,
            direction: options.direction,
            focus: parseFocus(options.focus),
            frames: options.frame,
            project: shared.project,
            cwd: dependencies.cwd,
            out: options.out,
            deterministicOnly: options.deterministicOnly,
            provider: options.provider,
            model: options.model,
            maxFindings: parseMaxFindings(options.maxFindings),
            dependencies:
              dependencies.page ??
              (dependencies.quick === undefined
                ? undefined
                : { capture: dependencies.quick }),
          });
          writeOut(
            options.json === true
              ? jsonPayload(await withUpdate(result))
              : `Page review ${options.page}: ${result.findingCount} finding(s) — Markdown: ${result.reportPath} — HTML: ${result.htmlReportPath}`,
          );
          if (result.outcome.kind === "degraded")
            writeErr(
              `Warning: Model critique degraded: ${result.outcome.reason}`,
            );
          writeFallbackWarning(writeErr, result.outcome);
          return;
        }
        const pageOnly = (
          [
            ["--design", options.design],
            ["--brief", options.brief],
            ["--direction", options.direction],
            ["--focus", options.focus],
            ["--frame", options.frame],
            ["--out", options.out],
            ["--provider", options.provider],
            ["--model", options.model],
            ["--max-findings", options.maxFindings],
          ] as const
        ).find(([, value]) => value !== undefined);
        if (pageOnly !== undefined)
          throw new IdiomError(`${pageOnly[0]} requires --page <url>`);
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await reviewCommand({
          flow: flow as string,
          project: shared.project,
          cwd: dependencies.cwd,
          from: options.from,
          latest: options.latest,
          deterministicOnly: options.deterministicOnly,
          sinceBaseline: options.sinceBaseline,
          refreshDesign: options.refreshDesign,
          isolatedRegistry: options.isolatedRegistry,
          dependencies: reviewDependencies,
        });
        if (result.findingNameWarning !== undefined)
          writeErr(result.findingNameWarning);
        const {
          rulesRun: _receiptRules,
          receiptBaseline: _receiptBaseline,
          ...publicReview
        } = result;
        writeOut(
          options.json === true
            ? jsonPayload(await withUpdate(publicReview))
            : `Reviewed ${flow}: ${result.findingCount} finding(s), ${result.unruledDecisionCount} unruled decision(s)${result.designSystemQuestions.length === 0 ? "" : `, ${result.designSystemQuestions.length} design system question(s)`}${result.build === undefined ? "" : ` · production build ${result.build.id}`} — ${result.reportPath}`,
        );
        if (options.json !== true && result.advisory !== undefined)
          writeErr(
            `Advisory design review (does not gate): ${advisoryCount(result.advisory.review)} finding(s) across ${result.advisory.review.patterns.length} pattern(s), listed in the report's advisory section.`,
          );
        if (result.comparison !== undefined) {
          if (options.json !== true) {
            writeOut(renderBaselineComparison(result.comparison));
            writeOut(
              `Unclassified model findings: ${result.comparison.unclassified}`,
            );
            const warning = baselineStaleWarning(result.comparison.baseline);
            if (warning !== undefined) writeErr(warning);
          }
          const failing =
            options.failOn === "never"
              ? []
              : [
                  ...result.comparison.findings,
                  ...(options.failOnJudged
                    ? (result.comparison.currentJudged ?? [])
                    : []),
                ].filter((finding) =>
                  severityGateEligible(
                    finding,
                    options.failOn,
                    options.failOnJudged,
                  ),
                );
          if (failing.length > 0)
            throw new IdiomError(
              `review failed: ${failing.length} new finding(s) at or above ${options.failOn}`,
            );
        }
        if (result.outcome.kind === "degraded")
          writeErr(
            `Warning: Model critique degraded: ${result.outcome.reason}`,
          );
        writeFallbackWarning(writeErr, result.outcome);
        const violations = result.publishedBudget?.violations ?? [];
        if (violations.length > 0)
          throw new IdiomError(
            `published budget failed: ${violations.length} violation(s): ${violations
              .slice(0, 3)
              .map(({ explanation }) => explanation)
              .join("; ")}`,
          );
      },
    );

  program
    .command("fix")
    .description(
      "repair deterministic findings with your coding agent and calibrated verification",
    )
    .argument("[flow]", "flow id (omit with --from)")
    .option(
      "--from <run>",
      "plan from a stored run (review, quick or live Playwright) without capturing; prints the repair prompt",
    )
    .addOption(
      new Option("--agent <agent>", "local coding agent")
        .choices(["claude", "codex"])
        .default("claude"),
    )
    .option("--max-rounds <n>", "maximum repair attempts", parsePositiveInt, 3)
    .option(
      "--top <n>",
      "findings per repair attempt (a root cause is always attempted whole)",
      parsePositiveInt,
      5,
    )
    .option("--dry-run", "capture and print the repair prompt only")
    .action(async (flow: string | undefined, _options, command: Command) => {
      const options = command.optsWithGlobals<
        SharedOptions & {
          agent: "claude" | "codex";
          maxRounds: number;
          top: number;
          dryRun?: boolean;
          from?: string;
        }
      >();
      if (flow !== undefined && options.from !== undefined)
        throw new IdiomError("pass a flow or --from <run>, not both");
      if (options.from !== undefined) {
        if (
          command.getOptionValueSource("agent") === "cli" ||
          command.getOptionValueSource("maxRounds") === "cli"
        )
          throw new IdiomError(
            "--from only plans; --agent and --max-rounds need a flow",
          );
        const plan = await planFromRun({
          runId: options.from,
          top: options.top,
          project: options.project,
          cwd: dependencies.cwd,
        });
        if (plan.coverage !== undefined) writeErr(plan.coverage);
        if (plan.prompt) writeOut(plan.prompt);
        else writeErr(`Run ${plan.runId}: no eligible repair assignments.`);
        return;
      }
      if (flow === undefined)
        throw new IdiomError("pass a flow, or --from <run>");
      const result = await fixCommand({
        flow,
        project: options.project,
        cwd: dependencies.cwd,
        agent: options.agent,
        maxRounds: options.maxRounds,
        top: options.top,
        dryRun: options.dryRun,
        dependencies: {
          review: reviewDependencies,
          verification: dependencies.verify ?? {
            capture: captureDependencies(),
          },
          ...dependencies.fix,
          progress: (message) => {
            writeErr(message);
            dependencies.fix?.progress?.(message);
          },
        },
      });
      if (result.dryRun) {
        if (result.prompt) writeOut(result.prompt);
      } else {
        writeOut(renderFixSummary(result.summary));
        if (!result.summary.passed)
          throw new IdiomError(`fix failed: ${result.summary.reason}`);
      }
    });

  program
    .command("check")
    .description(
      "capture and check for regressions; initialize clean HEAD once, then gate new findings",
    )
    .argument(
      "[flow]",
      "flow manifest id (required without --changed or --gate)",
    )
    .addOption(
      new Option(
        "--deferred <policy>",
        "busy host: fail with exit 3 or warn and continue severity gates",
      )
        .choices(["fail", "warn"])
        .default("fail"),
    )
    .option(
      "--gate",
      "build gate: check only what the change affects, within a time budget; skips non-UI changes",
    )
    .option(
      "--budget <duration>",
      "with --gate or --changed: wall-clock budget such as 3m or 30m (default checks.gate.budgetMs, 3m); a bare number is milliseconds, and --changed needs at least 1s",
      parseDuration,
    )
    .option(
      "--plan-only",
      "with --gate: print the gate's plan (or skip) and stop before any server or capture",
    )
    .option(
      "--reuse-server",
      "use a server already answering at server.readyUrl instead of starting one",
    )
    .option(
      "--handoff <dir>",
      "with --gate: write the fix step's ranked handoff (top three blocking findings, round number, summary) under this directory",
    )
    .option(
      "--changed [base]",
      "check states affected by changes since base (default: merge base with the default branch); put flow before --changed",
    )
    .option(
      "--stress [profile]",
      `also capture each state under worst-case profiles and report what they break (default: checks.stress.profiles, else all: ${stressProfiles.join(", ")}); put flow before --stress`,
    )
    .option(
      "--ref <commit-ish>",
      "build and check a fixed commit in a temporary detached worktree",
    )
    .option("--prod", "capture and check a fresh production build")
    .option(
      "--states <ids>",
      "capture only these exact state ids (comma separated)",
    )
    .option(
      "--viewports <names>",
      "capture only these viewport names (comma separated)",
    )
    .option(
      "--schemes <schemes>",
      "capture only these colour schemes (comma separated)",
    )
    .option(
      "--port <port>",
      "serve the application on this port instead of a free one",
      parsePortOption,
    )
    .option("--from <runId>", "check an existing immutable capture")
    .option(
      "--latest",
      "check the newest fully passing capture of this flow at HEAD",
    )
    .option(
      "--baseline <runId>",
      "report only findings that stored run did not already have",
    )
    .option(
      "--since-baseline",
      "report new, fixed and pre-existing findings against the newest recorded baseline reachable from HEAD; gate new findings only",
    )
    .option(
      "--baseline-file <path>",
      "compare with this compact baseline file; never initialize it",
    )
    .option(
      "--emit-tickets <dir>",
      "emit clustered proposals into a file tracker triage directory",
    )
    .option(
      "--advisory",
      "also run the model's advisory design-intent review of the flow's declared patterns; never affects the exit code",
    )
    .option(
      "--top <n>",
      "how many top issues to list first (default 5)",
      parsePositiveInt,
    )
    .option("--all", "report and gate all open findings, expanding every issue")
    .option("--json", "print machine-readable findings")
    .option(
      "--ungrouped",
      "list every finding separately instead of one entry per element and rule",
    )
    .option(
      "--fail-on-judged",
      "include judged suggestions in severity gates",
      false,
    )
    .addOption(
      new Option(
        "--fail-on <severity>",
        "exit non-zero when a new finding (or any open finding with --all) is at least this severe",
      )
        .choices(["blocker", "major", "minor", "never"])
        .default("major"),
    )
    .option(
      "--isolated-registry",
      "ignore the primary checkout's finding names (throwaway worktrees)",
    )
    .option(
      "--refresh-design",
      "refetch pinned Figma frames instead of reusing .idiom/designs",
    )
    .option(
      "--probe-budget <ms>",
      "run target for the interaction probe in milliseconds; 0 = no target (overrides checks.probe.flowBudgetMs for this run)",
      parseNonNegativeInt,
    )
    .action(
      async (
        flow: string | undefined,
        options: {
          changed?: true | string;
          stress?: true | string;
          ref?: string;
          gate?: boolean;
          planOnly?: boolean;
          budget?: number;
          handoff?: string;
          reuseServer?: boolean;
          refreshDesign?: boolean;
          probeBudget?: number;
          isolatedRegistry?: boolean;
          from?: string;
          latest?: boolean;
          prod?: boolean;
          port?: number;
          baseline?: string;
          baselineFile?: string;
          sinceBaseline?: boolean;
          emitTickets?: string;
          advisory?: boolean;
          json?: boolean;
          ungrouped?: boolean;
          top?: number;
          all?: boolean;
          states?: string;
          viewports?: string;
          schemes?: string;
          failOnJudged: boolean;
          deferred: "fail" | "warn";
          failOn: "blocker" | "major" | "minor" | "never";
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const changed = options.changed;
        const stress = checkStressOption(options);
        if (
          options.ref !== undefined &&
          (options.from !== undefined ||
            options.latest ||
            changed !== undefined ||
            options.gate ||
            options.reuseServer)
        )
          throw new IdiomError(
            "--ref cannot be combined with --from, --latest, --changed, --gate or --reuse-server; it requires a fresh named-flow capture",
          );
        if (
          options.budget !== undefined &&
          options.gate !== true &&
          changed === undefined
        )
          throw new IdiomError("--budget requires --gate or --changed");
        // A bare number parses as milliseconds; a sub-second run budget is
        // never what a fresh --changed capture means (`--budget 30` → 30m?).
        if (
          options.gate !== true &&
          changed !== undefined &&
          options.budget !== undefined &&
          options.budget < 1000
        )
          throw new IdiomError(
            `--budget ${options.budget} is ${options.budget}ms; give a unit, e.g. --budget ${options.budget}m`,
          );
        if (options.planOnly === true && options.gate !== true)
          throw new IdiomError("--plan-only requires --gate");
        if (options.handoff !== undefined) {
          if (options.gate !== true)
            throw new IdiomError("--handoff requires --gate");
          if (options.planOnly === true)
            throw new IdiomError(
              "--handoff cannot be combined with --plan-only; it records gate runs",
            );
          if (options.failOn === "never")
            throw new IdiomError(
              "--handoff needs a severity gate; drop --fail-on never",
            );
        }
        if (options.gate === true) {
          const gateStarted = performance.now();
          const handoffCwd = dependencies.cwd ?? process.cwd();
          const result = await withFailureJson(
            options.json,
            flow,
            writeOut,
            () =>
              checkGate({
                ...options,
                stress: undefined,
                salvageInterrupted: true,
                flow,
                changed,
                project: shared.project,
                cwd: dependencies.cwd,
                probeBudgetMs: options.probeBudget,
                budgetMs: options.budget,
                reuseServer: options.reuseServer,
                scope: {
                  states: options.states,
                  viewports: options.viewports,
                  schemes: options.schemes,
                },
                // Plan-only prints the plan to stdout instead.
                onPlan: options.planOnly
                  ? undefined
                  : (lines) => {
                      for (const line of lines) writeErr(line);
                    },
                dependencies: reviewDependencies,
                integrityDependencies: dependencies.integrity,
              }),
          );
          if (result.skipped) {
            const handoff =
              options.handoff === undefined
                ? undefined
                : await writeHandoffRound({
                    dir: options.handoff,
                    cwd: handoffCwd,
                    projectDirectory: handoffCwd,
                    base: result.base,
                    failOn: options.failOn,
                    skipLine: result.line,
                    totalMs: performance.now() - gateStarted,
                  });
            writeOut(
              options.json
                ? jsonPayload(
                    await withUpdate({
                      ...gateSkipJson(result, { failOn: options.failOn }),
                      ...(handoff === undefined
                        ? {}
                        : { handoff: handoff.json }),
                    }),
                  )
                : result.line,
            );
            // No UI changed, but a check setting may have been loosened.
            const integrity = result.integrity;
            // Reported even when clean: the run clears what it no longer sees.
            if (integrity !== undefined) {
              const reported = await reportConditions({
                mode: "gate",
                projectDirectory:
                  result.stateProjectDirectory ?? result.projectDirectory,
                observed: integrityConditions(integrity),
                cleared: integrityCleared(),
                environment: reviewDependencies.environment,
                now: reviewDependencies.now?.(),
              });
              for (const message of reported.messages) writeErr(message);
              // The verdict line states a loosening; vendored edits are advisory.
              for (const condition of reported.conditions)
                if (condition.cause === "vendored") writeErr(condition.line);
              if (integrity.loosened.length > 0)
                handleVerdict(
                  gateVerdict({
                    unjudged: [],
                    loosened: integrity.loosened,
                    presumeAgent: integrity.presumeAgent,
                  }),
                  options.deferred,
                  writeErr,
                );
            }
            return;
          }
          if ("planOnly" in result) {
            writeOut(
              options.json
                ? jsonPayload(await withUpdate(gatePlanOnlyJson(result)))
                : renderGatePlan(result.plan).join("\n"),
            );
            return;
          }
          const output = result.changed;
          const checked = output.checks.filter(
            (entry) => entry.status === "checked",
          );
          const gateJson = gateRunJson(result, {
            failOn: options.failOn,
            failOnJudged: options.failOnJudged,
            base: dependencies.cwd ?? process.cwd(),
          });
          // Flows the verdict leaves unjudged never gate: not their findings,
          // not their questions (still listed in the JSON), not the handoff.
          const { gated, gatedDecisions, decisionIds } = gatedEntries(
            checked,
            result.verdict,
          );
          const handoff =
            options.handoff === undefined
              ? undefined
              : await writeHandoffRound({
                  dir: options.handoff,
                  cwd: handoffCwd,
                  projectDirectory: result.projectDirectory,
                  base: output.selection.git.resolvedBase,
                  head: output.selection.git.head,
                  failOn: options.failOn,
                  failOnJudged: options.failOnJudged,
                  decisionIds,
                  checked: gated,
                  totalMs: performance.now() - gateStarted,
                });
          writeOut(
            options.json
              ? jsonPayload(
                  await withUpdate({
                    ...gateJson,
                    ...(handoff === undefined ? {} : { handoff: handoff.json }),
                  }),
                )
              : [
                  `idiom check --gate: checked ${output.checkedStates} state(s).`,
                  ...checked.map((entry) =>
                    [
                      entry.summary.baselineNotApplied,
                      renderCheckSummary(entry.summary, {
                        ...options,
                        humanFound: false,
                        probeCoverageLine: false,
                      }).trimEnd(),
                    ]
                      .filter(Boolean)
                      .join("\n"),
                  ),
                  ...probeCoverageAggregateLine(checked),
                  ...(() => {
                    const summary = checked.find(
                      (entry) => entry.summary.humanFound,
                    )?.summary.humanFound;
                    return summary
                      ? [
                          humanFoundLine(
                            summary,
                            reviewDependencies.now?.() ?? new Date(),
                          ),
                        ]
                      : [];
                  })(),
                ].join("\n"),
          );
          for (const entry of checked)
            writeErr(renderTimings(entry.summary.timings));
          if (output.findingNameWarning !== undefined)
            writeErr(output.findingNameWarning);
          for (const entry of checked)
            if (entry.summary.timing && checked.length > 1)
              writeErr(renderTimingLine(entry.summary.timing, entry.flow));
          writeErr(renderGateTimingLine(result.timing));
          // A setup break outranks findings: the gate exits 2 with its line.
          const conditions = await reportConditions({
            mode: "gate",
            projectDirectory: result.projectDirectory,
            config: result.unattended,
            observed: result.conditions,
            cleared: result.cleared,
            environment: reviewDependencies.environment,
            now: reviewDependencies.now?.(),
          });
          for (const message of conditions.messages) writeErr(message);
          for (const condition of conditions.conditions)
            if (condition.cause === "vendored") writeErr(condition.line);
          // A verdict's condition is recorded and ticketed, but exits 3 below.
          const breaking = breakingConditions(conditions.conditions);
          if (breaking.length > 0) throw new UnattendedFailure(breaking);
          if (checked.some((entry) => entry.summary.baselineNotRecorded)) {
            for (const entry of checked)
              if (entry.summary.baselineNotRecorded)
                writeErr(entry.summary.baselineNotRecorded.message);
            throw new PartialCheckFailure();
          }
          try {
            const learnWarning = await recordGateReceipt({
              checked,
              gated,
              gatedDecisions,
              decisionIds,
              verdict: result.verdict,
              deferredPolicy: options.deferred,
              failOn: options.failOn,
              failOnJudged: options.failOnJudged,
              base: output.selection.git.resolvedBase,
              skippedWork: result.plan.skippedWork.length,
              projectDirectory: result.projectDirectory,
            });
            if (learnWarning !== undefined) writeErr(learnWarning);
          } catch (error) {
            writeErr(
              `Warning: receipt could not be recorded: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          handleDeferral(
            checked.some((entry) => entry.summary.verdict === "deferred"),
            options.deferred,
            writeErr,
          );
          gateExit({
            verdict: result.verdict,
            gated,
            gatedDecisions,
            decisionIds,
            checked,
            failOn: options.failOn,
            failOnJudged: options.failOnJudged,
            deferred: options.deferred,
            writeErr,
          });
          return;
        }
        if (changed !== undefined) {
          const output = await withFailureJson(
            options.json,
            flow,
            writeOut,
            () =>
              checkChanged({
                ...options,
                stress: undefined,
                salvageInterrupted: true,
                flow,
                changed,
                project: shared.project,
                cwd: dependencies.cwd,
                probeBudgetMs: options.probeBudget,
                // Enforced by default: the gate's budget unless --budget says.
                budget: { ms: options.budget },
                ...(options.reuseServer ? { reuseServer: true } : {}),
                scope: {
                  states: options.states,
                  viewports: options.viewports,
                  schemes: options.schemes,
                },
                dependencies: reviewDependencies,
              }),
          );
          const checked = output.checks.filter(
            (entry) => entry.status === "checked",
          );
          writeOut(
            options.json
              ? jsonPayload(
                  await withUpdate(
                    changedCheckJson(output, {
                      failOn: options.failOn,
                      failOnJudged: options.failOnJudged,
                      base: dependencies.cwd ?? process.cwd(),
                    }),
                  ),
                )
              : [
                  renderChangedSelection(output),
                  ...checked.map((entry) =>
                    [
                      entry.summary.baselineNotApplied,
                      renderCheckSummary(entry.summary, {
                        ...options,
                        humanFound: false,
                        probeCoverageLine: false,
                      }).trimEnd(),
                    ]
                      .filter(Boolean)
                      .join("\n"),
                  ),
                  ...probeCoverageAggregateLine(checked),
                  ...(() => {
                    const summary = checked.find(
                      (entry) => entry.summary.humanFound,
                    )?.summary.humanFound;
                    return summary
                      ? [
                          humanFoundLine(
                            summary,
                            reviewDependencies.now?.() ?? new Date(),
                          ),
                        ]
                      : [];
                  })(),
                ].join("\n"),
          );
          for (const entry of checked)
            writeErr(renderTimings(entry.summary.timings));
          if (output.findingNameWarning !== undefined)
            writeErr(output.findingNameWarning);
          const timings = checked.flatMap((entry) =>
            entry.summary.timing ? [entry.summary.timing] : [],
          );
          if (timings.length > 1)
            for (const entry of checked)
              if (entry.summary.timing)
                writeErr(renderTimingLine(entry.summary.timing, entry.flow));
          if (timings.length)
            writeErr(
              renderTimingLine(
                timings.length === 1
                  ? (timings[0] as (typeof timings)[number])
                  : combineCheckTimings(
                      timings,
                      timings.reduce((sum, timing) => sum + timing.totalMs, 0),
                    ),
              ),
            );
          if (output.budget?.reached) writeErr(budgetReachedLine(output));
          if (checked.some((entry) => entry.summary.baselineNotRecorded)) {
            for (const entry of checked)
              if (entry.summary.baselineNotRecorded)
                writeErr(entry.summary.baselineNotRecorded.message);
            throw new PartialCheckFailure();
          }
          const hostDeferred = checked.some(
            (entry) => (entry.summary.timedOutTuples?.length ?? 0) > 0,
          );
          const budgetDeferred = output.budget?.reached === true;
          handleDeferral(
            hostDeferred ||
              budgetDeferred ||
              checked.some((entry) => entry.summary.verdict === "deferred"),
            options.deferred,
            writeErr,
            budgetDeferred && !hostDeferred ? "budget" : "host",
          );
          const failing = checked
            .flatMap((entry) => entry.summary.findings)
            .filter((finding) =>
              severityGateEligible(
                finding,
                options.failOn,
                options.failOnJudged,
              ),
            );
          if (failing.length)
            throw new IdiomError(
              `check failed: ${failing.length} new/open finding(s) at or above ${options.failOn}`,
            );
          handleErrored(checked, writeErr);
          return;
        }
        if (!flow)
          throw new IdiomError(
            "check requires a flow unless --changed or --gate is supplied",
          );
        const summary = await withFailureJson(
          options.json,
          flow,
          writeOut,
          () =>
            checkCommand({
              flow,
              ref: options.ref,
              salvageInterrupted: true,
              ...(stress === undefined ? {} : { stress }),
              project: shared.project,
              cwd: dependencies.cwd,
              from: options.from,
              latest: options.latest,
              baseline: options.baseline,
              baselineFile: options.baselineFile,
              all: options.all,
              sinceBaseline: options.sinceBaseline,
              prod: options.prod,
              port: options.port,
              refreshDesign: options.refreshDesign,
              probeBudgetMs: options.probeBudget,
              ...(options.reuseServer ? { reuseServer: true } : {}),
              emitTickets: options.emitTickets,
              advisory: options.advisory,
              isolatedRegistry: options.isolatedRegistry,
              scope: {
                states: options.states,
                viewports: options.viewports,
                schemes: options.schemes,
              },
              dependencies: reviewDependencies,
            }),
        );
        writeOut(
          options.json === true
            ? jsonPayload(
                await withUpdate(
                  checkJson(summary, {
                    failOn: options.failOn,
                    failOnJudged: options.failOnJudged,
                    base: dependencies.cwd ?? process.cwd(),
                  }),
                ),
              )
            : renderCheckSummary(summary, {
                now: reviewDependencies.now?.(),
                ungrouped: options.ungrouped,
                top: options.top,
                all: options.all,
              }).trimEnd(),
        );
        writeErr(renderTimings(summary.timings));
        if (summary.findingNameWarning !== undefined)
          writeErr(summary.findingNameWarning);
        if (options.json !== true && summary.baseline !== undefined) {
          const warning = baselineStaleWarning(summary.baseline);
          if (warning !== undefined) writeErr(warning);
        }
        if (summary.timing !== undefined)
          writeErr(renderTimingLine(summary.timing));
        if (summary.baselineNotRecorded) {
          writeErr(summary.baselineNotRecorded.message);
          throw new PartialCheckFailure();
        }
        handleDeferral(
          summary.verdict === "deferred",
          options.deferred,
          writeErr,
        );
        const failing =
          options.failOn === "never"
            ? []
            : summary.findings.filter((finding) =>
                severityGateEligible(
                  finding,
                  options.failOn,
                  options.failOnJudged,
                ),
              );
        if (failing.length > 0)
          throw new IdiomError(
            `check failed: ${failing.length} ${summary.baseline !== undefined || summary.preExisting !== undefined ? "new" : "open"} finding(s) at or above ${options.failOn}`,
          );
        handleErrored([{ flow, summary }], writeErr);
      },
    );

  program
    .command("sweep")
    .description(
      "capture, run every deterministic check, then a per-surface model sweep with crops and measured geometry",
    )
    .argument("[flow]", "flow manifest id")
    .option("--all", "capture and sweep every validated flow")
    .option(
      "--deterministic-only",
      "run the full check registry without model credentials",
    )
    .option(
      "--max-tickets <n>",
      "maximum new cleanup tickets (default 10)",
      Number,
      10,
    )
    .option("--prod", "capture and sweep a fresh production build")
    .option(
      "--port <port>",
      "serve the application on this port instead of a free one",
      parsePortOption,
    )
    .option("--from <runId>", "sweep an existing immutable capture")
    .option(
      "--latest",
      "sweep the newest fully passing capture of this flow at HEAD",
    )
    .option(
      "--emit-tickets <dir>",
      "emit clustered proposals into a file tracker triage directory",
    )
    .option("--json", "print machine-readable findings")
    .option(
      "--fail-on-judged",
      "include judged suggestions in severity gates",
      false,
    )
    .addOption(
      new Option(
        "--fail-on <severity>",
        "exit non-zero when an open finding is at least this severe",
      )
        .choices(["blocker", "major", "minor", "never"])
        .default("never"),
    )
    .action(
      async (
        flow: string | undefined,
        options: {
          all?: boolean;
          deterministicOnly?: boolean;
          maxTickets: number;
          from?: string;
          latest?: boolean;
          prod?: boolean;
          port?: number;
          emitTickets?: string;
          json?: boolean;
          failOnJudged: boolean;
          failOn: "blocker" | "major" | "minor" | "never";
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const summary = await sweepCommand({
          flow,
          all: options.all,
          deterministicOnly: options.deterministicOnly,
          maxTickets: options.maxTickets,
          project: shared.project,
          cwd: dependencies.cwd,
          from: options.from,
          latest: options.latest,
          prod: options.prod,
          port: options.port,
          emitTickets: options.emitTickets,
          dependencies: reviewDependencies,
        });
        writeOut(
          options.json === true
            ? jsonPayload(summary)
            : renderSweepSummary(summary).trimEnd(),
        );
        if (summary.outcome.kind === "degraded")
          writeErr(
            `Warning: ${"scope" in summary ? "Sweep incomplete" : "Model critique degraded"}: ${summary.outcome.reason}`,
          );
        writeFallbackWarning(writeErr, summary.outcome);
        const failing =
          options.failOn === "never"
            ? []
            : summary.findings.filter((finding) =>
                severityGateEligible(
                  finding,
                  options.failOn,
                  options.failOnJudged,
                ),
              );
        if (failing.length > 0)
          throw new IdiomError(
            `sweep failed: ${failing.length} open finding(s) at or above ${options.failOn}`,
          );
      },
    );

  program
    .command("coverage")
    .description(
      "list the app's routes that no flow captures, or (--states) which states each flow's latest capture observed and interactive surfaces no state opens, with draft states to reach them",
    )
    .option("--crawl <url>", "discover routes from the links on a running page")
    .option(
      "--states",
      "show which states each flow's latest capture observed, and interactive surfaces no state opens, with draft states to reach them",
    )
    .option("--json", "print machine-readable coverage")
    .action(
      async (
        options: { crawl?: string; states?: boolean; json?: boolean },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        if (options.states === true) {
          if (options.crawl !== undefined)
            throw new IdiomError("--states cannot be combined with --crawl");
          const states = await stateCoverageCommand({
            project: shared.project,
            cwd: dependencies.cwd,
          });
          writeOut(
            options.json === true
              ? jsonPayload(states)
              : renderStateCoverage(states).trimEnd(),
          );
          return;
        }
        const summary = await coverageCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          crawl: options.crawl,
        });
        writeOut(
          options.json === true
            ? jsonPayload(summary)
            : renderCoverage(summary).trimEnd(),
        );
      },
    );

  program
    .command("digest")
    .description(
      "short summary of the latest run compared with the previous complete run",
    )
    .argument("[flow]", "flow manifest id (default: every checked flow)")
    .option(
      "--since <run|date>",
      "compare with this run id, or the newest complete run before a YYYY-MM-DD date or ISO datetime",
    )
    .option("--json", "print the digest as JSON (complete lists)")
    .action(
      async (
        flow: string | undefined,
        options: { since?: string; json?: boolean },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const flows = await digestFlows({
          project: shared.project,
          cwd: dependencies.cwd,
          flow,
          since: options.since,
        });
        const humanFound = await findProjectDirectory(
          resolveProjectArgument(shared.project, dependencies.cwd),
        )
          .then((projectDirectory) => summarizeMisses({ projectDirectory }))
          .catch(() => undefined);
        writeOut(
          options.json === true
            ? jsonPayload({ flows, ...(humanFound ? { humanFound } : {}) })
            : renderDigest(flows, {
                humanFound,
                now: reviewDependencies.now?.(),
              }).join("\n"),
        );
      },
    );

  program
    .command("steer")
    .description(
      "plan a bolder, quieter, denser, airier or more polished flow using only your system's own values",
    )
    .argument("<verb>", `one of ${steerVerbs.join(", ")}`)
    .argument(
      "[target]",
      "a route (/pricing) or one simple selector (.card, #hero, nav); default: the whole flow",
    )
    .option(
      "--flow <id>",
      "the flow to steer (default: the only flow, or the one with the route)",
    )
    .option("--json", "print the plan as JSON (experimental)")
    .action(
      async (
        verb: string,
        target: string | undefined,
        options: { flow?: string; json?: boolean },
        command: Command,
      ) => {
        if (!isSteerVerb(verb))
          throw new IdiomError(
            `unknown steer verb ${JSON.stringify(verb)}; use one of ${steerVerbs.join(", ")}`,
          );
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await steerCommand({
          verb,
          target,
          flow: options.flow,
          project: shared.project,
          cwd: dependencies.cwd,
          dependencies: {
            review: reviewDependencies,
            now: reviewDependencies.now,
            ...dependencies.steer,
          },
        });
        if (options.json === true) {
          writeOut(jsonPayload(result));
          return;
        }
        if (result.markdown === undefined) {
          writeOut(result.message);
          return;
        }
        writeOut(result.markdown.trimEnd());
        writeOut("");
        writeOut(`Plan written to ${result.planPath}`);
        writeOut(`Next: ${result.next}`);
      },
    );

  program
    .command("rate")
    .description(
      "mark a run's findings real, wrong or unsure, one key each (a person at a terminal only)",
    )
    .argument(
      "[runId]",
      "run id or run directory; defaults to the newest run with findings",
    )
    .action(async (runId: string | undefined, _options, command: Command) => {
      await rateRun({
        project: command.optsWithGlobals<SharedOptions>().project,
        cwd: dependencies.cwd ?? process.cwd(),
        runId,
        dependencies: { write: dependencies.stdout, ...dependencies.rate },
      });
    });

  program
    .command("scorecard")
    .description(
      "weekly: who found each UI problem first, and how many findings the director accepts",
    )
    .option(
      "--since <date>",
      "start at the ISO week containing this YYYY-MM-DD day (default: the last four weeks)",
    )
    .option("--weeks <n>", "how many ISO weeks to report, 1 to 52 (default 4)")
    .option(
      "--verbose",
      "list every learned record and finding matched, and why",
    )
    .option("--json", "print the scorecard as JSON (experimental)")
    .action(
      async (
        options: {
          since?: string;
          weeks?: string;
          verbose?: boolean;
          json?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await scorecardCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          since: options.since,
          weeks: options.weeks,
          verbose: options.verbose,
          now: reviewDependencies.now?.(),
        });
        for (const warning of result.warnings) writeErr(`warning: ${warning}`);
        writeOut(
          options.json === true ? jsonPayload(result.card) : result.text,
        );
      },
    );

  program
    .command("escalations")
    .description(
      "answer Autobuild design escalations that a ruling, decision or learned law already settles",
    )
    .option(
      "--answer",
      "answer each escalation precedent settles through ab answer (default: list only)",
    )
    .option("--history", "list every escalation Idiom answered, newest first")
    .option("--json", "print the result as JSON (experimental)")
    .action(
      async (
        options: { answer?: boolean; history?: boolean; json?: boolean },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const seam = dependencies.escalations ?? {};
        const result = await escalationsCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          answer: options.answer,
          history: options.history,
          dependencies: {
            ...seam,
            environment:
              seam.environment ?? reviewDependencies.environment ?? process.env,
            now: seam.now ?? reviewDependencies.now,
          },
        });
        if (result.kind === "history") {
          writeOut(
            options.json === true
              ? jsonPayload({ history: result.history })
              : result.text,
          );
          return;
        }
        for (const warning of result.warnings) writeErr(`warning: ${warning}`);
        writeOut(
          options.json === true
            ? jsonPayload({
                escalations: result.pass.items,
                answered: result.pass.answered,
                warnings: result.warnings,
              })
            : result.text,
        );
      },
    );

  program
    .command("nightly")
    .description(
      "check every flow against its baseline and file new findings as triage tickets",
    )
    .argument("[flows...]", "flow manifest ids (default: every flow)")
    .addOption(
      new Option(
        "--severity <severity>",
        "file findings at or above this severity (default nightly.severity, then major)",
      ).choices(["blocker", "major", "minor"]),
    )
    .option(
      "--label <name>",
      "ticket label, repeatable (default nightly.labels, then idiom); each finding's category is added",
      (value: string, previous: string[] = []) => [...previous, value],
    )
    .addOption(
      new Option(
        "--tracker <tracker>",
        "where tickets go: autobuild triage via ab, a proposal directory, or auto (autobuild when available)",
      )
        .choices(["auto", "autobuild", "directory"])
        .default("auto"),
    )
    .option(
      "--out <dir>",
      "proposal directory without autobuild (default nightly.out, then .idiom/reports/nightly)",
    )
    .option(
      "--triage-state <name>",
      "the triage state to create tickets in when ab ticket states is unavailable (default nightly.triageState)",
    )
    .option(
      "--dry-run",
      "print what would be filed or updated; write no ticket, proposal or ledger",
    )
    .option(
      "--require-current",
      "check and file nothing when HEAD is behind the base (default nightly.requireCurrent)",
    )
    .option("--file-stale", "file findings even when HEAD is behind the base")
    .addOption(
      new Option(
        "--deferred <policy>",
        "busy host: fail with exit 3 or warn and continue",
      )
        .choices(["fail", "warn"])
        .default("fail"),
    )
    .option(
      "--probe-budget <ms>",
      "run target for the interaction probe in milliseconds; 0 = no target",
      parseNonNegativeInt,
    )
    .addOption(
      new Option(
        "--print-schedule <kind>",
        "print a crontab line or launchd agent that runs idiom nightly, and exit",
      ).choices(["cron", "launchd"]),
    )
    .option("--json", "print the result as JSON")
    .action(
      async (
        flows: string[],
        options: {
          severity?: "blocker" | "major" | "minor";
          label?: string[];
          tracker: "auto" | "autobuild" | "directory";
          out?: string;
          triageState?: string;
          dryRun?: boolean;
          requireCurrent?: boolean;
          fileStale?: boolean;
          deferred: "fail" | "warn";
          probeBudget?: number;
          printSchedule?: "cron" | "launchd";
          json?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const environment =
          dependencies.nightly?.environment ??
          reviewDependencies.environment ??
          process.env;
        if (options.printSchedule !== undefined) {
          const schedule = await nightlySchedule({
            kind: options.printSchedule,
            project: shared.project,
            cwd: dependencies.cwd,
            environment,
          });
          writeOut(
            options.json === true ? jsonPayload(schedule) : schedule.text,
          );
          return;
        }
        const result = await nightlyCommand({
          flows,
          project: shared.project,
          cwd: dependencies.cwd,
          severity: options.severity,
          labels: options.label,
          tracker: options.tracker,
          out: options.out,
          triageState: options.triageState,
          dryRun: options.dryRun,
          ...(options.requireCurrent === true ? { requireCurrent: true } : {}),
          fileStale: options.fileStale,
          probeBudgetMs: options.probeBudget,
          dependencies: {
            ...reviewDependencies,
            ...dependencies.nightly,
            environment,
          },
        });
        const stale = result.checkout?.warning;
        // A stale checkout is the first thing printed: stdout's first line,
        // or stderr's ahead of the JSON.
        if (options.json === true && stale !== undefined) writeErr(stale);
        writeOut(
          options.json === true ? jsonPayload(result) : renderNightly(result),
        );
        for (const message of result.conditionMessages) writeErr(message);
        // Exit: 2 a setup break, a stale checkout, a flow could not run or
        // filing was skipped, 3 deferred, 1 a filing failed, else 0.
        // Invariant: any unchecked flow exits 2. Advisory conditions (low
        // probe reach) are reported, never an exit.
        const breakingNightly = breakingConditions(result.conditions);
        if (breakingNightly.length > 0)
          throw new UnattendedFailure(breakingNightly);
        if (stale !== undefined)
          throw new RunFailure({
            stage: "preflight",
            cause: "stale-checkout",
            headline:
              result.refused === true
                ? `nightly: nothing checked: ${stale}`
                : result.filing.status === "held"
                  ? `nightly: nothing filed: ${stale}`
                  : `nightly: filed from a stale checkout: ${stale}`,
            hint: `update the checkout to ${result.checkout?.base} before nightly runs${result.refused === true ? "" : ", or pass --file-stale to file anyway"}`,
          });
        const unchecked = result.unchecked;
        const firstUnchecked = unchecked[0];
        if (firstUnchecked !== undefined) {
          const first = result.flows.find(
            (flow) => flow.flow === firstUnchecked.flow,
          )?.error;
          throw new RunFailure({
            stage: first?.stage ?? "preflight",
            cause: firstUnchecked.cause,
            headline: `nightly: ${unchecked.length} flow(s) not checked: ${unchecked.map((entry) => `${entry.flow} (${entry.cause})`).join(", ")}`,
            hint: first?.hint ?? "",
          });
        }
        // Filing skipped exits 2 before deferral: the run filed nothing. The
        // reason is on stdout's first line, so the headline doesn't repeat it.
        if (result.filing.status === "skipped")
          throw new RunFailure({
            stage: "preflight",
            cause: "tracker-unusable",
            headline:
              "nightly: no tickets filed: the autobuild tracker is unusable",
            hint: "fix the tracker (ab ticket states --json), set nightly.triageState, or use --tracker directory",
          });
        handleDeferral(
          result.flows.some((flow) => flow.deferred === true),
          options.deferred,
          writeErr,
        );
        const errors = result.outcomes.filter(
          (outcome) => outcome.kind === "error",
        ).length;
        if (errors > 0)
          throw new IdiomError(
            `nightly: ${errors} filing(s) failed; what did file is in the ledger, and the next run retries the rest`,
          );
      },
    );

  program
    .command("watch")
    .description(
      "run the gate on every merge to the base branch, file regressions into triage and advance the baseline",
    )
    .option(
      "--target <ref>",
      "the branch to watch (default: the remote HEAD, else main or master)",
    )
    .option(
      "--since <ref>",
      "first start only: process every merge after this commit instead of starting at the tip",
    )
    .option(
      "--poll <duration>",
      "how often to look for new merges, at least 5s (default 60s)",
      parseDuration,
    )
    .option("--once", "process the pending merges, then exit")
    .addOption(
      new Option(
        "--severity <severity>",
        "file findings at or above this severity (default nightly.severity, then major)",
      ).choices(["blocker", "major", "minor"]),
    )
    .option(
      "--label <name>",
      "ticket label, repeatable (default nightly.labels, then idiom); each finding's category is added",
      (value: string, previous: string[] = []) => [...previous, value],
    )
    .addOption(
      new Option(
        "--tracker <tracker>",
        "where tickets go: autobuild triage via ab, a proposal directory, or auto (autobuild when available)",
      )
        .choices(["auto", "autobuild", "directory"])
        .default("auto"),
    )
    .option(
      "--out <dir>",
      "proposal directory without autobuild (default nightly.out, then .idiom/reports/nightly)",
    )
    .option("--json", "log each event as a JSON line")
    .option(
      "--install-service",
      "install and start idiom watch as a login service (launchd on macOS, systemd on Linux)",
    )
    .option("--uninstall-service", "stop the login service and remove it")
    .option(
      "--print-service",
      "print the login service definition without installing it",
    )
    .action(
      async (
        options: {
          target?: string;
          since?: string;
          poll?: number;
          once?: boolean;
          severity?: "blocker" | "major" | "minor";
          label?: string[];
          tracker: "auto" | "autobuild" | "directory";
          out?: string;
          json?: boolean;
          installService?: boolean;
          uninstallService?: boolean;
          printService?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const seam = dependencies.watch ?? {};
        const environment =
          seam.environment ?? reviewDependencies.environment ?? process.env;
        if (options.poll !== undefined && options.poll < WATCH_MIN_POLL_MS)
          throw new IdiomError("--poll must be at least 5s");
        const service = [
          options.installService && "--install-service",
          options.uninstallService && "--uninstall-service",
          options.printService && "--print-service",
        ].filter((flag): flag is string => typeof flag === "string");
        if (service.length > 1 || (service.length === 1 && options.once))
          throw new IdiomError(
            `${[...service, ...(options.once ? ["--once"] : [])].join(", ")} cannot be combined`,
          );
        if (service.length === 1) {
          const root = await findProjectDirectory(
            resolveProjectArgument(shared.project, dependencies.cwd),
          );
          const args = [
            ...(options.target === undefined
              ? []
              : ["--target", options.target]),
            ...(command.getOptionValueSource("tracker") === "cli"
              ? ["--tracker", options.tracker]
              : []),
            ...(options.severity === undefined
              ? []
              : ["--severity", options.severity]),
            ...(options.label ?? []).flatMap((label) => ["--label", label]),
            ...(options.poll === undefined
              ? []
              : ["--poll", `${options.poll}ms`]),
          ];
          const definition = await watchService({
            platform: seam.platform ?? process.platform,
            root,
            args,
            environment,
            home: seam.home,
          });
          const uid = seam.uid ?? process.getuid?.() ?? 0;
          if (options.printService) {
            writeOut(
              options.json === true
                ? jsonPayload({
                    ...definition,
                    install: serviceInstallCommands(definition, uid),
                  })
                : [
                    `# ${definition.path}`,
                    definition.text.trimEnd(),
                    "",
                    "# install with: idiom watch --install-service",
                    ...serviceInstallCommands(definition, uid).map(
                      (line) => `#   or by hand: ${line}`,
                    ),
                  ].join("\n"),
            );
            return;
          }
          const action = options.installService
            ? await installWatchService(definition, { uid, run: seam.run })
            : await uninstallWatchService(definition, { uid, run: seam.run });
          writeOut(
            options.json === true
              ? jsonPayload(action)
              : options.installService
                ? `Installed ${definition.kind} service ${definition.name} at ${definition.path}; it is running now and starts at login. Log: ${definition.log}. Stop and remove it with idiom watch --uninstall-service.`
                : `Stopped and removed ${definition.kind} service ${definition.name} (${definition.path}).`,
          );
          return;
        }
        const controller = new AbortController();
        const abort = () => controller.abort();
        process.on("SIGTERM", abort);
        process.on("SIGINT", abort);
        try {
          await runWatch({
            project: shared.project,
            cwd: dependencies.cwd,
            target: options.target,
            since: options.since,
            pollMs: options.poll,
            once: options.once,
            signal: controller.signal,
            severity: options.severity,
            labels: options.label,
            tracker: options.tracker,
            out: options.out,
            log: (event) => writeOut(renderWatchEvent(event, options.json)),
            dependencies: {
              ...seam,
              environment,
              review: { ...reviewDependencies, ...seam.review },
            },
          });
        } finally {
          process.off("SIGTERM", abort);
          process.off("SIGINT", abort);
        }
      },
    );

  program
    .command("bisect")
    .description(
      "find the commit that introduced a finding by capturing its state across its first-seen range",
    )
    .argument("<finding>", "finding id")
    .option("--json", "print the result as JSON")
    .action(
      async (
        finding: string,
        options: { json?: boolean },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await bisectCommand({
          finding,
          project: shared.project,
          cwd: dependencies.cwd,
          json: options.json,
          write: writeOut,
          dependencies: dependencies.bisect,
        });
        if (options.json === true) writeOut(jsonPayload(result));
      },
    );

  const explore = program
    .command("explore")
    .description("explore three rendered design directions for one flow state")
    .argument("[flow]", "flow manifest id")
    .option("--state <state>", "exactly one state id")
    .option("--question <text>", "design question or dissatisfaction")
    .option("--decision <ruling-N>", "reviewed unruled decision to explore");

  explore.action(
    async (
      flow: string | undefined,
      options: { state?: string; question?: string; decision?: string },
      command: Command,
    ) => {
      if (flow === undefined)
        throw new IdiomError("explore generation requires <flow>");
      if (options.state === undefined)
        throw new IdiomError("explore generation requires --state <state>");
      const shared = command.optsWithGlobals<SharedOptions>();
      const result = await exploreCommand({
        flow,
        state: options.state,
        question: options.question,
        decision: options.decision,
        project: shared.project,
        cwd: dependencies.cwd,
        dependencies: dependencies.explore,
        write: writeOut,
      });
      if (result.outcome === "pending")
        writeOut(
          `Exploration generated and awaiting resolution — ${result.reportPath}`,
        );
      else if (result.outcome === "none")
        writeOut(
          "Exploration ended with no selection; no rule or candidate code was kept.",
        );
      else if (result.outcome === "cancelled")
        writeOut(
          "Exploration ruling cancelled; no rule or candidate code was kept.",
        );
      else if (result.outcome === "rule-only")
        writeOut(
          `Recorded ${result.ruling?.id}; repair tickets declined — ${result.reportPath}`,
        );
      else
        writeOut(
          `Recorded ${result.ruling?.id} and created ${result.ticketCount ?? 0} repair ticket(s) — ${result.reportPath}`,
        );
    },
  );

  explore
    .command("resolve")
    .description("record a choice against a completed exploration run")
    .argument("<run-id>", "published exploration run id")
    .option("--candidate <A|B|C>", "winning candidate label")
    .option("--none", "resolve without recording a design-law rule")
    .option("--reason <text>", "human reason for the outcome")
    .option("--yes", "confirm the exact emitted ruling diff without prompting")
    .option("--repairs", "publish and ticket repairs for the selected rule")
    .action(
      async (
        runId: string,
        options: {
          candidate?: string;
          none?: boolean;
          reason?: string;
          yes?: boolean;
          repairs?: boolean;
        },
        command: Command,
      ) => {
        const parent = command.parent?.opts<{
          state?: string;
          question?: string;
          decision?: string;
        }>();
        if (
          parent?.state !== undefined ||
          parent?.question !== undefined ||
          parent?.decision !== undefined
        )
          throw new IdiomError(
            "explore resolve does not accept generation options --state, --question, or --decision",
          );
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await exploreResolveCommand({
          runId,
          ...options,
          project: shared.project,
          cwd: dependencies.cwd,
          dependencies: dependencies.explore,
          write: writeOut,
        });
        if (result.outcome === "none")
          writeOut(
            `Resolved ${runId} with no choice; the design law was unchanged — ${result.reportPath}`,
          );
        else if (result.outcome === "rule-only")
          writeOut(
            `Recorded ${result.ruling?.id}; no repair tickets requested — ${result.reportPath}`,
          );
        else if (result.outcome === "rule-plus-tickets")
          writeOut(
            `Recorded ${result.ruling?.id} and created ${result.ticketCount ?? 0} repair ticket(s) — ${result.reportPath}`,
          );
      },
    );

  program
    .command("verify")
    .description("verify embedded findings with offline recapture evidence")
    .argument("<flow>", "flow manifest id")
    .requiredOption(
      "--spec <path>",
      "spec containing idiom:finding blocks or an idiom steer plan",
    )
    .option(
      "--against <runId-or-directory>",
      "baseline capture run or directory",
    )
    .option("--out <dir>", "exact replaceable verify output directory")
    .option(
      "--refresh-design",
      "refetch pinned Figma frames instead of reusing .idiom/designs",
    )
    .action(
      async (
        flow: string,
        options: {
          spec: string;
          against?: string;
          out?: string;
          refreshDesign?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        // The verify step runs unattended: setup breaks are conditions.
        const report = async (
          observed: Condition[],
          cleared: ClearedScope[],
        ) => {
          const validated = await validateProject({
            project: shared.project,
            cwd: dependencies.cwd,
          }).catch(() => undefined);
          if (validated === undefined) return [];
          const reported = await reportConditions({
            mode: "verify",
            projectDirectory:
              validated.stateProjectDirectory ?? validated.projectDirectory,
            config: validated.project.unattended,
            observed,
            cleared,
            environment: reviewDependencies.environment,
            now: reviewDependencies.now?.(),
          });
          for (const message of reported.messages) writeErr(message);
          return reported.conditions;
        };
        let cleared: ClearedScope[] = [];
        const result = await verifyCommand({
          onCleared: (scopes) => {
            cleared = scopes;
          },
          flow,
          spec: options.spec,
          project: shared.project,
          cwd: dependencies.cwd,
          against: options.against,
          out: options.out,
          refreshDesign: options.refreshDesign,
          dependencies: dependencies.verify ?? {
            capture: {
              ...dependencies.capture,
              onLeftoverServer: (message: string) => {
                dependencies.capture?.onLeftoverServer?.(message);
                writeErr(message);
              },
            },
          },
        }).catch(async (error: unknown) => {
          if (!(error instanceof ConditionsRaised)) throw error;
          const conditions = await report(error.conditions, error.cleared);
          throw new UnattendedFailure(
            conditions.length > 0
              ? conditions
              : error.conditions.map((condition) => ({
                  key: condition.key,
                  cause: condition.cause,
                  line: conditionLine(condition),
                })),
          );
        });
        if (cleared.length > 0 || result.conditions?.length)
          await report(result.conditions ?? [], cleared);
        if (result.receiptWarning) writeErr(result.receiptWarning);
        writeOut(
          `Verified ${flow}: ${result.outcome} (${result.findingCount} finding(s)) — ${result.reportPath}`,
        );
        for (const verdict of result.verdicts ?? [])
          writeOut(
            `${verdict.finding.id}: ${verdict.status}; acceptance ${verdict.acceptance.status} — ${verdict.removalAuthorization ? verdict.reason : verdict.acceptance.reason}`,
          );
        if (result.steer !== undefined)
          writeOut(
            `Steer ${result.steer.verb}: direction ${result.steer.direction.met ? "met" : "not met"} (${result.steer.direction.metrics.map(({ name, before, after }) => `${name} ${before} → ${after}`).join(", ")}); ${result.steer.offSystem.length} off-system value(s)`,
          );
        for (const asset of result.designAssets?.briefs ?? [])
          writeOut(
            `Design asset ${asset.asset} (brief ${asset.slug}): ${asset.passed ? "passed" : "failed"}; ${asset.held} held, ${asset.mismatched} mismatched, ${asset.unmeasured} unmeasured`,
          );
        if (
          result.verdict === "unjudged" &&
          (result.verdicts?.some(
            (verdict) => verdict.status === "reproduced",
          ) ||
            result.newBlockers?.length)
        )
          throw new IdiomError(
            `verification failed: ${result.causes.join("; ")}; see ${result.reportPath}`,
          );
        if (result.verdict === "unjudged") {
          for (const condition of result.conditions ?? [])
            writeErr(condition.what);
          throw new DeferredCheck();
        }
        if (!result.passed)
          throw new IdiomError(
            `verification failed: ${result.causes.join("; ")}; see ${result.reportPath}`,
          );
      },
    );

  program
    .command("compare")
    .description(
      "write before/after composites for tuples that changed between two stored captures",
    )
    .argument("<flow>", "flow manifest id")
    .requiredOption("--from <runId>", "the after capture")
    .requiredOption("--against <runId>", "the before capture")
    .option("--out <dir>", "exact replaceable compare output directory")
    .option("--json", "print machine-readable comparison results")
    .action(
      async (
        flow: string,
        options: {
          from: string;
          against: string;
          out?: string;
          json?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await compareCommand({
          flow,
          from: options.from,
          against: options.against,
          project: shared.project,
          cwd: dependencies.cwd,
          out: options.out,
        });
        writeOut(
          options.json === true
            ? jsonPayload(result)
            : `Compared ${flow}: ${result.changed.length} changed, ${result.unchanged.length} unchanged, ${result.newFindings.length} new / ${result.fixedFindings.length} fixed finding(s) — ${result.reportPath}`,
        );
      },
    );

  program
    .command("receipt")
    .description(
      "write a shareable receipt (Markdown and one-file HTML) for the latest verify or gate run",
    )
    .option("--out <dir>", "output directory (default: .idiom/receipt)")
    .option("--json", "print receipt paths as JSON")
    .action(async (options, command: Command) => {
      const shared = command.optsWithGlobals<SharedOptions>();
      const { flows, ...result } = await receiptCommand({
        project: shared.project,
        cwd: dependencies.cwd,
        out: options.out,
      });
      writeOut(
        options.json
          ? jsonPayload(result)
          : `Receipt for ${result.kind} ${flows.join(", ")}: ${result.outcome} — ${result.markdownPath}, ${result.htmlPath}`,
      );
    });

  program
    .command("report")
    .description("open a review or verify HTML report in the default browser")
    .argument("[runId]", "report run id; defaults to the newest HTML report")
    .option("--json", "print { runId, reportPath, trend } as JSON")
    .option(
      "--show",
      "print the next report to the Idiom maintainers, exactly as it would be sent",
    )
    .option("--on", "turn reports to the Idiom maintainers on for this project")
    .option(
      "--off",
      "turn reports to the Idiom maintainers off for this project and clear its queue",
    )
    .action(
      async (
        runId: string | undefined,
        options: {
          json?: boolean;
          show?: boolean;
          on?: boolean;
          off?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const consentFlags = (["show", "on", "off"] as const).filter(
          (flag) => options[flag] === true,
        );
        if (consentFlags.length > 1)
          throw new IdiomError("--show, --on and --off are mutually exclusive");
        if (
          consentFlags.length === 1 &&
          (runId !== undefined || options.json === true)
        )
          throw new IdiomError(
            `--${consentFlags[0]} cannot be combined with a run id or --json`,
          );
        const consentOptions = {
          project: shared.project,
          cwd: dependencies.cwd,
          env: dependencies.maintainerReport?.env ?? process.env,
          now: dependencies.maintainerReport?.now,
          queueDirectory: dependencies.maintainerReport?.queueDirectory,
        };
        if (options.show === true) {
          const shown = await showReport(consentOptions);
          writeOut(shown.stdout);
          for (const line of shown.stderr) writeErr(line);
          return;
        }
        if (options.on === true || options.off === true) {
          writeOut(
            await setReportConsent({
              ...consentOptions,
              on: options.on === true,
            }),
          );
          return;
        }
        const result = await reportCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          runId,
          dependencies: dependencies.report,
        });
        const humanFound = await summarizeMisses({
          projectDirectory: result.projectDirectory,
        }).catch(() => undefined);
        if (options.json === true) {
          writeOut(
            jsonPayload({
              runId: result.runId,
              reportPath: result.reportPath,
              trend: result.trend,
              ...(humanFound ? { humanFound } : {}),
            }),
          );
          return;
        }
        writeOut(`Opened report ${result.runId} — ${result.reportPath}`);
        if (humanFound)
          writeOut(
            humanFoundLine(
              humanFound,
              reviewDependencies.now?.() ?? new Date(),
            ),
          );
        for (const trend of result.trend)
          for (const line of renderTrend(trend)) writeOut(line);
      },
    );

  program
    .command("decide")
    .description(
      "record accept or reject decisions for reviewed findings, or acknowledge one tracked elsewhere",
    )
    .argument("[finding]", "finding id; the same as --finding")
    .option(
      "--reattribute <range>",
      "correct attribution for original observed commits in from..to",
    )
    .addOption(
      new Option("--actor <actor>", "execution actor override").choices([
        "human",
        "agent",
      ]),
    )
    .option("--list", "list finding lifecycles without writing decisions")
    .option(
      "--json",
      "with --list or --pending, print machine-readable decisions",
    )
    .option(
      "--pending",
      "list explicit unresolved reference and ruling questions",
    )
    .option("--decision <id>", "record a ruling answer in the decision log")
    .option("--candidate <index>", "choose a one-based ruling candidate")
    .option("--wording <text>", "record a custom rule")
    .option("--no-rule", "record that no rule is needed")
    .option("--add-step", "add the questioned scale step")
    .option("--token <name>", "token name for --add-step")
    .option("--drift", "keep reporting the questioned value as drift")
    .option("--build <slug>", "external answer build provenance")
    .option("--escalation <id>", "external answer escalation provenance")
    .option("--finding <id>", "finding id to decide non-interactively")
    .option(
      "--group <id>",
      "finding group id to decide non-interactively; applies to every member",
    )
    .option(
      "--ratify",
      "a person accepts every check setting this change loosened (needs --reason; refused in agent sessions)",
    )
    .option(
      "--contract-removal <role name>",
      "authorize removal of a named interaction (needs --reason)",
    )
    .option(
      "--repeated-change <id>",
      "answer a repeated-change question with --keep, --revert or --wording (needs --reason)",
    )
    .option("--keep", "with --repeated-change, keep the change")
    .option("--revert", "with --repeated-change, record that it is reverted")
    .option("--accept", "accept the selected finding")
    .option("--reject", "reject the selected finding")
    .option(
      "--choose <reference>",
      "for a design decision, the design reference that is intended",
    )
    .addOption(
      new Option("--scope <scope>", "rejection scope").choices([
        "instance",
        "rule",
      ]),
    )
    .option(
      "--reason <text>",
      "decision reason (required with --accept); with --ack, alias for --note (at least 12 characters)",
    )
    .option(
      "--ack <reference>",
      "acknowledge the finding as tracked elsewhere (a ticket id or URL): it stays in reports but no longer counts toward --fail-on or as new",
    )
    .option("--unack", "remove the finding's acknowledgement; it counts again")
    .option(
      "--note <text>",
      "with --reattribute, a required correction note; with --ack, an acknowledgement note (or use --reason)",
    )
    .option(
      "--until <date>",
      "with --ack, the last day (YYYY-MM-DD) the acknowledgement holds",
    )
    .action(
      async (
        positional: string | undefined,
        options: {
          actor?: "human" | "agent";
          reattribute?: string;
          ratify?: boolean;
          contractRemoval?: string;
          repeatedChange?: string;
          keep?: boolean;
          revert?: boolean;
          pending?: boolean;
          decision?: string;
          candidate?: string;
          wording?: string;
          rule?: boolean;
          addStep?: boolean;
          token?: string;
          drift?: boolean;
          build?: string;
          escalation?: string;
          finding?: string;
          group?: string;
          accept?: boolean;
          reject?: boolean;
          choose?: string;
          scope?: "instance" | "rule";
          reason?: string;
          list?: boolean;
          ack?: string;
          unack?: boolean;
          note?: string;
          until?: string;
          json?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        if (options.repeatedChange !== undefined) {
          const {
            repeatedChange,
            keep,
            revert,
            wording,
            reason,
            build,
            escalation,
            actor,
            ...others
          } = options;
          if (
            positional !== undefined ||
            Object.entries(others).some(
              ([key, value]) =>
                value !== undefined && !(key === "rule" && value === true),
            )
          )
            throw new IdiomError(
              "--repeated-change cannot be combined with other decision modes; give --keep, --revert or --wording with --reason",
            );
          const result = await repeatedChangeCommand({
            id: repeatedChange,
            keep,
            revert,
            wording,
            reason,
            build,
            escalation,
            actor,
            project: shared.project,
            cwd: dependencies.cwd,
            dependencies: dependencies.decide,
          });
          writeOut(
            `Repeated change ${result.outcome} recorded: ${repeatedChange} (${result.path})`,
          );
          return;
        }
        if (options.keep === true || options.revert === true)
          throw new IdiomError("--keep and --revert require --repeated-change");
        if (options.contractRemoval !== undefined) {
          const { contractRemoval, reason, ...others } = options;
          if (
            positional !== undefined ||
            Object.entries(others).some(
              ([key, value]) =>
                value !== undefined && !(key === "rule" && value === true),
            )
          )
            throw new IdiomError(
              "--contract-removal cannot be combined with other decision modes; give only --reason",
            );
          const path = await contractRemovalCommand({
            removal: contractRemoval,
            reason,
            project: shared.project,
            cwd: dependencies.cwd,
            dependencies: dependencies.decide,
          });
          writeOut(`Contract removal recorded: ${contractRemoval} (${path})`);
          return;
        }
        if (options.ratify === true) {
          const { ratify: _ratify, reason, ...others } = options;
          if (options.actor !== undefined)
            throw new IdiomError(
              "--ratify takes no --actor: only a person in their own terminal can ratify",
            );
          if (
            positional !== undefined ||
            Object.entries(others).some(
              ([key, value]) =>
                value !== undefined && !(key === "rule" && value === true),
            )
          )
            throw new IdiomError(
              "--ratify cannot be combined with other decision modes; give only --reason",
            );
          await ratifyCommand({
            project: shared.project,
            cwd: dependencies.cwd,
            reason,
            dependencies: {
              ...dependencies.decide,
              ...(dependencies.integrity?.actor === undefined
                ? {}
                : { actor: dependencies.integrity.actor }),
            },
            write: writeOut,
          });
          return;
        }
        if (
          options.json === true &&
          options.list !== true &&
          options.pending !== true
        )
          throw new IdiomError(
            "--json applies only to idiom decide --list or --pending; add --list or --pending",
          );
        if (
          positional !== undefined &&
          options.finding !== undefined &&
          positional !== options.finding
        )
          throw new IdiomError(
            `the finding ${positional} and --finding ${options.finding} disagree; give one`,
          );
        const result = await decideCommand({
          ...options,
          noRule: options.rule === false ? true : undefined,
          project: shared.project,
          cwd: dependencies.cwd,
          finding: positional ?? options.finding,
          group: options.group,
          accept: options.accept,
          reject: options.reject,
          choose: options.choose,
          scope: options.scope,
          reason: options.reason,
          list: options.list,
          json: options.json,
          ack: options.ack,
          unack: options.unack,
          note: options.note,
          until: options.until,
          dependencies: dependencies.decide,
          write: writeOut,
        });
        if (options.json === true) {
          writeOut(
            jsonPayload(
              options.pending
                ? {
                    decisionNeeded: result.decisionNeeded ?? [],
                    decisionQuestion: result.decisionQuestion ?? "",
                  }
                : { lifecycles: result.lifecycles ?? [] },
            ),
          );
          return;
        }
        const acknowledgement = result.acknowledgement;
        if (result.corrected !== undefined)
          writeOut(
            `Attribution: ${result.corrected} corrected — ${result.path}`,
          );
        else if (result.acknowledged === 1 && acknowledgement !== undefined)
          writeOut(
            `Acknowledged ${acknowledgement.findingId} for ${acknowledgement.reference}${acknowledgement.until === undefined ? "" : ` until ${acknowledgement.until}`}. It stays in reports and no longer counts toward --fail-on or as new — ${result.path}`,
          );
        else if (result.unacknowledged === 1 && acknowledgement !== undefined)
          writeOut(
            `Removed the acknowledgement on ${acknowledgement.findingId} (${acknowledgement.reference}); it counts again — ${result.path}`,
          );
        else if (result.listed !== true)
          writeOut(
            `Decisions: ${result.accepted} accepted, ${result.rejected} rejected, ${result.skipped} skipped — ${result.path}`,
          );
      },
    );

  // `--json` and `--research` live on the parent so `idiom brief "<request>"
  // --research --json` parses, and the parent consumes them wherever they
  // appear: subcommands must read them from optsWithGlobals(), not options.
  type BriefFlags = SharedOptions & { json?: boolean; research?: boolean };
  const briefFlags = (command: Command, name: string): BriefFlags => {
    const flags = command.optsWithGlobals<BriefFlags>();
    if (flags.research === true)
      throw new IdiomError(
        `--research applies only to idiom brief "<request>" --research, not idiom brief ${name}`,
      );
    return flags;
  };
  const brief = program
    .command("brief")
    .description(
      "before a UI ticket: triage the design decision, plan the research, record the brief, ask, and decide",
    )
    .argument("[request]", "the request text, or a path to a draft ticket")
    .option(
      "--research",
      "triage, research and draft options through the configured review provider, then store the brief",
    )
    .option("--json", "with --research, print the outcome as JSON")
    .action(async (request: string | undefined, _options, command: Command) => {
      if (request === undefined) {
        command.help({ error: true });
        return;
      }
      const flags = command.optsWithGlobals<BriefFlags>();
      if (flags.research !== true)
        throw new IdiomError(
          "pass --research to run research through your review provider, or use idiom brief triage",
        );
      const result = await briefResearchCommand({
        project: flags.project,
        cwd: dependencies.cwd,
        request,
        onFallback: (fallback) =>
          writeErr(
            `Warning: brief research used fallback provider ${fallback.to} after ${fallback.from} failed: ${fallback.reason}`,
          ),
        onProgress: (message) => writeErr(message),
        onWarning: writeErr,
        dependencies: dependencies.brief,
      });
      writeOut(renderBriefResearch(result, flags.json === true));
    });

  brief
    .command("triage")
    .description(
      "say whether a request or draft ticket holds a design decision, and which questions it leaves open",
    )
    .argument("<request>", "the request text, or a path to a draft ticket")
    .option("--json", "print { id, verdict, reason, questions } as JSON")
    .option(
      "--no-model",
      "print the rubric and answer shape for the calling agent to apply",
    )
    .action(
      async (
        request: string,
        options: { model?: boolean },
        command: Command,
      ) => {
        const shared = briefFlags(command, "triage");
        writeOut(
          await briefTriageCommand({
            project: shared.project,
            cwd: dependencies.cwd,
            request,
            json: shared.json,
            noModel: options.model === false,
            onFallback: (fallback) =>
              writeErr(
                `Warning: triage used fallback provider ${fallback.to} after ${fallback.from} failed: ${fallback.reason}`,
              ),
            dependencies: dependencies.brief,
          }),
        );
      },
    );

  brief
    .command("research")
    .description(
      "pick two or three comparable products, capture their equivalent public screens as references, and propose measured criteria",
    )
    .argument("<request>", "the request text")
    .option(
      "--viewport <name>",
      "project viewport to capture at (default: the first)",
    )
    .option(
      "--json",
      "print { request, terms, comparables, criteria, warnings } as JSON",
    )
    .action(
      async (
        request: string,
        options: { viewport?: string },
        command: Command,
      ) => {
        const shared = briefFlags(command, "research");
        const result = await briefComparablesCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          request,
          viewport: options.viewport,
          dependencies: dependencies.brief,
        });
        writeOut(renderComparableResearch(result, shared.json === true));
      },
    );

  brief
    .command("gate")
    .description(
      "warn when a ticket holds a design decision without a decided brief (exit 0 unless --strict)",
    )
    .argument("<tickets...>", "ticket Markdown files to check")
    .option("--strict", "exit 1 when any ticket needs a decided brief")
    .option("--json", "print { strict, warnings, tickets } as JSON")
    .action(
      async (
        tickets: string[],
        options: { strict?: boolean },
        command: Command,
      ) => {
        const shared = briefFlags(command, "gate");
        const result = await briefGateCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          tickets,
          strict: options.strict,
          onFallback: (fallback) =>
            writeErr(
              `Warning: triage used fallback provider ${fallback.to} after ${fallback.from} failed: ${fallback.reason}`,
            ),
          dependencies: dependencies.brief,
        });
        if (shared.json === true) writeOut(jsonPayload(gateJson(result)));
        else {
          const rendered = renderGate(result);
          if (rendered !== "") writeOut(rendered);
        }
        if (options.strict === true && result.warnings > 0)
          throw new IdiomError(
            `brief gate: ${result.warnings} ticket(s) need a decided brief`,
          );
      },
    );

  brief
    .command("lint")
    .description(
      "warn when an acceptance criterion caps a size, time, count or length with no floor or outcome (exit 0 unless --strict)",
    )
    .argument("<files...>", "ticket or spec Markdown files to check")
    .option("--strict", "exit 1 when any criterion needs a floor or outcome")
    .option("--json", "print { strict, warnings, files } as JSON")
    .action(
      async (
        files: string[],
        options: { strict?: boolean },
        command: Command,
      ) => {
        const shared = briefFlags(command, "lint");
        const result = await briefLintCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          files,
          strict: options.strict,
          onWarning: writeErr,
        });
        if (shared.json === true) writeOut(jsonPayload(lintJson(result)));
        else {
          const rendered = renderLint(result);
          if (rendered !== "") writeOut(rendered);
        }
        if (options.strict === true && result.warnings > 0)
          throw new IdiomError(
            `brief lint: ${result.warnings} criterion warning(s) need a floor or outcome`,
          );
      },
    );

  brief
    .command("plan")
    .description(
      "print research instructions for the calling agent: questions, references, checks, standards, budget and the record shape",
    )
    .argument(
      "<target>",
      "a triage id from idiom brief triage, the request text, or a path to a draft ticket",
    )
    .option(
      "--question <text>",
      "an open question to research (repeatable; skips the model triage)",
      (value: string, previous: string[] = []) => [...previous, value],
    )
    .option("--minutes <n>", "research time budget in minutes (default 10)")
    .option("--json", "print the plan as JSON")
    .action(
      async (
        target: string,
        options: { question?: string[]; minutes?: string },
        command: Command,
      ) => {
        const shared = briefFlags(command, "plan");
        writeOut(
          await briefPlanCommand({
            project: shared.project,
            cwd: dependencies.cwd,
            target,
            questions: options.question,
            minutes:
              options.minutes === undefined
                ? undefined
                : Number(options.minutes),
            json: shared.json,
            onFallback: (fallback) =>
              writeErr(
                `Warning: triage used fallback provider ${fallback.to} after ${fallback.from} failed: ${fallback.reason}`,
              ),
            dependencies: dependencies.brief,
          }),
        );
      },
    );

  brief
    .command("record")
    .description(
      "validate an agent's research and options, store the decision brief, and print the question to ask",
    )
    .argument("[file]", "brief input JSON; omit or pass - to read stdin")
    .option("--json", "print { slug, outcome, status, markdownPath, ask }")
    .action(async (file: string | undefined, _options, command: Command) => {
      const shared = briefFlags(command, "record");
      const recorded = await briefRecordCommand({
        project: shared.project,
        cwd: dependencies.cwd,
        file,
        dependencies: dependencies.brief,
        onWarning: writeErr,
      });
      if (shared.json === true) {
        writeOut(jsonPayload(briefRecordJson(recorded)));
        return;
      }
      writeOut(
        [
          `Recorded brief ${recorded.slug} (${recorded.outcome}, ${recorded.brief.status}) — ${recorded.markdownRelative}`,
          ...renderBriefLint(recorded.lint),
          ...(recorded.ask === undefined
            ? recorded.brief.decidedBy === undefined
              ? []
              : [`Decided by ${recorded.brief.decidedBy}`]
            : ["", renderAsk(recorded.ask, recorded.slug)]),
        ].join("\n"),
      );
    });

  brief
    .command("decide")
    .description(
      "record the requester's choice and regenerate the ticket-ready brief",
    )
    .argument("<slug>", "brief name from idiom brief list")
    .requiredOption("--option <id>", "the chosen option id")
    .option("--by <name>", "who decided (default requester)")
    .option("--json", "print the decision as JSON")
    .action(
      async (
        slug: string,
        options: { option: string; by?: string },
        command: Command,
      ) => {
        const shared = briefFlags(command, "decide");
        const decided = await briefDecideCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          slug,
          option: options.option,
          by: options.by,
          dependencies: dependencies.brief,
        });
        writeOut(
          shared.json === true
            ? jsonPayload(briefDecideJson(decided))
            : renderBriefDecide(decided),
        );
      },
    );

  brief
    .command("list")
    .description("list stored decision briefs, newest first")
    .option("--json", "print the stored briefs as JSON")
    // The removed --array flag names its replacement instead of commander's
    // generic unknown-option error; exitOverride keeps the failure inside run().
    .exitOverride()
    .configureOutput({
      outputError: (message, write) =>
        write(
          /^error: unknown option '--array(=[^']*)?'/.test(message)
            ? `Error: ${BRIEF_LIST_ARRAY_REMOVED}\n`
            : message,
        ),
    })
    .action(async (_options, command: Command) => {
      const shared = briefFlags(command, "list");
      const entries = await briefListCommand({
        project: shared.project,
        cwd: dependencies.cwd,
      });
      if (shared.json !== true) {
        writeOut(renderBriefList(entries));
        return;
      }
      const briefs = entries.map((entry) =>
        "error" in entry ? entry : entry.brief,
      );
      writeOut(jsonPayload({ briefs }));
    });

  brief
    .command("show")
    .description("print one stored decision brief")
    .argument("<slug>", "brief name from idiom brief list")
    .option("--json", "print the stored record as JSON")
    .action(async (slug: string, _options, command: Command) => {
      const shared = briefFlags(command, "show");
      writeOut(
        await briefShowCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          slug,
          json: shared.json,
        }),
      );
    });

  brief
    .command("export")
    .description(
      "write a decided brief as a design asset: README, criteria.json and reference screenshots",
    )
    .argument("<slug>", "brief name from idiom brief list")
    .requiredOption("--out <dir>", "a new or empty directory to write")
    .option(
      "--capture",
      "capture the asserted states now instead of using the latest capture",
    )
    .option("--json", "print the export as JSON")
    .action(
      async (
        slug: string,
        options: { out: string; capture?: boolean },
        command: Command,
      ) => {
        const shared = briefFlags(command, "export");
        const cwd = dependencies.cwd ?? process.cwd();
        const exported = await briefExportCommand({
          project: shared.project,
          cwd,
          slug,
          out: options.out,
          capture: options.capture,
          dependencies: {
            ...dependencies.brief,
            capture: dependencies.capture,
          },
        });
        writeOut(
          shared.json === true
            ? jsonPayload(briefExportJson(exported, cwd))
            : renderBriefExport(exported, cwd),
        );
      },
    );

  brief
    .command("attach")
    .description(
      "export a decided brief and attach it to an autobuild ticket as its design asset (never moves the ticket)",
    )
    .argument("<slug>", "brief name from idiom brief list")
    .requiredOption("--ticket <id>", "the autobuild ticket id")
    .option(
      "--capture",
      "capture the asserted states now instead of using the latest capture",
    )
    .option("--json", "print the attachment as JSON")
    .action(
      async (
        slug: string,
        options: { ticket: string; capture?: boolean },
        command: Command,
      ) => {
        const shared = briefFlags(command, "attach");
        const attached = await briefAttachCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          slug,
          ticket: options.ticket,
          capture: options.capture,
          dependencies: {
            ...dependencies.brief,
            capture: dependencies.capture,
          },
        });
        writeOut(
          shared.json === true
            ? jsonPayload(briefAttachJson(attached))
            : renderBriefAttach(attached),
        );
      },
    );

  program
    .command("ruling")
    .description("record a reviewed design ruling or explicit no-rule outcome")
    .requiredOption("--decision <id>", "unruled decision id")
    .option("--candidate <number>", "one-based candidate ruling number")
    .option("--wording <text>", "record custom ruling wording")
    .option("--no-rule", "record that this decision deliberately needs no rule")
    .option(
      "--add-step",
      "design-system question: add the value as a step for its context",
    )
    .option(
      "--token <name>",
      "token name for --add-step (defaults to the suggestion)",
    )
    .option(
      "--drift",
      "design-system question: keep reporting the value as drift (skip by not answering)",
    )
    .action(
      async (
        options: {
          decision: string;
          candidate?: string;
          wording?: string;
          rule?: boolean;
          addStep?: boolean;
          token?: string;
          drift?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const result = await rulingCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          decision: options.decision,
          candidate: options.candidate,
          wording: options.wording,
          noRule: options.rule === false,
          addStep: options.addStep,
          token: options.token,
          drift: options.drift,
          dependencies: dependencies.ruling,
          write: writeOut,
        });
        writeOut(
          result.recorded
            ? `Recorded ${options.decision} — ${result.path}`
            : `Cancelled ${options.decision}; no files changed.`,
        );
      },
    );

  program
    .command("learn")
    .description("record, list, cover, export or harvest human-found misses")
    .argument(
      "[observation]",
      'what is wrong, e.g. "the override dots should be 8px"',
    )
    .option(
      "--state <state>",
      "the flow state the miss was seen on (optional: found from --screenshot or the words)",
    )
    .option("--flow <id>", "the flow, when several declare the state")
    .option("--from-brief <slug>", "the decided brief this rejection is about")
    .option(
      "--screenshot <png>",
      "the screenshot the human annotated; without --state it is matched to the closest captured state",
    )
    .option("--from <runId>", "resolve against this stored capture")
    .option(
      "--selector <css>",
      "the element(s) meant, instead of resolving the subject (repeatable)",
      (value: string, previous: string[]) => [...previous, value],
      [],
    )
    .option("--ruling", "record the observation as a design-law ruling")
    .option("--wording <text>", "ruling wording (with --ruling)")
    .addOption(
      new Option(
        "--fail-on <severity>",
        "explain the miss against a gate run at this level (blocker, major, minor, never)",
      ).choices(["blocker", "major", "minor", "never"]),
    )
    .option("--yes", "apply without the confirmation prompt")
    .option("--list", "list human-found misses and their coverage")
    .option("--covered <id>", "mark a miss covered")
    .option(
      "--by <rule|fixture>",
      "rule or fixture covering the miss (with --covered)",
    )
    .option(
      "--fixture <id>",
      "export an open miss as a regression fixture skeleton",
    )
    .option(
      "--out <dir>",
      "fixture destination (with --fixture), or the directory tracker to file into (with --feedback --file-tickets)",
    )
    .option(
      "--harvest",
      "record UI corrections already written in autobuild escalation answers and pull request review comments",
    )
    .option(
      "--since <date>",
      "harvest from this ISO date or date-time instead of the last harvest (with --harvest)",
    )
    .option(
      "--dry-run",
      "show what --harvest or --feedback would record; write nothing",
    )
    .option(
      "--feedback <file|dir>",
      "read written feedback (Markdown or text) and map each item to covered, decided, fixed, miss or not-ui; misses are recorded",
    )
    .option(
      "--file-tickets",
      "with --feedback: file a triage ticket per miss (never promoted) instead of writing drafts",
    )
    .option(
      "--model",
      "with --feedback: ask the configured provider about unmatched items; every match must cite known evidence",
    )
    .addOption(
      new Option(
        "--tracker <tracker>",
        "with --feedback --file-tickets: where tickets go (default auto)",
      ).choices(["auto", "autobuild", "directory"]),
    )
    .option(
      "--triage-state <name>",
      "with --feedback --file-tickets: the autobuild triage state to create tickets in",
    )
    .option(
      "--confirm [ids...]",
      "apply harvested rule candidates in one pass (all open ones when no ids)",
    )
    .option(
      "--import <file.md|name>",
      "import a Markdown table of misses; with --list, filter to an import",
    )
    .option(
      "--replay <name|file>",
      "report how many of an import's misses the latest checks catch, miss, or cannot measure",
    )
    .option(
      "--corrections",
      "list proposals learned from your edits of verified agent UI changes",
    )
    .option(
      "--batch",
      "with --corrections: the once-a-day batch of at most three proposals",
    )
    .option(
      "--accept-correction <id>",
      "remember a learned correction as a decision (needs --reason)",
    )
    .option(
      "--decline-correction <id>",
      "decline a learned correction; it is not proposed again (needs --reason)",
    )
    .option(
      "--reason <text>",
      "why, with --accept-correction or --decline-correction",
    )
    .option(
      "--json",
      "print JSON (with --list, --harvest, --feedback, --import <file.md>, --replay, --corrections, a correction answer, or an observation with --yes)",
    )
    .action(
      async (
        observation: string | undefined,
        options: {
          import?: string;
          replay?: string;
          list?: boolean;
          covered?: string;
          by?: string;
          fixture?: string;
          out?: string;
          json?: boolean;
          state?: string;
          flow?: string;
          fromBrief?: string;
          screenshot?: string;
          from?: string;
          selector: string[];
          ruling?: boolean;
          wording?: string;
          failOn?: "blocker" | "major" | "minor" | "never";
          yes?: boolean;
          harvest?: boolean;
          since?: string;
          dryRun?: boolean;
          feedback?: string;
          fileTickets?: boolean;
          model?: boolean;
          tracker?: "auto" | "autobuild" | "directory";
          triageState?: string;
          confirm?: boolean | string[];
          corrections?: boolean;
          batch?: boolean;
          acceptCorrection?: string;
          declineCorrection?: string;
          reason?: string;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        const importing = options.import !== undefined && !options.list;
        if (options.batch === true && options.corrections !== true)
          throw new IdiomError("--batch requires --corrections");
        const modes = [
          observation !== undefined,
          options.list === true,
          options.covered !== undefined,
          options.fixture !== undefined,
          options.harvest === true,
          options.feedback !== undefined,
          options.confirm !== undefined,
          importing,
          options.replay !== undefined,
          options.corrections === true,
          options.acceptCorrection !== undefined,
          options.declineCorrection !== undefined,
        ].filter(Boolean).length;
        if (modes !== 1)
          throw new IdiomError(
            "choose exactly one learn mode: an observation, --list, --covered <id>, --fixture <id>, --harvest, --feedback <file|dir>, --confirm [ids...], --import <file.md>, --replay <import>, --corrections, --accept-correction <id> or --decline-correction <id>",
          );
        const answering =
          options.acceptCorrection !== undefined
            ? { kind: "accept" as const, id: options.acceptCorrection }
            : options.declineCorrection !== undefined
              ? { kind: "decline" as const, id: options.declineCorrection }
              : undefined;
        if (options.reason !== undefined && answering === undefined)
          throw new IdiomError(
            "--reason applies only to --accept-correction or --decline-correction",
          );
        if (
          (options.corrections === true || answering !== undefined) &&
          options.yes === true
        )
          throw new IdiomError(
            "--yes never answers a learned correction; a person accepts or declines it with --accept-correction or --decline-correction and --reason",
          );
        if (options.corrections === true || answering !== undefined) {
          if (answering !== undefined && !options.reason?.trim())
            throw new IdiomError(
              `--${answering.kind}-correction needs a non-blank --reason`,
            );
          const result = await learnCorrectionsCommand({
            project: shared.project,
            cwd: dependencies.cwd,
            mode:
              answering === undefined
                ? { kind: options.batch === true ? "batch" : "list" }
                : { ...answering, reason: options.reason ?? "" },
            dependencies: dependencies.corrections,
          });
          writeOut(
            options.json ? jsonPayload(result) : renderLearnCorrections(result),
          );
          return;
        }
        if (options.since !== undefined && options.harvest !== true)
          throw new IdiomError("--since requires --harvest");
        const feedback = options.feedback !== undefined;
        if (options.dryRun === true && options.harvest !== true && !feedback)
          throw new IdiomError("--dry-run requires --harvest or --feedback");
        for (const [flag, set] of [
          ["--file-tickets", options.fileTickets === true],
          ["--model", options.model === true],
          ["--tracker", options.tracker !== undefined],
          ["--triage-state", options.triageState !== undefined],
        ] as const)
          if (set && !feedback)
            throw new IdiomError(`${flag} requires --feedback`);
        if (
          (options.tracker !== undefined ||
            options.triageState !== undefined) &&
          options.fileTickets !== true
        )
          throw new IdiomError(
            `${options.tracker !== undefined ? "--tracker" : "--triage-state"} requires --file-tickets`,
          );
        if (options.by !== undefined && options.covered === undefined)
          throw new IdiomError("--by requires --covered");
        if (feedback && options.out !== undefined) {
          if (options.fileTickets !== true)
            throw new IdiomError(
              "--out with --feedback names the directory tracker; it requires --file-tickets",
            );
          if (options.tracker === "autobuild")
            throw new IdiomError(
              "--out names a directory tracker; it cannot be used with --tracker autobuild",
            );
        } else if (options.out !== undefined && options.fixture === undefined)
          throw new IdiomError("--out requires --fixture");
        if (
          options.json &&
          !options.list &&
          options.harvest !== true &&
          !feedback &&
          !importing &&
          options.replay === undefined &&
          observation === undefined
        )
          throw new IdiomError(
            "--json requires --list, --harvest, --feedback, --import <file.md>, --replay or an observation",
          );
        if (options.failOn !== undefined && observation === undefined)
          throw new IdiomError(
            "--fail-on applies only when recording an observation",
          );
        if (options.json && observation !== undefined && options.yes !== true)
          throw new IdiomError("--json records without prompting; pass --yes");
        if (
          importing ||
          options.replay !== undefined ||
          options.list ||
          feedback
        ) {
          const conflicting = [
            options.state !== undefined && "--state",
            options.screenshot !== undefined && "--screenshot",
            options.selector.length > 0 && "--selector",
            options.ruling === true && "--ruling",
            options.wording !== undefined && "--wording",
            options.fromBrief !== undefined && "--from-brief",
          ].filter((flag): flag is string => typeof flag === "string");
          if (conflicting.length > 0)
            throw new IdiomError(
              `${conflicting.join(", ")} ${conflicting.length === 1 ? "applies" : "apply"} only to an observation, not with ${importing ? "--import" : options.replay !== undefined ? "--replay" : feedback ? "--feedback" : "--list"}`,
            );
        }
        const projectOptions = {
          project: shared.project,
          cwd: dependencies.cwd,
        };
        if (options.harvest === true) {
          const result = await learnHarvestCommand({
            ...projectOptions,
            flow: options.flow,
            since: options.since,
            dryRun: options.dryRun,
            dependencies: dependencies.learn,
          });
          writeOut(options.json ? jsonPayload(result) : renderHarvest(result));
          return;
        }
        if (options.feedback !== undefined) {
          const learn = dependencies.learn;
          const result = await learnFeedbackCommand({
            ...projectOptions,
            path: options.feedback,
            flow: options.flow,
            dryRun: options.dryRun,
            fileTickets: options.fileTickets,
            tracker: options.tracker,
            out: options.out,
            triageState: options.triageState,
            model: options.model,
            dependencies: {
              ...learn?.feedback,
              clock: learn?.feedback?.clock ?? learn?.clock,
            },
          });
          writeOut(
            options.json ? jsonPayload(result) : renderLearnFeedback(result),
          );
          return;
        }
        if (options.confirm !== undefined) {
          const outcomes = await learnConfirmCommand({
            ...projectOptions,
            ids: Array.isArray(options.confirm) ? options.confirm : [],
            yes: options.yes,
            dependencies: dependencies.learn,
            write: writeOut,
          });
          writeOut(renderConfirm(outcomes));
          return;
        }
        if (importing && options.import !== undefined) {
          const result = await learnImportCommand({
            ...projectOptions,
            file: options.import,
            flow: options.flow,
            clock: dependencies.learn?.clock,
          });
          writeOut(
            options.json ? jsonPayload(result) : renderLearnImport(result),
          );
          return;
        }
        if (options.replay !== undefined) {
          const result = await learnReplayCommand({
            ...projectOptions,
            importName: options.replay,
          });
          writeOut(
            options.json ? jsonPayload(result) : renderLearnReplay(result),
          );
          if (result.measured === 0)
            throw new IdiomError(replayUnmeasuredMessage(result));
          return;
        }
        if (options.list) {
          const result = await learnListCommand({
            ...projectOptions,
            importName: options.import,
          });
          writeOut(
            options.json
              ? jsonPayload(result)
              : renderLearnList(
                  result,
                  dependencies.learn?.clock?.() ?? new Date(),
                ),
          );
          return;
        }
        if (options.covered !== undefined) {
          if (options.by === undefined)
            throw new IdiomError("--covered requires --by <rule|fixture>");
          const result = await learnCoveredCommand({
            ...projectOptions,
            id: options.covered,
            by: options.by,
            clock: dependencies.learn?.clock,
          });
          writeOut(
            `Marked ${result.id} covered by ${result.by} — .idiom/learned.jsonl\nCommit this file.`,
          );
          return;
        }
        if (options.fixture !== undefined) {
          if (options.out === undefined)
            throw new IdiomError("--fixture requires --out <dir>");
          const result = await learnFixtureCommand({
            ...projectOptions,
            id: options.fixture,
            out: options.out,
            launch: dependencies.learn?.launch,
          });
          writeOut(`Wrote fixture skeleton: ${result.paths.join(", ")}`);
          return;
        }
        if (observation === undefined)
          throw new IdiomError("describe what is wrong; pass an observation");
        const result = await learnCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          observation,
          state: options.state,
          flow: options.flow,
          fromBrief: options.fromBrief,
          screenshot: options.screenshot,
          from: options.from,
          selectors:
            options.selector.length === 0 ? undefined : options.selector,
          ruling: options.ruling,
          wording: options.wording,
          failOn: options.failOn,
          yes: options.yes,
          dependencies: dependencies.learn,
          // JSON keeps stdout to the payload; the narrative goes to stderr.
          write: options.json ? writeErr : writeOut,
        });
        if (options.json) {
          writeOut(jsonPayload(result));
          return;
        }
        writeOut(
          result.recorded
            ? `Recorded ${result.id} (${result.kind})${result.proposal === undefined ? "" : ", open, with a draft flow state proposal"} — ${result.paths.join(", ")}\n${result.next}`
            : "Cancelled; no files changed.",
        );
      },
    );

  program
    .command("instruction")
    .description("emit one accepted finding as a paste-ready instruction")
    .requiredOption("--finding <id>", "accepted finding id")
    .action(async (options: { finding: string }, command: Command) => {
      const shared = command.optsWithGlobals<SharedOptions>();
      writeOut(
        await instructionCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          findingId: options.finding,
        }),
      );
    });

  program
    .command("tickets")
    .description("emit accepted findings as triage tickets")
    .option(
      "--finding <id>",
      "accepted finding id (repeatable)",
      (value: string, previous: string[]) => [...previous, value],
      [],
    )
    .option(
      "--cluster",
      "group accepted findings by component and category in triage",
    )
    .option("--out <dir>", "ticket output directory")
    .action(
      async (
        options: { finding: string[]; out?: string; cluster?: boolean },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        if (options.cluster === true) {
          writeOut(
            renderClusterTicketsResult(
              await clusterTicketsCommand({
                project: shared.project,
                cwd: dependencies.cwd,
                findingIds: options.finding,
                out: options.out,
              }),
            ),
          );
          return;
        }
        const result = await ticketsCommand({
          project: shared.project,
          cwd: dependencies.cwd,
          findingIds: options.finding,
          out: options.out,
        });
        const created = result.outcomes.filter(
          (outcome) => outcome.kind === "created",
        ).length;
        const existing = result.outcomes.filter(
          (outcome) => outcome.kind === "already-emitted",
        ).length;
        const resolved = result.outcomes.filter(
          (outcome) => outcome.kind === "already-resolved",
        ).length;
        const conflicts = result.outcomes.filter(
          (outcome) => outcome.kind === "conflict",
        ).length;
        const blocked = result.outcomes.filter(
          (outcome) => outcome.kind === "blocked",
        ).length;
        writeOut(
          `Tickets: ${created} created, ${existing} already emitted, ${resolved} already resolved, ${conflicts} conflict(s), ${blocked > 0 ? `${blocked} blocked, ` : ""}${result.ineligible.length} ineligible — ${result.outputDirectory}`,
        );
        for (const outcome of result.outcomes) {
          if (outcome.kind === "created")
            writeOut(`${outcome.findingId}: created ${outcome.path}`);
          else if (outcome.kind === "already-emitted")
            writeOut(
              `${outcome.findingId}: already emitted${outcome.state === undefined ? "" : ` in ${outcome.state}`} (${outcome.unchanged ? "unchanged" : "human-modified"}) — ${outcome.path}`,
            );
          else if (outcome.kind === "already-resolved")
            writeOut(
              outcome.path === undefined
                ? `${outcome.findingId}: already resolved (${outcome.status} lifecycle checkpoint)`
                : `${outcome.findingId}: already resolved as ${outcome.status} in ${outcome.state} — ${outcome.path}`,
            );
          else if (outcome.kind === "blocked")
            writeOut(
              `${outcome.findingId}: blocked by malformed tracker ticket — ${outcome.paths.join(", ")}`,
            );
          else
            writeOut(
              `${outcome.findingId}: tracker conflict — ${outcome.paths.join(", ")}`,
            );
        }
        for (const findingId of result.ineligible)
          writeOut(`${findingId}: not accepted; no ticket emitted`);
        for (const ticket of result.malformed)
          writeOut(`malformed tracker ticket: ${ticket.error}`);
      },
    );

  program
    .command("context")
    .description("emit a bounded design brief for write-time agent context")
    .argument("[flow]", "flow manifest id")
    .option(
      "--file <path>",
      "brief for the flow this source file maps to (a named flow wins)",
    )
    .option(
      "--max-bytes <n>",
      "lower the byte ceiling (6000-12000); the design floor always fits",
      parsePositiveInt,
    )
    .action(
      async (
        flow: string | undefined,
        options: { file?: string; maxBytes?: number },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        writeOut(
          await contextCommand({
            project: shared.project,
            flow,
            file: options.file,
            maxBytes: options.maxBytes,
            cwd: dependencies.cwd,
            dependencies: dependencies.context,
          }),
        );
      },
    );

  program
    .command("system")
    .description("render and open the evidence-derived design system")
    .option(
      "--learn [source]",
      "propose design rules from code, or tokens from a Figma file's variables or a Claude Design/artifact export",
    )
    .option("--yes", "apply the displayed learning without prompting")
    .option(
      "--refresh-design",
      "refetch pinned Figma frames instead of reusing .idiom/designs",
    )
    .action(async (_options, command: Command) => {
      const shared = command.optsWithGlobals<SharedOptions>();
      const local = command.opts<{
        learn?: boolean | string;
        yes?: boolean;
        refreshDesign?: boolean;
      }>();
      const result = await systemCommand({
        learn: local.learn !== undefined && local.learn !== false,
        ...(typeof local.learn === "string"
          ? { learnSource: local.learn }
          : {}),
        refreshDesign: local.refreshDesign,
        yes: local.yes,
        project: shared.project,
        cwd: dependencies.cwd,
        dependencies: {
          ...dependencies.system,
          write:
            dependencies.system?.write ??
            ((message: string) => writeOut(message)),
        },
      });
      writeOut(result.reportPath);
    });

  program
    .command("doctor")
    .description(
      "boot the application server once and diagnose why a run could not start",
    )
    .argument("[flow]", "flow manifest id")
    .option(
      "--port <port>",
      "serve the application on this port instead of a free one",
      parsePortOption,
    )
    .option("--json", "print the machine-readable report")
    .option(
      "--gate",
      "say whether the build gate will run here and what it would do; plans only, no capture",
    )
    .option(
      "--changed <base>",
      "with --gate: the base to plan against (default: the gate's own base)",
    )
    .option(
      "--start",
      "with --gate: also start the configured server and time readiness",
    )
    .action(
      async (
        flow: string | undefined,
        options: {
          port?: number;
          json?: boolean;
          gate?: boolean;
          changed?: string;
          start?: boolean;
        },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        if (options.gate !== true) {
          if (options.changed !== undefined)
            throw new IdiomError("--changed requires --gate");
          if (options.start === true)
            throw new IdiomError("--start requires --gate");
        } else {
          if (options.port !== undefined && options.start !== true)
            throw new IdiomError(
              "--port with --gate requires --start; the gate doctor starts no server otherwise",
            );
          const report = await runGateDoctor({
            flow,
            project: shared.project,
            cwd: dependencies.cwd,
            changed: options.changed,
            start: options.start,
            port: options.port,
            dependencies: {
              gate: { readHost: reviewDependencies.capture?.readHost },
              doctor: {
                process: dependencies.capture?.process,
                inheritedEnvironment:
                  dependencies.capture?.inheritedEnvironment,
                ...(options.json === true
                  ? {
                      onLeftoverServer: (message: string) => writeErr(message),
                    }
                  : {}),
              },
            },
          });
          writeOut(
            options.json === true
              ? jsonPayload(await withUpdate(report))
              : renderGateDoctor(report).trimEnd(),
          );
          if (!report.ready) {
            // As init --validate: the verdict and fix reach stderr too, the
            // stream a build log or wrapper reads.
            writeErr(report.verdict.line);
            if (report.verdict.fix !== undefined)
              writeErr(`Fix: ${report.verdict.fix}`);
            throw new CommanderError(
              EXIT_CODES.failed,
              "idiom.doctor-gate-not-ready",
              report.verdict.line,
            );
          }
          return;
        }
        const report = await runDoctor({
          flow,
          project: shared.project,
          cwd: dependencies.cwd,
          port: options.port,
          dependencies: {
            process: dependencies.capture?.process,
            inheritedEnvironment: dependencies.capture?.inheritedEnvironment,
            integrity: dependencies.integrity,
            // The human report prints these lines itself; --json keeps
            // stdout to the payload, so they go to stderr.
            ...(options.json === true
              ? { onLeftoverServer: (message: string) => writeErr(message) }
              : {}),
          },
        });
        writeOut(
          options.json === true
            ? jsonPayload(await withUpdate(report))
            : renderDoctorReport(report).trimEnd(),
        );
        if (report.failure !== undefined) {
          const step = report.steps.find((entry) => entry.status === "fail");
          throw new RunFailure({
            stage: report.failure.stage,
            cause: report.failure.cause,
            headline: report.failure.message,
            hint: report.failure.hint,
            detail: `idiom doctor: the ${step?.id ?? "first"} step failed`,
          });
        }
      },
    );

  program
    .command("turn-end")
    .description(
      "check the UI changed this turn and report what blocks done; what the Claude Code plugin's Stop hook runs (experimental)",
    )
    .requiredOption("--session <id>", "the agent session id (1–256 characters)")
    .option("--json", "print the machine-readable result")
    .action(
      async (
        options: { session: string; json?: boolean },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        // A hook never downloads a browser; the capture error names the fix.
        if (dependencies.turnEnd === undefined)
          process.env.IDIOM_NO_BROWSER_INSTALL = "1";
        const result = await turnEndCommand({
          session: options.session,
          project: shared.project,
          cwd: dependencies.cwd,
          dependencies: dependencies.turnEnd,
        });
        if (options.json === true) writeOut(jsonPayload(result));
        else {
          const text = renderTurnEnd(result);
          if (text !== undefined) writeOut(text);
        }
      },
    );

  const hook = program
    .command("hook")
    .description(
      "run an agent hook; what the Claude Code project hook from idiom init runs",
    );
  hook
    .command("post-tool-use")
    .description(
      "PostToolUse: the design brief or floor on the first UI edit, then a one-line reminder; reads the hook JSON on stdin; always exits 0",
    )
    .action(async () => {
      // Usually served by the launcher's fast path; this is the same hook
      // when global options precede it (idiom --project x hook post-tool-use).
      try {
        const hooks = (await import(
          new URL("../plugins/claude/hooks/lib.mjs", import.meta.url).href
        )) as typeof import("../plugins/claude/hooks/lib.mjs");
        await hooks.runPostToolUse({
          cli: [process.execPath, process.argv[1] ?? ""],
          standDownForPlugin: true,
        });
      } catch {
        /* Silent: a hook fails open. */
      }
    });

  program
    .command("record")
    .description("record a flow by clicking through your app in a browser")
    .argument(
      "[flow]",
      "flow manifest id (new, or an existing flow to add states to)",
    )
    .option("--url <path>", "start path, default the server ready URL's path")
    .option("--surface <id>", "declared surface for a new flow")
    .option("--yes", "write the recorded flow without prompting")
    .action(
      async (
        flow: string | undefined,
        options: { url?: string; surface?: string; yes?: boolean },
        command: Command,
      ) => {
        const shared = command.optsWithGlobals<SharedOptions>();
        await recordCommand({
          flow,
          project: shared.project,
          cwd: dependencies.cwd,
          url: options.url,
          surface: options.surface,
          yes: options.yes,
          confirm:
            dependencies.confirm ??
            (process.stdin.isTTY ? defaultConfirmation : undefined),
          write: writeOut,
          dependencies: dependencies.record,
        });
      },
    );

  program
    .command("validate")
    .description("validate project configuration and flow manifests")
    .argument("[flow]", "flow manifest id")
    .action(async (flow: string | undefined, _options, command: Command) => {
      const shared = command.optsWithGlobals<SharedOptions>();
      writeOut(
        await validateCommand({
          project: shared.project,
          flow,
          cwd: dependencies.cwd,
        }),
      );
    });

  applyHelp(program);
  return program;
}

export async function run(
  argv: string[] = process.argv,
  dependencies: ProgramDependencies = {},
): Promise<number> {
  // A bare `idiom` recommends what to type next. It is read-only and fast, so
  // it skips the update check and maintainer reports; --help stays commander's.
  // One exception writes: on an interactive terminal, with correction learning
  // enabled, it claims the once-a-day batch of learned corrections.
  const bare = bareInvocation(argv.slice(2));
  if (bare !== undefined) {
    const writeOut = lineWriter(
      dependencies.stdout ?? ((message) => process.stdout.write(message)),
    );
    const report = await nextSteps({
      project: bare.project,
      cwd: dependencies.cwd ?? process.cwd(),
      dependencies: dependencies.next,
    });
    const interactive =
      dependencies.next?.interactive ?? process.stdout.isTTY === true;
    if (bare.json || !interactive) writeOut(jsonPayload(report));
    else {
      writeOut(renderNext(report).join("\n"));
      const corrections = await bareCorrections(
        resolveProjectArgument(bare.project, dependencies.cwd ?? process.cwd()),
        dependencies.corrections,
      );
      if (corrections !== undefined) writeOut(corrections);
    }
    return EXIT_CODES.ok;
  }
  const notices = createUpdateNotices(dependencies);
  const reports = createReportSession({
    ...dependencies.maintainerReport,
    cwd: dependencies.cwd,
  });
  const rateHint = createRateHint({
    cwd: dependencies.cwd,
    stdinIsTTY: dependencies.rate?.stdinIsTTY,
    stderrIsTTY: dependencies.rate?.stderrIsTTY,
    env: dependencies.rate?.env,
  });
  const program = createProgram(dependencies, notices, reports, rateHint);
  program.exitOverride();
  for (const command of program.commands) command.exitOverride();
  const writeErr = lineWriter(
    dependencies.stderr ?? ((message) => process.stderr.write(message)),
  );
  let exitCode: number;
  try {
    // Records a newer Idiom wrote are noted once, after the command's output.
    exitCode = await withRecordNotes(async () => {
      try {
        await program.parseAsync(argv);
        return EXIT_CODES.ok;
      } catch (error) {
        if (error instanceof DecisionNeeded)
          return EXIT_CODES["decision-needed"];
        if (error instanceof PartialCheckFailure) return EXIT_CODES.failed;
        if (error instanceof DeferredCheck) return EXIT_CODES.deferred;
        if (error instanceof UnattendedFailure) {
          // One actionable line per condition, and nothing else.
          for (const condition of error.conditions) writeErr(condition.line);
          return RUN_FAILURE_EXIT_CODE;
        }
        if (error instanceof RunFailure) {
          // The headline is the first line a wrapper or CI log reads.
          writeErr(error.message);
          writeErr(`Fix: ${error.hint}`);
          return RUN_FAILURE_EXIT_CODE;
        }
        if (error instanceof IdiomError) {
          writeErr(`Error: ${error.message}`);
          return EXIT_CODES.failed;
        }
        if (error instanceof CommanderError) {
          if (error.code === "commander.version")
            notices.start(undefined, false);
          return error.exitCode;
        }
        // An unexpected throw: reported (with consent) before it propagates.
        await reports.crash(error);
        throw error;
      }
    }, writeErr);
    // After all normal output, including a failure's Fix: line.
    await notices.finish(writeErr);
    await rateHint.finish(writeErr);
    await reports.finish(exitCode);
  } finally {
    // An unexpected throw or --json run leaves no cache write running.
    await notices.settled();
  }
  return exitCode;
}

/**
 * The daily batch for an interactive bare run, as text; undefined when there
 * is nothing to show. Any failure shows nothing: the recommendations stand.
 */
async function bareCorrections(
  start: string,
  dependencies: ProgramDependencies["corrections"],
): Promise<string | undefined> {
  try {
    const projectDirectory = await findOptionalProjectDirectory(start);
    if (projectDirectory === undefined) return undefined;
    if (!(await correctionSettings(projectDirectory)).enabled) return undefined;
    const report = await claimBatch({
      projectDirectory,
      git: dependencies?.git,
      now: dependencies?.now?.(),
    });
    if (report.status !== "shown") return undefined;
    return ["", renderCorrections(report)].join("\n");
  } catch {
    return undefined;
  }
}

/** One `probe coverage:` line over every checked flow, when any probed. */
function probeCoverageAggregateLine(
  checked: Array<{ summary: import("./commands/check.js").CheckSummary }>,
): string[] {
  const reach = aggregateProbeCoverage(checked);
  return reach === undefined ? [] : [probeReachLine(reach).line];
}

function handleDeferral(
  deferred: boolean,
  policy: "fail" | "warn",
  write: (message: string) => void,
  reason: "host" | "budget" = "host",
): void {
  if (!deferred) return;
  if (policy !== "warn") throw new DeferredCheck();
  write(
    `Warning: ${reason === "budget" ? "budget reached" : "host busy"}; review is incomplete (deferred). Continuing severity gates because --deferred warn was selected.`,
  );
}

/** `check --changed`'s stderr line when its run budget ran out. */
export function budgetReachedLine(
  output: Pick<ChangedCheckResult, "budget" | "checkedStates" | "selection">,
): string {
  const notReached = output.budget?.notReached ?? [];
  return `budget reached: checked ${output.checkedStates} of ${output.selection.selected.length} states; not reached: ${notReached.map((state) => `${state.flow}/${state.state}`).join(", ")}`;
}

/**
 * `check --stress [profile]`: the flag as a profile, `true` for the
 * configured list, or undefined. An unknown value is often the flow the
 * optional argument swallowed; refused with the flags it cannot meet.
 */
export function checkStressOption(options: {
  stress?: true | string | undefined;
  gate?: boolean | undefined;
  changed?: true | string | undefined;
  from?: string | undefined;
  latest?: boolean | undefined;
  ref?: string | undefined;
}): true | StressProfile | undefined {
  const { stress } = options;
  if (stress === undefined) return undefined;
  if (stress !== true && !isStressProfile(stress))
    throw new IdiomError(
      `--stress: unknown profile ${JSON.stringify(stress)}; use one of ${stressProfiles.join(", ")}, or none for all (put the flow before --stress: idiom check <flow> --stress)`,
    );
  if (options.gate === true || options.changed !== undefined)
    throw new IdiomError(
      `--stress cannot be combined with ${options.gate === true ? "--gate" : "--changed"}; set "checks": { "stress": { "gate": true } } in .idiom/project.json to run stress profiles in every check and gate`,
    );
  const stored = [
    options.from !== undefined && "--from",
    options.latest === true && "--latest",
    options.ref !== undefined && "--ref",
  ].filter(Boolean);
  if (stored.length > 0)
    throw new IdiomError(
      `--stress cannot be combined with ${stored.join(", ")}; it needs a fresh capture of the working tree`,
    );
  return stress;
}
