import { harvestEnvironment } from "../learn/harvest-sources.js";
import {
  type AutobuildTracker,
  resolveAutobuildTracker,
  type TrackerTicket,
} from "../nightly/autobuild.js";
import { findAutobuildRoot } from "../tickets/target.js";
import type { GitTopology } from "../verify/baseline.js";
import { executableOnPath } from "../wiring/detect.js";
import {
  type ClearedScope,
  type Condition,
  conditionLine,
  conditionTitle,
  mergeAppStart,
  type UnattendedMode,
} from "./condition.js";
import {
  type ConditionGroup,
  conditionGroup,
  conditionMarker,
  groupTitle,
  isMemberMarkerKey,
  markerKey,
  naturalIdCompare,
  reasonOf,
  renderGroupBody,
} from "./group.js";
import {
  type ConditionEntry,
  conditionStorePath,
  recordConditions,
  recordTickets,
} from "./store.js";

export const UNATTENDED_DEFAULT_LABELS = ["idiom", "idiom-condition"] as const;

export type UnattendedTrackerSetting = "auto" | "autobuild" | "off";

export type UnattendedConfig = {
  tracker?: UnattendedTrackerSetting | undefined;
  labels?: string[] | undefined;
};

export type ConditionOutcome = {
  key: string;
  ticket?: string | undefined;
  kind:
    | "created"
    | "updated"
    | "unchanged"
    | "cleared"
    | "superseded"
    | "skipped"
    | "error";
  message?: string | undefined;
};

export type ConditionReport = {
  conditions: Array<{
    key: string;
    cause: string;
    line: string;
    /** A gate verdict (exit 3), not a setup break (exit 2). */
    verdict?: "unjudged" | "not-covered" | undefined;
    /** Recorded for doctor only: no exit change, no ticket. */
    advisory?: true | undefined;
  }>;
  outcomes: ConditionOutcome[];
  /** stderr notes: store or filing problems; never change the exit. */
  messages: string[];
  storePath: string;
};

/** The outcome message of an advisory condition. */
export const ADVISORY_NOT_FILED = "advisory; recorded for idiom doctor";

export { conditionMarker };

function renderBody(condition: Condition, entry: ConditionEntry): string {
  return [
    conditionLine(condition),
    "",
    `- Cause: ${condition.cause} (${condition.subcause})`,
    `- Fix: ${condition.fix}`,
    `- Flows: ${condition.flows.join(", ")}`,
    ...(condition.state === undefined ? [] : [`- State: ${condition.state}`]),
    `- First seen: ${entry.firstSeen}`,
    `- Last seen: ${entry.lastSeen} by idiom ${entry.mode}`,
    `- Runs: ${entry.runs}`,
    ...(condition.detail === undefined || condition.detail.length === 0
      ? []
      : ["", "```", ...condition.detail, "```"]),
    "",
    "Filed by an unattended Idiom run. It stays open until a run that covers it passes; nothing is moved out of triage automatically.",
    "",
    conditionMarker(condition.key),
    "",
  ].join("\n");
}

type ResolvedTracker =
  | { kind: "none"; note?: string | undefined }
  | { kind: "autobuild"; tracker: AutobuildTracker };

async function resolveTracker(options: {
  setting: UnattendedTrackerSetting;
  projectDirectory: string;
  environment: NodeJS.ProcessEnv;
}): Promise<ResolvedTracker> {
  if (options.setting === "off") return { kind: "none" };
  const root = await findAutobuildRoot(options.projectDirectory);
  const ab =
    root !== undefined &&
    (await executableOnPath("ab", { environment: options.environment }));
  if (root === undefined || !ab) {
    if (options.setting === "auto") return { kind: "none" };
    return {
      kind: "none",
      note:
        root === undefined
          ? `unattended.tracker is autobuild but no autobuild.toml is above ${options.projectDirectory}; filed nothing`
          : "unattended.tracker is autobuild but the autobuild CLI (ab) is not on PATH; filed nothing",
    };
  }
  return {
    kind: "autobuild",
    // Sessionless ticket verbs must not inherit a running build's identity.
    tracker: await resolveAutobuildTracker({
      root,
      environment: harvestEnvironment(options.environment),
    }),
  };
}

function trackerSetting(
  environment: NodeJS.ProcessEnv,
  config: UnattendedConfig | undefined,
): UnattendedTrackerSetting {
  const override =
    environment.IDIOM_UNATTENDED_TRACKER ??
    process.env.IDIOM_UNATTENDED_TRACKER;
  if (override === "off" || override === "autobuild" || override === "auto")
    return override;
  return config?.tracker ?? "auto";
}

async function findTicket(
  tracker: AutobuildTracker,
  key: string,
  stored: string | undefined,
  label: string,
  listed: { tickets?: TrackerTicket[] },
): Promise<TrackerTicket | undefined> {
  if (stored !== undefined) {
    const ticket = await tracker.show(stored);
    if (ticket !== undefined && !ticket.resolved) return ticket;
  }
  listed.tickets ??= await tracker.listLabelled(label);
  const marker = conditionMarker(key);
  return listed.tickets.find(
    (ticket) => !ticket.resolved && ticket.body.includes(marker),
  );
}

/**
 * The one entry point every unattended mode calls with its run outcome:
 * record the conditions for `idiom doctor`, file or update one triage ticket
 * per distinct cause, and note a `Cleared:` line on tickets this run cleared.
 * It never throws for store or tracker trouble: the caller's exit 2 and the
 * one-line report never depend on filing.
 */
export async function reportConditions(options: {
  mode: UnattendedMode;
  projectDirectory: string;
  config?: UnattendedConfig | undefined;
  observed: readonly Condition[];
  /** The scopes this run fully exercised (see recordConditions). */
  cleared: readonly ClearedScope[];
  environment?: NodeJS.ProcessEnv | undefined;
  now?: Date | undefined;
  /** Test seam and nightly's own sink: file through this tracker. */
  tracker?: AutobuildTracker | undefined;
  /** Nightly's resolved create-state; skips `ab ticket states`. */
  triageState?: string | undefined;
  /** Set false to record without filing (nightly's directory sink). */
  file?: boolean | undefined;
  gitTopology?: GitTopology | undefined;
}): Promise<ConditionReport> {
  const environment = options.environment ?? process.env;
  const now = options.now ?? new Date();
  const observed = mergeAppStart(options.observed);
  const messages: string[] = [];
  const outcomes: ConditionOutcome[] = [];
  const storePath = await conditionStorePath({
    projectDirectory: options.projectDirectory,
    gitTopology: options.gitTopology,
  });
  const recorded = await recordConditions({
    path: storePath,
    mode: options.mode,
    observed,
    cleared: options.cleared,
    now,
  });
  if (recorded.warning !== undefined)
    messages.push(`idiom ${options.mode}: ${recorded.warning}`);
  const conditions = observed.map((condition) => ({
    key: condition.key,
    cause: condition.cause,
    line: conditionLine(condition),
    ...(condition.verdict === undefined ? {} : { verdict: condition.verdict }),
    ...(condition.advisory === true ? { advisory: true as const } : {}),
  }));
  // Advisory conditions are recorded above for doctor, never filed.
  for (const condition of observed)
    if (condition.advisory === true)
      outcomes.push({
        key: condition.key,
        kind: "skipped",
        message: ADVISORY_NOT_FILED,
      });
  const filedAll = observed.filter((condition) => condition.advisory !== true);
  // One ticket per cause: conditions that share a flow, cause and fix file
  // as one group ticket; the store stays per state so clearing stays exact.
  const groups = new Map<string, ConditionGroup>();
  const filed: Condition[] = [];
  for (const condition of filedAll) {
    const group = conditionGroup(condition);
    if (group === undefined) filed.push(condition);
    else groups.set(group.key, group);
  }
  // A run that only clears still updates or clears its group's ticket.
  for (const entry of recorded.resolved) {
    const group = conditionGroup(entry);
    if (group !== undefined && entry.ticket !== undefined)
      groups.set(group.key, group);
  }
  const withTicket = recorded.resolved.filter(
    (entry) =>
      entry.ticket !== undefined && conditionGroup(entry) === undefined,
  );
  if (filedAll.length === 0 && withTicket.length === 0 && groups.size === 0)
    return { conditions, outcomes, messages, storePath };

  let tracker: AutobuildTracker | undefined = options.tracker;
  if (tracker === undefined && options.file !== false) {
    const setting = trackerSetting(environment, options.config);
    try {
      const resolved = await resolveTracker({
        setting,
        projectDirectory: options.projectDirectory,
        environment,
      });
      if (resolved.kind === "autobuild") tracker = resolved.tracker;
      else if (resolved.note !== undefined)
        messages.push(`idiom ${options.mode}: ${resolved.note}`);
    } catch (error) {
      messages.push(
        `idiom ${options.mode}: could not reach the tracker: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (tracker === undefined || options.file === false) {
    for (const condition of filedAll)
      outcomes.push({ key: condition.key, kind: "skipped" });
    return { conditions, outcomes, messages, storePath };
  }
  const labels = [
    ...new Set(
      options.config?.labels !== undefined && options.config.labels.length > 0
        ? options.config.labels
        : UNATTENDED_DEFAULT_LABELS,
    ),
  ];
  const label = labels[0] as string;
  let triageState: string | undefined = options.triageState;
  if (triageState === undefined)
    try {
      triageState = (await tracker.triageStates())[0];
    } catch (error) {
      messages.push(
        `idiom ${options.mode}: could not read ticket states: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  const tickets = new Map<string, string>();
  const listed: { tickets?: TrackerTicket[] } = {};
  for (const condition of filed) {
    const entry = recorded.observed.find((item) => item.key === condition.key);
    if (entry === undefined) continue;
    try {
      const body = renderBody(condition, entry);
      const existing = await findTicket(
        tracker,
        condition.key,
        entry.ticket,
        label,
        listed,
      );
      if (existing !== undefined) {
        tickets.set(condition.key, existing.ref.id);
        if (existing.body === body) {
          outcomes.push({
            key: condition.key,
            ticket: existing.ref.id,
            kind: "unchanged",
          });
          continue;
        }
        await tracker.update({
          id: existing.ref.id,
          body,
          labels: [...new Set([...existing.labels, ...labels])],
        });
        outcomes.push({
          key: condition.key,
          ticket: existing.ref.id,
          kind: "updated",
        });
        continue;
      }
      if (triageState === undefined) {
        outcomes.push({
          key: condition.key,
          kind: "skipped",
          message: "no ticket state has the triage role",
        });
        messages.push(
          `idiom ${options.mode}: could not file ${condition.key}: no autobuild ticket state has the triage role`,
        );
        continue;
      }
      const created = await tracker.create({
        title: conditionTitle(condition),
        body,
        state: triageState,
        labels,
      });
      tickets.set(condition.key, created.ref.id);
      outcomes.push({
        key: condition.key,
        ticket: created.ref.id,
        kind: "created",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcomes.push({ key: condition.key, kind: "error", message });
      messages.push(
        `idiom ${options.mode}: could not file ${condition.key}: ${message}`,
      );
    }
  }
  for (const group of groups.values()) {
    try {
      await fileGroup({
        tracker,
        group,
        entries: recorded.entries,
        mode: options.mode,
        now,
        label,
        labels,
        triageState,
        listed,
        tickets,
        outcomes,
        messages,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcomes.push({ key: group.key, kind: "error", message });
      messages.push(
        `idiom ${options.mode}: could not file ${group.key}: ${message}`,
      );
    }
  }
  for (const entry of withTicket) {
    try {
      const ticket = await tracker.show(entry.ticket as string);
      if (ticket === undefined || ticket.resolved) continue;
      const line = `Cleared: ${entry.resolvedAt?.slice(0, 10)} by idiom ${entry.resolvedBy ?? options.mode}`;
      if (ticket.body.includes("Cleared: ")) continue;
      await tracker.update({
        id: ticket.ref.id,
        body: `${ticket.body.trimEnd()}\n\n${line}\n`,
        labels: ticket.labels,
      });
      outcomes.push({ key: entry.key, ticket: ticket.ref.id, kind: "cleared" });
    } catch (error) {
      messages.push(
        `idiom ${options.mode}: could not note ${entry.key} cleared: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  try {
    await recordTickets(storePath, tickets);
  } catch (error) {
    messages.push(
      `idiom ${options.mode}: could not remember tickets in ${storePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { conditions, outcomes, messages, storePath };
}

/**
 * File, update or clear one group's ticket from the store's open members.
 * Older per-state tickets for the same cause are adopted: one is kept and
 * retitled, the rest get a `Superseded:` line. None is deleted or moved.
 */
async function fileGroup(options: {
  tracker: AutobuildTracker;
  group: ConditionGroup;
  entries: readonly ConditionEntry[];
  mode: UnattendedMode;
  now: Date;
  label: string;
  labels: readonly string[];
  triageState: string | undefined;
  listed: { tickets?: TrackerTicket[] };
  tickets: Map<string, string>;
  outcomes: ConditionOutcome[];
  messages: string[];
}): Promise<void> {
  const { tracker, group, outcomes } = options;
  const members = options.entries.filter(
    (entry) => conditionGroup(entry)?.key === group.key,
  );
  const open = members.filter((entry) => entry.resolvedAt === undefined);
  const candidates = new Map<string, TrackerTicket>();
  const consider = (ticket: TrackerTicket | undefined) => {
    if (ticket === undefined || ticket.resolved) return;
    if (ticket.body.includes("\nSuperseded: ")) return;
    const key = markerKey(ticket.body);
    if (key === undefined) return;
    if (key !== group.key && !isMemberMarkerKey(group, key)) return;
    candidates.set(ticket.ref.id, ticket);
  };
  for (const id of new Set(members.flatMap((entry) => entry.ticket ?? [])))
    consider(await tracker.show(id));
  options.listed.tickets ??= await tracker.listLabelled(options.label);
  for (const ticket of options.listed.tickets) consider(ticket);
  const ordered = [...candidates.values()].sort((left, right) =>
    naturalIdCompare(left.ref.id, right.ref.id),
  );
  const kept =
    ordered.find((ticket) => markerKey(ticket.body) === group.key) ??
    ordered[0];
  const remember = (id: string) => {
    for (const member of members) options.tickets.set(member.key, id);
  };

  if (open.length === 0) {
    // Every state cleared: note it on every open candidate, the kept one and
    // any older per-state ticket not yet adopted, as per-state filing did.
    if (kept === undefined) return;
    remember(kept.ref.id);
    const last = [...members].sort((left, right) =>
      (right.resolvedAt ?? "").localeCompare(left.resolvedAt ?? ""),
    )[0];
    const line = `Cleared: ${(last?.resolvedAt ?? options.now.toISOString()).slice(0, 10)} by idiom ${last?.resolvedBy ?? options.mode}`;
    for (const ticket of ordered) {
      if (ticket.body.includes("Cleared: ")) continue;
      await tracker.update({
        id: ticket.ref.id,
        body: `${ticket.body.trimEnd()}\n\n${line}\n`,
        labels: ticket.labels,
      });
      outcomes.push({
        key:
          ticket.ref.id === kept.ref.id
            ? group.key
            : (markerKey(ticket.body) ?? group.key),
        ticket: ticket.ref.id,
        kind: "cleared",
      });
    }
    return;
  }

  const body = renderGroupBody(group, open, options.mode);
  const first = [...open].sort((left, right) =>
    (left.state ?? "").localeCompare(right.state ?? ""),
  )[0] as ConditionEntry;
  const title = groupTitle(group, reasonOf(first));
  let keptId: string;
  if (kept !== undefined) {
    keptId = kept.ref.id;
    const retitle = markerKey(kept.body) !== group.key;
    if (kept.body === body && !retitle)
      outcomes.push({ key: group.key, ticket: keptId, kind: "unchanged" });
    else {
      await tracker.update({
        id: keptId,
        body,
        labels: [...new Set([...kept.labels, ...options.labels])],
        ...(retitle ? { title } : {}),
      });
      outcomes.push({ key: group.key, ticket: keptId, kind: "updated" });
    }
  } else {
    if (options.triageState === undefined) {
      outcomes.push({
        key: group.key,
        kind: "skipped",
        message: "no ticket state has the triage role",
      });
      options.messages.push(
        `idiom ${options.mode}: could not file ${group.key}: no autobuild ticket state has the triage role`,
      );
      return;
    }
    const created = await tracker.create({
      title,
      body,
      state: options.triageState,
      labels: options.labels,
    });
    keptId = created.ref.id;
    outcomes.push({ key: group.key, ticket: keptId, kind: "created" });
  }
  remember(keptId);
  const date = options.now.toISOString().slice(0, 10);
  for (const ticket of ordered) {
    if (ticket.ref.id === keptId) continue;
    await tracker.update({
      id: ticket.ref.id,
      body: `${ticket.body.trimEnd()}\n\nSuperseded: ${date} by ${keptId} (one ticket per cause: ${group.key})\n`,
      labels: ticket.labels,
    });
    outcomes.push({
      key: markerKey(ticket.body) ?? group.key,
      ticket: ticket.ref.id,
      kind: "superseded",
      message: `superseded by ${keptId}`,
    });
  }
}
