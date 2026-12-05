import type { Browser, Page } from "playwright";
import { deterministicContextOptions } from "../capture/browser.js";
import { runAction } from "../capture/web-steps.js";
import type { WebStep } from "../schemas/flow.js";
import type { Project } from "../schemas/project.js";
import { type RecordedState, stepLabel } from "./session.js";

/** How long replay waits for one recorded selector. */
export const REPLAY_STEP_TIMEOUT_MS = 5_000;

export type ReplayIssue = {
  state: string;
  /** 1-based index into the state's own steps; 0 is the state's landmark. */
  stepIndex: number;
  step: string;
  selector?: string | undefined;
  error: string;
  suggestion?: string | undefined;
};

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.split("\n")[0] ?? message).trim();
}

async function suggest(
  page: Page,
  alternates: readonly string[],
): Promise<string | undefined> {
  for (const alternate of alternates) {
    const matches = await page
      .locator(alternate)
      .count()
      .catch(() => 0);
    if (matches === 1) return alternate;
  }
  return undefined;
}

/**
 * Replays each recorded state once, headless, in a fresh context: its
 * ancestors' steps, then its own. Reports the first step per state whose
 * selector did not resolve, with an alternate that resolves right then.
 */
export async function replayRecording(options: {
  browser: Browser;
  project: Project;
  origin: string;
  states: RecordedState[];
  alternates: Map<string, string[][]>;
  secrets: Map<string, string>;
  /** Absolute; the same file the recording context used. */
  storageState?: string | undefined;
}): Promise<ReplayIssue[]> {
  const viewport = options.project.viewports[0];
  if (viewport === undefined)
    throw new Error("Replay requires at least one project viewport");
  const byId = new Map(options.states.map((state) => [state.id, state]));
  const failed = new Set<string>();
  const issues: ReplayIssue[] = [];
  const environment = {
    ...process.env,
    ...Object.fromEntries(options.secrets),
  };
  for (const state of options.states) {
    const chain: RecordedState[] = [];
    for (
      let current: RecordedState | undefined = state;
      current !== undefined;
      current = current.from === undefined ? undefined : byId.get(current.from)
    )
      chain.unshift(current);
    // A state built on a failing one reports nothing new.
    if (chain.some((entry) => failed.has(entry.id))) continue;
    const root = chain[0]?.url ?? "/";
    const context = await options.browser.newContext({
      ...deterministicContextOptions(options.project, viewport),
      ...(options.storageState === undefined
        ? {}
        : { storageState: options.storageState }),
    });
    try {
      const page = await context.newPage();
      await page.goto(new URL(root, options.origin).href, {
        timeout: 30_000,
      });
      let issue: ReplayIssue | undefined;
      for (const entry of chain) {
        const own = entry === state;
        for (const [index, step] of entry.steps.entries()) {
          try {
            await runStep(page, step, environment);
          } catch (error) {
            const alternates = options.alternates.get(entry.id)?.[index] ?? [];
            issue = {
              state: entry.id,
              stepIndex: index + 1,
              step: stepLabel(step),
              ...("selector" in step ? { selector: step.selector } : {}),
              error: firstLine(error),
              suggestion: await suggest(page, alternates),
            };
            break;
          }
        }
        if (issue !== undefined) break;
        if (!own) continue;
        for (const landmark of entry.expect.selectorPresent ?? []) {
          try {
            await page
              .locator(landmark)
              .first()
              .waitFor({ state: "attached", timeout: REPLAY_STEP_TIMEOUT_MS });
          } catch (error) {
            issue = {
              state: entry.id,
              stepIndex: 0,
              step: `landmark ${landmark}`,
              selector: landmark,
              error: firstLine(error),
              suggestion: "pick another landmark",
            };
          }
        }
      }
      if (issue !== undefined) {
        failed.add(state.id);
        issues.push(issue);
      }
    } finally {
      await context.close().catch(() => undefined);
    }
  }
  return issues;
}

async function runStep(
  page: Page,
  step: WebStep,
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  // Fail fast on a selector that never appears; runAction's own wait is longer.
  if ("selector" in step && step.action !== "waitFor")
    await page
      .locator(step.selector)
      .first()
      .waitFor({ state: "attached", timeout: REPLAY_STEP_TIMEOUT_MS });
  await runAction(page, step, REPLAY_STEP_TIMEOUT_MS, environment);
}
