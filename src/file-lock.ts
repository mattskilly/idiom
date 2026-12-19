import { mkdir, open, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Run `work` while holding `lockPath`, an exclusive lockfile created with
 * `open(…, "wx")`. A lock older than `staleMs` is taken over; after `waitMs`
 * the wait gives up with `<label> is locked (<lockPath>)`.
 */
export async function withFileLock<T>(
  lockPath: string,
  work: () => Promise<T>,
  options: { label: string; waitMs?: number; staleMs?: number },
): Promise<T> {
  const waitMs = options.waitMs ?? 5_000;
  const staleMs = options.staleMs ?? 30_000;
  await mkdir(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + waitMs;
  while (true) {
    try {
      const handle = await open(lockPath, "wx");
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const age = await stat(lockPath).then(
        (info) => Date.now() - info.mtimeMs,
        () => 0,
      );
      if (age > staleMs) {
        await rm(lockPath, { force: true });
        continue;
      }
      if (Date.now() > deadline)
        throw new Error(`${options.label} is locked (${lockPath})`);
      await new Promise((done) => setTimeout(done, 25 + Math.random() * 25));
    }
  }
  try {
    return await work();
  } finally {
    await rm(lockPath, { force: true });
  }
}
