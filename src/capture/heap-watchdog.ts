import { getHeapStatistics } from "node:v8";
import type { StateBudgets } from "./state-budget.js";

export type HeapReader = () => { used: number; limit: number };

const readHeap: HeapReader = () => {
  const heap = getHeapStatistics();
  return { used: heap.used_heap_size, limit: heap.heap_size_limit };
};

const timers = {
  set(callback: () => void) {
    const timer = setInterval(callback, 250);
    timer.unref();
    return timer;
  },
  clear(handle: unknown) {
    clearInterval(handle as ReturnType<typeof setInterval>);
  },
};

/** Cooperative and best effort: this cannot preempt synchronous allocation. */
export function heapWatchdog(
  budgets: StateBudgets,
  reader: HeapReader = readHeap,
  scheduler: {
    set(callback: () => void): unknown;
    clear(handle: unknown): void;
  } = timers,
): { dispose(): void } {
  let disposed = false;
  const timer = scheduler.set(() => {
    if (disposed) return;
    try {
      const { used, limit } = reader();
      if (
        !Number.isFinite(used) ||
        !Number.isFinite(limit) ||
        used < 0 ||
        limit <= 0
      )
        return;
      if (used > limit * 0.85) budgets.expireLongest(used, limit, 0.85);
    } catch {
      // Reader failures must never end a capture.
    }
  });
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      scheduler.clear(timer);
    },
  };
}
