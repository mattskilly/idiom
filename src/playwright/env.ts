// The environment variables that switch `@mattskilly/idiom/playwright` and its
// reporter into Idiom's instrumented modes (./instrument.ts).
export const DISCOVER_ENV = "IDIOM_PLAYWRIGHT_DISCOVER";
export const CAPTURE_ENV = "IDIOM_PLAYWRIGHT_CAPTURE";
export const LIST_ENV = "IDIOM_PLAYWRIGHT_LIST";
export const CHECKPOINT_ATTACHMENT = "idiom-checkpoint";
/** Set in the child the runner spawns at exit: the session file to finalize. */
export const FINALIZE_ENV = "IDIOM_PLAYWRIGHT_FINALIZE";
/**
 * Extra time a batched capture run gives each member after the first: the
 * worker extends the test's timeout and the CLI its run timeout by this much.
 */
export const BATCH_MEMBER_ALLOWANCE_MS = 60_000;
/**
 * Set by the runner process to its marker's token. Playwright forks workers
 * with the runner's environment, so a worker inherits it and can tell its own
 * runner's marker from a dead process's leftover under a reused pid.
 */
export const RUNNER_TOKEN_ENV = "IDIOM_PLAYWRIGHT_RUNNER";
/**
 * Set in the child the runner spawns at start when it finds orphaned runs:
 * the directory whose project to recover (./recover.ts).
 */
export const RECOVER_ENV = "IDIOM_PLAYWRIGHT_RECOVER";
