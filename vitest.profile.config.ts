import { resolve } from "node:path";
import { defineConfig, type ViteUserConfig } from "vitest/config";
import { suiteConfig } from "./vitest.config.js";

const durationReporter = "./test/support/duration-reporter.ts";
const reporters = "reporters" in suiteConfig.test
  ? suiteConfig.test.reporters as string[]
  : ["default"];

export const profileConfig = {
  ...suiteConfig,
  test: {
    ...suiteConfig.test,
    reporters: [
      ...reporters,
      ...reporters.includes(durationReporter) ? [] : [durationReporter],
      ["json", { outputFile: resolve(process.env.IDIOM_TEST_PROFILE_DIR ?? ".ab/test-profile", "report.json") }] as const,
    ],
    projects: suiteConfig.test.projects.map((project) => ({
      ...project,
      test: {
        ...project.test,
        setupFiles: project.test.name === "heavy"
          ? [...project.test.setupFiles, "./test/support/launch-recorder-setup.ts"]
          : project.test.setupFiles,
      },
    })),
  },
} satisfies ViteUserConfig;

export default defineConfig(profileConfig);
