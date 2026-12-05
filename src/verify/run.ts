import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { readDesignAssets } from "../brief/design-asset.js";
import {
  captureTupleKey,
  expectedCaptureTupleKeys,
  expectedStatusByState,
  selectCaptureTuples,
  selectColorSchemes,
} from "../capture/resolve.js";
import type { CaptureDependencies } from "../capture/run.js";
import { runCapture } from "../capture/run.js";
import { projectChecksConfig } from "../checks/project-config.js";
import { IdiomError } from "../errors.js";
import { annotateDeclaredExpectations } from "../findings/settings.js";
import { contractAuthorizer } from "../interaction-contract/authorization.js";
import { compareInteractions } from "../interaction-contract/compare.js";
import { interactionContractLines } from "../interaction-contract/report.js";
import type { InteractionContract } from "../interaction-contract/schema.js";
import { interactionSubjects } from "../interaction-contract/subjects.js";
import { recordVerifyReceipt } from "../receipt/verify.js";
import { buildVerificationCoverage } from "../report/coverage.js";
import { pngDataUri, writeHtmlReport } from "../report/html.js";
import { loadCaptureRun } from "../review/artifacts.js";
import { evaluateSteer } from "../steer/evaluate.js";
import { parseSteerBlock } from "../steer/spec.js";
import { parseTarget } from "../steer/system.js";
import type { SteerVerification } from "../steer/types.js";
import { collectSystemTokens } from "../system/tokens.js";
import {
  appStartKey,
  baselineKey,
  type ClearedScope,
  type Condition,
  ConditionsRaised,
  fromBrokenCoverage,
  fromInteractionContract,
  fromRunFailure,
} from "../unattended/condition.js";
import { validateProject } from "../validation.js";
import { unavailableAcceptance } from "./acceptance.js";
import {
  createAttachmentManifest,
  validateAttachmentManifest,
  writeAttachmentManifest,
} from "./attachments.js";
import { type GitTopology, resolveBaseline } from "./baseline.js";
import { writeBeforeAfterComposite } from "./compare.js";
import {
  type DesignAssetVerification,
  verifyDesignAssets,
} from "./design-assets.js";
import {
  evaluateVerification,
  type VerificationEvaluation,
} from "./evaluate.js";
import {
  verificationFilmstripRequests,
  verificationFilmstrips,
} from "./filmstrips.js";
import { renderVerificationHtmlReport } from "./html-report.js";
import {
  assertReplaceable,
  exists,
  publish,
  verifyOutputOwner,
} from "./output.js";
import { renderVerificationReport, writeVerificationReport } from "./report.js";
import { readVerificationSpec, selectFindingTuples } from "./spec.js";

export type VerifyDependencies = {
  capture?: CaptureDependencies | undefined;
  gitTopology?: GitTopology | undefined;
  now?: (() => Date) | undefined;
};

export type VerifyRunResult = {
  interactionContract?: InteractionContract | undefined;
  conditions?: Condition[] | undefined;
  verdict?: "unjudged" | undefined;
  receiptWarning?: string | undefined;
  reportPath: string;
  htmlReportPath: string;
  outputDirectory: string;
  outcome: "fixed" | "failed" | "no-findings";
  passed: boolean;
  findingCount: number;
  causes: string[];
  /** Available only after calibrated evaluation and report publication. */
  verdicts?: VerificationEvaluation["findings"] | undefined;
  newBlockers?: VerificationEvaluation["newBlockers"] | undefined;
  newFindings?: VerificationEvaluation["newFindings"] | undefined;
  coverage?: import("../report/coverage.js").ReportCoverage | undefined;
  /** Set when the build carries an Idiom design asset asserting this flow. */
  designAssets?: DesignAssetVerification | undefined;
  /** Set when the spec carries an idiom:steer block. */
  steer?: SteerVerification | undefined;
};

type VerifyTuple = {
  state: string;
  viewport: string;
  colorScheme?: string | undefined;
  failure?: unknown;
  mismatches: import("../capture/types.js").ExpectationMismatch[];
};

/**
 * Both recaptures' broken expectations as conditions, and what they cleared:
 * the app started, and each state captured cleanly at every coordinate.
 */
function verifyConditions(options: {
  flow: string;
  flowFile: string;
  legacyColorScheme: string;
  runs: ReadonlyArray<readonly VerifyTuple[]>;
}): { conditions: Condition[]; cleared: ClearedScope[] } {
  const broken = new Map<
    string,
    {
      state: string;
      viewport: string;
      colorScheme: string;
      mismatches: VerifyTuple["mismatches"];
    }
  >();
  const clean = new Map<string, Set<string>>();
  const dirty = new Set<string>();
  for (const tuples of options.runs)
    for (const tuple of tuples) {
      const colorScheme = tuple.colorScheme ?? options.legacyColorScheme;
      const coordinate = `${tuple.viewport}/${colorScheme}`;
      if (tuple.failure === undefined && tuple.mismatches.length > 0) {
        broken.set(`${tuple.state}\0${coordinate}`, {
          state: tuple.state,
          viewport: tuple.viewport,
          colorScheme,
          mismatches: tuple.mismatches,
        });
        dirty.add(tuple.state);
      } else if (tuple.failure !== undefined) dirty.add(tuple.state);
      else
        clean.set(
          tuple.state,
          (clean.get(tuple.state) ?? new Set()).add(coordinate),
        );
    }
  const conditions = fromBrokenCoverage({
    mode: "verify",
    flow: options.flow,
    broken: [...broken.values()],
    flowFile: options.flowFile,
  });
  return {
    conditions,
    cleared: [
      { key: appStartKey() },
      ...[...clean]
        .filter(([state]) => !dirty.has(state))
        .map(([state, coordinates]) => ({
          key: `expectation:${options.flow}/${state}`,
          coordinates: [...coordinates],
        })),
    ],
  };
}

function designAssetCauses(
  result: DesignAssetVerification | undefined,
): string[] {
  return (result?.briefs ?? []).flatMap((brief) => brief.failures);
}

function defaultOutput(projectDirectory: string, now: Date): string {
  return join(
    projectDirectory,
    ".idiom",
    "reports",
    `verify-${now.toISOString().replaceAll(":", "-").replaceAll(".", "-")}`,
  );
}

export async function runVerify(options: {
  flow: string;
  spec: string;
  project?: string | undefined;
  /** Refetch pinned Figma frames before the first recapture; the second reuses them. */
  refreshDesign?: boolean | undefined;
  cwd?: string | undefined;
  against?: string | undefined;
  out?: string | undefined;
  fullFlow?: boolean | undefined;
  dependencies?: VerifyDependencies | undefined;
  /** Receives the scopes the recaptures exercised cleanly (unattended conditions). */
  onCleared?: ((cleared: ClearedScope[]) => void) | undefined;
}): Promise<VerifyRunResult> {
  const checkCancelled = () =>
    options.dependencies?.capture?.signal?.throwIfAborted();
  checkCancelled();
  const validated = await validateProject({
    project: options.project,
    flow: options.flow,
    cwd: options.cwd,
  });
  const flow = validated.flows[0]?.flow;
  if (flow === undefined || flow.id !== options.flow)
    throw new IdiomError(`requested flow ${options.flow} was not validated`);
  const specPath = isAbsolute(options.spec)
    ? options.spec
    : resolve(validated.projectDirectory, options.spec);
  const findings = await readVerificationSpec(specPath);
  // A steer plan names its source run; verify recomputes the system from it.
  const steerBlock = parseSteerBlock(await readFile(specPath, "utf8"));
  if (steerBlock !== undefined && steerBlock.flow !== flow.id)
    throw new IdiomError(
      `the idiom:steer block names flow ${JSON.stringify(steerBlock.flow)}, expected ${JSON.stringify(flow.id)}`,
    );
  const steerTarget =
    steerBlock?.target === undefined
      ? undefined
      : parseTarget(steerBlock.target, flow);
  const against = options.against ?? steerBlock?.run;
  const fullFlow = options.fullFlow === true || steerBlock !== undefined;
  const authorize = await contractAuthorizer({
    projectDirectory: validated.projectDirectory,
    stateProjectDirectory: validated.stateProjectDirectory,
    spec: specPath,
  });
  const assetBriefs = (
    await readDesignAssets(validated.projectDirectory)
  ).filter((brief) =>
    brief.criteria.some((criterion) =>
      criterion.assertions.some((assertion) => assertion.flow === flow.id),
    ),
  );
  const checkAssets = async (root: string) =>
    assetBriefs.length === 0
      ? undefined
      : verifyDesignAssets({
          validated,
          flow,
          briefs: assetBriefs,
          capturesRoot: root,
          dependencies: options.dependencies?.capture,
        });
  const findingTuples = selectFindingTuples({
    findings,
    flow,
    project: validated.project,
  });
  // Every declared state participates in the interaction contract, even if
  // the spec's finding blocks were removed or only cover another state.
  const tuples = selectCaptureTuples({ project: validated.project, flow }).map(
    (tuple) => ({
      state: tuple.state.id,
      viewport: tuple.viewport.name,
      colorScheme: tuple.colorScheme,
    }),
  );
  const now = options.dependencies?.now?.() ?? new Date();
  const outputDirectory =
    options.out === undefined
      ? defaultOutput(validated.projectDirectory, now)
      : resolve(validated.projectDirectory, options.out);
  if (options.out === undefined && (await exists(outputDirectory)))
    throw new IdiomError(
      `default verify output already exists; retry with --out for atomic replacement: ${outputDirectory}`,
    );
  await assertReplaceable(outputDirectory, verifyOutputOwner);
  const staging = await mkdtemp(
    join(dirname(outputDirectory), `.${basename(outputDirectory)}.staging-`),
  ).catch(async () => {
    await mkdir(dirname(outputDirectory), { recursive: true });
    return mkdtemp(
      join(dirname(outputDirectory), `.${basename(outputDirectory)}.staging-`),
    );
  });
  let published = false;
  let capturesRoot: string | undefined;
  try {
    const manifest = createAttachmentManifest(findingTuples);
    if (findings.length === 0 && against === undefined) {
      const interactionContract = compareInteractions({
        flow: flow.id,
        before: [],
        after: tuples,
        legacyColorScheme: validated.project.capture.colorScheme,
        authorize,
      });
      const contractState = fromInteractionContract(
        interactionContract,
        "verify",
      );
      const contractDiagnostic =
        interactionContractLines(interactionContract).join("; ");
      if (assetBriefs.length > 0) {
        capturesRoot = await mkdtemp(join(tmpdir(), "idiom-verify-captures-"));
        checkCancelled();
      }
      const designAssets =
        capturesRoot === undefined
          ? undefined
          : await checkAssets(capturesRoot);
      const reportCoverage = buildVerificationCoverage({
        contractCoverage: true,
        flow,
        project: validated.project,
        tuples,
        successfulTuples: 0,
      });
      const report = renderVerificationReport({
        flow: options.flow,
        baselineRunId: "not applicable",
        currentRunA: "not run",
        currentRunB: "not run",
        manifest,
        interactionContract,
        diagnostic: contractDiagnostic,
        reportCoverage,
        designAssets,
      });
      const reportPath = await writeVerificationReport(staging, report);
      const htmlReportPath = await writeHtmlReport(
        staging,
        renderVerificationHtmlReport({
          flow: options.flow,
          baselineRunId: "not applicable",
          currentRunA: "not run",
          currentRunB: "not run",
          manifest,
          interactionContract,
          diagnostic: contractDiagnostic,
          reportCoverage,
          designAssets,
        }),
      );
      await writeFile(
        join(staging, "interaction-contract.json"),
        `${JSON.stringify(interactionContract, null, 2)}\n`,
      );
      await writeAttachmentManifest(staging, manifest);
      await writeFile(
        join(staging, verifyOutputOwner.marker),
        verifyOutputOwner.text,
      );
      await validateAttachmentManifest({ outputDirectory: staging, manifest });
      checkCancelled();
      await publish(staging, outputDirectory, verifyOutputOwner);
      published = true;
      const receiptWarning = await recordVerifyReceipt({
        projectDirectory: validated.projectDirectory,
        flow: options.flow,
        reportCoverage,
        interactionContract,
        unjudged: true,
        diagnostic: contractDiagnostic,
        passed: designAssets?.passed,
        now: options.dependencies?.now?.(),
      });
      return {
        ...(receiptWarning ? { receiptWarning } : {}),
        reportPath: join(outputDirectory, basename(reportPath)),
        htmlReportPath: join(outputDirectory, basename(htmlReportPath)),
        outputDirectory,
        outcome: "failed",
        verdict: "unjudged",
        interactionContract,
        conditions: contractState.conditions,
        passed: false,
        findingCount: 0,
        causes: [contractDiagnostic, ...designAssetCauses(designAssets)],
        verdicts: [],
        newBlockers: [],
        ...(designAssets === undefined ? {} : { designAssets }),
      };
    }

    const baseline = await resolveBaseline({
      projectDirectory: validated.projectDirectory,
      findings,
      against,
      gitTopology: options.dependencies?.gitTopology,
    }).catch((error: unknown) => {
      if (!(error instanceof IdiomError)) throw error;
      throw new ConditionsRaised([
        {
          key: baselineKey(flow.id),
          cause: "baseline",
          mode: "verify",
          flows: [flow.id],
          subcause: "baseline-missing",
          what: `no usable capture to verify against: ${error.message}`,
          fix: `pass the capture the findings came from with --against <run directory>, or rerun idiom check ${flow.id} and re-embed its findings`,
        },
      ]);
    });
    // A server that cannot start is a condition, not a verdict.
    const recapture = <T>(work: () => Promise<T>) =>
      work().catch((error: unknown) => {
        const condition = fromRunFailure(error, {
          mode: "verify",
          flow: flow.id,
        });
        throw condition === undefined
          ? error
          : new ConditionsRaised([condition]);
      });
    const statuses = expectedStatusByState(flow);
    const historicalPixels = await loadCaptureRun({
      runDirectory: baseline.runDirectory,
      expectedFlow: options.flow,
      expectedStatusByState: statuses,
    });
    const filmstripRequests = verificationFilmstripRequests(
      findings,
      historicalPixels.tuples,
    );
    capturesRoot = await mkdtemp(join(tmpdir(), "idiom-verify-captures-"));
    checkCancelled();
    const root = capturesRoot;
    const runA = await recapture(() =>
      runCapture({
        projectDirectory: validated.projectDirectory,
        project: validated.project,
        filmstripRequests,
        flow,
        out: join(root, "current-a"),
        deduplicateCombinations: false,
        refreshDesign: options.refreshDesign,
        tuples,
        dependencies: options.dependencies?.capture,
      }),
    );
    checkCancelled();
    const runB = await recapture(() =>
      runCapture({
        projectDirectory: validated.projectDirectory,
        project: validated.project,
        filmstripRequests,
        flow,
        out: join(root, "current-b"),
        deduplicateCombinations: false,
        tuples,
        dependencies: options.dependencies?.capture,
      }),
    );
    checkCancelled();
    const stateOrder = flow.states.map(({ id }) => id);
    const viewportOrder =
      flow.viewports ?? validated.project.viewports.map(({ name }) => name);
    const colorSchemeOrder = selectColorSchemes(validated.project, flow);
    const [baselineLoaded, loadedA, loadedB] = await Promise.all([
      loadCaptureRun({
        runDirectory: baseline.runDirectory,
        expectedFlow: options.flow,
        expectedStatusByState: statuses,
        stateOrder,
        viewportOrder,
        colorSchemeOrder,
        legacyColorScheme: validated.project.capture.colorScheme,
      }),
      loadCaptureRun({
        runDirectory: runA.runDirectory,
        expectedFlow: options.flow,
        expectedStatusByState: statuses,
        stateOrder,
        viewportOrder,
        colorSchemeOrder,
        legacyColorScheme: validated.project.capture.colorScheme,
      }),
      loadCaptureRun({
        runDirectory: runB.runDirectory,
        expectedFlow: options.flow,
        expectedStatusByState: statuses,
        stateOrder,
        viewportOrder,
        colorSchemeOrder,
        legacyColorScheme: validated.project.capture.colorScheme,
      }),
    ]);
    const interactionContract = compareInteractions({
      flow: flow.id,
      before: baselineLoaded.tuples,
      after: tuples.map(
        (selected) =>
          loadedA.tuples.find(
            (tuple) =>
              tuple.state === selected.state &&
              tuple.viewport === selected.viewport &&
              (tuple.colorScheme ?? validated.project.capture.colorScheme) ===
                selected.colorScheme,
          ) ?? selected,
      ),
      confirmation: loadedB.tuples,
      legacyColorScheme: validated.project.capture.colorScheme,
      // The before run names every coordinate its flow declared; one it did
      // not declare was added since. Legacy runs without run.json stay strict.
      ...(baselineLoaded.record === undefined
        ? {}
        : {
            beforeDeclared: new Set(
              baselineLoaded.record.declared.map(captureTupleKey),
            ),
          }),
      authorize,
    });
    const contractState = fromInteractionContract(
      interactionContract,
      "verify",
    );
    const contractBlocked = interactionContract.unjudgedStates.length > 0;
    annotateDeclaredExpectations(loadedA.tuples, flow);
    annotateDeclaredExpectations(loadedB.tuples, flow);
    const { conditions, cleared } = verifyConditions({
      flow: flow.id,
      flowFile: relative(
        validated.projectDirectory,
        validated.flows[0]?.file ?? "",
      ),
      legacyColorScheme: validated.project.capture.colorScheme,
      runs: [loadedA.tuples, loadedB.tuples],
    });
    if (conditions.length > 0) throw new ConditionsRaised(conditions, cleared);
    options.onCleared?.([...cleared, ...contractState.cleared]);
    if (runA.counts.failed > 0 || runB.counts.failed > 0) {
      const coordinate = (tuple: (typeof loadedA.tuples)[number]) =>
        `${tuple.state}/${tuple.viewport}${tuple.colorSchemeAxis ? `/${tuple.colorScheme ?? validated.project.capture.colorScheme}` : ""}`;
      const failures = [
        ...loadedA.tuples.flatMap((tuple) =>
          tuple.failure === undefined
            ? []
            : [
                `A ${coordinate(tuple)} ${tuple.failure.stage}: ${tuple.failure.message}`,
              ],
        ),
        ...loadedB.tuples.flatMap((tuple) =>
          tuple.failure === undefined
            ? []
            : [
                `B ${coordinate(tuple)} ${tuple.failure.stage}: ${tuple.failure.message}`,
              ],
        ),
      ];
      throw new IdiomError(
        `fresh verification capture failed (${runA.counts.failed} in A, ${runB.counts.failed} in B): ${failures.join("; ")}`,
      );
    }
    const selectedKeys = new Set(
      tuples.map(
        (tuple) =>
          `${tuple.state}\0${tuple.viewport}\0${tuple.colorScheme ?? validated.project.capture.colorScheme}`,
      ),
    );
    const baselineTuples = baselineLoaded.tuples.filter((tuple) =>
      selectedKeys.has(
        `${tuple.state}\0${tuple.viewport}\0${tuple.colorScheme ?? validated.project.capture.colorScheme}`,
      ),
    );
    for (const finding of findings) {
      const sourceTuple = baselineTuples.find(
        (tuple) =>
          tuple.state === finding.state &&
          tuple.viewport === finding.viewport &&
          (tuple.colorScheme ?? validated.project.capture.colorScheme) ===
            (finding.colorScheme ?? validated.project.capture.colorScheme),
      );
      if (sourceTuple === undefined || sourceTuple.commit !== finding.commit)
        throw new IdiomError(
          `baseline metadata does not match finding ${finding.id} commit/state/viewport${finding.colorScheme === undefined ? "" : "/colorScheme"}`,
        );
    }
    await cp(runA.runDirectory, join(staging, "current-a"), {
      recursive: true,
    });
    await cp(runB.runDirectory, join(staging, "current-b"), {
      recursive: true,
    });
    // Composites are written before evaluation, so a failed verification still
    // publishes them; the Autobuild verifier attaches them as failure evidence.
    const comparisons = [];
    const receiptSources: NonNullable<
      Parameters<typeof recordVerifyReceipt>[0]["sources"]
    > = [];
    for (const composite of manifest.composites) {
      const beforeTuple = baselineTuples.find(
        (tuple) =>
          tuple.state === composite.state &&
          tuple.viewport === composite.viewport &&
          (tuple.colorScheme ?? validated.project.capture.colorScheme) ===
            (composite.colorScheme ?? validated.project.capture.colorScheme),
      );
      const afterTuple = loadedB.tuples.find(
        (tuple) =>
          tuple.state === composite.state &&
          tuple.viewport === composite.viewport &&
          (tuple.colorScheme ?? validated.project.capture.colorScheme) ===
            (composite.colorScheme ?? validated.project.capture.colorScheme),
      );
      if (
        beforeTuple?.screenshotPath === undefined ||
        afterTuple?.screenshotPath === undefined
      )
        throw new IdiomError(
          `cannot create paired image for ${composite.state}/${composite.viewport}${composite.colorScheme === undefined ? "" : `/${composite.colorScheme}`}: screenshot missing`,
        );
      const beforePath = join(
        baseline.runDirectory,
        beforeTuple.screenshotPath,
      );
      const afterPath = join(runB.runDirectory, afterTuple.screenshotPath);
      const [beforeSource, afterSource] = await Promise.all([
        readFile(beforePath),
        readFile(afterPath),
      ]);
      receiptSources.push({
        before: beforeSource,
        after: afterSource,
        beforeTuple,
        afterTuple,
      });
      await writeBeforeAfterComposite({
        beforePath,
        afterPath,
        outputPath: join(staging, composite.path),
        beforeSource,
        afterSource,
      });
      comparisons.push({
        state: composite.state,
        viewport: composite.viewport,
        ...(composite.colorScheme === undefined
          ? {}
          : { colorScheme: composite.colorScheme }),
        before: pngDataUri(beforeSource),
        after: pngDataUri(afterSource),
      });
    }

    const filmstripImages = await verificationFilmstrips({
      findings,
      baseline: { runDirectory: baseline.runDirectory, tuples: baselineTuples },
      after: { runDirectory: runB.runDirectory, tuples: loadedB.tuples },
      output: staging,
      manifest,
    });
    let evaluation: VerificationEvaluation | undefined;
    let diagnostic: string | undefined;
    try {
      checkCancelled();
      if (fullFlow) {
        const expected = expectedCaptureTupleKeys({
          project: validated.project,
          flow,
        });
        for (const [label, loaded] of [
          ["baseline", baselineLoaded],
          ["A", loadedA],
          ["B", loadedB],
        ] as const) {
          const actual = loaded.tuples.map((tuple) =>
            captureTupleKey({
              ...tuple,
              colorScheme:
                tuple.colorScheme ?? validated.project.capture.colorScheme,
            }),
          );
          if (
            expected.some((key) => !actual.includes(key)) ||
            actual.some((key) => !expected.includes(key)) ||
            new Set(actual).size !== actual.length ||
            loaded.tuples.some(
              (tuple) =>
                tuple.failure || tuple.mismatches.length || !tuple.observations,
            )
          )
            throw new IdiomError(
              `${label} requires complete successful full-flow coverage; obtain a full idiom_check or idiom_fix_plan first`,
            );
        }
      }
      const findingScope = (tuple: {
        state: string;
        viewport: string;
        colorScheme?: string | undefined;
      }) =>
        fullFlow ||
        findingTuples.some(
          (selected) =>
            selected.state === tuple.state &&
            selected.viewport === tuple.viewport &&
            (selected.colorScheme ?? validated.project.capture.colorScheme) ===
              (tuple.colorScheme ?? validated.project.capture.colorScheme),
        );
      evaluation = evaluateVerification({
        fullFlow,
        findings,
        baseline: baselineTuples.filter(findingScope),
        currentA: loadedA.tuples.filter(findingScope),
        currentB: loadedB.tuples.filter(findingScope),
        legacyColorScheme: validated.project.capture.colorScheme,
        checksConfig: await projectChecksConfig(validated),
        expectedTupleKeys: fullFlow
          ? expectedCaptureTupleKeys({
              collapsed: loadedB.collapsedTupleKeys,
              project: validated.project,
              flow,
            })
          : findingTuples.map((tuple) =>
              captureTupleKey({
                ...tuple,
                colorScheme:
                  tuple.colorScheme ?? validated.project.capture.colorScheme,
              }),
            ),
      });
    } catch (error) {
      checkCancelled();
      diagnostic = error instanceof Error ? error.message : String(error);
      evaluation = {
        passed: false,
        rulesRun: [],
        calibrations: [],
        newBlockers: [],
        findings: findings.map((finding) => ({
          finding,
          status: "unverifiable",
          reason: diagnostic as string,
          acceptance: unavailableAcceptance(
            finding.acceptance,
            `Safe evaluation prevented: ${diagnostic}`,
          ),
        })),
      };
    }
    if (evaluation) {
      evaluation.findings = evaluation.findings.map((verdict) => {
        const affected = interactionContract.unjudgedStates.some(
          (state) => state.state === verdict.finding.state,
        );
        const removal = interactionContract.comparisons
          .filter(
            (comparison) =>
              comparison.state === verdict.finding.state &&
              comparison.viewport === verdict.finding.viewport &&
              comparison.colorScheme ===
                (verdict.finding.colorScheme ??
                  validated.project.capture.colorScheme),
          )
          .flatMap((comparison) => comparison.removed)
          .find((removal) => {
            const colorScheme =
              verdict.finding.colorScheme ??
              validated.project.capture.colorScheme;
            const before = baselineLoaded.tuples.find(
              (tuple) =>
                tuple.state === verdict.finding.state &&
                tuple.viewport === verdict.finding.viewport &&
                (tuple.colorScheme ?? validated.project.capture.colorScheme) ===
                  colorScheme,
            );
            return [
              verdict.finding.verification.locus?.target.selector,
              verdict.finding.verification.params?.selector,
            ].some(
              (selector) =>
                typeof selector === "string" &&
                (selector === removal.entry.selector ||
                  interactionSubjects(before, selector).includes(
                    removal.entry.selector,
                  )),
            );
          });
        const removalAuthorization = removal?.authorization;
        return affected || removal
          ? {
              ...verdict,
              status: "unverifiable" as const,
              ...(removalAuthorization ? { removalAuthorization } : {}),
              reason: removalAuthorization
                ? `Interaction intentionally removed, authorized by ${removalAuthorization.kind}: ${removalAuthorization.source}; excluded from fixed proof`
                : "Interaction contract changed or is unavailable; deletion is not proof of a fix",
            }
          : verdict;
      });
      evaluation.passed =
        !contractBlocked &&
        diagnostic === undefined &&
        evaluation.newBlockers.length === 0 &&
        evaluation.findings.every(
          (verdict) =>
            verdict.status === "fixed" ||
            verdict.removalAuthorization !== undefined,
        );
    }

    let steer: SteerVerification | undefined;
    if (steerBlock !== undefined) {
      try {
        steer = evaluateSteer({
          verb: steerBlock.verb,
          target: steerTarget,
          before: baselineTuples,
          after: loadedB.tuples,
          scales: (await projectChecksConfig(validated)).scales,
          tokens: await collectSystemTokens(
            validated.projectDirectory,
            validated.project.design.tokensFile,
            validated.project.design.tokens,
          ),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        steer = {
          verb: steerBlock.verb,
          passed: false,
          direction: { met: false, metrics: [] },
          offSystem: [],
          derived: [],
          causes: [`steer evaluation failed: ${message}`],
        };
      }
      // A steer has no target finding to justify any new finding.
      if (evaluation !== undefined)
        evaluation = {
          ...evaluation,
          passed:
            evaluation.passed &&
            steer.passed &&
            (evaluation.newFindings?.length ?? 0) === 0,
        };
    }
    checkCancelled();
    const designAssets = await checkAssets(capturesRoot);
    // The pinned design asset is part of the contract: its failure fails the run.
    if (evaluation !== undefined && designAssets?.passed === false)
      evaluation = { ...evaluation, passed: false };
    const currentCommit =
      loadedA.commit === loadedB.commit
        ? loadedB.commit
        : `unavailable (calibration commits disagree: ${loadedA.commit} / ${loadedB.commit})`;
    const reportCoverage = buildVerificationCoverage({
      contractCoverage: true,
      flow,
      project: validated.project,
      tuples,
      successfulTuples: loadedB.tuples.filter(
        (tuple) => tuple.failure === undefined && tuple.mismatches.length === 0,
      ).length,
      collapsedTupleKeys: loadedB.collapsedTupleKeys,
      baselineCommit: baselineLoaded.commit,
      currentCommit,
    });
    const report = renderVerificationReport({
      interactionContract,
      flow: options.flow,
      baselineRunId: baselineLoaded.runId,
      currentRunA: loadedA.runId,
      currentRunB: loadedB.runId,
      manifest,
      reportCoverage,
      designAssets,
      steer,
      ...(evaluation === undefined
        ? { diagnostic: diagnostic ?? "unknown comparison failure" }
        : { evaluation }),
    });
    await writeVerificationReport(staging, report);
    await writeHtmlReport(
      staging,
      renderVerificationHtmlReport({
        interactionContract,
        flow: options.flow,
        baselineRunId: baselineLoaded.runId,
        currentRunA: loadedA.runId,
        currentRunB: loadedB.runId,
        manifest,
        comparisons,
        filmstripImages,
        reportCoverage,
        designAssets,
        steer,
        ...(evaluation === undefined
          ? { diagnostic: diagnostic ?? "unknown comparison failure" }
          : { evaluation }),
      }),
    );
    await writeFile(
      join(staging, "interaction-contract.json"),
      `${JSON.stringify(interactionContract, null, 2)}\n`,
    );
    await writeAttachmentManifest(staging, manifest);
    await writeFile(
      join(staging, verifyOutputOwner.marker),
      verifyOutputOwner.text,
    );
    await validateAttachmentManifest({ outputDirectory: staging, manifest });
    checkCancelled();
    await publish(staging, outputDirectory, verifyOutputOwner);
    published = true;
    const receiptWarning = await recordVerifyReceipt({
      projectDirectory: validated.projectDirectory,
      flow: options.flow,
      reportCoverage,
      interactionContract,
      unjudged: contractBlocked,
      evaluation,
      diagnostic:
        [
          diagnostic,
          ...contractState.conditions.map((condition) => condition.what),
          ...designAssetCauses(designAssets),
        ]
          .filter(Boolean)
          .join("; ") || undefined,
      commit: loadedA.commit === loadedB.commit ? currentCommit : undefined,
      runDirectories: [runA.runDirectory, runB.runDirectory],
      sources: receiptSources,
      now: options.dependencies?.now?.(),
    });
    const causes =
      evaluation === undefined
        ? [diagnostic ?? "comparison failed"]
        : [
            ...evaluation.findings
              .filter(
                ({ status, removalAuthorization }) =>
                  status !== "fixed" && removalAuthorization === undefined,
              )
              .map(({ finding, reason }) => `${finding.id}: ${reason}`),
            ...evaluation.newBlockers,
            ...designAssetCauses(designAssets),
            ...(steer?.causes ?? []),
            ...(steer === undefined
              ? []
              : (evaluation.newFindings ?? []).map(
                  (finding) =>
                    `new finding ${finding.rule} at ${finding.coordinate.state}/${finding.coordinate.viewport}`,
                )),
          ];
    return {
      interactionContract,
      conditions: contractState.conditions,
      ...(contractBlocked ? { verdict: "unjudged" as const } : {}),
      ...(receiptWarning ? { receiptWarning } : {}),
      reportPath: join(outputDirectory, "before-after.md"),
      htmlReportPath: join(outputDirectory, "report.html"),
      outputDirectory,
      outcome: evaluation?.passed === true ? "fixed" : "failed",
      passed: evaluation?.passed === true,
      coverage: reportCoverage,
      findingCount: findings.length,
      causes: [
        ...causes,
        ...contractState.conditions.map((condition) => condition.what),
      ],
      ...(designAssets === undefined ? {} : { designAssets }),
      ...(steer === undefined ? {} : { steer }),
      ...(evaluation === undefined
        ? {}
        : {
            verdicts: evaluation.findings,
            newBlockers: evaluation.newBlockers,
            ...(evaluation.newFindings === undefined
              ? {}
              : { newFindings: evaluation.newFindings }),
          }),
    };
  } finally {
    if (!published) await rm(staging, { recursive: true, force: true });
    if (capturesRoot !== undefined)
      await rm(capturesRoot, { recursive: true, force: true });
  }
}
