import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, relative } from "node:path";
import type { TestModule, Vitest } from "vitest/node";
import type { Reporter } from "vitest/reporters";
// @ts-expect-error Plain Node ESM helper shared with scripts/test-profile.mjs.
import { otherSuites } from "../../scripts/test-profile-lib.mjs";
import { budgetReport, budgetViolations } from "./duration-budget.js";
import {
  fileBudgetSeconds,
  sharedHostAllowance,
  slowFiles,
  suiteNames,
} from "./suite-groups.js";

/**
 * Records each file's module duration (including beforeAll and afterAll) and
 * enforces the per-file budget over the heavy project. The host counts as
 * shared when any sample during the run saw another Vitest suite.
 */
export default class DurationReporter implements Reporter {
  private root = process.cwd();
  private forks: number | undefined;
  private files: Array<{ file: string; project: string; seconds: number }> = [];
  private shared = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  private sample() {
    try {
      const ps = execFileSync("ps", ["-Ao", "pid=,ppid=,command="], {
        encoding: "utf8",
      });
      if (otherSuites(ps, [process.pid]) > 0) this.shared = true;
    } catch {
      this.shared = true;
    }
  }

  onInit(ctx: Vitest) {
    this.root = ctx.config.root;
    this.forks = ctx.config.poolOptions?.forks?.maxForks as number;
    this.sample();
    this.timer = setInterval(() => this.sample(), 30_000);
    this.timer.unref();
  }

  onTestModuleEnd(module: TestModule) {
    this.files.push({
      file: relative(this.root, module.moduleId),
      project: module.project.name,
      seconds: module.diagnostic().duration / 1000,
    });
  }

  onTestRunEnd() {
    clearInterval(this.timer);
    this.sample();
    const directory = process.env.IDIOM_TEST_PROFILE_DIR;
    if (directory) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, "durations.json"),
        JSON.stringify(this.files),
      );
      writeFileSync(
        join(directory, "run.json"),
        JSON.stringify({
          cores: availableParallelism(),
          forks: this.forks,
          shared: this.shared,
        }),
      );
    }
    const violations = budgetViolations(
      this.files.filter((file) => file.project === suiteNames.heavy),
      {
        budget: fileBudgetSeconds,
        exceptions: slowFiles,
        shared: this.shared,
        allowance: sharedHostAllowance,
      },
    );
    if (!violations.length) return;
    console.error(`\n${budgetReport(violations, this.shared)}\n`);
    if (violations.some((entry) => entry.failing)) process.exitCode = 1;
  }
}
