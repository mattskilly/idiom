/**
 * Before trees for a11y-tree-change. A baseline or base-cache record keeps
 * only a content hash per tuple; the tree itself is retained in the Git
 * common state directory (like repeated-container evidence), so committed
 * baselines stay small.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { a11yTreeSchema } from "../checks/artifact-schema.js";
import type {
  A11yTreeBase,
  A11yTreeObservation,
  CheckTuple,
} from "../checks/types.js";
import { commonStateDirectory } from "./base-cache.js";
import { tupleCoordinate, tupleCoordinateKey } from "./coordinate.js";
import type { BaselineRecord } from "./schema.js";

const directory = "a11y-trees";

/** Before trees by tuple coordinate key, or why the run has none. */
export type A11yTreeBaseInput =
  | { trees: ReadonlyMap<string, A11yTreeBase> }
  | { reason: string };

export async function retainA11yTree(
  projectDirectory: string,
  tree: A11yTreeObservation,
): Promise<string> {
  const bytes = JSON.stringify(a11yTreeSchema.parse(tree));
  const hash = createHash("sha256").update(bytes).digest("hex");
  const root = await commonStateDirectory(projectDirectory, directory);
  await mkdir(root, { recursive: true });
  const temp = join(root, `.${hash}-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes);
    await rename(temp, join(root, `${hash}.json`));
  } finally {
    await rm(temp, { force: true });
  }
  return hash;
}

/** The retained tree for `hash`; undefined on any failure. */
export async function readA11yTree(
  projectDirectory: string,
  hash: string,
): Promise<A11yTreeObservation | undefined> {
  if (!/^[a-f0-9]{64}$/.test(hash)) return undefined;
  try {
    const bytes = await readFile(
      join(
        await commonStateDirectory(projectDirectory, directory),
        `${hash}.json`,
      ),
      "utf8",
    );
    if (createHash("sha256").update(bytes).digest("hex") !== hash)
      return undefined;
    const parsed = a11yTreeSchema.safeParse(JSON.parse(bytes));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Each record tuple's retained tree, or why it has none. */
export async function a11yTreeBaseFromRecord(
  projectDirectory: string,
  record: Pick<BaselineRecord, "tuples">,
): Promise<A11yTreeBaseInput> {
  const trees = new Map<string, A11yTreeBase>();
  for (const tuple of record.tuples) {
    const key = tupleCoordinateKey(tuple);
    if (tuple.a11yTree === undefined) {
      trees.set(key, {
        reason:
          "the baseline was recorded without an accessibility tree (an older Idiom or checks.a11yTree off); re-record it",
      });
      continue;
    }
    const tree = await readA11yTree(projectDirectory, tuple.a11yTree);
    trees.set(
      key,
      tree === undefined
        ? {
            reason:
              "the baseline's accessibility tree is not on this machine (it is kept in the Git common directory); re-record the baseline here",
          }
        : { tree },
    );
  }
  return { trees };
}

/** A stored run's trees (`check --baseline <run>`). */
export function a11yTreeBaseFromRun(
  tuples: readonly CheckTuple[],
): A11yTreeBaseInput {
  const trees = new Map<string, A11yTreeBase>();
  for (const tuple of tuples) {
    if (tuple.failure !== undefined) continue;
    const tree =
      tuple.observations?.version === 2
        ? tuple.observations.a11yTree
        : undefined;
    trees.set(
      tupleCoordinateKey(tupleCoordinate(tuple)),
      tree === undefined
        ? {
            reason:
              "the compared run has no accessibility tree for this state (recapture it)",
          }
        : { tree },
    );
  }
  return { trees };
}

/** Set each tuple's `a11yTreeBase` from `input`. */
export function attachA11yTreeBase(
  tuples: CheckTuple[],
  input: A11yTreeBaseInput,
): void {
  for (const tuple of tuples) {
    if ("reason" in input) {
      tuple.a11yTreeBase = { reason: input.reason };
      continue;
    }
    tuple.a11yTreeBase = input.trees.get(
      tupleCoordinateKey(tupleCoordinate(tuple)),
    ) ?? { reason: "the baseline has no record of this state" };
  }
}
