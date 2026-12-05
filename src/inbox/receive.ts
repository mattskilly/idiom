import { ipAddress } from "@vercel/functions";
import {
  MAINTAINER_REPORT_MAX_BYTES,
  type MaintainerReport,
  maintainerReportSchema,
} from "../schemas/maintainer-report.js";

/**
 * `POST /api/report`: the receiving end of reports to the Idiom maintainers.
 * It validates against the CLI's own schema (which strips anything outside
 * it), caps size and rate, and writes the stripped document as one file in
 * the private idiom-inbox repository through the GitHub contents API. The
 * caller's IP is used only for the in-memory rate limit, never stored.
 */

export const INBOX_REPOSITORY = "mattskilly/idiom-inbox";
const GITHUB_API = "https://api.github.com";
const GITHUB_TIMEOUT_MS = 8000;
/** The durable bound: files per anonymous id per UTC day. */
export const PER_ID_PER_DAY = 50;
/** The contents API lists at most this many entries in a directory. */
export const DAY_LISTING_CAP = 1000;
export const PER_IP_PER_HOUR = 120;
export const PER_ID_PER_HOUR = 30;
const HOUR = 60 * 60 * 1000;

/** A sliding-window counter per key, per Function instance. Best effort. */
export class MemoryRateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly windowMs = HOUR) {}
  /** Records a hit and says whether `key` is still within `limit`. */
  allow(key: string, limit: number, now: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter(
      (at) => now - at < this.windowMs,
    );
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000)
      for (const [entry, times] of this.hits)
        if (times.every((at) => now - at >= this.windowMs))
          this.hits.delete(entry);
    return true;
  }
}

export type ReceiveDependencies = {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  now: () => number;
  ip: (request: Request) => string | undefined;
  limiter: MemoryRateLimiter;
};

/** IPv4 as is; IPv6 reduced to its /64, so one host is one key. */
export function ipKey(ip: string | undefined): string {
  if (ip === undefined || ip.trim() === "") return "unknown";
  const address = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (mapped?.[1] !== undefined) return mapped[1];
  if (!address.includes(":")) return address;
  const [head = "", tail = ""] = address.split("%")[0]?.split("::") ?? [];
  const left = head === "" ? [] : head.split(":");
  const right = address.includes("::") && tail !== "" ? tail.split(":") : [];
  const groups = address.includes("::")
    ? [
        ...left,
        ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"),
        ...right,
      ]
    : left;
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

const json = (value: unknown, status: number) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

class TooLarge extends Error {}

async function boundedText(request: Request, limit: number): Promise<string> {
  if (Number(request.headers.get("content-length")) > limit)
    throw new TooLarge();
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      bytes += item.value.length;
      if (bytes > limit) throw new TooLarge();
      chunks.push(item.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");
function utcStamp(at: number): { day: string; stamp: string } {
  const date = new Date(at);
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const stamp = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}${pad(date.getUTCMilliseconds(), 3)}Z`;
  return { day, stamp };
}

export async function receiveReport(
  request: Request,
  deps: ReceiveDependencies = productionDependencies(),
): Promise<Response> {
  try {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const token = deps.env.IDIOM_INBOX_TOKEN?.trim();
    if (!token) return json({ error: "unavailable" }, 503);
    let text: string;
    try {
      text = await boundedText(request, MAINTAINER_REPORT_MAX_BYTES);
    } catch (error) {
      if (error instanceof TooLarge) return json({ error: "too-large" }, 413);
      return json({ error: "invalid" }, 400);
    }
    let parsed: MaintainerReport;
    try {
      const result = maintainerReportSchema.safeParse(JSON.parse(text));
      if (!result.success) return json({ error: "invalid" }, 400);
      parsed = result.data;
    } catch {
      return json({ error: "invalid" }, 400);
    }
    const now = deps.now();
    const id = parsed.project.id.toLowerCase();
    if (
      !deps.limiter.allow(
        `ip:${ipKey(deps.ip(request))}`,
        PER_IP_PER_HOUR,
        now,
      ) ||
      !deps.limiter.allow(`id:${id}`, PER_ID_PER_HOUR, now)
    )
      return json({ error: "rate-limited" }, 429);

    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "idiom-report-inbox",
    };
    const github = (path: string, init: RequestInit = {}) =>
      deps.fetch(`${GITHUB_API}/repos/${INBOX_REPOSITORY}/contents/${path}`, {
        ...init,
        headers: { ...headers, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      });

    const { day } = utcStamp(now);
    const listing = await github(`reports/${day}`);
    if (listing.status !== 404) {
      if (!listing.ok) return json({ error: "unavailable" }, 502);
      const entries: unknown = await listing.json();
      if (!Array.isArray(entries)) return json({ error: "unavailable" }, 502);
      const mine = entries.filter(
        (entry) =>
          typeof entry?.name === "string" && entry.name.startsWith(`${id}-`),
      ).length;
      if (entries.length >= DAY_LISTING_CAP || mine >= PER_ID_PER_DAY)
        return json({ error: "rate-limited" }, 429);
    } else await listing.body?.cancel().catch(() => undefined);

    const content = Buffer.from(
      `${JSON.stringify(parsed, null, 2)}\n`,
    ).toString("base64");
    for (const offset of [0, 1]) {
      const { stamp } = utcStamp(now + offset);
      const written = await github(`reports/${day}/${id}-${stamp}.json`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: `report ${id}`, content }),
      });
      await written.body?.cancel().catch(() => undefined);
      if (written.status === 201 || written.status === 200)
        return json({ ok: true }, 202);
      // 422: that path exists (same id, same millisecond); retry once.
      if (written.status !== 422) break;
    }
    return json({ error: "unavailable" }, 502);
  } catch {
    return json({ error: "unavailable" }, 502);
  }
}

const limiter = new MemoryRateLimiter();

export function productionDependencies(): ReceiveDependencies {
  return {
    env: process.env,
    fetch: globalThis.fetch,
    now: Date.now,
    ip: ipAddress,
    limiter,
  };
}
