import {
  CONTRACT_UNAVAILABLE_FIX,
  type ConditionCause,
  contractUnavailableKey,
  oneLine,
  type UnattendedMode,
} from "./condition.js";
import type { ConditionEntry } from "./store.js";

/**
 * Conditions stay per state in the store, so clearing stays exact; filing
 * groups them. A condition groups only when its cause has one flow, one cause
 * code and one fix that does not depend on the state: then every affected
 * state is the same problem with the same fix, and earns one ticket.
 * Expectation and contract-removal conditions name their own state or control
 * in the fix, so they stay one ticket each.
 */
export type ConditionGroup = {
  /** The ticket's condition key, such as `contract:site:unavailable`. */
  key: string;
  flow: string;
  cause: ConditionCause;
  subcause: string;
  fix: string;
};

type GroupItem = {
  key: string;
  cause: ConditionCause;
  flows: readonly string[];
  state?: string | undefined;
};

const GROUPED: ReadonlyArray<{
  cause: ConditionCause;
  subcause: string;
  fix: string;
  memberKey: (flow: string, state: string) => string;
  groupKey: (flow: string) => string;
}> = [
  {
    cause: "contract",
    subcause: "contract-unavailable",
    fix: CONTRACT_UNAVAILABLE_FIX,
    memberKey: contractUnavailableKey,
    groupKey: (flow) => `contract:${flow}:unavailable`,
  },
];

export function conditionMarker(key: string): string {
  return `<!-- idiom-condition: ${key} -->`;
}

/** The group a per-state condition or store entry files under, if any. */
export function conditionGroup(item: GroupItem): ConditionGroup | undefined {
  const [flow] = item.flows;
  if (item.flows.length !== 1 || flow === undefined || item.state === undefined)
    return undefined;
  const state = item.state;
  const descriptor = GROUPED.find(
    (entry) =>
      entry.cause === item.cause && entry.memberKey(flow, state) === item.key,
  );
  if (descriptor === undefined) return undefined;
  return {
    key: descriptor.groupKey(flow),
    flow,
    cause: descriptor.cause,
    subcause: descriptor.subcause,
    fix: descriptor.fix,
  };
}

/** A per-state marker key of this group, even one the store no longer holds. */
export function isMemberMarkerKey(group: ConditionGroup, key: string): boolean {
  const descriptor = GROUPED.find((entry) => entry.subcause === group.subcause);
  if (descriptor === undefined || key === group.key) return false;
  const [prefix, suffix] = descriptor
    .memberKey(group.flow, "\u0000")
    .split("\u0000") as [string, string];
  return (
    key.startsWith(prefix) &&
    key.endsWith(suffix) &&
    key.length > prefix.length + suffix.length
  );
}

/** The condition key a ticket body carries, if it is an Idiom condition ticket. */
export function markerKey(body: string): string | undefined {
  return /<!-- idiom-condition: (.+?) -->/.exec(body)?.[1];
}

/** Why the state is unjudged, without the `contract: unjudged <flow>/<state>: ` lead. */
export function reasonOf(entry: ConditionEntry): string {
  const lead = `contract: unjudged ${entry.flows[0] ?? "?"}/${entry.state ?? "?"}: `;
  if (entry.what === undefined) return entry.line;
  return entry.what.startsWith(lead)
    ? entry.what.slice(lead.length)
    : entry.what;
}

function byState(left: ConditionEntry, right: ConditionEntry): number {
  return (left.state ?? "").localeCompare(right.state ?? "");
}

/** The grouped ticket body: every state still affected, with first and last seen. */
export function renderGroupBody(
  group: ConditionGroup,
  open: readonly ConditionEntry[],
  mode: UnattendedMode,
): string {
  const members = [...open].sort(byState);
  const reason = members[0] === undefined ? "" : reasonOf(members[0]);
  const firstSeen = members
    .map((entry) => entry.firstSeen)
    .sort()
    .at(0);
  const latest = [...members].sort((left, right) =>
    right.lastSeen.localeCompare(left.lastSeen),
  )[0];
  const runs = Math.max(...members.map((entry) => entry.runs));
  return [
    oneLine(
      `idiom ${mode}: ${group.cause}: ${group.flow}: interaction contract unjudged in ${members.length} state(s): ${reason} — fix: ${group.fix}`,
    ),
    "",
    `- Cause: ${group.cause} (${group.subcause})`,
    `- Fix: ${group.fix}`,
    `- Flow: ${group.flow}`,
    `- Affected (${members.length} state${members.length === 1 ? "" : "s"}):`,
    ...members.map((entry) => {
      const own = reasonOf(entry);
      return `  - ${entry.state}: ${(entry.coordinates ?? []).join(", ")} — first seen ${entry.firstSeen}, last seen ${entry.lastSeen}${own === reason ? "" : ` (${oneLine(own)})`}`;
    }),
    `- First seen: ${firstSeen}`,
    `- Last seen: ${latest?.lastSeen} by idiom ${latest?.mode}`,
    `- Runs: ${runs}`,
    "",
    "Filed by an unattended Idiom run: one ticket per cause. It lists every state still affected and is marked cleared when the last one clears; nothing is moved out of triage automatically.",
    "",
    conditionMarker(group.key),
    "",
  ].join("\n");
}

export function groupTitle(group: ConditionGroup, reason: string): string {
  const what = oneLine(`interaction contract unjudged: ${reason}`);
  return `Idiom cannot review ${group.flow}: ${what.length > 80 ? `${what.slice(0, 77)}…` : what}`;
}

/** `file-9` before `file-10`: by trailing number, then lexically. */
export function naturalIdCompare(left: string, right: string): number {
  const number = (id: string) => {
    const match = /(\d+)$/.exec(id);
    return match === null ? Number.POSITIVE_INFINITY : Number(match[1]);
  };
  const difference = number(left) - number(right);
  if (difference !== 0 && !Number.isNaN(difference)) return difference;
  return left.localeCompare(right);
}
