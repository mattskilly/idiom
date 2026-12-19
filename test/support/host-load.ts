import os from "node:os";

type CpuTimes = Pick<os.CpuInfo, "times">;

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Cores idle right now: two CPU-time samples `sampleMs` apart. macOS load
 * average counts waiting threads and read 8 to 11 while under 4 cores were
 * busy, so it would starve a second suite; idle time measures what is free.
 */
export function freeCores(
  sampleMs = 300,
  cpus: () => CpuTimes[] = os.cpus,
  wait: (ms: number) => void = sleep,
): number {
  const before = cpus();
  wait(sampleMs);
  const after = cpus();
  const cores = before.length;
  let idle = 0;
  let total = 0;
  for (let i = 0; i < cores; i++) {
    const start = before[i]?.times;
    const end = after[i]?.times;
    if (!start || !end) continue;
    idle += end.idle - start.idle;
    total +=
      end.user +
      end.nice +
      end.sys +
      end.idle +
      end.irq -
      (start.user + start.nice + start.sys + start.idle + start.irq);
  }
  if (!cores || total <= 0) return cores || os.availableParallelism();
  return Math.round(((cores * idle) / total) * 10) / 10;
}
