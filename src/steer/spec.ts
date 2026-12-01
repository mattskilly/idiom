import { IdiomError } from "../errors.js";
import { sourceLabel } from "./system.js";
import {
  type SteerBlock,
  type SteerChange,
  type SteerPlan,
  type SteerSystem,
  steerBlockSchema,
} from "./types.js";

/**
 * The plan's `idiom:steer` block, or undefined when the spec has none. It
 * names the verb, flow, target and source run only: verify recomputes the
 * system from that run, so editing the plan cannot widen it.
 */
export function parseSteerBlock(source: string): SteerBlock | undefined {
  const lines = source.split(/\r?\n/);
  const blocks: SteerBlock[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const opening = /^(\s*)(`{3,})idiom:steer\s*$/.exec(lines[index] ?? "");
    if (opening === null) continue;
    const start = index + 1;
    const size = opening[2]?.length ?? 3;
    const body: string[] = [];
    let closed = false;
    for (index += 1; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      const closing = /^\s*(`{3,})\s*$/.exec(line);
      if (closing !== null && (closing[1]?.length ?? 0) >= size) {
        closed = true;
        break;
      }
      body.push(line);
    }
    if (!closed)
      throw new IdiomError(
        `unterminated idiom:steer block beginning on line ${start}`,
      );
    let value: unknown;
    try {
      value = JSON.parse(body.join("\n"));
    } catch (error) {
      throw new IdiomError(
        `malformed idiom:steer JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const parsed = steerBlockSchema.safeParse(value);
    if (!parsed.success)
      throw new IdiomError(
        `invalid idiom:steer block: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ")}`,
      );
    blocks.push(parsed.data);
  }
  if (blocks.length > 1)
    throw new IdiomError(
      `a verify spec carries at most one idiom:steer block; found ${blocks.length}`,
    );
  return blocks[0];
}

export function steerBlock(
  plan: Pick<SteerPlan, "verb" | "flow" | "target" | "run">,
): string {
  const block: SteerBlock = {
    version: 1,
    verb: plan.verb,
    flow: plan.flow,
    ...(plan.target === undefined ? {} : { target: plan.target }),
    run: plan.run,
  };
  return `\`\`\`idiom:steer\n${JSON.stringify(block, null, 2)}\n\`\`\``;
}

const dimensionTitle = {
  fontSize: "Font size",
  fontWeight: "Font weight",
  textColor: "Text colour",
  spacing: "Spacing",
} as const;

export function formatValue(
  dimension: SteerChange["dimension"],
  value: number | string,
): string {
  return typeof value === "number" && dimension !== "fontWeight"
    ? `${value}px`
    : String(value);
}

function changeSection(change: SteerChange, system: SteerSystem): string {
  const source = {
    fontSize: system.fontSizes.source,
    fontWeight: system.fontWeights.source,
    textColor: system.textColors.source,
    spacing: system.spacing.source,
  }[change.dimension];
  const what =
    change.role === "heading"
      ? "headings"
      : change.role === "spacing"
        ? (change.properties ?? []).join(", ")
        : "text";
  return [
    `### ${dimensionTitle[change.dimension]} ${formatValue(change.dimension, change.from)} → ${formatValue(change.dimension, change.to)}`,
    "",
    `- ${change.count} occurrence(s) on ${what}; the new value is a step of ${sourceLabel(source, change.dimension)}.`,
    `- Examples: ${change.selectors.map((selector) => `\`${selector}\``).join(", ")}`,
    `- States: ${change.coordinates.join(", ")}`,
  ].join("\n");
}

/** The plan file an agent applies: guard lines, changes, the block, next command. */
export function renderSteerPlan(
  plan: SteerPlan,
  system: SteerSystem,
  options: { projectDirectory: string; designFile: string; planPath: string },
): string {
  return [
    `# Steer ${plan.verb}${plan.target === undefined ? "" : ` ${plan.target}`} — ${plan.flow}`,
    "",
    `Make the ${plan.flow} flow ${plan.verb === "polish" ? "more polished" : plan.verb} inside the project's own system.`,
    "",
    `Repository: ${options.projectDirectory}`,
    `Read the design rules in context: ${options.designFile}.`,
    "Preserve unrelated user edits. Leave all edits uncommitted. Never stage, commit, push, open a PR, reset, stash, or clean.",
    "Change application source only. Do not change Idiom configuration, flows, decisions, rules, design documents, reports, or evidence.",
    "Use only these values. Do not introduce a colour, size, weight or spacing value that is not listed.",
    "Change the token or shared style that sets each value where one exists, so every listed occurrence moves together.",
    "",
    "## Changes",
    "",
    ...plan.changes.map((change) => `${changeSection(change, system)}\n`),
    ...(plan.exhausted.length === 0
      ? []
      : [
          "## Already at the end of your system",
          "",
          ...plan.exhausted.map(({ reason }) => `- ${reason}`),
          "",
        ]),
    "## Verify",
    "",
    "After editing, run:",
    "",
    "```sh",
    `idiom verify ${plan.flow} --spec ${options.planPath}`,
    "```",
    "",
    "Verify recaptures the flow and passes only when the direction moved, no value outside your system appeared and nothing regressed.",
    "",
    steerBlock(plan),
    "",
  ].join("\n");
}
