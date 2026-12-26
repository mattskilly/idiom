import { DISCOVERY_CAP } from "../capture/approved-look.js";
import type { ApprovableGroupMembership, SkippedControl } from "./discover.js";
import {
  APPROVED_LOOK_CAP,
  type ApprovedControl,
  type ApprovedLookObservation,
} from "./schema.js";

/**
 * What a re-run of `idiom approve --all` does with an earlier `--all`
 * approval it did not re-approve under the same target.
 *
 * - `removed`: its control was found at no captured viewport and scheme.
 * - `kept`: it may still be on the page (skipped, ambiguous, not measured or
 *   not offered); its approval stays.
 * - `grouped`: its element is now a copy in a group this run approved.
 * - `retargeted`: its element was approved again under another target.
 *
 * Only `kept` stays in the store: the others are gone, or locked through
 * the other approval.
 */
export type PreviousOutcome =
  | { kind: "removed" }
  | { kind: "kept"; reason: string }
  | { kind: "grouped"; group: { selector: string; target: string } }
  | { kind: "retargeted"; approvedAs: string };

type Tuple = { viewport: string; colorScheme: string };

export type ClassifyPreviousInput = {
  /** Earlier `--all` approvals in the state the batch does not hold. */
  previous: readonly ApprovedControl[];
  /** Every captured tuple: its approved-look observations and discovery cap. */
  tuples: ReadonlyArray<
    Tuple & {
      approvedLooks: readonly ApprovedLookObservation[] | undefined;
      truncated: boolean;
    }
  >;
  /** The controls this run commits, with their look selector per tuple. */
  committed: ReadonlyArray<{
    target: string;
    looks: ReadonlyArray<Tuple & { selector: string; group?: unknown }>;
  }>;
  groups: readonly ApprovableGroupMembership[];
  /** Every control skipped this run, crop failures included. */
  skipped: readonly SkippedControl[];
};

const at = (a: Tuple, b: Tuple) =>
  a.viewport === b.viewport && a.colorScheme === b.colorScheme;

/** One outcome per earlier approval, in input order. */
export function classifyPreviousAll(
  input: ClassifyPreviousInput,
): Array<{ control: ApprovedControl; outcome: PreviousOutcome }> {
  const committedLook = (target: string, tuple: Tuple) =>
    input.committed
      .find((control) => control.target === target)
      ?.looks.find((look) => at(look, tuple));
  const cover = (
    selector: string,
    tuple: Tuple,
  ): PreviousOutcome | undefined => {
    for (const group of input.groups)
      if (
        at(group, tuple) &&
        group.members.includes(selector) &&
        committedLook(group.target, tuple)?.group !== undefined
      )
        return {
          kind: "grouped",
          group: { selector: group.selector, target: group.target },
        };
    for (const control of input.committed)
      if (
        control.looks.some(
          (look) => at(look, tuple) && look.selector === selector,
        )
      )
        return { kind: "retargeted", approvedAs: control.target };
    return undefined;
  };

  return input.previous.map((control) => {
    const classify = (): PreviousOutcome => {
      const skip = input.skipped.find(
        (entry) => entry.target === control.target,
      );
      if (skip) return { kind: "kept", reason: skip.reason };
      const seen = input.tuples.map((tuple) => ({
        tuple,
        observation: tuple.approvedLooks?.find(
          (entry) => entry.target === control.target,
        ),
      }));
      const found = seen.flatMap(({ tuple, observation }) =>
        observation?.status === "found"
          ? [{ tuple, selector: observation.selector }]
          : [],
      );
      if (!found.length) {
        const ambiguous = seen.find(
          ({ observation }) => observation?.status === "ambiguous",
        )?.observation;
        if (ambiguous && ambiguous.status === "ambiguous")
          return {
            kind: "kept",
            reason: `ambiguous target: ${ambiguous.reason}`,
          };
        if (!seen.length || seen.some(({ observation }) => !observation))
          return {
            kind: "kept",
            reason: `not measured (cap ${APPROVED_LOOK_CAP})`,
          };
        return { kind: "removed" };
      }
      const covers = found.map((entry) => ({
        ...entry,
        cover: cover(entry.selector, entry.tuple),
      }));
      if (covers.every((entry) => entry.cover)) {
        const group = covers.find((entry) => entry.cover?.kind === "grouped");
        return (group?.cover ?? covers[0]?.cover) as PreviousOutcome;
      }
      const uncovered = new Set(
        covers.filter((entry) => !entry.cover).map((entry) => entry.selector),
      );
      const bySelector = input.skipped.find((entry) =>
        uncovered.has(entry.selector),
      );
      if (bySelector) return { kind: "kept", reason: bySelector.reason };
      if (input.tuples.some((tuple) => tuple.truncated))
        return {
          kind: "kept",
          reason: `past the ${DISCOVERY_CAP} controls one pass discovers`,
        };
      return {
        kind: "kept",
        reason: "still on the page, not offered by --all",
      };
    };
    return { control, outcome: classify() };
  });
}
