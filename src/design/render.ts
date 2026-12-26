/**
 * Did a design reference render? Its capture records every console message
 * and uncaught error; a script or stylesheet that failed to load, or an
 * uncaught error, means the captured page is not the intended design. So does
 * a declared step that failed: the page never reached the intended view.
 */
import type { ConsoleRecord } from "../capture/types.js";
import type { DesignDescriptor, LoadedDesign } from "./types.js";

/**
 * The type of the record a failed design step leaves. Not a Playwright console
 * message type, so a page cannot write one.
 */
export const DESIGN_STEP_RECORD = "design-step";

export type DesignRenderProblem = {
  kind: "script" | "stylesheet" | "pageerror" | "step";
  /** e.g. `script 404 ./support.js` or `uncaught error: boot is not defined`. */
  cause: string;
  /** The console record's text; `allowConsole` matches it, the cause or `url`. */
  text: string;
  url?: string | undefined;
};

const CAUSE_LIMIT = 160;

/** The design server listens on a random port, which must never reach a finding. */
const withoutLoopback = (text: string) =>
  text.replace(/\bhttp:\/\/127\.0\.0\.1:\d+(?=\/)/g, ".");

function firstLine(text: string): string {
  const line = text.split(/\r?\n/)[0]?.trim() ?? "";
  return line.length > CAUSE_LIMIT ? `${line.slice(0, CAUSE_LIMIT)}…` : line;
}

/** A failed script or stylesheet request behind a console record, else undefined. */
function failedResource(
  record: ConsoleRecord,
):
  | { kind: "script" | "stylesheet"; url: string; status?: number | undefined }
  | undefined {
  if (record.type !== "error") return undefined;
  const { request } = record;
  if (request !== undefined) {
    const kind = request.resourceType;
    if (kind !== "script" && kind !== "stylesheet") return undefined;
    const { status } = request;
    if (status !== undefined && status >= 200 && status < 300) return undefined;
    return { kind, url: request.url ?? record.location?.url ?? "", status };
  }
  // Without request provenance, only the URL's extension names the type.
  const url = record.location?.url ?? "";
  if (!record.text.startsWith("Failed to load resource")) return undefined;
  const extension = /\.(m?js|cjs|css)(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase();
  if (extension === undefined) return undefined;
  const status = /status of (\d+)/.exec(record.text)?.[1];
  return {
    kind: extension === "css" ? "stylesheet" : "script",
    url,
    ...(status === undefined ? {} : { status: Number(status) }),
  };
}

/** Why a captured reference did not render, in console order, once per cause. */
export function designRenderProblems(
  records: readonly ConsoleRecord[],
  kind: NonNullable<DesignDescriptor["resolved"]>["kind"] | undefined,
): DesignRenderProblem[] {
  // Idiom serves these itself, so a loopback URL is a path beside the board.
  const shown = (text: string) =>
    kind === "file" || kind === "inline" ? withoutLoopback(text) : text;
  const problems = new Map<string, DesignRenderProblem>();
  const add = (problem: DesignRenderProblem) => {
    if (!problems.has(problem.cause)) problems.set(problem.cause, problem);
  };
  for (const record of records) {
    if (record.type === DESIGN_STEP_RECORD) {
      add({
        kind: "step",
        cause: firstLine(shown(record.text)),
        text: record.text,
      });
      continue;
    }
    if (record.type === "pageerror") {
      add({
        kind: "pageerror",
        cause: `uncaught error: ${firstLine(shown(record.text)) || "unknown error"}`,
        text: record.text,
      });
      continue;
    }
    const failed = failedResource(record);
    if (failed === undefined) continue;
    const target = shown(failed.url);
    const network = /net::[A-Z_]+/.exec(record.text)?.[0];
    add({
      kind: failed.kind,
      cause:
        failed.status === undefined
          ? `${failed.kind} failed ${target}${network === undefined ? "" : ` (${network})`}`
          : `${failed.kind} ${failed.status} ${target}`,
      text: record.text,
      url: failed.url,
    });
  }
  return [...problems.values()];
}

/**
 * The first problem `checks.designDrift.allowConsole` does not exempt. A
 * failed step leads and is never exempted: it is not a console error.
 */
export function unexemptedRenderProblem(
  design: Pick<LoadedDesign, "renderProblems">,
  allowConsole: readonly string[] | undefined,
): DesignRenderProblem | undefined {
  const problems = design.renderProblems;
  const step = problems?.find((problem) => problem.kind === "step");
  if (step !== undefined) return step;
  return problems?.find(
    (problem) =>
      !(allowConsole ?? []).some((allowed) =>
        [problem.text, problem.cause, problem.url].some((value) =>
          value?.includes(allowed),
        ),
      ),
  );
}
