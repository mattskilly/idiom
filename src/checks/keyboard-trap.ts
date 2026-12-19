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

export const keyboardTrapCheck: DeterministicCheck = {
  id: "keyboard-trap",
  run({ tuple, config }) {
    if (!(config.keyboardTrap ?? defaultChecksSettings.keyboardTrap).enabled)
      return skipped(this.id, "keyboardTrap");
    const scan = v2Observations(tuple)?.keyboardTrap;
    if (scan === undefined)
      return unavailable(
        this.id,
        "keyboard trap evidence requires the probe pass",
      );
    const candidates: FindingCandidate[] = scan.records.map((record) => {
      const label = record.name === "" ? "" : ` (${record.name})`;
      const names = record.members
        .map((member) => member.name)
        .filter((name) => name !== "")
        .slice(0, 3)
        .map((name) => `“${name}”`)
        .join(", ");
      const escapeText =
        record.escape === "no-effect"
          ? "Escape does nothing"
          : "Escape keeps focus inside";
      return {
        observation: observed(
          {
            source: "focus-trial",
            kind: "keyboard-trap",
            selector: record.container,
            name: record.name,
          },
          record,
          record.elapsedMs === undefined
            ? undefined
            : { elapsedMs: record.elapsedMs },
        ),
        category: this.id,
        severity: "major",
        rule: "idiom:keyboard-trap",
        selectorHint: record.container,
        explanation: `Keyboard focus is trapped in ${record.container}${label}: Tab and Shift+Tab cycle its ${record.size} control${record.size === 1 ? "" : "s"}${names === "" ? "" : ` (${names})`} for ${record.presses} presses each way and never reach the ${record.outside} other tabbable control${record.outside === 1 ? "" : "s"} on the page. ${escapeText}, and no visible close control is in the cycle. To reproduce, ${record.entryKeys === undefined ? `press Tab ${record.entryTabs} time${record.entryTabs === 1 ? "" : "s"}` : `press ${record.entryKeys}`} from the top of the state.`,
        acceptance: [
          `From inside ${record.container}, Tab or Shift+Tab moves focus out, or Escape or a visible close control releases it.`,
        ],
        verification: verify(this.id, { selector: record.container }),
      };
    });
    return scanResult(this.id, candidates, scan);
  },
};
