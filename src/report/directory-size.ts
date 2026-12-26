import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

/** Bytes in one GB, as `buildRuns.maxGB` and doctor's disk step count it. */
export const GB = 1024 ** 3;

export function formatGB(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`;
}

/**
 * Disk space a directory's files take, as `du` counts it (allocated blocks;
 * the file size where the platform reports none). Never follows symlinks and
 * never throws: an entry that cannot be read counts 0.
 */
export async function directoryBytes(path: string): Promise<number> {
  let entries: Dirent<string>[];
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) {
      total += await directoryBytes(child);
      continue;
    }
    total += await lstat(child).then(
      (info) => (info.blocks > 0 ? info.blocks * 512 : info.size),
      () => 0,
    );
  }
  return total;
}
