import {
  approvedLookDefaults,
  compareCopy,
  compareLooks,
  formatChange,
  type LookChange,
} from "../approved/compare.js";
import { APPROVED_LOOK_CAP, effectiveGroup } from "../approved/schema.js";
import { approvedControlsFor, approvedTargetsFor } from "../approved/store.js";
import { briefStateMatches } from "../brief/assertions.js";
import { tupleDesigns } from "../design/evidence.js";
import { unavailable } from "./shared.js";
import type {
  ChecksConfig,
  CheckTuple,
  DeterministicCheck,
  FindingCandidate,
} from "./types.js";

/** Changes listed in a finding's explanation before `and N more`. */
const LISTED = 8;

/**
 * Whether the state has a deliberate design to answer to: a declared design
 * reference (applying to this tuple or not), or a design asset pinned to the
 * build that asserts this flow state. An approved look gives way to it.
 */
export function stateLinksDesign(
  tuple: CheckTuple,
  config: ChecksConfig,
): boolean {
  return (
    tupleDesigns(tuple).length > 0 ||
    tuple.designNotApplicable !== undefined ||
    (config.briefs ?? []).some(
      (brief) =>
        brief.source?.kind === "design-asset" &&
        brief.criteria.some((criterion) =>
          criterion.assertions.some(
            (assertion) =>
              assertion.flow === tuple.flow &&
              briefStateMatches(tuple.state, assertion.state),
          ),
        ),
    )
  );
}

function quoted(value: string): string {
  return `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

export const approvedLookCheck: DeterministicCheck = {
  id: "approved-look",
  run({ tuple, config }) {
    const skipped = (reason: string) => ({
      coverage: { check: this.id, status: "skipped" as const, reason },
      candidates: [],
    });
    if (config.approvedLook?.enabled === false)
      return skipped("approved look disabled");
    const controls = approvedControlsFor(
      config.approvedLooks ?? [],
      tuple.flow,
      tuple.state,
    );
    if (!controls.length) return skipped("no approved controls in this state");
    if (stateLinksDesign(tuple, config))
      return skipped("state links a design; approved looks give way to it");
    const observations = tuple.observations;
    if (observations?.version !== 2 || observations.approvedLooks === undefined)
      return unavailable(
        this.id,
        "approved look measurement missing; recapture",
      );
    const tolerances = config.approvedLook?.tolerances ?? approvedLookDefaults;
    const scheme = tuple.colorScheme ?? "light";
    const notes: string[] = [];
    const candidates: FindingCandidate[] = [];
    // Capture measures the state's targets in this order up to the cap.
    const capped = new Set(
      approvedTargetsFor(config.approvedLooks ?? [], tuple.flow, tuple.state)
        .slice(APPROVED_LOOK_CAP)
        .map((entry) => entry.target),
    );
    let unmeasured = 0;
    for (const control of controls) {
      const look = control.looks.find(
        (entry) =>
          entry.viewport === tuple.viewport && entry.colorScheme === scheme,
      );
      if (!look) {
        notes.push(
          `\`${control.target}\` has no approved look at ${tuple.viewport}/${scheme}`,
        );
        continue;
      }
      const now = observations.approvedLooks.find(
        (entry) => entry.target === control.target,
      );
      if (now === undefined && capped.has(control.target)) {
        unmeasured++;
        continue;
      }
      const group = effectiveGroup(control, look);
      const single = `idiom approve ${tuple.flow} ${control.state} ${quoted(control.target)} --reason "<their words>"`;
      const call = (fields: Record<string, unknown>) =>
        `idiom_approve ${JSON.stringify({ flow: tuple.flow, state: control.state, ...fields, reason: "<their words>" })}`;
      const reapprove = group
        ? `\`idiom approve ${tuple.flow} ${control.state} --all --reason "<their words>"\` (or \`${single}\`)`
        : `\`${single}\``;
      const tool = group
        ? `\`${call({ all: true })}\` (or \`${call({ target: control.target })}\`)`
        : `\`${call({ target: control.target })}\``;
      const fix = `If the change is intended and the person approves it, re-approve with ${reapprove} (MCP: ${tool}), passing their words as the reason, or link a design for this state (\`idiom design add ${control.state} <source>\`). Otherwise restore the approved look.`;
      const base = {
        category: "approved-look" as const,
        severity: "major" as const,
        rule: "idiom:approved-look",
        fingerprintHint: `approved:${control.id}`,
        fix,
        acceptance: [
          `\`${control.target}\` matches its approved look, is re-approved, or the state links a design.`,
        ],
      };
      if (now === undefined || now.status !== "found") {
        const reason =
          now === undefined
            ? "it was not measured"
            : `${now.reason}${now.candidates?.length ? `: ${now.candidates.join(", ")}` : ""}`;
        const status = now?.status === "ambiguous" ? "ambiguous" : "missing";
        candidates.push({
          ...base,
          selectorHint: control.selector,
          explanation: `Approved control \`${control.target}\` was not found in ${tuple.state} (${reason}).`,
          approvedLook: {
            version: 1,
            control: control.id,
            target: control.target,
            status,
            changes: [],
            approvedCrop: look.crop,
          },
          verification: {
            check: "approved-look",
            params: { control: control.id, target: control.target, status },
          },
        });
        continue;
      }
      const changes: LookChange[] = compareLooks(
        look.fingerprint,
        now.fingerprint,
        tolerances,
      );
      // A repeated group: every copy answers to the representative's style.
      const copies = group ? (now.copies ?? []) : [];
      if (
        group &&
        now.copiesSeen !== undefined &&
        now.copiesSeen > copies.length
      )
        notes.push(
          `\`${control.target}\`: compared ${copies.length} of ${now.copiesSeen} copies, sampled evenly`,
        );
      const changedCopies = copies
        .map((copy) => ({
          copy,
          changes: compareCopy(look.fingerprint, copy.fingerprint, tolerances),
        }))
        .filter((entry) => entry.changes.length > 0);
      const firstCopy = changedCopies[0];
      if (!changes.length && !firstCopy) continue;
      const shown = changes.length ? changes : (firstCopy?.changes ?? []);
      const listed = shown.slice(0, LISTED).map(formatChange).join("; ");
      const more =
        shown.length > LISTED ? `; and ${shown.length - LISTED} more` : "";
      const copyCount = firstCopy
        ? `${changedCopies.length} of ${copies.length} copies`
        : "";
      const explanation = changes.length
        ? `Approved look of \`${control.target}\` changed: ${listed}${more}${firstCopy ? `; ${copyCount} also changed` : ""}.`
        : `Approved look of \`${control.target}\` changed in ${copyCount} (${firstCopy?.copy.selector}): ${listed}${more}.`;
      const where = changes.length || !firstCopy ? now : firstCopy.copy;
      candidates.push({
        ...base,
        selectorHint: where.selector,
        explanation,
        approvedLook: {
          version: 1,
          control: control.id,
          target: control.target,
          status: "changed",
          changes: shown.map((change) => ({
            property: change.property,
            ...(change.part === undefined ? {} : { part: change.part }),
            before: change.before,
            after: change.after,
          })),
          approvedCrop: look.crop,
          rect: where.rect,
        },
        verification: {
          check: "approved-look",
          params: {
            control: control.id,
            target: control.target,
            selector: where.selector,
            changes: shown.map(formatChange),
            ...(firstCopy
              ? {
                  copies: {
                    changed: changedCopies.length,
                    of: copies.length,
                    selector: firstCopy.copy.selector,
                  },
                }
              : {}),
          },
        },
      });
    }
    if (unmeasured)
      notes.push(
        `${unmeasured} approved control(s) not measured (cap ${APPROVED_LOOK_CAP})`,
      );
    return {
      coverage: {
        check: this.id,
        status: "ran",
        ...(notes.length ? { reason: notes.join("; ") } : {}),
      },
      candidates,
    };
  },
};
