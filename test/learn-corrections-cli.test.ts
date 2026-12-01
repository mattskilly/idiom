import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { recordVerifiedOrigin } from "../src/learn/corrections/origin.js";
import { correctionsDirectory } from "../src/learn/corrections/store.js";
import { correctedProject, idiom } from "./corrections-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const list = async (project: string) =>
  JSON.parse(
    (await idiom(["learn", "--corrections", "--json", "--project", project]))
      .stdout,
  );
const decisions = async (project: string) =>
  (await readFile(join(project, ".idiom", "decisions.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((record) => record.decision === "correction");

test("accepting records the decision with both commits and idiom context carries it", async () => {
  const { project, agent, human } = await correctedProject(directories);
  const listed = await list(project);
  expect(listed).toMatchObject({ status: "listed", pending: 1 });
  const [proposal] = listed.proposals;
  const accept = [
    "learn",
    "--accept-correction",
    proposal.id,
    "--reason",
    "cards breathe at space-4",
    "--project",
    project,
  ];
  const accepted = await idiom(accept);
  expect(accepted.code).toBe(0);
  expect(accepted.stdout).toMatch(/Commit \.idiom\/decisions\.jsonl/);
  const [record] = await decisions(project);
  expect(record).toMatchObject({
    findingId: `correction:${proposal.id}`,
    outcome: "accept",
    reason: "cards breathe at space-4",
    subject: { evidence: { humanSha: human, originSha: agent } },
  });
  // Idempotent repeat; a conflicting answer is an error.
  expect((await idiom(accept)).code).toBe(0);
  expect(await decisions(project)).toHaveLength(1);
  const conflict = await idiom([
    "learn",
    "--decline-correction",
    proposal.id,
    "--reason",
    "changed my mind",
    "--project",
    project,
  ]);
  expect(conflict.code).not.toBe(0);
  expect(conflict.stderr).toMatch(/already accepted/);
  expect((await list(project)).pending).toBe(0);
  const context = await idiom(["context", "--project", project]);
  expect(context.stdout).toMatch(
    /## Remembered corrections[\s\S]*src\/Plans\.tsx: gap-4 instead of gap-3 \(3 places\)/,
  );
});

test("a decline suppresses the proposal even after the shared state is deleted", async () => {
  const { project, agent } = await correctedProject(directories);
  const [proposal] = (await list(project)).proposals;
  const declined = await idiom([
    "learn",
    "--decline-correction",
    proposal.id,
    "--reason",
    "one-off for a demo",
    "--project",
    project,
  ]);
  expect(declined.code).toBe(0);
  await rm(await correctionsDirectory(project), { recursive: true });
  await recordVerifiedOrigin({
    projectDirectory: project,
    source: "verify",
    commit: agent,
  });
  expect((await list(project)).proposals).toEqual([]);
  const context = await idiom(["context", "--project", project]);
  expect(context.stdout).not.toMatch(/Remembered corrections/);
});

test("mode conflicts, unknown ids, blank reasons and --yes are refused", async () => {
  const { project } = await correctedProject(directories);
  const refused = async (args: string[], message: RegExp) => {
    const result = await idiom([...args, "--project", project]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(message);
  };
  await refused(["learn", "--corrections", "--list"], /exactly one learn mode/);
  await refused(["learn", "--batch"], /--batch requires --corrections/);
  await refused(
    [
      "learn",
      "--accept-correction",
      "correction-000000000000",
      "--reason",
      "x",
    ],
    /no pending correction/,
  );
  await refused(
    [
      "learn",
      "--accept-correction",
      "correction-000000000000",
      "--reason",
      " ",
    ],
    /non-blank --reason/,
  );
  await refused(["learn", "--corrections", "--yes"], /--yes never answers/);
  await refused(
    ["learn", "--confirm", "--corrections"],
    /exactly one learn mode/,
  );
  expect(
    await readFile(join(project, ".idiom", "decisions.jsonl"), "utf8").catch(
      () => "",
    ),
  ).not.toMatch(/"correction"/);
});
