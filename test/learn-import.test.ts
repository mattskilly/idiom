import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { run } from "../src/cli.js";
import {
  learnDedupeCommand,
  renderLearnDedupe,
} from "../src/commands/learn-dedupe.js";
import {
  learnImportCommand,
  learnReplayCommand,
  newStateDescription,
  renderLearnImport,
  renderLearnReplay,
} from "../src/commands/learn-import.js";
import {
  learnCoveredCommand,
  learnListCommand,
  renderLearnList,
} from "../src/commands/learn-misses.js";
import { findStateCapture } from "../src/learn/capture.js";
import { nextLearnedId, nextLearnedNumber } from "../src/learn/draft.js";
import { readRunEvidence } from "../src/learn/misses.js";
import {
  type LearnedEntry,
  learnedEntrySchema,
} from "../src/schemas/learned.js";
import { studioProject } from "./stored-run-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const fixtures = resolve("test", "fixtures", "learn-import");
const first = new Date("2026-11-15T10:00:00.000Z");
const second = new Date("2026-11-15T11:00:00.000Z");

/** A studio-lab project with three states and the catalog as `misses.md`. */
type Fixture = "catalog" | "catalog-v2" | "page-builder-catalog";

async function importProject(version: Fixture = "catalog") {
  const { project } = await studioProject(directories, [
    "editor",
    "settings",
    "publish-dialog",
  ]);
  await copyFile(join(fixtures, `${version}.md`), join(project, "misses.md"));
  return project;
}

const importFile = (project: string, at = first) =>
  learnImportCommand({
    project,
    file: "misses.md",
    cwd: project,
    clock: () => at,
  });

async function useVersion(project: string, version: "catalog" | "catalog-v2") {
  await copyFile(join(fixtures, `${version}.md`), join(project, "misses.md"));
}

const logPath = (project: string) => join(project, ".idiom", "learned.jsonl");

async function records(project: string): Promise<LearnedEntry[]> {
  return (await readFile(logPath(project), "utf8"))
    .trim()
    .split("\n")
    .map((line) => learnedEntrySchema.parse(JSON.parse(line)));
}

async function proposals(project: string): Promise<Record<string, string>> {
  const directory = join(project, ".idiom", "proposals", "states");
  const names = (await readdir(directory)).sort();
  return Object.fromEntries(
    await Promise.all(
      names.map(
        async (name) =>
          [name, await readFile(join(directory, name), "utf8")] as const,
      ),
    ),
  );
}

async function optional(path: string): Promise<string | undefined> {
  return readFile(path, "utf8").catch(() => undefined);
}

/** Ids are unique and the log's line count equals its record count. */
async function expectIdsConsistent(project: string) {
  const lines = (await readFile(logPath(project), "utf8"))
    .split("\n")
    .filter((line) => line.trim() !== "");
  const ids = lines.map((line) => JSON.parse(line).id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(await nextLearnedId(project)).toBe(`learned-${ids.length + 1}`);
}

/**
 * A stored run with a captured DOM per state and these findings; with
 * `findings: undefined`, a capture-only run with no review evidence.
 */
async function storedRun(
  project: string,
  runId: string,
  states: string[],
  findings:
    | Array<{ state: string; category: string; createdAt: string }>
    | undefined,
) {
  const directory = join(project, ".idiom", "reports", runId);
  for (const state of states) {
    const tuple = join(directory, state, "desktop");
    await mkdir(tuple, { recursive: true });
    await writeFile(join(tuple, "dom.html"), "<main></main>");
    await writeFile(
      join(tuple, "metadata.json"),
      JSON.stringify({ flow: { id: "studio-lab" } }),
    );
  }
  if (findings === undefined) return;
  await writeFile(
    join(directory, "findings.json"),
    JSON.stringify(
      findings.map((finding, index) => ({
        id: `finding-${index + 1}`,
        flow: "studio-lab",
        viewport: "desktop",
        ...finding,
      })),
    ),
  );
}

test("the first import creates one observation record per row, reports every skip, and touches no config or law", async () => {
  const project = await importProject();
  const projectJson = await readFile(
    join(project, ".idiom", "project.json"),
    "utf8",
  );
  const design = await optional(join(project, "DESIGN.md"));
  const flow = await readFile(
    join(project, ".idiom", "flows", "studio-lab.json"),
    "utf8",
  );

  const result = await importFile(project);
  expect(result).toMatchObject({
    name: "misses",
    source: "misses.md",
    rows: 25,
    updated: [],
    changed: [],
    notInFile: [],
    coveredByRule: 18,
    inferred: 2,
    needNewState: 6,
  });
  expect(result.created).toHaveLength(20);
  expect(result.skipped.map((row) => [row.line, row.id, row.code])).toEqual([
    [38, undefined, "blank-id"],
    [39, "M-19", "blank-rule"],
    [40, "M-03", "duplicate-id"],
    [41, "M-20", "too-many-cells"],
    [42, undefined, "empty-row"],
  ]);
  expect(renderLearnImport(result)).toBe(
    [
      'Imported misses.md as "misses": 25 rows — 20 created, 0 updated (0 changed), 5 skipped.',
      "Covered by an existing rule: 18 of 20 (2 inferred from the rule text). Need a new state: 6 (drafts in .idiom/proposals/states/).",
      "Proposed states, most rows first:",
      "  studio-lab/layer-list-row-jump              1 row  .idiom/proposals/states/layer-list-row-jump.json",
      "  studio-lab/template-card-uneven-gap         1 row  .idiom/proposals/states/template-card-uneven-gap.json",
      "  studio-lab/colour-picker-swatche-different  1 row  .idiom/proposals/states/colour-picker-swatche-different.json",
      "  studio-lab/alignment-guide-flicker-during   1 row  .idiom/proposals/states/alignment-guide-flicker-during.json",
      "  studio-lab/asset-upload-dialog-no           1 row  .idiom/proposals/states/asset-upload-dialog-no.json",
      "  studio-lab/history-panel-no-name            1 row  .idiom/proposals/states/history-panel-no-name.json",
      "Skipped:",
      "  line 38   —     blank id",
      "  line 39   M-19  blank rule",
      "  line 40   M-03  duplicate id M-03 (first on line 22)",
      "  line 41   M-20  8 cells, header has 6; escape | in a cell as \\|",
      "  line 42   —     empty row",
      "Ignored the table on line 7 (Week | Misses): missing id, observation, rule.",
      "Next: idiom learn --list --import misses; idiom learn --replay misses",
      "Commit .idiom/learned.jsonl and .idiom/proposals/.",
    ].join("\n"),
  );

  const entries = await records(project);
  expect(entries).toHaveLength(20);
  for (const entry of entries) {
    expect(entry.kind).toBe("observation");
    expect(entry.candidate).toBeDefined();
    expect(entry.import).toMatchObject({ name: "misses", source: "misses.md" });
    expect(entry.recordedAt).toBe(first.toISOString());
    expect(entry.target).toEqual({ file: "misses.md" });
  }
  const byRow = new Map(entries.map((entry) => [entry.import?.row, entry]));
  expect(byRow.get("M-01")).toMatchObject({
    id: "learned-1",
    flow: "studio-lab",
    state: "editor",
    placement: { via: "state" },
    candidate: {
      rule: "Text meets 4.5:1 contrast against its background.",
      kind: "ruling",
      checkable: "deterministic",
    },
    import: {
      row: "M-01",
      line: 20,
      category: "Color",
      how: "`contrast`",
      state: "editor",
      checks: ["contrast"],
    },
  });
  expect(byRow.get("M-02")?.candidate).toEqual({
    rule: "The resize handles should be 8px.",
    kind: "component",
    checkable: "deterministic",
  });
  expect(byRow.get("M-02")?.import?.checks).toEqual(["component-size"]);
  expect(byRow.get("M-03")?.candidate?.kind).toBe("glossary");
  expect(byRow.get("M-03")?.import?.checks).toEqual(["copy-lint"]);
  expect(byRow.get("M-04")).toMatchObject({
    state: "settings",
    placement: { via: "state" },
  });
  expect(byRow.get("M-06")).toMatchObject({
    state: "settings",
    placement: { via: "words" },
  });
  expect(byRow.get("M-07")).toMatchObject({
    state: "publish-dialog",
    placement: { via: "words" },
  });
  expect(byRow.get("M-09")?.candidate?.checkable).toBe("reference");
  // No check named: a clear match is stored as inferred, a weak one suggested.
  expect(byRow.get("M-09")?.import).toMatchObject({
    checks: ["design-drift"],
    checksVia: "inferred",
  });
  expect(byRow.get("M-11")?.import).toMatchObject({
    checks: [],
    suggestedChecks: ["contrast"],
  });
  expect(byRow.get("M-11")?.import).not.toHaveProperty("checksVia");
  // A row that names its check gets neither.
  expect(byRow.get("M-04")?.import).not.toHaveProperty("checksVia");
  expect(byRow.get("M-04")?.import).not.toHaveProperty("suggestedChecks");
  expect(byRow.get("M-11")?.candidate?.checkable).toBe("judged");
  expect(byRow.get("M-13")?.candidate?.kind).toBe("mirrored");

  const proposed = entries.filter(
    (entry) => entry.placement?.via === "proposed",
  );
  expect(proposed.map((entry) => entry.import?.row)).toEqual([
    "M-05",
    "M-08",
    "M-09",
    "M-10",
    "M-15",
    "M-21",
  ]);
  const drafts = await proposals(project);
  expect(Object.keys(drafts)).toEqual(
    proposed.map((entry) => `${entry.state}.json`).sort(),
  );
  const stateIds = Object.values(drafts).map(
    (text) => JSON.parse(text).state.id,
  );
  expect(new Set(stateIds).size).toBe(6);
  for (const entry of proposed) {
    const draft = JSON.parse(drafts[`${entry.state}.json`] ?? "{}");
    expect(draft.state.id).toBe(entry.state);
    // The draft records the row's own words, not the state hint.
    expect(draft.observation).toBe(entry.observation);
  }

  expect(await readFile(join(project, ".idiom", "project.json"), "utf8")).toBe(
    projectJson,
  );
  expect(await optional(join(project, "DESIGN.md"))).toBe(design);
  expect(
    await readFile(join(project, ".idiom", "flows", "studio-lab.json"), "utf8"),
  ).toBe(flow);
  await expectIdsConsistent(project);
});

test("re-importing the same file updates by id and changes no bytes", async () => {
  const project = await importProject();
  await importFile(project);
  const log = await readFile(logPath(project), "utf8");
  const drafts = await proposals(project);
  const again = await importFile(project, second);
  expect(again.created).toEqual([]);
  expect(again.updated).toHaveLength(20);
  expect(again.changed).toEqual([]);
  expect(renderLearnImport(again)).toContain(
    "25 rows — 0 created, 20 updated (0 changed), 5 skipped",
  );
  expect(renderLearnImport(again)).not.toContain("Commit ");
  expect(await readFile(logPath(project), "utf8")).toBe(log);
  expect(await proposals(project)).toEqual(drafts);
  await expectIdsConsistent(project);
});

test("re-importing an edited file changes edited rows in place, creates added rows, and keeps removed ones", async () => {
  const project = await importProject();
  await importFile(project);
  const before = await records(project);
  await useVersion(project, "catalog-v2");
  const result = await importFile(project, second);
  expect(result.created).toEqual(["learned-21"]);
  expect(result.changed).toEqual(["learned-1", "learned-5"]);
  expect(result.updated).toHaveLength(19);
  expect(result.notInFile).toEqual([{ id: "learned-20", row: "M-22" }]);
  expect(renderLearnImport(result)).toContain(
    "Not in this file (kept): learned-20 (M-22)",
  );

  const after = await records(project);
  expect(after).toHaveLength(21);
  expect(after.map((entry) => entry.id)).toEqual([
    ...before.map((entry) => entry.id),
    "learned-21",
  ]);
  const one = after[0];
  expect(one).toMatchObject({
    id: "learned-1",
    recordedAt: first.toISOString(),
    observation: "The canvas text on the dark toolbar is barely legible",
    import: { row: "M-01", updatedAt: second.toISOString() },
  });
  // Re-placed on its own proposal: no -2 suffix.
  expect(after[4]).toMatchObject({
    id: "learned-5",
    state: before[4]?.state,
    placement: { via: "proposed" },
  });
  const draft = JSON.parse(
    (await proposals(project))["layer-list-row-jump.json"] ?? "{}",
  );
  expect(draft.observation).toBe("Layer list rows jump sideways when hovered");
  expect(after[19]).toEqual(before[19]);
  expect(after[20]).toMatchObject({
    import: { row: "M-23", checks: ["a11y-label"] },
    state: "publish-dialog",
  });
  // Unchanged rows are byte-identical and carry no updatedAt.
  expect(after[1]).toEqual(before[1]);
  await expectIdsConsistent(project);
});

test("a covered mark survives a re-import that changes the record", async () => {
  const project = await importProject();
  await importFile(project);
  await learnCoveredCommand({
    project,
    id: "learned-1",
    by: "contrast",
    clock: () => first,
  });
  await useVersion(project, "catalog-v2");
  await importFile(project, second);
  const [entry] = await records(project);
  expect(entry?.covered).toEqual({ by: "contrast", at: first.toISOString() });
  expect(entry?.import?.updatedAt).toBe(second.toISOString());
});

test("lines a newer Idiom wrote are preserved verbatim and keep their ids", async () => {
  const project = await importProject();
  const future = JSON.stringify({
    version: 1,
    id: "learned-1",
    kind: "from-the-future",
    shape: { anything: true },
  });
  await writeFile(logPath(project), `${future}\n`);
  const result = await importFile(project);
  expect(result.created[0]).toBe("learned-2");
  await useVersion(project, "catalog-v2");
  await importFile(project, second);
  const lines = (await readFile(logPath(project), "utf8")).split("\n");
  expect(lines[0]).toBe(future);
  expect(lines.filter((line) => line !== "")).toHaveLength(22);
});

test("with several flows, a row whose flow cannot be told is skipped as ambiguous-flow; the rest import", async () => {
  const project = await importProject();
  await writeFile(
    join(project, ".idiom", "flows", "studio-two.json"),
    JSON.stringify({
      id: "studio-two",
      title: "Studio two",
      intent: ["Second editor"],
      setup: [],
      viewports: ["desktop"],
      states: [
        {
          id: "canvas",
          description: "canvas",
          url: "/two",
          expect: { status: 200 },
        },
      ],
    }),
  );
  await writeFile(
    join(project, "misses.md"),
    [
      "| ID | Observation | Rule | State |",
      "| --- | --- | --- | --- |",
      "| B-1 | The toolbar labels feel cramped | Labels breathe | |",
      "| B-2 | The canvas handles overlap | Handles never overlap | |",
      "| B-3 | The settings are cramped | Settings breathe | settings |",
    ].join("\n"),
  );
  const result = await importFile(project);
  expect(result.skipped).toEqual([
    {
      line: 3,
      id: "B-1",
      code: "ambiguous-flow",
      reason:
        "The words do not say which flow this is about (studio-lab, studio-two); pass --flow <id> or --state <id>.",
    },
  ]);
  expect(
    result.records.map((record) => [record.row, record.flow, record.state]),
  ).toEqual([
    ["B-2", "studio-two", "canvas"],
    ["B-3", "studio-lab", "settings"],
  ]);
  await expect(
    readdir(join(project, ".idiom", "proposals", "states")),
  ).rejects.toThrow();
});

test("an ambiguous state and an unknown flow are skipped with reasons; --flow resolves the ambiguity", async () => {
  const project = await importProject();
  await writeFile(
    join(project, ".idiom", "flows", "studio-two.json"),
    JSON.stringify({
      id: "studio-two",
      title: "Studio two",
      intent: ["Second editor"],
      setup: [],
      viewports: ["desktop"],
      states: [
        {
          id: "editor",
          description: "editor",
          url: "/two",
          expect: { status: 200 },
        },
      ],
    }),
  );
  await writeFile(
    join(project, "misses.md"),
    [
      "| ID | Observation | Rule | State |",
      "| --- | --- | --- | --- |",
      "| A-1 | Handles overlap | Handles never overlap | editor |",
      "| A-2 | Text is clipped | Text is never clipped | ghost/editor |",
      "| A-3 | The settings are cramped | Settings breathe | studio-two/editor |",
    ].join("\n"),
  );
  const result = await importFile(project);
  expect(result.skipped).toEqual([
    {
      line: 3,
      id: "A-1",
      code: "ambiguous-state",
      reason:
        "state editor is declared by studio-lab, studio-two; pass --flow or write flow/state",
    },
    {
      line: 4,
      id: "A-2",
      code: "unknown-flow",
      reason: 'unknown flow "ghost" in state ghost/editor',
    },
  ]);
  expect(result.records).toEqual([
    expect.objectContaining({
      row: "A-3",
      flow: "studio-two",
      state: "editor",
      via: "state",
    }),
  ]);
  const scoped = await learnImportCommand({
    project,
    cwd: project,
    file: "misses.md",
    flow: "studio-lab",
    clock: () => second,
  });
  expect(scoped.created).toHaveLength(1);
  expect(scoped.records[0]).toMatchObject({
    row: "A-1",
    flow: "studio-lab",
    state: "editor",
  });
});

test("--list --import filters to the import and shows each record's import and checks", async () => {
  const project = await importProject();
  await importFile(project);
  await writeFile(
    join(project, "other.md"),
    "| ID | Observation | Rule |\n| - | - | - |\n| O-1 | Something else | Another rule |\n",
  );
  await learnImportCommand({
    project,
    cwd: project,
    file: "other.md",
    clock: () => first,
  });

  const all = await learnListCommand({ project });
  expect(all.statuses).toHaveLength(21);
  const result = await learnListCommand({
    project,
    cwd: project,
    importName: "misses",
  });
  expect(result.importName).toBe("misses");
  expect(result.statuses).toHaveLength(20);
  // The file path names the same import.
  expect(
    (await learnListCommand({ project, cwd: project, importName: "misses.md" }))
      .statuses,
  ).toHaveLength(20);
  const text = renderLearnList(result, second);
  const lines = text.split("\n");
  expect(lines[0]).toBe(
    'learned-1  open  studio-lab/editor (state matched)  observation  import misses#M-01  checks contrast  "The canvas text on the dark toolbar is hard to read"',
  );
  expect(lines[4]).toBe(
    'learned-5  open  studio-lab/layer-list-row-jump (state proposed: .idiom/proposals/states/layer-list-row-jump.json)  observation  import misses#M-05  checks interaction-shift  "Layer list rows jump when hovered"',
  );
  expect(lines.at(-1)).toBe(
    "Import misses: 20 records, 0 covered, 20 open, 6 need a new state.",
  );
  await expect(
    learnListCommand({ project, cwd: project, importName: "nope" }),
  ).rejects.toThrow(
    'no imported records named "nope"; known imports: misses, other',
  );
});

test("list coverage counts a finding whose category is a check the row names, after it was recorded", async () => {
  const project = await importProject();
  await importFile(project);
  await storedRun(
    project,
    "2026-11-15T09-00-00-000Z",
    ["editor"],
    [
      {
        state: "editor",
        category: "contrast",
        createdAt: "2026-11-15T09:00:00.000Z",
      },
    ],
  );
  let statuses = (await learnListCommand({ project })).statuses;
  expect(statuses[0]?.status).toBe("open");
  await storedRun(
    project,
    "2026-11-15T12-00-00-000Z",
    ["editor", "settings"],
    [
      {
        state: "editor",
        category: "contrast",
        createdAt: "2026-11-15T12:00:00.000Z",
      },
      // Not a check the settings rows name.
      {
        state: "settings",
        category: "motion",
        createdAt: "2026-11-15T12:00:00.000Z",
      },
    ],
  );
  statuses = (await learnListCommand({ project })).statuses;
  expect(statuses[0]).toMatchObject({
    status: "covered",
    via: "run",
    rule: "contrast",
    runId: "2026-11-15T12-00-00-000Z",
    coverage: "rule",
  });
  expect(statuses.filter((status) => status.status === "covered")).toHaveLength(
    1,
  );
});

test("replay reads the latest capture of each record's state and counts what its findings catch", async () => {
  const project = await importProject();
  await importFile(project);
  const older = "2026-11-14T12-00-00-000Z";
  const newer = "2026-11-15T12-00-00-000Z";
  await storedRun(
    project,
    older,
    ["editor", "settings"],
    [
      {
        state: "editor",
        category: "contrast",
        createdAt: "2026-11-14T12:00:00.000Z",
      },
      {
        state: "settings",
        category: "target-size",
        createdAt: "2026-11-14T12:00:00.000Z",
      },
    ],
  );
  // The newer editor capture no longer has the contrast finding.
  await storedRun(
    project,
    newer,
    ["editor"],
    [
      {
        state: "editor",
        category: "glyph-icon",
        createdAt: "2026-11-15T12:00:00.000Z",
      },
    ],
  );
  // Folders that are not complete runs are skipped, never validated.
  const reports = join(project, ".idiom", "reports");
  await mkdir(join(reports, ".cache"), { recursive: true });
  await mkdir(join(reports, "my notes", "editor", "desktop"), {
    recursive: true,
  });
  const unfinished = "2026-11-16T12-00-00-000Z";
  await storedRun(
    project,
    unfinished,
    ["editor"],
    [
      {
        state: "editor",
        category: "contrast",
        createdAt: "2026-11-16T12:00:00.000Z",
      },
    ],
  );
  await writeFile(
    join(reports, unfinished, "run.json"),
    JSON.stringify({ version: 1, status: "interrupted", runId: unfinished }),
  );
  const log = await readFile(logPath(project), "utf8");
  const summaries = join(project, ".summaries");
  const result = await learnReplayCommand({
    project,
    cwd: project,
    importName: "misses",
    summaryDirectory: summaries,
    clock: () => new Date("2026-11-20T09:00:00.000Z"),
  });
  expect(await readFile(logPath(project), "utf8")).toBe(log);
  // A counts-only summary, newest per import; no row text, ids or names.
  const recorded = await readFile(join(summaries, "replay.json"), "utf8");
  expect(JSON.parse(recorded)).toEqual({
    version: 1,
    imports: {
      misses: {
        at: "2026-11-20T09:00:00.000Z",
        idiomVersion: expect.any(String),
        total: 20,
        captured: result.measured,
        caught: 2,
        missed: result.missed,
        needsCapability: result.unmeasured,
      },
    },
  });
  for (const text of ["M-0", "studio-lab", "editor", "contrast", older, newer])
    expect(recorded).not.toContain(text);
  await learnReplayCommand({
    project,
    cwd: project,
    importName: "misses",
    summaryDirectory: summaries,
    clock: () => new Date("2026-11-21T09:00:00.000Z"),
  });
  const again = JSON.parse(
    await readFile(join(summaries, "replay.json"), "utf8"),
  );
  expect(Object.keys(again.imports)).toEqual(["misses"]);
  expect(again.imports.misses.at).toBe("2026-11-21T09:00:00.000Z");
  // A summary that cannot be written changes nothing about the replay.
  const blocked = join(project, ".blocked");
  await writeFile(blocked, "");
  expect(
    await learnReplayCommand({
      project,
      cwd: project,
      importName: "misses",
      summaryDirectory: blocked,
    }),
  ).toEqual(result);
  expect(result).toMatchObject({
    name: "misses",
    total: 20,
    caught: 2,
    measured: result.caught + result.missed,
  });
  expect(result.caught + result.missed + result.unmeasured).toBe(result.total);
  expect(
    Object.values(result.unmeasuredBy).reduce((sum, count) => sum + count, 0),
  ).toBe(result.unmeasured);
  expect(result.runs).toEqual({ "studio-lab": [newer, older] });
  expect(result.newestRuns).toEqual({ "studio-lab": newer });
  const byRow = new Map(result.records.map((record) => [record.row, record]));
  expect(byRow.get("M-01")).toMatchObject({
    status: "missed",
    detail: `no contrast finding in run ${newer}`,
    runId: newer,
  });
  expect(byRow.get("M-04")).toMatchObject({
    status: "caught",
    check: "target-size",
    runId: older,
  });
  expect(byRow.get("M-22")).toMatchObject({
    status: "caught",
    check: "glyph-icon",
    runId: newer,
  });
  expect(byRow.get("M-11")).toMatchObject({
    status: "unmeasured",
    reason: "no-check",
    detail: "no check named; candidates: contrast",
  });
  expect(byRow.get("M-08")).toMatchObject({
    status: "unmeasured",
    reason: "proposed",
    detail:
      "state proposed but not added (.idiom/proposals/states/template-card-uneven-gap.json)",
  });
  expect(byRow.get("M-03")).toMatchObject({
    status: "unmeasured",
    reason: "no-run",
    detail: "no reviewed run captured this state",
  });
  const text = renderLearnReplay(result);
  expect(text.split("\n")[0]).toMatch(
    /^Replay "misses": caught 2, missed \d+, unmeasured \d+ of 20\. Catch rate \d+% of \d+ measured\.$/,
  );
  expect(text).not.toContain("latest checks catch");
  expect(text).toMatch(
    /^ {2}caught {6}learned-4 +M-04 +studio-lab\/settings +target-size \(run 2026-11-14T12-00-00-000Z\)$/m,
  );
  expect(text).toMatch(
    /^ {2}unmeasured {2}learned-8 +M-08 +studio-lab\/template-card-uneven-gap +state proposed but not added/m,
  );
  expect(text).toMatch(
    /^ {2}capture-run +\d+ {2}capture the flow: idiom check studio-lab; rows M-03, /m,
  );
  expect(text).toContain(`Read runs: studio-lab ${newer}, ${older}`);
  expect(text).toContain(
    "idiom review <flow> --from <run> --deterministic-only",
  );
});

test("replay hand count: a deleted newest run, a capture-only run and an undeclared state are never counted as missed", async () => {
  const project = await importProject();
  await importFile(project);
  // publish-dialog is no longer declared.
  const flowPath = join(project, ".idiom", "flows", "studio-lab.json");
  const flow = JSON.parse(await readFile(flowPath, "utf8"));
  flow.states = flow.states.filter(
    (state: { id: string }) => state.id !== "publish-dialog",
  );
  await writeFile(flowPath, JSON.stringify(flow));
  const r1 = "2026-11-14T12-00-00-000Z";
  const r2 = "2026-11-15T12-00-00-000Z";
  const r3 = "2026-11-16T12-00-00-000Z";
  await storedRun(
    project,
    r1,
    ["editor", "settings"],
    [
      {
        state: "editor",
        category: "contrast",
        createdAt: "2026-11-14T12:00:00.000Z",
      },
      {
        state: "settings",
        category: "target-size",
        createdAt: "2026-11-14T12:00:00.000Z",
      },
    ],
  );
  // The editor's newest reviewed run would catch M-22 and miss M-01, but it
  // has been deleted.
  await storedRun(
    project,
    r2,
    ["editor"],
    [
      {
        state: "editor",
        category: "glyph-icon",
        createdAt: "2026-11-15T12:00:00.000Z",
      },
    ],
  );
  await rm(join(project, ".idiom", "reports", r2), { recursive: true });
  // Newest of all: captured the editor but was never reviewed.
  await storedRun(project, r3, ["editor"], undefined);

  const result = await learnReplayCommand({
    project,
    cwd: project,
    importName: "misses",
  });
  // Hand count from catalog.md's 20 imported rows and their placements.
  expect(
    Object.fromEntries(
      result.records.map((record) => [
        record.row,
        record.reason === undefined
          ? record.status
          : `${record.status}/${record.reason}`,
      ]),
    ),
  ).toEqual({
    "M-01": "caught",
    "M-02": "missed",
    "M-03": "unmeasured/undeclared",
    "M-04": "caught",
    "M-05": "unmeasured/proposed",
    "M-06": "missed",
    "M-07": "unmeasured/undeclared",
    "M-08": "unmeasured/proposed",
    "M-09": "unmeasured/proposed",
    "M-10": "unmeasured/proposed",
    "M-11": "unmeasured/no-check",
    "M-12": "missed",
    "M-13": "missed",
    "M-14": "unmeasured/no-check",
    "M-15": "unmeasured/proposed",
    "M-16": "unmeasured/undeclared",
    "M-17": "missed",
    "M-18": "missed",
    "M-21": "unmeasured/proposed",
    "M-22": "missed",
  });
  expect(result).toMatchObject({
    total: 20,
    caught: 2,
    missed: 7,
    unmeasured: 11,
    measured: 9,
    unmeasuredBy: { "no-run": 0, proposed: 6, undeclared: 3, "no-check": 2 },
    byChecks: {
      named: { total: 16, caught: 2, missed: 7, unmeasured: 7 },
      inferred: { total: 2, caught: 0, missed: 0, unmeasured: 2 },
    },
    unmeasuredByNext: {
      "capture-run": 0,
      "declare-state": 9,
      "name-check": 2,
      "capability-missing": 0,
    },
  });
  expect(result.catchRate).toBeCloseTo(2 / 9);
  expect(result.runs).toEqual({ "studio-lab": [r1] });
  expect(result.newestRuns).toEqual({ "studio-lab": r1 });
  const text = renderLearnReplay(result);
  expect(text.split("\n").slice(0, 5)).toEqual([
    'Replay "misses": caught 2, missed 7, unmeasured 11 of 20. Catch rate 22% of 9 measured.',
    "Named checks: caught 2, missed 7, unmeasured 7 of 16. Inferred from rule text: caught 0, missed 0, unmeasured 2 of 2.",
    "Unmeasured, by next step:",
    "  declare-state  9  add the state to its flow (drafts in .idiom/proposals/states/): studio-lab/publish-dialog, studio-lab/layer-list-row-jump, studio-lab/template-card-uneven-gap, …; rows M-03, M-05, M-07, …",
    "  name-check     2  put a check id in the table's check column and re-import; rows M-11, M-14",
  ]);
  expect(text).toContain(`Read runs: studio-lab ${r1}`);
  expect(text).toContain(`Newest reviewed run: studio-lab ${r1}`);
  expect(text).not.toContain(r3);
});

test("replay counts inferred checks like named ones and says what would make each other row measurable", async () => {
  const project = await importProject();
  await writeFile(
    join(project, "misses.md"),
    [
      "| id | observation | rule | check id | state |",
      "| --- | --- | --- | --- | --- |",
      "| N-1 | Grey labels | Labels are easy to read | contrast | editor |",
      "| N-2 | Fiddly icons | Touch targets must be at least 44px | | editor |",
      "| N-3 | The zoom value jitters | Changing numbers use tabular figures | | editor |",
      "| N-4 | Fiddly icons | Touch targets must be at least 44px | | settings |",
      "| N-5 | Fiddly icons | Touch targets must be at least 44px | | NEW: crop mode |",
      "| N-6 | Off by a bit | A label is centred on the control it names | | editor |",
      ...["A", "B", "C", "D"].map(
        (row) =>
          `| N-${row} | It snaps back | Dragging a block should show a drop indicator | | editor |`,
      ),
    ].join("\n"),
  );
  await importFile(project);
  const runId = "2026-11-15T12-00-00-000Z";
  await storedRun(
    project,
    runId,
    ["editor"],
    ["contrast", "target-size"].map((category) => ({
      state: "editor",
      category,
      createdAt: "2026-11-15T12:00:00.000Z",
    })),
  );
  const replay = () =>
    learnReplayCommand({ project, cwd: project, importName: "misses" });
  const result = await replay();
  const steps = result.records.map((record) => [
    record.row,
    record.next ?? record.status,
    record.checksVia,
  ]);
  expect(steps).toEqual([
    ["N-1", "caught", "named"],
    ["N-2", "caught", "inferred"],
    ["N-3", "missed", "inferred"],
    ["N-4", "capture-run", "inferred"],
    ["N-5", "declare-state", "inferred"],
    ["N-6", "name-check", undefined],
    ["N-A", "capability-missing", undefined],
    ["N-B", "capability-missing", undefined],
    ["N-C", "capability-missing", undefined],
    ["N-D", "capability-missing", undefined],
  ]);
  expect(result).toMatchObject({
    byChecks: {
      named: { total: 1, caught: 1, missed: 0, unmeasured: 0 },
      inferred: { total: 4, caught: 1, missed: 1, unmeasured: 2 },
    },
    measurableByAddingStates: 1,
    needCapability: 4,
  });
  expect(result.records[5]?.suggestedChecks).toEqual([
    "a11y-label",
    "text-centering",
  ]);
  const proposed = result.records[4];
  const lines = renderLearnReplay(result).split("\n");
  expect(lines.slice(1, 7)).toEqual([
    "Named checks: caught 1, missed 0, unmeasured 0 of 1. Inferred from rule text: caught 1, missed 1, unmeasured 2 of 4.",
    "Unmeasured, by next step:",
    "  capture-run         1  capture the flow: idiom check studio-lab; rows N-4",
    `  declare-state       1  add the state to its flow (drafts in .idiom/proposals/states/): studio-lab/${proposed?.state}; rows N-5`,
    "  name-check          1  put a check id in the table's check column and re-import; rows N-6",
    "  capability-missing  4  no check covers these rules yet; rows N-A, N-B, N-C, …",
  ]);
  expect(lines.at(-1)).toBe(
    "Adding the missing states would make 1 row measurable; 4 rows need a capability Idiom lacks.",
  );

  // A log written before inference: candidates are worked out, not measured.
  const old = (await records(project)).map((entry) => {
    if (entry.import === undefined || entry.import.row === "N-1") return entry;
    const { checksVia: _, suggestedChecks: __, ...rest } = entry.import;
    return { ...entry, import: { ...rest, checks: [] } };
  });
  await writeFile(
    logPath(project),
    `${old.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
  );
  const before = await replay();
  expect(before).toMatchObject({ caught: 1, missed: 0, needCapability: 4 });
  expect(before.records[2]).toMatchObject({
    next: "name-check",
    suggestedChecks: ["numeric-align"],
    detail: "no check named; candidates: numeric-align; re-import to store it",
  });
  expect(before.records[5]?.suggestedChecks).toEqual([
    "a11y-label",
    "text-centering",
  ]);
  expect((await importFile(project, second)).changed).toHaveLength(5);
  expect((await replay()).caught).toBe(2);
});

test("a state whose only run is capture-only is unmeasured, and an older reviewed run measures it", async () => {
  const project = await importProject();
  await importFile(project);
  const older = "2026-11-14T12-00-00-000Z";
  const newer = "2026-11-15T12-00-00-000Z";
  await storedRun(project, newer, ["settings"], undefined);
  const replay = () =>
    learnReplayCommand({ project, cwd: project, importName: "misses" });
  let byRow = new Map(
    (await replay()).records.map((record) => [record.row, record]),
  );
  expect(byRow.get("M-04")).toMatchObject({
    status: "unmeasured",
    reason: "no-run",
  });
  await storedRun(
    project,
    older,
    ["settings"],
    [
      {
        state: "settings",
        category: "target-size",
        createdAt: "2026-11-14T12:00:00.000Z",
      },
    ],
  );
  const result = await replay();
  byRow = new Map(result.records.map((record) => [record.row, record]));
  expect(byRow.get("M-04")).toMatchObject({
    status: "caught",
    runId: older,
  });
  expect(byRow.get("M-06")).toMatchObject({ status: "missed", runId: older });
  expect(result.newestRuns).toEqual({ "studio-lab": older });
});

test("findStateCapture skips a whole run the caller rejects, and readRunEvidence says when a run is not reviewable", async () => {
  const project = await importProject();
  const older = "2026-11-14T12-00-00-000Z";
  const newer = "2026-11-15T12-00-00-000Z";
  await storedRun(project, older, ["editor"], []);
  await storedRun(project, newer, ["editor"], []);
  // A second viewport in the rejected run must not be returned either.
  const tablet = join(project, ".idiom", "reports", newer, "editor", "tablet");
  await mkdir(tablet, { recursive: true });
  await writeFile(join(tablet, "dom.html"), "<main></main>");
  await writeFile(
    join(tablet, "metadata.json"),
    JSON.stringify({ flow: { id: "studio-lab" } }),
  );
  const options = {
    projectDirectory: project,
    flow: "studio-lab",
    state: "editor",
    viewports: ["desktop"],
    colorScheme: "light",
  };
  expect((await findStateCapture(options))?.runId).toBe(newer);
  const seen: string[] = [];
  const capture = await findStateCapture({
    ...options,
    accept: async (runId) => {
      seen.push(runId);
      return runId !== newer;
    },
  });
  expect(capture?.runId).toBe(older);
  expect(seen).toEqual([newer, older]);

  const reports = join(project, ".idiom", "reports");
  expect(await readRunEvidence(join(reports, "gone"), "gone")).toBeUndefined();
  expect(await readRunEvidence(join(reports, older), older)).toEqual([]);
  await storedRun(project, "capture-only", ["editor"], undefined);
  expect(
    await readRunEvidence(join(reports, "capture-only"), "capture-only"),
  ).toBeUndefined();
  const digested = join(reports, "digested");
  await mkdir(digested, { recursive: true });
  await writeFile(join(digested, "digest.json"), JSON.stringify(DIGEST_RECORD));
  expect(await readRunEvidence(digested, "digested")).toEqual([
    expect.objectContaining({
      flow: "studio-lab",
      state: "editor",
      category: "contrast",
      runId: "digested",
    }),
  ]);
});

/** A minimal valid digest record with one contrast occurrence on the editor. */
const DIGEST_RECORD = {
  version: 1,
  flow: "studio-lab",
  runId: "digested",
  completedAt: "2026-11-15T12:00:00.000Z",
  commit: "abc123",
  dirty: false,
  reportPath: ".idiom/reports/digested/report.html",
  configHash: "hash",
  scope: "full",
  coverage: { selected: 1, captured: ["editor/desktop"], problems: [] },
  occurrences: [
    {
      id: "finding-1",
      fingerprint: "fp",
      where: "editor/desktop",
      state: "editor",
      viewport: "desktop",
      category: "contrast",
      severity: "major",
      problem: "low contrast",
      disposition: "open",
      score: 1,
      impactReasons: [],
    },
  ],
};

async function cli(project: string, args: string[]) {
  const output: string[] = [];
  const errors: string[] = [];
  const code = await run(["node", "idiom", ...args, "--project", project], {
    cwd: project,
    stdout: (message) => output.push(message),
    stderr: (message) => errors.push(message),
    learn: { clock: () => first },
  });
  return { code, text: output.join(""), error: errors.join("") };
}

test("learn CLI imports, lists by import, replays, prints JSON, and rejects conflicting modes", async () => {
  const project = await importProject();
  const imported = await cli(project, ["learn", "--import", "misses.md"]);
  expect(imported.code).toBe(0);
  expect(imported.text).toContain(
    'Imported misses.md as "misses": 25 rows — 20 created, 0 updated (0 changed), 5 skipped.',
  );
  const json = await cli(project, [
    "learn",
    "--import",
    "misses.md",
    "--json",
    "--yes",
  ]);
  expect(json.code).toBe(0);
  expect(JSON.parse(json.text)).toMatchObject({
    name: "misses",
    created: [],
    changed: [],
  });

  const listed = await cli(project, ["learn", "--list", "--import", "misses"]);
  expect(listed.text).toContain(
    "Import misses: 20 records, 0 covered, 20 open, 6 need a new state.",
  );
  const listedJson = JSON.parse(
    (await cli(project, ["learn", "--list", "--import", "misses", "--json"]))
      .text,
  );
  expect(listedJson.importName).toBe("misses");
  expect(listedJson.statuses[0].entry.import.row).toBe("M-01");

  // With no runs at all, nothing is measured: exit 1, never "catch 0 of".
  const replay = await cli(project, ["learn", "--replay", "misses"]);
  expect(replay.code).toBe(1);
  expect(replay.text).toContain(
    'Replay "misses": nothing measured — all 20 records are unmeasured.',
  );
  expect(replay.text).toContain("Unmeasured, by next step:");
  expect(replay.text).toMatch(
    /capture-run +12 {2}capture the flow: idiom check studio-lab/,
  );
  expect(replay.text).not.toContain("catch 0 of");
  expect(replay.error).toContain(
    'Error: replay of "misses" measured none of its 20 records (no reviewed run 12, state proposed but not added 6, state not declared in any flow 0, no check named 2); see the reasons above',
  );
  const replayJson = await cli(project, [
    "learn",
    "--replay",
    "misses",
    "--json",
  ]);
  expect(replayJson.code).toBe(1);
  expect(JSON.parse(replayJson.text)).toMatchObject({
    total: 20,
    caught: 0,
    missed: 0,
    unmeasured: 20,
    measured: 0,
    catchRate: null,
    unmeasuredBy: { "no-run": 12, proposed: 6, undeclared: 0, "no-check": 2 },
  });

  for (const [args, message] of [
    [
      ["learn", "--import", "misses.md", "--list", "--replay", "misses"],
      "choose exactly one learn mode",
    ],
    [
      ["learn", "the dots should be 8px", "--import", "misses.md"],
      "--import <file.md>, --replay <import>, --dedupe <import>, --undo <id>, --corrections",
    ],
    [
      ["learn", "--import", "misses.md", "--state", "editor"],
      "--state applies only to an observation, not with --import",
    ],
    [
      ["learn", "--replay", "misses", "--ruling", "--wording", "x"],
      "--ruling, --wording apply only to an observation, not with --replay",
    ],
    [
      ["learn", "--list", "--screenshot", "a.png"],
      "--screenshot applies only to an observation, not with --list",
    ],
    [
      ["learn", "--covered", "learned-1", "--by", "x", "--json"],
      "--json requires --list, --harvest, --feedback, --import <file.md>, --replay or an observation",
    ],
  ] as const) {
    const result = await cli(project, [...args]);
    expect(result.code).not.toBe(0);
    expect(result.error).toContain(message);
  }
});

test("a page builder's catalog in its own headers imports one record per row; NEW: states draft what they say", async () => {
  const project = await importProject("page-builder-catalog");
  const result = await importFile(project);
  expect(result).toMatchObject({
    rows: 21,
    updated: [],
    changed: [],
    needNewState: 5,
  });
  expect(result.created).toHaveLength(19);
  expect(result.rows).toBe(result.created.length + result.skipped.length);
  expect(renderLearnImport(result)).toBe(
    [
      'Imported misses.md as "misses": 21 rows — 19 created, 0 updated (0 changed), 2 skipped.',
      "Covered by an existing rule: 8 of 19 (2 inferred from the rule text). Need a new state: 5 (drafts in .idiom/proposals/states/).",
      "Proposed states, most rows first:",
      "  studio-lab/text-block-inline-editor       1 row  .idiom/proposals/states/text-block-inline-editor.json",
      "  studio-lab/empty-canva                    1 row  .idiom/proposals/states/empty-canva.json",
      "  studio-lab/publish-dialog-failed-publish  1 row  .idiom/proposals/states/publish-dialog-failed-publish.json",
      "  studio-lab/layers-panel                   1 row  .idiom/proposals/states/layers-panel.json",
      "  studio-lab/link-popover-open-near         1 row  .idiom/proposals/states/link-popover-open-near.json",
      "Skipped:",
      "  line 37   PB-012  blank rule",
      "  line 42   PB-013  duplicate id PB-013 (first on line 38)",
      "Ignored the table on line 10 (id | ruling | date): missing observation, rule.",
      "Ignored the table on line 17 (state | description): missing id, rule.",
      "Next: idiom learn --list --import misses; idiom learn --replay misses",
      "Commit .idiom/learned.jsonl and .idiom/proposals/.",
    ].join("\n"),
  );
  expect(result.records[0]).toMatchObject({
    row: "PB-001",
    surface: "Editor toolbar",
    state: "editor",
  });

  const entries = await records(project);
  expect(entries).toHaveLength(19);
  const byRow = new Map(entries.map((entry) => [entry.import?.row, entry]));
  // Rows marked † import as written, one record each.
  expect(["PB-004†", "PB-010†", "PB-014†"].every((row) => byRow.has(row))).toBe(
    true,
  );
  expect(byRow.get("PB-001")?.import).toMatchObject({
    surface: "Editor toolbar",
    date: "2026-09-14",
    rowSource: "director",
    state: "editor",
    checks: ["contrast"],
  });
  expect(byRow.get("PB-005")).toMatchObject({
    state: "settings",
    placement: { via: "state" },
  });

  const drafts = await proposals(project);
  const fresh: Array<[string, string, string]> = [
    [
      "PB-007",
      "text-block-inline-editor",
      "A text block with the inline editor open.",
    ],
    ["PB-008", "empty-canva", "Empty canvas."],
    // Shares "publish dialog" with a declared state, still a new state.
    [
      "PB-009",
      "publish-dialog-failed-publish",
      "Publish dialog with a failed publish error.",
    ],
    [
      "PB-018",
      "link-popover-open-near",
      "Link popover open near the right edge.",
    ],
  ];
  for (const [row, state, description] of fresh) {
    const entry = byRow.get(row);
    expect(entry).toMatchObject({ state, placement: { via: "proposed" } });
    expect(entry?.import?.state).toMatch(/^NEW: /);
    const draft = JSON.parse(drafts[`${state}.json`] ?? "{}");
    expect(draft.state).toMatchObject({ id: state, description });
    expect(draft.observation).toBe(entry?.observation);
  }

  const again = await importFile(project, second);
  expect(again.created).toEqual([]);
  expect(again.updated).toHaveLength(19);
  expect(again.changed).toEqual([]);
  expect((await records(project)).map((entry) => entry.state)).toEqual(
    entries.map((entry) => entry.state),
  );
  expect(await proposals(project)).toEqual(drafts);

  const lines = renderLearnList(
    await learnListCommand({ project, cwd: project, importName: "misses" }),
    second,
  ).split("\n");
  expect(lines[0]).toBe(
    'learned-1  open  studio-lab/editor (state matched)  observation  import misses#PB-001  surface Editor toolbar  checks contrast  "Grey icon labels on the dark toolbar are hard to read"',
  );
  expect(lines.at(-1)).toBe(
    "Import misses: 19 records, 0 covered, 19 open, 5 need a new state.",
  );
  await expectIdsConsistent(project);
});

type SurfaceRow = [id: string, surface: string, seen: string, state?: string];

/** Import `misses.md` rewritten with these rows. */
async function importSurfaces(
  project: string,
  rows: SurfaceRow[],
  header = "Surface",
  at = first,
) {
  await writeFile(
    join(project, "misses.md"),
    [
      `| id | ${header} | observation | rule | idiom state |`,
      "| --- | --- | --- | --- | --- |",
      ...rows.map(
        ([id, surface, seen, state = ""]) =>
          `| ${id} | ${surface} | ${seen} | Keep it even | ${state} |`,
      ),
    ].join("\n"),
  );
  return importFile(project, at);
}

const drawerRows: SurfaceRow[] = [
  ["D-1", "AI drawer", "Header is 48px tall"],
  ["D-2", "AI drawer", "Corners are rounded"],
  ["D-3", "AI drawer", "Smaller text than elsewhere"],
];

test.each(["Surface", "Screen", "PAGE"])(
  "a proposed state is named by the NEW: description, then the %s column, then the observation",
  async (header) => {
    const project = await importProject();
    const result = await importSurfaces(
      project,
      [
        ["S-1", "AI drawer", "Rows jump", "NEW: drag in progress"],
        ["S-2", "The user's menu", "Rows jump"],
        ["S-3", "—", "Tooltip arrow points sideways"],
      ],
      header,
    );
    expect(result.proposals).toEqual([
      {
        flow: "studio-lab",
        state: "drag-progress",
        path: ".idiom/proposals/states/drag-progress.json",
        rows: ["S-1"],
      },
      expect.objectContaining({ state: "the-users-menu", rows: ["S-2"] }),
      expect.objectContaining({
        state: "tooltip-arrow-point-sideway",
        rows: ["S-3"],
      }),
    ]);
  },
);

test("rows on one surface share one draft, unique against declared states, and the summary lists the most rows first", async () => {
  const project = await importProject();
  const result = await importSurfaces(project, [
    ["I-1", "Inspector", "Fields are uneven"],
    // `settings` is declared, but nothing in the words names it.
    ["T-1", "Settings", "Toggles are uneven"],
    ["T-2", "Settings", "Labels are faint"],
    ...drawerRows,
  ]);
  expect(result.needNewState).toBe(6);
  expect(result.proposals.map(({ state, rows }) => [state, rows])).toEqual([
    ["ai-drawer", ["D-1", "D-2", "D-3"]],
    ["settings-2", ["T-1", "T-2"]],
    ["inspector", ["I-1"]],
  ]);
  expect(renderLearnImport(result)).toContain(
    [
      "Proposed states, most rows first:",
      "  studio-lab/ai-drawer   3 rows  .idiom/proposals/states/ai-drawer.json",
      "  studio-lab/settings-2  2 rows  .idiom/proposals/states/settings-2.json",
      "  studio-lab/inspector   1 row   .idiom/proposals/states/inspector.json",
      "",
    ].join("\n"),
  );
  const drafts = await proposals(project);
  expect(Object.keys(drafts)).toEqual([
    "ai-drawer.json",
    "inspector.json",
    "settings-2.json",
  ]);
  expect(JSON.parse(drafts["ai-drawer.json"] ?? "{}")).toMatchObject({
    learned: "learned-4",
    state: { id: "ai-drawer", description: "AI drawer." },
    rows: [
      { learned: "learned-4", row: "D-1", observation: "Header is 48px tall" },
      { learned: "learned-5", row: "D-2" },
      { learned: "learned-6", row: "D-3" },
    ],
  });

  const log = await readFile(logPath(project), "utf8");
  expect((await importFile(project, second)).changed).toEqual([]);
  expect(await readFile(logPath(project), "utf8")).toBe(log);
  expect(await proposals(project)).toEqual(drafts);
});

test("a re-import adds a row to its surface's draft, moves a row whose surface changed, and removes a draft no record uses", async () => {
  const project = await importProject();
  await importSurfaces(project, drawerRows);
  const before = await records(project);
  const added: SurfaceRow = ["D-4", "AI drawer", "Close icon is off centre"];
  const joined = await importSurfaces(project, [...drawerRows, added]);
  expect(joined.changed).toEqual([]);
  expect(joined.proposals).toEqual([
    expect.objectContaining({
      state: "ai-drawer",
      rows: ["D-1", "D-2", "D-3", "D-4"],
    }),
  ]);
  expect((await records(project)).slice(0, 3)).toEqual(before);

  const draftRows = async () =>
    Object.fromEntries(
      Object.entries(await proposals(project)).map(([name, text]) => [
        name,
        JSON.parse(text).rows.map((row: { row: string }) => row.row),
      ]),
    );
  const moveTo = (surface: string, ids: string[]) =>
    [...drawerRows, added].map(
      ([id, from, seen]): SurfaceRow => [
        id,
        ids.includes(id) ? surface : from,
        seen,
      ],
    );
  await importSurfaces(project, moveTo("Inspector", ["D-1"]));
  expect(await draftRows()).toEqual({
    "ai-drawer.json": ["D-2", "D-3", "D-4"],
    "inspector.json": ["D-1"],
  });

  // A record outside this import still uses the draft: it stays.
  const all = moveTo("Inspector", ["D-1", "D-2", "D-3", "D-4"]);
  const log = await readFile(logPath(project), "utf8");
  const { import: _, ...other } = (await records(project))[1] as LearnedEntry;
  await writeFile(
    logPath(project),
    `${log}${JSON.stringify({ ...other, id: "learned-5" })}\n`,
  );
  await importSurfaces(project, all);
  expect(Object.keys(await draftRows())).toEqual([
    "ai-drawer.json",
    "inspector.json",
  ]);

  await importSurfaces(project, moveTo("Canvas", ["D-1", "D-2", "D-3", "D-4"]));
  expect(Object.keys(await draftRows())).toEqual([
    "ai-drawer.json",
    "canvas.json",
  ]);
});

test("a row an earlier version named after its observation keeps that draft until the file is deleted, then takes its surface's name", async () => {
  const project = await importProject();
  await importSurfaces(project, drawerRows.slice(0, 1));
  await learnCoveredCommand({
    project,
    id: "learned-1",
    by: "contrast",
    clock: () => first,
  });
  const states = join(project, ".idiom", "proposals", "states");
  const [entry] = await records(project);
  const old = ".idiom/proposals/states/learned-1.json";
  await writeFile(
    logPath(project),
    `${JSON.stringify({ ...entry, state: "header-48px-tall", placement: { via: "proposed", proposal: old } })}\n`,
  );
  await rm(join(states, "ai-drawer.json"));
  await writeFile(
    join(project, old),
    JSON.stringify({ learned: "learned-1", state: { id: "header-48px-tall" } }),
  );
  expect((await importFile(project, second)).changed).toEqual([]);

  await rm(join(project, old));
  expect((await importFile(project, second)).changed).toEqual(["learned-1"]);
  expect(await records(project)).toEqual([
    expect.objectContaining({
      id: "learned-1",
      state: "ai-drawer",
      covered: { by: "contrast", at: first.toISOString() },
    }),
  ]);
  expect(Object.keys(await proposals(project))).toEqual(["ai-drawer.json"]);
});

test("a NEW: state cell names its description; anything else does not", () => {
  expect(newStateDescription("NEW: inline editor open")).toBe(
    "inline editor open",
  );
  expect(newStateDescription("  new :  empty canvas ")).toBe("empty canvas");
  expect(newStateDescription("NEW:")).toBeUndefined();
  expect(newStateDescription("NEW:   ")).toBeUndefined();
  expect(newStateDescription("editor")).toBeUndefined();
  expect(newStateDescription("renewal: settings")).toBeUndefined();
  expect(newStateDescription(undefined)).toBeUndefined();
});

/** Import `copy.md`, a copy of `misses.md` under another name. */
async function importCopy(
  project: string,
  options: { as?: string; separate?: boolean } = {},
) {
  await copyFile(join(project, "misses.md"), join(project, "copy.md"));
  return learnImportCommand({
    project,
    file: "copy.md",
    cwd: project,
    clock: () => second,
    ...options,
  });
}

/** Import a small catalog with these row ids as `<name>.md`. */
async function importRows(project: string, name: string, ids: string[]) {
  await writeFile(
    join(project, `${name}.md`),
    [
      "| id | observation | rule | state |",
      "| --- | --- | --- | --- |",
      ...ids.map(
        (id) => `| ${id} | ${name} ${id} looks off | Keep it even | editor |`,
      ),
      "",
    ].join("\n"),
  );
  return learnImportCommand({
    project,
    file: `${name}.md`,
    cwd: project,
    clock: () => first,
  });
}

const rowIds = (count: number) =>
  Array.from({ length: count }, (_, index) => `C00${index + 1}`);

test("a renamed copy is refused before writing; --as updates the existing records; --new imports it separately", async () => {
  const project = await importProject();
  await importFile(project);
  const log = await readFile(logPath(project), "utf8");
  const drafts = await proposals(project);

  await expect(importCopy(project)).rejects.toMatchObject({
    name: "RunFailure",
    headline:
      'import refused: 20 of 20 row ids in copy.md already exist under import "misses"; nothing written',
    hint: 'idiom learn --import copy.md --as misses to update those records, or add --new to import "copy" as a separate catalog',
  });
  expect(await readFile(logPath(project), "utf8")).toBe(log);
  expect(await proposals(project)).toEqual(drafts);

  const updated = await importCopy(project, { as: "misses" });
  expect(updated.name).toBe("misses");
  expect(updated.created).toEqual([]);
  expect(updated.updated).toHaveLength(20);
  expect(updated.duplicates).toEqual([]);
  expect(renderLearnImport(updated)).not.toContain("Duplicates:");
  const entries = await records(project);
  expect(entries).toHaveLength(20);
  expect(entries.every((entry) => entry.import?.name === "misses")).toBe(true);

  const separate = await importCopy(project, { separate: true });
  expect(separate.name).toBe("copy");
  expect(separate.created).toHaveLength(20);
  expect((await records(project)).slice(0, 20)).toEqual(entries);
  await expectIdsConsistent(project);

  // Once the name has records of its own, a plain re-import updates them.
  const again = await importCopy(project);
  expect(again.created).toEqual([]);
  expect(again.updated).toEqual(separate.created);
});

test("the renamed-copy guard needs at least 3 shared rows and at least half of the file", async () => {
  const project = await importProject();
  await importRows(project, "one", rowIds(3));
  expect(
    (await importRows(project, "two-rows", rowIds(2))).created,
  ).toHaveLength(2);
  expect(
    (await importRows(project, "below-half", rowIds(7))).created,
  ).toHaveLength(7);

  const half = await importProject();
  await importRows(half, "one", rowIds(3));
  await expect(importRows(half, "half", rowIds(6))).rejects.toThrow(
    '3 of 6 row ids in half.md already exist under import "one"',
  );
});

test("an import reports duplicate rows and updates the lowest id; --dedupe removes the later ones", async () => {
  const project = await importProject();
  await importFile(project);
  const original = (await readFile(logPath(project), "utf8"))
    .trim()
    .split("\n");
  const copyOf = (index: number, id: string, extra = {}) =>
    JSON.stringify({ ...JSON.parse(original[index] ?? ""), id, ...extra });
  // learned-9 and learned-21 share a row, and the later id comes first in the
  // log; learned-5's duplicate has a draft and a covered mark of its own.
  const nine = copyOf(8, "learned-21");
  const five = copyOf(4, "learned-22", {
    covered: { by: "contrast", at: first.toISOString() },
  });
  await writeFile(
    logPath(project),
    `${[nine, ...original, five].join("\n")}\n`,
  );
  const states = join(project, ".idiom", "proposals", "states");
  await writeFile(
    join(states, "learned-22.json"),
    JSON.stringify({ learned: "learned-22" }),
  );
  // Named after a duplicate, but another record's draft.
  await writeFile(
    join(states, "learned-21.json"),
    JSON.stringify({ learned: "learned-40" }),
  );

  await useVersion(project, "catalog-v2");
  const result = await importFile(project, second);
  expect(result.updated).toContain("learned-9");
  expect(result.changed).toEqual(["learned-1", "learned-5"]);
  expect(result.duplicates).toEqual([
    { row: "M-05", kept: "learned-5", ids: ["learned-22"] },
    { row: "M-09", kept: "learned-9", ids: ["learned-21"] },
  ]);
  expect(renderLearnImport(result).split("\n")).toContain(
    'Duplicates: 2 rows of "misses" have more than one record; only the lowest id is updated, 2 other records are left unchanged. Run idiom learn --dedupe misses.',
  );
  const log = await readFile(logPath(project), "utf8");
  const lines = log.split("\n");
  expect(lines).toContain(nine);
  expect(lines).toContain(five);
  const drafts = await proposals(project);

  const dedupe = (dryRun: boolean) =>
    learnDedupeCommand({ project, cwd: project, importName: "misses", dryRun });
  const dry = await dedupe(true);
  expect(renderLearnDedupe(dry)).toBe(
    [
      'Would remove 2 duplicate records from import "misses", keeping the lowest id per row:',
      "  learned-21  M-09  kept learned-9",
      "  learned-22  M-05  kept learned-5  was covered by contrast  draft .idiom/proposals/states/learned-22.json",
      "Nothing written (--dry-run).",
    ].join("\n"),
  );
  expect(await readFile(logPath(project), "utf8")).toBe(log);
  expect(await proposals(project)).toEqual(drafts);

  const removed = await dedupe(false);
  expect(removed.removed).toEqual(dry.removed);
  expect(renderLearnDedupe(removed)).toContain(
    "Commit .idiom/learned.jsonl and .idiom/proposals/.",
  );
  const after = await readFile(logPath(project), "utf8");
  expect(after.split("\n")).toEqual(
    lines.filter((line) => line !== nine && line !== five),
  );
  const { "learned-22.json": _gone, ...keptDrafts } = drafts;
  expect(await proposals(project)).toEqual(keptDrafts);

  const again = await dedupe(false);
  expect(renderLearnDedupe(again)).toBe('No duplicates in import "misses".');
  expect(await readFile(logPath(project), "utf8")).toBe(after);
});

test("the next learned id passes the highest id in use after earlier lines were removed", () => {
  const log = (...ids: string[]) =>
    ids.map((id) => `${JSON.stringify({ id })}\n`).join("");
  expect(nextLearnedNumber(log("learned-1", "learned-2", "learned-5"))).toBe(6);
  expect(
    nextLearnedNumber(`${log("learned-1", "learned-2")}\nnot json\n`),
  ).toBe(4);
});

test("learn CLI refuses a renamed copy with exit 2 and takes --as, --new and --dedupe only where they apply", async () => {
  const project = await importProject();
  await importFile(project);
  await copyFile(join(project, "misses.md"), join(project, "copy.md"));
  const refused = await cli(project, ["learn", "--import", "copy.md"]);
  expect(refused.code).toBe(2);
  expect(refused.text).toBe("");
  expect(refused.error).toContain('already exist under import "misses"');
  expect(refused.error).toContain(
    "Fix: idiom learn --import copy.md --as misses",
  );
  for (const args of [
    ["--import", "copy.md", "--as", "misses"],
    ["--import", "copy.md", "--new"],
    ["--dedupe", "misses", "--dry-run"],
  ])
    expect((await cli(project, ["learn", ...args])).code).toBe(0);
  for (const [args, message] of [
    [["--list", "--import", "misses", "--as", "x"], "--as requires --import"],
    [["--replay", "misses", "--new"], "--new requires --import"],
    [["--dedupe", "misses", "--json"], "--json requires"],
    [["--dedupe", "misses", "--state", "editor"], "not with --dedupe"],
  ] as const) {
    const result = await cli(project, ["learn", ...args]);
    expect(result.code).toBe(1);
    expect(result.error).toContain(message);
  }
});
