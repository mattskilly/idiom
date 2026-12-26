import { rm } from "node:fs/promises";
import type { PNG } from "pngjs";
import {
  type ApprovableControl,
  groupApprovableControls,
  type SkippedControl,
} from "../approved/discover.js";
import { classifyPreviousAll } from "../approved/replace.js";
import { type ApprovedControl, effectiveGroup } from "../approved/schema.js";
import {
  approvalId,
  approvedCropPath,
  approvedStagingDirectory,
  commitApproval,
  commitApprovals,
  listApprovals,
  readFlowApprovals,
  removeApproval,
  removeStateApprovals,
} from "../approved/store.js";
import type { CaptureDependencies } from "../capture/run.js";
import { MIN_ACCEPT_REASON } from "../decisions/reason.js";
import { IdiomError } from "../errors.js";
import { loadRunTuples } from "../review/artifacts.js";
import { cropToFile, screenshotPlacement } from "../review/crops.js";
import {
  validateProject,
  validateProjectConfiguration,
} from "../validation.js";
import { captureCommand } from "./capture.js";

export type ApproveResult = {
  file: string;
  flow: string;
  state: string;
  target: string;
  match: "selector" | "name";
  selector: string;
  looks: Array<{ viewport: string; colorScheme: string; crop: string }>;
  replaced: boolean;
  /** Re-approving a group's representative keeps its group. */
  group?: { selector: string; copies: number } | undefined;
  /** The person's words approving this look, when recorded. */
  reason?: string | undefined;
};

export type ApprovalListing = {
  flow: string;
  state: string;
  target: string;
  match: "selector" | "name";
  selector: string;
  approvedAt: string;
  looks: Array<{ viewport: string; colorScheme: string }>;
  /** The person's words approving this look, when recorded. */
  reason?: string | undefined;
};

/**
 * An approval's reason: the person's words, at least `MIN_ACCEPT_REASON`
 * characters once trimmed, returned verbatim. `undefined` passes through.
 */
export function checkedApprovalReason(
  reason: string | undefined,
  field: "--reason" | "reason",
): string | undefined {
  if (reason === undefined) return undefined;
  if (reason.trim().length < MIN_ACCEPT_REASON)
    throw new IdiomError(
      `${field} needs the person's words approving this look, at least ${MIN_ACCEPT_REASON} characters`,
    );
  return reason;
}

function checkedTarget(target: string): string {
  const trimmed = target.trim();
  if (!trimmed || trimmed.length > 400)
    throw new IdiomError(
      "approve needs a selector or accessible name of 1 to 400 characters",
    );
  return trimmed;
}

async function validatedState(options: {
  flow: string;
  state: string;
  project?: string | undefined;
  cwd?: string | undefined;
}) {
  const validated = await validateProject({
    project: options.project,
    flow: options.flow,
    cwd: options.cwd,
  });
  const record = validated.flows[0];
  if (record === undefined || record.flow.id !== options.flow)
    throw new IdiomError(`unknown flow ${JSON.stringify(options.flow)}`);
  if (!record.flow.states.some((state) => state.id === options.state))
    throw new IdiomError(
      `flow ${options.flow} declares no state ${JSON.stringify(options.state)}`,
    );
  return { validated, record };
}

/**
 * Capture one state at every declared viewport and scheme, measure the
 * target control and record its look as approved. Nothing is written unless
 * every tuple captured, found exactly one control and cropped; crops and
 * fingerprints are committed together, and a failed re-approve leaves the
 * previous approval untouched.
 */
export async function approveCommand(options: {
  flow: string;
  state: string;
  target: string;
  /** The person's words approving this look; recorded verbatim. */
  reason?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  now?: (() => Date) | undefined;
  dependencies?: CaptureDependencies | undefined;
  /** Internal seam for tests; not exposed by the CLI. */
  crop?: typeof cropToFile | undefined;
}): Promise<ApproveResult> {
  const reason = checkedApprovalReason(options.reason, "--reason");
  const target = checkedTarget(options.target);
  const { validated, record } = await validatedState(options);
  const captured = await captureCommand({
    flow: options.flow,
    project: options.project,
    cwd: options.cwd,
    scope: { states: options.state },
    approveTargets: [{ state: options.state, target }],
    dependencies: options.dependencies,
  });
  const loaded = await loadRunTuples(
    validated,
    record.flow,
    captured.runDirectory,
  );
  const tuples = loaded.tuples.filter((tuple) => tuple.state === options.state);
  if (!tuples.length)
    throw new IdiomError(
      `capture recorded no tuple for ${options.flow}/${options.state}; see ${captured.reportPath}`,
    );
  const stateDirectory =
    validated.stateProjectDirectory ?? validated.projectDirectory;
  const id = approvalId(options.state, target);
  const measured = tuples.map((tuple) => {
    const where = `${tuple.viewport}/${tuple.colorScheme ?? "light"}`;
    if (tuple.failure)
      throw new IdiomError(
        `capture failed at ${where}: ${tuple.failure.message}; nothing was approved`,
      );
    const observations = tuple.observations;
    const found =
      observations?.version === 2
        ? observations.approvedLooks?.find((entry) => entry.target === target)
        : undefined;
    if (found === undefined)
      throw new IdiomError(
        `the control was not measured at ${where}; nothing was approved`,
      );
    if (found.status !== "found")
      throw new IdiomError(
        `${JSON.stringify(target)} is ${found.status} at ${where} (${found.reason})${found.candidates?.length ? `; pass one of these selectors instead: ${found.candidates.join(", ")}` : ""}; nothing was approved`,
      );
    if (!tuple.screenshotPath || !observations)
      throw new IdiomError(`no screenshot at ${where}; nothing was approved`);
    return {
      tuple,
      found,
      screenshotPath: tuple.screenshotPath,
      observations,
    };
  });
  const first = measured[0]?.found;
  if (first?.status !== "found") throw new IdiomError("nothing was measured");
  // A store that cannot be read fails before anything is written.
  const previous = (
    await readFlowApprovals(stateDirectory, options.flow)
  ).controls.find(
    (control) => control.state === options.state && control.target === target,
  );
  // Re-approving a group's representative keeps the group at each look.
  const previousGroup = (viewport: string, colorScheme: string) => {
    const look = previous?.looks.find(
      (entry) =>
        entry.viewport === viewport && entry.colorScheme === colorScheme,
    );
    return previous && look ? effectiveGroup(previous, look) : undefined;
  };
  const crop = options.crop ?? cropToFile;
  const staging = approvedStagingDirectory(stateDirectory);
  const images = new Map<string, PNG | undefined>();
  const looks: ApprovedControl["looks"] = [];
  let stored: Awaited<ReturnType<typeof commitApproval>>;
  try {
    for (const { tuple, found, screenshotPath, observations } of measured) {
      const colorScheme = tuple.colorScheme ?? "light";
      const path = approvedCropPath(
        options.flow,
        id,
        tuple.viewport,
        colorScheme,
      );
      const placement = screenshotPlacement(observations);
      const written = await crop({
        runDirectory: captured.runDirectory,
        screenshotPath,
        images,
        viewportWidth: observations.viewport.width,
        viewport: {
          ...observations.viewport,
          documentWidth: observations.document.scrollWidth,
        },
        scale: placement.scale,
        rect: placement.rect({ selector: found.selector, rect: found.rect }),
        padding: 8,
        relativePath: path,
        outputDirectory: staging,
      });
      if (!written)
        throw new IdiomError(
          `could not crop the control at ${tuple.viewport}/${colorScheme}; nothing was approved`,
        );
      const group = previousGroup(tuple.viewport, colorScheme);
      looks.push({
        viewport: tuple.viewport,
        colorScheme,
        fingerprint: found.fingerprint,
        crop: path,
        ...(group ? { group } : {}),
      });
    }
    stored = await commitApproval(
      stateDirectory,
      options.flow,
      {
        id,
        state: options.state,
        target,
        match: first.match,
        selector: first.selector,
        name: first.name,
        approvedAt: (options.now?.() ?? new Date()).toISOString(),
        commit: loaded.commit,
        runId: loaded.runId,
        ...(reason ? { reason } : {}),
        looks,
      },
      staging,
    );
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return {
    file: stored.file,
    flow: options.flow,
    state: options.state,
    target,
    match: first.match,
    selector: first.selector,
    looks: looks.map(({ viewport, colorScheme, crop }) => ({
      viewport,
      colorScheme,
      crop,
    })),
    replaced: stored.replaced,
    ...groupSummary(looks),
    ...(reason ? { reason } : {}),
  };
}

/** The largest group among a control's looks, for reporting. */
function groupSummary(looks: ApprovedControl["looks"]): {
  group?: { selector: string; copies: number };
} {
  let largest: { selector: string; copies: number } | undefined;
  for (const { group } of looks)
    if (group && (!largest || group.copies > largest.copies))
      largest = { selector: group.selector, copies: group.copies };
  return largest ? { group: largest } : {};
}

export type ApproveAllResult = {
  file: string;
  flow: string;
  state: string;
  approvals: Array<
    Omit<ApproveResult, "file" | "flow" | "state"> & {
      group?: { selector: string; copies: number } | undefined;
    }
  >;
  skipped: Array<{ selector: string; name: string; reason: string }>;
  /**
   * Earlier `--all` approvals removed because their control was found at no
   * captured viewport and scheme.
   */
  removed: Array<{ target: string; selector: string }>;
  /**
   * Earlier `--all` approvals not re-approved this run whose control may
   * still be on the page (skipped, ambiguous, not measured); they stay.
   */
  kept: Array<{ target: string; selector: string; reason: string }>;
  /**
   * Earlier `--all` approvals whose element is now a copy in a group this
   * run approved; replaced by the group's approval.
   */
  grouped: Array<{
    target: string;
    selector: string;
    group: { selector: string; target: string };
  }>;
  /**
   * Earlier `--all` approvals whose element this run approved under another
   * target (`approvedAs`); replaced by that approval.
   */
  retargeted: Array<{ target: string; selector: string; approvedAs: string }>;
  /** Approvals that replaced an earlier one for the same target. */
  replaced: number;
  /** The page had more candidates than discovery records. */
  truncated: boolean;
  /** The person's words approving these looks, when recorded. */
  reason?: string | undefined;
};

/**
 * `idiom approve <flow> <state> --all`: one capture at every viewport and
 * scheme discovers every approvable control, repeated copies collapse to one
 * representative per group, and all of them are approved in one store write.
 * Earlier `--all` approvals the run does not re-approve are classified
 * from the same capture (`classifyPreviousAll`): one whose control is found
 * at no viewport and scheme is removed; one now covered by a group or
 * approved under a new target is replaced by that approval; any other is
 * kept with its reason. Single approvals are never removed. A capture
 * failure approves nothing; a control that cannot be cropped is skipped with
 * its reason.
 */
export async function approveAllCommand(options: {
  flow: string;
  state: string;
  /** The person's words approving these looks; recorded verbatim on each. */
  reason?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  now?: (() => Date) | undefined;
  dependencies?: CaptureDependencies | undefined;
  /** Internal seam for tests; not exposed by the CLI. */
  crop?: typeof cropToFile | undefined;
}): Promise<ApproveAllResult> {
  const reason = checkedApprovalReason(options.reason, "--reason");
  const { validated, record } = await validatedState(options);
  const captured = await captureCommand({
    flow: options.flow,
    project: options.project,
    cwd: options.cwd,
    scope: { states: options.state },
    approveAll: [options.state],
    dependencies: options.dependencies,
  });
  const loaded = await loadRunTuples(
    validated,
    record.flow,
    captured.runDirectory,
  );
  const tuples = loaded.tuples.filter((tuple) => tuple.state === options.state);
  if (!tuples.length)
    throw new IdiomError(
      `capture recorded no tuple for ${options.flow}/${options.state}; see ${captured.reportPath}; nothing was approved`,
    );
  const measured = tuples.map((tuple) => {
    const colorScheme = tuple.colorScheme ?? "light";
    const where = `${tuple.viewport}/${colorScheme}`;
    if (tuple.failure)
      throw new IdiomError(
        `capture failed at ${where}: ${tuple.failure.message}; nothing was approved`,
      );
    const observations = tuple.observations;
    const discovery =
      observations?.version === 2
        ? observations.approvedLookDiscovery
        : undefined;
    if (!discovery || !observations)
      throw new IdiomError(
        `controls were not discovered at ${where}; nothing was approved`,
      );
    if (!tuple.screenshotPath)
      throw new IdiomError(`no screenshot at ${where}; nothing was approved`);
    return {
      tuple,
      colorScheme,
      observations,
      discovery,
      screenshotPath: tuple.screenshotPath,
    };
  });
  const grouped = groupApprovableControls(
    measured.map(({ tuple, colorScheme, discovery }) => ({
      viewport: tuple.viewport,
      colorScheme,
      discovery,
    })),
  );
  const stateDirectory =
    validated.stateProjectDirectory ?? validated.projectDirectory;
  // A store that cannot be read fails before anything is written.
  const inState = (
    await readFlowApprovals(stateDirectory, options.flow)
  ).controls.filter((control) => control.state === options.state);
  const existing = new Set(inState.map((control) => control.target));
  const crop = options.crop ?? cropToFile;
  const staging = approvedStagingDirectory(stateDirectory);
  const images = new Map<string, PNG | undefined>();
  const approvedAt = (options.now?.() ?? new Date()).toISOString();
  const skipped: SkippedControl[] = [...grouped.skipped];
  const controls: ApprovedControl[] = [];
  const committed: ApprovableControl[] = [];
  let outcomes: ReturnType<typeof classifyPreviousAll> = [];
  let stored: Awaited<ReturnType<typeof commitApprovals>>;
  try {
    for (const control of grouped.controls) {
      const id = approvalId(options.state, control.target);
      const looks: ApprovedControl["looks"] = [];
      let failed: string | undefined;
      for (const look of control.looks) {
        const source = measured.find(
          (entry) =>
            entry.tuple.viewport === look.viewport &&
            entry.colorScheme === look.colorScheme,
        );
        const path = approvedCropPath(
          options.flow,
          id,
          look.viewport,
          look.colorScheme,
        );
        const placement = source && screenshotPlacement(source.observations);
        const written =
          source &&
          placement &&
          (await crop({
            runDirectory: captured.runDirectory,
            screenshotPath: source.screenshotPath,
            images,
            viewportWidth: source.observations.viewport.width,
            viewport: {
              ...source.observations.viewport,
              documentWidth: source.observations.document.scrollWidth,
            },
            scale: placement.scale,
            rect: placement.rect({ selector: look.selector, rect: look.rect }),
            padding: 8,
            relativePath: path,
            outputDirectory: staging,
          }));
        if (!written) {
          failed = `could not crop at ${look.viewport}/${look.colorScheme}`;
          break;
        }
        looks.push({
          viewport: look.viewport,
          colorScheme: look.colorScheme,
          fingerprint: look.fingerprint,
          crop: path,
          ...(look.group ? { group: look.group } : {}),
        });
      }
      if (failed) {
        skipped.push({
          selector: control.selector,
          name: control.name,
          reason: failed,
          target: control.target,
        });
        continue;
      }
      committed.push(control);
      controls.push({
        id,
        state: options.state,
        target: control.target,
        match: control.match,
        selector: control.selector,
        name: control.name,
        approvedAt,
        commit: loaded.commit,
        runId: loaded.runId,
        source: "all",
        ...(reason ? { reason } : {}),
        looks,
      });
    }
    if (!controls.length)
      throw new IdiomError(
        `no approvable controls in ${options.flow}/${options.state}${skipped.length ? ` (${skipped.length} skipped)` : ""}; nothing was approved`,
      );
    const batch = new Set(controls.map((control) => control.target));
    outcomes = classifyPreviousAll({
      previous: inState.filter(
        (control) => control.source === "all" && !batch.has(control.target),
      ),
      tuples: measured.map(
        ({ tuple, colorScheme, observations, discovery }) => ({
          viewport: tuple.viewport,
          colorScheme,
          approvedLooks:
            observations.version === 2 ? observations.approvedLooks : undefined,
          truncated: discovery.truncated,
        }),
      ),
      committed,
      groups: grouped.groups,
      skipped,
    });
    stored = await commitApprovals(
      stateDirectory,
      options.flow,
      controls,
      staging,
      {},
      {
        removeAll: {
          state: options.state,
          targets: outcomes
            .filter(({ outcome }) => outcome.kind !== "kept")
            .map(({ control }) => control.target),
        },
      },
    );
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return {
    file: stored.file,
    flow: options.flow,
    state: options.state,
    approvals: controls.map((control) => ({
      target: control.target,
      match: control.match,
      selector: control.selector,
      looks: control.looks.map(({ viewport, colorScheme, crop }) => ({
        viewport,
        colorScheme,
        crop,
      })),
      replaced: existing.has(control.target),
      ...groupSummary(control.looks),
    })),
    skipped: skipped.map(({ selector, name, reason }) => ({
      selector,
      name,
      reason,
    })),
    ...previousOutcomes(outcomes, stored.removed),
    replaced: stored.replaced,
    truncated: grouped.truncated,
    ...(reason ? { reason } : {}),
  };
}

/** The result's four lists from the classified outcomes and the store write. */
function previousOutcomes(
  outcomes: ReturnType<typeof classifyPreviousAll>,
  deleted: readonly ApprovedControl[],
): Pick<ApproveAllResult, "removed" | "kept" | "grouped" | "retargeted"> {
  const gone = new Set(deleted.map((control) => control.target));
  const lists: Pick<
    ApproveAllResult,
    "removed" | "kept" | "grouped" | "retargeted"
  > = { removed: [], kept: [], grouped: [], retargeted: [] };
  for (const { control, outcome } of outcomes) {
    const { target, selector } = control;
    if (outcome.kind === "kept")
      lists.kept.push({ target, selector, reason: outcome.reason });
    else if (!gone.has(target)) continue;
    else if (outcome.kind === "removed")
      lists.removed.push({ target, selector });
    else if (outcome.kind === "grouped")
      lists.grouped.push({ target, selector, group: outcome.group });
    else
      lists.retargeted.push({
        target,
        selector,
        approvedAs: outcome.approvedAs,
      });
  }
  return lists;
}

async function stateDirectoryFor(options: {
  project?: string | undefined;
  cwd?: string | undefined;
}): Promise<string> {
  return (await validateProjectConfiguration(options)).projectDirectory;
}

/** Every approval in the project, optionally for one flow. */
export async function listApprovalsCommand(options: {
  flow?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
}): Promise<ApprovalListing[]> {
  const directory = await stateDirectoryFor(options);
  return (await listApprovals(directory, options.flow)).map(
    ({ flow, control }) => ({
      flow,
      state: control.state,
      target: control.target,
      match: control.match,
      selector: control.selector,
      approvedAt: control.approvedAt,
      looks: control.looks.map(({ viewport, colorScheme }) => ({
        viewport,
        colorScheme,
      })),
      ...(control.reason ? { reason: control.reason } : {}),
    }),
  );
}

/** Delete one approval and its crops; an unknown approval fails. */
export async function removeApprovalCommand(options: {
  flow: string;
  state: string;
  target: string;
  project?: string | undefined;
  cwd?: string | undefined;
}): Promise<{ removed: boolean; file: string }> {
  const directory = await stateDirectoryFor(options);
  const target = checkedTarget(options.target);
  const result = await removeApproval(
    directory,
    options.flow,
    options.state,
    target,
  );
  if (!result.removed)
    throw new IdiomError(
      `no approval for ${JSON.stringify(target)} in ${options.flow}/${options.state}; run idiom approve --list`,
    );
  return result;
}

/** Delete every approval in one state and their crops; none there fails. */
export async function removeAllApprovalsCommand(options: {
  flow: string;
  state: string;
  project?: string | undefined;
  cwd?: string | undefined;
}): Promise<{ removed: number; file: string }> {
  const directory = await stateDirectoryFor(options);
  const result = await removeStateApprovals(
    directory,
    options.flow,
    options.state,
  );
  if (result.removed === 0)
    throw new IdiomError(
      `no approvals in ${options.flow}/${options.state}; run idiom approve --list`,
    );
  return result;
}

/** What an `approve` invocation asks for, once its inputs are checked. */
export type ApproveRequest =
  | { kind: "list"; flow?: string | undefined }
  | { kind: "remove-all"; flow: string; state: string }
  | { kind: "approve-all"; flow: string; state: string }
  | { kind: "remove"; flow: string; state: string; target: string }
  | { kind: "approve"; flow: string; state: string; target: string };

/** The CLI's argument rules for `idiom approve`, shared with MCP. */
export function approveRequest(input: {
  flow?: string | undefined;
  state?: string | undefined;
  target?: string | undefined;
  list?: boolean | undefined;
  remove?: boolean | undefined;
  all?: boolean | undefined;
  reason?: string | undefined;
}): ApproveRequest {
  const { flow, state, target } = input;
  if (input.list && input.remove)
    throw new IdiomError("--list and --remove cannot be combined");
  if (input.all && input.list)
    throw new IdiomError("--all and --list cannot be combined");
  if (input.reason !== undefined && (input.list || input.remove))
    throw new IdiomError(
      "a reason is recorded with an approval; --list and --remove take none",
    );
  if (input.all) {
    if (target !== undefined)
      throw new IdiomError("--all takes <flow> <state>, not a target");
    if (flow === undefined || state === undefined)
      throw new IdiomError(
        `${input.remove ? "--remove --all" : "--all"} needs <flow> <state>`,
      );
    return { kind: input.remove ? "remove-all" : "approve-all", flow, state };
  }
  if (input.list) {
    if (state !== undefined)
      throw new IdiomError("--list takes at most a flow");
    return { kind: "list", flow };
  }
  if (flow === undefined || state === undefined || target === undefined)
    throw new IdiomError(
      `${input.remove ? "--remove" : "approve"} needs <flow> <state> <selector or accessible name>`,
    );
  return { kind: input.remove ? "remove" : "approve", flow, state, target };
}

export function renderApprove(result: ApproveResult): string[] {
  return [
    `${result.replaced ? "Replaced approval of" : "Approved"} ${JSON.stringify(result.target)} in ${result.flow}/${result.state} at ${result.looks.length} viewport/scheme(s)${result.group ? ` — kept its group of ${result.group.copies} copies (${result.group.selector})` : ""} — ${result.file} (commit it)`,
    ...(result.reason ? [`Reason: ${result.reason}`] : []),
  ];
}

export function renderApproveAll(result: ApproveAllResult): string[] {
  const lines: string[] = [];
  const groups = result.approvals.filter((entry) => entry.group);
  const copies = groups.reduce(
    (sum, entry) => sum + (entry.group?.copies ?? 0),
    0,
  );
  const tuples = new Set(
    result.approvals.flatMap((entry) =>
      entry.looks.map((look) => `${look.viewport}/${look.colorScheme}`),
    ),
  ).size;
  lines.push(
    `Approved ${result.approvals.length} control(s) in ${result.flow}/${result.state}${groups.length ? ` (${groups.length} repeated group(s) covering ${copies} copies)` : ""} at ${tuples} viewport/scheme(s) — ${result.file} (commit it)`,
  );
  for (const entry of result.approvals)
    lines.push(
      `  ${JSON.stringify(entry.target)} (${entry.selector})${entry.group ? ` — group of ${entry.group.copies} (${entry.group.selector})` : ""}`,
    );
  if (result.reason) lines.push(`Reason: ${result.reason}`);
  if (result.removed.length) {
    lines.push(
      `Removed ${result.removed.length} approval(s) no longer in the state:`,
    );
    for (const entry of result.removed)
      lines.push(`  ${JSON.stringify(entry.target)} (${entry.selector})`);
  }
  if (result.kept.length) {
    lines.push(`Kept ${result.kept.length} earlier approval(s):`);
    for (const entry of result.kept)
      lines.push(
        `  ${JSON.stringify(entry.target)} (${entry.selector}) — kept: not re-approved (${entry.reason})`,
      );
  }
  if (result.grouped.length) {
    lines.push(`Now covered by a group (${result.grouped.length}):`);
    for (const entry of result.grouped)
      lines.push(
        `  ${JSON.stringify(entry.target)} (${entry.selector}) — now part of group ${entry.group.selector} (approved through ${JSON.stringify(entry.group.target)})`,
      );
  }
  if (result.retargeted.length) {
    lines.push(
      `Approved again under a new target (${result.retargeted.length}):`,
    );
    for (const entry of result.retargeted)
      lines.push(
        `  ${JSON.stringify(entry.target)} (${entry.selector}) — now approved as ${JSON.stringify(entry.approvedAs)}`,
      );
  }
  if (result.skipped.length) {
    lines.push(`Skipped ${result.skipped.length}:`);
    for (const entry of result.skipped)
      lines.push(
        `  ${entry.selector} ${JSON.stringify(entry.name)} — ${entry.reason}`,
      );
  }
  if (result.truncated)
    lines.push(
      "The page has more controls than one pass discovers; approve the rest by target.",
    );
  return lines;
}

export function renderApprovalList(approvals: ApprovalListing[]): string[] {
  if (!approvals.length) return ["No approved controls."];
  return approvals.map(
    (entry) =>
      `${entry.flow}/${entry.state} ${JSON.stringify(entry.target)} (${entry.selector}) — ${entry.looks.map((look) => `${look.viewport}/${look.colorScheme}`).join(", ")} — approved ${entry.approvedAt}${entry.reason ? ` — ${JSON.stringify(entry.reason)}` : ""}`,
  );
}

export function renderRemove(
  flow: string,
  state: string,
  target: string,
  result: { file: string },
): string[] {
  return [
    `Removed approval of ${JSON.stringify(target)} in ${flow}/${state} — ${result.file} (commit it)`,
  ];
}

export function renderRemoveAll(
  flow: string,
  state: string,
  result: { removed: number; file: string },
): string[] {
  return [
    `Removed ${result.removed} approval(s) in ${flow}/${state} — ${result.file} (commit it)`,
  ];
}
