import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { parseFindingBlocks } from "../verify/spec.js";

const FINDING_NAME_TOKEN = /\bfinding-[1-9]\d*\b/g;

/**
 * Rewrite tickets whose `idiom:finding` blocks name findings by the name a
 * kept build run renamed them from. Each ticket is rewritten in one pass (so
 * swapped names never chain) and only when every block it is renamed for is
 * present before and carries the new name after; otherwise it is left as it
 * is. Never throws.
 */
export async function rewriteTicketNames(
  renames: ReadonlyArray<{
    path: string;
    from: string;
    to: string;
    fingerprint: string;
  }>,
): Promise<void> {
  const byPath = new Map<string, typeof renames>();
  for (const item of renames)
    byPath.set(item.path, [...(byPath.get(item.path) ?? []), item]);
  for (const [path, items] of byPath) {
    const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
    try {
      const before = await readFile(path, "utf8");
      const carries = (text: string, id: string, fingerprint: string) =>
        parseFindingBlocks(text).some(
          (finding) => finding.id === id && finding.fingerprint === fingerprint,
        );
      if (!items.every((item) => carries(before, item.from, item.fingerprint)))
        continue;
      const map = new Map(items.map((item) => [item.from, item.to]));
      const after = before.replace(
        FINDING_NAME_TOKEN,
        (name) => map.get(name) ?? name,
      );
      if (!items.every((item) => carries(after, item.to, item.fingerprint)))
        continue;
      await writeFile(temporary, after, "utf8");
      await rename(temporary, path);
    } catch {
      // The load-time mapping still holds for a ticket left as it is.
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }
}
