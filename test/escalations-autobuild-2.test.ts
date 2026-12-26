import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { escalationsCommand } from "../src/commands/escalations.js";
import {
  answerBuild,
  blockedReasonKey,
  readOpenEscalations,
} from "../src/escalations/ab.js";
import { readEscalationAnswers } from "../src/escalations/log.js";
import type { Exec } from "../src/learn/harvest-sources.js";
import {
  type Ab2Build,
  abOnPath,
  FILTER_RULING,
  fakeAb,
  fakeAb2,
  fixtureBuilds,
  precedentProject,
  QUESTIONS,
} from "./escalations-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const blocked = (slug: string, reason: string | null): Ab2Build => ({
  slug,
  status: "blocked",
  blocked_reason: reason,
});

/** A project whose installed Autobuild is 2.1.1, found by the real detector. */
async function setup(builds: Ab2Build[]) {
  const project = await precedentProject(directories);
  const installed = join(project, "node_modules", "@defrex", "autobuild");
  await mkdir(installed, { recursive: true });
  await writeFile(
    join(installed, "package.json"),
    JSON.stringify({ name: "@defrex/autobuild", version: "2.1.1" }),
  );
  const ab = fakeAb2(builds);
  const environment = { PATH: await abOnPath(directories) };
  const command = async (options: { answer?: boolean } = {}) => {
    const result = await escalationsCommand({
      project,
      ...options,
      dependencies: { exec: ab.exec, environment },
    });
    if (result.kind !== "pass") throw new Error("expected a pass");
    return result;
  };
  return { project, ab, command };
}

test("the reader speaks each major's CLI", async () => {
  const environment = { PATH: await abOnPath(directories) };
  const read = (exec: Exec, autobuild2: boolean) =>
    readOpenEscalations({ root: "/", environment, exec, autobuild2 });

  const two = fakeAb2([
    blocked("filter", QUESTIONS.filter),
    blocked("no-reason", null),
    ...["active", "waiting", "ready_to_merge", "merged", "aborted"].map(
      (status) => ({ slug: status, status, blocked_reason: "Old reason" }),
    ),
  ]);
  expect(await read(two.exec, true)).toEqual({
    status: "read",
    skipped: [],
    builds: [
      {
        slug: "filter",
        status: "blocked",
        escalations: [
          {
            id: blockedReasonKey("bld_filter", QUESTIONS.filter),
            phase: "coding",
            source: "blocked-reason",
            question: QUESTIONS.filter,
          },
        ],
      },
      { slug: "no-reason", status: "blocked", escalations: [] },
    ],
  });
  expect(two.calls).toEqual([["--json", "build", "list"]]);
  expect(await read(async () => ({ stdout: "{}" }), true)).toEqual({
    status: "unavailable",
    reason: "ab build list --json printed an unknown shape",
  });

  const one = fakeAb(fixtureBuilds().slice(0, 1));
  expect(await read(one.exec, false)).toMatchObject({
    builds: [{ slug: "booking-filter", escalations: [{ id: "esc_filter1" }] }],
  });
  expect(one.calls.map((call) => call.args.join(" "))).toEqual([
    "builds --json",
    "build status booking-filter --json",
  ]);
});

test("a blocked reason's key is the build id plus a hash of the trimmed reason", () => {
  const key = blockedReasonKey("bld_x", "Dropdown or segmented?");
  expect(key).toMatch(/^bld_x-[0-9a-f]{8}$/);
  expect(blockedReasonKey("bld_x", " Dropdown or segmented?\n")).toBe(key);
  expect(blockedReasonKey("bld_x", "Toast or inline?")).not.toBe(key);
});

test("the answer helper reports posted on 2.x, answered on 1.x, and the CLI's error", async () => {
  const two = fakeAb2([]);
  const send = (exec: Exec, autobuild2: boolean, text = "Use it.") =>
    answerBuild({
      root: "/",
      environment: {},
      exec,
      autobuild2,
      slug: "x",
      text,
    });
  expect(await send(two.exec, true)).toEqual({
    status: "posted",
    channel: "build-x",
  });
  expect(two.calls).toEqual([
    ["msg", "post", "build-x", "Use it.", "--as", "idiom"],
  ]);
  two.state.failPost = "Error: channel not found: #build-x\n";
  expect(await send(two.exec, true)).toEqual({
    status: "unavailable",
    reason: "ab msg post build-x failed: Error: channel not found: #build-x",
  });
  // `ab msg post` accepts a blank body, so Idiom must refuse it.
  await expect(send(two.exec, true, " ")).rejects.toThrow(/blank text/);

  const one = fakeAb([]);
  expect(await send(one.exec, false)).toEqual({ status: "answered" });
  expect(one.calls.map((call) => call.args)).toEqual([
    ["answer", "x", "Use it."],
  ]);
});

test("a settled design reason is posted once, to the lead, and never called answered", async () => {
  const { project, ab, command } = await setup([
    blocked("filter", QUESTIONS.filter),
    blocked("lockfile", QUESTIONS.lockfile),
  ]);
  const first = await command({ answer: true });
  // Only the text classifier decides; the process question is left alone.
  expect(
    first.pass.items.map((item) => [item.build, item.verdict, item.posted]),
  ).toEqual([
    ["filter", "decisive", true],
    ["lockfile", "not-design", undefined],
  ]);
  expect(ab.posts()).toHaveLength(1);
  expect(ab.posts()[0]?.[2]).toBe("build-filter");
  expect(ab.posts()[0]?.[3]).toContain(FILTER_RULING);
  expect(ab.posts()[0]?.[3]).toContain("it does not clear the block");
  expect(first.pass.answered).toEqual([]);
  expect(first.text).toContain("1 posted to the build's lead");
  expect(first.text).not.toContain("answered");
  expect(await readEscalationAnswers(project)).toEqual([
    expect.objectContaining({
      build: "filter",
      escalation: blockedReasonKey("bld_filter", QUESTIONS.filter),
      delivery: "posted",
    }),
  ]);
  const history = await escalationsCommand({ project, history: true });
  expect(history.text).toContain("  posted to the build's lead\n");

  // The build stays blocked on the same reason: not posted again.
  const again = await command({ answer: true });
  expect(again.pass.items[0]?.verdict).toBe("answered-before");
  expect(again.text).not.toContain("answered");

  // A new reason on the same build is new, and left for a person.
  ab.state.builds = [blocked("filter", `${QUESTIONS.filter} Still unsure.`)];
  const changed = await command({ answer: true });
  expect(changed.pass.items[0]).toMatchObject({
    verdict: "open",
    reason: "Idiom already posted guidance to this build",
  });
  expect(ab.posts()).toHaveLength(1);
});

test("a failed post leaves the reason open with the CLI's error and no history", async () => {
  const { project, ab, command } = await setup([
    blocked("filter", QUESTIONS.filter),
  ]);
  ab.state.failPost = "Error: channel not found: #build-filter";
  const { pass, warnings } = await command({ answer: true });
  const reason =
    "ab msg post build-filter failed: Error: channel not found: #build-filter";
  expect(pass.items[0]).toMatchObject({ verdict: "open", reason });
  expect(pass.posted).toEqual([]);
  expect(warnings).toEqual([reason]);
  expect(await readEscalationAnswers(project)).toEqual([]);
});
