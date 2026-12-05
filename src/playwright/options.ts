// The `toPassIdiom` option contract and its pure helpers. Imports neither
// Playwright nor the capture code, so it is unit tested without a browser.
import { IdiomError } from "../errors.js";
import { type ColorScheme, colorSchemeSchema } from "../schemas/project.js";
import {
  type FindingSeverity,
  findingSeveritySchema,
} from "../schemas/severity.js";
import type { LiveFinding } from "./judge.js";

export const TO_PASS_IDIOM_OPTIONS = [
  "state",
  "failOn",
  "colorSchemes",
  "mask",
  "probe",
] as const;

export type ToPassIdiomOptions = {
  state: string;
  failOn?: FindingSeverity | undefined;
  colorSchemes?: ColorScheme[] | undefined;
  mask?: string[] | undefined;
  probe?: boolean | undefined;
};

const optionError = (key: string, expected: string) =>
  new IdiomError(`toPassIdiom: ${key} must be ${expected}`);

export function parseToPassIdiomOptions(value: unknown): ToPassIdiomOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new IdiomError(
      'toPassIdiom needs options with a state, as in toPassIdiom({ state: "home" })',
    );
  const record = value as Record<string, unknown>;
  const known = new Set<string>(TO_PASS_IDIOM_OPTIONS);
  for (const key of Object.keys(record))
    if (!known.has(key))
      throw new IdiomError(
        `toPassIdiom: unknown option ${JSON.stringify(key)}; expected one of ${TO_PASS_IDIOM_OPTIONS.join(", ")}`,
      );
  const { state, failOn, colorSchemes, mask, probe } = record;
  if (typeof state !== "string" || state.trim() === "")
    throw optionError("state", "a non-empty string naming the page");
  const options: ToPassIdiomOptions = { state };
  if (failOn !== undefined) {
    const parsed = findingSeveritySchema.safeParse(failOn);
    if (!parsed.success)
      throw optionError(
        "failOn",
        `one of ${findingSeveritySchema.options.join(", ")}`,
      );
    options.failOn = parsed.data;
  }
  if (colorSchemes !== undefined) {
    if (
      !Array.isArray(colorSchemes) ||
      colorSchemes.length === 0 ||
      !colorSchemes.every(
        (scheme) => colorSchemeSchema.safeParse(scheme).success,
      )
    )
      throw optionError(
        "colorSchemes",
        `a non-empty array of ${colorSchemeSchema.options.join(", ")}`,
      );
    options.colorSchemes = colorSchemes as ColorScheme[];
  }
  if (mask !== undefined) {
    if (
      !Array.isArray(mask) ||
      !mask.every((selector) => typeof selector === "string")
    )
      throw optionError("mask", "an array of selectors");
    options.mask = mask as string[];
  }
  if (probe !== undefined) {
    if (typeof probe !== "boolean") throw optionError("probe", "a boolean");
    options.probe = probe;
  }
  return options;
}

/**
 * Record baselines instead of judging: `IDIOM_UPDATE=1`, or Playwright's
 * `--update-snapshots` (`"changed"` for a bare `-u`, or `"all"`). Its
 * default, `"missing"`, does not count.
 */
export function shouldUpdateBaseline(
  env: Record<string, string | undefined>,
  updateSnapshots: string | undefined,
): boolean {
  return (
    env.IDIOM_UPDATE === "1" ||
    updateSnapshots === "all" ||
    updateSnapshots === "changed"
  );
}

export function formatFailure(input: {
  state: string;
  runId: string;
  findings: LiveFinding[];
}): string {
  const count = input.findings.length;
  const lines = [
    `Idiom found ${count} new finding${count === 1 ? "" : "s"} on state ${JSON.stringify(input.state)} (run ${input.runId}):`,
  ];
  for (const finding of input.findings) {
    lines.push(
      "",
      `  ${finding.rule} — ${finding.element}`,
      `    measured: ${finding.measured}`,
      `    fix: ${finding.fix}`,
    );
    if (finding.crop !== undefined) lines.push(`    crop: ${finding.crop}`);
  }
  lines.push(
    "",
    "Fix them, accept them as this state's baseline with IDIOM_UPDATE=1 or --update-snapshots, or record a decision with `idiom decide`.",
  );
  return lines.join("\n");
}
