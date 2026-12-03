import { IdiomError } from "../errors.js";

/** The shortest reason (trimmed) a repair judgment or waiver may carry. */
export const MIN_ACCEPT_REASON = 12;

export type WaiverKind =
  | "ack"
  | "accept"
  | "rule-reject"
  | "ratify"
  | "contract-removal"
  | "repeated-change";

const flags: Record<WaiverKind, string> = {
  ack: "--ack",
  accept: "--accept",
  "rule-reject": "--reject --scope rule",
  ratify: "--ratify",
  "contract-removal": "--contract-removal",
  "repeated-change": "--repeated-change",
};

const hints: Record<WaiverKind, string> = {
  ack: "the user's words authorizing shipping despite this finding",
  accept: "why this finding needs a repair",
  "rule-reject": "why this is not a problem here",
  ratify: "why this check should be looser",
  "contract-removal": "why this interaction can be removed",
  "repeated-change": "why this change to every item is right or wrong",
};

/** True when the trimmed decision or waiver reason is long enough. */
export function adequateReason(reason: string | undefined): boolean {
  return (reason?.trim().length ?? 0) >= MIN_ACCEPT_REASON;
}

/**
 * Refuses a repair judgment or waiver
 * without a reason a person could read later. Returns the trimmed text.
 * `field` names the input for adapters that have no flags (MCP's `reason`).
 */
export function requireWaiverReason(
  reason: string | undefined,
  kind: WaiverKind,
  field?: string,
): string {
  const value = reason?.trim() ?? "";
  if (value.length >= MIN_ACCEPT_REASON) return value;
  if (field !== undefined)
    throw new IdiomError(
      `${kind === "rule-reject" ? "a rule-scope reject" : kind} needs a ${field} of at least ${MIN_ACCEPT_REASON} characters (${hints[kind]})`,
    );
  throw new IdiomError(
    `${flags[kind]} needs a reason of at least ${MIN_ACCEPT_REASON} characters. Add --reason "<${hints[kind]}>".`,
  );
}
