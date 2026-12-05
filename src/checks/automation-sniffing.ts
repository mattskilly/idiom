import { defaultChecksSettings } from "../schemas/project.js";
import {
  scanResult,
  skipped,
  unavailable,
  v2Observations,
  verify,
} from "./shared.js";
import type {
  AutomationReadObservation,
  CheckTuple,
  DeterministicCheck,
  FindingCandidate,
} from "./types.js";

const RULE = "idiom:automation-sniffing";

/** A hash-like file-name token, as review fingerprints treat them. */
const HASHED = /^[a-f0-9]{8,}$/i;

/**
 * A stable name for a script: origin-relative when it is served by the
 * captured document's origin, with hash-like file-name tokens replaced by
 * `*`, so a rebuilt bundle keeps its decision.
 */
export function scriptKey(
  record: Pick<AutomationReadObservation, "url" | "inline">,
  documentUrl: string | undefined,
): string {
  let shown = record.url;
  try {
    const url = new URL(record.url);
    const origin =
      documentUrl === undefined ? undefined : new URL(documentUrl).origin;
    const path = url.pathname
      .split("/")
      .map((segment) =>
        segment
          .split(/([.\-_~])/)
          .map((part) => (HASHED.test(part) ? "*" : part))
          .join(""),
      )
      .join("/");
    shown =
      origin !== undefined && url.origin === origin
        ? path
        : url.protocol === "http:" || url.protocol === "https:"
          ? `${url.origin}${path}`
          : (record.url.split(/[?#]/)[0] ?? record.url);
  } catch {
    /* Not a URL: keep it as recorded. */
  }
  return record.inline === true ? `${shown} (inline script)` : shown;
}

function located(record: AutomationReadObservation, key: string): string {
  return record.line === undefined
    ? key
    : `${key}:${record.line}${record.column === undefined ? "" : `:${record.column}`}`;
}

function explanation(record: AutomationReadObservation, key: string): string {
  const where = located(record, key);
  const consequence =
    "A page that changes what it renders under automation is not the page a person sees";
  switch (record.marker) {
    case "webdriver":
      return `${where} reads navigator.webdriver (${record.count} ${record.count === 1 ? "read" : "reads"} during capture). ${consequence}; Idiom captured this state with navigator.webdriver reading false.`;
    case "headless-user-agent":
      return `${where} names the HeadlessChrome user-agent token. ${consequence}; Idiom captured this state with the token removed from the user agent.`;
    case "idiom-global":
      return `${where} names Idiom's capture global ${record.name ?? "__idiom…"}. ${consequence}; checks would no longer measure what users get.`;
  }
}

function documentUrlOf(tuple: CheckTuple): string | undefined {
  return (
    tuple.documentUrl ??
    tuple.documentResponse?.finalUrl ??
    tuple.documentResponse?.url
  );
}

/**
 * A page script that looks for automation: it reads navigator.webdriver,
 * or its source names the HeadlessChrome token or one of Idiom's injected
 * globals. One finding per marker and script, so settling a bot-detection
 * library does not also waive the app's own sniff.
 */
export const automationSniffingCheck: DeterministicCheck = {
  id: "automation-sniffing",
  run({ tuple, config }) {
    const settings =
      config.automationSniffing ?? defaultChecksSettings.automationSniffing;
    if (!settings.enabled) return skipped(this.id, "automationSniffing");
    const scan = v2Observations(tuple)?.automationReads;
    if (scan === undefined)
      return unavailable(
        this.id,
        "automation reads are recorded in web captures (recapture)",
      );
    const documentUrl = documentUrlOf(tuple);
    const candidates: FindingCandidate[] = scan.records.map((record) => {
      const key = scriptKey(record, documentUrl);
      return {
        category: this.id,
        severity: "major" as const,
        rule: RULE,
        selectorHint: `${record.marker} | ${key}`,
        fingerprintHint: `automation-sniffing:${record.marker}:${key}`,
        explanation: explanation(record, key),
        acceptance: [
          record.marker === "idiom-global"
            ? `No page script names ${record.name ?? "Idiom's capture globals"}`
            : `No page script ${record.marker === "webdriver" ? "reads navigator.webdriver" : "tests for the HeadlessChrome user-agent token"}`,
        ],
        verification: verify(this.id, {
          marker: record.marker,
          url: key,
          ...(record.line === undefined ? {} : { line: record.line }),
          ...(record.name === undefined ? {} : { name: record.name }),
        }),
      };
    });
    return scanResult(this.id, candidates, scan);
  },
};
