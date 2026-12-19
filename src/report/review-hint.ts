/** Shell arguments in human-facing commands must survive copy and paste. */
export function commandArgument(value: string): string {
  return /^[a-zA-Z0-9_./:-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`;
}

/** Use a longer code span when a command itself contains backticks. */
export function commandMarkdown(command: string): string {
  const fence = "`".repeat(
    Math.max(0, ...(command.match(/`+/g) ?? []).map((run) => run.length)) + 1,
  );
  return `${fence}${command}${fence}`;
}

export function reviewHint(
  runId: string,
  options: {
    project?: string | undefined;
    markdown?: boolean | undefined;
  } = {},
): string {
  const command = `idiom report --review ${commandArgument(runId)}${
    options.project === undefined
      ? ""
      : ` --project ${commandArgument(options.project)}`
  }`;
  return `Review findings next to the evidence: ${options.markdown ? commandMarkdown(command) : command}`;
}
