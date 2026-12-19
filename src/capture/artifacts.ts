import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { arch, release, tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { recordingKey } from "../checks/temporal-evidence.js";
import { writeDesignArtifacts } from "../design/artifacts.js";
import type { CapturedDesign, DesignDescriptor } from "../design/types.js";
import { IdiomError } from "../errors.js";
import type { Flow, StateCombination, ToggleCap } from "../schemas/flow.js";
import { IDIOM_VERSION } from "../version.js";
import {
  atomicJson,
  currentRunOwner,
  installArtifactTree,
  RunLifecycle,
} from "./run-lifecycle.js";
import type { RunRecord } from "./run-record.js";
import { axeJson, isSpilled, payloadBytes, writePayload } from "./spill.js";
import { stagingDirectoryPrefix } from "./staging.js";
import { TEXT_SETTING_SCREENSHOT } from "./text-settings.js";
import type {
  MetadataUrl,
  ParkedResult,
  ProductionBuild,
  RetainedResult,
  SelectedColorScheme,
  SelectedViewport,
  SourceIdentity,
  TupleResult,
} from "./types.js";
import { pendingShotFile } from "./web-steps.js";

/**
 * One captured tuple. Capture retains tuples whose evidence may be parked
 * (`ArtifactTuple<ParkedResult>`); writers that read evidence take the
 * in-memory default.
 */
export type ArtifactTuple<R extends ParkedResult = RetainedResult> = {
  /** Every design reference that applied to this tuple, in declaration order. */
  designs?: CapturedDesign[] | undefined;
  /** Why a state's declared references did not apply to this tuple. */
  designNotApplicable?: string | undefined;
  /** State whose screenshot represents this layout; evidence remains local. */
  layoutRepresentative?: string | undefined;
  flow: Flow;
  state: Flow["states"][number];
  viewport: SelectedViewport;
  colorScheme?: SelectedColorScheme | undefined;
  colorSchemeAxis?: boolean | undefined;
  metadataUrl?: MetadataUrl | undefined;
  resolutionFailure?: string | undefined;
  result?: R | undefined;
  runtimeVersion?: string | undefined;
  /** Labels of combinations collapsed into this one as layout-identical. */
  equivalentCombinations?: string[] | undefined;
};

/** The toggle combination a state was generated for, if any. */
export function stateCombination(
  state: Flow["states"][number],
): StateCombination | undefined {
  return "combination" in state ? state.combination : undefined;
}

export type CollapsedCombination = {
  state: string;
  viewport: string;
  colorScheme: SelectedColorScheme;
  colorSchemeAxis: boolean;
  combination: string;
  sameAs: { state: string; combination: string };
};

export type CombinationSummary = {
  captured: number;
  collapsed: CollapsedCombination[];
  cap?: ToggleCap | undefined;
  notes: string[];
};

export type ArtifactWorkspace = {
  lifecycle?: RunLifecycle;
  finalDirectory: string;
  stagingDirectory: string;
  dataDirectory: string;
};

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function defaultRunName(now: Date): string {
  return now.toISOString().replaceAll(":", "-").replaceAll(".", "-");
}

export async function createArtifactWorkspace(options: {
  projectDirectory: string;
  out?: string | undefined;
  now?: Date | undefined;
  initialRecord?: RunRecord | undefined;
}): Promise<ArtifactWorkspace> {
  const finalDirectory =
    options.out ??
    join(
      options.projectDirectory,
      ".idiom",
      "reports",
      defaultRunName(options.now ?? new Date()),
    );
  try {
    await access(finalDirectory);
    throw new IdiomError(
      `capture output already exists and will not be overwritten: ${finalDirectory}`,
    );
  } catch (error) {
    if (error instanceof IdiomError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const parent = dirname(finalDirectory);
  await mkdir(parent, { recursive: true });
  let lifecycle: RunLifecycle | undefined;
  if (options.initialRecord) {
    try {
      await mkdir(finalDirectory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new IdiomError(
          `capture output already exists and will not be overwritten: ${finalDirectory}`,
        );
      throw error;
    }
    try {
      const startedAt = (options.now ?? new Date()).toISOString();
      const record: RunRecord = {
        ...options.initialRecord,
        status: "running",
        runId: basename(finalDirectory),
        owner: await currentRunOwner(),
        startedAt,
        updatedAt: startedAt,
        completedTuples: [],
      };
      await atomicJson(join(finalDirectory, "run.json"), record);
      lifecycle = new RunLifecycle(finalDirectory, record);
    } catch (error) {
      await rm(finalDirectory, { recursive: true, force: true });
      throw error;
    }
  }
  try {
    const stagingDirectory = await mkdtemp(
      join(parent, stagingDirectoryPrefix(finalDirectory)),
    );
    const dataDirectory = await mkdtemp(join(tmpdir(), "idiom-capture-data-"));
    return {
      finalDirectory,
      stagingDirectory,
      dataDirectory,
      ...(lifecycle ? { lifecycle } : {}),
    };
  } catch (error) {
    await lifecycle?.interrupt({ reason: "capture-failed" });
    throw error;
  }
}

function consoleJsonl(result: Pick<TupleResult, "console">): string {
  if (result.console.length === 0) return "";
  return `${result.console.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

function failure(
  tuple: ArtifactTuple<ParkedResult>,
): { stage: string; message: string } | undefined {
  const designFailure = tuple.designs?.find(
    (design) => design.failure !== undefined,
  );
  if (designFailure?.failure !== undefined)
    return {
      stage: "design-reference",
      message:
        (tuple.designs?.length ?? 0) > 1 && designFailure.name
          ? `${designFailure.name}: ${designFailure.failure}`
          : designFailure.failure,
    };
  if (tuple.resolutionFailure !== undefined) {
    return { stage: "url-resolution", message: tuple.resolutionFailure };
  }
  if (tuple.result !== undefined && !tuple.result.ok) {
    return { stage: tuple.result.stage, message: tuple.result.message };
  }
  return undefined;
}

function passed(tuple: ArtifactTuple<ParkedResult>): boolean {
  return (
    (tuple.designs ?? []).every((design) => design.failure === undefined) &&
    tuple.resolutionFailure === undefined &&
    tuple.result?.ok === true &&
    tuple.result.mismatches.length === 0
  );
}

export function tupleRelativeDirectory(
  tuple: Pick<
    ArtifactTuple,
    "state" | "viewport" | "colorScheme" | "colorSchemeAxis"
  >,
): string {
  return join(
    tuple.state.id,
    tuple.viewport.name,
    ...(tuple.colorSchemeAxis ? [tuple.colorScheme ?? "light"] : []),
  );
}

/** The screenshot review will load for this tuple (a collapsed tuple's is its representative's). */
async function appScreenshot(
  stagingDirectory: string,
  tuple: ArtifactTuple,
): Promise<Buffer | undefined> {
  if (tuple.layoutRepresentative === undefined) {
    const own = tuple.result?.screenshot;
    return own === undefined ? undefined : Buffer.from(await payloadBytes(own));
  }
  try {
    return await readFile(
      join(
        stagingDirectory,
        tupleRelativeDirectory({
          ...tuple,
          state: { ...tuple.state, id: tuple.layoutRepresentative },
        }),
        "screenshot.png",
      ),
    );
  } catch {
    return undefined;
  }
}

export async function writeTupleArtifacts(options: {
  stagingDirectory: string;
  tuple: ArtifactTuple;
  source: SourceIdentity;
  browserVersion: string;
  fallbackTimestamp: string;
  build?: ProductionBuild | undefined;
  snapshot?: boolean | undefined;
  /** Nightly's checkout record: the HEAD checked against its base. */
  checkout?: import("../nightly/checkout.js").CheckoutRecord | undefined;
}): Promise<void> {
  const { tuple } = options;
  const directory = join(
    options.stagingDirectory,
    tupleRelativeDirectory(tuple),
  );
  await mkdir(directory, { recursive: true });
  const result = tuple.result;
  if (result !== undefined) {
    if (
      result.screenshot !== undefined &&
      tuple.layoutRepresentative === undefined
    ) {
      await writePayload(join(directory, "screenshot.png"), result.screenshot);
    }
    // The tuple's own pending phases, even when its rest shot is shared.
    for (const shot of result.pendingScreenshots ?? [])
      await writePayload(
        join(directory, pendingShotFile(shot)),
        shot.screenshot,
      );
    if (result.ok)
      for (const shot of result.textSettingScreenshots ?? [])
        await writePayload(
          join(directory, TEXT_SETTING_SCREENSHOT[shot.setting]),
          shot.screenshot,
        );
    if (result.dom !== undefined) {
      await writePayload(join(directory, "dom.html"), result.dom);
    }
    await writeFile(join(directory, "console.jsonl"), consoleJsonl(result));
    if (result.axe !== undefined) {
      const axe = join(directory, "axe.json");
      if (isSpilled(result.axe)) await writePayload(axe, result.axe);
      else await writeFile(axe, axeJson(result.axe));
    }
    if (result.observations?.version === 2 && result.observations.motion) {
      const ids = new Map(
        result.timelines?.actions.flatMap((a) => {
          const key = recordingKey(a);
          return key && a.id ? [[key, a.id] as const] : [];
        }),
      );
      result.observations.motion.actions =
        result.observations.motion.actions.map((a) => {
          const key = recordingKey(a);
          const timelineId = key && ids.get(key);
          return timelineId ? { ...a, timelineId } : a;
        });
    }
    if (result.observations !== undefined) {
      await writeFile(
        join(directory, "observations.json"),
        json(result.observations),
      );
    }
    if (result.filmstrips !== undefined) {
      const facts = {
        flow: tuple.flow.id,
        state: tuple.state.id,
        viewport: tuple.viewport.name,
        width: tuple.viewport.width,
        height: tuple.viewport.height,
        metadataPath: "metadata.json",
        artifactPaths: [],
        commit: options.source.commit,
        createdAt: result.startedAt,
        observations: result.observations,
        timelines: result.timelines,
        console: result.console,
        mismatches: result.mismatches,
      };
      await result.filmstrips.publish(
        directory,
        facts,
        result.filmstrips.finalCandidates(facts),
        options.snapshot !== true,
      );
    }
    if (result.timelines !== undefined) {
      await writeFile(
        join(directory, "timelines.json"),
        json(result.timelines),
      );
    }
  }
  const electronTarget =
    tuple.flow.target.kind === "electron" ? tuple.flow.target : undefined;
  const combination = stateCombination(tuple.state);
  const designs: DesignDescriptor[] = [];
  const several = (tuple.designs?.length ?? 0) > 1;
  const screenshot = tuple.designs?.length
    ? await appScreenshot(options.stagingDirectory, tuple)
    : undefined;
  for (const [index, captured] of (tuple.designs ?? []).entries()) {
    const descriptor = await writeDesignArtifacts({
      runDirectory: options.stagingDirectory,
      base: tupleRelativeDirectory(tuple),
      // One reference keeps the original layout and metadata exactly.
      design: several ? captured : { ...captured, name: undefined },
      coordinate: {
        state: tuple.state.id,
        viewport: tuple.viewport.name,
        width: tuple.viewport.width,
        height: tuple.viewport.height,
        colorScheme: tuple.colorScheme ?? "light",
      },
      app: result?.observations,
      appScreenshot: screenshot,
      subdirectory: several
        ? (captured.name ?? `design-${index + 1}`)
        : undefined,
    });
    designs.push(descriptor);
    if (descriptor.status === "failed" && tuple.designs)
      tuple.designs[index] = {
        ...captured,
        failure: descriptor.failure ?? "Design capture failed",
      };
  }
  const design = designs[0];
  // How the screenshot was taken; its drift rects stay in observations.
  const shot =
    result?.screenshotGeometry ??
    (result?.observations?.version === 2
      ? result.observations.screenshot
      : undefined);
  const metadata = {
    ...(design === undefined ? {} : { design }),
    ...(several ? { designs } : {}),
    ...(tuple.designNotApplicable === undefined
      ? {}
      : { designNotApplicable: tuple.designNotApplicable }),
    ...(tuple.layoutRepresentative === undefined
      ? {}
      : { layoutRepresentative: tuple.layoutRepresentative }),
    source: options.source,
    ...(options.checkout === undefined ? {} : { checkout: options.checkout }),
    ...(options.build === undefined ? {} : { build: options.build }),
    flow: { id: tuple.flow.id, title: tuple.flow.title },
    state: {
      id: tuple.state.id,
      description: tuple.state.description,
      ...("reachedFrom" in tuple.state && tuple.state.reachedFrom !== undefined
        ? { from: tuple.state.reachedFrom.chain.slice(1) }
        : {}),
      ...(tuple.state.siblingGroup === undefined
        ? {}
        : { siblingGroup: tuple.state.siblingGroup }),
      ...(tuple.state.group === undefined ? {} : { group: tuple.state.group }),
      ...(tuple.state.formerIds === undefined
        ? {}
        : { formerIds: tuple.state.formerIds }),
      ...("story" in tuple.state && tuple.state.story !== undefined
        ? { story: tuple.state.story }
        : {}),
    },
    ...(combination === undefined
      ? {}
      : {
          combination: {
            base: combination.base,
            label: combination.label,
            options: combination.options,
            equivalent: tuple.equivalentCombinations ?? [],
          },
        }),
    viewport: {
      name: tuple.viewport.name,
      width: tuple.viewport.width,
      height: tuple.viewport.height,
      deviceScaleFactor: 2,
    },
    colorScheme: tuple.colorScheme ?? "light",
    colorSchemeAxis: tuple.colorSchemeAxis ?? false,
    ...(electronTarget !== undefined
      ? {
          target: {
            kind: "electron",
            launch: {
              executablePath: electronTarget.launch.executablePath,
              args: electronTarget.launch.args,
              ...(electronTarget.launch.cwd === undefined
                ? {}
                : { cwd: electronTarget.launch.cwd }),
            },
            window: electronTarget.window,
          },
          accessibility: {
            engine: "axe",
            mode: "legacy",
            crossOriginFrames: false,
          },
        }
      : {
          url: tuple.metadataUrl ?? {
            kind: "unresolved",
            declaration:
              "url" in tuple.state && tuple.state.url !== undefined
                ? { url: tuple.state.url }
                : {
                    urlFrom:
                      "urlFrom" in tuple.state
                        ? tuple.state.urlFrom
                        : undefined,
                  },
          },
        }),
    timestamps: {
      startedAt: result?.startedAt ?? options.fallbackTimestamp,
      endedAt: result?.endedAt ?? options.fallbackTimestamp,
    },
    status: result?.status ?? null,
    ...(result?.consoleProvenance === true ? { consoleProvenance: true } : {}),
    ...(result?.documentUrl === undefined
      ? {}
      : { documentUrl: result.documentUrl }),
    expectations: {
      passed: passed(tuple),
      mismatches: result?.mismatches ?? [],
    },
    failure: tuple.resolutionFailure
      ? { stage: "url-resolution", message: tuple.resolutionFailure }
      : result?.ok === false
        ? {
            stage: result.stage,
            message: result.message,
            ...(result.timeout ? { timeout: result.timeout } : {}),
          }
        : null,
    platform: {
      platform: process.platform,
      architecture: arch(),
      release: release(),
    },
    browserVersion: tuple.runtimeVersion ?? options.browserVersion,
    toolVersion: IDIOM_VERSION,
    ...(shot === undefined
      ? {}
      : {
          screenshot: {
            strategy: shot.strategy,
            scale: shot.scale,
            width: shot.width,
            height: shot.height,
            ...(shot.croppedFromHeight === undefined
              ? {}
              : { croppedFromHeight: shot.croppedFromHeight }),
            ...(shot.tiles === undefined ? {} : { tiles: shot.tiles }),
            ...(shot.drift === undefined ? {} : { drift: shot.drift }),
          },
        }),
  };
  await writeFile(join(directory, "metadata.json"), json(metadata));
}

/** Sort key of a pending file: by step, the rest shot before the pending one. */
function pendingStep(name: string): number {
  const match = /^pending-(\d+)(-rest)?\.png$/.exec(name);
  return Number(match?.[1] ?? 0) * 2 + (match?.[2] === undefined ? 1 : 0);
}

async function existingArtifactLinks(
  stagingDirectory: string,
  tuple: ArtifactTuple<ParkedResult>,
): Promise<string[]> {
  const base = tupleRelativeDirectory(tuple);
  const names = [
    "screenshot.png",
    TEXT_SETTING_SCREENSHOT.spacing,
    TEXT_SETTING_SCREENSHOT.resize,
    "dom.html",
    "console.jsonl",
    "axe.json",
    "observations.json",
    "timelines.json",
    "filmstrips.json",
    "metadata.json",
  ];
  const links: string[] = [];
  for (const name of names) {
    try {
      const path =
        name === "screenshot.png" && tuple.layoutRepresentative !== undefined
          ? join(
              tupleRelativeDirectory({
                ...tuple,
                state: { ...tuple.state, id: tuple.layoutRepresentative },
              }),
              name,
            )
          : join(base, name);
      await access(join(stagingDirectory, path));
      links.push(`[${name}](${path.split("\\").join("/")})`);
    } catch {
      // A typed tuple failure can occur before all browser artifacts exist.
    }
  }
  const pending = await readdir(join(stagingDirectory, base)).catch(
    () => [] as string[],
  );
  for (const name of pending
    .filter((entry) => /^pending-\d+(-rest)?\.png$/.test(entry))
    .sort((a, b) => pendingStep(a) - pendingStep(b))) {
    const path = join(base, name);
    links.push(`[${name}](${path.split("\\").join("/")})`);
  }
  return links;
}

function capSentence(cap: ToggleCap): string {
  return `Toggles ${cap.combined.join(", ")} combined; ${cap.held.join(", ")} held at ${cap.held.length === 1 ? "its" : "their"} first option (cap of three toggles).`;
}

/** The run-root `combinations.json` document for a combination summary. */
export function combinationsReport(summary: CombinationSummary) {
  return {
    version: 1,
    evidence: "per-combination",
    captured: summary.captured,
    collapsed: summary.collapsed,
    ...(summary.cap === undefined ? {} : { cap: summary.cap }),
    notes: summary.notes,
  };
}

export async function writeCombinationsReport(options: {
  stagingDirectory: string;
  summary: CombinationSummary;
}): Promise<void> {
  await writeFile(
    join(options.stagingDirectory, "combinations.json"),
    json(combinationsReport(options.summary)),
  );
}

function combinationLines(summary: CombinationSummary): string[] {
  return [
    "## Combinations",
    "",
    `Combinations: ${summary.captured} captured, ${summary.collapsed.length} collapsed as layout-identical.`,
    "Every combination retains its own expectations, DOM, axe and observations; only layout screenshots are shared.",
    ...(summary.cap === undefined ? [] : ["", capSentence(summary.cap)]),
    ...summary.notes.flatMap((note) => ["", note]),
    ...(summary.collapsed.length === 0
      ? []
      : [
          "",
          ...summary.collapsed.map(
            (entry) =>
              `- ${entry.state}/${entry.viewport}${entry.colorSchemeAxis ? `/${entry.colorScheme}` : ""} (${entry.combination}) = same layout as (${entry.sameAs.combination})`,
          ),
        ]),
    "",
  ];
}

export async function writeBaselineReport(options: {
  stagingDirectory: string;
  flow: Flow;
  tuples: ArtifactTuple<ParkedResult>[];
  build?: ProductionBuild | undefined;
  combinations?: CombinationSummary | undefined;
}): Promise<{ passed: number; failed: number; total: number }> {
  // Empty production flows still need durable run-level provenance.
  if (options.build !== undefined) {
    await writeFile(
      join(options.stagingDirectory, "build.json"),
      json(options.build),
    );
  }
  const passCount = options.tuples.filter(passed).length;
  const counts = {
    passed: passCount,
    failed: options.tuples.length - passCount,
    total: options.tuples.length,
  };
  const colorSchemeAxis = options.tuples.some((tuple) => tuple.colorSchemeAxis);
  const electronTarget =
    options.flow.target.kind === "electron" ? options.flow.target : undefined;
  const provenance =
    electronTarget !== undefined ? "Window provenance" : "URL provenance";
  const lines = [
    `# Baseline: ${options.flow.title}`,
    "",
    ...(options.build === undefined
      ? []
      : [`Production build: \`${options.build.id}\``, ""]),
    `Flow \`${options.flow.id}\`: ${counts.passed} passed, ${counts.failed} failed, ${counts.total} total.`,
    "",
    colorSchemeAxis
      ? `| State | Viewport | Scheme | Result | ${provenance} | Artifacts |`
      : `| State | Viewport | Result | ${provenance} | Artifacts |`,
    colorSchemeAxis
      ? "| --- | --- | --- | --- | --- | --- |"
      : "| --- | --- | --- | --- | --- |",
  ];
  const tableCell = (value: string) =>
    value.replaceAll("|", "\\|").replace(/\r\n?|\n/g, "<br>");
  for (const tuple of options.tuples) {
    const result = passed(tuple)
      ? "passed"
      : `failed: ${failure(tuple)?.message ?? "expectation mismatch"}`;
    const targetProvenance =
      electronTarget !== undefined
        ? electronTarget.window.title
        : tuple.metadataUrl?.kind === "literal"
          ? tuple.metadataUrl.url
          : (tuple.metadataUrl?.template ?? "unresolved");
    const links = await existingArtifactLinks(options.stagingDirectory, tuple);
    lines.push(
      colorSchemeAxis
        ? `| ${tuple.state.id} | ${tuple.viewport.name} | ${tuple.colorScheme ?? "light"} | ${tableCell(result)} | ${tableCell(targetProvenance)} | ${links.join(" · ")} |`
        : `| ${tuple.state.id} | ${tuple.viewport.name} | ${tableCell(result)} | ${tableCell(targetProvenance)} | ${links.join(" · ")} |`,
    );
  }
  lines.push("");
  if (options.combinations !== undefined)
    lines.push(...combinationLines(options.combinations));
  await writeFile(
    join(options.stagingDirectory, "baseline.md"),
    `${lines.join("\n")}\n`,
  );
  return counts;
}

async function filesBelow(directory: string): Promise<string[]> {
  const results: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) results.push(...(await filesBelow(path)));
    else if (entry.isFile()) results.push(path);
  }
  return results;
}

function secretsOf(
  environments: NodeJS.ProcessEnv[],
): Array<{ name: string; value: Buffer }> {
  const secrets: Array<{ name: string; value: Buffer }> = [];
  const seen = new Set<string>();
  for (const environment of environments) {
    for (const [name, value] of Object.entries(environment)) {
      if (
        /_(TOKEN|SECRET|KEY)$/.test(name) &&
        value !== undefined &&
        value.length > 0
      ) {
        const identity = `${name}\0${value}`;
        if (!seen.has(identity)) {
          seen.add(identity);
          secrets.push({ name, value: Buffer.from(value) });
        }
      }
    }
  }
  return secrets;
}

export type SecretScanStats = {
  /** Files read. */
  files: number;
  /** Bytes read. */
  bytes: number;
  /** Files whose content was already scanned clean against the same secrets. */
  skipped: number;
  /** Wall time spent in scans. */
  ms: number;
};
export type SecretScanner = {
  scan(directory: string, environments: NodeJS.ProcessEnv[]): Promise<void>;
  readonly stats: SecretScanStats;
};

/**
 * A run's secret scanner. Every file is read, but bytes whose sha256 was
 * already scanned clean against the identical secret set are not searched
 * again: the same bytes against the same secrets cannot give another answer.
 * A changed secret set (a server environment added mid-run) starts a fresh
 * memo, so nothing scanned earlier escapes the new secrets.
 */
export function createSecretScanner(
  clock: () => number = () => performance.now(),
): SecretScanner {
  const stats: SecretScanStats = { files: 0, bytes: 0, skipped: 0, ms: 0 };
  let memoKey: string | undefined;
  let clean = new Set<string>();
  return {
    stats,
    async scan(directory, environments) {
      const started = clock();
      try {
        const secrets = secretsOf(environments);
        if (secrets.length === 0) return;
        const identity = createHash("sha256");
        for (const { name, value } of secrets)
          identity.update(name).update("\0").update(value).update("\0");
        const key = identity.digest("hex");
        if (key !== memoKey) {
          memoKey = key;
          clean = new Set();
        }
        for (const file of await filesBelow(directory)) {
          const contents = await readFile(file);
          stats.files += 1;
          stats.bytes += contents.length;
          const digest = createHash("sha256").update(contents).digest("hex");
          if (clean.has(digest)) {
            stats.skipped += 1;
            continue;
          }
          for (const { name, value } of secrets) {
            if (contents.includes(value)) {
              throw new IdiomError(
                `secret scan found ${name} in ${relative(directory, file)}; no capture was published`,
              );
            }
          }
          clean.add(digest);
        }
      } finally {
        stats.ms += Math.max(0, clock() - started);
      }
    },
  };
}

export async function scanForSecrets(
  stagingDirectory: string,
  environments: NodeJS.ProcessEnv[],
): Promise<void> {
  await createSecretScanner().scan(stagingDirectory, environments);
}

export async function publishArtifacts(
  workspace: ArtifactWorkspace,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (workspace.lifecycle) {
    await workspace.lifecycle.complete(
      JSON.parse(
        await readFile(join(workspace.stagingDirectory, "run.json"), "utf8"),
      ) as RunRecord,
      () =>
        installArtifactTree(
          workspace.stagingDirectory,
          workspace.finalDirectory,
        ),
      signal,
    );
  } else await rename(workspace.stagingDirectory, workspace.finalDirectory);
}

export async function cleanupWorkspace(
  workspace: ArtifactWorkspace,
): Promise<void> {
  const results = await Promise.allSettled([
    rm(workspace.dataDirectory, { recursive: true, force: true }),
    rm(workspace.stagingDirectory, { recursive: true, force: true }),
  ]);
  const rejected = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (rejected !== undefined) throw rejected.reason;
}
