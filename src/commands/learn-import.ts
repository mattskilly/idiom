import { readFile, rm, stat } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { shellQuote } from "../decisions/question.js";
import { IdiomError, RunFailure } from "../errors.js";
import { rulingCheckable, sentence } from "../learn/candidate.js";
import {
  findStateCapture,
  runCapturedFlows,
  runsToRead,
} from "../learn/capture.js";
import { learnedNumber, nextLearnedId } from "../learn/draft.js";
import {
  type IgnoredColumn,
  type IgnoredTable,
  type ImportRow,
  importChecks,
  parseImportTable,
  type SkippedRow,
} from "../learn/import-table.js";
import { inferChecks } from "../learn/infer-checks.js";
import { interpretObservation } from "../learn/interpret.js";
import {
  evidenceCatches,
  type MissEvidence,
  readLearnedLog,
  readRunEvidence,
} from "../learn/misses.js";
import {
  type DraftName,
  draftProposalContent,
  draftStateBase,
  placeObservation,
  sharedDraftKey,
} from "../learn/place.js";
import { reportQueueDirectory } from "../maintainer-report/queue.js";
import {
  recordReplaySummary,
  summarizeReplay,
} from "../maintainer-report/replay.js";
import {
  type Checkable,
  type LearnedCandidate,
  type LearnedEntry,
  type LearnedImport,
  type LearnedPlacement,
  learnedEntrySchema,
} from "../schemas/learned.js";
import { type FlowRecord, validateProject } from "../validation.js";
import { atomicWrite } from "./learn.js";

type ProjectOptions = {
  project?: string | undefined;
  cwd?: string | undefined;
};

/** An import's name: the file's basename, slugged. */
export function importNameOf(file: string): string {
  return basename(file, extname(file))
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** An import's name from a value that is a name or a Markdown file name. */
function importNameFromValue(value: string): string {
  return importNameOf(
    /\.(?:md|markdown)$/i.test(value) ? value : `${value}.md`,
  );
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The import a `--import`/`--replay` value names: a readable file's derived
 * name, else the value itself, slugged. Errors with the known names when no
 * logged record belongs to it.
 */
export async function resolveImportName(
  value: string,
  entries: readonly LearnedEntry[],
  cwd: string,
): Promise<string> {
  const name = (await isFile(resolve(cwd, value)))
    ? importNameOf(value)
    : importNameFromValue(value);
  if (entries.some((entry) => entry.import?.name === name)) return name;
  const known = [
    ...new Set(entries.flatMap((entry) => entry.import?.name ?? [])),
  ];
  throw new IdiomError(
    `no imported records named ${JSON.stringify(name)}; ${known.length === 0 ? "nothing has been imported yet (idiom learn --import <file.md>)" : `known imports: ${known.join(", ")}`}`,
  );
}

/** A deterministic JSON form: object keys sorted, for change detection. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : item,
  );
}

function withoutUpdatedAt(entry: LearnedEntry): LearnedEntry {
  if (entry.import?.updatedAt === undefined) return entry;
  const { updatedAt: _updatedAt, ...rest } = entry.import;
  return { ...entry, import: rest };
}

/** How a row's checks were found, and the ones to consider when unsure. */
type RowChecks = Pick<
  LearnedImport,
  "checks" | "checksVia" | "suggestedChecks"
>;

/**
 * The candidate rule a row carries, how it could be checked, and its checks:
 * the ones it names, else the one its words clearly describe.
 */
function rowCandidate(row: ImportRow): {
  candidate: LearnedCandidate;
  checks: RowChecks;
} {
  const fromRule = interpretObservation(row.rule);
  const interpretation =
    fromRule.kind === "ruling"
      ? interpretObservation(row.observation)
      : fromRule;
  const { kind } = interpretation;
  const checks = importChecks(
    row,
    kind,
    interpretation.kind === "law" ? interpretation.law.check : undefined,
  );
  const checkable: Checkable =
    checks.length > 0 || kind !== "ruling"
      ? "deterministic"
      : rulingCheckable(`${row.observation} ${row.how ?? ""}`);
  const candidate = { rule: sentence(row.rule), kind, checkable };
  if (checks.length > 0) return { candidate, checks: { checks } };
  const inferred = inferChecks(row);
  return {
    candidate,
    checks: {
      checks: inferred.checks,
      ...(inferred.checks.length === 0
        ? {}
        : { checksVia: "inferred" as const }),
      ...(inferred.suggestedChecks.length === 0
        ? {}
        : { suggestedChecks: inferred.suggestedChecks }),
    },
  };
}

type Placed = {
  flow: string;
  state: string;
  placement: LearnedPlacement;
};

type StateOutcome =
  | { placed: Placed }
  | {
      skip: { code: "ambiguous-state" | "unknown-flow"; reason: string };
    };

/** A state cell that names a declared state outright, if it does. */
function namedState(
  cell: string,
  flows: readonly FlowRecord[],
  flowId: string | undefined,
): StateOutcome | undefined {
  const qualified = /^([^/\s]+)\/([^/\s]+)$/.exec(cell);
  if (qualified?.[1] !== undefined && qualified[2] !== undefined) {
    const flow = flows.find((record) => record.flow.id === qualified[1]);
    if (flow === undefined)
      return {
        skip: {
          code: "unknown-flow",
          reason: `unknown flow ${JSON.stringify(qualified[1])} in state ${cell}`,
        },
      };
    if (flow.flow.states.some((state) => state.id === qualified[2]))
      return {
        placed: {
          flow: flow.flow.id,
          state: qualified[2],
          placement: { via: "state" },
        },
      };
    return undefined;
  }
  if (/\s/.test(cell)) return undefined;
  const declaring = flows.filter(
    (record) =>
      (flowId === undefined || record.flow.id === flowId) &&
      record.flow.states.some((state) => state.id === cell),
  );
  const [only, second] = declaring;
  if (only === undefined) return undefined;
  if (second !== undefined)
    return {
      skip: {
        code: "ambiguous-state",
        reason: `state ${cell} is declared by ${declaring.map((record) => record.flow.id).join(", ")}; pass --flow or write flow/state`,
      },
    };
  return {
    placed: { flow: only.flow.id, state: cell, placement: { via: "state" } },
  };
}

/** The description a `NEW: <description>` state cell asks for, if it does. */
export function newStateDescription(
  cell: string | undefined,
): string | undefined {
  const description = /^new\s*:\s*(.+)$/is.exec(cell?.trim() ?? "")?.[1];
  return description?.trim() || undefined;
}

/** The cells of a row, or of its record, that place it and name its draft. */
type PlacingCells = {
  observation: string;
  state?: string | undefined;
  surface?: string | undefined;
};

/** The words that place a row: its observation, plus a state cell's hint. */
const placingWords = ({ observation, state }: PlacingCells): string =>
  state === undefined || newStateDescription(state) !== undefined
    ? observation
    : `${observation} ${state}`;

/**
 * What names the row's draft state: its `NEW:` description, else its surface,
 * else its observation. A cell with no letters or digits names nothing.
 */
function rowDraftName(cells: PlacingCells): DraftName {
  const names: DraftName[] = [
    { from: "state", text: newStateDescription(cells.state) ?? "" },
    { from: "surface", text: cells.surface ?? "" },
  ];
  return (
    names.find((name) => draftStateBase(name) !== "") ?? {
      from: "observation",
      text: placingWords(cells),
    }
  );
}

/** What a draft state says it is, in the row's own words. */
function rowDraftDescription(cells: PlacingCells): string {
  const name = rowDraftName(cells);
  return (
    newStateDescription(cells.state) ??
    (name.from === "surface" ? name.text : cells.observation)
  );
}

const placingCells = (entry: LearnedEntry): PlacingCells => ({
  observation: entry.observation,
  state: entry.import?.state,
  surface: entry.import?.surface,
});

/** A draft state the import's rows still need, and the rows it serves. */
export type ImportProposal = {
  flow: string;
  state: string;
  path?: string | undefined;
  /** Row ids, in file order. */
  rows: string[];
};

export type ImportedRecordSummary = {
  id: string;
  row: string;
  surface?: string | undefined;
  flow: string;
  state: string;
  via: LearnedPlacement["via"];
} & RowChecks;

export type LearnImportResult = {
  name: string;
  source: string;
  file: string;
  rows: number;
  created: string[];
  updated: string[];
  changed: string[];
  skipped: SkippedRow[];
  notInFile: Array<{ id: string; row: string }>;
  /** Rows of this import with more than one record: the lowest id is `kept`. */
  duplicates: Array<{ row: string; kept: string; ids: string[] }>;
  coveredByRule: number;
  /** Covered rows whose check was inferred from their rule text. */
  inferred: number;
  needNewState: number;
  /** The draft states `needNewState` counts, most rows first. */
  proposals: ImportProposal[];
  ignoredTables: IgnoredTable[];
  ignoredColumns: IgnoredColumn[];
  records: ImportedRecordSummary[];
};

/**
 * The absolute path of a record's draft, only when it is a file directly in
 * the drafts directory: a hand-edited log never points a write elsewhere.
 */
function draftFile(
  projectDirectory: string,
  entry: LearnedEntry,
): string | undefined {
  const proposal = entry.placement?.proposal;
  if (entry.placement?.via !== "proposed" || proposal === undefined)
    return undefined;
  const path = resolve(projectDirectory, proposal);
  return dirname(path) ===
    resolve(projectDirectory, ".idiom", "proposals", "states") &&
    extname(path) === ".json"
    ? path
    : undefined;
}

/**
 * Write each touched draft from the imported rows that share it; one only
 * other records use is left as it is. Returns the drafts no record points at
 * any more, to remove once the log is written.
 */
async function writeSharedDrafts(options: {
  projectDirectory: string;
  flows: readonly FlowRecord[];
  touched: ReadonlySet<string>;
  /** Every logged record as this import leaves it. */
  entries: readonly LearnedEntry[];
  /** Later records of a row the import already has; a draft lists it once. */
  duplicateIds: ReadonlySet<string>;
}): Promise<string[]> {
  const { projectDirectory } = options;
  const abandoned: string[] = [];
  for (const path of options.touched) {
    const pointing = options.entries.filter(
      (entry) => draftFile(projectDirectory, entry) === path,
    );
    if (pointing.length === 0) {
      abandoned.push(path);
      continue;
    }
    const members = pointing
      .filter(
        (entry) =>
          entry.import !== undefined && !options.duplicateIds.has(entry.id),
      )
      .sort((a, b) => learnedNumber(a.id) - learnedNumber(b.id));
    const [lead] = members;
    if (lead === undefined) continue;
    const flow = options.flows.find((record) => record.flow.id === lead.flow);
    if (flow?.flow.states.some((state) => state.id === lead.state)) continue;
    const content = draftProposalContent({
      projectDirectory,
      flow,
      flowId: lead.flow,
      stateId: lead.state,
      description: rowDraftDescription(placingCells(lead)),
      learnedId: lead.id,
      observation: lead.observation,
      rows: members.map((entry) => ({
        learned: entry.id,
        row: entry.import?.row ?? "",
        observation: entry.observation,
      })),
    });
    const current = await readFile(path, "utf8").catch(() => undefined);
    if (current !== content) await atomicWrite(path, content);
  }
  return abandoned;
}

const lineId = (line: string): unknown => {
  try {
    return line.trim() === "" ? undefined : JSON.parse(line)?.id;
  } catch {
    return undefined;
  }
};

/**
 * Refuse a file whose rows mostly exist under one other import name: at least
 * 3 of its row ids, and at least half of them.
 */
function refuseRenamedCopy(options: {
  file: string;
  name: string;
  rowIds: readonly string[];
  entries: readonly LearnedEntry[];
}): void {
  const { rowIds } = options;
  const rowsByImport = new Map<string, Set<string>>();
  for (const { import: imported } of options.entries) {
    if (imported === undefined) continue;
    const rows = rowsByImport.get(imported.name) ?? new Set();
    rows.add(imported.row);
    rowsByImport.set(imported.name, rows);
  }
  let other = "";
  let overlap = 0;
  for (const [name, rows] of rowsByImport) {
    const shared = rowIds.filter((id) => rows.has(id)).length;
    if (shared > overlap) {
      other = name;
      overlap = shared;
    }
  }
  if (overlap < 3 || overlap * 2 < rowIds.length) return;
  throw new RunFailure({
    stage: "preflight",
    cause: "import-renamed-copy",
    headline: `import refused: ${overlap} of ${rowIds.length} row ids in ${basename(options.file)} already exist under import "${other}"; nothing written`,
    hint: `idiom learn --import ${shellQuote(options.file)} --as ${other} to update those records, or add --new to import "${options.name}" as a separate catalog`,
  });
}

/**
 * Import a Markdown catalog of human-found misses: one `observation` record
 * per row with its rule candidate and placement, keyed by the row id so a
 * re-import updates instead of duplicating. Writes only the learned log and
 * draft state proposals; never project config or design law, never prompts.
 */
export async function learnImportCommand(
  options: ProjectOptions & {
    file: string;
    flow?: string | undefined;
    /** Import under this name instead of the file's. */
    as?: string | undefined;
    /** Import as a separate catalog even when it looks like a renamed copy. */
    separate?: boolean | undefined;
    clock?: (() => Date) | undefined;
  },
): Promise<LearnImportResult> {
  const { projectDirectory, flows } = await validateProject(options);
  if (
    options.flow !== undefined &&
    !flows.some((record) => record.flow.id === options.flow)
  )
    throw new IdiomError(`no flow ${JSON.stringify(options.flow)}`);
  const path = resolve(options.cwd ?? process.cwd(), options.file);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new IdiomError(
      `cannot read ${options.file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const name =
    options.as === undefined
      ? importNameOf(path)
      : importNameFromValue(options.as);
  if (name === "" && options.as !== undefined)
    throw new IdiomError("--as needs a name of letters, digits or hyphens");
  if (name === "")
    throw new IdiomError(
      `cannot name an import from ${options.file}; rename the file to letters, digits or hyphens`,
    );
  const fromProject = relative(projectDirectory, path);
  const source =
    fromProject.startsWith("..") || isAbsolute(fromProject)
      ? path
      : fromProject.split(sep).join("/");
  const parsed = parseImportTable(text);
  const skipped = [...parsed.skipped];

  const logPath = join(projectDirectory, ".idiom", "learned.jsonl");
  const entries = await readLearnedLog(projectDirectory, { strict: true });
  let raw: string;
  try {
    raw = await readFile(logPath, "utf8");
  } catch {
    raw = "";
  }
  const lines = raw.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const existing = new Map<string, { entry: LearnedEntry; index: number }>();
  const duplicates: LearnImportResult["duplicates"] = [];
  const own = entries
    .filter((entry) => entry.import?.name === name)
    .sort((a, b) => learnedNumber(a.id) - learnedNumber(b.id));
  for (const entry of own) {
    const row = entry.import?.row ?? "";
    const kept = existing.get(row)?.entry.id;
    if (kept === undefined) {
      existing.set(row, {
        entry,
        index: lines.findIndex((line) => lineId(line) === entry.id),
      });
      continue;
    }
    const known = duplicates.find((item) => item.row === row);
    if (known === undefined) duplicates.push({ row, kept, ids: [entry.id] });
    else known.ids.push(entry.id);
  }
  duplicates.sort((a, b) => learnedNumber(a.kept) - learnedNumber(b.kept));
  if (existing.size === 0 && options.separate !== true)
    refuseRenamedCopy({
      file: options.file,
      name,
      rowIds: parsed.rows.map((row) => row.id),
      entries,
    });

  const declared = new Map(
    flows.map((record) => [
      record.flow.id,
      new Set(record.flow.states.map((state) => state.id)),
    ]),
  );
  const recordedAt = (options.clock ?? (() => new Date()))().toISOString();
  let next = Number((await nextLearnedId(projectDirectory)).slice(8));
  const reserved = new Set<string>();
  const isDeclared = (entry: LearnedEntry) =>
    declared.get(entry.flow)?.has(entry.state) === true;
  // Drafts rows of this import already share, so a new or edited row joins
  // its surface's draft; and records whose draft was deleted, to propose again.
  const shared = new Map<string, { stateId: string; displayPath: string }>();
  const draftDeleted = new Set<string>();
  for (const { entry } of existing.values()) {
    const file = draftFile(projectDirectory, entry);
    const displayPath = entry.placement?.proposal;
    if (file === undefined || displayPath === undefined) continue;
    if (!isDeclared(entry) && !(await isFile(file))) {
      draftDeleted.add(entry.id);
      continue;
    }
    const base = draftStateBase(rowDraftName(placingCells(entry))) || entry.id;
    const suffix = entry.state.startsWith(base)
      ? entry.state.slice(base.length)
      : undefined;
    const key = sharedDraftKey(entry.flow, base);
    // A record an earlier version named another way is not its surface's draft.
    if (suffix === undefined || !/^(?:-\d+)?$/.test(suffix) || shared.has(key))
      continue;
    shared.set(key, { stateId: entry.state, displayPath });
  }
  /** Draft files whose rows changed in this pass. */
  const touched = new Set<string>();
  const written = new Map<string, LearnedEntry>();
  const created: string[] = [];
  const updated: string[] = [];
  const changed: string[] = [];
  const present: LearnedEntry[] = [];
  const records: ImportedRecordSummary[] = [];
  let logChanged = false;

  for (const row of parsed.rows) {
    const old = existing.get(row.id);
    const id = old?.entry.id ?? `learned-${next}`;
    // Keep the old placement when nothing that places the row changed.
    const replace =
      old === undefined ||
      old.entry.observation !== row.observation ||
      old.entry.import?.state !== row.state ||
      draftDeleted.has(old.entry.id) ||
      (old.entry.placement?.via === "proposed" &&
        old.entry.import?.surface !== row.surface) ||
      (options.flow !== undefined && old.entry.flow !== options.flow);
    let placed: Placed;
    if (!replace && old !== undefined) {
      placed = {
        flow: old.entry.flow,
        state: old.entry.state,
        placement: old.entry.placement ?? { via: "state" },
      };
    } else {
      const proposeState = newStateDescription(row.state);
      const named =
        row.state === undefined || proposeState !== undefined
          ? undefined
          : namedState(row.state, flows, options.flow);
      if (named !== undefined && "skip" in named) {
        skipped.push({ line: row.line, id: row.id, ...named.skip });
        continue;
      }
      if (named !== undefined) placed = named.placed;
      else {
        const placement = await placeObservation({
          projectDirectory,
          flows,
          flowId: options.flow,
          observation: placingWords(row),
          text: row.observation,
          proposeState,
          name: rowDraftName(row),
          shared,
          learnedId: id,
          reserved,
          ownProposal: old?.entry.id,
        });
        if (placement.ambiguous !== undefined) {
          skipped.push({
            line: row.line,
            id: row.id,
            code: "ambiguous-flow",
            reason: placement.ambiguous.message,
          });
          continue;
        }
        if (placement.matched !== undefined)
          placed = {
            flow: placement.matched.flow.flow.id,
            state: placement.matched.state,
            placement: placement.matched.placement,
          };
        else {
          const { flowId, stateId, base, proposal } = placement.proposed;
          reserved.add(stateId);
          shared.set(sharedDraftKey(flowId, base), {
            stateId,
            displayPath: proposal.displayPath,
          });
          touched.add(proposal.path);
          placed = {
            flow: flowId,
            state: stateId,
            placement: placement.proposed.placement,
          };
        }
      }
    }
    const { candidate, checks } = rowCandidate(row);
    const provenance: LearnedImport = {
      name,
      source,
      row: row.id,
      line: row.line,
      ...(row.category === undefined ? {} : { category: row.category }),
      ...(row.how === undefined ? {} : { how: row.how }),
      ...(row.state === undefined ? {} : { state: row.state }),
      ...(row.surface === undefined ? {} : { surface: row.surface }),
      ...(row.date === undefined ? {} : { date: row.date }),
      ...(row.source === undefined ? {} : { rowSource: row.source }),
      rule: row.rule,
      ...checks,
    };
    const kept = old?.entry;
    let entry = learnedEntrySchema.parse({
      version: 1,
      id,
      recordedAt: kept?.recordedAt ?? recordedAt,
      flow: placed.flow,
      state: placed.state,
      observation: row.observation,
      kind: "observation",
      target: { file: source },
      entry: null,
      ...(kept?.capture === undefined ? {} : { capture: kept.capture }),
      ...(kept?.covered === undefined ? {} : { covered: kept.covered }),
      ...(kept?.screenshot === undefined
        ? {}
        : { screenshot: kept.screenshot }),
      ...(kept?.brief === undefined ? {} : { brief: kept.brief }),
      candidate,
      placement: placed.placement,
      import: provenance,
    });
    if (replace && old !== undefined) {
      const left = draftFile(projectDirectory, old.entry);
      if (left !== undefined) touched.add(left);
    }
    if (old === undefined) {
      next += 1;
      lines.push(JSON.stringify(entry));
      created.push(id);
      logChanged = true;
    } else {
      updated.push(id);
      if (canonical(withoutUpdatedAt(old.entry)) === canonical(entry)) {
        entry = old.entry;
      } else {
        entry = learnedEntrySchema.parse({
          ...entry,
          import: { ...provenance, updatedAt: recordedAt },
        });
        lines[old.index] = JSON.stringify(entry);
        changed.push(id);
        logChanged = true;
      }
    }
    written.set(id, entry);
    present.push(entry);
    records.push({
      id,
      row: row.id,
      ...(row.surface === undefined ? {} : { surface: row.surface }),
      flow: entry.flow,
      state: entry.state,
      via: entry.placement?.via ?? "state",
      ...checks,
    });
  }

  const imported = new Set(parsed.rows.map((row) => row.id));
  const skippedIds = new Set(skipped.flatMap((row) => row.id ?? []));
  const notInFile = [...existing.values()]
    .filter(
      ({ entry }) =>
        entry.import !== undefined &&
        !imported.has(entry.import.row) &&
        !skippedIds.has(entry.import.row),
    )
    .map(({ entry }) => ({ id: entry.id, row: entry.import?.row ?? "" }));

  const abandoned = await writeSharedDrafts({
    projectDirectory,
    flows,
    touched,
    entries: [
      ...entries.filter((entry) => !written.has(entry.id)),
      ...written.values(),
    ],
    duplicateIds: new Set(duplicates.flatMap((item) => item.ids)),
  });
  if (logChanged) await atomicWrite(logPath, `${lines.join("\n")}\n`);
  for (const draft of abandoned) await rm(draft, { force: true });

  const needed = present.filter(
    (entry) => entry.placement?.via === "proposed" && !isDeclared(entry),
  );
  const proposals = new Map<string, ImportProposal>();
  for (const entry of needed) {
    const key = `${entry.flow}/${entry.state}`;
    const proposal = proposals.get(key) ?? {
      flow: entry.flow,
      state: entry.state,
      ...(entry.placement?.proposal === undefined
        ? {}
        : { path: entry.placement.proposal }),
      rows: [],
    };
    proposal.rows.push(entry.import?.row ?? "");
    proposals.set(key, proposal);
  }

  skipped.sort((a, b) => a.line - b.line);
  return {
    name,
    source,
    file: basename(path),
    rows: parsed.rows.length + parsed.skipped.length,
    created,
    updated,
    changed,
    skipped,
    notInFile,
    duplicates,
    coveredByRule: present.filter(
      (entry) => (entry.import?.checks.length ?? 0) > 0,
    ).length,
    inferred: present.filter((entry) => entry.import?.checksVia === "inferred")
      .length,
    needNewState: needed.length,
    proposals: [...proposals.values()].sort(
      (a, b) => b.rows.length - a.rows.length,
    ),
    ignoredTables: parsed.ignoredTables,
    ignoredColumns: parsed.ignoredColumns,
    records,
  };
}

export function renderLearnImport(result: LearnImportResult): string {
  const imported = result.created.length + result.updated.length;
  const lines = [
    `Imported ${result.file} as "${result.name}": ${result.rows} rows — ${result.created.length} created, ${result.updated.length} updated (${result.changed.length} changed), ${result.skipped.length} skipped.`,
    `Covered by an existing rule: ${result.coveredByRule} of ${imported}${result.inferred === 0 ? "" : ` (${result.inferred} inferred from the rule text)`}. Need a new state: ${result.needNewState}${result.needNewState === 0 ? "" : " (drafts in .idiom/proposals/states/)"}.`,
  ];
  if (result.proposals.length > 0) {
    lines.push("Proposed states, most rows first:");
    const cells = result.proposals.map(({ flow, state, rows, path }) => ({
      state: `${flow}/${state}`,
      count: `${rows.length} row${rows.length === 1 ? "" : "s"}`,
      path: path ?? "",
    }));
    const width = Math.max(...cells.map((cell) => cell.state.length));
    const counts = Math.max(...cells.map((cell) => cell.count.length));
    for (const cell of cells)
      lines.push(
        `  ${cell.state.padEnd(width)}  ${cell.count.padEnd(counts)}  ${cell.path}`.trimEnd(),
      );
  }
  if (result.skipped.length > 0) {
    lines.push("Skipped:");
    const width = Math.max(
      1,
      ...result.skipped.map((row) => (row.id ?? "—").length),
    );
    for (const row of result.skipped)
      lines.push(
        `  line ${String(row.line).padEnd(4)} ${(row.id ?? "—").padEnd(width)}  ${row.reason}`,
      );
  }
  if (result.notInFile.length > 0)
    lines.push(
      `Not in this file (kept): ${result.notInFile.map((item) => `${item.id} (${item.row})`).join(", ")}`,
    );
  if (result.duplicates.length > 0) {
    const rows = result.duplicates.length;
    const extra = result.duplicates.reduce(
      (sum, item) => sum + item.ids.length,
      0,
    );
    lines.push(
      `Duplicates: ${rows} row${rows === 1 ? "" : "s"} of "${result.name}" ${rows === 1 ? "has" : "have"} more than one record; only the lowest id is updated, ${extra} other record${extra === 1 ? " is" : "s are"} left unchanged. Run idiom learn --dedupe ${result.name}.`,
    );
  }
  for (const table of result.ignoredTables)
    lines.push(
      `Ignored the table on line ${table.line} (${table.columns.join(" | ")}): missing ${table.missing.join(", ")}.`,
    );
  if (result.ignoredColumns.length > 0)
    lines.push(
      `Ignored columns: ${result.ignoredColumns.map((column) => `"${column.header}" (line ${column.line})`).join(", ")}.`,
    );
  lines.push(
    `Next: idiom learn --list --import ${result.name}; idiom learn --replay ${result.name}`,
  );
  if (result.created.length > 0 || result.changed.length > 0)
    lines.push(
      `Commit .idiom/learned.jsonl${result.needNewState === 0 ? "" : " and .idiom/proposals/"}.`,
    );
  return lines.join("\n");
}

/** Why a replayed record could not be measured against a run. */
export type ReplayUnmeasuredReason =
  | "no-check"
  | "proposed"
  | "undeclared"
  | "no-run";

/** What would make an unmeasured record measurable. */
export type ReplayNext =
  | "name-check"
  | "declare-state"
  | "capture-run"
  | "capability-missing";

export type ReplayRecord = {
  id: string;
  row: string;
  flow: string;
  state: string;
  status: "caught" | "missed" | "unmeasured";
  /** Only on an unmeasured record. */
  reason?: ReplayUnmeasuredReason | undefined;
  /** On every unmeasured record, and only there. */
  next?: ReplayNext | undefined;
  /** Checks to consider naming, best first; only with `name-check`. */
  suggestedChecks?: string[] | undefined;
  /** How the record's checks were found; absent when it has none. */
  checksVia?: "named" | "inferred" | undefined;
  /** Human text for a missed or unmeasured record. */
  detail?: string | undefined;
  runId?: string | undefined;
  check?: string | undefined;
};

export type ReplayCounts = {
  total: number;
  caught: number;
  missed: number;
  unmeasured: number;
};

export type LearnReplayResult = {
  name: string;
  total: number;
  caught: number;
  missed: number;
  unmeasured: number;
  /** caught + missed. */
  measured: number;
  /** caught / measured; null when nothing was measured. */
  catchRate: number | null;
  unmeasuredBy: Record<ReplayUnmeasuredReason, number>;
  /** The totals of the records with checks, by how the checks were found. */
  byChecks: { named: ReplayCounts; inferred: ReplayCounts };
  unmeasuredByNext: Record<ReplayNext, number>;
  /** `declare-state` rows: measurable once their states are added. */
  measurableByAddingStates: number;
  /** `capability-missing` rows: what to build. */
  needCapability: number;
  /** Flow → the run ids actually read for evidence. */
  runs: Record<string, string[]>;
  /** Every declared flow → its newest reviewable run, or null. */
  newestRuns: Record<string, string | null>;
  records: ReplayRecord[];
};

/** The breakdown's fixed order. */
const REPLAY_REASONS: readonly ReplayUnmeasuredReason[] = [
  "no-run",
  "proposed",
  "undeclared",
  "no-check",
];

/** The next steps in the order the output lists them. */
const REPLAY_NEXTS: readonly ReplayNext[] = [
  "capture-run",
  "declare-state",
  "name-check",
  "capability-missing",
];

const REASON_NEXT: Record<
  Exclude<ReplayUnmeasuredReason, "no-check">,
  ReplayNext
> = {
  "no-run": "capture-run",
  proposed: "declare-state",
  undeclared: "declare-state",
};

const replayCounts = (records: readonly ReplayRecord[]): ReplayCounts => {
  const count = (status: ReplayRecord["status"]) =>
    records.filter((record) => record.status === status).length;
  return {
    total: records.length,
    caught: count("caught"),
    missed: count("missed"),
    unmeasured: count("unmeasured"),
  };
};

/**
 * What a record without checks needs: a check id from the candidates its
 * words suggest, or a check Idiom does not have. A record imported before
 * inference has no stored candidates, so they are worked out here, but never
 * measured: only stored checks count.
 */
function withoutCheck(
  entry: LearnedEntry,
): Pick<ReplayRecord, "next" | "suggestedChecks" | "detail"> {
  const stored = entry.import?.suggestedChecks ?? [];
  const live =
    stored.length > 0
      ? { checks: [], suggestedChecks: stored }
      : inferChecks({
          rule: entry.import?.rule ?? entry.candidate?.rule ?? "",
          observation: entry.observation,
        });
  const suggestedChecks = [...live.checks, ...live.suggestedChecks];
  if (suggestedChecks.length === 0)
    return {
      next: "capability-missing",
      detail: "rule text matched no check",
    };
  return {
    next: "name-check",
    suggestedChecks,
    detail: `no check named; candidates: ${suggestedChecks.join(", ")}${live.checks.length === 0 ? "" : "; re-import to store it"}`,
  };
}

/**
 * How many of an import's misses the latest checks catch, miss, or cannot
 * measure. For each record with a check and a declared state, the newest
 * complete, reviewable stored run (one with `findings.json` or a digest
 * record) that captured its flow state, and whether that run has a finding
 * from one of the record's checks there. Capture-only runs and vanished
 * directories are skipped; a record with no reviewable run is unmeasured,
 * never missed. Changes no project file: it records only a counts-only
 * summary (see `maintainer-report/replay.ts`) under the gitignored cache.
 */
export async function learnReplayCommand(
  options: ProjectOptions & {
    importName: string;
    clock?: (() => Date) | undefined;
    /** Where the counts-only summary goes; default the report queue directory. */
    summaryDirectory?: string | undefined;
  },
): Promise<LearnReplayResult> {
  const { projectDirectory, flows, project } = await validateProject(options);
  const entries = await readLearnedLog(projectDirectory, { strict: true });
  const name = await resolveImportName(
    options.importName,
    entries,
    options.cwd ?? process.cwd(),
  );
  const declared = new Map(
    flows.map((record) => [record.flow.id, record] as const),
  );
  const evidenceByRun = new Map<string, Promise<MissEvidence[] | undefined>>();
  const evidenceOf = (runId: string, runDirectory: string) => {
    let evidence = evidenceByRun.get(runId);
    if (evidence === undefined) {
      evidence = readRunEvidence(runDirectory, runId);
      evidenceByRun.set(runId, evidence);
    }
    return evidence;
  };
  const accept = async (runId: string, runDirectory: string) =>
    (await evidenceOf(runId, runDirectory)) !== undefined;
  const records: ReplayRecord[] = [];
  const runs: Record<string, string[]> = {};
  for (const entry of entries.filter((item) => item.import?.name === name)) {
    const checks = entry.import?.checks ?? [];
    const base = {
      id: entry.id,
      row: entry.import?.row ?? "",
      flow: entry.flow,
      state: entry.state,
      ...(checks.length === 0
        ? {}
        : { checksVia: entry.import?.checksVia ?? ("named" as const) }),
    };
    if (checks.length === 0) {
      records.push({
        ...base,
        status: "unmeasured",
        reason: "no-check",
        ...withoutCheck(entry),
      });
      continue;
    }
    const unmeasured = (
      reason: keyof typeof REASON_NEXT,
      detail: string,
    ): ReplayRecord => ({
      ...base,
      status: "unmeasured",
      reason,
      next: REASON_NEXT[reason],
      detail,
    });
    const flow = declared.get(entry.flow);
    if (
      flow === undefined ||
      !flow.flow.states.some((state) => state.id === entry.state)
    ) {
      records.push(
        entry.placement?.via === "proposed"
          ? unmeasured(
              "proposed",
              `state proposed but not added${entry.placement.proposal === undefined ? "" : ` (${entry.placement.proposal})`}`,
            )
          : unmeasured("undeclared", "state not declared in any flow"),
      );
      continue;
    }
    const capture = await findStateCapture({
      projectDirectory,
      flow: entry.flow,
      state: entry.state,
      viewports: [
        ...(flow.flow.viewports ?? []),
        ...project.viewports.map((viewport) => viewport.name),
      ],
      colorScheme: project.capture.colorScheme,
      accept,
    });
    const evidence =
      capture === undefined
        ? undefined
        : await evidenceByRun.get(capture.runId);
    if (capture === undefined || evidence === undefined) {
      records.push(unmeasured("no-run", "no reviewed run captured this state"));
      continue;
    }
    const flowRuns = runs[entry.flow] ?? [];
    if (!flowRuns.includes(capture.runId)) flowRuns.push(capture.runId);
    runs[entry.flow] = flowRuns;
    const check = evidence
      .filter((item) => item.flow === entry.flow && item.state === entry.state)
      .map((item) => evidenceCatches(entry, item))
      .find((value) => value !== undefined);
    records.push(
      check === undefined
        ? {
            ...base,
            status: "missed",
            detail: `no ${checks.join(", ")} finding in run ${capture.runId}`,
            runId: capture.runId,
          }
        : { ...base, status: "caught", runId: capture.runId, check },
    );
  }
  const newestRuns: Record<string, string | null> = Object.fromEntries(
    flows.map((record) => [record.flow.id, null]),
  );
  let unresolved = flows.length;
  if (unresolved > 0)
    for (const { runId, runDirectory } of await runsToRead(
      projectDirectory,
      undefined,
    )) {
      const captured = await runCapturedFlows(runDirectory);
      const open = [...captured].filter(
        (flow) => flow in newestRuns && newestRuns[flow] === null,
      );
      if (open.length === 0) continue;
      if ((await evidenceOf(runId, runDirectory)) === undefined) continue;
      for (const flow of open) newestRuns[flow] = runId;
      unresolved -= open.length;
      if (unresolved === 0) break;
    }
  const totals = replayCounts(records);
  const { caught, missed } = totals;
  const measured = caught + missed;
  const unmeasuredBy = Object.fromEntries(
    REPLAY_REASONS.map((reason) => [
      reason,
      records.filter((record) => record.reason === reason).length,
    ]),
  ) as Record<ReplayUnmeasuredReason, number>;
  const unmeasuredByNext = Object.fromEntries(
    REPLAY_NEXTS.map((next) => [
      next,
      records.filter((record) => record.next === next).length,
    ]),
  ) as Record<ReplayNext, number>;
  const withChecks = (via: "named" | "inferred") =>
    replayCounts(records.filter((record) => record.checksVia === via));
  const result: LearnReplayResult = {
    name,
    ...totals,
    measured,
    catchRate: measured === 0 ? null : caught / measured,
    unmeasuredBy,
    byChecks: { named: withChecks("named"), inferred: withChecks("inferred") },
    unmeasuredByNext,
    measurableByAddingStates: unmeasuredByNext["declare-state"],
    needCapability: unmeasuredByNext["capability-missing"],
    runs,
    newestRuns,
    records,
  };
  try {
    await recordReplaySummary(
      options.summaryDirectory ??
        (await reportQueueDirectory(projectDirectory)),
      summarizeReplay(result, (options.clock ?? (() => new Date()))()),
    );
  } catch {}
  return result;
}

const EXAMPLES = 3;

/** Up to three distinct values, then an ellipsis when there are more. */
function examples(values: readonly string[]): string {
  const distinct = [...new Set(values)];
  return `${distinct.slice(0, EXAMPLES).join(", ")}${distinct.length > EXAMPLES ? ", …" : ""}`;
}

/** What to do about the records that share a next step. */
function nextInstruction(
  next: ReplayNext,
  records: readonly ReplayRecord[],
): string {
  switch (next) {
    case "capture-run":
      return `capture the flow: ${[...new Set(records.map((record) => record.flow))].map((flow) => `idiom check ${flow}`).join(", ")}`;
    case "declare-state":
      return `add the state to its flow (drafts in .idiom/proposals/states/): ${examples(records.map((record) => `${record.flow}/${record.state}`))}`;
    case "name-check":
      return "put a check id in the table's check column and re-import";
    case "capability-missing":
      return "no check covers these rules yet";
  }
}

/** The stderr line when a replay measured none of its records. */
export function replayUnmeasuredMessage(result: LearnReplayResult): string {
  const labels: Record<ReplayUnmeasuredReason, string> = {
    "no-run": "no reviewed run",
    proposed: "state proposed but not added",
    undeclared: "state not declared in any flow",
    "no-check": "no check named",
  };
  const reasons = REPLAY_REASONS.map(
    (reason) => `${labels[reason]} ${result.unmeasuredBy[reason]}`,
  ).join(", ");
  return `replay of "${result.name}" measured none of its ${result.total} records (${reasons}); see the reasons above`;
}

/** `Named checks: caught 2, …. Inferred from rule text: …`, without empty halves. */
function checksLine(result: LearnReplayResult): string[] {
  const halves = [
    ["Named checks", result.byChecks.named],
    ["Inferred from rule text", result.byChecks.inferred],
  ] as const;
  const line = halves
    .filter(([, counts]) => counts.total > 0)
    .map(
      ([label, counts]) =>
        `${label}: caught ${counts.caught}, missed ${counts.missed}, unmeasured ${counts.unmeasured} of ${counts.total}.`,
    )
    .join(" ");
  return line === "" ? [] : [line];
}

/** One line per next step with records: id, count, instruction, example rows. */
function nextLines(result: LearnReplayResult): string[] {
  const groups = REPLAY_NEXTS.map((next) => ({
    next,
    records: result.records.filter((record) => record.next === next),
  })).filter((group) => group.records.length > 0);
  if (groups.length === 0) return [];
  const label = Math.max(...groups.map(({ next }) => next.length));
  const tally = Math.max(
    ...groups.map(({ records }) => String(records.length).length),
  );
  return [
    "Unmeasured, by next step:",
    ...groups.map(
      ({ next, records }) =>
        `  ${next.padEnd(label)}  ${String(records.length).padStart(tally)}  ${nextInstruction(next, records)}; rows ${examples(records.map((record) => record.row))}`,
    ),
  ];
}

export function renderLearnReplay(result: LearnReplayResult): string {
  const id = Math.max(...result.records.map((record) => record.id.length), 1);
  const row = Math.max(...result.records.map((record) => record.row.length), 1);
  const where = Math.max(
    ...result.records.map((record) => `${record.flow}/${record.state}`.length),
    1,
  );
  const runs = Object.entries(result.runs);
  const newest = Object.entries(result.newestRuns);
  const states = result.measurableByAddingStates;
  const capability = result.needCapability;
  return [
    result.measured === 0
      ? `Replay "${result.name}": nothing measured — all ${result.total} records are unmeasured.`
      : `Replay "${result.name}": caught ${result.caught}, missed ${result.missed}, unmeasured ${result.unmeasured} of ${result.total}. Catch rate ${Math.round((100 * result.caught) / result.measured)}% of ${result.measured} measured.`,
    ...checksLine(result),
    ...nextLines(result),
    ...result.records.map(
      (record) =>
        `  ${record.status.padEnd(10)}  ${record.id.padEnd(id)}  ${record.row.padEnd(row)}  ${`${record.flow}/${record.state}`.padEnd(where)}  ${record.status === "caught" ? `${record.check} (run ${record.runId})` : record.detail}`,
    ),
    runs.length === 0
      ? "Read runs: none (no record's state has a reviewed run)."
      : `Read runs: ${runs.map(([flow, ids]) => `${flow} ${ids.join(", ")}`).join("; ")}`,
    ...(newest.length === 0
      ? []
      : [
          `Newest reviewed run: ${newest.map(([flow, runId]) => `${flow} ${runId ?? "none"}`).join("; ")}`,
        ]),
    "To replay against the current checks, run idiom check <flow> (or idiom review <flow> --from <run> --deterministic-only) first.",
    `Adding the missing states would make ${states} ${states === 1 ? "row" : "rows"} measurable; ${capability} ${capability === 1 ? "row needs" : "rows need"} a capability Idiom lacks.`,
  ].join("\n");
}
