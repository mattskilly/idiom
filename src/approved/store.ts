import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { IdiomError } from "../errors.js";
import {
  type ApprovedControl,
  type ApprovedFile,
  type ApprovedLookTarget,
  approvedFileSchema,
  effectiveGroup,
} from "./schema.js";

/** `<project>/.idiom/approved`: committed approved looks and their crops. */
export function approvedDirectory(stateDirectory: string): string {
  return resolve(stateDirectory, ".idiom", "approved");
}

const flowPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function approvedFilePath(directory: string, flow: string): string {
  if (!flowPattern.test(flow))
    throw new IdiomError(`invalid approved-look flow: ${flow}`);
  return join(directory, `${flow}.json`);
}

function checkedSegment(segment: string): string {
  if (
    segment === "" ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment.includes("..")
  )
    throw new IdiomError(
      `invalid approved-look segment: ${JSON.stringify(segment)}`,
    );
  return segment;
}

/** Stable id for an approved control: `<state>--<slug>-<hash6>`. */
export function approvalId(state: string, target: string): string {
  const slug =
    target
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "control";
  const hash = createHash("sha1").update(target).digest("hex").slice(0, 6);
  return checkedSegment(
    `${state.replace(/[^A-Za-z0-9._-]+/g, "-")}--${slug}-${hash}`,
  );
}

/** Store-relative crop path for one viewport and scheme of an approved control. */
export function approvedCropPath(
  flow: string,
  id: string,
  viewport: string,
  colorScheme: string,
): string {
  approvedFilePath("", flow);
  return `${flow}/${[id, viewport, colorScheme].map(checkedSegment).join("--")}.png`;
}

async function readApprovedFile(path: string): Promise<ApprovedFile> {
  try {
    return approvedFileSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    throw new IdiomError(
      `cannot read approved looks ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Every flow's approved looks; none when the directory does not exist. */
export async function readApprovedLooks(
  stateDirectory: string,
): Promise<ApprovedFile[]> {
  const directory = approvedDirectory(stateDirectory);
  let names: string[];
  try {
    names = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: ApprovedFile[] = [];
  for (const name of names)
    files.push(await readApprovedFile(join(directory, name)));
  return files;
}

/** The approved controls for one flow state. */
export function approvedControlsFor(
  files: readonly ApprovedFile[],
  flow: string,
  state: string,
): ApprovedControl[] {
  return files
    .filter((file) => file.flow === flow)
    .flatMap((file) => file.controls.filter((c) => c.state === state));
}

/**
 * The targets capture must measure for one flow state, in store order, each
 * with the group it answers to at `tuple` (the look's own group, else the
 * legacy control-level one; none when the look has neither). Without a
 * tuple, the first look's group.
 */
export function approvedTargetsFor(
  files: readonly ApprovedFile[],
  flow: string,
  state: string,
  tuple?: { viewport: string; colorScheme: string },
): ApprovedLookTarget[] {
  const targets = new Map<string, ApprovedLookTarget>();
  for (const control of approvedControlsFor(files, flow, state)) {
    if (targets.has(control.target)) continue;
    const look = tuple
      ? control.looks.find(
          (entry) =>
            entry.viewport === tuple.viewport &&
            entry.colorScheme === tuple.colorScheme,
        )
      : control.looks[0];
    const group = look ? effectiveGroup(control, look) : control.group;
    targets.set(
      control.target,
      group
        ? {
            target: control.target,
            group: { selector: group.selector, attributes: group.attributes },
          }
        : { target: control.target },
    );
  }
  return [...targets.values()];
}

async function writeAtomic(path: string, file: ApprovedFile): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`, {
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function loadFlow(
  stateDirectory: string,
  flow: string,
): Promise<{ path: string; file: ApprovedFile }> {
  const path = approvedFilePath(approvedDirectory(stateDirectory), flow);
  try {
    await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { path, file: { version: 1, flow, controls: [] } };
    throw error;
  }
  const file = await readApprovedFile(path);
  if (file.flow !== flow)
    throw new IdiomError(
      `approved looks ${path} names flow ${JSON.stringify(file.flow)}, not ${JSON.stringify(flow)}`,
    );
  return { path, file };
}

const order = (left: ApprovedControl, right: ApprovedControl) =>
  left.state.localeCompare(right.state) ||
  left.target.localeCompare(right.target);

async function removeCrops(
  stateDirectory: string,
  crops: readonly string[],
): Promise<void> {
  const directory = approvedDirectory(stateDirectory);
  for (const crop of crops) await rm(join(directory, crop), { force: true });
}

/**
 * A fresh staging directory inside the store, so committing a staged crop
 * is a rename that never crosses filesystems. Never read as an approval.
 */
export function approvedStagingDirectory(stateDirectory: string): string {
  return join(approvedDirectory(stateDirectory), `.staging-${randomUUID()}`);
}

/** One flow's approvals; fails on an unreadable or mismatched store file. */
export async function readFlowApprovals(
  stateDirectory: string,
  flow: string,
): Promise<ApprovedFile> {
  return (await loadFlow(stateDirectory, flow)).file;
}

const exists = async (path: string) =>
  stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );

/**
 * Add or replace the approval for `control.state` and `control.target`,
 * moving each look's crop from `stagedDirectory/<crop>` into the store and
 * writing the fingerprints with them. On any failure every moved crop is put
 * back, so the previous approval stays byte-for-byte as it was. Crops the
 * replaced approval held and the new one does not are deleted.
 *
 * `hooks.afterCrop` is a test seam: it runs after each crop is placed.
 */
export async function commitApproval(
  stateDirectory: string,
  flow: string,
  control: ApprovedControl,
  stagedDirectory: string,
  hooks: { afterCrop?: (index: number) => void | Promise<void> } = {},
): Promise<{ file: string; replaced: boolean }> {
  const stored = await commitApprovals(
    stateDirectory,
    flow,
    [control],
    stagedDirectory,
    hooks,
  );
  return { file: stored.file, replaced: stored.replaced > 0 };
}

/**
 * `commitApproval` for a batch: one store write, every crop moved, and on
 * any failure every placed crop put back so the store is byte-for-byte as it
 * was. `hooks.afterCrop` counts crops across the whole batch.
 *
 * With `removeAll`, earlier `idiom approve --all` approvals in that state
 * whose target is listed and that the batch does not hold are removed with
 * their crops and returned in `removed`. The caller decides which are gone;
 * the store never infers it from what the batch holds. Single approvals are
 * never removed, and one the batch re-approves stays single.
 */
export async function commitApprovals(
  stateDirectory: string,
  flow: string,
  incoming: readonly ApprovedControl[],
  stagedDirectory: string,
  hooks: { afterCrop?: (index: number) => void | Promise<void> } = {},
  options: {
    removeAll?: { state: string; targets: readonly string[] } | undefined;
  } = {},
): Promise<{ file: string; replaced: number; removed: ApprovedControl[] }> {
  const { path, file } = await loadFlow(stateDirectory, flow);
  const key = (control: ApprovedControl) =>
    JSON.stringify([control.state, control.target]);
  const keys = new Set(incoming.map(key));
  const previous = file.controls.filter((entry) => keys.has(key(entry)));
  const single = new Set(
    previous.filter((entry) => entry.source === undefined).map(key),
  );
  const { removeAll } = options;
  const removing = new Set(removeAll?.targets);
  const removed =
    removeAll === undefined
      ? []
      : file.controls.filter(
          (entry) =>
            entry.state === removeAll.state &&
            entry.source === "all" &&
            removing.has(entry.target) &&
            !keys.has(key(entry)),
        );
  const dropped = new Set(removed);
  const controls = [
    ...file.controls.filter(
      (entry) => !keys.has(key(entry)) && !dropped.has(entry),
    ),
    ...incoming.map((control) => {
      if (!single.has(key(control)) || control.source === undefined)
        return control;
      const { source: _source, ...rest } = control;
      return rest;
    }),
  ];
  controls.sort(order);
  const next = approvedFileSchema.parse({ ...file, controls });
  const directory = approvedDirectory(stateDirectory);
  const crops = [
    ...new Set(
      incoming.flatMap((control) => control.looks.map((look) => look.crop)),
    ),
  ];
  for (const crop of crops)
    await mkdir(dirname(join(directory, crop)), { recursive: true });
  const placed: Array<{ target: string; backup: string | undefined }> = [];
  try {
    for (const [cropIndex, crop] of crops.entries()) {
      const target = join(directory, crop);
      const backup = (await exists(target))
        ? `${target}.${randomUUID()}.bak`
        : undefined;
      if (backup) await rename(target, backup);
      placed.push({ target, backup });
      await rename(join(stagedDirectory, crop), target);
      await hooks.afterCrop?.(cropIndex);
    }
    await writeAtomic(path, next);
  } catch (error) {
    for (const { target, backup } of placed.reverse()) {
      await rm(target, { force: true });
      if (backup) await rename(backup, target);
    }
    throw error;
  }
  for (const { backup } of placed)
    if (backup) await rm(backup, { force: true });
  const kept = new Set(crops);
  await removeCrops(
    stateDirectory,
    [...previous, ...removed]
      .flatMap((control) => control.looks.map((look) => look.crop))
      .filter((crop) => !kept.has(crop)),
  );
  return { file: path, replaced: previous.length, removed };
}

/** Delete every approval in one state and their crops. */
export async function removeStateApprovals(
  stateDirectory: string,
  flow: string,
  state: string,
): Promise<{ file: string; removed: number }> {
  const { path, file } = await loadFlow(stateDirectory, flow);
  const removed = file.controls.filter((control) => control.state === state);
  if (!removed.length) return { file: path, removed: 0 };
  const controls = file.controls.filter((control) => control.state !== state);
  if (controls.length) await writeAtomic(path, { ...file, controls });
  else await rm(path, { force: true });
  await removeCrops(
    stateDirectory,
    removed.flatMap((control) => control.looks.map((look) => look.crop)),
  );
  return { file: path, removed: removed.length };
}

/** Delete one approval and its crops; false when there was none. */
export async function removeApproval(
  stateDirectory: string,
  flow: string,
  state: string,
  target: string,
): Promise<{ file: string; removed: boolean }> {
  const { path, file } = await loadFlow(stateDirectory, flow);
  const entry = file.controls.find(
    (control) => control.state === state && control.target === target,
  );
  if (!entry) return { file: path, removed: false };
  const controls = file.controls.filter((control) => control !== entry);
  if (controls.length) await writeAtomic(path, { ...file, controls });
  else await rm(path, { force: true });
  await removeCrops(
    stateDirectory,
    entry.looks.map((look) => look.crop),
  );
  return { file: path, removed: true };
}

/** Every approval, optionally for one flow. */
export async function listApprovals(
  stateDirectory: string,
  flow?: string,
): Promise<Array<{ flow: string; control: ApprovedControl }>> {
  if (flow !== undefined) approvedFilePath("", flow);
  return (await readApprovedLooks(stateDirectory))
    .filter((file) => flow === undefined || file.flow === flow)
    .flatMap((file) =>
      file.controls.map((control) => ({ flow: file.flow, control })),
    );
}
