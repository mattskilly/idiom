import {
  type ConsentState,
  type Environment,
  readConsent,
  reportsBlocked,
} from "./consent.js";
import {
  queuedAt,
  queuedFiles,
  type ReportFailure,
  readQueueState,
  sendLockHeld,
} from "./queue.js";
import { nextSendAt } from "./send.js";

/**
 * Whether reports to the maintainers are going out, and why not: a local
 * read of consent, the environment and the queue. Never touches the network.
 */
export type ReportStatus = {
  consent: ConsentState;
  /** `IDIOM_NO_REPORT` is set, so nothing is sent from this environment. */
  blockedByEnv: boolean;
  queueDirectory: string;
  queued: number;
  oldestQueuedAt?: string | undefined;
  lastSentAt?: string | undefined;
  lastAttemptAt?: string | undefined;
  lastFailure?: ReportFailure | undefined;
  /** A send holds a fresh lock right now. */
  sendingNow: boolean;
  /** `"now"`, an ISO time, or null when reports are off or blocked. */
  nextSendDue: "now" | string | null;
};

/** Reports on but silent this long, with runs queued, earns a doctor line. */
export const REPORT_STALL_MS = 3 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function readReportStatus(options: {
  projectDirectory: string;
  queueDirectory: string;
  env: Environment;
  now: number;
}): Promise<ReportStatus> {
  const { queueDirectory, now } = options;
  const consent = (await readConsent(options.projectDirectory)).state;
  const blockedByEnv = reportsBlocked(options.env);
  const files = await queuedFiles(queueDirectory);
  const oldest = files[0] === undefined ? undefined : queuedAt(files[0]);
  const state = await readQueueState(queueDirectory);
  const next = nextSendAt(state);
  return {
    consent,
    blockedByEnv,
    queueDirectory,
    queued: files.length,
    ...(oldest === undefined
      ? {}
      : { oldestQueuedAt: new Date(oldest).toISOString() }),
    ...(state.lastSentAt === undefined ? {} : { lastSentAt: state.lastSentAt }),
    ...(state.lastAttemptAt === undefined
      ? {}
      : { lastAttemptAt: state.lastAttemptAt }),
    ...(state.lastFailure === undefined
      ? {}
      : { lastFailure: state.lastFailure }),
    sendingNow: await sendLockHeld(queueDirectory, now),
    nextSendDue:
      consent !== "on" || blockedByEnv
        ? null
        : next <= now
          ? "now"
          : new Date(next).toISOString(),
  };
}

const minute = (iso: string | undefined) =>
  iso === undefined ? "never" : `${iso.slice(0, 16).replace("T", " ")} UTC`;

export function renderReportStatus(status: ReportStatus): string[] {
  const lines = [
    `Reports to the maintainers: ${status.consent === "unasked" ? "not asked" : status.consent}`,
    `IDIOM_NO_REPORT: ${status.blockedByEnv ? "set — nothing is sent from this environment" : "not set"}`,
    `Queue: ${status.queueDirectory} (${status.queued} queued${status.oldestQueuedAt === undefined ? "" : `, oldest ${minute(status.oldestQueuedAt)}`})`,
    `Last sent: ${minute(status.lastSentAt)}`,
    `Last attempt: ${minute(status.lastAttemptAt)}`,
    `Last failure: ${
      status.lastFailure === undefined
        ? "none recorded"
        : `${status.lastFailure.reason} at ${minute(status.lastFailure.at)}${
            status.sendingNow && status.lastFailure.reason === "aborted at exit"
              ? " (may be the send in progress)"
              : ""
          }`
    }`,
    `Next send: ${
      status.nextSendDue === null
        ? `not scheduled (reports are ${status.consent === "on" ? "blocked" : "off"})`
        : status.nextSendDue === "now"
          ? "due now"
          : minute(status.nextSendDue)
    }`,
  ];
  if (status.sendingNow) lines.push("A send is in progress.");
  return lines;
}

/**
 * One doctor line when reports are on and runs are queued but nothing has
 * gone out for more than three days. A queue entry is removed only after a
 * 2xx, so with a past success its age alone decides; the oldest surviving
 * entry is not consulted, since the 100-entry trim keeps it young.
 */
export function reportStallLine(
  status: ReportStatus,
  now: number,
): string | undefined {
  if (status.consent !== "on" || status.queued === 0) return undefined;
  let since: number;
  if (status.lastSentAt !== undefined) since = Date.parse(status.lastSentAt);
  else {
    const stamps = [
      status.oldestQueuedAt,
      status.lastAttemptAt,
      status.lastFailure?.at,
    ]
      .filter((value): value is string => value !== undefined)
      .map((value) => Date.parse(value));
    if (stamps.length === 0) return undefined;
    since = Math.min(...stamps);
  }
  if (!(now - since > REPORT_STALL_MS)) return undefined;
  const days = Math.floor((now - since) / DAY_MS);
  const why = status.blockedByEnv
    ? "IDIOM_NO_REPORT is set here"
    : status.lastFailure === undefined
      ? "no failed attempt recorded"
      : `last failure: ${status.lastFailure.reason} (${status.lastFailure.at.slice(0, 10)})`;
  return `Reports to the maintainers: nothing sent for ${days} days with ${status.queued} queued; ${why} — see idiom report --status`;
}
