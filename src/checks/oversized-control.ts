import { defaultChecksSettings } from "../schemas/project.js";
import { legibilityLimits } from "./legibility-dom.js";
import {
  round,
  scanResult,
  skipped,
  unavailable,
  v2Observations,
  verify,
} from "./shared.js";
import type {
  DeterministicCheck,
  FindingCandidate,
  OversizedControlObservation,
} from "./types.js";

const RULE = "idiom:oversized-control";

const plural: Record<OversizedControlObservation["kind"], string> = {
  switch: "switches",
  checkbox: "checkboxes",
  radio: "radios",
};

export type OversizedReason = { max: boolean; siblings: boolean };

/**
 * Why a drawn toggle is oversized: taller than `maxHeight`, at least 1.5×
 * its same-kind siblings' median height, both, or neither (undefined).
 */
export function oversized(
  record: Pick<OversizedControlObservation, "height" | "siblingMedian">,
  maxHeight: number,
): OversizedReason | undefined {
  const max = record.height > maxHeight;
  const siblings =
    record.siblingMedian !== undefined &&
    record.siblingMedian > 0 &&
    record.height >= legibilityLimits.oversizedRatio * record.siblingMedian;
  return max || siblings ? { max, siblings } : undefined;
}

/** A switch, checkbox or radio drawn taller than the cap or than its siblings. */
export const oversizedControlCheck: DeterministicCheck = {
  id: "oversized-control",
  run({ tuple, config }) {
    const settings =
      config.oversizedControl ?? defaultChecksSettings.oversizedControl;
    if (!settings.enabled) return skipped(this.id, "oversizedControl");
    const scan = v2Observations(tuple)?.oversizedControls;
    if (scan === undefined)
      return unavailable(
        this.id,
        "observations predate the oversized-control scan (recapture)",
      );
    const { maxHeight } = settings;
    const width = tuple.width;
    const candidates: FindingCandidate[] = scan.records.flatMap((record) => {
      const reason = oversized(record, maxHeight);
      if (reason === undefined) return [];
      const size = `${round(record.width)}×${round(record.height)}px`;
      const part =
        record.measured === "self"
          ? ""
          : ` (its drawn part, not its ${round(record.boxHeight)}px hit area)`;
      const against = [
        ...(reason.max ? [`taller than the ${maxHeight}px cap`] : []),
        ...(reason.siblings && record.siblingMedian !== undefined
          ? [
              `${round(record.height / record.siblingMedian)}× the ${round(record.siblingMedian)}px median of the other ${plural[record.kind]} in ${record.container ?? "its container"}`,
            ]
          : []),
      ];
      return [
        {
          category: this.id,
          severity: "minor",
          rule: RULE,
          selectorHint: record.selector,
          fingerprintHint: `oversized-control:${record.selector}`,
          explanation: `The ${record.kind} ${record.selector} is drawn ${size}${part} at ${width}px: ${against.join(" and ")}.`,
          acceptance: [
            `At ${width}px, ${record.selector} is drawn at most ${maxHeight}px tall and matches the size of the other ${plural[record.kind]} near it.`,
          ],
          verification: verify(this.id, {
            selector: record.selector,
            kind: record.kind,
            width: round(record.width),
            height: round(record.height),
            boxHeight: round(record.boxHeight),
            measured: record.measured,
            maxHeight,
            ...(record.siblingMedian === undefined
              ? {}
              : { siblingMedian: round(record.siblingMedian) }),
            viewportWidth: width,
          }),
        } satisfies FindingCandidate,
      ];
    });
    return scanResult(this.id, candidates, scan);
  },
};
