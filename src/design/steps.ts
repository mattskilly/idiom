/** Drive a design page to the view a state shows, before it is observed. */
import type { Page } from "playwright";
import type { ConsoleRecord } from "../capture/types.js";
import { runAction } from "../capture/web-steps.js";
import type { WebStep } from "../schemas/web-step.js";
import { DESIGN_STEP_RECORD } from "./render.js";

function designStepLabel(index: number, step: WebStep): string {
  const selector = "selector" in step ? step.selector : "";
  // Causes are cut to one short line; a long selector must not hide the reason.
  const target =
    selector.length > 80
      ? ` ${selector.slice(0, 80)}…`
      : selector && ` ${selector}`;
  return `step ${index + 1} (${step.action}${target})`;
}

/**
 * Run the steps in order. The first failure stops them and is returned as a
 * console record, which marks the captured reference as not rendered.
 */
export async function runDesignSteps(
  page: Page,
  steps: readonly WebStep[],
  options: {
    timeout: number;
    signal?: AbortSignal | undefined;
    onActivity?: ((activity: string) => void) | undefined;
  },
): Promise<ConsoleRecord | undefined> {
  for (const [index, step] of steps.entries()) {
    options.signal?.throwIfAborted();
    options.onActivity?.(`design step ${index + 1} ${step.action}`);
    try {
      await runAction(page, step, options.timeout);
    } catch (error) {
      options.signal?.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      return {
        type: DESIGN_STEP_RECORD,
        text: `${designStepLabel(index, step)} failed: ${message.split(/\r?\n/)[0]}`,
      };
    }
  }
  return undefined;
}
