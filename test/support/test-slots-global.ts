import { clearWaitNotice, slotBudget, slotDirectory } from "./test-slots.js";

// Runs once in the Vitest main process. A run's forks print the slot waiting
// line once, guarded by a `waiting-<main pid>` marker (test-slots-setup.ts).
// Clearing it at start and end keeps markers from piling up and keeps a
// leftover from an earlier run with a reused pid from silencing this run.
export default function setup() {
  if (slotBudget(process.env, 1) === 0) return;
  const dir = slotDirectory(process.env);
  clearWaitNotice(dir, process.pid);
  return () => clearWaitNotice(dir, process.pid);
}
