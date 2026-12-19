import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { resolveRunBaseline } from "../baseline/compare.js";
import { tupleCoordinate, tupleCoordinateKey } from "../baseline/coordinate.js";
import type { BaselineRecord } from "../baseline/schema.js";
import { launchDefaultChromium } from "../capture/launch.js";
import { projectChecksConfig } from "../checks/project-config.js";
import { runDeterministicChecks } from "../checks/registry.js";
import { measureTextCentering } from "../checks/text-centering.js";
import type {
  CheckCoverage,
  CheckTuple,
  FindingCandidate,
} from "../checks/types.js";
import type { IdentifiedDecision } from "../decisions/attribution.js";
import { judgments, ruleRejection } from "../decisions/log.js";
import { readNamedIdentifiedDecisions } from "../decisions/named.js";
import { severityGateEligible } from "../findings/gate.js";
import { resolveRun } from "../report/stored-run.js";
import { loadRunTuples } from "../review/artifacts.js";
import { findingFingerprintIdentity } from "../review/fingerprint.js";
import { evaluateRules } from "../rules/index.js";
import type { Finding } from "../schemas/finding.js";
import type { LearnedEntry, LearnedSilence } from "../schemas/learned.js";
import type { Rules } from "../schemas/rules.js";
import type { FlowRecord, ValidationResult } from "../validation.js";
import type { StateCapture } from "./capture.js";
import { centringCheckFor, compileLaw } from "./law.js";
import { learnedRule, readLearnedLog } from "./misses.js";
import type { BrowserLaunch } from "./target.js";

export type FailOn = "blocker" | "major" | "minor" | "never";

/** The fields of a learned entry the covering check is read from. */
export type SilenceSubject = Pick<
  LearnedEntry,
  "kind" | "target" | "observation" | "candidate"
> &
  Partial<Pick<LearnedEntry, "import">>;

/**
 * The deterministic check that should have reported a miss: the check its
 * learned kind configures, its imported row's first check, the law its words
 * compile to, else the centring check its words describe.
 */
export function coveringCheck(entry: SilenceSubject): string | undefined {
  const learned = learnedRule(entry as LearnedEntry)?.check;
  if (learned !== undefined) return learned;
  const imported = entry.import?.checks[0];
  if (imported !== undefined) return imported;
  if (entry.kind === "ruling" || entry.kind === "observation") {
    const compiled = compileLaw(entry.observation);
    if (compiled !== undefined && "law" in compiled) return compiled.law.check;
  }
  return centringCheckFor(entry.observation);
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export type SuppressionFinding = {
  category: string;
  rule: string;
  severity: string;
  flow: string;
  state: string;
  viewport: string;
  colorScheme?: string | undefined;
};

/**
 * The layers that remove a reported candidate for every rule, in review's
 * order: a rule override, a rule-scope decision, the recorded baseline, then
 * (only when the gate's level is known) severity filtering.
 */
export function suppressionLayer(input: {
  identities: string[];
  finding: SuppressionFinding;
  rules: Rules;
  decisions: readonly IdentifiedDecision[];
  baseline?: { record: BaselineRecord; tupleKey: string } | undefined;
  failOn?: FailOn | undefined;
}): { reason: "removed"; detail: string } | undefined {
  const [fingerprint = "", ...aliases] = input.identities;
  const policy = evaluateRules(input.rules, {
    fingerprint,
    fingerprintAliases: aliases,
    category: input.finding.category as Finding["category"],
    flow: input.finding.flow,
    state: input.finding.state,
    rule: input.finding.rule,
    severity: input.finding.severity as Finding["severity"],
  });
  if (policy.suppression !== undefined)
    return {
      reason: "removed",
      detail: oneLine(
        `removed by rule override ${policy.suppression.id} in .idiom/rules.json (${policy.suppression.reason})`,
      ),
    };
  const records = input.decisions.map((decision) => decision.record);
  const rejection = ruleRejection(input.identities, judgments(records));
  if (rejection !== undefined) {
    const line = input.decisions.find(
      (decision) => decision.record === rejection,
    )?.source.line;
    return {
      reason: "removed",
      detail: `removed by a rule-scope decision on ${rejection.findingId} (${rejection.at}${line === undefined ? "" : `, line ${line} of .idiom/decisions.jsonl`})`,
    };
  }
  if (input.baseline !== undefined) {
    const { record, tupleKey } = input.baseline;
    const ids = new Set(input.identities);
    const held = record.tuples
      .filter((tuple) => tupleCoordinateKey(tuple) === tupleKey)
      .flatMap((tuple) => tuple.findings)
      .find(
        (finding) =>
          ids.has(finding.fingerprint) ||
          finding.aliases.some((alias) => ids.has(alias)),
      );
    if (held !== undefined)
      return {
        reason: "removed",
        detail: `removed by the recorded baseline at ${record.commit.slice(0, 12)}: pre-existing as ${held.rule || held.category} on ${held.selector}; checks against a baseline report new findings only`,
      };
  }
  const severity = policy.severity?.effective ?? input.finding.severity;
  if (
    input.failOn !== undefined &&
    !severityGateEligible({ severity, basis: "measured" }, input.failOn)
  )
    return {
      reason: "removed",
      detail:
        input.failOn === "never"
          ? `removed by gate filtering: --fail-on never counts no finding; this finding is ${severity}`
          : `removed by gate filtering: --fail-on ${input.failOn} counts ${input.failOn} and above; this finding is ${severity}`,
    };
  return undefined;
}

const PHRASES: Record<LearnedSilence["reason"], string> = {
  "no-covering-check": "",
  "not-captured": "could not look — ",
  skipped: "skipped it — ",
  unpainted: "skipped it as unpainted — ",
  "within-tolerance": "measured it within tolerance — ",
  removed: "reported it, then it was ",
  reported: "caught it — ",
  "no-skip-detail": "— ",
};

/** The one `Why Idiom missed it:` line. */
export function renderSilence(silence: LearnedSilence): string {
  if (silence.reason === "no-covering-check")
    return `Why Idiom missed it: ${silence.detail}`;
  return `Why Idiom missed it: ${silence.rule ?? "no rule"} ${PHRASES[silence.reason]}${silence.detail}`;
}

/** Observed selectors the user's CSS matches in the captured DOM, in document order. */
export async function matchObserved(options: {
  domPath: string;
  selector: string;
  observed: string[];
  launch?: BrowserLaunch | undefined;
}): Promise<{ matched: string[]; domMatches: number }> {
  const browser = await (options.launch ?? (() => launchDefaultChromium()))();
  try {
    const context = await browser.newContext({ javaScriptEnabled: false });
    // Captured markup is data: explaining a miss must not contact its URLs.
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(await readFile(options.domPath, "utf8"), {
      waitUntil: "domcontentloaded",
    });
    return await page.evaluate(
      ({ selector, observed }) => {
        let targets: Element[];
        try {
          targets = [...document.querySelectorAll(selector)];
        } catch {
          return { matched: [], domMatches: 0 };
        }
        const wanted = new Set(targets);
        const found: Array<{ selector: string; element: Element }> = [];
        for (const candidate of observed) {
          try {
            const element = document.querySelector(candidate);
            if (element !== null && wanted.has(element))
              found.push({ selector: candidate, element });
          } catch {
            /* An observed selector the parser rejects matches nothing. */
          }
        }
        found.sort((left, right) =>
          left.element === right.element
            ? 0
            : left.element.compareDocumentPosition(right.element) &
                Node.DOCUMENT_POSITION_FOLLOWING
              ? -1
              : 1,
        );
        return {
          matched: found.map((entry) => entry.selector),
          domMatches: targets.length,
        };
      },
      { selector: options.selector, observed: options.observed },
    );
  } finally {
    await browser.close();
  }
}

/** Learned laws (in the learned log) that configure this check, by name. */
async function lawNames(
  projectDirectory: string,
  check: string,
): Promise<string[]> {
  const entries = await readLearnedLog(projectDirectory).catch(() => []);
  return entries
    .filter((entry) => entry.kind === "law" && entry.target.check === check)
    .map((entry) => {
      const value = entry.entry as { name?: unknown } | null | undefined;
      return typeof value?.name === "string"
        ? value.name
        : oneLine(entry.observation);
    });
}

type FindingItem = {
  id?: unknown;
  fingerprint?: unknown;
  state?: unknown;
  viewport?: unknown;
};

async function runFindings(
  runDirectory: string,
): Promise<FindingItem[] | undefined> {
  try {
    const value: unknown = JSON.parse(
      await readFile(join(runDirectory, "findings.json"), "utf8"),
    );
    return Array.isArray(value) ? (value as FindingItem[]) : undefined;
  } catch {
    return undefined;
  }
}

const sameTuple = (left: CheckTuple, right: CheckTuple) =>
  tupleCoordinateKey(tupleCoordinate(left)) ===
  tupleCoordinateKey(tupleCoordinate(right));

/**
 * Why the check that covers a miss stayed silent on the stored capture it
 * was recorded against: rerun the checks with today's configuration and
 * walk the element through the layers, stopping at the first that applies.
 * Undefined when no element was named.
 */
export async function explainSilence(options: {
  validated: ValidationResult;
  flow: FlowRecord;
  state: string;
  capture: StateCapture | undefined;
  selector: string | undefined;
  entry: SilenceSubject;
  failOn?: FailOn | undefined;
  launch?: BrowserLaunch | undefined;
}): Promise<LearnedSilence | undefined> {
  const { validated, flow, state, capture, selector } = options;
  if (selector === undefined) return undefined;
  const check = coveringCheck(options.entry);
  if (check === undefined)
    return {
      reason: "no-covering-check",
      detail:
        "no deterministic check covers this observation; it is recorded for the model reviewer",
    };
  const silence = (
    reason: LearnedSilence["reason"],
    detail: string,
  ): LearnedSilence => ({ rule: check, reason, detail: oneLine(detail) });
  const flowId = flow.flow.id;
  if (capture === undefined)
    return silence("not-captured", `no stored capture of ${flowId}/${state}`);
  const where = `${state} @ ${capture.viewport}`;
  const stateDirectory = validated.stateProjectDirectory;
  const projectDirectory = validated.projectDirectory;
  // Captures are found beneath the project directory (learn's capture search).
  const { runDirectory } = await resolveRun(projectDirectory, capture.runId);
  let loaded: Awaited<ReturnType<typeof loadRunTuples>>;
  try {
    loaded = await loadRunTuples(validated, flow.flow, runDirectory);
  } catch (error) {
    return silence(
      "not-captured",
      `could not read run ${capture.runId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const captureDirectory = resolve(dirname(capture.domPath));
  const tuple = loaded.tuples.find(
    (candidate) =>
      candidate.state === state &&
      resolve(runDirectory, dirname(candidate.metadataPath)) ===
        captureDirectory,
  );
  if (tuple === undefined)
    return silence(
      "not-captured",
      `run ${capture.runId} has no capture of ${flowId}/${where}`,
    );
  if (tuple.failure !== undefined && tuple.failure !== null)
    return silence(
      "not-captured",
      `${flowId}/${where} failed to capture in run ${capture.runId}: ${tuple.failure.message}`,
    );

  // The user's CSS, mapped to the elements the capture observed.
  const observed = (tuple.observations?.elements ?? []).map(
    (element) => element.selector,
  );
  let element: string | undefined;
  let suffix = "";
  if (observed.includes(selector)) element = selector;
  else {
    const { matched, domMatches } = await matchObserved({
      domPath: capture.domPath,
      selector,
      observed,
      launch: options.launch,
    });
    if (domMatches === 0)
      return silence(
        "not-captured",
        `${selector} matches nothing in ${where} of run ${capture.runId}`,
      );
    element = matched[0];
    if (matched.length > 1) suffix = ` (first of ${matched.length} matches)`;
  }

  const checksConfig = await projectChecksConfig(validated);
  const checked = runDeterministicChecks(
    loaded.tuples,
    loaded.expectedTupleKeys,
    checksConfig,
  );
  const coverage: CheckCoverage | undefined =
    checked.coverage.find(
      (entry) =>
        entry.coverage.check === check && sameTuple(entry.tuple, tuple),
    )?.coverage ??
    checked.captureCoverage.find((entry) => entry.check === check);
  if (coverage !== undefined && coverage.status !== "ran")
    return silence(
      "skipped",
      `${check} did not run on ${where}: ${coverage.reason ?? coverage.status}`,
    );
  const forTuple = checked.candidates.filter((entry) =>
    sameTuple(entry.tuple, tuple),
  );

  let candidate: FindingCandidate | undefined;
  if (check === "text-centering") {
    if (element === undefined)
      return silence(
        "skipped",
        `the capture recorded no measurements for ${selector}`,
      );
    const measured = measureTextCentering(tuple, checksConfig);
    const verdict = measured.verdicts.get(element);
    if (verdict === undefined)
      return silence(
        "skipped",
        `the capture recorded no measurements for ${element}${suffix}`,
      );
    switch (verdict.kind) {
      case "skipped":
        return silence("skipped", `${verdict.detail}${suffix}`);
      case "unpainted":
        return silence("unpainted", `${verdict.detail}${suffix}`);
      case "within":
        return silence("within-tolerance", `${verdict.detail}${suffix}`);
      case "reported": {
        const hint = verdict.candidateSelector;
        candidate =
          forTuple.find(
            (entry) =>
              entry.candidate.category === check &&
              entry.candidate.selectorHint === hint,
          )?.candidate ??
          measured.result.candidates.find(
            (found) => found.selectorHint === hint,
          );
      }
    }
  } else if (element !== undefined) {
    const target = element;
    candidate = forTuple.find(
      (entry) =>
        entry.candidate.category === check &&
        (entry.candidate.selectorHint === target ||
          entry.candidate.targetSelectors?.includes(target) === true),
    )?.candidate;
  }
  if (candidate === undefined) {
    const laws = await lawNames(stateDirectory ?? projectDirectory, check);
    return silence(
      "no-skip-detail",
      `not reported by ${check} (no skip detail available)${laws.map((name) => `; learned law "${name}" configures it`).join("")}`,
    );
  }

  const identity = findingFingerprintIdentity({
    category: candidate.category,
    flow: tuple.flow,
    state: tuple.state,
    rule: candidate.rule,
    selectorHint: candidate.fingerprintHint ?? candidate.selectorHint,
    ...(tuple.colorSchemeAxis
      ? {
          colorScheme: tuple.colorScheme,
          legacyColorScheme: validated.project.capture.colorScheme,
        }
      : {}),
  });
  const identities = [identity.fingerprint, ...identity.aliases];
  const decisions = await readNamedIdentifiedDecisions(
    stateDirectory ?? projectDirectory,
  ).catch(() => []);
  let baseline: { record: BaselineRecord; tupleKey: string } | undefined;
  try {
    const { selected } = await resolveRunBaseline({
      validated,
      flow: flow.flow,
    });
    if (selected !== undefined)
      baseline = {
        record: selected.record,
        tupleKey: tupleCoordinateKey(tupleCoordinate(tuple)),
      };
  } catch {
    /* No git, or no baseline file: the baseline layer does not apply. */
  }
  const removed = suppressionLayer({
    identities,
    finding: {
      category: candidate.category,
      rule: candidate.rule,
      severity: candidate.severity,
      flow: tuple.flow,
      state: tuple.state,
      viewport: tuple.viewport,
      colorScheme: tuple.colorScheme,
    },
    rules: validated.rules,
    decisions,
    baseline,
    failOn: options.failOn,
  });
  if (removed !== undefined) return silence("removed", removed.detail);
  const findings = await runFindings(runDirectory);
  const ids = new Set(identities);
  const listed = findings?.find(
    (item) =>
      typeof item.fingerprint === "string" &&
      ids.has(item.fingerprint) &&
      item.state === tuple.state &&
      item.viewport === tuple.viewport,
  );
  const name =
    typeof listed?.id === "string"
      ? `${listed.id} (${candidate.rule})`
      : `${candidate.rule} on ${candidate.selectorHint}`;
  const unlisted =
    findings !== undefined && listed === undefined
      ? `; run ${capture.runId}'s report did not list it (deferred past the finding cap)`
      : "";
  return silence(
    "reported",
    `reported as ${name}: ${candidate.explanation}${suffix}${unlisted}`,
  );
}
