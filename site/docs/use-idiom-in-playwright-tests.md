---
title: Use Idiom in Playwright tests
description: Drive your app with Playwright and judge the screens you reach with Idiom. Add one assertion, inspect findings, update live baselines deliberately and keep reports in CI.
---

# Use Idiom in Playwright tests

Playwright drives the browser that Idiom runs on. If your tests already sign in and reach the screens you changed, add an Idiom assertion there: Playwright owns navigation, authentication and the current viewport; Idiom judges the page already reached using your project's checks, decisions, rulings and design context.

**Experimental.** The `@mattskilly/idiom/playwright` entry point ships in 0.27.1 and later. Its options may still change before they are marked stable.

## Install

Use Node 22.12 or later. Install Idiom locally alongside your own `@playwright/test` (1.62 or later), then install Chromium through that runner and initialize the Idiom project:

```sh
npm install --save-dev @mattskilly/idiom @playwright/test
npx playwright install chromium
npx idiom init --yes
```

No flow manifest is needed for live pages. Keep your project's `.idiom/project.json` and design context in version control.

## Reach a screen and judge it

Start your app as usual; Idiom does not start it. This example uses an app where `/home` redirects signed-out visitors to a form with an **Email** field and **Sign in** button. Signing in returns to `/home` with **Welcome back** visible. Adapt those routes and locators to your app.

Create `playwright.config.mjs`:

```js title="playwright.config.mjs"
export default {
  testDir: "tests",
  timeout: 120_000,
  use: {
    baseURL: process.env.APP_URL ?? "http://localhost:3000",
    browserName: "chromium",
    viewport: { width: 1280, height: 720 },
  },
};
```

Create `tests/home.spec.ts`. Import both `test` and the extended `expect` from Idiom so the matcher calls share a run and publish its report:

```ts title="tests/home.spec.ts"
import { test, expect } from "@mattskilly/idiom/playwright";

test("signed-in home", async ({ page }) => {
  await page.goto("/home");
  await page.getByLabel("Email").fill("reader@example.com");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/home");
  await expect(page.getByText("Welcome back", { exact: true })).toBeVisible();
  await expect(page).toPassIdiom({ state: "home" });
});
```

With your app running on port 3000:

```sh
npx playwright test tests/home.spec.ts
```

For a different address, use `APP_URL`:

```sh
APP_URL=http://localhost:3100 npx playwright test tests/home.spec.ts
```

Use stable, distinct state names for each screen, such as `home`, `settings` or `home-menu-open`. Set a fixed viewport in Playwright; `viewport: null` is unsupported. Without a baseline, findings at `major` or above fail by default. A missing baseline never silently accepts findings. Failures name each new finding's rule and element, measurement, suggested fix and crop path.

## Inspect and update baselines deliberately

Read the findings and inspect the evidence before accepting the current page as a baseline. Either command records the observed findings for the state and colour schemes checked:

```sh
IDIOM_UPDATE=1 npx playwright test tests/home.spec.ts
npx playwright test tests/home.spec.ts --update-snapshots
```

An update accepts current findings as pre-existing; it does not repair them. Normal reruns gate new findings. Commit `.idiom/baselines/live/<state>.json` under the default baseline directory so CI uses the same baseline. These are live-state baselines; the flow command `idiom baseline record` is not used here.

Baselines are per state and colour scheme, **not per viewport**. Use distinct names such as `home-phone` and `home-desktop` if those views need independent baselines. Bare `--update-snapshots`, `all` and `changed` update Idiom baselines; `missing` and `none` do not. See the [matcher reference](/docs/commands#playwright-tests) for options and defaults, and Playwright's [CLI reference](https://playwright.dev/docs/test-cli) for snapshot modes.

## Turn your tests into flows

The matcher judges a page while your test runs. To have `idiom check`, nightly runs and build gates cover the same screens, let your tests propose flows. This runs your tests once and proposes a flow for each test file, with a state at every step, screenshot and `toPassIdiom` checkpoint they reach. It prints the proposal and writes only when you confirm or pass `--yes`:

```sh
npx idiom init --from-playwright
```

See the [command reference](/docs/commands#propose-flows-from-your-playwright-tests) for what it records and how reruns update flows.

## Run in CI

Use the same locked dependencies, app setup and fixed viewport as locally. Following Playwright's [CI setup](https://playwright.dev/docs/ci-intro), install dependencies and the runner's browser:

```sh
npm ci
npx playwright install --with-deps chromium
```

Start your app and wait for it to be ready using your existing CI steps, or configure Playwright's `webServer`. Then run against that address:

```sh
APP_URL=http://localhost:3000 npx playwright test
```

Retain `.idiom/reports/` alongside your existing Playwright artifacts on failure, for example in your CI artifact upload step. The browser belongs to your Playwright runner here: install it before the test. Keep baseline updates and interactive ratings out of CI.

## Reports, decisions and person ratings

One `playwright test` invocation groups matcher calls across workers into one finalized run in `.idiom/reports/<runId>-live...`. Its run ID (including the `-live` suffix) and report path are printed once, after the last test (when the HTML reporter serves its report after a failure, once you stop it with Ctrl+C); the line, the run's `live-run.json` and a coverage line at the top of the report also name any state a stopped worker left unfinished. If the `playwright test` process itself is force-killed, its run is finished and announced (`Idiom recovered run <runId>`) the next time tests start, or when you run `idiom doctor` or `idiom report`. A run left by tests in a container or on another host that shares the project directory is never finished while it may still be running: Idiom waits until it has shown no activity for 6 hours. Use that printed ID:

```sh
npx idiom report <runId>
npx idiom decide --pending
```

Read the [report](/docs/commands#report), then use the resulting finding ID to record the person's decision and reason. For example, choose the appropriate action for each finding:

```sh
npx idiom decide --finding <findingId> --accept --reason "The low contrast makes this label hard to read"
npx idiom decide --finding <findingId> --reject --scope instance --reason "This disabled control intentionally uses the muted style"
```

Accepting marks a real issue for repair. Rejecting records why the finding should not apply. [Decisions](/docs/commands#decide) persist in `.idiom/decisions.jsonl` and affect later judgments; commit the log immediately after recording them. Repair an accepted issue and rerun the same Playwright test to judge the reached page again.

A person can separately rate whether Idiom was right:

```sh
npx idiom rate <runId>
```

[`idiom rate`](/docs/commands#rate) records real/wrong/unsure ratings in `.idiom/ratings.jsonl`. Ratings measure precision separately from gate decisions; commit that log too. Rating requires a terminal and refuses CI and agent sessions.

## Live-page limits

Call `toPassIdiom` at each screen you changed, after waiting for its intended visible state. `probe: true` is unsupported on a live page: screenshots alone do not prove interaction coverage. Keep your Playwright behavior assertions and navigation tests. The [matcher reference](/docs/commands#playwright-tests) lists all supported options. Playwright's [custom matcher guide](https://playwright.dev/docs/test-assertions#add-custom-matchers-using-expectextend) explains why tests import an extended `expect`.
