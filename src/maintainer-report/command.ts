import { findProjectDirectory, resolveProjectArgument } from "../project.js";
import {
  type Environment,
  readConsent,
  reportsBlocked,
  setConsent,
} from "./consent.js";
import { buildReportDocuments, PLACEHOLDER_REPORT_ID } from "./document.js";
import {
  clearQueue,
  readQueue,
  readQueueState,
  reportQueueDirectory,
} from "./queue.js";
import { type ReportStatus, readReportStatus } from "./status.js";

export type ReportConsentOptions = {
  project?: string | undefined;
  cwd?: string | undefined;
  env: Environment;
  now?: (() => number) | undefined;
  queueDirectory?: string | undefined;
};

async function locate(options: ReportConsentOptions) {
  const projectDirectory = await findProjectDirectory(
    resolveProjectArgument(options.project, options.cwd),
  );
  return {
    projectDirectory,
    queueDirectory:
      options.queueDirectory ?? (await reportQueueDirectory(projectDirectory)),
  };
}

/**
 * `idiom report --show`: the next report exactly as it would be sent, built
 * by the sender's own builder. No network, and no state changes.
 */
export async function showReport(
  options: ReportConsentOptions,
): Promise<{ stdout: string; stderr: string[] }> {
  const { projectDirectory, queueDirectory } = await locate(options);
  const consent = await readConsent(projectDirectory);
  const blocked = reportsBlocked(options.env);
  const on = consent.state === "on" && !blocked;
  const { documents } = await buildReportDocuments({
    projectDirectory,
    id: on ? (consent.id as string) : PLACEHOLDER_REPORT_ID,
    entries: on ? await readQueue(queueDirectory) : [],
    state: await readQueueState(queueDirectory),
    now: (options.now ?? Date.now)(),
    queueDirectory,
  });
  const stderr: string[] = [];
  if (!on) {
    const why = blocked
      ? "blocked by IDIOM_NO_REPORT"
      : consent.state === "off"
        ? "turned off"
        : "not asked";
    stderr.push(
      `Reports to the maintainers are off (${why}); nothing is sent. Turn on: idiom report --on`,
    );
  }
  const more = documents.length - 1;
  if (more > 0)
    stderr.push(`${more} more queued report${more === 1 ? "" : "s"} follow.`);
  return {
    stdout: JSON.stringify(documents[0]?.report, null, 2),
    stderr,
  };
}

export async function setReportConsent(
  options: ReportConsentOptions & { on: boolean },
): Promise<string> {
  const { projectDirectory, queueDirectory } = await locate(options);
  const { id } = await setConsent(projectDirectory, options.on);
  if (!options.on) {
    await clearQueue(queueDirectory);
    return "Reports to the maintainers: off. Queue cleared.";
  }
  return `Reports to the maintainers: on. Anonymous id ${id}. See one: idiom report --show`;
}

/** `idiom report --status`: are reports going out, and why not. No network. */
export async function reportStatus(
  options: ReportConsentOptions,
): Promise<ReportStatus> {
  const { projectDirectory, queueDirectory } = await locate(options);
  return readReportStatus({
    projectDirectory,
    queueDirectory,
    env: options.env,
    now: (options.now ?? Date.now)(),
  });
}
