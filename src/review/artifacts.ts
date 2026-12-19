import type { Dirent } from "node:fs";
import { access, readdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { tupleCoordinate } from "../baseline/coordinate.js";
import { baselineDirectory, pixelBaselinePath } from "../baseline/store.js";
import { replaceOrigin } from "../capture/port.js";
import {
  captureTupleKey,
  expectedCaptureTupleKeys,
  expectedStatusByState,
  selectColorSchemes,
} from "../capture/resolve.js";
import {
  assertCompleteRun,
  completeRunNames,
  interruptedRunGranted,
} from "../capture/run-lifecycle.js";
import {
  runProgress,
  type UnfinishedTuple,
  unfinishedMessage,
} from "../capture/run-progress.js";
import {
  loadRunRecord,
  timeoutDiagnosticSchema,
} from "../capture/run-record.js";
import type { ServerLogLine } from "../capture/server-log.js";
import type {
  ConsoleRecord,
  ExpectationMismatch,
  ProductionBuild,
} from "../capture/types.js";
import { screenshotGeometrySchema } from "../checks/artifact-schema.js";
import { filmstripManifestSchema } from "../checks/filmstrip-schema.js";
import {
  type CheckTuple,
  ERRORED_STAGE,
  type TextSetting,
} from "../checks/types.js";
import { loadDesignArtifacts } from "../design/artifacts.js";
import { IdiomError } from "../errors.js";
import { annotateDeclaredExpectations } from "../findings/settings.js";
import {
  type Flow,
  isPublishedFlow,
  type StoryInfo,
  type WebFlow,
} from "../schemas/flow.js";
import type { ColorScheme } from "../schemas/project.js";
import type { ValidationResult } from "../validation.js";
import { diffImages } from "../verify/compare.js";
import {
  defineLazyEvidence,
  type EvidenceKind,
  newEvidenceScope,
  readEvidence,
} from "./evidence.js";

const storedCombinationSchema = z
  .object({
    base: z.string().min(1),
    label: z.string().min(1),
    options: z.record(z.string(), z.string()),
    equivalent: z.array(z.string()),
  })
  .strict();

const combinationsReportSchema = z
  .object({
    version: z.literal(1),
    evidence: z.literal("per-combination").optional(),
    captured: z.number().int().nonnegative(),
    collapsed: z.array(
      z
        .object({
          state: z.string().min(1),
          viewport: z.string().min(1),
          colorScheme: z.enum(["light", "dark"]),
          colorSchemeAxis: z.boolean(),
          combination: z.string().min(1),
          sameAs: z
            .object({
              state: z.string().min(1),
              combination: z.string().min(1),
            })
            .strict(),
        })
        .strict(),
    ),
    cap: z
      .object({ combined: z.array(z.string()), held: z.array(z.string()) })
      .strict()
      .optional(),
    notes: z.array(z.string()),
  })
  .strict();

type StoredMetadata = {
  design?: unknown;
  designs?: unknown[];
  designNotApplicable?: string;
  layoutRepresentative?: string;
  combination?: z.infer<typeof storedCombinationSchema>;
  build?: ProductionBuild;
  source: { commit: string; dirty?: boolean };
  flow: { id: string };
  state: {
    id: string;
    siblingGroup?: string;
    group?: string;
    /** Ancestors of a `from` state, nearest first. */
    from?: string[];
    /** Ids the state had before an `idiom upgrade` rename. */
    formerIds?: string[];
    /** The Storybook story a story state renders. */
    story?: StoryInfo;
  };
  viewport: { name: string; width: number; height: number };
  colorScheme?: ColorScheme;
  colorSchemeAxis?: boolean;
  timestamps: { startedAt: string };
  status?: number | null;
  consoleProvenance?: boolean;
  /** Final URL of the document response after redirects; absent in older runs. */
  documentUrl?: string;
  url?:
    | { kind: "literal"; origin: string; url: string; canonicalOrigin?: string }
    | {
        kind: "setup-stdout";
        origin: string;
        source: "setup-stdout";
        pattern: string;
        append: string;
        template: string;
        canonicalOrigin?: string;
      }
    | { kind: "unresolved"; declaration: unknown };
  expectations: { mismatches: ExpectationMismatch[] };
  screenshot?: import("../checks/types.js").ScreenshotGeometry | undefined;
  failure: {
    stage: string;
    message: string;
    timeout?: import("../capture/types.js").TimeoutDiagnostic;
  } | null;
  platform?: { platform: string; architecture: string; release: string };
  browserVersion?: string;
};

function validBuild(value: unknown): value is ProductionBuild {
  if (value === null || typeof value !== "object") return false;
  const build = value as Record<string, unknown>;
  return (
    build.kind === "production" &&
    typeof build.id === "string" &&
    build.id.trim().length > 0 &&
    Object.keys(build).every((key) => key === "kind" || key === "id")
  );
}

function validStoredUrl(
  value: unknown,
): value is NonNullable<StoredMetadata["url"]> {
  if (value === null || typeof value !== "object") return false;
  const url = value as Record<string, unknown>;
  const canonical =
    url.canonicalOrigin === undefined ||
    typeof url.canonicalOrigin === "string";
  if (url.kind === "literal") {
    return (
      typeof url.origin === "string" && typeof url.url === "string" && canonical
    );
  }
  if (url.kind === "setup-stdout") {
    return (
      canonical &&
      typeof url.origin === "string" &&
      url.source === "setup-stdout" &&
      typeof url.pattern === "string" &&
      typeof url.append === "string" &&
      typeof url.template === "string"
    );
  }
  return url.kind === "unresolved" && "declaration" in url;
}

/** The document URL in the same coordinates as captured console locations. */
function documentUrl(url: StoredMetadata["url"]): string | undefined {
  if (url === undefined || url.kind === "unresolved") return undefined;
  const raw = url.kind === "literal" ? url.url : url.template;
  return url.canonicalOrigin === undefined
    ? raw
    : replaceOrigin(raw, url.origin, url.canonicalOrigin);
}

async function parseJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new IdiomError(
      `cannot read capture artifact ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function metadata(value: unknown, path: string): StoredMetadata {
  if (value === null || typeof value !== "object")
    throw new IdiomError(`invalid metadata in ${path}`);
  const item = value as Partial<StoredMetadata>;
  const raw = value as Record<string, unknown>;
  if (
    ("layoutRepresentative" in raw &&
      (typeof raw.layoutRepresentative !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw.layoutRepresentative))) ||
    ("combination" in raw &&
      !storedCombinationSchema.safeParse(raw.combination).success) ||
    ("build" in raw && !validBuild(raw.build)) ||
    typeof item.source?.commit !== "string" ||
    typeof item.flow?.id !== "string" ||
    typeof item.state?.id !== "string" ||
    (item.state.siblingGroup !== undefined &&
      typeof item.state.siblingGroup !== "string") ||
    (item.state.group !== undefined && typeof item.state.group !== "string") ||
    (item.state.from !== undefined &&
      !(
        Array.isArray(item.state.from) &&
        item.state.from.every((id) => typeof id === "string" && id !== "")
      )) ||
    (item.state.formerIds !== undefined &&
      !(
        Array.isArray(item.state.formerIds) &&
        item.state.formerIds.every((id) => typeof id === "string" && id !== "")
      )) ||
    (item.state.story !== undefined &&
      (typeof item.state.story !== "object" ||
        item.state.story === null ||
        typeof item.state.story.id !== "string" ||
        typeof item.state.story.title !== "string")) ||
    typeof item.viewport?.name !== "string" ||
    typeof item.viewport.width !== "number" ||
    typeof item.viewport.height !== "number" ||
    (item.colorScheme !== undefined &&
      item.colorScheme !== "light" &&
      item.colorScheme !== "dark") ||
    (item.colorSchemeAxis !== undefined &&
      typeof item.colorSchemeAxis !== "boolean") ||
    (item.colorSchemeAxis === true && item.colorScheme === undefined) ||
    typeof item.timestamps?.startedAt !== "string" ||
    ("status" in raw &&
      !(typeof raw.status === "number" || raw.status === null)) ||
    ("consoleProvenance" in raw &&
      typeof raw.consoleProvenance !== "boolean") ||
    ("documentUrl" in raw && typeof raw.documentUrl !== "string") ||
    ("url" in raw && !validStoredUrl(raw.url)) ||
    ("screenshot" in raw &&
      !screenshotGeometrySchema.safeParse(raw.screenshot).success) ||
    !Array.isArray(item.expectations?.mismatches) ||
    (item.platform !== undefined &&
      (typeof item.platform.platform !== "string" ||
        typeof item.platform.architecture !== "string" ||
        typeof item.platform.release !== "string")) ||
    (item.browserVersion !== undefined &&
      typeof item.browserVersion !== "string") ||
    !(
      item.failure === null ||
      (typeof item.failure?.stage === "string" &&
        typeof item.failure.message === "string" &&
        (item.failure.timeout === undefined ||
          timeoutDiagnosticSchema.safeParse(item.failure.timeout).success))
    )
  ) {
    throw new IdiomError(`invalid metadata in ${path}`);
  }
  return item as StoredMetadata;
}

function reportPath(runDirectory: string, path: string): string {
  return relative(runDirectory, path).split(sep).join("/");
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const optionalOf = (
  value: Record<string, unknown>,
  key: string,
  type: "string" | "number",
) => !(key in value) || typeof value[key] === type;

function validConsoleRequest(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const request = value as Record<string, unknown>;
  return (
    typeof request.resourceType === "string" &&
    request.resourceType.length > 0 &&
    typeof request.mainFrame === "boolean" &&
    optionalOf(request, "method", "string") &&
    optionalOf(request, "url", "string") &&
    optionalOf(request, "status", "number") &&
    optionalOf(request, "at", "number") &&
    optionalOf(request, "endAt", "number")
  );
}

function validConsoleCsp(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const csp = value as Record<string, unknown>;
  return (
    typeof csp.directive === "string" &&
    typeof csp.violatedDirective === "string" &&
    typeof csp.blocked === "string" &&
    typeof csp.documentUrl === "string" &&
    optionalOf(csp, "element", "string") &&
    optionalOf(csp, "frame", "string") &&
    optionalOf(csp, "sample", "string") &&
    optionalOf(csp, "sourceFile", "string") &&
    optionalOf(csp, "lineNumber", "number") &&
    optionalOf(csp, "columnNumber", "number")
  );
}

/** One line of a run's `server.log`: `<ISO time> <stdout|stderr> <text>`. */
export function parseServerLog(source: string): ServerLogLine[] {
  const lines: ServerLogLine[] = [];
  for (const line of source.split(/\r?\n/)) {
    const match = /^(\S+) (stdout|stderr) (.*)$/.exec(line);
    if (match === null) continue;
    const at = Date.parse(match[1] ?? "");
    if (Number.isNaN(at)) continue;
    lines.push({
      at,
      stream: match[2] as ServerLogLine["stream"],
      text: match[3] ?? "",
    });
  }
  return lines;
}

export function parseConsole(source: string, path: string): ConsoleRecord[] {
  return source
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        const record = JSON.parse(line) as ConsoleRecord;
        if (
          record !== null &&
          typeof record === "object" &&
          "healthAllowed" in record &&
          typeof record.healthAllowed !== "boolean"
        ) {
          throw new Error("healthAllowed must be a boolean");
        }
        if (
          record !== null &&
          typeof record === "object" &&
          "request" in record &&
          !validConsoleRequest(record.request)
        ) {
          throw new Error(
            "request must be { resourceType: string, mainFrame: boolean } with optional string method and url and numeric status, at and endAt",
          );
        }
        if (
          record !== null &&
          typeof record === "object" &&
          "csp" in record &&
          !validConsoleCsp(record.csp)
        ) {
          throw new Error(
            "csp must be { directive: string, violatedDirective: string, blocked: string, documentUrl: string, … }",
          );
        }
        return record;
      } catch (error) {
        throw new IdiomError(
          `invalid console record in ${path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
}

/** A tuple's capture coordinate, without spreading (and so reading) its evidence. */
function coordinateOf(tuple: CheckTuple) {
  return {
    state: tuple.state,
    viewport: tuple.viewport,
    colorScheme: tuple.colorScheme ?? "light",
  };
}

/** The run-level record of states the check phase errored on. */
export const CHECK_ERRORS_FILE = "check-errors.json";

export type CheckErrorEntry = { state: string; message: string };

const checkErrorsSchema = z.object({
  version: z.literal(1),
  errors: z.array(z.object({ state: z.string(), message: z.string() })),
});

/** `check-errors.json` as a state → message map; absent or invalid reads empty. */
async function readCheckErrors(
  runDirectory: string,
): Promise<Map<string, string>> {
  let raw: unknown;
  try {
    raw = JSON.parse(
      await readFile(join(runDirectory, CHECK_ERRORS_FILE), "utf8"),
    );
  } catch {
    return new Map();
  }
  const parsed = checkErrorsSchema.safeParse(raw);
  const errored = new Map<string, string>();
  if (parsed.success)
    for (const { state, message } of parsed.data.errors)
      if (!errored.has(state)) errored.set(state, message);
  return errored;
}

/** Records the states this check errored on so later readers agree. */
export async function writeCheckErrors(
  runDirectory: string,
  errors: readonly CheckErrorEntry[],
): Promise<void> {
  const unique = new Map<string, string>();
  for (const { state, message } of errors)
    if (!unique.has(state)) unique.set(state, message);
  await writeFile(
    join(runDirectory, CHECK_ERRORS_FILE),
    `${JSON.stringify({ version: 1, errors: [...unique].map(([state, message]) => ({ state, message })) }, null, 2)}\n`,
  );
}

/** Whether `name` is a simple run ID: one path segment, no leading dot. */
export function isSimpleRunId(name: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && name !== "." && name !== ".."
  );
}

export function resolveStoredRun(
  projectDirectory: string,
  runId: string,
): string {
  if (!isSimpleRunId(runId)) {
    throw new IdiomError(
      "--from must be a simple run ID beneath .idiom/reports",
    );
  }
  const reports = resolve(projectDirectory, ".idiom", "reports");
  const run = resolve(reports, runId);
  if (
    relative(reports, run).startsWith("..") ||
    isAbsolute(relative(reports, run))
  ) {
    throw new IdiomError("--from must remain beneath .idiom/reports");
  }
  return run;
}

/**
 * The newest stored capture of `flow` taken at `commit` (and, when
 * `requireClean`, from a clean tree) whose tuples all passed. This is what
 * `review --latest` and `check --latest` resolve, so scripts never have to
 * thread a printed run id between commands.
 */
export async function findLatestCapture(options: {
  projectDirectory: string;
  flow: string;
  commit: string;
  production?: boolean | undefined;
}): Promise<string> {
  const reports = resolve(options.projectDirectory, ".idiom", "reports");
  const runs = await storedRunsNewestFirst(reports);
  for (const run of runs) {
    if (!isSimpleRunId(run)) continue;
    let baseline: string;
    try {
      baseline = await readFile(join(reports, run, "baseline.md"), "utf8");
    } catch {
      continue;
    }
    const summary = baseline.match(
      /Flow `([^`]+)`: (\d+) passed, (\d+) failed/,
    );
    if (summary === null || summary[1] !== options.flow || summary[3] !== "0")
      continue;
    const record = await loadRunRecord(join(reports, run));
    if (record && record.selected.length !== record.declared.length) continue;
    const metadata = await findFirstMetadata(join(reports, run));
    if (metadata === undefined) continue;
    if (options.production === true && !metadata.production) continue;
    if (metadata.commit === options.commit && !metadata.dirty) return run;
  }
  throw new IdiomError(
    `no fully passing capture of ${JSON.stringify(options.flow)} at ${options.commit.slice(0, 12)} with a clean tree; run \`idiom capture ${options.flow}\` first`,
  );
}

/** Stored capture run names under `reports`, newest first. */
export async function storedRunsNewestFirst(
  reports: string,
): Promise<string[]> {
  return (await completeRunNames(reports)).filter((name) =>
    /^\d{4}-\d{2}-\d{2}T/.test(name),
  );
}

/**
 * The newest stored capture of `flow`, passing or not, from any commit. State
 * coverage describes what the latest capture saw, so nothing is filtered out.
 */
export async function findNewestCapture(options: {
  projectDirectory: string;
  flow: string;
}): Promise<string | undefined> {
  const reports = resolve(options.projectDirectory, ".idiom", "reports");
  for (const run of await storedRunsNewestFirst(reports)) {
    const directory = join(reports, run);
    let recorded: unknown;
    try {
      recorded = JSON.parse(
        await readFile(join(directory, "run.json"), "utf8"),
      );
    } catch {
      recorded = undefined;
    }
    if (
      typeof recorded === "object" &&
      recorded !== null &&
      "flow" in recorded
    ) {
      if (recorded.flow === options.flow) return directory;
      continue;
    }
    let baseline: string;
    try {
      baseline = await readFile(join(directory, "baseline.md"), "utf8");
    } catch {
      continue;
    }
    if (baseline.match(/Flow `([^`]+)`/)?.[1] === options.flow)
      return directory;
  }
  return undefined;
}

/** The source commit and dirty state a stored capture run was taken from. */
export async function readRunSource(
  runDirectory: string,
): Promise<{ commit: string; dirty: boolean } | undefined> {
  const found = await findFirstMetadata(runDirectory);
  return found === undefined
    ? undefined
    : { commit: found.commit, dirty: found.dirty };
}

async function findFirstMetadata(
  directory: string,
  depth = 0,
): Promise<
  { commit: string; dirty: boolean; production: boolean } | undefined
> {
  if (depth > 4) return undefined;
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const file = entries.find(
    (entry) => entry.isFile() && entry.name === "metadata.json",
  );
  if (file !== undefined) {
    try {
      const parsed = JSON.parse(
        await readFile(join(directory, file.name), "utf8"),
      ) as {
        source?: { commit?: unknown; dirty?: unknown };
        build?: unknown;
      };
      if (typeof parsed.source?.commit === "string")
        return {
          commit: parsed.source.commit,
          dirty: parsed.source.dirty === true,
          production: validBuild(parsed.build),
        };
    } catch {
      return undefined;
    }
  }
  for (const entry of entries
    .filter((candidate) => candidate.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const found = await findFirstMetadata(
      join(directory, entry.name),
      depth + 1,
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A stress viewport's tag from `run.json`, spread onto its tuple. */
function stressTag(
  runRecord: import("../capture/run-record.js").RunRecord | undefined,
  viewport: string,
): Pick<CheckTuple, "stress"> {
  const stress = runRecord?.viewports.find(
    (entry) => entry.name === viewport,
  )?.stress;
  return stress === undefined ? {} : { stress: { ...stress } };
}

export async function loadCaptureRun(options: {
  runDirectory: string;
  expectedFlow: string;
  expectedStatusByState?: ReadonlyMap<string, number> | undefined;
  stateOrder?: string[] | undefined;
  viewportOrder?: string[] | undefined;
  colorSchemeOrder?: ColorScheme[] | undefined;
  legacyColorScheme?: ColorScheme | undefined;
  /**
   * What an evidence file that fails to load does: `throw` (the default)
   * refuses the run; `errored` marks that state errored and loads the rest.
   */
  evidenceErrors?: "throw" | "errored" | undefined;
  /**
   * Keep only each evidence file's path and read it on demand through a
   * small cache, so a run's evidence is never all in memory at once. The run
   * directory must outlive the tuples; the default parses evidence eagerly.
   */
  lazyEvidence?: boolean | undefined;
}): Promise<{
  tuples: CheckTuple[];
  commit: string;
  runId: string;
  collapsedTupleKeys: string[];
  collapsedCount: number;
  build?: ProductionBuild;
  record?: import("../capture/run-record.js").RunRecord | undefined;
  incomplete?: LoadedIncomplete | undefined;
  /** States errored by the check phase: evidence that did not load, or `check-errors.json`. */
  evidenceErrors?: CheckErrorEntry[] | undefined;
}> {
  const runDirectory = resolve(options.runDirectory);
  await assertCompleteRun(runDirectory);
  const evidenceScope = newEvidenceScope();
  let stateEntries: Dirent[];
  try {
    stateEntries = await readdir(runDirectory, { withFileTypes: true });
  } catch (error) {
    throw new IdiomError(
      `cannot read capture run ${runDirectory}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const runRecord = await loadRunRecord(runDirectory);
  if (runRecord && runRecord.flow !== options.expectedFlow)
    throw new IdiomError("run.json flow disagrees with requested flow");
  // An interrupted run reaches here only inside check's salvage scope: load
  // the tuples that finished and stand the rest in as unjudged.
  const salvage =
    runRecord?.status === "interrupted" && interruptedRunGranted(runDirectory)
      ? { record: runRecord, progress: runProgress(runRecord) }
      : undefined;
  const finishedKeys = new Set(salvage?.progress.finished.map(captureTupleKey));
  /** Finished tuples whose evidence did not load: they join the unfinished. */
  const demoted = new Set<string>();
  const combinationsPath = join(runDirectory, "combinations.json");
  let collapsedTupleKeys: string[] = [];
  let combinations: z.infer<typeof combinationsReportSchema> | undefined;
  if (await exists(combinationsPath)) {
    const parsed = combinationsReportSchema.safeParse(
      await parseJson(combinationsPath),
    );
    if (!parsed.success)
      throw new IdiomError(
        `invalid combinations report in ${combinationsPath}: ${parsed.error.message}`,
      );
    combinations = parsed.data;
    collapsedTupleKeys = combinations.collapsed.map(captureTupleKey);
    if (new Set(collapsedTupleKeys).size !== collapsedTupleKeys.length)
      throw new IdiomError(`duplicate collapsed tuples in ${combinationsPath}`);
  }
  const buildPath = join(runDirectory, "build.json");
  let runBuild: ProductionBuild | undefined;
  if (await exists(buildPath)) {
    const value = await parseJson(buildPath);
    if (!validBuild(value))
      throw new IdiomError(`invalid production build in ${buildPath}`);
    runBuild = value;
  }
  // States an earlier check of this run errored stay errored for every reader.
  const checkErrored = await readCheckErrors(runDirectory);
  const loadErrored = new Map<string, string>();
  const serverLogPath = join(runDirectory, "server.log");
  const serverLog = (await exists(serverLogPath))
    ? parseServerLog(await readFile(serverLogPath, "utf8"))
    : undefined;
  const tupleDirectories: string[] = [];
  for (const state of stateEntries
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const stateDirectory = join(runDirectory, state.name);
    for (const viewport of (
      await readdir(stateDirectory, { withFileTypes: true })
    )
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const directory = join(stateDirectory, viewport.name);
      if (await exists(join(directory, "metadata.json"))) {
        tupleDirectories.push(directory);
        continue;
      }
      for (const scheme of (await readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name))) {
        const schemeDirectory = join(directory, scheme.name);
        if (await exists(join(schemeDirectory, "metadata.json")))
          tupleDirectories.push(schemeDirectory);
      }
    }
  }
  if (salvage !== undefined) {
    // Keep only finished tuples' directories, matched by their path.
    const kept = tupleDirectories.filter((directory) => {
      const [state, viewport, scheme] = relative(runDirectory, directory).split(
        sep,
      );
      return salvage.record.selected.some(
        (tuple) =>
          tuple.state === state &&
          tuple.viewport === viewport &&
          (scheme === undefined || tuple.colorScheme === scheme) &&
          finishedKeys.has(captureTupleKey(tuple)),
      );
    });
    tupleDirectories.splice(0, tupleDirectories.length, ...kept);
  }
  if (tupleDirectories.length === 0 && salvage === undefined) {
    if (!(await exists(join(runDirectory, "baseline.md")))) {
      throw new IdiomError(
        `capture run has no tuple metadata: ${runDirectory}`,
      );
    }
    if (collapsedTupleKeys.length > 0)
      throw new IdiomError(
        `collapsed tuples have no captured representative in ${combinationsPath}`,
      );
    return {
      collapsedTupleKeys,
      collapsedCount: 0,
      tuples: [],
      commit: "unavailable (capture contains no tuples)",
      ...(runBuild === undefined ? {} : { build: runBuild }),
      runId: runDirectory.split(sep).at(-1) ?? "run",
    };
  }
  const tuples: CheckTuple[] = [];
  let storedCommit: string | undefined;
  let build: ProductionBuild | undefined = runBuild;
  let first = runBuild === undefined;
  const records = await Promise.all(
    tupleDirectories.map(async (directory) => {
      const metadataPath = join(directory, "metadata.json");
      return {
        directory,
        metadataPath,
        record: metadata(await parseJson(metadataPath), metadataPath),
      };
    }),
  );
  const recordKey = (record: StoredMetadata, state = record.state.id) =>
    captureTupleKey({
      state,
      viewport: record.viewport.name,
      colorScheme: record.colorScheme ?? options.legacyColorScheme ?? "light",
    });
  if (salvage !== undefined)
    // A collapsed tuple reads its representative's evidence: both or neither.
    for (const entry of records)
      if (
        entry.record.layoutRepresentative !== undefined &&
        !finishedKeys.has(
          recordKey(entry.record, entry.record.layoutRepresentative),
        )
      )
        demoted.add(recordKey(entry.record));
  const recordsByKey = new Map(
    records
      .filter((entry) => !demoted.has(recordKey(entry.record)))
      .map((entry) => [recordKey(entry.record), entry]),
  );
  for (const { directory, metadataPath, record } of records) {
    if (demoted.has(recordKey(record))) continue;
    try {
      if (runRecord) {
        const viewport = runRecord.viewports.find(
          (v) => v.name === record.viewport.name,
        );
        if (
          record.source.commit !== runRecord.source.commit ||
          record.source.dirty !== runRecord.source.dirty ||
          !runRecord.selected.some(
            (tuple) => captureTupleKey(tuple) === recordKey(record),
          ) ||
          viewport?.width !== record.viewport.width ||
          viewport.height !== record.viewport.height
        )
          throw new IdiomError(
            `run.json disagrees with capture metadata in ${metadataPath}`,
          );
      }
      if (record.flow.id !== options.expectedFlow) {
        throw new IdiomError(
          `stored capture flow ${JSON.stringify(record.flow.id)} does not match requested flow ${JSON.stringify(options.expectedFlow)}`,
        );
      }
      if (storedCommit !== undefined && storedCommit !== record.source.commit) {
        throw new IdiomError("stored capture tuples disagree on source commit");
      }
      if (
        !first &&
        (build?.kind !== record.build?.kind || build?.id !== record.build?.id)
      )
        throw new IdiomError(
          "stored capture tuples disagree on production build",
        );
      first = false;
      build = record.build;
      storedCommit = record.source.commit;
      const artifactNames = [
        "metadata.json",
        "screenshot.png",
        "dom.html",
        "console.jsonl",
        "axe.json",
        "observations.json",
      ];
      const present: Record<string, string> = {};
      for (const name of artifactNames) {
        const path = join(directory, name);
        if (await exists(path)) present[name] = path;
      }
      if (record.layoutRepresentative !== undefined) {
        const entry = combinations?.collapsed.find(
          (entry) => captureTupleKey(entry) === recordKey(record),
        );
        const representative = recordsByKey.get(
          recordKey(record, record.layoutRepresentative),
        );
        if (
          combinations?.evidence !== "per-combination" ||
          entry?.sameAs.state !== record.layoutRepresentative ||
          representative === undefined ||
          representative.record.layoutRepresentative !== undefined
        )
          throw new IdiomError(
            `invalid layout representative in ${metadataPath}`,
          );
        const screenshot = join(representative.directory, "screenshot.png");
        if (await exists(screenshot)) present["screenshot.png"] = screenshot;
      }
      if (record.failure === null) {
        const missing = artifactNames.filter(
          (name) => present[name] === undefined,
        );
        if (missing.length > 0) {
          const coordinate = `${record.state.id}/${record.viewport.name}${record.colorSchemeAxis ? `/${record.colorScheme}` : ""}`;
          throw new IdiomError(
            `successful capture tuple ${coordinate} is stale or corrupt; missing ${missing.join(", ")}; recapture the flow`,
          );
        }
      }
      // Optional: runs captured before action timelines load unchanged.
      const timelinesCandidate = join(directory, "timelines.json");
      if (await exists(timelinesCandidate))
        present["timelines.json"] = timelinesCandidate;
      const filmstripPath = join(directory, "filmstrips.json");
      let filmstrips:
        | import("../checks/filmstrip-schema.js").FilmstripManifest
        | undefined;
      if (await exists(filmstripPath)) {
        const parsed = filmstripManifestSchema.safeParse(
          await parseJson(filmstripPath),
        );
        if (!parsed.success)
          throw new IdiomError(
            `invalid filmstrips in ${filmstripPath}: ${parsed.error.message}; recapture the flow`,
          );
        filmstrips = parsed.data;
        present["filmstrips.json"] = filmstripPath;
        for (const action of filmstrips.actions)
          for (const frame of action.frames)
            if (frame.path) {
              const path = join(directory, frame.path);
              // resolve + realpath confinement is checked again before reading image bytes.
              if (!(await exists(path)))
                throw new IdiomError(
                  `missing filmstrip frame ${path}; recapture the flow`,
                );
              await assertEvidencePaths(runDirectory, [
                reportPath(runDirectory, path),
              ]);
              present[frame.path] = path;
            }
      }
      // Pending-phase screenshots: evidence for pending findings only, so
      // kept out of artifactPaths (every finding's artifact list).
      // Rest screenshots are the pending phases' before-evidence.
      const pendingScreenshots: Record<string, string> = {};
      const pendingRestScreenshots: Record<string, string> = {};
      for (const name of await readdir(directory).catch(() => [] as string[])) {
        const match = /^pending-(\d+)(-rest)?\.png$/.exec(name);
        const step = match?.[1];
        if (step === undefined) continue;
        const path = reportPath(runDirectory, join(directory, name));
        await assertEvidencePaths(runDirectory, [path]);
        (match?.[2] === undefined
          ? pendingScreenshots
          : pendingRestScreenshots)[String(Number(step))] = path;
      }
      // Text-setting screenshots: evidence for text-setting findings only.
      const textSettingScreenshots: Partial<Record<TextSetting, string>> = {};
      for (const setting of ["spacing", "resize"] as const) {
        const file = join(directory, `text-${setting}.png`);
        if (!(await exists(file))) continue;
        const path = reportPath(runDirectory, file);
        await assertEvidencePaths(runDirectory, [path]);
        textSettingScreenshots[setting] = path;
      }
      const consolePath = present["console.jsonl"];
      const axePath = present["axe.json"];
      const observationsPath = present["observations.json"];
      const timelinesPath = present["timelines.json"];
      const expectedStatus = options.expectedStatusByState?.get(
        record.state.id,
      );
      const url = documentUrl(record.url);
      // Evidence is validated now. Lazily loaded, it is read again on demand
      // and only its path stays on the tuple.
      const evidence: Array<[EvidenceKind, string, unknown]> = [];
      const erroredMessage = checkErrored.get(record.state.id);
      if (erroredMessage === undefined)
        for (const [kind, path] of [
          ["observations", observationsPath],
          ["timelines", timelinesPath],
          ["axe", axePath],
        ] as const) {
          if (path === undefined || loadErrored.has(record.state.id)) continue;
          try {
            const value = await readEvidence(kind, path);
            evidence.push([
              kind,
              path,
              options.lazyEvidence ? undefined : value,
            ]);
          } catch (error) {
            if (
              options.evidenceErrors !== "errored" ||
              !(error instanceof IdiomError)
            )
              throw error;
            loadErrored.set(record.state.id, error.message);
          }
        }
      tuples.push({
        ...(runRecord?.captureSettingsIdentity
          ? { captureSettingsIdentity: runRecord.captureSettingsIdentity }
          : {}),
        ...(record.layoutRepresentative === undefined
          ? {}
          : { layoutRepresentative: record.layoutRepresentative }),
        ...(record.combination === undefined
          ? {}
          : {
              combination: record.combination.label,
              combinationBase: record.combination.base,
              combinationOptions: { ...record.combination.options },
            }),
        ...(record.state.from?.[0] === undefined
          ? {}
          : { from: record.state.from[0] }),
        flow: record.flow.id,
        state: record.state.id,
        ...(record.state.formerIds === undefined
          ? {}
          : { formerStates: [...record.state.formerIds] }),
        ...(record.state.story === undefined
          ? {}
          : { story: { ...record.state.story } }),
        ...(record.state.siblingGroup !== undefined
          ? { siblings: `sibling:${record.state.siblingGroup}` }
          : record.state.group !== undefined
            ? { siblings: `group:${record.flow.id}:${record.state.group}` }
            : {}),
        viewport: record.viewport.name,
        colorScheme: record.colorScheme ?? options.legacyColorScheme ?? "light",
        colorSchemeAxis: record.colorSchemeAxis ?? false,
        ...(runRecord?.viewports.find(
          (viewport) => viewport.name === record.viewport.name,
        )?.intermediate === true
          ? { intermediateWidth: true as const }
          : {}),
        ...stressTag(runRecord, record.viewport.name),
        width: record.viewport.width,
        height: record.viewport.height,
        metadataPath: reportPath(runDirectory, metadataPath),
        ...(present["screenshot.png"] === undefined
          ? {}
          : {
              screenshotPath: reportPath(
                runDirectory,
                present["screenshot.png"],
              ),
            }),
        ...(Object.keys(pendingScreenshots).length === 0
          ? {}
          : { pendingScreenshots }),
        ...(Object.keys(pendingRestScreenshots).length === 0
          ? {}
          : { pendingRestScreenshots }),
        ...(Object.keys(textSettingScreenshots).length === 0
          ? {}
          : { textSettingScreenshots }),
        artifactPaths: Object.values(present)
          .map((path) => reportPath(runDirectory, path))
          .sort(),
        filmstrips,
        commit: record.source.commit,
        createdAt: record.timestamps.startedAt,
        // In place, where the evidence always sat; lazy accessors replace
        // these placeholders below without moving them.
        ...Object.fromEntries(evidence.map(([kind, , value]) => [kind, value])),
        console:
          consolePath === undefined
            ? []
            : parseConsole(await readFile(consolePath, "utf8"), consolePath),
        consoleAvailable: consolePath !== undefined,
        ...(serverLog === undefined ? {} : { serverLog }),
        ...(typeof record.documentUrl === "string"
          ? { documentUrl: record.documentUrl }
          : {}),
        ...(record.consoleProvenance === true
          ? { consoleProvenance: true }
          : {}),
        ...(typeof record.status === "number" &&
        expectedStatus !== undefined &&
        url !== undefined
          ? {
              documentResponse: {
                url,
                actualStatus: record.status,
                expectedStatus,
                ...(typeof record.documentUrl === "string"
                  ? { finalUrl: record.documentUrl }
                  : {}),
              },
            }
          : {}),
        mismatches: record.expectations.mismatches,
        ...(record.screenshot === undefined
          ? {}
          : {
              screenshotGeometry: record.screenshot,
            }),
        ...(record.failure === null
          ? {}
          : {
              failure: {
                stage: record.failure.stage,
                message: record.failure.message,
                ...(record.failure.timeout
                  ? { timeout: record.failure.timeout }
                  : {}),
              },
            }),
        ...(record.platform === undefined || record.browserVersion === undefined
          ? {}
          : {
              platform: {
                ...record.platform,
                browserVersion: record.browserVersion,
              },
            }),
      });
      const pushed = tuples.at(-1);
      if (pushed && options.lazyEvidence)
        for (const [kind, path] of evidence)
          defineLazyEvidence(pushed, kind, path, evidenceScope);
      if (pushed && erroredMessage !== undefined)
        pushed.failure = {
          stage: ERRORED_STAGE,
          message: erroredMessage,
          errored: true,
        };
      // An errored state is unjudged: its designs are not compared.
      const tuple =
        erroredMessage === undefined && !loadErrored.has(record.state.id)
          ? pushed
          : undefined;
      if (tuple && Array.isArray(record.designs) && record.designs.length) {
        tuple.designs = [];
        for (const raw of record.designs)
          tuple.designs.push(
            await loadDesignArtifacts(runDirectory, raw, tuple),
          );
        tuple.design = tuple.designs[0];
      } else if (record.design !== undefined && tuple)
        tuple.design = await loadDesignArtifacts(
          runDirectory,
          record.design,
          tuple,
        );
      if (tuple && typeof record.designNotApplicable === "string")
        tuple.designNotApplicable = record.designNotApplicable;
    } catch (error) {
      // A checkpoint snapshot that does not load is unjudged, not fatal.
      if (salvage === undefined || !(error instanceof IdiomError)) throw error;
      const key = recordKey(record);
      demoted.add(key);
      const at = tuples.findIndex(
        (tuple) =>
          captureTupleKey({
            state: tuple.state,
            viewport: tuple.viewport,
            colorScheme:
              tuple.colorScheme ?? options.legacyColorScheme ?? "light",
          }) === key,
      );
      if (at >= 0) tuples.splice(at, 1);
    }
  }
  const unfinished: UnfinishedTuple[] =
    salvage === undefined
      ? []
      : salvage.record.selected.flatMap((tuple): UnfinishedTuple[] => {
          const key = captureTupleKey(tuple);
          const listed = salvage.progress.unfinished.find(
            (entry) => captureTupleKey(entry) === key,
          );
          if (listed !== undefined) return [listed];
          const loadedTuple = tuples.some(
            (loaded) =>
              captureTupleKey({
                state: loaded.state,
                viewport: loaded.viewport,
                colorScheme:
                  loaded.colorScheme ?? options.legacyColorScheme ?? "light",
              }) === key,
          );
          // Finished but without loadable evidence.
          return loadedTuple || !finishedKeys.has(key)
            ? []
            : [
                {
                  state: tuple.state,
                  viewport: tuple.viewport,
                  colorScheme: tuple.colorScheme,
                  kind: "captured-incomplete",
                },
              ];
        });
  if (salvage !== undefined)
    for (const entry of unfinished)
      tuples.push(await unfinishedTuple(runDirectory, salvage.record, entry));
  // A state whose evidence did not load is errored at every tuple, unjudged.
  for (const tuple of tuples) {
    const message = loadErrored.get(tuple.state);
    if (message === undefined) continue;
    for (const kind of ["observations", "timelines", "axe"] as const)
      delete tuple[kind];
    tuple.failure = { stage: ERRORED_STAGE, message, errored: true };
  }
  const capturedKeys = new Set(
    tuples.map((tuple) =>
      captureTupleKey({
        state: tuple.state,
        viewport: tuple.viewport,
        colorScheme: tuple.colorScheme ?? options.legacyColorScheme ?? "light",
      }),
    ),
  );
  for (const entry of combinations?.collapsed ?? []) {
    if (
      salvage !== undefined &&
      (!recordsByKey.has(captureTupleKey(entry)) ||
        demoted.has(captureTupleKey(entry)) ||
        !finishedKeys.has(
          captureTupleKey({ ...entry, state: entry.sameAs.state }),
        ))
    )
      continue;
    const representative = tuples.find(
      (tuple) =>
        tuple.state === entry.sameAs.state &&
        tuple.viewport === entry.viewport &&
        tuple.colorScheme === entry.colorScheme,
    );
    if (
      (combinations?.evidence === "per-combination"
        ? recordsByKey.get(captureTupleKey(entry))?.record
            .layoutRepresentative !== entry.sameAs.state
        : capturedKeys.has(captureTupleKey(entry))) ||
      representative?.combination !== entry.sameAs.combination
    )
      throw new IdiomError(
        `invalid collapsed tuple representative in ${combinationsPath}`,
      );
  }
  const collapsedCount = combinations?.collapsed.length ?? 0;
  // Legacy runs omitted all collapsed evidence. New runs retain every check tuple
  // and therefore must participate in the complete expected grid.
  if (combinations?.evidence === "per-combination") collapsedTupleKeys = [];
  const stateOrder = new Map(
    (options.stateOrder ?? []).map((state, index) => [state, index]),
  );
  // Intermediate widths sort after the declared viewports, narrowest first.
  const viewportOrder = new Map(
    [
      ...(options.viewportOrder ??
        (runRecord?.viewports ?? [])
          .filter(
            (viewport) =>
              viewport.intermediate !== true && viewport.stress === undefined,
          )
          .map((viewport) => viewport.name)),
      ...(runRecord?.viewports ?? [])
        .filter((viewport) => viewport.intermediate === true)
        .sort((left, right) => left.width - right.width)
        .map((viewport) => viewport.name),
      // Stress profiles last, in profile order, then by their base viewport.
      ...(runRecord?.viewports ?? [])
        .filter((viewport) => viewport.stress !== undefined)
        .map((viewport) => viewport.name),
    ].map((viewport, index) => [viewport, index]),
  );
  const colorSchemeOrder = new Map(
    (options.colorSchemeOrder ?? []).map((scheme, index) => [scheme, index]),
  );
  tuples.sort(
    (left, right) =>
      (stateOrder.get(left.state) ?? Number.MAX_SAFE_INTEGER) -
        (stateOrder.get(right.state) ?? Number.MAX_SAFE_INTEGER) ||
      left.state.localeCompare(right.state) ||
      (viewportOrder.get(left.viewport) ?? Number.MAX_SAFE_INTEGER) -
        (viewportOrder.get(right.viewport) ?? Number.MAX_SAFE_INTEGER) ||
      left.viewport.localeCompare(right.viewport) ||
      (colorSchemeOrder.get(left.colorScheme ?? "light") ??
        Number.MAX_SAFE_INTEGER) -
        (colorSchemeOrder.get(right.colorScheme ?? "light") ??
          Number.MAX_SAFE_INTEGER) ||
      (left.colorScheme ?? "light").localeCompare(right.colorScheme ?? "light"),
  );
  for (const tuple of tuples) {
    const retry = runRecord?.retries?.find(
      (retry) =>
        captureTupleKey(retry) === captureTupleKey(coordinateOf(tuple)),
    );
    if (
      tuple.failure?.timeout &&
      retry?.outcome === "timed-out" &&
      runRecord?.deferredTuples?.some(
        (coordinate) =>
          captureTupleKey(coordinate) === captureTupleKey(coordinateOf(tuple)),
      )
    )
      tuple.failure = { ...tuple.failure, hostDeferred: true };
    if (
      tuple.failure !== undefined &&
      runRecord?.budgetTuples?.some(
        (coordinate) =>
          captureTupleKey(coordinate) === captureTupleKey(coordinateOf(tuple)),
      )
    )
      tuple.failure = { ...tuple.failure, budgetDeferred: true };
    if (
      tuple.failure?.stage === ERRORED_STAGE ||
      tuple.failure?.stage === "state-budget"
    )
      tuple.failure = { ...tuple.failure, errored: true };
  }
  return {
    tuples,
    collapsedTupleKeys,
    collapsedCount,
    commit: storedCommit ?? runRecord?.source.commit ?? "",
    record: runRecord,
    ...(build === undefined ? {} : { build }),
    runId: runDirectory.split(sep).at(-1) ?? "run",
    ...(checkErrored.size + loadErrored.size === 0
      ? {}
      : {
          evidenceErrors: [...checkErrored, ...loadErrored].map(
            ([state, message]) => ({ state, message }),
          ),
        }),
    ...(salvage === undefined
      ? {}
      : {
          incomplete: {
            reason: salvage.record.interruption?.reason ?? "capture-failed",
            ...(salvage.record.interruption?.signal === undefined
              ? {}
              : { signal: salvage.record.interruption.signal }),
            finished: salvage.progress.total - unfinished.length,
            total: salvage.progress.total,
            inProgress: salvage.progress.inProgress,
            unfinished,
          },
        }),
  };
}

/** What a salvaged interrupted run finished, beside its loaded tuples. */
export type LoadedIncomplete = {
  reason: NonNullable<
    import("../capture/run-record.js").RunRecord["interruption"]
  >["reason"];
  signal?: "SIGINT" | "SIGTERM" | undefined;
  finished: number;
  total: number;
  inProgress: import("../capture/run-progress.js").RunProgress["inProgress"];
  unfinished: UnfinishedTuple[];
};

/** An unfinished coordinate in the shape of an errored state: no evidence, unjudged. */
async function unfinishedTuple(
  runDirectory: string,
  record: import("../capture/run-record.js").RunRecord,
  entry: UnfinishedTuple,
): Promise<CheckTuple> {
  const viewport = record.viewports.find((v) => v.name === entry.viewport);
  const schemes = new Set(
    record.selected
      .filter(
        (tuple) =>
          tuple.state === entry.state && tuple.viewport === entry.viewport,
      )
      .map((tuple) => tuple.colorScheme),
  );
  const directory = join(
    runDirectory,
    entry.state,
    entry.viewport,
    ...(schemes.size > 1 ? [entry.colorScheme] : []),
  );
  const metadataPath = join(directory, "metadata.json");
  return {
    ...(record.captureSettingsIdentity
      ? { captureSettingsIdentity: record.captureSettingsIdentity }
      : {}),
    flow: record.flow,
    state: entry.state,
    viewport: entry.viewport,
    colorScheme: entry.colorScheme,
    colorSchemeAxis: schemes.size > 1,
    ...(viewport?.intermediate === true
      ? { intermediateWidth: true as const }
      : {}),
    ...stressTag(record, entry.viewport),
    width: viewport?.width ?? 0,
    height: viewport?.height ?? 0,
    metadataPath: reportPath(
      runDirectory,
      (await exists(metadataPath))
        ? metadataPath
        : join(runDirectory, "run.json"),
    ),
    artifactPaths: [],
    commit: record.source.commit,
    createdAt: record.startedAt ?? new Date(0).toISOString(),
    console: [],
    consoleAvailable: false,
    mismatches: [],
    failure: {
      stage: ERRORED_STAGE,
      message: unfinishedMessage(entry.kind, entry.phase),
      unfinished: entry.kind,
    },
  };
}

export async function assertEvidencePaths(
  runDirectory: string,
  paths: string[],
): Promise<void> {
  const base = resolve(runDirectory);
  for (const item of paths) {
    const path = resolve(base, item);
    const escaped = relative(base, path);
    if (
      escaped.startsWith("..") ||
      isAbsolute(escaped) ||
      !(await exists(path))
    ) {
      throw new IdiomError(
        `finding evidence does not resolve to a capture artifact: ${item}`,
      );
    }
  }
}

/** The same loaded evidence and authoritative expected grid used by review. */
type PixelMeasurement = NonNullable<
  NonNullable<CheckTuple["published"]>["pixel"]
>;

async function measurePixels(
  baseline: string,
  screenshotPath: string | undefined,
): Promise<PixelMeasurement> {
  let before: Buffer;
  try {
    before = await readFile(baseline);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { status: "no-baseline" };
    return { status: "unavailable", reason: errorText(error) };
  }
  if (screenshotPath === undefined)
    return { status: "unavailable", reason: "the tuple has no screenshot" };
  try {
    const diff = diffImages(before, await readFile(screenshotPath));
    const totalPixels = diff.padded.width * diff.padded.height;
    return {
      status: "measured",
      ratio: totalPixels === 0 ? 0 : diff.differentPixels / totalPixels,
      differentPixels: diff.differentPixels,
      totalPixels,
      baseline,
    };
  } catch (error) {
    return { status: "unavailable", reason: errorText(error) };
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Gives a published flow's tuples their budget and pixel measurement. */
async function attachPublished(
  validated: ValidationResult,
  flow: WebFlow,
  runDirectory: string,
  tuples: CheckTuple[],
): Promise<void> {
  const maxDiffRatio = flow.budget?.maxDiffRatio;
  const directory = baselineDirectory(
    validated.stateProjectDirectory ?? validated.projectDirectory,
    validated.project,
  );
  for (const tuple of tuples) {
    tuple.published =
      maxDiffRatio === undefined
        ? {}
        : {
            maxDiffRatio,
            pixel: await measurePixels(
              pixelBaselinePath(directory, flow.id, tupleCoordinate(tuple)),
              tuple.screenshotPath === undefined
                ? undefined
                : join(runDirectory, tuple.screenshotPath),
            ),
          };
  }
}

export async function loadRunTuples(
  validated: ValidationResult,
  flow: Flow,
  runDirectory: string,
  options: {
    evidenceErrors?: "throw" | "errored" | undefined;
    lazyEvidence?: boolean | undefined;
  } = {},
) {
  const loaded = await loadCaptureRun({
    runDirectory,
    expectedFlow: flow.id,
    expectedStatusByState: expectedStatusByState(flow),
    stateOrder: flow.states.map((state) => state.id),
    viewportOrder:
      flow.viewports ??
      validated.project.viewports.map((viewport) => viewport.name),
    colorSchemeOrder: selectColorSchemes(validated.project, flow),
    legacyColorScheme: validated.project.capture.colorScheme,
    evidenceErrors: options.evidenceErrors,
    lazyEvidence: options.lazyEvidence,
  });
  const record = loaded.record;
  annotateDeclaredExpectations(loaded.tuples, flow);
  if (isPublishedFlow(flow))
    await attachPublished(validated, flow, runDirectory, loaded.tuples);
  return {
    ...loaded,
    record,
    expectedTupleKeys: record
      ? record.selected
          .map(captureTupleKey)
          .filter((key) => !loaded.collapsedTupleKeys.includes(key))
      : expectedCaptureTupleKeys({
          project: validated.project,
          flow,
          collapsed: loaded.collapsedTupleKeys,
        }),
  };
}
