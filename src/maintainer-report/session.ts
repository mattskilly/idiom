import {
  findOptionalProjectDirectory,
  resolveProjectArgument,
} from "../project.js";
import {
  type CommandFacts,
  collectRun,
  hostLoadOf,
  resetReportVerdict,
  takeReportVerdict,
} from "./collect.js";
import { type Environment, readConsent, reportsBlocked } from "./consent.js";
import { enqueue, readQueueState, reportQueueDirectory } from "./queue.js";
import { sendDue, sendQueued } from "./send.js";
import { sanitizeStack } from "./stack.js";

/** Test seams for reports to the maintainers. */
export type MaintainerReportDependencies = {
  fetch?: typeof fetch | undefined;
  env?: Environment | undefined;
  now?: (() => number) | undefined;
  queueDirectory?: string | undefined;
  endpoint?: string | undefined;
  /** The longest `finish`/`crash` waits on a send in flight. */
  settleMs?: number | undefined;
};

/** Commands never reported: the reports command itself and the MCP server. */
const UNREPORTED = new Set(["report", "mcp", "help"]);
export const REPORT_SETTLE_MS = 2500;

export type ReportSession = {
  start(facts: CommandFacts, project: string | undefined): void;
  finish(exitCode: number): Promise<void>;
  crash(error: unknown): Promise<void>;
};

type Started = {
  facts: CommandFacts;
  startedAt: number;
  hostLoad: number | null;
  project: Promise<
    { projectDirectory: string; queueDirectory: string } | undefined
  >;
  sending?: Promise<void> | undefined;
};

async function settle(work: Promise<void> | undefined, ms: number) {
  if (work === undefined) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    work.catch(() => undefined),
    new Promise<void>((done) => {
      timer = setTimeout(done, ms);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
}

/**
 * One invocation's report: started before the action (a due send overlaps
 * the command, like the update check), finished in `run()` after all output.
 * Every method swallows its errors; with no consent the only work is one raw
 * read of project.json.
 */
export function createReportSession(
  dependencies: MaintainerReportDependencies & { cwd?: string | undefined },
): ReportSession {
  const env = dependencies.env ?? process.env;
  const now = dependencies.now ?? Date.now;
  const settleMs = dependencies.settleMs ?? REPORT_SETTLE_MS;
  const sendFetch = dependencies.fetch ?? globalThis.fetch;
  let started: Started | undefined;

  const send = (
    target: { projectDirectory: string; queueDirectory: string },
    force: boolean,
  ) =>
    sendQueued({
      ...target,
      env,
      fetch: sendFetch,
      now,
      endpoint: dependencies.endpoint,
      force,
    });

  return {
    start(facts, project) {
      try {
        if (started !== undefined || UNREPORTED.has(facts.command)) return;
        if (reportsBlocked(env)) return;
        resetReportVerdict();
        const startedAt = now();
        const resolved = (async () => {
          const projectDirectory = await findOptionalProjectDirectory(
            resolveProjectArgument(project, dependencies.cwd),
          );
          if (projectDirectory === undefined) return undefined;
          if ((await readConsent(projectDirectory)).state !== "on")
            return undefined;
          return {
            projectDirectory,
            queueDirectory:
              dependencies.queueDirectory ??
              (await reportQueueDirectory(projectDirectory)),
          };
        })().catch(() => undefined);
        started = {
          facts,
          startedAt,
          hostLoad: hostLoadOf(),
          project: resolved,
        };
        const current = started;
        current.sending = resolved.then(async (target) => {
          if (target === undefined) return;
          if (!sendDue(await readQueueState(target.queueDirectory), now()))
            return;
          await send(target, false);
        });
      } catch {}
    },
    async finish(exitCode) {
      try {
        const current = started;
        if (current === undefined) return;
        const target = await current.project;
        if (target !== undefined) {
          const verdict = takeReportVerdict();
          const run = await collectRun({
            projectDirectory: target.projectDirectory,
            facts: current.facts,
            exitCode,
            startedAt: current.startedAt,
            endedAt: now(),
            hostLoad: current.hostLoad,
            verdict,
          });
          await enqueue(target.queueDirectory, { kind: "run", run }, now());
        }
        await settle(current.sending, settleMs);
      } catch {}
    },
    async crash(error) {
      try {
        const current = started;
        if (current === undefined) return;
        const target = await current.project;
        if (target === undefined) return;
        await settle(current.sending, settleMs);
        const run = await collectRun({
          projectDirectory: target.projectDirectory,
          facts: current.facts,
          exitCode: 1,
          startedAt: current.startedAt,
          endedAt: now(),
          hostLoad: current.hostLoad,
        });
        const crash = {
          command: current.facts.command,
          ...sanitizeStack(error),
        };
        await enqueue(
          target.queueDirectory,
          { kind: "crash", run, crash },
          now(),
        );
        await settle(send(target, true), settleMs);
      } catch {}
    },
  };
}
