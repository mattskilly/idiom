import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Confirmation } from "../confirmation.js";
import { setJsonValue } from "../learn/json-edit.js";

/**
 * Consent to send anonymous usage reports to the Idiom maintainers. It lives
 * in the committed `.idiom/project.json` as `report` (plus the anonymous
 * `reportId`). Absent means never asked, and nothing is ever sent.
 */

export type Environment = Record<string, string | undefined>;
export type ConsentState = "on" | "off" | "unasked";
export type Consent = { state: ConsentState; id?: string | undefined };

export const REPORT_CONSENT_QUESTION =
  "Send anonymous usage reports to the Idiom maintainers to help improve it? Reports carry versions, commands, exit codes, timings, rule ids with counts, crash stacks with paths removed, and the text of misses you record — never source, screenshots, URLs or page content. [y/N]";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const enabled = (value: string | undefined): boolean =>
  value !== undefined &&
  value.trim() !== "" &&
  !["0", "false"].includes(value.trim().toLowerCase());

/** `IDIOM_NO_REPORT` always wins, whatever the project says. */
export function reportsBlocked(env: Environment): boolean {
  return enabled(env.IDIOM_NO_REPORT);
}

const projectFile = (projectDirectory: string) =>
  join(projectDirectory, ".idiom", "project.json");

/** A raw read on purpose: an invalid project never breaks or delays a command. */
export async function readConsent(projectDirectory: string): Promise<Consent> {
  try {
    const project = JSON.parse(
      await readFile(projectFile(projectDirectory), "utf8"),
    ) as { report?: unknown; reportId?: unknown } | null;
    const id =
      typeof project?.reportId === "string" && UUID.test(project.reportId)
        ? project.reportId
        : undefined;
    if (project?.report === true && id !== undefined)
      return { state: "on", id };
    if (project?.report === false) return { state: "off", id };
    return { state: "unasked", id };
  } catch {
    return { state: "unasked" };
  }
}

/**
 * Records the answer, keeping every other byte of project.json. Turning on
 * writes a fresh anonymous id when there is none; turning off keeps it, so
 * turning back on keeps continuity.
 */
export async function setConsent(
  projectDirectory: string,
  on: boolean,
): Promise<{ id?: string | undefined }> {
  const path = projectFile(projectDirectory);
  let source = await readFile(path, "utf8");
  const current = await readConsent(projectDirectory);
  const edit = (key: string, value: unknown) => {
    const edited = setJsonValue(source, [key], value);
    if (edited === undefined)
      throw new Error(`could not edit ${key} in .idiom/project.json`);
    source = edited;
  };
  edit("report", on);
  let id = current.id;
  if (on && id === undefined) {
    id = randomUUID();
    edit("reportId", id);
  }
  const temporary = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(temporary, source);
  await rename(temporary, path);
  return { id };
}

export type ConsentOffer = "asked-yes" | "asked-no" | "already" | "skipped";

/**
 * Asks the consent question once per project. Only an interactive person is
 * asked: never under --yes, --json, --dry-run, CI or `IDIOM_NO_REPORT`.
 */
export async function offerReportConsent(options: {
  projectDirectory: string;
  interactive: boolean;
  confirm: Confirmation;
  env: Environment;
}): Promise<ConsentOffer> {
  if (!options.interactive || reportsBlocked(options.env)) return "skipped";
  const current = await readConsent(options.projectDirectory);
  if (current.state !== "unasked") return "already";
  const accepted = await options.confirm({
    kind: "offer-report-consent",
    prompt: `${REPORT_CONSENT_QUESTION} `,
    path: ".idiom/project.json",
  });
  await setConsent(options.projectDirectory, accepted);
  return accepted ? "asked-yes" : "asked-no";
}

/** The one line init and upgrade print after asking. */
export function consentLine(outcome: ConsentOffer): string | undefined {
  if (outcome === "asked-yes")
    return "Reports to the maintainers: on (idiom report --show to see one, --off to stop).";
  if (outcome === "asked-no") return "Reports to the maintainers: off.";
  return undefined;
}
