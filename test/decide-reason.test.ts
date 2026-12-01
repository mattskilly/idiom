import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { turnEndBlocking } from "../src/agent/turn-end-blocking.js";
import { run as runCli } from "../src/cli.js";
import { decideCommand } from "../src/commands/decide.js";
import { initProject } from "../src/commands/init.js";
import { readAcknowledgements, readDecisionLog } from "../src/decisions/log.js";
import {
  MIN_ACCEPT_REASON,
  requireWaiverReason,
} from "../src/decisions/reason.js";
import { findingSchema } from "../src/schemas/finding.js";

const noAgent = {
  env: {},
  isDirectory: async () => false,
  exists: async () => false,
};

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function finding(id: string) {
  return findingSchema.parse({
    id,
    fingerprint: `${id}-fingerprint`,
    createdAt: "2026-08-14T12:00:00.000Z",
    commit: "abc123",
    flow: "booking",
    state: "ready",
    viewport: "mobile",
    layer: "deterministic",
    category: "missing-state",
    severity: "blocker",
    confidence: 1,
    rule: "idiom:tuple-failure:navigation",
    evidence: { screenshots: [] },
    explanation: "The state did not render.",
    acceptance: ["The state completes capture without a navigation failure."],
    verification: { kind: "deterministic-check", check: "missing-state" },
    status: "open",
  });
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "idiom-decide-reason-"));
  directories.push(directory);
  await initProject({ project: directory, yes: true });
  const runDirectory = join(directory, ".idiom", "reports", "run");
  await mkdir(runDirectory, { recursive: true });
  await writeFile(
    join(runDirectory, "findings.json"),
    `${JSON.stringify([finding("IDM-run-0001"), finding("IDM-run-0002")])}\n`,
  );
  return directory;
}

async function decide(directory: string, flags: string[]) {
  const stderr: string[] = [];
  const status = await runCli(
    ["node", "idiom", "decide", "--project", directory, ...flags],
    {
      stdout: () => undefined,
      stderr: (message) => stderr.push(message),
      decide: { actor: noAgent },
    },
  );
  return { status, stderr: stderr.join("\n") };
}

const logBytes = (directory: string) =>
  readFile(join(directory, ".idiom", "decisions.jsonl"), "utf8").catch(
    () => "",
  );

test("the validator trims, counts and names the flag", () => {
  expect(MIN_ACCEPT_REASON).toBe(12);
  expect(requireWaiverReason("  twelve chars  ", "accept")).toBe(
    "twelve chars",
  );
  expect(() => requireWaiverReason(undefined, "accept")).toThrow(
    /--accept needs a reason of at least 12 characters\. Add --reason/,
  );
  expect(() => requireWaiverReason("eleven char", "rule-reject")).toThrow(
    /--reject --scope rule needs a reason/,
  );
  expect(() => requireWaiverReason("short", "accept", "reason")).toThrow(
    /needs a reason of at least 12/,
  );
});

test("--accept without an adequate reason is refused and writes nothing", async () => {
  const directory = await fixture();
  const before = await logBytes(directory);
  for (const flags of [
    ["--finding", "IDM-run-0001", "--accept"],
    ["--finding", "IDM-run-0001", "--accept", "--reason", "eleven char"],
    ["--finding", "IDM-run-0001", "--accept", "--reason", "     ok     "],
    ["--group", "group-1", "--accept"],
    ["--finding", "IDM-run-0001", "--reject", "--scope", "rule"],
    [
      "--finding",
      "IDM-run-0001",
      "--reject",
      "--scope",
      "rule",
      "--reason",
      "too short",
    ],
  ]) {
    const result = await decide(directory, flags);
    expect(result.status, flags.join(" ")).toBe(1);
    expect(result.stderr).toContain("--reason");
    expect(result.stderr).toContain("at least 12 characters");
  }
  expect(await logBytes(directory)).toBe(before);

  // Twelve characters is enough; an instance reject still needs none.
  expect(
    (
      await decide(directory, [
        "--finding",
        "IDM-run-0001",
        "--accept",
        "--reason",
        "twelve chars",
      ])
    ).status,
  ).toBe(0);
  expect(
    (await decide(directory, ["--finding", "IDM-run-0002", "--reject"])).status,
  ).toBe(0);
  expect(
    (await readDecisionLog(directory)).map((d) => [d.decision, d.reason]),
  ).toEqual([
    ["accept", "twelve chars"],
    ["reject", undefined],
  ]);
});

test("an injected interactive prompt cannot accept without a reason", async () => {
  const directory = await fixture();
  const before = await logBytes(directory);
  const prompt = vi.fn().mockResolvedValueOnce({ action: "accept" });
  await expect(
    decideCommand({
      project: directory,
      dependencies: { prompt, actor: noAgent },
    }),
  ).rejects.toThrow(/--accept needs a reason/);
  const rule = vi
    .fn()
    .mockResolvedValueOnce({ action: "reject", scope: "rule", reason: "no" });
  await expect(
    decideCommand({
      project: directory,
      dependencies: { prompt: rule, actor: noAgent },
    }),
  ).rejects.toThrow(/--reject --scope rule needs a reason/);
  expect(await logBytes(directory)).toBe(before);
});

test("the MCP adapter's refusal names its reason field", async () => {
  const directory = await fixture();
  await expect(
    decideCommand({
      project: directory,
      source: "mcp",
      finding: "IDM-run-0001",
      accept: true,
      reason: "Intentional",
      preserveReason: true,
      reasonField: "reason",
      dependencies: { actor: noAgent },
    }),
  ).rejects.toThrow(/accept needs a reason of at least 12 characters/);
  expect(await readDecisionLog(directory)).toEqual([]);
  const reason = "  Ship with the known navigation issue  ";
  await decideCommand({
    project: directory,
    finding: "IDM-run-0001",
    ack: "User requested ship anyway",
    reason,
    preserveReason: true,
    dependencies: { actor: noAgent },
  });
  expect((await readAcknowledgements(directory))[0]?.note).toBe(reason);
});

test("a log that already holds a reasonless accept still reads and lists but does not waive", async () => {
  const directory = await fixture();
  const legacy = {
    at: "2026-08-15T12:00:00.000Z",
    commit: "abc123",
    findingId: "finding-1",
    fingerprint: "IDM-run-0001-fingerprint",
    decision: "accept",
    scope: "instance",
    actor: "human",
  };
  await writeFile(
    join(directory, ".idiom", "decisions.jsonl"),
    `${JSON.stringify(legacy)}\n`,
  );
  expect(await readDecisionLog(directory)).toHaveLength(1);
  const listed = await decide(directory, ["--list"]);
  expect(listed.status).toBe(0);
  const observed = {
    id: legacy.findingId,
    fingerprint: legacy.fingerprint,
    severity: "blocker",
    basis: "measured",
  };
  expect(
    turnEndBlocking(
      [{ flow: "booking", summary: { findings: [observed] } }] as never,
      "major",
    ).blocking,
  ).toHaveLength(1);
});
