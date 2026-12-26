import { mkdtemp, readdir, rm, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  bindProjectToPort,
  type PortReservation,
  requestedPort,
  reservePort,
} from "../capture/port.js";
import {
  isPortOpen,
  type OwnedServer,
  type ProcessDependencies,
  runServerBuild,
  runSetupSteps,
  serverRegistryFor,
  startServer,
} from "../capture/process.js";
import { sourceStatus } from "../capture/resolve.js";
import {
  PARTIAL_REPORT,
  recoverInterruptedRun,
} from "../capture/run-lifecycle.js";
import { runProgress, tupleLabel } from "../capture/run-progress.js";
import { loadRunRecord, type RunRecord } from "../capture/run-record.js";
import { serverFailureHint } from "../capture/server-diagnosis.js";
import {
  type LeftoverServer,
  leftoverServerMessage,
  reapLeftoverServers,
} from "../capture/server-registry.js";
import type { ActorDependencies } from "../decisions/actor.js";
import type { FigmaDependencies } from "../design/figma/client.js";
import { IdiomError, RunFailure, type RunFailureJson } from "../errors.js";
import { integrityCheck } from "../integrity/run.js";
import type { VendoredDependencies } from "../integrity/vendored.js";
import {
  MINIMUM_NODE,
  NODE_UPGRADE_HINT,
  nodeVersionProblem,
} from "../node-version.js";
import {
  type LiveRunRecovery,
  recoverOrphanedLiveRuns,
} from "../playwright/recover.js";
import { validateForRun } from "../preflight.js";
import { directoryBytes, formatGB, GB } from "../report/directory-size.js";
import { keptRunsRoot } from "../report/kept-runs.js";
import { preflightFindingNameRegistry } from "../review/names.js";
import {
  nameList,
  RULINGS_FIX,
  rulingHeadingsLine,
  rulingHealth,
  rulingMissingLines,
} from "../rulings/health.js";
import { isWebFlow } from "../schemas/flow.js";
import type { Project } from "../schemas/project.js";
import {
  checkFigmaDrift,
  type FigmaDriftCheck,
} from "../system/figma-drift.js";
import { conditionLine, fromVendoredEdit } from "../unattended/condition.js";
import { conditionStorePath, openConditions } from "../unattended/store.js";
import {
  inspectSurfaces,
  type SurfaceDependencies,
  type SurfacesReport,
} from "./surfaces.js";

export type DoctorStepId =
  | "node"
  | "config"
  | "registry"
  | "rulings"
  | "tree"
  | "disk"
  | "port"
  | "setup"
  | "build"
  | "start"
  | "ready"
  | "shutdown";

export type DoctorStep = {
  id: DoctorStepId;
  status: "pass" | "fail" | "warn" | "skip";
  ms: number;
  detail?: string | undefined;
  hint?: string | undefined;
};

/** The newest check of a flow stopped before it finished. */
export type InterruptedRun = {
  runId: string;
  flow: string;
  reason: "signal" | "process-gone" | "capture-failed";
  endedAt?: string | undefined;
  finished: number;
  total: number;
  inProgress: Array<
    import("../capture/scope.js").Coordinate & {
      phase: import("../capture/run-progress.js").RunPhase;
    }
  >;
};

export type DoctorReport = {
  flow?: string | undefined;
  ok: boolean;
  steps: DoctorStep[];
  /** Flows whose newest run was interrupted; advisory, never affects `ok`. */
  interruptedRuns?: InterruptedRun[] | undefined;
  /**
   * Live test runs a killed runner left unfinished, finalized now; present
   * only when any were found. Informational, never affects `ok`.
   */
  liveRunRecovery?: LiveRunRecovery | undefined;
  /** Servers an earlier, killed run left behind; present only when any were found. */
  leftovers?: LeftoverServer[] | undefined;
  failure?: RunFailureJson | undefined;
  /** Where Idiom is wired; informational, never affects `ok`. */
  surfaces?: SurfacesReport | undefined;
  /**
   * Open conditions unattended runs (nightly, gate, verify) recorded: the app
   * could not start, no usable baseline, a broken expectation. Informational,
   * never affects `ok`; present only when any are open.
   */
  conditions?: DoctorCondition[] | undefined;
  /**
   * Figma files recorded in `design.sources`, checked for variables that
   * changed since `system --learn` (skipped with a note without
   * FIGMA_TOKEN). Advisory, never affects `ok`.
   */
  figmaDrift?: FigmaDriftCheck[] | undefined;
};

export type DoctorCondition = {
  key: string;
  cause: string;
  line: string;
  mode: string;
  firstSeen: string;
  lastSeen: string;
  runs: number;
  ticket?: string | undefined;
  /** A gate verdict (`unjudged`, `not-covered`) rather than a setup break. */
  verdict?: string | undefined;
  /** Recorded for doctor only (low probe reach); never failed a run. */
  advisory?: boolean | undefined;
};

export type DoctorDependencies = {
  process?: ProcessDependencies | undefined;
  inheritedEnvironment?: NodeJS.ProcessEnv | undefined;
  nodeVersion?: string | undefined;
  onLeftoverServer?: ((message: string) => void) | undefined;
  surfaces?: SurfaceDependencies | undefined;
  /** The Figma API for the token drift check; tests record it. */
  figma?: FigmaDependencies | undefined;
  /** The disk step's readers of free space and directory size, in bytes. */
  disk?: Partial<DiskReaders> | undefined;
  /** The integrity check's seams (agent hints, plugin location). */
  integrity?:
    | {
        actor?: ActorDependencies | undefined;
        vendored?: VendoredDependencies | undefined;
      }
    | undefined;
};

type DiskReaders = {
  /** Free bytes on the volume holding a directory. */
  freeBytes: (directory: string) => Promise<number>;
  directoryBytes: (directory: string) => Promise<number>;
};

const DISK_WARN_BYTES = 5 * GB;
const DISK_FAIL_BYTES = 1 * GB;

const STEP_ORDER: DoctorStepId[] = [
  "node",
  "config",
  "registry",
  "rulings",
  "tree",
  "disk",
  "port",
  "setup",
  "build",
  "start",
  "ready",
  "shutdown",
];
const READY_TIMEOUT_MS = 5_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function volumeFreeBytes(directory: string): Promise<number> {
  const { bavail, bsize } = await statfs(directory);
  return bavail * bsize;
}

/**
 * Whether the volume holding `.idiom/` has room for more runs. The kept build
 * runs are measured only when space is low.
 */
export async function diskCheck(
  options: { idiomDirectory: string; keptRunsRoot: string } & DiskReaders,
): Promise<Pick<DoctorStep, "status" | "hint"> & { detail: string }> {
  let free: number;
  try {
    free = await options.freeBytes(options.idiomDirectory);
  } catch (error) {
    return {
      status: "skip",
      detail: `free space could not be read: ${errorText(error)}`,
    };
  }
  const room = `${formatGB(free)} free on the volume holding .idiom/`;
  if (free >= DISK_WARN_BYTES) return { status: "pass", detail: room };
  const size = await options.directoryBytes(options.keptRunsRoot);
  return {
    status: free < DISK_FAIL_BYTES ? "fail" : "warn",
    detail: `${room}; kept build runs (.idiom/reports/.builds) use ${formatGB(size)}`,
    hint: `free disk space: remove old runs from ${options.keptRunsRoot}, or lower buildRuns.maxGB in .idiom/project.json`,
  };
}

/**
 * Boot the application server once, exactly as a capture would, and report
 * each step with its timing — so a run that cannot start says why in seconds.
 */
export async function runDoctor(options: {
  flow?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  port?: number | undefined;
  signal?: AbortSignal | undefined;
  /** Inspect where Idiom is wired (default true). */
  surfaces?: boolean | undefined;
  dependencies?: DoctorDependencies | undefined;
}): Promise<DoctorReport> {
  const surfaces =
    options.surfaces === false
      ? undefined
      : await inspectSurfaces({
          project: options.project,
          cwd: options.cwd,
          dependencies: options.dependencies?.surfaces,
        });
  const steps: DoctorStep[] = [];
  let conditions: DoctorCondition[] = [];
  let figmaDrift: FigmaDriftCheck[] | undefined;
  let leftovers: LeftoverServer[] = [];
  let interruptedRuns: InterruptedRun[] = [];
  let liveRunRecovery: LiveRunRecovery | undefined;
  let failure: RunFailure | undefined;
  const inherited = options.dependencies?.inheritedEnvironment ?? process.env;
  const processDependencies = options.dependencies?.process;
  const fetchReady = processDependencies?.fetch ?? globalThis.fetch;

  const fail = (step: DoctorStep, error: RunFailure) => {
    steps.push({
      ...step,
      status: "fail",
      detail: error.headline,
      hint: error.hint,
    });
    failure ??= error;
  };
  const timed = async <T>(work: () => Promise<T>) => {
    const started = performance.now();
    try {
      return { value: await work(), ms: elapsed(started) };
    } catch (error) {
      return { error, ms: elapsed(started) };
    }
  };
  const skipRest = (detail: string) => {
    for (const id of STEP_ORDER)
      if (!steps.some((step) => step.id === id))
        steps.push({ id, status: "skip", ms: 0, detail });
  };
  const report = (): DoctorReport => {
    const ordered = STEP_ORDER.flatMap((id) =>
      steps.filter((step) => step.id === id),
    );
    return {
      ...(options.flow === undefined ? {} : { flow: options.flow }),
      ok: failure === undefined,
      steps: ordered,
      ...(leftovers.length === 0 ? {} : { leftovers }),
      ...(interruptedRuns.length === 0 ? {} : { interruptedRuns }),
      ...(liveRunRecovery === undefined ||
      (liveRunRecovery.recovered.length === 0 &&
        liveRunRecovery.failed.length === 0)
        ? {}
        : { liveRunRecovery }),
      ...(failure === undefined ? {} : { failure: failure.failureJson() }),
      ...(surfaces === undefined ? {} : { surfaces }),
      ...(conditions.length === 0 ? {} : { conditions }),
      ...(figmaDrift === undefined ? {} : { figmaDrift }),
    };
  };

  // node: the launcher refuses an old Node first; this reports it for in-process callers.
  const nodeStarted = performance.now();
  const nodeVersion =
    options.dependencies?.nodeVersion ?? process.versions.node;
  const nodeProblem = nodeVersionProblem(nodeVersion);
  if (nodeProblem !== undefined) {
    fail(
      { id: "node", status: "fail", ms: elapsed(nodeStarted) },
      new RunFailure({
        stage: "preflight",
        cause: "node-version",
        headline: nodeProblem,
        hint: NODE_UPGRADE_HINT,
      }),
    );
    skipRest(`Node ${MINIMUM_NODE} or newer is required`);
    return report();
  }
  steps.push({
    id: "node",
    status: "pass",
    ms: elapsed(nodeStarted),
    detail: `Node ${nodeVersion}; Idiom needs Node ${MINIMUM_NODE} or newer`,
  });

  // config
  const config = await timed(() => validateForRun(options));
  if ("error" in config) {
    if (!(config.error instanceof RunFailure)) throw config.error;
    fail({ id: "config", status: "fail", ms: config.ms }, config.error);
    skipRest("config must validate first");
    return report();
  }
  const validated = config.value;
  conditions = await openDoctorConditions(
    validated.stateProjectDirectory ?? validated.projectDirectory,
    {
      projectDirectory: validated.projectDirectory,
      cwd: options.cwd,
      integrity: options.dependencies?.integrity,
    },
  );
  steps.push({
    id: "config",
    status: "pass",
    ms: config.ms,
    detail: `${validated.flows.length} flow(s) valid${
      validated.project.design.sources?.length
        ? `; tokens learned from ${validated.project.design.sources
            .map((s) =>
              s.kind === "figma"
                ? `figma ${s.source} (version ${s.version})`
                : `${s.kind} ${s.source}`,
            )
            .join(", ")}`
        : ""
    }`,
  });
  if (validated.project.design.sources?.some((s) => s.kind === "figma"))
    // Without FIGMA_TOKEN this records a skip note and touches no network.
    figmaDrift = await checkFigmaDrift(
      validated.projectDirectory,
      validated.project,
      { figma: { env: inherited, ...options.dependencies?.figma } },
    );
  interruptedRuns = await findInterruptedRuns(
    join(
      validated.stateProjectDirectory ?? validated.projectDirectory,
      ".idiom",
      "reports",
    ),
    validated.flows.map((entry) => entry.flow.id),
  );
  liveRunRecovery = await recoverOrphanedLiveRuns({
    projectDirectory: validated.projectDirectory,
  }).catch((error: unknown) => ({
    recovered: [],
    failed: [
      {
        step: "recovery" as const,
        message: error instanceof Error ? error.message : String(error),
      },
    ],
  }));

  // A server an earlier, killed run left on the port is stopped before the
  // port step probes it.
  const reaping = serverRegistryFor(processDependencies);
  if (reaping !== undefined) {
    leftovers = await reapLeftoverServers(validated.projectDirectory, reaping);
    for (const leftover of leftovers)
      options.dependencies?.onLeftoverServer?.(leftoverServerMessage(leftover));
  }

  // registry
  const registry = await timed(() =>
    preflightFindingNameRegistry({
      projectDirectory: validated.projectDirectory,
    }),
  );
  if ("error" in registry) {
    if (!(registry.error instanceof RunFailure)) throw registry.error;
    fail({ id: "registry", status: "fail", ms: registry.ms }, registry.error);
  } else
    steps.push({
      id: "registry",
      status: "pass",
      ms: registry.ms,
      detail: "finding-name registry readable",
    });

  // rulings: a named ruling this checkout cannot read is lost law.
  const designFile = validated.project.design.designFile;
  const rulings = await timed(() =>
    rulingHealth({
      projectDirectory:
        validated.stateProjectDirectory ?? validated.projectDirectory,
      designFile,
    }),
  );
  if ("error" in rulings) {
    if (!(rulings.error instanceof IdiomError)) throw rulings.error;
    fail(
      { id: "rulings", status: "fail", ms: rulings.ms },
      new RunFailure({
        stage: "preflight",
        cause: "rulings-unreadable",
        headline: rulings.error.message,
        hint: `fix the ruling blocks in ${designFile} or run idiom validate`,
      }),
    );
  } else {
    const health = rulings.value;
    const step = { id: "rulings" as const, ms: rulings.ms };
    const missing = rulingMissingLines(health);
    if (missing.length > 0)
      fail(
        { ...step, status: "fail" },
        new RunFailure({
          stage: "preflight",
          cause: "rulings-unreadable",
          headline: missing.join("; "),
          hint: RULINGS_FIX,
        }),
      );
    if (health.unconfirmed.length > 0)
      steps.push({
        ...step,
        status: "warn",
        detail: `${health.unconfirmed.length} named ruling question(s) unconfirmed: ${nameList(health.unconfirmed)}`,
        hint: "answer each with idiom ruling --decision <name>, or run idiom ruling import where the ruling blocks are",
      });
    const headings = rulingHeadingsLine(health);
    if (headings !== undefined)
      steps.push({ ...step, status: "warn", detail: headings });
    if (!steps.some((entry) => entry.id === "rulings"))
      steps.push({
        ...step,
        status: "pass",
        detail: `${health.named === 0 ? "no rulings named" : `${health.read} named ruling(s) readable`}${health.open.length === 0 ? "" : `; ${health.open.length} open question(s)`}`,
      });
  }

  // tree: a warning only; doctor never records a baseline.
  const tree = await timed(() =>
    sourceStatus(validated.projectDirectory, {
      ignoreDirty: validated.project.baselines?.ignoreDirty,
    }),
  );
  if ("error" in tree)
    steps.push({
      id: "tree",
      status: "warn",
      ms: tree.ms,
      detail: errorText(tree.error),
      hint: "baselines are recorded from a committed Git worktree",
    });
  else if (tree.value.dirty) {
    const paths = tree.value.dirtyPaths;
    steps.push({
      id: "tree",
      status: "warn",
      ms: tree.ms,
      detail: `a baseline cannot be recorded until these are committed: ${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` (+${paths.length - 5} more)` : ""}`,
      hint: "commit or stash, or check with --all",
    });
  } else
    steps.push({
      id: "tree",
      status: "pass",
      ms: tree.ms,
      detail: `clean at ${tree.value.commit.slice(0, 12)}`,
    });

  // disk: the volume the kept build runs (the primary checkout's) are on.
  const diskStarted = performance.now();
  const keptRoot = await keptRunsRoot(
    validated.stateProjectDirectory ?? validated.projectDirectory,
  );
  const { status, detail, hint } = await diskCheck({
    idiomDirectory: dirname(dirname(keptRoot)),
    keptRunsRoot: keptRoot,
    freeBytes: options.dependencies?.disk?.freeBytes ?? volumeFreeBytes,
    directoryBytes:
      options.dependencies?.disk?.directoryBytes ?? directoryBytes,
  });
  const disk = { id: "disk" as const, status, ms: elapsed(diskStarted) };
  if (status === "fail")
    fail(
      disk,
      new RunFailure({
        stage: "preflight",
        cause: "disk-low",
        headline: detail,
        hint: hint ?? "free disk space",
      }),
    );
  else steps.push({ ...disk, detail, hint });

  const flow =
    options.flow === undefined ? undefined : validated.flows[0]?.flow;
  if (flow !== undefined && !isWebFlow(flow)) {
    skipRest("Electron flows launch the app directly");
    return report();
  }

  const original = validated.project;
  let reservation: PortReservation | undefined;
  let server: OwnedServer | undefined;
  let dataDirectory: string | undefined;
  const serverFailure = (
    cause: string,
    headline: string,
    hint: string,
    detail?: string,
  ) =>
    new RunFailure({
      stage: "server",
      cause,
      headline,
      hint,
      ...(detail === undefined ? {} : { detail }),
    });
  try {
    // port
    const portStarted = performance.now();
    let project: Project;
    let portTaken: boolean;
    try {
      let port = requestedPort({
        flag: options.port,
        environment: inherited,
        project: original,
      });
      const pinned = port !== undefined;
      if (port === undefined) {
        reservation = await reservePort(original.server.port);
        port = reservation.port;
      }
      project = bindProjectToPort(original, port);
      const ready = new URL(project.server.readyUrl);
      const readyHost = ready.hostname.replace(/^\[(.*)\]$/, "$1");
      const detail = `bound ${port} (configured ${original.server.port}, fixedPort ${original.server.fixedPort === true ? "true" : "false"})`;
      // A reserved port is held by doctor itself; only a pinned one can be taken.
      portTaken = pinned && (await isPortOpen(port, readyHost));
      if (portTaken)
        fail(
          { id: "port", status: "fail", ms: elapsed(portStarted), detail },
          serverFailure(
            "port-in-use",
            `server failed to start: port ${port} in use — ${project.server.readyUrl} already answers`,
            serverFailureHint({
              cause: "port-in-use",
              output: "",
              project: original,
              port,
            }),
          ),
        );
      else
        steps.push({
          id: "port",
          status: "pass",
          ms: elapsed(portStarted),
          detail,
        });
    } catch (error) {
      if (!(error instanceof IdiomError)) throw error;
      fail(
        { id: "port", status: "fail", ms: elapsed(portStarted) },
        serverFailure(
          "port-config",
          `server failed to start: ${errorText(error)}`,
          "fix the port settings in .idiom/project.json, --port or IDIOM_PORT",
        ),
      );
      skipRest("no port to start on");
      return report();
    }
    if (portTaken) {
      skipRest("the port is not free");
      return report();
    }

    dataDirectory = await mkdtemp(join(tmpdir(), "idiom-doctor-"));
    const data = dataDirectory;

    // setup
    if (flow !== undefined && flow.setup.length > 0) {
      const setup = await timed(() =>
        runSetupSteps({
          projectDirectory: validated.projectDirectory,
          flow,
          dataDirectory: data,
          inheritedEnvironment: inherited,
          dependencies: processDependencies,
          signal: options.signal,
        }),
      );
      if ("error" in setup) {
        stepFailure("setup", setup.ms, setup.error, "setup-failed");
        skipRest("setup must succeed first");
        return report();
      }
      steps.push({
        id: "setup",
        status: "pass",
        ms: setup.ms,
        detail: `${flow.setup.length} step(s)`,
      });
    } else
      steps.push({
        id: "setup",
        status: "skip",
        ms: 0,
        detail: "no flow setup steps",
      });

    // build
    const build = await timed(() =>
      runServerBuild({
        projectDirectory: validated.projectDirectory,
        project,
        dataDirectory: data,
        port: project.server.port,
        signal: options.signal,
        inheritedEnvironment: inherited,
        dependencies: processDependencies,
      }),
    );
    if ("error" in build) {
      stepFailure("build", build.ms, build.error, "build-failed");
      skipRest("the build must succeed first");
      return report();
    }
    const environment = build.value;
    steps.push({
      id: "build",
      status: "pass",
      ms: build.ms,
      detail: project.server.build === "" ? "no build command" : "built",
    });
    const held = reservation;
    reservation = undefined;
    await held?.release();

    // start
    const start = await timed(() =>
      startServer({
        projectDirectory: validated.projectDirectory,
        project,
        environment,
        configuredPort: original.server.port,
        signal: options.signal,
        dependencies: processDependencies,
        onOwned: (owned) => {
          server = owned;
        },
      }),
    );
    if ("error" in start) {
      // startServer already stopped what it started.
      server = undefined;
      stepFailure("start", start.ms, start.error, "server-exited");
      skipRest("the server did not start");
      return report();
    }
    steps.push({
      id: "start",
      status: "pass",
      ms: start.ms,
      detail: `ready at ${project.server.readyUrl}`,
    });

    // ready
    const ready = await timed(async () => {
      const response = await fetchReady(project.server.readyUrl, {
        signal: AbortSignal.timeout(READY_TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.status;
    });
    if ("error" in ready || ready.value !== 200) {
      const status =
        "error" in ready ? errorText(ready.error) : String(ready.value);
      fail(
        { id: "ready", status: "fail", ms: ready.ms },
        serverFailure(
          "ready-url",
          `server failed to start: ${project.server.readyUrl} returned ${status}`,
          `server.readyUrl returned ${status}; point it at a page that returns 200`,
        ),
      );
    } else
      steps.push({
        id: "ready",
        status: "pass",
        ms: ready.ms,
        detail: `${project.server.readyUrl} returned 200`,
      });

    // shutdown
    const owned = server as OwnedServer | undefined;
    server = undefined;
    const shutdown = await timed(async () => owned?.stop());
    if ("error" in shutdown)
      fail(
        { id: "shutdown", status: "fail", ms: shutdown.ms },
        serverFailure(
          "server-shutdown",
          `server did not shut down: ${errorText(shutdown.error)}`,
          "make server.start exit on SIGTERM and release its port",
        ),
      );
    else
      steps.push({
        id: "shutdown",
        status: "pass",
        ms: shutdown.ms,
        detail: `port ${project.server.port} released`,
      });
    return report();
  } finally {
    const cleanup = [
      (server as OwnedServer | undefined)?.stop(),
      reservation?.release(),
      dataDirectory === undefined
        ? undefined
        : rm(dataDirectory, { recursive: true, force: true }),
    ];
    await Promise.allSettled(cleanup);
  }

  function stepFailure(
    id: DoctorStepId,
    ms: number,
    error: unknown,
    cause: string,
  ) {
    if (!(error instanceof IdiomError)) throw error;
    fail(
      { id, status: "fail", ms },
      error instanceof RunFailure
        ? error
        : serverFailure(
            cause,
            `server failed to start: ${error.message.split("\n")[0]}`,
            id === "setup"
              ? "run the flow's setup steps yourself to see why they fail"
              : "run server.build yourself to see why it fails",
            error.message.split("\n").slice(1).join("\n") || undefined,
          ),
    );
  }
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}

/** Vendored Idiom files edited, found by this doctor run (mode `doctor`). */
async function liveVendoredConditions(options: {
  projectDirectory: string;
  cwd?: string | undefined;
  integrity?: DoctorDependencies["integrity"];
}): Promise<DoctorCondition[]> {
  try {
    const result = await integrityCheck({
      projectDirectory: options.projectDirectory,
      cwd: options.cwd,
      config: false,
      actor: options.integrity?.actor,
      vendoredDependencies: options.integrity?.vendored,
    });
    const now = new Date().toISOString();
    return result.vendored.map((edit) => {
      const condition = fromVendoredEdit({
        mode: "gate",
        path: edit.path,
        detail: edit.detail,
      });
      return {
        key: condition.key,
        cause: condition.cause,
        line: conditionLine(condition).replace(/^idiom gate:/, "idiom doctor:"),
        mode: "doctor",
        firstSeen: now,
        lastSeen: now,
        runs: 1,
        advisory: true,
      };
    });
  } catch {
    return [];
  }
}

async function openDoctorConditions(
  projectDirectory: string,
  live?: Parameters<typeof liveVendoredConditions>[0] | undefined,
): Promise<DoctorCondition[]> {
  const found = live === undefined ? [] : await liveVendoredConditions(live);
  const stored = await storedDoctorConditions(projectDirectory);
  return [
    ...stored,
    ...found.filter(
      (condition) => !stored.some((entry) => entry.key === condition.key),
    ),
  ];
}

async function storedDoctorConditions(
  projectDirectory: string,
): Promise<DoctorCondition[]> {
  try {
    const entries = await openConditions(
      await conditionStorePath({ projectDirectory }),
    );
    return entries.map((entry) => ({
      key: entry.key,
      cause: entry.cause,
      line: entry.line,
      mode: entry.mode,
      firstSeen: entry.firstSeen,
      lastSeen: entry.lastSeen,
      runs: entry.runs,
      ...(entry.ticket === undefined ? {} : { ticket: entry.ticket }),
      ...(entry.verdict === undefined ? {} : { verdict: entry.verdict }),
      ...(entry.advisory === true ? { advisory: true } : {}),
    }));
  } catch {
    return [];
  }
}

/**
 * Each flow's newest run, when it was interrupted. A run left `running` by a
 * process that is gone is sealed first, as the next check would.
 */
export async function findInterruptedRuns(
  reports: string,
  flows: readonly string[],
): Promise<InterruptedRun[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(reports, { withFileTypes: true });
  } catch {
    return [];
  }
  const newest = new Map<string, RunRecord>();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const directory = join(reports, entry.name);
    try {
      await recoverInterruptedRun(directory, { diagnostic: () => undefined });
      const record = await loadRunRecord(directory);
      if (record?.status === undefined || !flows.includes(record.flow))
        continue;
      const held = newest.get(record.flow);
      if (
        held === undefined ||
        (record.startedAt ?? "") > (held.startedAt ?? "") ||
        ((record.startedAt ?? "") === (held.startedAt ?? "") &&
          (record.runId ?? "") > (held.runId ?? ""))
      )
        newest.set(record.flow, record);
    } catch {
      // Not a lifecycle run doctor can read.
    }
  }
  return flows.flatMap((flow): InterruptedRun[] => {
    const record = newest.get(flow);
    if (record?.status !== "interrupted") return [];
    const progress = runProgress(record);
    return [
      {
        runId: record.runId ?? "",
        flow,
        reason: record.interruption?.reason ?? "process-gone",
        ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
        finished: progress.finished.length,
        total: progress.total,
        inProgress: progress.inProgress,
      },
    ];
  });
}

export function interruptedRunLine(run: InterruptedRun): string {
  const running =
    run.inProgress.length === 0
      ? ""
      : ` with ${run.inProgress
          .slice(0, 3)
          .map((tuple) => `${tupleLabel(tuple)} in progress (${tuple.phase})`)
          .join(
            ", ",
          )}${run.inProgress.length > 3 ? ` and ${run.inProgress.length - 3} more` : ""}`;
  return `Last check of ${run.flow} (${run.runId}) stopped (${run.reason})${running}; ${run.finished} of ${run.total} finished. Partial list: .idiom/reports/${run.runId}/${PARTIAL_REPORT}`;
}
