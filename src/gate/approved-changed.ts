import type { ApprovedFile } from "../approved/schema.js";
import { approvedControlsFor } from "../approved/store.js";
import type { FileMapping } from "../changed/select.js";

/**
 * Approved controls in a state that a changed route or import file owns;
 * zero when no such file owns the state or it has no approvals.
 */
export function approvedChangedCount(
  approvedLooks: readonly ApprovedFile[],
  files: readonly Pick<FileMapping, "kind" | "states">[],
  flow: string,
  state: string,
): number {
  const controls = approvedControlsFor(approvedLooks, flow, state).length;
  if (!controls) return 0;
  const owned = files.some(
    (file) =>
      (file.kind === "route" || file.kind === "import") &&
      file.states.some((entry) => entry.flow === flow && entry.state === state),
  );
  return owned ? controls : 0;
}
