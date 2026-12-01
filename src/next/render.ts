import type { NextReport } from "./index.js";

/** The bare run's terminal text: a header, aligned commands, a closing line. */
export function renderNext(report: NextReport): string[] {
  const { recommendations, signals } = report;
  const header = !signals.project.found
    ? "No Idiom project here yet. Next:"
    : "Next for this project:";
  const width = Math.max(
    ...recommendations.map((entry) => entry.command.length),
  );
  return [
    header,
    "",
    ...recommendations.map(
      (entry) => `  ${entry.command.padEnd(width)}   ${entry.reason}`,
    ),
    "",
    "Nothing runs until you type it. idiom --help lists every command.",
  ];
}
