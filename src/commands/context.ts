import {
  BRIEF_BYTE_CEILING,
  BRIEF_MIN_CEILING,
  type ContextDependencies,
  designBrief,
} from "../context/brief.js";
import { flowForFile } from "../context/file-flow.js";
import { IdiomError } from "../errors.js";

export type { ContextDependencies };

/**
 * Read-only projection of committed guidance and recorded judgment into one
 * bounded Markdown brief, ending with the Idiom design floor. It writes
 * nothing, reads no credential, makes no network call, and runs no child
 * process other than local Git queries (the topology query reused from verify
 * and, with `file`, the repository root) — whose failure degrades rather than
 * fails.
 */
export async function contextCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  flow?: string | undefined;
  /** A source file; picks the flow it maps to. A named flow wins. */
  file?: string | undefined;
  /** A lower byte ceiling, between 6,000 and 12,000. */
  maxBytes?: number | undefined;
  dependencies?: ContextDependencies | undefined;
}): Promise<string> {
  if (
    options.maxBytes !== undefined &&
    (!Number.isInteger(options.maxBytes) ||
      options.maxBytes < BRIEF_MIN_CEILING ||
      options.maxBytes > BRIEF_BYTE_CEILING)
  )
    throw new IdiomError(
      `--max-bytes must be an integer from ${BRIEF_MIN_CEILING} to ${BRIEF_BYTE_CEILING}`,
    );
  let flow = options.flow;
  let mappedFrom: { path: string; states: string[] } | undefined;
  if (flow === undefined && options.file !== undefined) {
    const mapped = await flowForFile({ ...options, file: options.file });
    flow = mapped.flow;
    if (mapped.flow !== undefined)
      mappedFrom = { path: mapped.path, states: mapped.states };
  }
  return await designBrief({
    ...options,
    flow,
    ceiling: options.maxBytes,
    mappedFrom,
  });
}
