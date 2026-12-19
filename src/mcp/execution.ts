import type {
  CallToolResult,
  ServerContext,
} from "@modelcontextprotocol/server";
import { withBrowserInstallNotices } from "../capture/launch.js";
import type { CaptureDependencies } from "../capture/run.js";
import { SCREENSHOT_ALLOWANCE_DESCRIPTION } from "../capture/screenshot.js";
import { RunFailure } from "../errors.js";
import { QuickCaptureFailed } from "../quick/failures.js";

export function toolError(error: unknown): CallToolResult {
  if (error instanceof RunFailure)
    return {
      isError: true,
      content: [{ type: "text", text: `${error.message}\n${error.hint}` }],
      structuredContent: { failure: error.failureJson() },
    };
  // Carries its own advice, picked where the failure stage is known.
  if (error instanceof QuickCaptureFailed)
    return { isError: true, content: [{ type: "text", text: error.message }] };
  const diagnostic = error instanceof Error ? error.message : String(error);
  const recovery =
    /executable doesn't exist|playwright install|browser.*not.*found/i.test(
      diagnostic,
    )
      ? "Install Chromium with npx playwright install chromium, then retry."
      : /\bTimeout \d+ms exceeded\b|screenshot out of time|\btimed?[- ]out\b/i.test(
            diagnostic,
          )
        ? `The page took longer than its time allowance. ${SCREENSHOT_ALLOWANCE_DESCRIPTION} Retry when the network and host are less busy, or review fewer viewports; configured flows can set a fixed shared allowance with screenshotTimeoutMs per state.`
        : // Word boundaries: "Report: /Users/…" must not read as a port in use.
          /\bEADDRINUSE\b|\bport\b[^\n]*\b(?:in use|busy|pinned)\b|address already in use/i.test(
              diagnostic,
            )
          ? "Free the configured port or correct .idiom/project.json server settings, then retry."
          : /no \.idiom\/project.json/i.test(diagnostic)
            ? "Call idiom_init (or run idiom init) in the project, or restart idiom mcp --project /absolute/project/path."
            : "Correct the reported input, configuration or evidence problem, then retry this tool. Run idiom validate for configured flows.";
  return {
    isError: true,
    content: [{ type: "text", text: `${diagnostic}\n${recovery}` }],
  };
}

export type Execution = {
  signal: AbortSignal;
  progress(message: string): void;
  capture(base?: CaptureDependencies): CaptureDependencies;
};

/** Serializes writes; discovery and cancellation never wait for the write queue. */
export class ToolExecutionQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private lifetime = new AbortController();

  close() {
    this.lifetime.abort(new Error("MCP session closed"));
    return this.tail.then(() => undefined);
  }

  async run(
    ctx: ServerContext,
    work: (execution: Execution) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    const signal = AbortSignal.any([ctx.mcpReq.signal, this.lifetime.signal]);
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason ?? new Error("Tool cancelled"));
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    let active = false;
    let settled = false;
    let counter = 0;
    let notifications = Promise.resolve();
    // Info lines (the browser self-install): a text block, never a finding.
    const notes: string[] = [];
    const withNotes = (result: CallToolResult): CallToolResult =>
      notes.length === 0
        ? result
        : {
            ...result,
            content: [
              ...result.content,
              { type: "text", text: notes.join("\n") },
            ],
          };
    const progress = (message: string) => {
      const progressToken = ctx.mcpReq._meta?.progressToken;
      if (settled || signal.aborted || progressToken === undefined) return;
      const value = ++counter;
      notifications = notifications
        .then(async () => {
          if (settled || signal.aborted) return;
          await ctx.mcpReq.notify({
            method: "notifications/progress",
            params: { progressToken, progress: value, message },
          });
        })
        .catch(() => undefined);
    };
    try {
      await Promise.race([previous, cancelled]);
      signal.throwIfAborted();
      active = true;
      progress("Starting tool");
      const result = await withBrowserInstallNotices(
        (line) => {
          notes.push(line);
          progress(line);
        },
        () =>
          work({
            signal,
            progress,
            capture: (base = {}) => ({
              ...base,
              signal: base.signal
                ? AbortSignal.any([base.signal, signal])
                : signal,
              onActivity: (event) => {
                base.onActivity?.(event);
                progress(
                  `${event.state}/${event.viewport}/${event.colorScheme}: ${event.step}`,
                );
              },
              onNotice: (line) => {
                base.onNotice?.(line);
                notes.push(line);
                progress(line);
              },
              onProbeProgress: (event) => {
                base.onProbeProgress?.(event);
                progress(
                  `Probe ${event.selector}: ${event.phase} (${event.completed} completed)`,
                );
              },
            }),
          }),
      );
      signal.throwIfAborted();
      progress("Tool complete");
      await notifications;
      return withNotes(result);
    } catch (error) {
      return withNotes(toolError(error));
    } finally {
      settled = true;
      signal.removeEventListener("abort", abort);
      // A cancelled queued call cannot release the successor ahead of active work.
      if (active) release();
      else void previous.finally(release);
    }
  }
}
