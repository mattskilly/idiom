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

const since = (value: string | undefined, now: number) =>
  value === undefined ? Infinity : now - Date.parse(value);

/** Whether the daily window (and the retry backoff) lets a send start. */
export function sendDue(state: QueueState, now: number): boolean {
  if (since(state.lastSentAt, now) < REPORT_SEND_EVERY_MS) return false;
  const attempted = since(state.lastAttemptAt, now);
  // A failed attempt newer than the last success waits out the backoff.
  if (
    attempted < REPORT_RETRY_AFTER_MS &&
    attempted < since(state.lastSentAt, now)
  )
    return false;
  return true;
}

/**
 * Sends the queue, oldest first. Never throws and never writes to stdio: a
 * refused, failed or slow send leaves the queue for next time.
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
      const signal = AbortSignal.timeout(
        options.deadlineMs ?? REPORT_SEND_DEADLINE_MS,
      );
      try {
        const entries = await readQueue(directory);
        const { documents, invalid } = await buildReportDocuments({
          projectDirectory: options.projectDirectory,
          id: consent.id as string,
          entries,
          state,
          now: now(),
        });
        await removeEntries(directory, invalid);
        for (const document of documents) {
          signal.throwIfAborted();
          const response = await options.fetch(
            options.endpoint ?? REPORT_ENDPOINT,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "user-agent": `idiom/${IDIOM_VERSION}`,
              },
              body: JSON.stringify(document.report),
              signal,
            },
          );
          await response.body?.cancel().catch(() => undefined);
          if (!response.ok)
            throw new Error(`report refused: ${response.status}`);
          await removeEntries(directory, document.files);
          state = {
            ...state,
            ...document.state,
            lastSentAt: new Date(now()).toISOString(),
          };
          await writeQueueState(directory, state);
        }
      } catch {
        await writeQueueState(directory, {
          ...state,
          lastAttemptAt: new Date(now()).toISOString(),
        });
      }
    });
  } catch {}
}
