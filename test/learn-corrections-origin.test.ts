import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  correctionsDirectory,
  readAnchors,
} from "../src/learn/corrections/store.js";
import { recordGateReceipt } from "../src/receipt/build.js";
import { latestReceiptRecord } from "../src/receipt/record.js";
import { recordVerifyReceipt } from "../src/receipt/verify.js";
import type { VerificationEvaluation } from "../src/verify/evaluate.js";
import {
  cards,
  enabledProject,
  scratchRepository,
} from "./corrections-support.js";
import { gateOptions } from "./receipt-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function agentProject(projectJson = enabledProject()) {
  const repo = await scratchRepository(directories);
  await repo.commit({
    ".idiom/project.json": projectJson,
    "src/Plans.tsx": cards("gap-2"),
  });
  const agent = await repo.commit(
    { "src/Plans.tsx": cards("gap-3") },
    { agent: true },
  );
  let runs = 0;
  /** A stored capture run whose metadata names its source. */
  const run = async (commit: string, dirty = false) => {
    const directory = join(repo.root, ".idiom", "reports", `run-${++runs}`);
    await mkdir(join(directory, "home", "desktop"), { recursive: true });
    await writeFile(
      join(directory, "home", "desktop", "metadata.json"),
      JSON.stringify({ source: { commit, dirty } }),
    );
    return directory;
  };
  const anchors = async () =>
    readAnchors(await correctionsDirectory(repo.root));
  return { repo, agent, run, anchors };
}

const gate = (projectDirectory: string, runDirectories: string[]) => {
  const options = gateOptions();
  const [template] = options.checked;
  const checked = runDirectories.map((runDirectory) => ({
    ...template!,
    summary: { ...template!.summary, runDirectory },
  }));
  return { ...options, checked, gated: checked, projectDirectory };
};

const passed: VerificationEvaluation = {
  passed: true,
  findings: [],
  newBlockers: [],
  rulesRun: [],
} as unknown as VerificationEvaluation;

test("a passed gate at one clean commit anchors the agent's values; anything else does not", async () => {
  const { repo, agent, run, anchors } = await agentProject();
  // Runs disagree on commit, or one is dirty: no anchor.
  await recordGateReceipt(
    gate(repo.root, [await run(agent), await run("f".repeat(40))]),
  );
  await recordGateReceipt(gate(repo.root, [await run(agent, true)]));
  // Not passed: deferred.
  const deferred = gate(repo.root, [await run(agent)]);
  (deferred.checked[0]!.summary as { verdict?: string }).verdict = "deferred";
  await recordGateReceipt(deferred);
  expect(await anchors()).toEqual([]);
  expect(
    await recordGateReceipt({
      ...gate(repo.root, [await run(agent)]),
      base: "HEAD~1",
    }),
  ).toBeUndefined();
  const [anchor] = await anchors();
  expect(anchor).toMatchObject({
    verifiedSha: agent,
    source: "gate",
    agentShas: [agent],
  });
  expect(anchor?.values.map((value) => value.value)).toEqual([
    "gap-3",
    "gap-3",
    "gap-3",
  ]);
});

test("verify anchors only a passed, agreeing, clean pair; failures warn and keep the receipt", async () => {
  const { repo, agent, run, anchors } = await agentProject();
  const reports = join(repo.root, ".idiom", "reports");
  const verify = async (
    extra: Partial<Parameters<typeof recordVerifyReceipt>[0]>,
  ) =>
    recordVerifyReceipt({
      projectDirectory: repo.root,
      flow: "booking",
      commit: agent,
      evaluation: passed,
      runDirectories: [await run(agent), await run(agent)],
      ...extra,
    });
  await verify({ noFindings: true });
  await verify({ evaluation: { ...passed, passed: false } });
  await verify({ commit: undefined });
  await verify({ runDirectories: [await run(agent), await run(agent, true)] });
  expect(await anchors()).toEqual([]);
  expect(await verify({})).toBeUndefined();
  expect(await anchors()).toHaveLength(1);
  // A damaged store is a warning; the receipt is still written.
  await writeFile(
    join(await correctionsDirectory(repo.root), "anchors.json"),
    "{",
  );
  const receipts = async () =>
    (await readdir(join(reports, ".receipts"))).length;
  const before = await receipts();
  expect(await verify({})).toMatch(
    /^Warning: correction learning could not record/,
  );
  expect(await receipts()).toBe(before + 1);
  expect((await latestReceiptRecord(reports))?.record.outcome).toBe("passed");
});

test("a disabled project records nothing", async () => {
  const { repo, agent, run, anchors } = await agentProject("{}");
  await recordGateReceipt({
    ...gate(repo.root, [await run(agent)]),
    base: "HEAD~1",
  });
  expect(await anchors()).toEqual([]);
});
