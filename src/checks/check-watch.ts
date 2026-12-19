import type { CheckTuple, DeterministicCheckId } from "./types.js";

/** One step of the check phase the heap watchdog can stop between. */
export type CheckUnit =
  | {
      kind: "tuple";
      tuple: CheckTuple;
      pass:
        | "deterministic"
        | "signal"
        | "revealed"
        | "intermediate"
        | "stress"
        | "text-settings";
    }
  | {
      kind: "run";
      check: DeterministicCheckId;
      /** The `[start, end)` slices of candidates and coverage this pass added. */
      candidates: [number, number];
      coverage: [number, number];
    };

export type CheckTrip = { unit: CheckUnit; message: string };

/**
 * The heap watchdog's target during checks: a trip stops the unit in
 * progress, at most once per unit. Cooperative, like capture's: the runner
 * reads the trip between units.
 */
export class CheckWatch {
  #current: CheckUnit | undefined;
  #tripped = false;
  #trip: CheckTrip | undefined;

  begin(unit: CheckUnit): void {
    this.#current = unit;
    this.#tripped = false;
  }

  expireLongest(used: number, limit: number, threshold: number): boolean {
    const unit = this.#current;
    if (unit === undefined || this.#tripped) return false;
    this.#tripped = true;
    const what =
      unit.kind === "tuple"
        ? `${unit.tuple.state}/${unit.tuple.viewport}/${unit.tuple.colorScheme ?? "light"}`
        : unit.check;
    this.#trip = {
      unit,
      message: `heap watchdog: usage ${used} bytes exceeded ${Math.round(threshold * 100)}% of ${limit} bytes while checking ${what}`,
    };
    return true;
  }

  /** The trip since the last call, if any. */
  takeTrip(): CheckTrip | undefined {
    const trip = this.#trip;
    this.#trip = undefined;
    return trip;
  }
}
