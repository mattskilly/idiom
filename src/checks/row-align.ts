import { defaultChecksSettings } from "../schemas/project.js";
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
  RowAlignObservation,
  RowAlignRow,
  RowAlignSlot,
  RowControlKind,
} from "./types.js";

const RULE = "idiom:row-align";

/** A wrapped row is at least this much taller than the group's usual row. */
const WRAP_MIN_EXTRA = 4;

const kindNames: Record<RowControlKind, string> = {
  text: "text input",
  select: "select",
  switch: "switch",
  checkbox: "checkbox",
  button: "button",
  swatch: "swatch",
};

/** "text input", or "swatch 3" for the third swatch in a row. */
export const slotName = (slot: Pick<RowAlignSlot, "kind" | "ordinal">) =>
  slot.ordinal === 0
    ? kindNames[slot.kind]
    : `${kindNames[slot.kind]} ${slot.ordinal + 1}`;

export type SlotDrift = {
  reference: number;
  drifting: Array<{ row: number; control: string; offset: number }>;
};

/**
 * The start edge most of a slot's rows share (the plurality cluster within
 * the tolerance, when it holds a strict majority) and the rows off it.
 * Undefined when no edge is shared by most rows. Offsets are positive toward
 * the row's end edge.
 */
export function slotDrifts(
  starts: RowAlignSlot["starts"],
  tolerance: number,
): SlotDrift | undefined {
  if (starts.length < 3) return undefined;
  const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
  const counts = starts.map(
    (entry) => starts.filter((other) => near(other.start, entry.start)).length,
  );
  const best = Math.max(...counts);
  if (best * 2 <= starts.length) return undefined;
  const spread = (start: number) =>
    starts
      .filter((other) => near(other.start, start))
      .reduce((sum, other) => sum + Math.abs(other.start - start), 0);
  const reference = starts
    .filter((_, index) => counts[index] === best)
    .reduce((chosen, leader) =>
      spread(leader.start) < spread(chosen.start) ? leader : chosen,
    ).start;
  const drifting = starts.flatMap((entry) =>
    near(entry.start, reference)
      ? []
      : [
          {
            row: entry.row,
            control: entry.control,
            offset: round(entry.start - reference),
          },
        ],
  );
  return { reference, drifting };
}

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

/**
 * Rows whose controls wrapped onto a second line while most rows hold theirs
 * on one, and which are taller than the group's usual (median) row for it.
 */
export function wrappedRows(
  group: Pick<RowAlignObservation, "rows">,
): Array<{ row: RowAlignRow; usual: number }> {
  const rows = group.rows;
  const single = rows.filter((row) => row.lines === 1).length;
  if (single * 2 <= rows.length) return [];
  const usual = median(rows.map((row) => row.height));
  return rows
    .filter((row) => row.lines >= 2 && row.height >= usual + WRAP_MIN_EXTRA)
    .map((row) => ({ row, usual }));
}

const signed = (offset: number) =>
  offset > 0 ? `+${offset}px` : `${offset}px`;

/** The same control drifting across repeated sibling rows, or one row whose controls wrap. */
export const rowAlignCheck: DeterministicCheck = {
  id: "row-align",
  run({ tuple, config }) {
    const settings = config.rowAlign ?? defaultChecksSettings.rowAlign;
    if (!settings.enabled) return skipped(this.id, "rowAlign");
    const scan = v2Observations(tuple)?.rowAligns;
    if (scan === undefined)
      return unavailable(
        this.id,
        "observations predate the row-align scan (recapture)",
      );
    const { tolerance } = settings;
    const width = tuple.width;
    const candidates: FindingCandidate[] = scan.records.flatMap((group) => {
      const found: FindingCandidate[] = [];
      const parent = group.parent;
      const rowAt = new Map(group.rows.map((row) => [row.index, row]));
      const wrapped = wrappedRows(group);
      // A wrapped row is reported as wrapped, not as drifting.
      const wrappedIndexes = new Set(wrapped.map(({ row }) => row.index));
      const drifts = group.slots.flatMap((slot) => {
        const drift = slotDrifts(
          slot.starts.filter((entry) => !wrappedIndexes.has(entry.row)),
          tolerance,
        );
        return (drift?.drifting ?? []).map((entry) => ({ ...entry, slot }));
      });
      if (drifts.length > 0) {
        drifts.sort((a, b) => a.row - b.row);
        const rowCount = new Set(drifts.map(({ row }) => row)).size;
        const named = drifts.map(({ row, slot, offset }) => {
          const selector = rowAt.get(row)?.selector ?? "";
          return `row ${row + 1} (${selector}) ${slotName(slot)} ${signed(offset)}`;
        });
        found.push({
          category: this.id,
          severity: "minor",
          rule: RULE,
          selectorHint: parent,
          fingerprintHint: `row-align:${parent}`,
          explanation: `In ${parent}, ${rowCount} of ${group.rows.length} rows put a control off the edge the other rows share at ${width}px: ${named.join(", ")}.`,
          acceptance: [
            `At ${width}px, the same control starts at the same edge in every row of ${parent} (within ${tolerance}px).`,
          ],
          verification: verify(this.id, {
            kind: "drift",
            selector: parent,
            tolerance,
            viewportWidth: width,
            rows: drifts.map(({ row, control, slot, offset }) => ({
              row: rowAt.get(row)?.selector ?? "",
              control,
              kind: slot.kind,
              offset,
            })),
          }),
        });
      }
      for (const { row, usual } of wrapped) {
        found.push({
          category: this.id,
          severity: "minor",
          rule: RULE,
          selectorHint: row.selector,
          fingerprintHint: `row-align:wrap:${parent}:${row.selector}`,
          explanation: `In ${parent}, row ${row.index + 1} (${row.selector}) wraps its controls onto ${row.lines} lines at ${width}px and is ${round(row.height)}px tall where the other rows are ${round(usual)}px on one line.`,
          acceptance: [
            `At ${width}px, the controls of ${row.selector} sit on one line, like the other rows of ${parent}.`,
          ],
          verification: verify(this.id, {
            kind: "wrap",
            selector: parent,
            row: row.selector,
            lines: row.lines,
            height: round(row.height),
            usual: round(usual),
            viewportWidth: width,
          }),
        });
      }
      return found;
    });
    return scanResult(this.id, candidates, scan);
  },
};
