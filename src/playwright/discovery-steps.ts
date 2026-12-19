import type { TestStep } from "@playwright/test/reporter";

/**
 * Page API calls that leave no state a plain visit lacks: navigation,
 * waits, reads, screenshots and browser lifecycle. Anything else a test
 * did before a checkpoint (a click, a fill, a cookie, an evaluation that
 * may mutate the page) means the checkpoint
 * is reached only through the test.
 */
const PASSIVE =
  /^(?:Navigate to|Go back|Go forward|Reload|Wait for|Set viewport size|Take screenshot|Screenshot|Get |Query|Is |Count|Text content|Inner (?:text|HTML)|Bounding box|Close|Create|Launch|Expect|Attach|Set default)/i;

export function isActingStep(step: Pick<TestStep, "category" | "title">) {
  return step.category === "pw:api" && !PASSIVE.test(step.title);
}

/**
 * The run's checkpoint steps in the order their workers fired them (a
 * `test.step` at its end, an expect at its call), each with whether the test
 * acted on the page before it.
 */
export function checkpointNeedsActions(
  steps: readonly TestStep[],
  isCheckpoint: (step: TestStep) => boolean,
): Array<{ step: TestStep; acted: boolean }> {
  const out: Array<{ step: TestStep; acted: boolean }> = [];
  let acted = false;
  const walk = (list: readonly TestStep[]) => {
    for (const step of list) {
      if (isCheckpoint(step)) {
        if (step.category === "test.step") walk(step.steps);
        out.push({ step, acted });
        continue;
      }
      if (isActingStep(step)) acted = true;
      // Assertions such as expect(callback).toPass() are containers too:
      // their callback can act on the page and emit its own checkpoints.
      walk(step.steps);
    }
  };
  walk(steps);
  return out;
}
