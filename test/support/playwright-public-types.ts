// Typechecked by `bun run typecheck`, never run: the published types of
// `@mattskilly/idiom/playwright` accept the matcher's options and refuse
// what the matcher would reject.
import type {
  ToPassIdiomOptions as SourceOptions,
  TO_PASS_IDIOM_OPTIONS,
} from "../../src/playwright/options.js";
import {
  defineConfig,
  expect,
  type ToPassIdiomOptions,
  test,
} from "../../types/playwright.js";

// The published option keys and literal unions match the source contract.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const keys: Same<
  keyof ToPassIdiomOptions,
  (typeof TO_PASS_IDIOM_OPTIONS)[number]
> = true;
const shapes: Same<
  Required<ToPassIdiomOptions>,
  Required<SourceOptions>
> = true;
void keys;
void shapes;
void defineConfig;

test("types", async ({ page }) => {
  await expect(page).toPassIdiom({ state: "home" });
  await expect(page).toPassIdiom({
    state: "home",
    failOn: "minor",
    colorSchemes: ["light", "dark"],
    mask: ["#clock"],
    probe: false,
  });
  await expect(page).not.toPassIdiom({ state: "home" });
  // @ts-expect-error state is required
  await expect(page).toPassIdiom({});
  // @ts-expect-error failOn is a severity
  await expect(page).toPassIdiom({ state: "home", failOn: "nope" });
  await expect(page).toHaveTitle("still Playwright's expect");
});
