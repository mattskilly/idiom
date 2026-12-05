import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { readRepeatedChangeDecisions } from "../src/decisions/log.js";
import { pendingDecisions } from "../src/decisions/pending.js";
import { decisionQuestion } from "../src/decisions/question.js";
import type { RepeatedChange } from "../src/gate/repeated-change.js";
import { readEffectiveLaw } from "../src/rulings/effective.js";
import { parseRulingBlocks } from "../src/rulings/law.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});

const fingerprint = "a".repeat(64);
const selector = 'ul[aria-label="Sections"]';
const change = (rulings: RepeatedChange["rulings"]): RepeatedChange => ({
  id: `repeated-change-${fingerprint.slice(0, 12)}`,
  fingerprint,
  flow: "studio-lab",
  container: { selector, kind: "list", name: "Sections", items: 6 },
  kinds: ["type:+img"],
  description: "a preview image (`img`) was added to 6 of 6 items",
  rulings,
  occurrences: [
    {
      coordinate: { state: "add", viewport: "wide" },
      changedItems: 6,
      comparedItems: 6,
      ratio: 0.5,
      measure: "pixels",
      beforeRect: { x: 0, y: 0, width: 200, height: 240 },
      afterRect: { x: 0, y: 0, width: 200, height: 600 },
      crops: {
        before: "repeated-changes/x-before.png",
        after: "repeated-changes/x-after.png",
      },
    },
  ],
});

async function fixture(rulings: RepeatedChange["rulings"] = []) {
  const root = await mkdtemp(join(tmpdir(), "idiom-repeated-"));
  roots.push(root);
  await initProject({ project: root, yes: true });
  const runDirectory = join(root, ".idiom/reports/run");
  await mkdir(runDirectory, { recursive: true });
  await writeFile(
    join(runDirectory, "repeated-changes.json"),
    JSON.stringify([change(rulings)]),
  );
  return root;
}

async function decide(root: string, flags: string[]) {
  const err: string[] = [];
  const status = await run(
    ["node", "idiom", "--project", root, "decide", ...flags],
    { stdout: () => undefined, stderr: (s) => err.push(s) },
  );
  return { status, err: err.join("\n") };
}

const id = `repeated-change-${fingerprint.slice(0, 12)}`;
const reason = ["--reason", "The director reviewed the drawer cards"];

test("a repeated change is a pending question; a ruling is quoted; keep stops it, revert does not", async () => {
  const root = await fixture([
    { id: "ruling-4", wording: "Cards show an icon and name." },
  ]);
  const [question, ...rest] = await pendingDecisions({ project: root });
  expect(rest).toEqual([]);
  expect(question).toMatchObject({
    kind: "repeated-change",
    id,
    coordinates: [{ state: "add", viewport: "wide" }],
  });
  expect(question?.question).toContain(
    'It may contradict recorded ruling ruling-4: "Cards show an icon and name."',
  );
  expect(question?.options.map((o) => o.args.at(-1))).toEqual([
    "--keep",
    "--revert",
    "<wording>",
  ]);
  const text = decisionQuestion(question ? [question] : []);
  expect(text).toContain(`idiom decide --repeated-change ${id} --keep`);

  expect(
    (await decide(root, ["--repeated-change", id, "--revert", ...reason]))
      .status,
  ).toBe(0);
  expect(await pendingDecisions({ project: root })).toHaveLength(1);
  expect(
    (await decide(root, ["--repeated-change", id, "--keep", ...reason])).status,
  ).toBe(0);
  expect(await pendingDecisions({ project: root })).toEqual([]);
  expect(
    (await readRepeatedChangeDecisions(root)).map((d) => d.outcome),
  ).toEqual(["revert", "keep"]);
});

test("--wording records a ruling on the container; bad answers are refused", async () => {
  const root = await fixture();
  for (const flags of [
    ["--repeated-change", id, "--keep", "--revert", ...reason],
    ["--repeated-change", id, "--keep"],
    ["--repeated-change", "repeated-change-000000000000", "--keep", ...reason],
  ]) {
    const refused = await decide(root, flags);
    expect(refused.status, flags.join(" ")).not.toBe(0);
  }
  const ruled = await decide(root, [
    "--repeated-change",
    id,
    "--wording",
    "Cards show an icon and name; previews only on hover.",
    ...reason,
  ]);
  expect(ruled.status, ruled.err).toBe(0);
  const law = await readEffectiveLaw(join(root, "DESIGN.md"), root);
  const ruling = law.resolutions.find((r) => r.selector === selector);
  expect(ruling).toMatchObject({
    outcome: "rule",
    wording: "Cards show an icon and name; previews only on hover.",
  });
  // The selector survives the ruling block round trip.
  expect(
    parseRulingBlocks(law.designMd).resolutions.find((r) => r.id === ruling?.id)
      ?.selector,
  ).toBe(selector);
});
