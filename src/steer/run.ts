import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { projectChecksConfig } from "../checks/project-config.js";
import type { CheckTuple, ScalesConfig } from "../checks/types.js";
import { IdiomError } from "../errors.js";
import { takeFixSnapshot } from "../fix/check.js";
import { loadRunTuples } from "../review/artifacts.js";
import type { ReviewDependencies } from "../review/run.js";
import type { Flow } from "../schemas/flow.js";
import type { SystemTokens } from "../system/token-types.js";
import { collectSystemTokens } from "../system/tokens.js";
import { validateProject } from "../validation.js";
import { planSteer } from "./plan.js";
import { renderSteerPlan } from "./spec.js";
import { collectSteerSystem, parseTarget, scopedElements } from "./system.js";
import type {
  SteerChange,
  SteerExhausted,
  SteerPlan,
  SteerVerb,
} from "./types.js";

export type SteerSnapshot = {
  projectDirectory: string;
  runDirectory: string;
  flow: Flow;
  tuples: CheckTuple[];
  scales: ScalesConfig;
  tokens: SystemTokens;
  designFile: string;
};

export type SteerSnapshotOptions = {
  flow?: string | undefined;
  target?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  review?: ReviewDependencies | undefined;
};

export type SteerDependencies = {
  snapshot?:
    | ((options: SteerSnapshotOptions) => Promise<SteerSnapshot>)
    | undefined;
  review?: ReviewDependencies | undefined;
  now?: (() => Date) | undefined;
};

export type SteerResult = {
  verb: SteerVerb;
  flow: string;
  target?: string | undefined;
  /** The full-flow run the plan was computed from; verify compares against it. */
  run: string;
  runDirectory: string;
  planPath?: string | undefined;
  /** The plan as Markdown; absent when the system has no further step. */
  markdown?: string | undefined;
  changes: SteerChange[];
  exhausted: SteerExhausted[];
  message: string;
  /** The verify command to run after applying the plan. */
  next?: string | undefined;
};

/** The one flow a steer applies to. */
async function resolveFlow(options: SteerSnapshotOptions): Promise<string> {
  if (options.flow !== undefined) return options.flow;
  const validated = await validateProject({
    project: options.project,
    cwd: options.cwd,
  });
  const flows = validated.flows.map(({ flow }) => flow);
  if (flows.length === 1) return (flows[0] as Flow).id;
  const target = options.target?.trim();
  if (target?.startsWith("/")) {
    const matching = flows.filter((flow) => {
      try {
        parseTarget(target, flow);
        return true;
      } catch {
        return false;
      }
    });
    if (matching.length === 1) return (matching[0] as Flow).id;
    throw new IdiomError(
      `${matching.length === 0 ? "no flow has" : "several flows have"} a state at ${target}; pass --flow with one of: ${(matching.length === 0 ? flows : matching).map((flow) => flow.id).join(", ")}`,
    );
  }
  throw new IdiomError(
    flows.length === 0
      ? "no flows configured; run idiom init --flows first"
      : `steer applies to one flow; pass --flow with one of: ${flows.map((flow) => flow.id).join(", ")}`,
  );
}

/** A fresh complete full-flow capture, its tuples and the project's declared system. */
export async function takeSteerSnapshot(
  options: SteerSnapshotOptions,
): Promise<SteerSnapshot> {
  const flowId = await resolveFlow(options);
  const validated = await validateProject({
    project: options.project,
    cwd: options.cwd,
    flow: flowId,
  });
  const flow = validated.flows[0]?.flow;
  if (flow === undefined || flow.id !== flowId)
    throw new IdiomError(`flow ${flowId} was not validated`);
  // Fail on a bad target before spending a capture.
  if (options.target !== undefined) parseTarget(options.target, flow);
  const snapshot = await takeFixSnapshot({
    flow: flowId,
    project: options.project,
    cwd: options.cwd,
    dependencies: options.review,
  });
  const loaded = await loadRunTuples(validated, flow, snapshot.runDirectory);
  return {
    projectDirectory: snapshot.projectDirectory,
    runDirectory: snapshot.runDirectory,
    flow,
    tuples: loaded.tuples,
    scales: (await projectChecksConfig(validated)).scales,
    tokens: await collectSystemTokens(
      validated.projectDirectory,
      validated.project.design.tokensFile,
      validated.project.design.tokens,
    ),
    designFile: snapshot.designFile,
  };
}

export async function runSteer(options: {
  verb: SteerVerb;
  target?: string | undefined;
  flow?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  dependencies?: SteerDependencies | undefined;
}): Promise<SteerResult> {
  const dependencies = options.dependencies ?? {};
  const snapshot = await (dependencies.snapshot ?? takeSteerSnapshot)({
    flow: options.flow,
    target: options.target,
    project: options.project,
    cwd: options.cwd,
    review: dependencies.review,
  });
  const target =
    options.target === undefined
      ? undefined
      : parseTarget(options.target, snapshot.flow);
  const system = collectSteerSystem({
    tuples: snapshot.tuples,
    scales: snapshot.scales,
    tokens: snapshot.tokens,
  });
  const run = basename(snapshot.runDirectory);
  const plan: SteerPlan = planSteer({
    verb: options.verb,
    flow: snapshot.flow.id,
    target,
    targetText: options.target?.trim(),
    run,
    tuples: snapshot.tuples,
    system,
  });
  if (
    target?.kind === "component" &&
    scopedElements(snapshot.tuples, target).length === 0
  )
    throw new IdiomError(
      `steer target ${target.selector} matches no captured element in flow ${snapshot.flow.id}`,
    );
  const base = {
    verb: options.verb,
    flow: snapshot.flow.id,
    ...(plan.target === undefined ? {} : { target: plan.target }),
    run,
    runDirectory: snapshot.runDirectory,
    changes: plan.changes,
    exhausted: plan.exhausted,
  };
  if (plan.changes.length === 0)
    return {
      ...base,
      message: `No further step in your system: ${plan.exhausted.map(({ reason }) => reason).join("; ")}`,
    };
  const now = dependencies.now?.() ?? new Date();
  const directory = join(
    snapshot.projectDirectory,
    ".idiom",
    "reports",
    `steer-${options.verb}-${now.toISOString().replaceAll(":", "-").replaceAll(".", "-")}`,
  );
  await mkdir(directory, { recursive: true });
  const planPath = join(directory, "plan.md");
  const shownPath = relative(snapshot.projectDirectory, planPath);
  const markdown = renderSteerPlan(plan, system, {
    projectDirectory: snapshot.projectDirectory,
    designFile: snapshot.designFile,
    planPath: shownPath,
  });
  await writeFile(planPath, markdown);
  return {
    ...base,
    planPath: resolve(planPath),
    markdown,
    message: `Steer ${options.verb}: ${plan.changes.length} change(s) inside your system — ${planPath}`,
    next: `idiom verify ${snapshot.flow.id} --spec ${shownPath}`,
  };
}
