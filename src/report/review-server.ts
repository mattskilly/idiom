import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, sep } from "node:path";
import { ZodError, z } from "zod";
import type { DecideDependencies } from "../commands/decide.js";
import { IdiomError } from "../errors.js";
import { CONTENT_TYPES } from "../storybook/serve.js";
import { reviewContentSecurityPolicy, reviewPage } from "./review-client.js";
import {
  readReviewShortcuts,
  userPreferencesFile,
  writeReviewShortcuts,
} from "./review-preferences.js";
import { applyReviewAction, loadReviewState } from "./review-state.js";

export const REVIEW_IDLE_MS = 30 * 60_000;
const BODY_LIMIT = 64 * 1024;
const PreferencesRequest = z.object({ shortcuts: z.boolean() }).strict();

/** Evidence files are data, never pages: a stray HTML file in a run cannot script or call the API. */
const EVIDENCE_POLICY =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

export type ReviewServerStop = "signal" | "idle" | "closed";

export type ReviewServer = {
  url: string;
  origin: string;
  token: string;
  close(): Promise<void>;
  closed: Promise<ReviewServerStop>;
};

export type ReviewServerOptions = {
  projectDirectory: string;
  cwd?: string | undefined;
  runId: string;
  runDirectory: string;
  reportPath: string;
  /** A kept build run's container, read as one more report root. */
  additionalReportRoots?: readonly string[] | undefined;
  idleMs?: number | undefined;
  signal?: AbortSignal | undefined;
  decide?: DecideDependencies | undefined;
  /** The per-user preference file (shortcuts on or off); defaults to `userPreferencesFile()`. */
  preferencesFile?: string | undefined;
  /** An unexpected server error, for the terminal. */
  onError?: ((message: string) => void) | undefined;
};

class HttpRefusal extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

const BASE_HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

function sameToken(candidate: string, token: string): boolean {
  const left = Buffer.from(candidate);
  const right = Buffer.from(token);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > BODY_LIMIT) throw new HttpRefusal(413);
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new IdiomError("the request body is not JSON");
  }
}

/**
 * Serves one run's report for review on a loopback address under a session
 * token, until the signal aborts, `close()` or `idleMs` without a request.
 */
export async function startReviewServer(
  options: ReviewServerOptions,
): Promise<ReviewServer> {
  const token = randomBytes(32).toString("base64url");
  const idleMs = options.idleMs ?? REVIEW_IDLE_MS;
  const preferencesFile = options.preferencesFile ?? userPreferencesFile();
  const realRun = await realpath(options.runDirectory);
  const target = {
    projectDirectory: options.projectDirectory,
    cwd: options.cwd,
    runId: options.runId,
    runDirectory: options.runDirectory,
    additionalReportRoots: options.additionalReportRoots,
    now: options.decide?.now,
  };
  let host = "";
  let origin = "";
  // decideCommand reads the log, then appends: one API call at a time.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  const refuse = (response: ServerResponse, status: number) => {
    if (!response.headersSent)
      response.writeHead(status, {
        ...BASE_HEADERS,
        "content-type": "text/plain; charset=utf-8",
      });
    response.end(status === 404 ? "not found" : "forbidden");
  };
  const json = (response: ServerResponse, status: number, value: unknown) => {
    response.writeHead(status, {
      ...BASE_HEADERS,
      "content-type": "application/json; charset=utf-8",
    });
    response.end(JSON.stringify(value));
  };

  const handle = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    if (request.headers.host !== host) return refuse(response, 403);
    const rawPath = (request.url ?? "/").split("?")[0] ?? "/";
    const segments = rawPath.split("/");
    // ["", token, ...rest]
    if (segments[0] !== "" || !sameToken(segments[1] ?? "", token))
      return refuse(response, 403);
    const rest = segments.slice(2).join("/");
    const method = request.method ?? "GET";
    const reading = method === "GET" || method === "HEAD";
    if (segments.length === 2) {
      if (!reading) return refuse(response, 403);
      // Relative evidence links resolve under the token only with the slash.
      response.writeHead(308, { ...BASE_HEADERS, location: `/${token}/` });
      response.end();
      return;
    }

    if (rest === "" || rest === "report.html") {
      if (!reading) return refuse(response, 403);
      const nonce = randomBytes(18).toString("base64url");
      const page = reviewPage(await readFile(options.reportPath, "utf8"), {
        nonce,
        runId: options.runId,
        shortcuts: await readReviewShortcuts(preferencesFile),
      });
      response.writeHead(200, {
        ...BASE_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": reviewContentSecurityPolicy(nonce),
      });
      response.end(method === "HEAD" ? undefined : page);
      return;
    }

    if (
      rest === "api/state" ||
      rest === "api/decide" ||
      rest === "api/preferences"
    ) {
      if (method !== "POST") return refuse(response, 403);
      if (request.headers.origin !== origin) return refuse(response, 403);
      const type = (request.headers["content-type"] ?? "")
        .split(";")[0]
        ?.trim()
        .toLowerCase();
      if (type !== "application/json") return refuse(response, 403);
      try {
        const body = await readBody(request);
        if (rest === "api/preferences") {
          const { shortcuts } = PreferencesRequest.parse(body);
          await serial(() => writeReviewShortcuts(preferencesFile, shortcuts));
          json(response, 200, { shortcuts });
          return;
        }
        const state = await serial(() =>
          rest === "api/state"
            ? loadReviewState(target)
            : applyReviewAction({
                ...target,
                request: body,
                dependencies: options.decide,
              }),
        );
        json(response, 200, state);
      } catch (error) {
        if (error instanceof HttpRefusal) {
          json(response, error.status, { error: "request too large" });
          return;
        }
        if (error instanceof IdiomError || error instanceof ZodError) {
          json(response, 400, { error: error.message });
          return;
        }
        options.onError?.(
          `idiom report --review: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
        );
        json(response, 500, { error: "internal error" });
      }
      return;
    }

    if (!reading) return refuse(response, 403);
    let relative: string;
    try {
      relative = decodeURIComponent(rest);
    } catch {
      return refuse(response, 404);
    }
    const parts = relative.split("/");
    if (
      relative.includes("\\") ||
      relative.includes("\0") ||
      parts.some((part) => part === ".." || part === "." || part === "")
    )
      return refuse(response, 404);
    let file: string;
    try {
      file = await realpath(join(realRun, ...parts));
      if (!file.startsWith(realRun + sep) || !(await stat(file)).isFile())
        return refuse(response, 404);
    } catch {
      return refuse(response, 404);
    }
    response.writeHead(200, {
      ...BASE_HEADERS,
      "content-type":
        CONTENT_TYPES[extname(file).toLowerCase()] ??
        "application/octet-stream",
      "content-security-policy": EVIDENCE_POLICY,
    });
    if (method === "HEAD") {
      response.end();
      return;
    }
    createReadStream(file)
      .on("error", () => response.destroy())
      .pipe(response);
  };

  let resolveClosed: (cause: ReviewServerStop) => void = () => undefined;
  const closed = new Promise<ReviewServerStop>((done) => {
    resolveClosed = done;
  });
  let idle: NodeJS.Timeout | undefined;
  let stopping: Promise<void> | undefined;
  const server = createServer((request, response) => {
    armIdle();
    handle(request, response).catch((error: unknown) => {
      options.onError?.(
        `idiom report --review: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (error instanceof IdiomError) {
        if (!response.headersSent)
          json(response, 500, { error: error.message });
        else response.end();
        return;
      }
      refuse(response, 500);
    });
  });
  const stop = (cause: ReviewServerStop): Promise<void> => {
    if (stopping !== undefined) return stopping;
    if (idle !== undefined) clearTimeout(idle);
    options.signal?.removeEventListener("abort", onAbort);
    stopping = new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    }).then(() => resolveClosed(cause));
    return stopping;
  };
  const onAbort = () => void stop("signal");
  function armIdle() {
    if (stopping !== undefined) return;
    if (idle !== undefined) clearTimeout(idle);
    idle = setTimeout(() => void stop("idle"), idleMs);
  }

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", fail);
      done();
    });
  });
  const { port } = server.address() as AddressInfo;
  host = `127.0.0.1:${port}`;
  origin = `http://${host}`;
  armIdle();
  if (options.signal?.aborted) void stop("signal");
  else options.signal?.addEventListener("abort", onAbort, { once: true });
  return {
    url: `${origin}/${token}/`,
    origin,
    token,
    close: () => stop("closed"),
    closed,
  };
}
