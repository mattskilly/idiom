import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright";
import { deterministicContextOptions } from "../capture/browser.js";
import { launchDefaultChromium } from "../capture/launch.js";
import { serverAnswers } from "../capture/process.js";
import { checkStorageStateFile } from "../capture/storage-state.js";
import type { Confirmation } from "../confirmation.js";
import { IdiomError } from "../errors.js";
import { SAFE_ID, SAFE_ID_RULE } from "../flows/state-ids.js";
import { leaseServer } from "../gate/server-lease.js";
import {
  installRecorder,
  RECORDER_BINDING,
  type RecorderEvent,
  type RecorderReply,
} from "../record/inject.js";
import { proposeRecordedFlow } from "../record/manifest.js";
import { type ReplayIssue, replayRecording } from "../record/replay.js";
import { RecordingSession } from "../record/session.js";
import {
  DEFAULT_STORAGE_STATE_MAX_AGE_HOURS,
  isWebFlow,
} from "../schemas/flow.js";
import { loadProjectContext, validateNamedFlow } from "../validation.js";

export type RecordDependencies = {
  /** Replaces the browser launch; `headless: false` is the recording window. */
  launch?: ((options: { headless: boolean }) => Promise<Browser>) | undefined;
  /** Scripted driving for tests: runs on the recording page instead of a person. */
  drive?: ((page: Page) => Promise<void>) | undefined;
  serverAnswers?: typeof serverAnswers | undefined;
  leaseServer?: typeof leaseServer | undefined;
  now?: (() => Date) | undefined;
};

export type RecordResult = {
  flowId: string;
  file?: string | undefined;
  written: boolean;
  diff?: string | undefined;
  validation?: { ok: boolean; message: string } | undefined;
  replay: ReplayIssue[];
  secrets: string[];
  states: string[];
};

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * `idiom record [flow]`: open the app in a visible browser, turn what the
 * person does into flow steps and marked states, replay them headless once,
 * then show the diff and write only after confirmation (or `--yes`).
 */
export async function recordCommand(options: {
  flow?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  url?: string | undefined;
  surface?: string | undefined;
  yes?: boolean | undefined;
  confirm?: Confirmation | undefined;
  write: (line: string) => void;
  dependencies?: RecordDependencies | undefined;
}): Promise<RecordResult> {
  const { write } = options;
  const dependencies = options.dependencies ?? {};
  const context = await loadProjectContext(options);
  const flowId = options.flow ?? "recorded";
  if (!SAFE_ID.test(flowId))
    throw new IdiomError(`flow id ${JSON.stringify(flowId)}: ${SAFE_ID_RULE}`);
  if (options.url !== undefined && !options.url.startsWith("/"))
    throw new IdiomError(
      `--url must be a path starting with /, got ${options.url}`,
    );
  const flowFile = join(
    context.projectDirectory,
    ".idiom",
    "flows",
    `${flowId}.json`,
  );
  let existing: { text: string } | undefined;
  const takenStateIds = new Set<string>();
  let storageState: string | undefined;
  if (await exists(flowFile)) {
    const record = await validateNamedFlow(context, flowId);
    if (!isWebFlow(record.flow) || record.flow.target.kind !== "web")
      throw new IdiomError(
        `.idiom/flows/${flowId}.json: idiom record supports web flows; this flow targets ${record.flow.target.kind}`,
      );
    existing = { text: await readFile(flowFile, "utf8") };
    for (const state of record.flow.states) takenStateIds.add(state.id);
    const declared = record.flow.target.storageState;
    if (declared !== undefined) {
      // Resolved once: recording and replay must share one signed-in session.
      const checked = await checkStorageStateFile({
        projectDirectory: context.projectDirectory,
        flowId,
        field: "target.storageState",
        declared,
        maxAgeHours:
          record.flow.target.storageStateMaxAgeHours ??
          DEFAULT_STORAGE_STATE_MAX_AGE_HOURS,
        now: (dependencies.now ?? (() => new Date()))(),
      });
      storageState = checked.absolute;
      if (checked.warning !== undefined) write(checked.warning);
    }
  }

  const launch = (headless: boolean) =>
    dependencies.launch?.({ headless }) ?? launchDefaultChromium({ headless });

  let project = context.project;
  let stopServer: (() => Promise<void>) | undefined;
  try {
    if (
      await (dependencies.serverAnswers ?? serverAnswers)(
        project.server.readyUrl,
      )
    )
      write(
        `Using the server already answering at ${project.server.readyUrl}.`,
      );
    else if (project.server.reuse === true)
      throw new IdiomError(
        `server.reuse is set but nothing answers at ${project.server.readyUrl}; start your server first`,
      );
    else {
      write("Starting the project's server…");
      const lease = await (dependencies.leaseServer ?? leaseServer)({
        projectDirectory: context.projectDirectory,
        project,
      });
      stopServer = lease.stop;
      project = lease.project;
    }
    const ready = new URL(project.server.readyUrl);
    const origin = ready.origin;
    const startPath = options.url ?? `${ready.pathname}${ready.search}`;
    const viewport = project.viewports[0];
    if (viewport === undefined)
      throw new IdiomError("idiom record needs at least one project viewport");

    const session = new RecordingSession({ startPath, takenStateIds });
    const browser = await launch(false);
    try {
      const recording = await browser.newContext({
        ...deterministicContextOptions(project, viewport),
        ...(storageState === undefined ? {} : { storageState }),
      });
      let finish: () => void = () => undefined;
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const status = (text: string): RecorderReply => ({
        ok: true,
        status: `${text} · ${session.pendingSteps} step${session.pendingSteps === 1 ? "" : "s"} since the last state`,
      });
      await recording.exposeBinding(
        RECORDER_BINDING,
        (_source, event: RecorderEvent): RecorderReply => {
          switch (event.kind) {
            case "click":
            case "fill":
            case "select":
            case "press":
              return status(`Recorded ${session.action(event)}`);
            case "navigation":
              session.navigation(event);
              return status(`On ${event.pathname}${event.search}`);
            case "mark": {
              const marked = session.mark(event);
              if (!marked.ok) return marked;
              write(
                `Marked state ${marked.id} (${marked.steps} step${marked.steps === 1 ? "" : "s"})`,
              );
              return { ok: true, status: `Marked ${marked.id}.` };
            }
            case "undo": {
              const undone = session.undo();
              write(`Undo: ${undone}`);
              return status(undone);
            }
            case "finish":
              finish();
              return { ok: true, status: "Finished. Return to the terminal." };
          }
          return { ok: false, error: "unknown event" };
        },
      );
      await recording.addInitScript(installRecorder, RECORDER_BINDING);
      const page = await recording.newPage();
      await page.goto(new URL(startPath, origin).href);
      write(
        `Recording ${flowId}: click through your app; mark each screen with the toolbar (Alt+Shift+S). Finish in the toolbar or close the window.`,
      );
      const interrupted = () => finish();
      process.once("SIGINT", interrupted);
      page.once("close", interrupted);
      browser.once("disconnected", interrupted);
      try {
        if (dependencies.drive !== undefined) {
          const drive = dependencies.drive;
          await Promise.race([
            drive(page).then(() =>
              Promise.race([
                finished,
                new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
              ]),
            ),
            finished,
          ]);
        } else await finished;
      } finally {
        process.off("SIGINT", interrupted);
      }
    } finally {
      await browser.close().catch(() => undefined);
    }

    const result = session.finish();
    if (result.states.length === 0) {
      write("Nothing recorded; no state was marked.");
      return {
        flowId,
        written: false,
        replay: [],
        secrets: result.secrets,
        states: [],
      };
    }

    const replayBrowser = await launch(true);
    let issues: ReplayIssue[];
    try {
      issues = await replayRecording({
        browser: replayBrowser,
        project,
        origin,
        states: result.states,
        alternates: result.alternates,
        secrets: session.secretValues,
        storageState,
      });
    } finally {
      await replayBrowser.close().catch(() => undefined);
    }
    const stepCount = result.states.reduce(
      (total, state) => total + state.steps.length,
      0,
    );
    if (issues.length === 0) write(`Replay: all ${stepCount} steps resolved.`);
    for (const issue of issues)
      write(
        `Replay: ${issue.state} step ${issue.stepIndex} (${issue.step}) did not resolve: ${issue.error}.${issue.suggestion === undefined ? "" : ` Try ${issue.suggestion.startsWith("pick ") ? issue.suggestion : `selector ${issue.suggestion}`}.`}`,
      );

    const proposal = proposeRecordedFlow({
      context,
      flowId,
      surface: options.surface,
      existing,
      states: result.states,
      secrets: result.secrets,
    });
    write(proposal.diff);
    const base = {
      flowId,
      file: proposal.file,
      diff: proposal.diff,
      validation: proposal.validation,
      replay: issues,
      secrets: result.secrets,
      states: result.states.map((state) => state.id),
    };
    if (!proposal.validation.ok) {
      write(proposal.validation.message);
      throw new IdiomError(
        `Nothing written: the recorded flow does not validate.\n${proposal.validation.message}`,
      );
    }
    write(proposal.validation.message);
    for (const name of result.secrets)
      write(`Set ${name} before capture; the value you typed was not saved.`);
    if (result.droppedSteps > 0)
      write(
        `Dropped ${result.droppedSteps} step${result.droppedSteps === 1 ? "" : "s"} not followed by a marked state.`,
      );

    let apply = options.yes === true;
    if (!apply) {
      if (options.confirm === undefined) {
        write("Nothing written; rerun with --yes to apply.");
        return { ...base, written: false };
      }
      apply = await options.confirm({
        kind: "apply-recorded-flow",
        prompt: `Write ${proposal.displayPath}? [y/N] `,
        path: proposal.displayPath,
        diff: proposal.diff,
      });
      if (!apply) {
        write("Nothing written.");
        return { ...base, written: false };
      }
    }
    await mkdir(dirname(proposal.file), { recursive: true });
    await writeFile(proposal.file, proposal.after);
    write(`Wrote ${proposal.displayPath} — next: idiom check ${flowId}`);
    return { ...base, written: true };
  } finally {
    await stopServer?.();
  }
}
