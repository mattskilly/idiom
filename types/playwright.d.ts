// Types for `@mattskilly/idiom/playwright` (dist/playwright.js). Hand-written
// so the published types stay small; test/support/playwright-public-types.ts
// typechecks them and keeps the option keys in step with the matcher.
import type {
  Expect,
  ExpectMatcherState,
  MatcherReturnType,
  Page,
  test as baseTest,
} from "@playwright/test";

export * from "@playwright/test";

export type ToPassIdiomOptions = {
  /** Names the judged page: its directory in the run and its baseline. */
  state: string;
  /** The least severe finding that fails the test (default "major"). */
  failOn?: "blocker" | "major" | "minor" | "info" | undefined;
  colorSchemes?: Array<"light" | "dark"> | undefined;
  /** Selectors masked out of screenshots and pixel evidence. */
  mask?: string[] | undefined;
  /** The click probe and focus sweep; not supported on a live page yet. */
  probe?: boolean | undefined;
};

/** Playwright's `test`, plus one Idiom run per `playwright test` invocation. */
export declare const test: typeof baseTest;

/** Playwright's `expect`, plus `await expect(page).toPassIdiom({ state })`. */
export declare const expect: Expect<{
  toPassIdiom(
    this: ExpectMatcherState,
    page: Page,
    options: ToPassIdiomOptions,
  ): Promise<MatcherReturnType>;
}>;

export default test;
