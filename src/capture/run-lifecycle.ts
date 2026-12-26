import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { IdiomError } from "../errors.js";
import { captureTupleKey } from "./resolve.js";
import {
  inProgressSentence,
  partialReport,
  type RunPhase,
} from "./run-progress.js";
import {
  loadRunRecord,
  type RunRecord,
  runRecordSchema,
} from "./run-record.js";
import { inspectProcess } from "./server-registry.js";

export type DiagnosticSink = (message: string) => void;
const stderr: DiagnosticSink = (message) =>
  process.stderr.write(`${message}\n`);
export type RunOwner = NonNullable<RunRecord["owner"]>;
export async function currentRunOwner(): Promise<RunOwner> {
  const identity = await inspectProcess(process.pid);
  return { pid: process.pid, ...(identity ? { start: identity.start } : {}) };
}
export async function atomicJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Install referenced bytes before manifests. The run's status remains the read barrier. */
export async function installArtifactTree(
  source: string,
  destination: string,
): Promise<void> {
  const files: string[] = [];
  const walk = async (root: string): Promise<void> => {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && relative(source, path) !== "run.json")
        files.push(path);
    }
  };
  await walk(source);
  files.sort(
    (a, b) =>
      Number(a.endsWith(".json")) - Number(b.endsWith(".json")) ||
      a.localeCompare(b),
  );
  for (const file of files) {
    const target = join(destination, relative(source, file));
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await copyFile(file, temporary);
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

/** Beside run.json while a run is unfinished; completion removes it. */
export const PARTIAL_REPORT = "partial-report.json";
type Coordinate = RunRecord["selected"][number];
const bare = (tuple: Coordinate): Coordinate => ({
  state: tuple.state,
  viewport: tuple.viewport,
  colorScheme: tuple.colorScheme,
});

/** Serializes filesystem commits; sealing never waits for abandoned browser work. */
export class RunLifecycle {
  private pending: Promise<unknown> = Promise.resolve();
  private sealed = false;
  constructor(
    readonly directory: string,
    private record: RunRecord,
  ) {
    this.record.inProgress ??= [];
    this.record.owedTuples ??= [];
  }
  /** Whether this run is sealed `interrupted` on disk. */
  get interrupted(): boolean {
    return this.record.status === "interrupted";
  }
  get completedCount(): number {
    return this.record.completedTuples?.length ?? 0;
  }
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.pending.then(work);
    this.pending = next.catch(() => undefined);
    return next;
  }
  /**
   * Persist the record, then the partial list derived from it. A death that
   * runs no handler (a heap abort) leaves both current to the last write.
   */
  private async write(): Promise<void> {
    await atomicJson(
      join(this.directory, "run.json"),
      runRecordSchema.parse(this.record),
    );
    await atomicJson(
      join(this.directory, PARTIAL_REPORT),
      partialReport(this.record),
    );
  }
  /** A tuple's pass starts: the record names it until a later write after `end`. */
  begin(coordinate: Coordinate, phase: RunPhase): Promise<void> {
    if (this.sealed) return Promise.resolve();
    const key = captureTupleKey(coordinate);
    const startedAt = new Date().toISOString();
    return this.enqueue(async () => {
      if (this.sealed) return;
      const running = (this.record.inProgress ?? []).filter(
        (tuple) => captureTupleKey(tuple) !== key,
      );
      running.push({ ...bare(coordinate), phase, startedAt });
      const order = new Map(
        this.record.selected.map((tuple, index) => [
          captureTupleKey(tuple),
          index,
        ]),
      );
      this.record.inProgress = running.sort(
        (a, b) =>
          (order.get(captureTupleKey(a)) ?? 0) -
          (order.get(captureTupleKey(b)) ?? 0),
      );
      this.record.updatedAt = startedAt;
      await this.write();
    });
  }
  /** The pass ended normally; the next write persists the removal. */
  end(coordinate: Coordinate): void {
    if (this.sealed) return;
    const key = captureTupleKey(coordinate);
    this.record.inProgress = (this.record.inProgress ?? []).filter(
      (tuple) => captureTupleKey(tuple) !== key,
    );
  }
  checkpoint(
    coordinate: RunRecord["selected"][number],
    /** A function is read after `commit`, so it can carry steps the commit measured. */
    timing:
      | RunRecord["timings"]["tuples"][number]
      | undefined
      | (() => RunRecord["timings"]["tuples"][number] | undefined),
    commit: () => Promise<void>,
    options: {
      final?: boolean;
      /** Work this tuple still owes after this checkpoint. */
      owed?: "probe" | "retry" | "design";
    } = {},
  ): Promise<void> {
    if (this.sealed) return Promise.resolve();
    return this.enqueue(async () => {
      await commit();
      const settled = typeof timing === "function" ? timing() : timing;
      const key = captureTupleKey(coordinate);
      const inSelectedOrder = (tuples: RunRecord["selected"] | undefined) => {
        const keys = new Set(tuples?.map(captureTupleKey));
        keys.add(key);
        return this.record.selected.filter((tuple) =>
          keys.has(captureTupleKey(tuple)),
        );
      };
      this.record.completedTuples = inSelectedOrder(
        this.record.completedTuples,
      );
      // Only a tuple's last checkpoint holds its final evidence.
      if (options.final === true)
        this.record.finalTuples = inSelectedOrder(this.record.finalTuples);
      const owed = options.final === true ? undefined : options.owed;
      this.record.owedTuples = [
        ...(this.record.owedTuples ?? []).filter(
          (tuple) => captureTupleKey(tuple) !== key,
        ),
        ...(owed === undefined ? [] : [{ ...bare(coordinate), work: owed }]),
      ];
      if (settled)
        this.record.timings.tuples = this.record.timings.tuples.map((tuple) =>
          captureTupleKey(tuple) === key ? settled : tuple,
        );
      this.record.updatedAt = new Date().toISOString();
      await this.write();
    });
  }
  complete(
    record: RunRecord,
    install: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<RunRecord> {
    if (this.sealed)
      return Promise.reject(
        new IdiomError("capture is interrupted; evidence is unverified"),
      );
    return this.enqueue(async () => {
      signal?.throwIfAborted();
      if (this.sealed)
        throw new IdiomError("capture is interrupted; evidence is unverified");
      await install();
      signal?.throwIfAborted();
      if (this.sealed)
        throw new IdiomError("capture is interrupted; evidence is unverified");
      const endedAt = new Date().toISOString();
      const complete = runRecordSchema.parse({
        ...record,
        runId: this.record.runId,
        owner: this.record.owner,
        startedAt: this.record.startedAt,
        updatedAt: endedAt,
        endedAt,
        status: "complete",
        completedTuples: record.selected,
        finalTuples: record.selected,
      });
      await atomicJson(join(this.directory, "run.json"), complete);
      this.record = complete;
      this.sealed = true;
      await rm(join(this.directory, PARTIAL_REPORT), { force: true });
      return complete;
    });
  }
  /**
   * A run-root summary readers need beside the tuples, written as soon as it
   * is known so an interrupted run keeps it. Completion installs the final
   * version over it.
   */
  writeRunFile(
    name: "combinations.json" | "build.json",
    value: unknown,
  ): Promise<void> {
    if (this.sealed) return Promise.resolve();
    return this.enqueue(async () => {
      if (this.sealed) return;
      await atomicJson(join(this.directory, name), value);
    });
  }
  interrupt(
    interruption: NonNullable<RunRecord["interruption"]>,
    diagnostic: DiagnosticSink = stderr,
  ): Promise<void> {
    this.sealed = true;
    return this.enqueue(async () => {
      if (this.record.status !== "running") return;
      const endedAt = new Date().toISOString();
      this.record = runRecordSchema.parse({
        ...this.record,
        status: "interrupted",
        updatedAt: endedAt,
        endedAt,
        interruption,
      });
      await this.write();
      if (interruption.reason === "signal")
        diagnostic(
          `Interrupted: run ${this.record.runId} kept ${this.record.completedTuples?.length ?? 0} of ${this.record.selected.length} tuples (unverified).${inProgressSentence(this.record)}`,
        );
    });
  }
}

type RecoveryDependencies = {
  inspect?: typeof inspectProcess;
  exists?: (pid: number) => boolean | undefined;
  diagnostic?: DiagnosticSink;
};
function pidExists(pid: number): boolean | undefined {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH"
      ? false
      : undefined;
  }
}
export async function runOwnerGone(
  owner: RunOwner,
  deps: RecoveryDependencies = {},
): Promise<boolean> {
  const exists = (deps.exists ?? pidExists)(owner.pid);
  if (exists === false) return true;
  if (exists !== true || !owner.start) return false;
  try {
    const identity = await (deps.inspect ?? inspectProcess)(owner.pid);
    return identity !== undefined && identity.start !== owner.start;
  } catch {
    return false;
  }
}
export async function recoverInterruptedRun(
  directory: string,
  deps: RecoveryDependencies = {},
): Promise<void> {
  const record = await loadRunRecord(directory);
  if (
    record?.status !== "running" ||
    !record.owner ||
    !(await runOwnerGone(record.owner, deps))
  )
    return;
  const lock = join(directory, ".recovery-lock");
  const owner = await currentRunOwner();
  try {
    await mkdir(lock);
    await atomicJson(join(lock, "owner.json"), owner);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // Claim reclamation *inside* the current lock generation, then re-read
    // its owner. A contender that reaches a newly acquired lock sees it live.
    const claim = join(lock, "reclaim");
    try {
      await writeFile(claim, "", { flag: "wx" });
    } catch {
      return;
    }
    let stale: string | undefined;
    try {
      const held = JSON.parse(
        await readFile(join(lock, "owner.json"), "utf8"),
      ) as RunOwner;
      if (
        !Number.isInteger(held.pid) ||
        held.pid <= 0 ||
        !(await runOwnerGone(held, deps))
      )
        return;
      stale = `${lock}.${randomUUID()}.stale`;
      await rename(lock, stale);
    } catch {
      return;
    } finally {
      // Never unlink through the original path after renaming a generation.
      if (stale) await rm(stale, { recursive: true, force: true });
      else await rm(claim, { force: true });
    }
    return recoverInterruptedRun(directory, deps);
  }
  try {
    const latest = await loadRunRecord(directory);
    if (
      latest?.status !== "running" ||
      !latest.owner ||
      !(await runOwnerGone(latest.owner, deps))
    )
      return;
    const endedAt = new Date().toISOString();
    const interrupted = runRecordSchema.parse({
      ...latest,
      status: "interrupted",
      updatedAt: endedAt,
      endedAt,
      interruption: { reason: "process-gone" },
    });
    await atomicJson(join(directory, "run.json"), interrupted);
    await atomicJson(
      join(directory, PARTIAL_REPORT),
      partialReport(interrupted),
    ).catch(() => undefined);
    (deps.diagnostic ?? stderr)(
      `Run ${latest.runId ?? basename(directory)} was interrupted (process gone) after ${latest.completedTuples?.length ?? 0} of ${latest.selected.length} tuples.${inProgressSentence(latest)}`,
    );
  } finally {
    await releaseLock(lock);
  }
}
/**
 * Release a held recovery lock by renaming its generation away, then removing
 * it. A plain recursive rm reads the directory, unlinks what it saw and calls
 * rmdir; a contender's `reclaim` claim landing in between fails that rmdir with
 * ENOTEMPTY and left an ownerless lock behind. After the rename a contender's
 * claim fails ENOENT, which is correct: the holder already recovered. Release
 * never turns a recovery into a failure; the record is already committed.
 */
async function releaseLock(lock: string): Promise<void> {
  const released = `${lock}.${randomUUID()}.released`;
  try {
    await rename(lock, released);
  } catch {
    return;
  }
  // A claim already in flight against the renamed inode may still land.
  await rm(released, {
    recursive: true,
    force: true,
    maxRetries: 3,
    retryDelay: 10,
  }).catch(() => undefined);
}
/** The raw lifecycle status, so a record that fails validation still gates readers. */
async function recordedStatus(directory: string): Promise<unknown> {
  try {
    const raw: unknown = JSON.parse(
      await readFile(join(directory, "run.json"), "utf8"),
    );
    return raw !== null && typeof raw === "object" && "status" in raw
      ? raw.status
      : undefined;
  } catch {
    // Absent (legacy or non-capture report) or unparseable: the reader that
    // owns the run reports an invalid record itself.
    return undefined;
  }
}
/**
 * `isCompleteRun` for read-only callers: it judges the recorded status and
 * never seals a run whose process is gone.
 */
export async function isRecordedComplete(directory: string): Promise<boolean> {
  const status = await recordedStatus(directory);
  return status === undefined || status === "complete";
}
/**
 * Legacy runs without a status are complete. A malformed record without a
 * status reaches its reader, which reports it as invalid; any recorded status
 * other than `complete` is never consumed as evidence.
 */
export async function isCompleteRun(directory: string): Promise<boolean> {
  const status = await recordedStatus(directory);
  if (status === "running")
    await recoverInterruptedRun(directory).catch(() => undefined);
  return status === undefined || status === "complete";
}
/**
 * The one consumer of an interrupted run: `check`, reviewing the tuples that
 * finished. It grants the run's directory inside its own async scope; every
 * other reader stays outside the scope and keeps refusing the run.
 */
const salvageScope = new AsyncLocalStorage<{ directory?: string }>();
export function withInterruptedRunScope<T>(work: () => Promise<T>): Promise<T> {
  return salvageScope.run({}, work);
}
/** Grant the current scope one interrupted run; false outside a scope. */
export function grantInterruptedRun(directory: string): boolean {
  const store = salvageScope.getStore();
  if (store === undefined) return false;
  store.directory = resolve(directory);
  return true;
}
export function interruptedRunGranted(directory: string): boolean {
  const granted = salvageScope.getStore()?.directory;
  return granted !== undefined && granted === resolve(directory);
}
export async function assertCompleteRun(directory: string): Promise<void> {
  await recoverInterruptedRun(directory);
  const record = await loadRunRecord(directory);
  if (record?.status === "interrupted" && interruptedRunGranted(directory))
    return;
  if (record?.status && record.status !== "complete")
    throw new IdiomError(
      `Run ${record.runId ?? basename(directory)} is ${record.status}; retained evidence is unverified. Rerun capture for a complete run.`,
    );
}
export async function completeRunNames(root: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const names: string[] = [];
  for (const entry of entries)
    if (
      entry.isDirectory() &&
      !entry.name.startsWith(".") &&
      (await isCompleteRun(join(root, entry.name)))
    )
      names.push(entry.name);
  return names.sort().reverse();
}
