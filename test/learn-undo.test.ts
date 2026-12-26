import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { learnCommand } from "../src/commands/learn.js";
import { learnConfirmCommand } from "../src/commands/learn-harvest.js";
import {
  learnUndoCommand,
  renderLearnUndo,
} from "../src/commands/learn-undo.js";
import { studioProject } from "./stored-run-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const FILES = [
  "DESIGN.md",
  ".idiom/project.json",
  ".idiom/flows/studio-lab.json",
  ".idiom/learned.jsonl",
  ".idiom/ruling-names.json",
  ".idiom/learned/learned-1.png",
];
const CONFIG = ".idiom/project.json";
const LOG = ".idiom/learned.jsonl";
const dependencies = { gitTopology: async () => undefined };

/** A project whose config has these `checks`, and helpers over its files. */
async function setup(checks?: unknown) {
  const { project } = await studioProject(directories);
  const read = (path: string) => readFile(join(project, path), "utf8");
  const write = (path: string, text: string) =>
    writeFile(join(project, path), text);
  if (checks !== undefined)
    await write(
      CONFIG,
      `${JSON.stringify({ ...JSON.parse(await read(CONFIG)), checks }, null, 2)}\n`,
    );
  return {
    project,
    read,
    write,
    files: async () =>
      Object.fromEntries(
        await Promise.all(
          FILES.map(async (file) => [
            file,
            await read(file).catch(() => undefined),
          ]),
        ),
      ),
    checks: async () => JSON.parse(await read(CONFIG)).checks,
    learn: async (
      observation: string,
      options: Partial<Parameters<typeof learnCommand>[0]> = {},
    ) => {
      const result = await learnCommand({
        project,
        state: "editor",
        observation,
        yes: true,
        dependencies,
        ...options,
      });
      if (!result.recorded) throw new Error("not recorded");
      return result;
    },
    undo: (id: string, dryRun?: boolean) =>
      learnUndoCommand({ project, id, dryRun }),
  };
}

const inspectorGap = "nothing in the inspector sits closer than 5px";
const inspector = { selectors: [".inspector"] };
const everyGap = "no two controls sit closer than 5px";
const oneRow = "the toolbar stays on one row";

test.each<
  [string, unknown, string, Partial<Parameters<typeof learnCommand>[0]>, string]
>([
  ["a ruling", undefined, "headers feel loud", { ruling: true }, "ruling"],
  [
    "a component in a new list",
    undefined,
    "the pills should be 32px",
    { selectors: [".pill"] },
    "component",
  ],
  [
    "a component in an explicit empty list",
    { components: [] },
    "the pills should be 32px",
    { selectors: [".pill"] },
    "component",
  ],
  [
    "an invariant",
    undefined,
    "the toolbar should be 48px tall",
    { selectors: [".toolbar"] },
    "invariant",
  ],
  ["a scoped law in a new section", undefined, inspectorGap, inspector, "law"],
  [
    "a scoped law in an explicit empty list",
    { controlGap: { scopes: [] } },
    inspectorGap,
    inspector,
    "law",
  ],
  [
    "a law over an explicit value",
    { controlGap: { min: 9 } },
    everyGap,
    {},
    "law",
  ],
  [
    "a law that turned its section on",
    { toolbarLayout: { enabled: false } },
    oneRow,
    inspector,
    "law",
  ],
])(
  "undo of %s restores every file byte for byte",
  async (_name, checks, words, options, kind) => {
    const { learn, undo, files } = await setup(checks);
    const before = await files();
    const learned = await learn(words, options);
    expect(learned.kind).toBe(kind);
    const written = await files();
    expect(written).not.toEqual(before);

    const dry = await undo(learned.id, true);
    expect(renderLearnUndo(dry)).toContain("Nothing written (--dry-run).");
    expect(await files()).toEqual(written);

    expect((await undo(learned.id)).left).toEqual([]);
    expect(await files()).toEqual(before);
  },
);

test("undo of an observation removes its record and screenshot", async () => {
  const { project, learn, undo, files } = await setup();
  const screenshot = join(project, "shot.png");
  await writeFile(
    screenshot,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  const before = await files();
  const { id } = await learn("the header feels loud", { screenshot });
  const result = await undo(id);
  expect(result.removed).toEqual([".idiom/learned/learned-1.png", LOG]);
  expect(await files()).toEqual(before);
});

test("undoing the older of two learns leaves the newer one's writes alone", async () => {
  const { learn, undo, read, files } = await setup();
  const pair = async (which: "both" | "newer") => {
    if (which === "both") {
      await learn("the pills should be 32px", { selectors: [".pill"] });
      await learn("headers feel loud", { ruling: true });
    }
    await learn("the dots should be 8px", { selectors: [".dot"] });
    await learn("cards feel cramped", { ruling: true });
  };
  await pair("both");
  const log = (await read(LOG)).split("\n");
  await undo("learned-1");
  await undo("learned-2");
  const after = await files();
  expect(after[LOG]).toBe(log.slice(2).join("\n"));
  expect(JSON.parse(after[CONFIG]).checks.components).toMatchObject([
    { selector: ".dot" },
  ]);
  expect(after["DESIGN.md"]).toContain("Recorded ruling: ruling-2");
  expect(after["DESIGN.md"]).not.toContain("Recorded ruling: ruling-1");
  // ruling-2 is still in use, so its number is not issued again.
  expect(JSON.parse(after[".idiom/ruling-names.json"])).toMatchObject({
    next: 3,
    entries: [{ name: "ruling-2" }],
  });
});

test("an invariant is found by its state's id after the states moved", async () => {
  const { learn, undo, read, write } = await setup();
  const flowFile = ".idiom/flows/studio-lab.json";
  await learn("the toolbar should be 48px tall", { selectors: [".toolbar"] });
  const flow = JSON.parse(await read(flowFile));
  flow.states.unshift({ ...flow.states[0], id: "earlier" });
  await write(flowFile, JSON.stringify(flow, null, 2));
  expect((await undo("learned-1")).left).toEqual([]);
  const [earlier, editor] = JSON.parse(await read(flowFile)).states;
  expect(earlier.invariants).toHaveLength(1);
  expect(editor.invariants).toBeUndefined();
});

test("a law the config already enforced changes only the log", async () => {
  const { learn, undo } = await setup({ controlGap: { min: 5 } });
  expect((await learn(everyGap)).entry.edit).toMatchObject({ op: "none" });
  expect(await undo("learned-1")).toMatchObject({
    changed: [],
    removed: [LOG],
    left: [],
  });
});

test("what changed since the learn is reported and left", async () => {
  const { learn, undo, checks, read, write } = await setup({
    toolbarLayout: { enabled: false },
  });
  await learn(oneRow, inspector);
  await learn("the formatting toolbar stays on one row", {
    selectors: [".footer"],
  });
  const turnedOn = await undo("learned-1");
  expect(turnedOn.left).toEqual([
    {
      file: CONFIG,
      reason: expect.stringContaining("checks.toolbarLayout: this learn also"),
    },
  ]);
  expect((await checks()).toolbarLayout).toMatchObject({
    enabled: true,
    scopes: [{ selector: ".footer" }],
  });

  await learn("headers feel loud", { ruling: true });
  const design = await read("DESIGN.md");
  await write("DESIGN.md", design.slice(0, design.indexOf("<!-- idiom")));
  const gone = await undo("learned-3");
  expect(renderLearnUndo(gone)).toContain(
    "Left as is: DESIGN.md: ruling-1 is no longer there",
  );
  expect(await read(LOG)).not.toContain("learned-3");
});

test("an imported ruling is still law, so undo says so and keeps its name", async () => {
  const { learn, undo, read, write } = await setup();
  await learn("headers feel loud", { ruling: true });
  await write(
    ".idiom/decisions.jsonl",
    `${JSON.stringify({ decision: "ruling", findingId: "ruling-1" })}\n`,
  );
  expect((await undo("learned-1")).left).toEqual([
    {
      file: ".idiom/decisions.jsonl",
      reason: expect.stringContaining("still design law"),
    },
  ]);
  expect(await read(".idiom/ruling-names.json")).toContain("ruling-1");
});

/** Rewrites the log as an Idiom from before `edit` would have written it. */
async function dropEdit({ read, write }: Awaited<ReturnType<typeof setup>>) {
  const { edit: _edit, ...record } = JSON.parse(await read(LOG));
  await write(LOG, `${JSON.stringify(record)}\n`);
}

test("a record from before undo names a set value it cannot revert", async () => {
  const older = await setup({ controlGap: { min: 9 } });
  await older.learn(everyGap);
  await dropEdit(older);
  const { left } = await older.undo("learned-1");
  expect(left).toEqual([
    {
      file: CONFIG,
      reason: expect.stringContaining("checks.controlGap.min: still 5"),
    },
  ]);
  expect((await older.checks()).controlGap.min).toBe(5);

  // Nothing of the learn's is left in the file, so there is nothing to say.
  const reverted = await setup({ controlGap: { min: 9 } });
  await reverted.learn(everyGap);
  await dropEdit(reverted);
  const config = JSON.parse(await reverted.read(CONFIG));
  delete config.checks.controlGap;
  await reverted.write(CONFIG, JSON.stringify(config));
  expect((await reverted.undo("learned-1")).left).toEqual([]);
});

test("a scoped record from before undo loses its item, not its section", async () => {
  const older = await setup({ toolbarLayout: { enabled: false } });
  await older.learn(oneRow, inspector);
  await dropEdit(older);
  expect((await older.undo("learned-1")).left).toEqual([
    {
      file: CONFIG,
      reason: expect.stringContaining("checks.toolbarLayout.enabled"),
    },
  ]);
  expect((await older.checks()).toolbarLayout).toEqual({
    enabled: true,
    scopes: [],
  });
});

test("undoing a confirmed candidate reopens the harvested record", async () => {
  const { project, write, files, undo } = await setup();
  const words = "The time picker chips feel cramped.";
  await write(
    LOG,
    `${JSON.stringify({
      version: 1,
      id: "learned-1",
      recordedAt: "2026-12-01T09:00:00.000Z",
      flow: "studio-lab",
      state: "editor",
      observation: words,
      kind: "observation",
      target: { file: ".idiom/flows/studio-lab.json" },
      entry: null,
      candidate: { rule: words, kind: "ruling", checkable: "judged" },
      harvest: {
        source: "escalation",
        key: "autobuild:one:esc_1",
        at: "2026-12-01T08:00:00.000Z",
        categories: ["spacing"],
      },
    })}\n`,
  );
  const before = await files();
  const confirm = () =>
    learnConfirmCommand({
      project,
      ids: ["learned-1"],
      yes: true,
      dependencies,
    });
  expect(await confirm()).toMatchObject([
    { status: "applied", kind: "ruling", by: "learned-2" },
  ]);
  expect((await undo("learned-2")).uncovered).toEqual(["learned-1"]);
  expect(await files()).toEqual(before);
  expect(await confirm()).toMatchObject([{ status: "applied" }]);
});

test("the CLI exits 2 on an unknown id and refuses --undo with an observation", async () => {
  const { project, learn } = await setup();
  await learn("the header feels loud");
  const idiom = async (...args: string[]) => {
    const output: string[] = [];
    const capture = (message: string) => output.push(message);
    const code = await run(
      ["node", "idiom", "learn", ...args, "--project", project],
      { stdout: capture, stderr: capture },
    );
    return { code, text: output.join("\n") };
  };
  const unknown = await idiom("--undo", "learned-9");
  expect(unknown.code).toBe(2);
  expect(unknown.text).toContain("unknown learned id learned-9");
  const both = await idiom("too loud", "--undo", "learned-1");
  expect(both.code).toBe(1);
  expect(both.text).toContain("choose exactly one learn mode");
  const undone = await idiom("--undo", "learned-1");
  expect(undone.code).toBe(0);
  expect(undone.text).toContain(
    "Undid learned-1 (observation) on studio-lab/editor.",
  );
});
