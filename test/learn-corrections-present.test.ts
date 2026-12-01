import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { type GitRead, readGit } from "../src/changed/git.js";
import { recordVerifiedOrigin } from "../src/learn/corrections/origin.js";
import {
  claimBatch,
  listCorrections,
} from "../src/learn/corrections/present.js";
import { answerCorrection } from "../src/learn/corrections/resolve.js";
import { correctionsDirectory } from "../src/learn/corrections/store.js";
import { nextSteps } from "../src/next/index.js";
import {
  cards,
  correctedProject,
  enabledProject,
  idiom,
  scratchRepository,
} from "./corrections-support.js";
import { mcpClient } from "./mcp-support.js";

const directories: string[] = [];
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const day = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-12-01T09:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

/** Four files corrected in four human commits: four proposals. */
async function fourProposals() {
  const repo = await scratchRepository(directories);
  const files = ["A", "B", "C", "D"].map((name) => `src/${name}.tsx`);
  await repo.commit({
    ".idiom/project.json": enabledProject(),
    ...Object.fromEntries(files.map((file) => [file, cards("gap-2")])),
  });
  const agent = await repo.commit(
    Object.fromEntries(files.map((file) => [file, cards("gap-3")])),
    { agent: true },
  );
  await recordVerifiedOrigin({
    projectDirectory: repo.root,
    source: "verify",
    commit: agent,
  });
  for (const file of files) await repo.commit({ [file]: cards("gap-4") });
  return repo.root;
}

/** Every file in the shared corrections directory, by name. */
async function snapshot(project: string) {
  const directory = await correctionsDirectory(project);
  const names = (await readdir(directory).catch(() => [])).sort();
  return Object.fromEntries(
    await Promise.all(
      names.map(async (name) => [
        name,
        await readFile(join(directory, name), "utf8"),
      ]),
    ),
  );
}

test("the daily batch shows at most three, is throttled for a day and never spends on empty", async () => {
  const project = await fourProposals();
  const claim = (now: Date) => claimBatch({ projectDirectory: project, now });
  // Two concurrent claims: one batch.
  const [a, b] = await Promise.all([claim(T0), claim(T0)]);
  const shown = [a, b].filter((report) => report.status === "shown");
  expect(shown).toHaveLength(1);
  expect(shown[0]?.proposals).toHaveLength(3);
  expect(shown[0]?.pending).toBe(4);
  const throttled = await claim(later(day - 1));
  expect(throttled).toMatchObject({
    status: "throttled",
    proposals: [],
    pending: 4,
  });
  // Plain listing shows all four and writes no delivery state.
  const before = await snapshot(project);
  const listed = await listCorrections({ projectDirectory: project });
  expect(listed.proposals).toHaveLength(4);
  expect((await snapshot(project))["delivery.json"]).toBe(
    before["delivery.json"],
  );
  // The next day the never-shown one leads.
  const next = await claim(later(day));
  expect(next.status).toBe("shown");
  const firstIds = new Set(shown[0]?.proposals.map((proposal) => proposal.id));
  expect(firstIds.has(next.proposals[0]?.id ?? "")).toBe(false);

  // Nothing pending: empty, and the clock is not spent.
  const quiet = await scratchRepository(directories);
  await quiet.commit({ ".idiom/project.json": enabledProject() });
  expect(
    await claimBatch({ projectDirectory: quiet.root, now: T0 }),
  ).toMatchObject({
    status: "empty",
  });
  expect(await snapshot(quiet.root)).not.toHaveProperty("delivery.json");
});

test.each(["accept", "decline"] as const)(
  "a delivered correction remains answerable after a sibling lists its own history (%s)",
  async (outcome) => {
    const repo = await scratchRepository(directories);
    const path = "src/Plans.tsx";
    await repo.commit({
      ".idiom/project.json": enabledProject(),
      [path]: cards("gap-2"),
    });
    const agent = await repo.commit(
      { [path]: cards("gap-3") },
      { agent: true },
    );
    await recordVerifiedOrigin({
      projectDirectory: repo.root,
      source: "verify",
      commit: agent,
    });
    const sibling = `${repo.root}-wt`;
    directories.push(sibling);
    await repo.git("worktree", "add", "-q", "-b", "sibling", sibling);
    const human = await repo.commit({ [path]: cards("gap-4") });
    const batch = await claimBatch({ projectDirectory: repo.root, now: T0 });
    expect(batch.status).toBe("shown");
    const proposal = batch.proposals[0];
    if (proposal === undefined)
      throw new Error("expected a delivered proposal");
    expect(
      (await listCorrections({ projectDirectory: sibling })).proposals,
    ).toEqual([]);
    const delivery = (await snapshot(repo.root))["delivery.json"];
    const answer = await answerCorrection({
      projectDirectory: repo.root,
      id: proposal.id,
      outcome,
      reason: "cards use this spacing",
    });
    expect(answer.recorded).toBe(true);
    expect(answer.record).toMatchObject({
      outcome,
      fingerprint: proposal.fingerprint,
      subject: {
        occurrences: proposal.occurrences,
        evidence: { humanSha: human, originSha: agent, agentSha: agent },
      },
    });
    expect(
      (await listCorrections({ projectDirectory: repo.root })).proposals,
    ).toEqual([]);
    expect((await snapshot(repo.root))["delivery.json"]).toBe(delivery);
    await expect(
      answerCorrection({
        projectDirectory: repo.root,
        id: "correction-000000000000",
        outcome,
        reason: "unknown proposal",
      }),
    ).rejects.toThrow(/no pending correction/);
  },
);

test("bare idiom shows the batch once on a terminal; JSON, non-interactive and idiom_next stay read-only", async () => {
  const { project } = await correctedProject(directories);
  const next = { now: () => T0 };
  const deps = (interactive: boolean) => ({
    next: { ...next, interactive },
    corrections: { now: () => T0 },
  });
  const expected = await nextSteps({
    project,
    cwd: project,
    dependencies: next,
  });
  const before = await snapshot(project);
  for (const args of [["--json"], []]) {
    const result = await idiom([...args, "--project", project], deps(false));
    expect(JSON.parse(result.stdout)).toEqual({
      interfaceVersion: expect.any(Number),
      ...JSON.parse(JSON.stringify(expected)),
    });
  }
  const session = await mcpClient({ project, dependencies: { next } });
  cleanups.push(session.close);
  const response = await session.client.callTool({
    name: "idiom_next",
    arguments: {},
  });
  expect(response.isError).not.toBe(true);
  expect(await snapshot(project)).toEqual(before);

  const first = await idiom(["--project", project], deps(true));
  expect(first.stdout).toMatch(
    /Learned from your edits[\s\S]*gap-4 instead of gap-3/,
  );
  const second = await idiom(["--project", project], deps(true));
  expect(second.stdout).not.toMatch(/Learned from your edits/);
});

test("with nothing pending, a claim at the same HEAD and anchors reads no history", async () => {
  const repo = await scratchRepository(directories);
  await repo.commit({
    ".idiom/project.json": enabledProject(),
    "src/Plans.tsx": cards("gap-2"),
  });
  const agent = await repo.commit(
    { "src/Plans.tsx": cards("gap-3") },
    { agent: true },
  );
  await recordVerifiedOrigin({
    projectDirectory: repo.root,
    source: "verify",
    commit: agent,
  });
  const reads: string[][] = [];
  const git: GitRead = (cwd, args) => {
    if (args.some((arg) => /^(log|show|merge-base|for-each-ref)$/.test(arg)))
      reads.push(args);
    return readGit(cwd, args);
  };
  const claim = () => claimBatch({ projectDirectory: repo.root, now: T0, git });
  expect((await claim()).status).toBe("empty");
  reads.length = 0;
  expect((await claim()).status).toBe("empty");
  expect(reads).toEqual([]);
  // A new commit moves HEAD: the next claim scans and finds it.
  await repo.commit({ "src/Plans.tsx": cards("gap-4") });
  expect((await claim()).status).toBe("shown");
  expect(reads.length).toBeGreaterThan(0);
});
