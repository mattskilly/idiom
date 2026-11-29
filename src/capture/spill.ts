import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RetainedResult } from "./types.js";

/**
 * A tuple payload parked on disk: the file holds the exact bytes the artifact
 * writer would write (`screenshot.png`, `dom.html`, `axe.json`).
 */
export type Spilled = { spilled: string; bytes: number };

export function isSpilled(value: unknown): value is Spilled {
  return (
    value !== null &&
    typeof value === "object" &&
    !Buffer.isBuffer(value) &&
    typeof (value as { spilled?: unknown }).spilled === "string" &&
    typeof (value as { bytes?: unknown }).bytes === "number" &&
    Object.keys(value).length === 2
  );
}

/** `axe.json`'s bytes: the JSON the artifact writer has always written. */
export function axeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** A payload's bytes, whether held in memory or parked on disk. */
export async function payloadBytes(
  value: Buffer | string | Spilled,
): Promise<Buffer | string> {
  return isSpilled(value) ? readFile(value.spilled) : value;
}

/** Write an in-memory payload, or copy a parked one, to `path`. */
export async function writePayload(
  path: string,
  value: Buffer | string | Spilled,
): Promise<void> {
  if (isSpilled(value)) await copyFile(value.spilled, path);
  else await writeFile(path, value);
}

/**
 * The run's heavy per-tuple payloads parked on disk. Capture keeps every
 * tuple's result until the run ends (probe rounds, held replays and the final
 * writers revisit them); once a tuple settles its screenshot, DOM and axe
 * results never change again, so they live here instead of on the heap.
 */
export class TupleSpill {
  readonly #root: string;
  #disposed = false;

  constructor(root: string) {
    this.#root = root;
  }

  /**
   * Park `result`'s screenshot, DOM and axe results, replacing each field on
   * the object with a handle. Fields already parked are left alone.
   */
  async park(key: string, result: RetainedResult): Promise<void> {
    if (this.#disposed) return;
    const directory = join(
      this.#root,
      createHash("sha1").update(key).digest("hex"),
    );
    const pending: Array<[string, Buffer | string, (handle: Spilled) => void]> =
      [];
    if (result.screenshot !== undefined && !isSpilled(result.screenshot)) {
      const bytes = result.screenshot;
      pending.push([
        "screenshot.png",
        bytes,
        (handle) => {
          result.screenshot = handle;
        },
      ]);
    }
    if (result.dom !== undefined && !isSpilled(result.dom)) {
      const text = result.dom;
      pending.push([
        "dom.html",
        text,
        (handle) => {
          result.dom = handle;
        },
      ]);
    }
    if (result.axe !== undefined && !isSpilled(result.axe)) {
      const text = axeJson(result.axe);
      pending.push([
        "axe.json",
        text,
        (handle) => {
          result.axe = handle;
        },
      ]);
    }
    if (pending.length === 0) return;
    await mkdir(directory, { recursive: true });
    for (const [name, value, assign] of pending) {
      const path = join(directory, name);
      await writeFile(path, value);
      assign({
        spilled: path,
        bytes:
          typeof value === "string" ? Buffer.byteLength(value) : value.length,
      });
    }
  }

  async read(handle: Spilled): Promise<Buffer> {
    return readFile(handle.spilled);
  }

  /** Remove every parked payload; later parks do nothing. */
  async dispose(): Promise<void> {
    this.#disposed = true;
    await rm(this.#root, { recursive: true, force: true });
  }
}
