/**
 * Records page scripts that look for automation: reads of
 * `navigator.webdriver` (at run time, through a guarded getter) and scripts
 * whose source names the `HeadlessChrome` user-agent token or one of Idiom's
 * injected `__idiom…` globals (a source scan of every loaded script). The
 * same init scripts can mask the markers so the page renders as it does for
 * a person.
 */
import type { Page, Response } from "playwright";
import type {
  AutomationReadObservation,
  GeometryScan,
} from "../checks/types.js";
import { redactUrlSecrets } from "./server-diagnosis.js";

export const AUTOMATION_READ_BINDING = "__idiomAutomationRead";

const MAX_RECORDS = 50;
const MAX_SCRIPT_BYTES = 8 * 1024 * 1024;
const MAX_INLINE_CHARS = 2 * 1024 * 1024;
/** Binding calls per frame: an app that reads webdriver in a loop is counted, not flooded. */
const MAX_READ_CALLS = 200;

export type ScanHit = {
  marker: "headless-user-agent" | "idiom-global";
  line: number;
  column: number;
  name?: string | undefined;
  count: number;
};

/** One read of `navigator.webdriver` the guard reported. */
type WebdriverRead = {
  url: string;
  line?: number | undefined;
  column?: number | undefined;
  inline?: boolean | undefined;
};

/**
 * Init script (serialized, so self-contained): redefine
 * `Navigator.prototype.webdriver` with a getter that reports the calling
 * script's location through the binding and returns `value` when defined
 * (masking), else the browser's own answer. Frames with no script URL are
 * Idiom's or Playwright's own evaluated code and are never reported.
 */
export function installWebdriverGuard(options: {
  binding: string;
  value: boolean | undefined;
  maxCalls: number;
}): void {
  try {
    const proto = Navigator.prototype;
    const original = Object.getOwnPropertyDescriptor(proto, "webdriver");
    const originalGet = original?.get;
    let calls = 0;
    const scriptLocation = (location: string) =>
      location.includes("://") ||
      location.startsWith("about:") ||
      location.startsWith("data:") ||
      location.startsWith("blob:");
    const report = (stack: string) => {
      if (calls >= options.maxCalls) return;
      // Line 0 is the message, line 1 the getter itself.
      const frames = stack.split("\n").slice(2);
      for (const frame of frames) {
        const match = /\(?([^\s()]+):(\d+):(\d+)\)?\s*$/.exec(frame.trim());
        // A built-in frame (`at Reflect.get (<anonymous>)`) has no position.
        if (match === null) continue;
        const [, url = "", line, column] = match;
        if (!scriptLocation(url)) return;
        const fn = (window as unknown as Record<string, unknown>)[
          options.binding
        ];
        if (typeof fn !== "function") return;
        calls += 1;
        const here = location.href.split("#")[0];
        Promise.resolve(
          (fn as (value: unknown) => unknown)({
            url,
            line: Number(line),
            column: Number(column),
            inline: url.split("#")[0] === here,
          }),
        ).catch(() => undefined);
        return;
      }
    };
    Object.defineProperty(proto, "webdriver", {
      configurable: true,
      enumerable: original?.enumerable ?? true,
      get: function webdriver(this: Navigator) {
        try {
          if (calls < options.maxCalls) report(new Error().stack ?? "");
        } catch {
          /* Never break the page. */
        }
        if (options.value !== undefined) return options.value;
        return originalGet ? originalGet.call(this) : false;
      },
    });
  } catch {
    /* Never break the page. */
  }
}

/**
 * Init script (serialized, so self-contained): where `navigator.userAgentData`
 * exists, report the `HeadlessChrome` brand as `Google Chrome` in `brands`,
 * `getHighEntropyValues` and `toJSON`. Everything else passes through.
 */
export function maskHeadlessBrand(): void {
  try {
    const scope = globalThis as unknown as {
      NavigatorUAData?: { prototype: Record<string, unknown> };
    };
    const proto = scope.NavigatorUAData?.prototype;
    if (proto === undefined) return;
    type Brand = { brand?: unknown; version?: unknown };
    const fix = (list: unknown) =>
      Array.isArray(list)
        ? list.map((entry: Brand) =>
            entry !== null &&
            typeof entry === "object" &&
            typeof entry.brand === "string" &&
            entry.brand === "HeadlessChrome"
              ? { ...entry, brand: "Google Chrome" }
              : entry,
          )
        : list;
    const brands = Object.getOwnPropertyDescriptor(proto, "brands");
    const get = brands?.get;
    if (brands !== undefined && get !== undefined)
      Object.defineProperty(proto, "brands", {
        ...brands,
        get: function brandsGetter(this: unknown) {
          return fix(get.call(this));
        },
      });
    const high = proto.getHighEntropyValues;
    if (typeof high === "function")
      Object.defineProperty(proto, "getHighEntropyValues", {
        configurable: true,
        writable: true,
        enumerable: false,
        value: function getHighEntropyValues(this: unknown, hints: unknown) {
          return (high as (hints: unknown) => Promise<Record<string, unknown>>)
            .call(this, hints)
            .then((values) => {
              const copy = { ...values };
              if ("brands" in copy) copy.brands = fix(copy.brands);
              if ("fullVersionList" in copy)
                copy.fullVersionList = fix(copy.fullVersionList);
              return copy;
            });
        },
      });
    const toJSON = proto.toJSON;
    if (typeof toJSON === "function")
      Object.defineProperty(proto, "toJSON", {
        configurable: true,
        writable: true,
        enumerable: false,
        value: function toJSONMasked(this: unknown) {
          const value = (toJSON as () => Record<string, unknown>).call(this);
          return value !== null && typeof value === "object"
            ? { ...value, brands: fix(value.brands) }
            : value;
        },
      });
  } catch {
    /* Never break the page. */
  }
}

/** 1-based line and column of `index` in `text`. */
function position(text: string, index: number) {
  let line = 1;
  let lineStart = 0;
  for (let at = text.indexOf("\n"); at !== -1 && at < index; ) {
    line += 1;
    lineStart = at + 1;
    at = text.indexOf("\n", at + 1);
  }
  return { line, column: index - lineStart + 1 };
}

/**
 * The first place a script's source names the headless user-agent token or
 * one of Idiom's injected globals, with how often it does. A token assembled
 * at run time (`"Headless" + "Chrome"`) is not found.
 */
export function scanScriptSource(text: string): ScanHit[] {
  const hits: ScanHit[] = [];
  const headless = [...text.matchAll(/headlesschrome/gi)];
  const first = headless[0];
  if (first?.index !== undefined)
    hits.push({
      marker: "headless-user-agent",
      ...position(text, first.index),
      count: headless.length,
    });
  const globals = [...text.matchAll(/__idiom[A-Za-z]+/g)];
  const name = globals[0];
  if (name?.index !== undefined)
    hits.push({
      marker: "idiom-global",
      ...position(text, name.index),
      name: name[0],
      count: globals.length,
    });
  return hits;
}

/** Script types a browser executes; data blocks and import maps are skipped. */
export function executableScriptType(type: string): boolean {
  const value = type.trim().toLowerCase();
  return (
    value === "" ||
    value === "module" ||
    value === "text/javascript" ||
    value === "application/javascript" ||
    value === "text/ecmascript" ||
    value === "application/ecmascript"
  );
}

const keyOf = (record: {
  marker: string;
  url: string;
  inline?: boolean | undefined;
}) => `${record.marker}\0${record.url}\0${record.inline === true ? 1 : 0}`;

/**
 * Per page: exposes the binding the webdriver guard reports through, and
 * scans every script response. `collect` merges both, with inline scripts.
 */
export class AutomationReadRecorder {
  private readonly reads: WebdriverRead[] = [];
  private readonly scans: Array<
    Promise<{ url: string; hits: ScanHit[] } | undefined>
  > = [];
  /** Document bodies by URL, so an inline script's hit gets a document line. */
  private readonly documents = new Map<string, Promise<string | undefined>>();

  private constructor(
    private readonly cache: Map<string, Promise<ScanHit[]>>,
  ) {}

  static async create(
    page: Page,
    options: { cache: Map<string, Promise<ScanHit[]>> },
  ): Promise<AutomationReadRecorder> {
    const recorder = new AutomationReadRecorder(options.cache);
    await page.exposeBinding(AUTOMATION_READ_BINDING, (_source, value) => {
      const read = readOf(value);
      if (read !== undefined && recorder.reads.length < 1000)
        recorder.reads.push(read);
    });
    page.on("response", (response) => recorder.observe(response));
    return recorder;
  }

  private observe(response: Response): void {
    try {
      const type = response.request().resourceType();
      if (!response.ok()) return;
      const url = response.url();
      if (type === "document") {
        if (!this.documents.has(url)) this.documents.set(url, bodyOf(response));
        return;
      }
      if (type !== "script") return;
      const headers = response.headers();
      const key = `${url}\0${headers["content-length"] ?? ""}\0${headers.etag ?? ""}`;
      let scan = this.cache.get(key);
      if (scan === undefined) {
        scan = bodyOf(response).then((text) =>
          text === undefined ? [] : scanScriptSource(text),
        );
        this.cache.set(key, scan);
      }
      this.scans.push(scan.then((hits) => ({ url, hits })));
    } catch {
      /* A response we cannot read is not scanned. */
    }
  }

  async collect(
    page: Page,
    timeoutMs = 2000,
  ): Promise<GeometryScan<AutomationReadObservation>> {
    let timer: NodeJS.Timeout | undefined;
    const settled = await Promise.race([
      Promise.all(this.scans.map((scan) => scan.catch(() => undefined))).then(
        (results) => ({ results }),
      ),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    // Frames share what is left of the budget: a frame whose document never
    // arrives must not hold the capture (evaluate waits for its context).
    const deadline = Date.now() + timeoutMs;
    const remaining = () => Math.max(250, deadline - Date.now());
    const records = new Map<string, AutomationReadObservation>();
    const add = (record: AutomationReadObservation) => {
      const key = keyOf(record);
      const existing = records.get(key);
      if (existing === undefined) records.set(key, record);
      else existing.count += record.count;
    };
    for (const read of this.reads)
      add({
        marker: "webdriver",
        url: read.url,
        ...(read.line === undefined ? {} : { line: read.line }),
        ...(read.column === undefined ? {} : { column: read.column }),
        ...(read.inline === true ? { inline: true as const } : {}),
        count: 1,
      });
    for (const result of settled?.results ?? [])
      for (const hit of result?.hits ?? [])
        add({
          marker: hit.marker,
          url: result?.url ?? "",
          line: hit.line,
          column: hit.column,
          ...(hit.name === undefined ? {} : { name: hit.name }),
          count: hit.count,
        });
    for (const frame of page.frames()) {
      const inline = await bounded(
        frame.evaluate(
          ({ max }) =>
            Array.from(document.scripts)
              .filter((script) => !script.src)
              .map((script) => ({
                type: script.getAttribute("type") ?? "",
                text: (script.textContent ?? "").slice(0, max),
              })),
          { max: MAX_INLINE_CHARS },
        ),
        remaining(),
        [] as Array<{ type: string; text: string }>,
      );
      const url = frame.url().split("#")[0] ?? "";
      const body = await bounded(
        this.documentBody(url),
        remaining(),
        undefined,
      );
      for (const script of inline) {
        if (!executableScriptType(script.type)) continue;
        const offset = body?.indexOf(script.text) ?? -1;
        for (const hit of scanScriptSource(script.text)) {
          const at =
            offset === -1 || body === undefined
              ? undefined
              : position(body, offset + indexAt(script.text, hit));
          add({
            marker: hit.marker,
            url,
            ...(at === undefined ? {} : { line: at.line, column: at.column }),
            inline: true,
            ...(hit.name === undefined ? {} : { name: hit.name }),
            count: hit.count,
          });
        }
      }
    }
    const list = [...records.values()]
      .filter((record) => record.url !== "")
      .map((record) => ({ ...record, url: redactUrlSecrets(record.url) }))
      .slice(0, MAX_RECORDS);
    return settled === undefined
      ? {
          status: "partial",
          reason: "script scan did not finish in time",
          records: list,
        }
      : { status: "ran", records: list };
  }

  private async documentBody(url: string): Promise<string | undefined> {
    for (const [candidate, body] of this.documents)
      if (candidate.split("#")[0] === url)
        return await body.catch(() => undefined);
    return undefined;
  }
}

/** `promise`'s value, or `fallback` on rejection or after `ms`. */
async function bounded<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise.catch(() => fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The index in `text` of a hit's 1-based line and column. */
function indexAt(text: string, hit: { line: number; column: number }): number {
  let index = 0;
  for (let line = 1; line < hit.line; line += 1) {
    const next = text.indexOf("\n", index);
    if (next === -1) break;
    index = next + 1;
  }
  return index + hit.column - 1;
}

async function bodyOf(response: Response): Promise<string | undefined> {
  try {
    const length = Number(response.headers()["content-length"]);
    if (Number.isFinite(length) && length > MAX_SCRIPT_BYTES) return undefined;
    const body = await response.body();
    if (body.byteLength > MAX_SCRIPT_BYTES) return undefined;
    return body.toString("utf8");
  } catch {
    return undefined;
  }
}

function readOf(value: unknown): WebdriverRead | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.url !== "string" || record.url === "") return undefined;
  const positive = (n: unknown) =>
    typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
  return {
    url: record.url.slice(0, 2048),
    line: positive(record.line),
    column: positive(record.column),
    inline: record.inline === true,
  };
}

export const automationReadLimits = { maxCalls: MAX_READ_CALLS };
