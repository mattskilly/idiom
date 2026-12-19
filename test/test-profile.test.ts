import { expect, test } from "vitest";
// @ts-expect-error Plain Node ESM helper, like the release helpers.
import * as profileLib from "../scripts/test-profile-lib.mjs";

const { buildProfile, otherSuites, renderProfileTable } = profileLib;

test("profile uses module durations, reports both pools and distinguishes missing launch records", () => {
  const durations = Array.from({ length: 28 }, (_, i) => ({
    file: `test/${i}.test.ts`,
    project: i === 0 ? "unit" : "heavy",
    seconds: i === 1 ? 100 : 1,
  }));
  const profile = buildProfile({
    json: {
      numTotalTests: 28,
      numPassedTests: 28,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: durations.map(({ file }, i) => ({
        name: `/repo/${file}`,
        startTime: i * 1000,
        endTime: i * 1000 + 10_000,
        assertionResults: [{ status: "passed" }],
      })),
    },
    durations,
    records: [
      { file: "test/1.test.ts", browser: 0, cli: 0, process: 0, server: 0 },
      { file: "test/2.test.ts", browser: 1, cli: 0, process: 0, server: 0 },
    ],
    wallSeconds: 123,
    host: {
      cores: 11,
      forks: 4,
      freeCores: 10,
      otherSuitesStart: 0,
      otherSuitesEnd: 0,
    },
    label: "example",
    root: "/repo",
  });
  expect(profile.wallSeconds).toBe(123);
  expect(profile.tests).toEqual({
    total: 28,
    passed: 28,
    failed: 0,
    skipped: 0,
    todo: 0,
  });
  expect(profile.pools.unit).toEqual({
    files: 1,
    tests: 1,
    seconds: 1,
    spanSeconds: 1,
  });
  expect(profile.pools.heavy).toEqual({
    files: 27,
    tests: 27,
    seconds: 126,
    spanSeconds: 100,
  });
  expect(profile.files[0]).toMatchObject({
    file: "test/1.test.ts",
    pool: "heavy",
    seconds: 100,
  });
  expect(profile.slowest).toHaveLength(25);
  expect(profile.launchedNothing).toEqual(["test/1.test.ts"]);
  expect(profile.unrecorded).toHaveLength(25);
  expect(profile.unrecorded).toContain("test/3.test.ts");
  const table = renderProfileTable(profile);
  for (const text of [
    "123.0s wall",
    "28 tests run, 0 skipped",
    "unit",
    "heavy",
    "100.0s  heavy  test/1.test.ts",
    "Heavy files that launched nothing:\ntest/1.test.ts",
    "no launch record",
  ])
    expect(table).toContain(text);
});

test("host sharing counts only foreign Vitest main processes", () => {
  expect(
    otherSuites(
      `
  10 1 node (vitest)
  11 1 node (vitest)
  12 11 node (vitest 3)
  13 1 node scripts/test-profile.mjs
  14 1 editor /repo/vitest.config.ts
  15 1 node (vitest-helper)
`,
      [10],
    ),
  ).toBe(1);
});
