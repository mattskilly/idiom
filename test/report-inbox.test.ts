import { expect, test } from "vitest";
import {
  ipKey,
  MemoryRateLimiter,
  PER_IP_PER_HOUR,
  type ReceiveDependencies,
  receiveReport,
} from "../src/inbox/receive.js";
import { MAINTAINER_REPORT_MAX_BYTES } from "../src/schemas/maintainer-report.js";

const ID = "6f1d5c1e-6a9b-4c7e-9d2a-0b1c2d3e4f50";
const NOW = Date.parse("2026-11-28T12:34:56.789Z");
const report = () => ({
  version: 1,
  generatedAt: "2026-11-28T12:00:00.000Z",
  project: { id: ID },
  client: {
    idiomVersion: "1.0.0",
    interfaceVersion: 1,
    node: "22.12.0",
    os: "darwin",
  },
  runs: [
    {
      at: "2026-11-28T11:00:00.000Z",
      command: "check",
      mode: "gate",
      exitCode: 0,
      verdict: "passed",
      wallMs: 1200,
      hostLoad: 0.4,
      findings: [
        {
          rule: "idiom:contrast",
          severity: "major",
          count: 2,
          newVsBaseline: 1,
        },
      ],
    },
  ],
});

type Call = { url: string; init: RequestInit | undefined };

function github(
  options: { listing?: Response | (() => Response); puts?: number[] } = {},
) {
  const calls: Call[] = [];
  const puts = [...(options.puts ?? [201])];
  const fetch: typeof globalThis.fetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    calls.push({ url: String(url), init });
    if ((init?.method ?? "GET") === "GET") {
      const listing = options.listing;
      if (listing === undefined) return new Response("{}", { status: 404 });
      return typeof listing === "function" ? listing() : listing;
    }
    return new Response("{}", { status: puts.shift() ?? 201 });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

function deps(
  fetch: typeof globalThis.fetch,
  overrides: Partial<ReceiveDependencies> = {},
): ReceiveDependencies {
  return {
    env: { IDIOM_INBOX_TOKEN: "test-token" },
    fetch,
    now: () => NOW,
    ip: () => "203.0.113.9",
    limiter: new MemoryRateLimiter(),
    ...overrides,
  };
}

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://idiom.build/api/report", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

const written = (call: Call | undefined) =>
  JSON.parse(
    Buffer.from(
      JSON.parse(String(call?.init?.body)).content,
      "base64",
    ).toString("utf8"),
  );

test("a valid report is written to idiom-inbox under its day, id and timestamp", async () => {
  const { calls, fetch } = github();
  const response = await receiveReport(
    post(JSON.stringify(report())),
    deps(fetch),
  );
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ ok: true });
  const put = calls.find((call) => call.init?.method === "PUT");
  expect(put?.url).toBe(
    `https://api.github.com/repos/mattskilly/idiom-inbox/contents/reports/2026-11-28/${ID}-20261128T123456789Z.json`,
  );
  const headers = put?.init?.headers as Record<string, string>;
  expect(headers.authorization).toBe("Bearer test-token");
  expect(headers.accept).toBe("application/vnd.github+json");
  expect(headers["x-github-api-version"]).toBe("2022-11-28");
  expect(headers["user-agent"]).toBe("idiom-report-inbox");
  expect(written(put)).toEqual(report());
  expect(JSON.parse(String(put?.init?.body)).message).toBe(`report ${ID}`);
  expect(JSON.stringify(calls)).not.toContain("203.0.113.9");
});

test("an oversized body is refused with 413 before any GitHub call", async () => {
  const big = JSON.stringify({
    ...report(),
    padding: "x".repeat(MAINTAINER_REPORT_MAX_BYTES),
  });
  for (const request of [
    post(big),
    new Request("https://idiom.build/api/report", {
      method: "POST",
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(big));
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit),
  ]) {
    const { calls, fetch } = github();
    const response = await receiveReport(request, deps(fetch));
    expect(response.status).toBe(413);
    expect(calls).toEqual([]);
  }
});

test("unknown keys, top-level and nested, are stripped from the written file", async () => {
  const { calls, fetch } = github();
  const value = report();
  const extra = {
    ...value,
    url: "http://secret.test",
    project: { ...value.project, name: "secret-name" },
    runs: [{ ...value.runs[0], selector: ".secret-selector" }],
  };
  const response = await receiveReport(
    post(JSON.stringify(extra)),
    deps(fetch),
  );
  expect(response.status).toBe(202);
  const stored = written(calls.find((call) => call.init?.method === "PUT"));
  expect(stored).toEqual(report());
  expect(JSON.stringify(stored)).not.toContain("secret");
});

test("a version-2 report keeps its rating totals and strips extra rating keys", async () => {
  const { calls, fetch } = github();
  const ratings = [{ rule: "idiom:contrast", real: 3, wrong: 1, unsure: 0 }];
  const response = await receiveReport(
    post(
      JSON.stringify({
        ...report(),
        version: 2,
        ratings: [{ ...ratings[0], finding: "secret-finding-text" }],
      }),
    ),
    deps(fetch),
  );
  expect(response.status).toBe(202);
  const stored = written(calls.find((call) => call.init?.method === "PUT"));
  expect(stored).toEqual({ ...report(), version: 2, ratings });
});

test("a version-3 report keeps its replay counts and strips any import name", async () => {
  const { calls, fetch } = github();
  const replay = [
    {
      at: "2026-11-27T09:00:00.000Z",
      idiomVersion: "1.0.0",
      total: 12,
      captured: 9,
      caught: 6,
      missed: 3,
      needsCapability: 3,
    },
  ];
  const response = await receiveReport(
    post(
      JSON.stringify({
        ...report(),
        version: 3,
        replay: [{ ...replay[0], name: "secret-import" }],
      }),
    ),
    deps(fetch),
  );
  expect(response.status).toBe(202);
  const stored = written(calls.find((call) => call.init?.method === "PUT"));
  expect(stored).toEqual({ ...report(), version: 3, replay });
});

test("an invalid report is 400 with no echo and no write", async () => {
  for (const body of [
    JSON.stringify({ ...report(), project: { id: "not-a-uuid" } }),
    JSON.stringify({ ...report(), version: undefined }),
    "not json",
  ]) {
    const { calls, fetch } = github();
    const response = await receiveReport(post(body), deps(fetch));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("not-a-uuid");
    expect(calls.filter((call) => call.init?.method === "PUT")).toEqual([]);
  }
});

test("the per-IP memory limit answers 429", async () => {
  const { fetch } = github();
  const shared = deps(fetch);
  for (let index = 0; index < PER_IP_PER_HOUR; index++)
    shared.limiter.allow(`ip:${ipKey("203.0.113.9")}`, PER_IP_PER_HOUR, NOW);
  const response = await receiveReport(post(JSON.stringify(report())), shared);
  expect(response.status).toBe(429);
});

test("fifty files for this id today answer 429 with no write", async () => {
  const listing = () =>
    Response.json(
      Array.from({ length: 50 }, (_, index) => ({
        name: `${ID}-20261128T0000000${String(index).padStart(2, "0")}Z.json`,
        type: "file",
      })),
    );
  const { calls, fetch } = github({ listing });
  const response = await receiveReport(
    post(JSON.stringify(report())),
    deps(fetch),
  );
  expect(response.status).toBe(429);
  expect(calls.filter((call) => call.init?.method === "PUT")).toEqual([]);
  expect(calls[0]?.url).toBe(
    "https://api.github.com/repos/mattskilly/idiom-inbox/contents/reports/2026-11-28",
  );
});

test("a day listing at the contents API's 1000-entry cap answers 429", async () => {
  const listing = () =>
    Response.json(
      Array.from({ length: 1000 }, (_, index) => ({ name: `other-${index}` })),
    );
  const { fetch } = github({ listing });
  const response = await receiveReport(
    post(JSON.stringify(report())),
    deps(fetch),
  );
  expect(response.status).toBe(429);
});

test("without IDIOM_INBOX_TOKEN the Function answers 503 and calls no one", async () => {
  const { calls, fetch } = github();
  const response = await receiveReport(
    post(JSON.stringify(report())),
    deps(fetch, { env: {} }),
  );
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "unavailable" });
  expect(calls).toEqual([]);
});

test("a GitHub failure is 502 so the CLI keeps its queue", async () => {
  const { fetch } = github({ puts: [500] });
  const response = await receiveReport(
    post(JSON.stringify(report())),
    deps(fetch),
  );
  expect(response.status).toBe(502);
});

test("a 422 (path exists) retries once a millisecond later", async () => {
  const { calls, fetch } = github({ puts: [422, 201] });
  const response = await receiveReport(
    post(JSON.stringify(report())),
    deps(fetch),
  );
  expect(response.status).toBe(202);
  const puts = calls.filter((call) => call.init?.method === "PUT");
  expect(puts.map((call) => call.url.split("/").at(-1))).toEqual([
    `${ID}-20261128T123456789Z.json`,
    `${ID}-20261128T123456790Z.json`,
  ]);
});

test("anything but POST is 405", async () => {
  const { calls, fetch } = github();
  const response = await receiveReport(
    new Request("https://idiom.build/api/report"),
    deps(fetch),
  );
  expect(response.status).toBe(405);
  expect(calls).toEqual([]);
});

test("IPv6 addresses share a key per /64", () => {
  expect(ipKey("2001:db8:1:2:aaaa::1")).toBe(ipKey("2001:db8:1:2:bbbb::2"));
  expect(ipKey("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
  expect(ipKey("::ffff:198.51.100.4")).toBe("198.51.100.4");
  expect(ipKey(undefined)).toBe("unknown");
});
