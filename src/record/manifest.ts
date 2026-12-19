import { join } from "node:path";
import { selectColorSchemes } from "../capture/resolve.js";
import { IdiomError } from "../errors.js";
import { SAFE_ID, SAFE_ID_RULE } from "../flows/state-ids.js";
import { fileDiff } from "../learn/diff.js";
import { flowSchema } from "../schemas/flow.js";
import {
  actionableIssues,
  checkFlowAgainstProject,
  fieldPath,
  type ProjectContext,
} from "../validation.js";
import type { RecordedState } from "./session.js";

export type RecordedFlowProposal = {
  /** Absolute path of `.idiom/flows/<flow>.json`. */
  file: string;
  /** Project-relative, for display. */
  displayPath: string;
  before?: string | undefined;
  after: string;
  diff: string;
  validation: { ok: true; message: string } | { ok: false; message: string };
};

function humanize(id: string): string {
  const words = id.replace(/[-_.]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function secretIntent(name: string): string {
  return `Set ${name} in the environment before capture.`;
}

/**
 * The flow file a recording would write: a new web flow, or the existing
 * flow with the states appended. Validated in memory with the checks
 * `idiom validate` runs; nothing is written.
 */
export function proposeRecordedFlow(options: {
  context: ProjectContext;
  flowId: string;
  surface?: string | undefined;
  existing?: { text: string } | undefined;
  states: RecordedState[];
  secrets: string[];
}): RecordedFlowProposal {
  const { context, flowId } = options;
  const { project } = context;
  const displayPath = `.idiom/flows/${flowId}.json`;
  const file = join(
    context.projectDirectory,
    ".idiom",
    "flows",
    `${flowId}.json`,
  );
  let raw: Record<string, unknown>;
  if (options.existing === undefined) {
    const surfaces = project.surfaces.map((surface) => surface.id);
    const selected =
      options.surface ?? (surfaces.length === 1 ? surfaces[0] : undefined);
    if (surfaces.length > 1 && selected === undefined)
      throw new IdiomError(
        `Recording a new flow requires --surface <id>; choose from: ${surfaces.join(", ")}`,
      );
    raw = {
      id: flowId,
      title: humanize(flowId),
      intent: [
        "Recorded with idiom record.",
        ...options.secrets.map(secretIntent),
      ],
      target: { kind: "web" },
      setup: [],
      ...(selected === undefined ? {} : { surface: selected }),
      viewports: project.viewports.map((viewport) => viewport.name),
      colorSchemes: project.colorSchemes,
      states: options.states,
    };
  } else {
    raw = JSON.parse(options.existing.text) as Record<string, unknown>;
    const target = raw.target as { kind?: unknown } | undefined;
    if (target?.kind !== "web")
      throw new IdiomError(
        `${displayPath}: idiom record supports web flows; this flow targets ${String(target?.kind)}`,
      );
    const intent = Array.isArray(raw.intent)
      ? [...(raw.intent as unknown[])]
      : [];
    for (const name of options.secrets)
      if (!intent.includes(secretIntent(name))) intent.push(secretIntent(name));
    raw.intent = intent;
    raw.states = [
      ...(Array.isArray(raw.states) ? (raw.states as unknown[]) : []),
      ...options.states,
    ];
  }
  const after = `${JSON.stringify(raw, null, 2)}\n`;
  const before = options.existing?.text;
  return {
    file,
    displayPath,
    before,
    after,
    diff: fileDiff(displayPath, before, after),
    validation: validateProposal(context, file, displayPath, raw),
  };
}

export function validateProposal(
  context: ProjectContext,
  file: string,
  displayPath: string,
  raw: Record<string, unknown>,
): RecordedFlowProposal["validation"] {
  const parsed = flowSchema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      message: actionableIssues(parsed.error.issues)
        .map(
          (issue) =>
            `${displayPath}: ${fieldPath(issue.path)}: ${issue.message}`,
        )
        .join("\n"),
    };
  const flow = parsed.data;
  if (!SAFE_ID.test(flow.id))
    return { ok: false, message: `${displayPath}: id: ${SAFE_ID_RULE}` };
  for (const [index, state] of flow.states.entries())
    if (!SAFE_ID.test(state.id))
      return {
        ok: false,
        message: `${displayPath}: states[${index}].id: ${SAFE_ID_RULE}`,
      };
  try {
    checkFlowAgainstProject(context, file, flow);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  return {
    ok: true,
    message: `Validated ${flow.id} (color schemes: ${selectColorSchemes(context.project, flow).join(", ")})`,
  };
}
