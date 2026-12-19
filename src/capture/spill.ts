import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { linkRecording, recordingKey } from "../checks/temporal-evidence.js";
import type {
  ActionTimelineArtifact,
  ObservationArtifact,
} from "../checks/types.js";
import { TEXT_SETTING_SCREENSHOT } from "./text-settings.js";
import type {
  ParkedResult,
  PendingScreenshot,
  RetainedResult,
  TextSettingScreenshot,
  TupleResult,
} from "./types.js";
import { pendingShotFile } from "./web-steps.js";

/**
 * A tuple payload parked on disk: the file holds the exact bytes the artifact
 * writer would write (`screenshot.png`, `dom.html`, `axe.json`).
 */
export type Spilled = { spilled: string; bytes: number };

/**
 * Parked evidence carries each object's non-enumerable recording key (see
 * `linkRecording`) under this property; no schema field can be named so.
 */
const RECORDING = "\u0000idiom:recording";

/** Evidence as compact JSON that keeps every object's recording key. */
function evidenceJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry))
      return entry;
    const recording = recordingKey(entry);
    return recording === undefined
      ? entry
      : { ...entry, [RECORDING]: recording };
  });
}

function parseEvidence(text: string): unknown {
  return JSON.parse(text, (_key, entry: unknown) => {
    if (
      entry === null ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      !Object.hasOwn(entry, RECORDING)
    )
      return entry;
    const { [RECORDING]: recording, ...rest } = entry as Record<
      string,
      unknown
    >;
    return linkRecording(
      rest,
      typeof recording === "string" ? recording : undefined,
    );
  });
}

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
    const directory = this.#directory(key);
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
    for (const shot of result.pendingScreenshots ?? []) {
      if (isSpilled(shot.screenshot)) continue;
      pending.push([
        pendingShotFile(shot),
        shot.screenshot,
        (handle) => {
          shot.screenshot = handle;
        },
      ]);
    }
    if (result.ok)
      for (const shot of result.textSettingScreenshots ?? []) {
        if (isSpilled(shot.screenshot)) continue;
        pending.push([
          TEXT_SETTING_SCREENSHOT[shot.setting],
          shot.screenshot,
          (handle) => {
            shot.screenshot = handle;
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

  /**
   * Park `result`'s observations and timelines, replacing each field on the
   * object with a handle. Unlike `park`, a later call overwrites the files:
   * between passes the evidence is loaded, changed and parked again.
   * Loading returns evidence that serializes to the same JSON, with every
   * recording key intact.
   */
  async parkEvidence(key: string, result: ParkedResult): Promise<void> {
    if (this.#disposed) return;
    const pending: Array<[string, unknown, (handle: Spilled) => void]> = [];
    const observations = result.observations;
    if (observations !== undefined && !isSpilled(observations))
      pending.push([
        "observations.json",
        observations,
        (handle) => {
          result.observations = handle;
        },
      ]);
    const timelines = result.timelines;
    if (timelines !== undefined && !isSpilled(timelines))
      pending.push([
        "timelines.json",
        timelines,
        (handle) => {
          result.timelines = handle;
        },
      ]);
    if (pending.length === 0) return;
    const directory = this.#directory(key);
    await mkdir(directory, { recursive: true });
    for (const [name, value, assign] of pending) {
      const path = join(directory, name);
      const text = evidenceJson(value);
      await writeFile(path, text);
      assign({ spilled: path, bytes: Buffer.byteLength(text) });
    }
  }

  /** `result`'s observations and timelines, read back when parked. */
  async loadEvidence(result: ParkedResult): Promise<{
    observations?: ObservationArtifact | undefined;
    timelines?: ActionTimelineArtifact | undefined;
  }> {
    const read = async (value: unknown) =>
      isSpilled(value)
        ? parseEvidence(await readFile(value.spilled, "utf8"))
        : value;
    return {
      observations: (await read(result.observations)) as
        | ObservationArtifact
        | undefined,
      timelines: (await read(result.timelines)) as
        | ActionTimelineArtifact
        | undefined,
    };
  }

  /** A copy of `result` with its observations and timelines in memory. */
  async loadResult(result: ParkedResult): Promise<RetainedResult> {
    const { observations, timelines } = await this.loadEvidence(result);
    const loaded = { ...result } as RetainedResult;
    if (observations !== undefined) loaded.observations = observations;
    if (timelines !== undefined) loaded.timelines = timelines;
    return loaded;
  }

  #directory(key: string): string {
    return join(this.#root, createHash("sha1").update(key).digest("hex"));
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

/**
 * Hand a tuple result across processes: a Playwright worker captures a state
 * its test reached and `idiom check` reads it back. Payloads go in the files
 * the artifact writer names; the rest, recording keys intact, in
 * `result.json`. Filmstrips hold a live capture and never cross.
 */
export async function writeTupleHandoff(
  result: TupleResult,
  directory: string,
): Promise<void> {
  await mkdir(directory, { recursive: true });
  const {
    screenshot,
    pendingScreenshots,
    dom,
    axe,
    filmstrips: _filmstrips,
    ...rest
  } = result as TupleResult & { filmstrips?: unknown };
  const { textSettingScreenshots, ...restOwn } = rest as typeof rest & {
    textSettingScreenshots?: TextSettingScreenshot[] | undefined;
  };
  if (screenshot !== undefined)
    await writeFile(join(directory, "screenshot.png"), screenshot);
  // Bytes go in their own files; result.json names only the steps.
  for (const shot of pendingScreenshots ?? [])
    await writeFile(join(directory, pendingShotFile(shot)), shot.screenshot);
  for (const shot of textSettingScreenshots ?? [])
    await writeFile(
      join(directory, TEXT_SETTING_SCREENSHOT[shot.setting]),
      shot.screenshot,
    );
  if (dom !== undefined) await writeFile(join(directory, "dom.html"), dom);
  if (axe !== undefined)
    await writeFile(join(directory, "axe.json"), axeJson(axe));
  await writeFile(
    join(directory, "result.json"),
    evidenceJson({
      ...restOwn,
      ...(pendingScreenshots === undefined
        ? {}
        : {
            // Pending steps only, so an older reader never takes a rest
            // shot for a pending one.
            [PENDING_SCREENSHOT_STEPS]: pendingScreenshots
              .filter((shot) => shot.kind !== "rest")
              .map((shot) => shot.stepIndex),
            [PENDING_REST_SCREENSHOT_STEPS]: pendingScreenshots
              .filter((shot) => shot.kind === "rest")
              .map((shot) => shot.stepIndex),
          }),
      ...(textSettingScreenshots === undefined
        ? {}
        : {
            [TEXT_SETTING_SCREENSHOTS]: textSettingScreenshots.map(
              (shot) => shot.setting,
            ),
          }),
    }),
  );
}

/** `result.json`'s list of the pending screenshots written beside it. */
const PENDING_SCREENSHOT_STEPS = "pendingScreenshotSteps";
/** `result.json`'s list of the rest screenshots written beside it. */
const PENDING_REST_SCREENSHOT_STEPS = "pendingRestScreenshotSteps";
/** `result.json`'s list of the text-setting screenshots written beside it. */
const TEXT_SETTING_SCREENSHOTS = "textSettingScreenshotSettings";

/** The result `writeTupleHandoff` wrote to `directory`. */
export async function readTupleHandoff(
  directory: string,
): Promise<TupleResult> {
  const result = parseEvidence(
    await readFile(join(directory, "result.json"), "utf8"),
  ) as Record<string, unknown>;
  const optional = async <T>(
    name: string,
    read: (path: string) => Promise<T>,
  ) =>
    read(join(directory, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
  const screenshot = await optional("screenshot.png", (path) => readFile(path));
  const dom = await optional("dom.html", (path) => readFile(path, "utf8"));
  const axe = await optional("axe.json", async (path) =>
    JSON.parse(await readFile(path, "utf8")),
  );
  if (screenshot !== undefined) result.screenshot = screenshot;
  const steps = result[PENDING_SCREENSHOT_STEPS];
  const restSteps = result[PENDING_REST_SCREENSHOT_STEPS];
  delete result[PENDING_SCREENSHOT_STEPS];
  delete result[PENDING_REST_SCREENSHOT_STEPS];
  if (Array.isArray(steps)) {
    const shots: PendingScreenshot[] = [];
    const listed: Array<{ stepIndex: unknown; kind?: "rest" }> = [
      ...steps.map((stepIndex: unknown) => ({ stepIndex })),
      ...(Array.isArray(restSteps) ? restSteps : []).map(
        (stepIndex: unknown) => ({ stepIndex, kind: "rest" as const }),
      ),
    ];
    for (const { stepIndex, kind } of listed) {
      if (typeof stepIndex !== "number") continue;
      const shot = kind === undefined ? { stepIndex } : { stepIndex, kind };
      const bytes = await optional(pendingShotFile(shot), (path) =>
        readFile(path),
      );
      if (bytes !== undefined) shots.push({ ...shot, screenshot: bytes });
    }
    result.pendingScreenshots = shots;
  }
  const settings = result[TEXT_SETTING_SCREENSHOTS];
  delete result[TEXT_SETTING_SCREENSHOTS];
  if (Array.isArray(settings)) {
    const shots: TextSettingScreenshot[] = [];
    for (const setting of settings as unknown[]) {
      if (setting !== "spacing" && setting !== "resize") continue;
      const bytes = await optional(TEXT_SETTING_SCREENSHOT[setting], (path) =>
        readFile(path),
      );
      if (bytes !== undefined) shots.push({ setting, screenshot: bytes });
    }
    result.textSettingScreenshots = shots;
  }
  if (dom !== undefined) result.dom = dom;
  if (axe !== undefined) result.axe = axe;
  return result as TupleResult;
}
