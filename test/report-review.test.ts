import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { run as runCli } from "../src/cli.js";
import type { ActorDependencies } from "../src/decisions/actor.js";
import {
  type ReviewServer,
  startReviewServer,
} from "../src/report/review-server.js";
import { loadReviewState } from "../src/report/review-state.js";
import {
  cleanup,
  finding,
  GROUP_ID,
  group,
  NOW,
  noAgent,
  reviewFixture,
  testPreferencesFile,
} from "./report-review-support.js";

const directories: string[] = [];
const servers: ReviewServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await cleanup(directories);
});

const logBytes = (project: string) =>
  readFile(join(project, ".idiom", "decisions.jsonl"), "utf8").catch(() => "");

async function serve(
  fixture: { project: string; runDirectory: string; reportPath: string },
  options: {
    actor?: ActorDependencies;
    idleMs?: number;
    signal?: AbortSignal;
    now?: () => Date;
  } = {},
) {
  const server = await startReviewServer({
    projectDirectory: fixture.project,
    runId: "run-1",
    runDirectory: fixture.runDirectory,
    reportPath: fixture.reportPath,
    idleMs: options.idleMs,
    signal: options.signal,
    preferencesFile: testPreferencesFile(fixture.project),
    decide: { actor: options.actor ?? noAgent, now: options.now ?? NOW },
  });
  servers.push(server);
  return server;
}

function api(server: ReviewServer, name: string, body: unknown = {}) {
  return fetch(`${server.url}api/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: server.origin },
    body: JSON.stringify(body),
  });
}

/** Raw requests, for headers fetch will not let a caller set. */
function raw(
  server: ReviewServer,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<number> {
  const url = new URL(server.origin);
  return new Promise((done, fail) => {
    const request = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        path,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (response) => {
        response.resume();
        done(response.statusCode ?? 0);
      },
    );
    request.on("error", fail);
    request.end();
  });
}

async function cliDecide(
  project: string,
  flags: string[],
  actor: ActorDependencies = noAgent,
) {
  const status = await runCli(
    ["node", "idiom", "decide", "--project", project, ...flags],
    {
      stdout: () => undefined,
      stderr: () => undefined,
      decide: { actor, now: NOW },
    },
  );
  expect(status).toBe(0);
}

const reason = "The tap target is too small on phones.";

test("each page action writes the entry idiom decide writes, actor included", async () => {
  for (const actor of [
    noAgent,
    { ...noAgent, env: { AB_BUILD: "demo-build" } },
  ]) {
    const viaCli = await reviewFixture(directories);
    const viaPage = await reviewFixture(directories);
    await cliDecide(
      viaCli.project,
      ["IDM-run-0001", "--accept", "--reason", reason],
      actor,
    );
    await cliDecide(viaCli.project, ["IDM-run-0001", "--ack", "T-12"], actor);
    await cliDecide(viaCli.project, ["IDM-run-0001", "--unack"], actor);
    await cliDecide(
      viaCli.project,
      ["IDM-run-0001", "--reject", "--reason", reason],
      actor,
    );
    await cliDecide(
      viaCli.project,
      ["--group", GROUP_ID, "--accept", "--reason", reason],
      actor,
    );

    const server = await serve(viaPage, { actor });
    for (const body of [
      { target: { finding: "IDM-run-0001" }, action: "accept", reason },
      {
        target: { finding: "IDM-run-0001" },
        action: "acknowledge",
        reference: "T-12",
      },
      { target: { finding: "IDM-run-0001" }, action: "unacknowledge" },
      { target: { finding: "IDM-run-0001" }, action: "reject", reason },
      { target: { group: GROUP_ID }, action: "accept", reason },
    ])
      expect((await api(server, "decide", body)).status).toBe(200);

    const expected = await logBytes(viaCli.project);
    expect(expected.split("\n").filter(Boolean)).toHaveLength(7);
    expect(await logBytes(viaPage.project)).toBe(expected);
  }
});

test("state comes from the log, including decisions made in a terminal", async () => {
  const fixture = await reviewFixture(directories);
  const server = await serve(fixture);
  const state = async () => (await api(server, "state")).json();

  const initial = await state();
  for (const id of ["IDM-run-0001", "IDM-run-0002", "IDM-run-0003"])
    expect(initial.findings[id]).toBeDefined();
  expect(initial.groups).toEqual([
    {
      id: GROUP_ID,
      members: ["IDM-run-0002", "IDM-run-0003", "IDM-run-0004"],
      undecided: 3,
      accepted: 0,
      rejected: 0,
    },
  ]);

  const accepted = await (
    await api(server, "decide", {
      target: { finding: "IDM-run-0001" },
      action: "accept",
      reason,
    })
  ).json();
  expect(accepted.findings["IDM-run-0001"].decision).toEqual({
    decision: "accept",
    scope: "instance",
    reason,
    actor: "human",
    at: NOW().toISOString(),
  });

  await cliDecide(fixture.project, [
    "IDM-run-0002",
    "--reject",
    "--reason",
    reason,
  ]);
  expect((await state()).findings["IDM-run-0002"].decision.decision).toBe(
    "reject",
  );

  const acknowledged = await (
    await api(server, "decide", {
      target: { finding: "IDM-run-0003" },
      action: "acknowledge",
      reference: "T-99",
    })
  ).json();
  expect(acknowledged.findings["IDM-run-0003"].acknowledgement).toMatchObject({
    reference: "T-99",
    state: "active",
  });
  const undone = await (
    await api(server, "decide", {
      target: { finding: "IDM-run-0003" },
      action: "unacknowledge",
    })
  ).json();
  expect(undone.findings["IDM-run-0003"].acknowledgement).toBeUndefined();

  const group = await (
    await api(server, "decide", {
      target: { group: GROUP_ID },
      action: "reject",
      reason,
    })
  ).json();
  // Includes the member outside findings.json, read back from the log.
  expect(group.groups[0]).toMatchObject({ undecided: 0, rejected: 3 });
  for (const id of ["IDM-run-0002", "IDM-run-0003"])
    expect(group.findings[id].decision.decision).toBe("reject");
});

test("the server refuses anything but its own page with 403 and changes nothing", async () => {
  const fixture = await reviewFixture(directories);
  const server = await serve(fixture);
  const host = new URL(server.origin).host;
  const page = `/${server.token}/`;
  const decide = `/${server.token}/api/decide`;
  const preferences = `/${server.token}/api/preferences`;
  const json = { "content-type": "application/json" };
  const before = await logBytes(fixture.project);

  expect(await raw(server, page, { headers: { host } })).toBe(200);
  expect(await raw(server, "/wrong-token/", { headers: { host } })).toBe(403);
  expect(await raw(server, "/", { headers: { host } })).toBe(403);
  expect(
    await raw(server, page, {
      headers: { host: `localhost:${server.origin.split(":")[2]}` },
    }),
  ).toBe(403);
  for (const headers of [
    { host, ...json },
    { host, ...json, origin: "http://evil.example" },
    { host, origin: server.origin, "content-type": "text/plain" },
  ])
    for (const path of [decide, preferences])
      expect(await raw(server, path, { method: "POST", headers })).toBe(403);
  for (const path of [decide, preferences])
    expect(
      await raw(server, path, {
        headers: { host, ...json, origin: server.origin },
      }),
    ).toBe(403);
  expect(
    await raw(server, page, {
      method: "POST",
      headers: { host, ...json, origin: server.origin },
    }),
  ).toBe(403);
  expect(await logBytes(fixture.project)).toBe(before);
  await expect(
    readFile(testPreferencesFile(fixture.project)),
  ).rejects.toThrow();
});

test("the shortcuts choice is saved for the user and starts the next session, on any port", async () => {
  const fixture = await reviewFixture(directories);
  const file = testPreferencesFile(fixture.project);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, `${JSON.stringify({ other: 1 })}\n`);
  const first = await serve(fixture);
  expect(await (await fetch(first.url)).text()).toContain(
    "let shortcuts = true;",
  );
  for (const body of [{ shortcuts: "off" }, {}, { shortcuts: false, x: 1 }])
    expect((await api(first, "preferences", body)).status).toBe(400);
  const saved = await api(first, "preferences", { shortcuts: false });
  expect(await saved.json()).toEqual({ shortcuts: false });
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
    other: 1,
    review: { shortcuts: false },
  });
  await first.close();

  const second = await serve(fixture);
  expect(second.origin).not.toBe(first.origin);
  expect(await (await fetch(second.url)).text()).toContain(
    "let shortcuts = false;",
  );
});

test("idiom report --shortcuts saves the choice without a page, and --review starts with it", async () => {
  const fixture = await reviewFixture(directories);
  const preferencesFile = testPreferencesFile(fixture.project);
  const out: string[] = [];
  const err: string[] = [];
  const cli = (flags: string[], review: Record<string, unknown> = {}) =>
    runCli(
      ["node", "idiom", "report", "--project", fixture.project, ...flags],
      {
        stdout: (line) => out.push(line.trimEnd()),
        stderr: (line) => err.push(line),
        decide: { actor: noAgent, now: NOW },
        report: {
          platform: "linux",
          launch: async () => undefined,
          review: { preferencesFile, ...review },
        },
      },
    );

  for (const [flags, message] of [
    [["--shortcuts", "maybe"], "--shortcuts takes on or off"],
    [["--shortcuts", "off", "--list"], "cannot be combined with --list"],
    [["--shortcuts", "off", "run-1"], "a run id only with --review"],
  ] as const) {
    expect(await cli([...flags])).not.toBe(0);
    expect(err.join("\n")).toContain(message);
  }
  await expect(readFile(preferencesFile)).rejects.toThrow();

  expect(await cli(["--shortcuts", "off"])).toBe(0);
  expect(out.at(-1)).toBe(
    `Review shortcuts: off (saved to ${preferencesFile})`,
  );
  expect(JSON.parse(await readFile(preferencesFile, "utf8"))).toEqual({
    review: { shortcuts: false },
  });

  const controller = new AbortController();
  let served: Promise<number> | undefined;
  const url = await new Promise<string>((done) => {
    served = cli(["--review", "--shortcuts", "on"], {
      signal: controller.signal,
      interactive: false,
      onListening: (server: { url: string }) => done(server.url),
    });
  });
  expect(await (await fetch(url)).text()).toContain("let shortcuts = true;");
  controller.abort();
  expect(await served).toBe(0);
});

test("the server validates every action itself", async () => {
  const fixture = await reviewFixture(directories);
  const server = await serve(fixture);
  for (const body of [
    {
      target: { finding: "IDM-run-0001" },
      action: "accept",
      reason: "too short.",
    },
    {
      target: { finding: "IDM-run-0001" },
      action: "reject",
      reason: "too short.",
    },
    {
      target: { finding: "IDM-run-0001" },
      action: "acknowledge",
      reference: " ",
    },
    { target: { finding: "IDM-other-0001" }, action: "accept", reason },
    { target: { group: "group-ffffffffffff" }, action: "accept", reason },
    { target: { group: GROUP_ID }, action: "acknowledge", reference: "T-1" },
  ]) {
    const response = await api(server, "decide", body);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/\w/);
  }
  expect(await logBytes(fixture.project)).toBe("");
});

test("serves the run's evidence under the token and nothing outside it", async () => {
  const fixture = await reviewFixture(directories);
  await symlink(
    join(fixture.project, "idiom.config.json"),
    join(fixture.runDirectory, "crops", "escape.json"),
  ).catch(() => undefined);
  const server = await serve(fixture);
  const evidence = await fetch(`${server.url}crops/evidence.txt`);
  expect(evidence.status).toBe(200);
  expect(await evidence.text()).toBe("evidence\n");
  expect(evidence.headers.get("content-security-policy")).toContain("sandbox");
  const host = new URL(server.origin).host;
  expect(
    await raw(server, `/${server.token}/crops/../../../idiom.config.json`, {
      headers: { host },
    }),
  ).toBe(404);
  expect(
    await raw(server, `/${server.token}/crops/%2e%2e/findings.json`, {
      headers: { host },
    }),
  ).toBe(404);
  expect((await fetch(`${server.url}crops/escape.json`)).status).toBe(404);
});

test("the page carries the header policy, nonced scripts, and leaves report.html alone", async () => {
  const fixture = await reviewFixture(directories);
  const before = await readFile(fixture.reportPath, "utf8");
  const server = await serve(fixture);
  const response = await fetch(server.url);
  const policy = response.headers.get("content-security-policy") ?? "";
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
  expect(nonce).toBeDefined();
  expect(policy).toContain("connect-src 'self'");
  const html = await response.text();
  expect(html).not.toContain('http-equiv="Content-Security-Policy"');
  const scripts = html.match(/<script[^>]*>/g) ?? [];
  expect(scripts.length).toBe(2);
  for (const tag of scripts) expect(tag).toBe(`<script nonce="${nonce}">`);
  expect(await readFile(fixture.reportPath, "utf8")).toBe(before);
});

test("the session stops on its signal and after the idle time", async () => {
  const fixture = await reviewFixture(directories);
  const controller = new AbortController();
  const server = await serve(fixture, { signal: controller.signal });
  expect((await fetch(server.url)).status).toBe(200);
  controller.abort();
  expect(await server.closed).toBe("signal");
  await expect(fetch(server.url)).rejects.toThrow();

  const idle = await serve(fixture, { idleMs: 1500 });
  const started = Date.now();
  await new Promise((done) => setTimeout(done, 200));
  expect((await fetch(idle.url)).status).toBe(200);
  expect(await idle.closed).toBe("idle");
  expect(Date.now() - started).toBeGreaterThanOrEqual(1600);
});

test("idiom report --review serves without a terminal and refuses --json", async () => {
  const fixture = await reviewFixture(directories);
  const out: string[] = [];
  const err: string[] = [];
  const launched: string[][] = [];
  const cli = (flags: string[], seam: Record<string, unknown>) =>
    runCli(
      ["node", "idiom", "report", "--project", fixture.project, ...flags],
      {
        stdout: (line) => out.push(line.trimEnd()),
        stderr: (line) => err.push(line),
        decide: { actor: noAgent, now: NOW },
        report: {
          platform: "linux",
          launch: async (_command, args) => {
            launched.push(args);
          },
          review: seam,
        },
      },
    );

  expect(await cli(["--review", "--json"], {})).not.toBe(0);
  expect(err.join("\n")).toContain(
    "--review serves a page and has no JSON output",
  );
  expect(out.join("\n")).not.toContain("127.0.0.1");

  for (const interactive of [false, true]) {
    out.length = 0;
    const controller = new AbortController();
    let served: Promise<number> | undefined;
    const listening = new Promise<string>((done) => {
      served = cli(["--review"], {
        signal: controller.signal,
        interactive,
        onListening: (server: { url: string }) => done(server.url),
      });
    });
    const url = await listening;
    expect(new URL(url).hostname).toBe("127.0.0.1");
    expect(out[0]).toBe(`Reviewing run-1 at ${url}`);
    expect((await fetch(url)).status).toBe(200);
    controller.abort();
    expect(await served).toBe(0);
    expect(out.at(-1)).toBe("Review stopped");
    expect(launched.some((args) => args.includes(url))).toBe(interactive);
  }
});

test("historical group actions decide only served members and commits, including capped members, once", async () => {
  const fixture = await reviewFixture(directories);
  const newest = join(fixture.project, ".idiom", "reports", "run-2");
  await mkdir(newest, { recursive: true });
  const shared = {
    ...finding("IDM-run-0002", "empty"),
    commit: "new-commit",
    fingerprint: "new-fingerprint",
  };
  const newOnly = { ...finding("IDM-run-0005", "new"), commit: "new-commit" };
  await writeFile(
    join(newest, "findings.json"),
    JSON.stringify([shared, newOnly]),
  );
  await writeFile(
    join(newest, "groups.json"),
    JSON.stringify([group([shared, newOnly])]),
  );
  const newerState = await loadReviewState({
    projectDirectory: fixture.project,
    runId: "run-2",
    runDirectory: newest,
  });
  const olderState = await loadReviewState({
    projectDirectory: fixture.project,
    runId: "run-1",
    runDirectory: fixture.runDirectory,
  });
  let time = NOW().getTime();
  const server = await serve(fixture, { now: () => new Date(time) });
  const members = ["IDM-run-0002", "IDM-run-0003", "IDM-run-0004"];
  for (const action of ["accept", "reject"] as const) {
    const response = await api(server, "decide", {
      target: { group: GROUP_ID },
      action,
      reason,
    });
    expect(response.status).toBe(200);
    const state = await response.json();
    expect(state.groups[0]).toEqual({
      id: GROUP_ID,
      members,
      undecided: 0,
      accepted: action === "accept" ? 3 : 0,
      rejected: action === "reject" ? 3 : 0,
    });
    for (const id of members.slice(0, 2))
      expect(state.findings[id].decision).toMatchObject({
        decision: action,
        scope: "instance",
        reason,
      });
    const before = await logBytes(fixture.project);
    const entries = before
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(
      entries.slice(-3).map((entry) => ({
        id: entry.findingId,
        fingerprint: entry.fingerprint,
        commit: entry.commit,
        decision: entry.decision,
      })),
    ).toEqual(
      members.map((id) => ({
        id: olderState.findings[id]?.id ?? id,
        fingerprint: `${id}-fingerprint`,
        commit: "abc123",
        decision: action,
      })),
    );
    time += 60_000;
    // Retry normalization matches the CLI's trimming, despite the changed clock.
    expect(
      (
        await api(server, "decide", {
          target: { group: GROUP_ID },
          action,
          reason: `  ${reason}  `,
        })
      ).status,
    ).toBe(200);
    expect(await logBytes(fixture.project)).toBe(before);
    if (action === "accept") {
      // A correction from a member card must affect the evidence beside it.
      for (const memberAction of ["reject", "accept"] as const) {
        const response = await api(server, "decide", {
          target: {
            finding:
              memberAction === "reject"
                ? shared.id
                : olderState.findings[shared.id]?.id,
          },
          action: memberAction,
          reason,
        });
        expect(response.status).toBe(200);
        const corrected = await response.json();
        expect(corrected.findings[shared.id].decision).toMatchObject({
          decision: memberAction,
          scope: "instance",
          reason,
        });
        expect(corrected.groups[0]).toMatchObject({
          accepted: memberAction === "reject" ? 2 : 3,
          rejected: memberAction === "reject" ? 1 : 0,
          undecided: 0,
        });
        const entry = JSON.parse(
          (await logBytes(fixture.project)).trim().split("\n").at(-1) ?? "",
        );
        expect(entry).toMatchObject({
          findingId: olderState.findings[shared.id]?.id,
          fingerprint: `${shared.id}-fingerprint`,
          commit: "abc123",
          decision: memberAction,
        });
        const latest = await loadReviewState({
          projectDirectory: fixture.project,
          runId: "run-2",
          runDirectory: newest,
        });
        expect(latest.findings[shared.id]?.decision).toBeUndefined();
      }
    }
  }
  const beforeReason = await logBytes(fixture.project);
  await api(server, "decide", {
    target: { group: GROUP_ID },
    action: "reject",
    reason: "A different reason for rejecting this group.",
  });
  expect((await logBytes(fixture.project)).trim().split("\n")).toHaveLength(11);
  expect(await logBytes(fixture.project)).not.toBe(beforeReason);
  // Ordinary CLI group resolution continues to use the newest group.
  await cliDecide(fixture.project, [
    "--group",
    GROUP_ID,
    "--accept",
    "--reason",
    reason,
  ]);
  const entries = (await logBytes(fixture.project))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(
    entries
      .slice(-2)
      .map((entry) => [entry.findingId, entry.fingerprint, entry.commit]),
  ).toEqual([
    [newerState.findings[shared.id]?.id, shared.fingerprint, shared.commit],
    [newerState.findings[newOnly.id]?.id, newOnly.fingerprint, newOnly.commit],
  ]);
  // Cards and counts retain the old commit's rejection despite newer accepts.
  const state = await (await api(server, "state")).json();
  expect(state.groups[0]).toMatchObject({
    rejected: 3,
    accepted: 0,
    undecided: 0,
  });
  expect(state.findings[shared.id].decision.decision).toBe("reject");
});
