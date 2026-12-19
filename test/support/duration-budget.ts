export type FileDuration = { file: string; seconds: number };
export type BudgetViolation = FileDuration & {
  limit: number;
  failing: boolean;
};

/** Files over their limit, slowest first; `failing` applies the host's load. */
export function budgetViolations(
  files: FileDuration[],
  options: {
    budget: number;
    exceptions: ReadonlyArray<{ test: string; seconds: number }>;
    shared: boolean;
    allowance: number;
  },
): BudgetViolation[] {
  const ceilings = new Map(
    options.exceptions.map((entry) => [entry.test, entry.seconds]),
  );
  return files
    .map(({ file, seconds }) => {
      const limit = ceilings.get(file) ?? options.budget;
      const failLimit = options.shared ? limit * options.allowance : limit;
      return { file, seconds, limit, failing: seconds > failLimit };
    })
    .filter((entry) => entry.seconds > entry.limit)
    .sort((a, b) => b.seconds - a.seconds);
}

export function budgetReport(
  violations: BudgetViolation[],
  shared: boolean,
): string {
  const line = (entry: BudgetViolation) =>
    `  ${entry.file}: ${entry.seconds.toFixed(1)}s (limit ${entry.limit}s)`;
  const failing = violations.filter((entry) => entry.failing);
  const warning = violations.filter((entry) => !entry.failing);
  const lines: string[] = [];
  if (failing.length)
    lines.push("Test files over their duration budget:", ...failing.map(line));
  if (warning.length)
    lines.push(
      `Test files over budget, within the ${shared ? "shared-host allowance" : "allowance"} (warning):`,
      ...warning.map(line),
    );
  lines.push(
    "Make the file faster, split it, or list it in slowFiles (test/support/suite-groups.ts) with a ceiling and a reason.",
  );
  return lines.join("\n");
}
