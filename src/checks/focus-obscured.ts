import { observed } from "../findings/observation.js";
import { defaultChecksSettings } from "../schemas/project.js";
import {
  scanResult,
  skipped,
  unavailable,
  v2Observations,
  verify,
} from "./shared.js";
import type { DeterministicCheck, FindingCandidate } from "./types.js";

export const focusObscuredCheck: DeterministicCheck = {
  id: "focus-obscured",
  run({ tuple, config }) {
    if (!(config.focusObscured ?? defaultChecksSettings.focusObscured).enabled)
      return skipped(this.id, "focusObscured");
    const scan = v2Observations(tuple)?.focusObscured;
    if (scan === undefined)
      return unavailable(
        this.id,
        "focus cover evidence requires the probe pass",
      );
    const candidates: FindingCandidate[] = [];
    const seen = new Set<string>();
    for (const record of scan.records) {
      if (seen.has(record.selector)) continue;
      seen.add(record.selector);
      const name = record.name === "" ? record.selector : `“${record.name}”`;
      const cover = record.coveredBy;
      const coverName =
        cover.name === "" ? "" : ` (“${cover.name.slice(0, 40)}”)`;
      candidates.push({
        observation: observed(
          {
            source: "focus-trial",
            kind: "focus-obscured",
            selector: record.selector,
            name: record.name,
          },
          record,
          record.elapsedMs === undefined
            ? undefined
            : { elapsedMs: record.elapsedMs },
        ),
        category: this.id,
        severity: "major",
        rule: "idiom:focus-obscured",
        selectorHint: record.selector,
        explanation: `Keyboard focus on ${name} (${record.selector}) is entirely hidden behind the ${cover.position} ${cover.selector}${coverName}: all ${record.samples} sampled points of the control are covered. To reproduce, ${record.keys === undefined ? `press Tab ${record.tabs} time${record.tabs === 1 ? "" : "s"}` : `press ${record.keys}`} from the top of the state.`,
        acceptance: [
          `With ${record.selector} focused, part of it is visible: for example scroll-padding-top or scroll-padding-bottom equal to the ${cover.position} bar's height, or ${cover.selector} no longer covers it.`,
        ],
        verification: verify(this.id, { selector: record.selector }),
      });
    }
    return scanResult(this.id, candidates, scan);
  },
};
