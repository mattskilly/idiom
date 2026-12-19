// Pure profile assembly: the JSON reporter supplies counts/start times; the
// module reporter supplies durations, including beforeAll and afterAll.
export function buildProfile({
  json,
  durations,
  records,
  wallSeconds,
  host,
  label,
  root,
}) {
  const local = (file) =>
    file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file;
  const results = new Map(
    json.testResults.map((file) => [local(file.name), file]),
  );
  const launches = new Map(
    records.map((record) => [local(record.file), record]),
  );
  const files = durations
    .map(({ file, project, seconds }) => {
      const name = local(file);
      const result = results.get(name);
      return {
        file: name,
        pool: project,
        seconds,
        tests: result?.assertionResults.length ?? 0,
        start: result?.startTime,
        launches: launches.get(name) ?? null,
      };
    })
    .sort((a, b) => b.seconds - a.seconds);
  const pools = Object.fromEntries(
    ["unit", "heavy"].map((pool) => {
      const members = files.filter((file) => file.pool === pool);
      const timed = members.filter((file) => Number.isFinite(file.start));
      return [
        pool,
        {
          files: members.length,
          tests: members.reduce((sum, file) => sum + file.tests, 0),
          seconds: members.reduce((sum, file) => sum + file.seconds, 0),
          spanSeconds: timed.length
            ? (Math.max(
                ...timed.map((file) => file.start + file.seconds * 1000),
              ) -
                Math.min(...timed.map((file) => file.start))) /
              1000
            : 0,
        },
      ];
    }),
  );
  return {
    label,
    wallSeconds,
    host,
    tests: {
      total: json.numTotalTests,
      passed: json.numPassedTests,
      failed: json.numFailedTests,
      skipped: json.numPendingTests,
      todo: json.numTodoTests,
    },
    pools,
    files,
    slowest: files.slice(0, 25),
    launchedNothing: files
      .filter(
        (file) =>
          file.pool === "heavy" &&
          file.launches &&
          ["browser", "cli", "process", "server"].every(
            (kind) => file.launches[kind] === 0,
          ),
      )
      .map((file) => file.file),
    unrecorded: files
      .filter((file) => file.pool === "heavy" && !file.launches)
      .map((file) => file.file),
  };
}

export function renderProfileTable(profile) {
  const { tests, host } = profile;
  const lines = [
    `${profile.label}: ${profile.wallSeconds.toFixed(1)}s wall; ${tests.passed + tests.failed} tests run, ${tests.skipped} skipped, ${tests.todo} todo; ${host.forks} forks; ${host.cores} cores, ${host.freeCores} free; other suites ${host.otherSuitesStart} → ${host.otherSuitesEnd}`,
    "Pool    Files  Tests  File seconds  Span seconds",
    ...Object.entries(profile.pools).map(
      ([pool, stats]) =>
        `${pool.padEnd(7)} ${String(stats.files).padStart(5)}  ${String(stats.tests).padStart(5)}  ${stats.seconds.toFixed(1).padStart(12)}  ${stats.spanSeconds.toFixed(1).padStart(12)}`,
    ),
    "Slowest 25 files (including setup/teardown):",
    ...profile.slowest.map(
      (file) =>
        `${file.seconds.toFixed(1).padStart(8)}s  ${file.pool.padEnd(5)}  ${file.file}`,
    ),
    "Heavy files that launched nothing:",
    ...profile.launchedNothing,
  ];
  if (profile.unrecorded.length)
    lines.push(
      "Heavy files with no launch record (not launch-free):",
      ...profile.unrecorded,
    );
  return lines.join("\n");
}

export function otherSuites(psOutput, ownPids) {
  const own = new Set(ownPids);
  return psOutput.split("\n").filter((line) => {
    const match = line.match(/^\s*(\d+)\s+\d+\s+node \(vitest\)\s*$/);
    return match && !own.has(Number(match[1]));
  }).length;
}
