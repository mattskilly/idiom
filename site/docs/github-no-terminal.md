---
title: Use Idiom from GitHub, no terminal
description: Add one workflow file in GitHub's web editor to get a design review of your preview deployment, a server started by the Action, or your production site.
---

# Use Idiom from GitHub, no terminal

Open your repository on GitHub, choose **Add file → Create new file**, and name it `.github/workflows/idiom.yml`. Paste the workflow below and commit it. Your project does not need an Idiom configuration or baseline.

When a preview deployment succeeds, Idiom opens the page in a browser, runs measured checks and a safe interaction probe, and posts its top findings on the matching pull request. Read the severity, rule, and explanation in that comment. Choose **Download evidence**, unzip the artifact, and open `quick/report.html` for screenshots and coverage.

The review is advisory by default: findings and ordinary review errors do not fail the job. Errors and gaps stay visible. An explicit `fail-on: major` makes major and blocker findings fail the job; `never` ignores findings but still fails on execution errors.

## Preview deployment

Your deployment integration must emit a successful `deployment_status` with an `environment_url` that the Actions runner can reach. A login screen or inaccessible preview cannot be reviewed as your app. The deployed SHA must still be the current head of one open PR for a comment to appear; otherwise, read the workflow's job summary and artifact.

```yaml
name: Idiom preview review
on: deployment_status
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: idiom-preview-${{ github.event.deployment.sha }}
  cancel-in-progress: true
jobs:
  review:
    if: github.event.deployment_status.state == 'success'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          ref: ${{ github.event.deployment.sha }}
          persist-credentials: false
      - uses: mattskilly/idiom@main
        with:
          url: ${{ github.event.deployment_status.environment_url }}
```

[Copy the complete workflow on GitHub](https://github.com/mattskilly/idiom/blob/main/docs/examples/idiom-github.yml). The example uses the moving `@main` Action; pin a published revision containing the quick-review inputs for stable use. `version` selects the published npm CLI (default `latest`), which must include `quick`.

If your workflow deploys the preview itself, pass an earlier step's URL output in the **same job**. Replace the marked deployment command with your integration, which must write `url` to `$GITHUB_OUTPUT`:

```yaml
name: Deploy and review
on: pull_request
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: idiom-${{ github.event.pull_request.number }}
  cancel-in-progress: true
jobs:
  preview:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          persist-credentials: false
      - id: deploy
        # EDIT: use your deployment integration; it must provide a url output.
        run: ./scripts/deploy-preview.sh
      - uses: mattskilly/idiom@main
        with:
          url: ${{ steps.deploy.outputs.url }}
```

## Start a static or dev server

Use this variant when the app can run on the Actions runner. Edit the install command, app command and port together. This example assumes an npm app whose `dev` script accepts `--host` and `--port`. For a static site, use your project's static server command instead.

```yaml
name: Idiom app review
on: pull_request
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: idiom-${{ github.event.pull_request.number }}
  cancel-in-progress: true
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          persist-credentials: false
      - uses: mattskilly/idiom@main
        with:
          setup-command: npm ci # EDIT for your package manager
          start-command: npm run dev -- --host 127.0.0.1 --port 4173 # EDIT
          ready-url: http://127.0.0.1:4173/ # EDIT port and page path
```

Setup runs once at the checked-out revision's repository root. The start command runs in `project` (default `.`); use `project: apps/web` for a nested app. `ready-url` is both the readiness endpoint and the page reviewed. Idiom waits up to 60 seconds, refuses an already serving endpoint, and stops the server it started after the review. Do not set `url` with `start-command` or `ready-url`. URL mode skips app setup and start.

## Scheduled run against production

This runs daily on the default branch, with a job summary and artifact rather than a PR comment. Replace the URL with your public production page:

```yaml
name: Idiom production review
on:
  schedule:
    - cron: "17 3 * * *"
permissions:
  contents: read
concurrency:
  group: idiom-production
  cancel-in-progress: true
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: mattskilly/idiom@main
        with:
          url: https://example.com/ # EDIT: your production page
```

## What the review covers

Quick review checks one page at desktop and mobile widths. Its interaction probe is bounded and skips unsafe actions. The report lists incomplete captures, probe limits and report-only findings. It runs deterministic checks without a model key, creates no `.idiom` directory, and never commits to your repository. It uses your Actions minutes; no Idiom-hosted service is involved.

Artifacts require GitHub login and expire after 14 days, subject to repository policy. Fork PRs may have a read-only token: the comment can be unavailable while the job summary, artifact and gate remain usable. Never use a privileged `pull_request_target` workflow to run untrusted app code.

## Keep intentional design changes from coming back

When you want checks across declared states and regressions measured against a baseline, follow [Getting started](/docs/getting-started): run `npx @mattskilly/idiom init`, declare flows, then record and commit a baseline. Once `.idiom` exists in the selected project, the Action uses the existing regression guard, with `major` as its default threshold and full Git history required. Quick inputs do not override an initialized project.

See the [Action reference](/docs/configuration#github-action) for every input, output and threshold rule.
