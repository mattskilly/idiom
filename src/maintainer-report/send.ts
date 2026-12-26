import { IDIOM_VERSION } from "../version.js";
import { type Environment, readConsent, reportsBlocked } from "./consent.js";
import { buildReportDocuments } from "./document.js";
import {
  type QueueState,
  readQueue,
  readQueueState,
  removeEntries,
  withSendLock,
  writeQueueState,
} from "./queue.js";

export const REPORT_ENDPOINT = "https://idiom.build/api/report";
/** One deadline for the whole send; a command never waits on more. */
export const REPORT_SEND_DEADLINE_MS = 2000;
export const REPORT_SEND_EVERY_MS = 24 * 60 * 60 * 1000;
/** After a failed send, the next attempt waits at least this long. */
export const REPORT_RETRY_AFTER_MS = 60 * 60 * 1000;

export type SendOptions = {
  projectDirectory: string;
  queueDirectory: string;
  env: Environment;
  fetch: typeof fetch;
  now?: (() => number) | undefined;
  endpoint?: string | undefined;
  /** A crash: send now, whatever the daily window says. */
  force?: boolean | undefined;
  deadlineMs?: number | undefined;
};

/**
 * When the daily window (and the retry backoff) next lets a send start: the
 * later of a day after the last success and, when an attempt failed since,
 * an hour after that attempt.
 */
export function nextSendAt(state: QueueState): number {
  const sent =
    state.lastSentAt === undefined ? -Infinity : Date.parse(state.lastSentAt);
  const attempted =
    state.lastAttemptAt === undefined
      ? -Infinity
      : Date.parse(state.lastAttemptAt);
  const daily = sent + REPORT_SEND_EVERY_MS;
  // A failed attempt newer than the last success waits out the backoff.
  return attempted > sent
    ? Math.max(daily, attempted + REPORT_RETRY_AFTER_MS)
    : daily;
}

/** Whether the daily window (and the retry backoff) lets a send start. */
export function sendDue(state: QueueState, now: number): boolean {
  return nextSendAt(state) <= now;
}

class Refused extends Error {
  constructor(readonly status: number) {
    super(`report refused: ${status}`);
  }
}

function failureReason(error: unknown, signal: AbortSignal): string {
  if (error instanceof Refused) return `refused ${error.status}`;
  if (signal.aborted) return "timeout";
  return "network";
}

/**
 * Sends the queue, oldest first. Never throws and never writes to stdio: a
 * refused, failed or slow send leaves the queue for next time, and records
 * why in the queue state as a fixed reason class (`idiom report --status`).
 * Before the first request the state says `aborted at exit`, so a process
 * that ends mid-send still leaves a trace; a finished send replaces it.
 */
export async function sendQueued(options: SendOptions): Promise<void> {
  try {
    if (reportsBlocked(options.env)) return;
    const consent = await readConsent(options.projectDirectory);
    if (consent.state !== "on" || consent.id === undefined) return;
    const now = options.now ?? Date.now;
    const directory = options.queueDirectory;
    if (!options.force && !sendDue(await readQueueState(directory), now()))
      return;
    await withSendLock(directory, async () => {
      // Re-read under the lock: another process may have just sent.
      let state = await readQueueState(directory);
      if (!options.force && !sendDue(state, now())) return;
      const fail = (reason: string) => {
        const at = new Date(now()).toISOString();
        return writeQueueState(directory, {
          ...state,
          lastAttemptAt: at,
          lastFailure: { at, reason },
        });
      };
      let built: Awaited<ReturnType<typeof buildReportDocuments>>;
      try {
        const entries = await readQueue(directory);
        built = await buildReportDocuments({
          projectDirectory: options.projectDirectory,
          id: consent.id as string,
          entries,
          state,
          now: now(),
          queueDirectory: directory,
        });
        await removeEntries(directory, built.invalid);
      } catch {
        await fail("invalid");
        return;
      }
      if (built.documents.length === 0) return;
      const signal = AbortSignal.timeout(
        options.deadlineMs ?? REPORT_SEND_DEADLINE_MS,
      );
      const attemptAt = new Date(now()).toISOString();
      const provisional = {
        at: attemptAt,
        reason: "aborted at exit",
      } as const;
      // `state` stays the real record: the last *real* failure, if any.
      state = { ...state, lastAttemptAt: attemptAt };
      await writeQueueState(directory, { ...state, lastFailure: provisional });
      try {
        for (const [index, document] of built.documents.entries()) {
          signal.throwIfAborted();
          let body: string;
          try {
            body = JSON.stringify(document.report);
          } catch {
            await fail("invalid");
            return;
          }
          const response = await options.fetch(
            options.endpoint ?? REPORT_ENDPOINT,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "user-agent": `idiom/${IDIOM_VERSION}`,
              },
              body,
              signal,
            },
          );
          await response.body?.cancel().catch(() => undefined);
          if (!response.ok) throw new Refused(response.status);
          await removeEntries(directory, document.files);
          state = {
            ...state,
            ...document.state,
            lastSentAt: new Date(now()).toISOString(),
          };
          const more = index < built.documents.length - 1;
          await writeQueueState(
            directory,
            more ? { ...state, lastFailure: provisional } : state,
          );
        }
      } catch (error) {
        await fail(failureReason(error, signal));
      }
    });
  } catch {}
}
