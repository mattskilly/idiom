// Types for `@mattskilly/idiom/playwright/reporter` (dist/playwright-reporter.js).
// The reporter `idiom init --from-playwright` and `idiom check` attach to a
// `playwright test` run they start; it is quiet apart from a one-line summary.
import type { Reporter } from "@playwright/test/reporter";

declare class IdiomReporter implements Reporter {}
export default IdiomReporter;
