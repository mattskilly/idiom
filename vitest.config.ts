import { availableParallelism } from "node:os";
import { defineConfig, type ViteUserConfig } from "vitest/config";
import { freeCores } from "./test/support/host-load.js";
import {
  fileConcurrency,
  heavyForks,
  suiteExclude,
  suiteInclude,
  suiteNames,
  unitFiles,
} from "./test/support/suite-groups.js";
import { runForks, slotBudget } from "./test/support/test-slots.js";

// Vitest's 5s default per-test timeout fails sub-second unit tests when a
// shared verify host is saturated. Browser suites close Chromium in afterAll;
// under full-suite load that teardown has exceeded the 10s hook default
// without anything being wrong. Explicit deadline assertions are unchanged.
const timeouts = { testTimeout: 30_000, hookTimeout: 60_000 };

// Refuses SIGTERM/SIGINT from a test to the Vitest main process or its group
// and logs any that arrive from elsewhere (test/support/signal-guard-global.ts).
const signalGuard = [
  "./test/support/signal-guard-setup.ts",
  "./test/support/autobuild-env-setup.ts",
];

// Free cores are sampled once when the config loads and only size this run's
// forks. What bounds heavy files across every suite on the host is the shared
// slot budget (`slots`, test/support/test-slots.ts; IDIOM_TEST_SLOTS, 0 = off).
export const suiteHost = {
  cores: availableParallelism(),
  free: freeCores(),
  slots: slotBudget(process.env, availableParallelism()),
};

// One run, two pools. Reviewed pure unit files (test/support/suite-groups.ts)
// use Vitest's normal thread parallelism. Every other file, including any new
// one, starts Chromium, a built CLI, a fixture server or a child Idiom process
// and shares a bounded set of forks sized to the free cores (heavyForks), never
// more than the host slot budget. Each heavy file also takes one host-wide
// slot before it starts (test-slots-setup.ts), so suites started together
// queue for slots instead of each taking the machine.
// Vitest 3 reads pool capacities from the root only, which is why the cap is
// here rather than on the heavy project. The duration reporter fails a run
// when a heavy file exceeds its time budget (fileBudgetSeconds, slowFiles);
// it is named by path so this config's imports stay free of child_process.
// Both projects exclude Autobuild's linked worktrees under .autobuild/ and
// phase scratch under .ab/, which can contain standalone Playwright specs.
export const suiteConfig = {
  test: {
    globalSetup: [
      "./test/support/signal-guard-global.ts",
      "./test/support/test-slots-global.ts",
      "./test/support/autobuild-version-global.ts",
    ],
    reporters: ["default", "./test/support/duration-reporter.ts"],
    poolOptions: {
      forks: {
        minForks: 1,
        maxForks: runForks(
          heavyForks(suiteHost.cores, suiteHost.free),
          suiteHost.slots,
        ),
      },
    },
    projects: [
      {
        test: {
          name: suiteNames.unit,
          pool: "threads",
          environment: "node",
          include: [...unitFiles],
          exclude: suiteExclude,
          setupFiles: signalGuard,
          // Unattended runs never file into this repo's real tracker, and
          // no test reports to the maintainers unless it injects its own env.
          env: { IDIOM_UNATTENDED_TRACKER: "off", IDIOM_NO_REPORT: "1", IDIOM_NO_BROWSER_INSTALL: "1" },
          ...timeouts,
        },
      },
      {
        test: {
          name: suiteNames.heavy,
          pool: "forks",
          environment: "node",
          include: suiteInclude,
          exclude: [...suiteExclude, ...unitFiles],
          setupFiles: [...signalGuard, "./test/support/test-slots-setup.ts"],
          // Bounds tests a heavy file marks concurrent (fileConcurrency).
          maxConcurrency: fileConcurrency,
          // Unattended runs never file into this repo's real tracker, and
          // no test reports to the maintainers unless it injects its own env.
          env: { IDIOM_UNATTENDED_TRACKER: "off", IDIOM_NO_REPORT: "1", IDIOM_NO_BROWSER_INSTALL: "1" },
          ...timeouts,
        },
      },
    ],
  },
} satisfies ViteUserConfig;

export default defineConfig(suiteConfig);
