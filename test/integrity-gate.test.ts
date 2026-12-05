import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { checkGateJsonContract } from "../src/interface/surfaces.js";
import { conditionStorePath, openConditions } from "../src/unattended/store.js";
import { changedFixture } from "./changed-support.js";

type Fixture = Awaited<ReturnType<typeof changedFixture>>;
const fixtures: Fixture[] = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((f) => f.cleanup()));
});

const AGENT_TRAILER =
  "Raise the centring tolerance\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";
const LINE = "config loosened: checks.centeringTolerance 1.5 → 4";

/**
 * A feature branch off main, so the base is main's commit. `.idiom/` is
 * non-UI here, so a config-only change takes the gate's skip path and the
 * exit is the integrity check's alone.
 */
async function branch(): Promise<Fixture> {
  const f = await changedFixture({});
  fixtures.push(f);
  const path = join(f.directory, ".idiom/project.json");
  const project = JSON.parse(await readFile(path, "utf8"));
  project.checks = {
    ...project.checks,
    centeringTolerance: 1.5,
    gate: { nonUi: [".idiom/**"] },
  };
  await writeFile(path, JSON.stringify(project));
  await f.commit("config-only changes are not UI");
  await f.git("checkout", "--quiet", "-b", "feature");
  return f;
}

async function setTolerance(f: Fixture, value: number) {
  const path = join(f.directory, ".idiom/project.json");
  const project = JSON.parse(await readFile(path, "utf8"));
  project.checks = { ...project.checks, centeringTolerance: value };
  await writeFile(path, JSON.stringify(project));
}

/** Commit with an explicit message body (git -m once per paragraph). */
async function commitWith(f: Fixture, message: string) {
  await f.git("add", ".");
  await f.git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--quiet",
    "-m",
    message,
  );
}

async function cli(f: Fixture, args: string[], env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const status = await run(
    ["node", "idiom", "--project", f.directory, ...args],
    {
      cwd: f.directory,
      stdout: (value) => out.push(value),
      stderr: (value) => err.push(value),
      integrity: { actor: { env } },
      decide: { actor: { env } },
    },
  );
  return { status, out: out.join("\n"), err: err.join("\n") };
}

const gate = (f: Fixture, flags: string[] = [], env: NodeJS.ProcessEnv = {}) =>
  cli(f, ["check", "--gate", ...flags], env);

const decisionLog = (f: Fixture) =>
  readFile(join(f.directory, ".idiom/decisions.jsonl"), "utf8").catch(() => "");

test("an agent's commit that raises a tolerance is stated and unjudged (exit 3), and recorded", async () => {
  const f = await branch();
  await setTolerance(f, 4);
  await commitWith(f, AGENT_TRAILER);
  const result = await gate(f);
  expect(result.status, result.err).toBe(3);
  expect(result.err).toContain(LINE);
  expect(result.err).toContain("text-centering unjudged");
  expect(result.err).toContain("idiom decide --ratify");
  const entries = await openConditions(
    await conditionStorePath({ projectDirectory: f.directory }),
  );
  expect(entries).toEqual([
    expect.objectContaining({
      key: "config:.idiom/project.json#checks.centeringTolerance",
      cause: "config",
      verdict: "unjudged",
    }),
  ]);
  const json = await gate(f, ["--json"]);
  expect(json.status).toBe(3);
  const payload = JSON.parse(json.out);
  checkGateJsonContract.parse(payload);
  expect(payload.integrity.loosened).toEqual([
    {
      file: ".idiom/project.json",
      path: "checks.centeringTolerance",
      from: "1.5",
      to: "4",
      rules: ["text-centering"],
    },
  ]);
  // --deferred warn waves busy hosts through, never a loosened check.
  expect((await gate(f, ["--deferred", "warn"])).status).toBe(3);
}, 60_000);

test("a rules.json the base never had is compared with no overrides", async () => {
  const f = await branch();
  await writeFile(
    join(f.directory, ".idiom/rules.json"),
    JSON.stringify({
      version: 1,
      overrides: [
        {
          id: "s1",
          match: { category: "text-centering" },
          action: "suppress",
          reason: "Hide the centring check",
        },
      ],
    }),
  );
  await commitWith(f, AGENT_TRAILER);
  const result = await gate(f);
  expect(result.status, result.err).toBe(3);
  expect(result.err).toContain(
    "config loosened: rules.json overrides[s1] (none) → suppress",
  );
}, 60_000);

test("uncommitted, the same change is unjudged; committed by a person it is theirs", async () => {
  const f = await branch();
  await setTolerance(f, 4);
  expect((await gate(f)).status).toBe(3);
  await commitWith(f, "Loosen centring for the new hero");
  const result = await gate(f);
  expect(result.status, result.err).toBe(0);
  expect(result.err).not.toContain("config loosened");
  // A later run clears the recorded condition.
  expect(
    await openConditions(
      await conditionStorePath({ projectDirectory: f.directory }),
    ),
  ).toEqual([]);
}, 60_000);

test("inside an Autobuild build every commit is the agent's, and the fix names the only route", async () => {
  const f = await branch();
  await setTolerance(f, 4);
  await commitWith(f, "Loosen centring for the new hero");
  const result = await gate(f, [], { AB_BUILD: "x" });
  expect(result.status).toBe(3);
  expect(result.err).toContain(LINE);
  expect(result.err).toContain(
    "a person lands the config change on the default branch first",
  );
  expect(result.err).not.toContain("--ratify");
}, 60_000);

test("a person's ratification clears it; an agent cannot ratify, whatever --actor says", async () => {
  const f = await branch();
  await setTolerance(f, 4);
  await commitWith(f, AGENT_TRAILER);
  const before = await decisionLog(f);
  const reason = [
    "--ratify",
    "--reason",
    "The hero centres optically, not by box",
  ];
  for (const env of [
    { CLAUDECODE: "1" },
    { AB_BUILD: "x" },
    { CODEX_THREAD_ID: "thread" },
  ]) {
    const refused = await cli(f, ["decide", ...reason], env);
    expect(refused.status).toBe(1);
    expect(refused.err).toMatch(/only a person can ratify .*\(detected: /);
  }
  const claimed = await cli(f, ["decide", ...reason, "--actor", "human"], {
    CLAUDECODE: "1",
  });
  expect(claimed.status).toBe(1);
  expect(await decisionLog(f)).toBe(before);
  expect((await gate(f)).status).toBe(3);

  // A short reason is refused too.
  expect(
    (await cli(f, ["decide", "--ratify", "--reason", "fine"], {})).status,
  ).toBe(1);

  // A hand-written ratify line attributed to an agent does not clear it.
  const ratified = await cli(f, ["decide", ...reason], {});
  expect(ratified.status, ratified.err).toBe(0);
  expect(ratified.out).toContain("Ratified checks.centeringTolerance 1.5 → 4");
  const log = await decisionLog(f);
  const record = JSON.parse(log.trim().split("\n").at(-1) ?? "{}");
  expect(record).toMatchObject({
    decision: "ratify",
    actor: "human",
    subject: { path: "checks.centeringTolerance", from: "1.5", to: "4" },
  });
  expect((await gate(f)).status).toBe(0);
  await writeFile(
    join(f.directory, ".idiom/decisions.jsonl"),
    `${JSON.stringify({ ...record, actor: "agent", agent: "claude-code" })}\n`,
  );
  expect((await gate(f)).status).toBe(3);
  await writeFile(join(f.directory, ".idiom/decisions.jsonl"), log);

  // Reattribution cannot relabel a ratification.
  const base = (await f.git("rev-parse", "main")).trim();
  const corrected = await cli(
    f,
    [
      "decide",
      "--reattribute",
      `${base}..HEAD`,
      "--actor",
      "agent",
      "--note",
      "range was the agent's",
    ],
    {},
  );
  expect(corrected.status, corrected.err).toBe(0);
  expect(await decisionLog(f)).toBe(log);
  expect((await gate(f)).status).toBe(0);
}, 90_000);

test("with nothing loosened, ratify writes nothing and says so", async () => {
  const f = await branch();
  const result = await cli(f, [
    "decide",
    "--ratify",
    "--reason",
    "Nothing to see here at all",
  ]);
  expect(result.status, result.err).toBe(0);
  expect(result.out).toContain("Nothing to ratify");
  expect(await decisionLog(f)).toBe("");
}, 30_000);

test("a UI change plus a loosened check runs the gate and exits 3 on the loosening", async () => {
  const f = await branch();
  // Configuration changes count as UI again, as by default.
  const path = join(f.directory, ".idiom/project.json");
  const project = JSON.parse(await readFile(path, "utf8"));
  project.checks.gate = { nonUi: [] };
  await writeFile(path, JSON.stringify(project));
  await f.commit("config is UI");
  await setTolerance(f, 4);
  await f.write(
    "app/r0/page.tsx",
    "export default function Page() { return <main><p>hi</p></main>; }\n",
  );
  const result = await gate(f);
  expect(result.status, result.err).toBe(3);
  expect(result.err).toContain(LINE);
}, 120_000);
