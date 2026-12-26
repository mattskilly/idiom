import { configDefaults } from "vitest/config";

export const suiteNames = { unit: "unit", heavy: "heavy" } as const;
export const suiteInclude = [...configDefaults.include];
export const suiteExclude = [
  ...configDefaults.exclude,
  "**/.autobuild/**",
  "**/.ab/**",
];

/**
 * Files that start Chromium, a built CLI, a fixture server or a child Idiom
 * process share this many forks, sized to the cores free when the run starts.
 * A heavy fork averages about half a core because its tests wait on real
 * captures (a 4-fork full run used 1.8 of 11 cores), so the suite's wall time
 * is its heavy file-minutes divided by the fork count. Six is the ceiling:
 * at eight forks each, two suites with a third running timed out; load safety
 * outranks the idle speed-up. Two suites that start together both see an idle
 * host here; the host-wide slot budget (test-slots.ts) is what bounds their
 * combined heavy files. Each fork and its browser also hold about 1 GB. A busy
 * host gets fewer, never under two (or the slot budget, if lower).
 */
export function heavyForks(cores: number, free = cores): number {
  return Math.max(2, Math.min(6, cores - 3, Math.floor((free - 1) * 1.5)));
}

/**
 * Tests that overlap inside one heavy file run at most this many at a time:
 * benchmark's concurrent tests (the heavy project's maxConcurrency) and the
 * state-jump sweep's pool of coordinates. Overlapping pages share one fork
 * and one Chromium, so this adds no worker, transform or browser launch.
 * Four and three passed focused runs but failed the sweep beside another
 * full suite (one of two loaded runs at four; both at three, each with two
 * unreviewed state-jump candidates; 2026-12-06). Lower this before touching
 * the fork ceiling if loaded runs show further failures; never loosen the
 * sweep's waits or assertions.
 */
export const fileConcurrency = 2;

// Admission is deliberate: every unknown file runs in the bounded heavy pool.
// The dependency guard checks this reviewed list, including indirect launch seams.
export const unitFiles = [
  "test/test-profile.test.ts",
  "test/pool.test.ts",
  "test/duration-budget.test.ts",
  "test/a11y-tree-unit.test.ts",
  "test/heap-watchdog.test.ts",
  "test/playwright-live-unit.test.ts",
  "test/playwright-matcher-unit.test.ts",
  "test/state-budget.test.ts",
  "test/record-session.test.ts",
  "test/stress-select.test.ts",
  "test/stress-checks.test.ts",
  "test/storybook-unit.test.ts",
  "test/interaction-contract-unit.test.ts",
  "test/learn-feedback-split.test.ts",
  "test/learn-feedback-knowledge.test.ts",
  "test/learn-feedback-map.test.ts",
  "test/learn-feedback-model.test.ts",
  "test/learn-feedback-labels.test.ts",
  "test/acceptance.test.ts",
  "test/authored-rule-index.test.ts",
  "test/autobuild-schema.test.ts",
  "test/autobuild-wiring.test.ts",
  "test/autobuild-wiring-2.test.ts",
  "test/band-edge-wordbreak.test.ts",
  "test/brief-ask.test.ts",
  "test/dismissal-unit.test.ts",
  "test/brief-eval.test.ts",
  "test/brief-gate.test.ts",
  "test/brief-mismatch.test.ts",
  "test/brief-model.test.ts",
  "test/brief-plan.test.ts",
  "test/brief-research-model.test.ts",
  "test/brief-research.test.ts",
  "test/brief-rubric.test.ts",
  "test/brief-schema.test.ts",
  "test/brief-store.test.ts",
  "test/brief-triage.test.ts",
  "test/capture-deadline.test.ts",
  "test/capture-process-host.test.ts",
  "test/check-timing.test.ts",
  "test/run-budget.test.ts",
  "test/console-findings.test.ts",
  "test/checks.test.ts",
  "test/chrome-defaults-unit.test.ts",
  "test/claude-code-sessions.test.ts",
  "test/collection-actions-unit.test.ts",
  "test/control-gap-unit.test.ts",
  "test/invented-content-unit.test.ts",
  "test/automation-sniffing-unit.test.ts",
  "test/integrity-config.test.ts",
  "test/craft-rules-unit.test.ts",
  "test/critique-codex.test.ts",
  "test/critique-provider.test.ts",
  "test/critique-redaction.test.ts",
  "test/critique.test.ts",
  "test/design-components.test.ts",
  "test/design-control-compare.test.ts",
  "test/design-image-diff.test.ts",
  "test/design-render.test.ts",
  "test/deterministic-bound.test.ts",
  "test/digest.test.ts",
  "test/disabled-highlight-unit.test.ts",
  "test/disclosure-coverage.test.ts",
  "test/disguised-fresh.test.ts",
  "test/document.test.ts",
  "test/duplicate-entry-menu-unit.test.ts",
  "test/duplicate-entry-navigation-unit.test.ts",
  "test/empty-container-coverage.test.ts",
  "test/assumed-content.test.ts",
  "test/escalations-classify.test.ts",
  "test/escalations-match.test.ts",
  "test/exploration-content.test.ts",
  "test/exploration-provider.test.ts",
  "test/exploration-schema.test.ts",
  "test/exploration-session.test.ts",
  "test/exploration-validate.test.ts",
  "test/failure-unit.test.ts",
  "test/frame-ornament-unit.test.ts",
  "test/legibility-unit.test.ts",
  "test/field-test.test.ts",
  "test/bench-suite.test.ts",
  "test/first-run.test.ts",
  "test/figma-client.test.ts",
  "test/figma-normalize.test.ts",
  "test/figma-url.test.ts",
  "test/fixture-server-usage.test.ts",
  "test/gate-estimate.test.ts",
  "test/gate-server.test.ts",
  "test/gate-trim.test.ts",
  "test/github-action-presentation.test.ts",
  "test/group-invariants.test.ts",
  "test/hosted-api.test.ts",
  "test/hosted-ledger.test.ts",
  "test/hosted-reports.test.ts",
  "test/hosted-sandbox.test.ts",
  "test/hosted-ssrf.test.ts",
  "test/interaction-shift.test.ts",
  "test/issues.test.ts",
  "test/layout-invariants.test.ts",
  "test/learn-interpret.test.ts",
  "test/loading-unit.test.ts",
  "test/luminance-unit.test.ts",
  "test/media-fill-unit.test.ts",
  "test/mirrored-control.test.ts",
  "test/model-evaluation.test.ts",
  "test/motion-snap.test.ts",
  "test/motion.test.ts",
  "test/navigation-semantics-unit.test.ts",
  "test/nested-border-unit.test.ts",
  "test/orphan-ink.test.ts",
  "test/overlap-clipped.test.ts",
  "test/page-content.test.ts",
  "test/page-critique.test.ts",
  "test/parent-selection-unit.test.ts",
  "test/probe-budget.test.ts",
  "test/probe-ledger.test.ts",
  "test/probe-merge.test.ts",
  "test/probe-network-attribution.test.ts",
  "test/probe-safety.test.ts",
  "test/published-budget.test.ts",
  "test/quick-interaction.test.ts",
  "test/ranking.test.ts",
  "test/reference-bound.test.ts",
  "test/replay-ledger.test.ts",
  "test/request-policy.test.ts",
  "test/revealed-checks.test.ts",
  "test/review-crops.test.ts",
  "test/review-decisions.test.ts",
  "test/root-causes.test.ts",
  "test/rules-doc.test.ts",
  "test/run-record.test.ts",
  "test/scale-anatomy-unit.test.ts",
  "test/scale-clusters.test.ts",
  "test/schemas-doc.test.ts",
  "test/schemas.test.ts",
  "test/selection-dialog-unit.test.ts",
  "test/selection-outline-unit.test.ts",
  "test/self-update.test.ts",
  "test/server-diagnosis.test.ts",
  "test/setup-agents.test.ts",
  "test/setup-prompt.test.ts",
  "test/shrinkwrap.test.ts",
  "test/shell-visibility-unit.test.ts",
  "test/stability-doc.test.ts",
  "test/state-jump-unit.test.ts",
  "test/states-unit.test.ts",
  "test/structural-unit.test.ts",
  "test/subscription-environment.test.ts",
  "test/suite-groups.test.ts",
  "test/test-slots.test.ts",
  "test/sweep-geometry.test.ts",
  "test/scorecard-match.test.ts",
  "test/scorecard-weeks.test.ts",
  "test/sweep-group.test.ts",
  "test/target-size-defaults.test.ts",
  "test/target-size-exemptions.test.ts",
  "test/text-settings-checks.test.ts",
  "test/timeline.test.ts",
  "test/toolbar-layout-unit.test.ts",
  "test/row-align-unit.test.ts",
  "test/sibling-affordance-unit.test.ts",
  "test/oversized-control-unit.test.ts",
  "test/approved-look-unit.test.ts",
  "test/gate-approved-changed.test.ts",
  "test/component-content-unit.test.ts",
  "test/touch-liveness-unit.test.ts",
  "test/version.test.ts",
  "test/visible-explanations-unit.test.ts",
  "test/watch-service.test.ts",
  "test/wiring-toml.test.ts",
] as const;

export function suiteFor(file: string): "unit" | "heavy" {
  return (unitFiles as readonly string[]).includes(file)
    ? suiteNames.unit
    : suiteNames.heavy;
}

// Only these reviewed files replace the indicated production process boundary.
// Direct child_process/browser/fixture-server imports are never exempted.
export const injectedResources: Array<{
  test: string;
  file: string;
  resource: string;
  reason: string;
}> = [
  {
    test: "test/brief-model.test.ts",
    file: "src/critique/process.ts",
    resource: "node:child_process",
    reason:
      "Every process runner exercised by this adapter suite is injected; real runner tests remain heavy.",
  },
  {
    test: "test/brief-research-model.test.ts",
    file: "src/critique/process.ts",
    resource: "node:child_process",
    reason:
      "Every process runner exercised by this adapter suite is injected; real runner tests remain heavy.",
  },
  {
    test: "test/capture-process-host.test.ts",
    file: "src/capture/process.ts",
    resource: "node:child_process",
    reason:
      "Fake child with no PID, injected spawn/fetch and mocked TCP boundary; no server is registered.",
  },
  {
    test: "test/capture-process-host.test.ts",
    file: "src/capture/server-registry.ts",
    resource: "node:child_process",
    reason:
      "Fake child with no PID, injected spawn/fetch and mocked TCP boundary; no server is registered.",
  },
  {
    test: "test/digest.test.ts",
    file: "src/capture/server-registry.ts",
    resource: "node:child_process",
    reason:
      "Run listing inspects an owner process only for a running record; these fixtures write none.",
  },
  {
    test: "test/gate-estimate.test.ts",
    file: "src/capture/server-registry.ts",
    resource: "node:child_process",
    reason:
      "Run listing inspects an owner process only for a running record; these fixtures write none.",
  },
  {
    test: "test/run-record.test.ts",
    file: "src/capture/server-registry.ts",
    resource: "node:child_process",
    reason:
      "Run listing inspects an owner process only for a running record; these fixtures write none.",
  },
  {
    test: "test/critique-codex.test.ts",
    file: "src/critique/process.ts",
    resource: "node:child_process",
    reason:
      "Every process runner exercised by this adapter suite is injected; real runner tests remain heavy.",
  },
  {
    test: "test/critique-provider.test.ts",
    file: "src/critique/process.ts",
    resource: "node:child_process",
    reason:
      "Every process runner exercised by this adapter suite is injected; real runner tests remain heavy.",
  },
  {
    test: "test/critique-redaction.test.ts",
    file: "src/critique/process.ts",
    resource: "node:child_process",
    reason:
      "Every process runner exercised by this adapter suite is injected; real runner tests remain heavy.",
  },
  {
    test: "test/critique.test.ts",
    file: "src/critique/process.ts",
    resource: "node:child_process",
    reason:
      "Every process runner exercised by this adapter suite is injected; real runner tests remain heavy.",
  },
  {
    test: "test/exploration-provider.test.ts",
    file: "src/critique/process.ts",
    resource: "node:child_process",
    reason:
      "Every process runner exercised by this adapter suite is injected; real runner tests remain heavy.",
  },
  {
    test: "test/self-update.test.ts",
    file: "src/update/self-update.ts",
    resource: "node:child_process",
    reason:
      "Registry fetch and every command runner are injected; no package manager or restart is executed.",
  },
  {
    test: "test/setup-agents.test.ts",
    file: "src/critique/process.ts",
    resource: "node:child_process",
    reason:
      "Every process runner exercised by this adapter suite is injected; real runner tests remain heavy.",
  },
  {
    test: "test/watch-service.test.ts",
    file: "src/watch/service.ts",
    resource: "node:child_process",
    reason:
      "Every launchctl and systemctl call goes through the injected run; the real runner is never reached.",
  },
];

/**
 * A heavy test file fails the run when it takes longer than this, including
 * its beforeAll and afterAll, unless slowFiles lists it with its own ceiling.
 * New slow files are then noticed in review rather than by builds.
 */
export const fileBudgetSeconds = 90;

/**
 * Beside a second Vitest suite a file fails only above this multiple of its
 * limit, and between one and this multiple it warns. With two 6-fork suites
 * and a third on the host (2026-12-06), summed heavy file time rose 18% over
 * an idle run, and single files rose by up to 2.2x (playwright-flow-discovery
 * 49 s to 107 s, distribution 56 s to 94 s). Later paired runs went further
 * (playwright-flow-discovery 112 s to 261 s, github-action 100 s to 304 s),
 * so those two are listed from their loaded times x 1.5 instead. The margin
 * holds only because every file over 60 s idle is listed with 1.5x headroom:
 * the worst unlisted file then reaches about 130 s against a 180 s fail
 * limit. Keep that listing
 * rule when tuning this; the suite must not fail from load alone, while a file
 * far over budget still fails every run.
 */
export const sharedHostAllowance = 2;

/**
 * Reviewed exceptions to fileBudgetSeconds; `seconds` is the file's ceiling.
 * Every heavy file over 60 s in the 2026-12-06 idle profile is listed, at its
 * measured time x 1.5 rounded up to the next 30 s. Run `bun run test:profile`
 * to see current times before adding or raising one.
 */
export const slowFiles: Array<{
  test: string;
  seconds: number;
  reason: string;
}> = [
  {
    test: "test/benchmark.test.ts",
    seconds: 420,
    reason:
      "benchmark matrix: 70 real fixture-pair reviews, fileConcurrency at a time (265.6 s, 2026-12-06)",
  },
  {
    test: "test/fix-cli.test.ts",
    seconds: 210,
    reason:
      "real CLI fix runs on fresh Git fixtures, each capturing a baseline and verifying the repair (121.5 s, 2026-12-06)",
  },
  {
    test: "test/playwright-flow-discovery.test.ts",
    seconds: 420,
    reason:
      "two packed `playwright test` discovery runs, then real `idiom check` replays of each sourced flow (237-261 s beside a second suite, 112 s at load 7, 2026-12-06)",
  },
  {
    test: "test/state-jump-sweep.test.ts",
    seconds: 480,
    reason:
      "one precision sweep observes every state pair at rest, after a real jump and after the held response renders, fileConcurrency coordinates at a time (256.6 s at load 10, 314.5 s beside a full suite, 2026-12-07)",
  },
  {
    test: "test/navigation-semantics-precision-browser.test.ts",
    seconds: 480,
    reason:
      "precision sweep renders every gate-app route in Chromium and scores each",
  },
  {
    test: "test/capture-web-steps.test.ts",
    seconds: 360,
    reason:
      "many real multi-step web flows, each driven and captured in Chromium (224.0 s beside a second suite, 2026-12-06)",
  },
  {
    test: "test/capture-browser.test.ts",
    seconds: 360,
    reason:
      "real Chromium captures across redaction, viewport and port variants (225.5 s beside a second suite, 2026-12-06)",
  },
  {
    test: "test/probe-scrollbars-browser.test.ts",
    seconds: 180,
    reason:
      "fixture pair through production capture and probing, before and after, at every width (107.4 s beside a second suite, 2026-12-06)",
  },
  {
    test: "test/replay-ledger-browser.test.ts",
    seconds: 240,
    reason:
      "concurrent probe rounds replaying shared web steps across real browser states (151.3 s beside a second suite, 2026-12-06)",
  },
  {
    test: "test/baseline-resume.test.ts",
    seconds: 180,
    reason:
      "interrupted and resumed real captures, each recording a full baseline (110.7 s beside a second suite, 2026-12-06)",
  },
  {
    test: "test/github-action.test.ts",
    seconds: 480,
    reason:
      "runs the action helpers against the built npm CLI on real fixture projects (276-304 s beside a second suite, 100 s at load 7, 2026-12-06)",
  },
  {
    test: "test/failure-replay-browser.test.ts",
    seconds: 270,
    reason: "real browser failure injection over repeated POST/XHR replays",
  },
  {
    test: "test/toggle-combinations-benchmark.test.ts",
    seconds: 120,
    reason:
      "benchmark of every control combination before and after repair (79.8 s beside a second suite, 2026-12-06)",
  },
  {
    test: "test/loading-replay-browser.test.ts",
    seconds: 240,
    reason:
      "held-request loading replays that wait out real delays in Chromium",
  },
  {
    test: "test/gate-verdict.test.ts",
    seconds: 180,
    reason:
      "real gate verdicts against a committed baseline and a regressing build branch (105.1 s beside a second suite, 2026-12-06)",
  },
  {
    test: "test/system-learning.test.ts",
    seconds: 120,
    reason:
      "discovery and learning over real Tailwind, CSS and design-system fixtures (72.1 s beside a second suite, 2026-12-06)",
  },
  {
    test: "test/blank-media-sweep.test.ts",
    seconds: 180,
    reason:
      "precision sweep runs the real state collector, sampler and rules over every row",
  },
  {
    test: "test/quick-probe-browser.test.ts",
    seconds: 180,
    reason:
      "quick reviews that probe real third-party fixture pages in Chromium",
  },
  {
    test: "test/capture-lanes-browser.test.ts",
    seconds: 150,
    reason:
      "capture lanes run the full benchmark capture to compare evidence across lanes (81.1 s beside a second suite, 2026-12-06)",
  },
  {
    test: "test/mcp-browser.test.ts",
    seconds: 150,
    reason:
      "MCP live checks over the real benchmark, from capture to fix handoff",
  },
  {
    test: "test/faster-checks.test.ts",
    seconds: 150,
    reason:
      "scoped and production CLI checks that build, serve and capture real flows",
  },
  {
    test: "test/flow-generation-browser.test.ts",
    seconds: 150,
    reason: "generated flows captured across the full viewport and scheme grid",
  },
  {
    test: "test/dead-control-browser.test.ts",
    seconds: 150,
    reason:
      "dead-control probing of real controls, pickers and drag handles in Chromium",
  },
  {
    test: "test/toggle-combinations-review.test.ts",
    seconds: 120,
    reason:
      "offline review of every captured control combination, with verify reruns",
  },
  {
    test: "test/mcp-output-schemas-browser.test.ts",
    seconds: 120,
    reason:
      "every capturing MCP tool runs a real capture to validate its schema",
  },
  {
    test: "test/page-review.test.ts",
    seconds: 120,
    reason: "page reviews that capture and analyse real fixture pages",
  },
  {
    test: "test/interrupted-capture.test.ts",
    seconds: 120,
    reason:
      "real captures interrupted by SIGINT, SIGTERM and hard kills, then resumed",
  },
  {
    test: "test/design-image.test.ts",
    seconds: 120,
    reason:
      "design-image comparisons over real captures in three image formats",
  },
  {
    test: "test/states-benchmark.test.ts",
    seconds: 120,
    reason:
      "benchmark of empty, loading and long-running states captured in Chromium",
  },
  {
    test: "test/probe-flow-browser.test.ts",
    seconds: 120,
    reason:
      "probe assignment across real browser states, with and without hand-off",
  },
  {
    test: "test/probe-reuse-browser.test.ts",
    seconds: 120,
    reason:
      "shared-control probing and replay reuse across real browser states",
  },
  {
    test: "test/capture-gestures-browser.test.ts",
    seconds: 120,
    reason: "held drags and nudges captured across every viewport and scheme",
  },
];
