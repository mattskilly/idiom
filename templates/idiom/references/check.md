# Idiom: check

Read for `check <flow>`, Playwright tests and for presenting and repairing check findings.

## Check mode

When `$ARGUMENTS` is `check <flow>`, run `idiom check <flow>`; present findings
in its order: severity first, then prominence (salience × prominence) within a tier, with each `Evidence:` image. For authorized repairs:
Fix the top three findings in rank order (function before appearance), re-run, and stop after three rounds, reporting what remains.
One round is one repair batch followed by one check; the initial check is not a repair round. Stop earlier when nothing remains. Repair only within the caller's authorization; remaining blocking findings still withhold completion and do not permit suppressions. Never decide, suppress or reword findings; ask the human.

In a build loop use `idiom check --gate`: it checks only what the change affects, within a time budget, and skips at once when nothing UI changed. Run the full `idiom check <flow>` on a schedule. If Idiom is slow, use `--gate` or report the `Timing:` line; don't disable it.

## Drive with Playwright, judge with Idiom

When the project uses the experimental `@mattskilly/idiom/playwright` entry point, drive its existing Playwright tests to each screen you changed, wait for the intended visible state, then judge that live page:

```ts
import { test, expect } from "@mattskilly/idiom/playwright";

test("home", async ({ page }) => {
  await page.goto("/home");
  await expect(page.getByText("Welcome back", { exact: true })).toBeVisible();
  await expect(page).toPassIdiom({ state: "home" });
});
```

Use the project's navigation/authentication setup and a fixed viewport. Give distinct screens stable state names. Inspect the recorded findings and crops, repair within the caller's authorization, and rerun the same test. Do not replace recorded Idiom checks with an agent's visual opinion of screenshots. Live `probe: true` is unsupported; keep Playwright assertions for behavior and interaction coverage.

A failed live run can enter repair planning through `idiom fix --from <run>`; verification of a live page is rerunning its Playwright test. Do not use flow-based `idiom verify` as proof of that live page. Keep the human's judgment and explicit reason for design decisions. Never update baselines, add masks or change thresholds just to pass. The existing honest-exit and decision requirements still apply.
