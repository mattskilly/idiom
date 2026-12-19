---
title: Run Idiom in any CI
description: Gate UI changes on GitLab, CircleCI, Bitbucket or any CI with one generated job. It installs Idiom, runs the build gate against the merge base, keeps the report as an artifact and prints a Markdown summary.
---

# Run Idiom in any CI

Idiom needs no GitHub. One command writes a CI job for GitLab, CircleCI or Bitbucket, or a shell script that any CI can run. The job does four things:

1. Installs Idiom and the Chromium build it captures with, both pinned to the version you have installed, and caches them where the provider supports caching.
2. Installs your app's dependencies with the command Idiom detected from your lockfile.
3. Runs the build gate, `idiom check --gate --fail-on major --deferred warn`, against the change's merge base. Only states the change can affect are captured, and changes with no UI are skipped.
4. Keeps `.idiom/reports/` as the job's artifact and prints a short Markdown summary in the job log.

Idiom posts no comments to these providers. The [Idiom GitHub Action](/docs/github-no-terminal) is the GitHub path, with pull request comments.

## Write the job

Run one of these in the repository, after `idiom init` and once `idiom init --validate` prints `ready`:

```sh
idiom init --ci gitlab
idiom init --ci circleci
idiom init --ci bitbucket
idiom init --ci generic
```

Idiom prints the file it would write as a diff and asks before writing. Nothing is written without a yes. `--dry-run` only prints the diff, and `--yes` writes it without a prompt:

```sh
idiom init --ci gitlab --dry-run
idiom init --ci gitlab --yes
```

The job sits between `idiom:wiring:ci-<provider>` marker lines. Rerun the same command after updating Idiom: it replaces only the lines between the markers, which moves both version pins. Commit the file. The gate needs a committed flow under `.idiom/flows/`.

For an Idiom project in a subdirectory of the repository, run the command with `--project <dir>`. The job then runs from the repository root with `--project <dir>`, and the report paths start with that directory. A directory name with spaces or shell characters is quoted in the job, so it runs as written. Each CI file holds one project's job from `idiom init --ci`; for a second project in the same repository, add its job by hand. `idiom doctor` in a project shows the file as wired only when a job runs `idiom check` for that project.

## GitLab

`idiom init --ci gitlab` adds a job named `idiom` to `.gitlab-ci.yml` and changes nothing else in the file. When the file declares `stages` without `test`, the job uses the first stage you declared. A file that starts with a `spec:` header document followed by `---` keeps its header unchanged, and the job joins the pipeline document after it; a trailing `...` stays the last line. When the file can't be edited safely (more YAML documents, invalid YAML such as an alias with no anchor, a file holding only `~` or `null`, or a job named `idiom` that Idiom did not write), Idiom says why, prints the job to add by hand and exits 1.

```yaml gitlab
# idiom:wiring:ci-gitlab:begin
# Idiom design check: gates UI changes against the merge base; the report is this job's artifact.
# Rerun `idiom init --ci gitlab` after updating Idiom to move the version pins (https://idiom.build/docs/run-idiom-in-any-ci).
idiom:
  stage: test
  image: node:24
  variables:
    GIT_DEPTH: "0"
    IDIOM_VERSION: 0.27.1
    IDIOM_PLAYWRIGHT_VERSION: 1.62.1
  cache:
    key: idiom-ci-0.27.1-1.62.1
    paths:
      - .idiom/cache/ci/
  script:
    - |-
      IDIOM_CI_HOME="${IDIOM_CI_HOME:-$PWD/.idiom/cache/ci}"
      export IDIOM_CI_HOME
      if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
        PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$IDIOM_CI_HOME/ms-playwright}"
        PATH="$IDIOM_CI_HOME/node_modules/.bin:$PATH"
        export PLAYWRIGHT_BROWSERS_PATH PATH
      fi
      # Idiom and its browser, pinned; set IDIOM_CI_SKIP_INSTALL=1 on an image that has both.
      if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
        mkdir -p "$IDIOM_CI_HOME"
        printf '*\n' > "$IDIOM_CI_HOME/.gitignore"
        npm install --prefix "$IDIOM_CI_HOME" --no-package-lock --no-audit --no-fund "@mattskilly/idiom@$IDIOM_VERSION"
        deps=""
        if [ "$(uname -s)" = Linux ] && { [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; }; then deps="--with-deps"; fi
        npx --yes "playwright@$IDIOM_PLAYWRIGHT_VERSION" install $deps chromium
      fi
    - npm ci
    - |-
      IDIOM_CI_HOME="${IDIOM_CI_HOME:-$PWD/.idiom/cache/ci}"
      export IDIOM_CI_HOME
      if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
        PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$IDIOM_CI_HOME/ms-playwright}"
        PATH="$IDIOM_CI_HOME/node_modules/.bin:$PATH"
        export PLAYWRIGHT_BROWSERS_PATH PATH
      fi
      # Compare with the change's merge base.
      if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then git fetch --quiet --unshallow || true; fi
      base=""
      if [ -n "${IDIOM_BASE:-}" ]; then
        if ! git cat-file -e "$IDIOM_BASE^{commit}" 2>/dev/null; then echo "idiom-ci: IDIOM_BASE ($IDIOM_BASE) is not a commit in this clone. Fetch it, set IDIOM_BASE to a commit that is in the clone, or unset it to compare with the merge base of the default branch." >&2; exit 2; fi
        base="$IDIOM_BASE"
      fi
      if [ -z "$base" ] && [ -n "${CI_MERGE_REQUEST_DIFF_BASE_SHA:-}" ] && git cat-file -e "$CI_MERGE_REQUEST_DIFF_BASE_SHA^{commit}" 2>/dev/null; then base="$CI_MERGE_REQUEST_DIFF_BASE_SHA"; fi
      if [ -z "$base" ]; then
        base_branch="${CI_DEFAULT_BRANCH:-main}"
        if git remote get-url origin >/dev/null 2>&1; then git fetch --quiet origin "+refs/heads/$base_branch:refs/remotes/origin/$base_branch" || true; fi
        base="$(git merge-base HEAD "origin/$base_branch" 2>/dev/null || git merge-base HEAD "$base_branch" 2>/dev/null || true)"
        if [ -z "$base" ]; then echo "idiom-ci: no merge base with $base_branch; set IDIOM_BASE to the commit to compare with" >&2; exit 2; fi
      fi
      status=0
      idiom check --gate --fail-on major --deferred warn --changed "$base" --summary-md .idiom/reports/summary.md --artifact-url "$CI_JOB_URL/artifacts/file" || status=$?
      if [ -f .idiom/reports/summary.md ]; then cat .idiom/reports/summary.md; fi
      exit "$status"
  artifacts:
    when: always
    expose_as: Idiom design check
    paths:
      - .idiom/reports/
    expire_in: 14 days
# idiom:wiring:ci-gitlab:end
```

- **Base.** In a merge request pipeline the job compares with `CI_MERGE_REQUEST_DIFF_BASE_SHA`. In a branch pipeline it uses the merge base with `CI_DEFAULT_BRANCH`. `GIT_DEPTH: "0"` fetches the history that needs. Set `IDIOM_BASE` to compare with a fixed commit instead; if it is not a commit in the clone, the job stops with exit 2 and a message naming it, without running the check.
- **Report.** `artifacts:expose_as` adds an **Idiom design check** link to the merge request. Evidence links in the summary point at the job's artifact files through `$CI_JOB_URL/artifacts/file`. GitLab shows `expose_as` links for at most 10 jobs per merge request.
- **When it runs.** The job has no `rules`, so it runs in the pipelines your project already has. To run it only in merge request pipelines, add these lines to the job:

  ```yaml
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  ```

## CircleCI

`idiom init --ci circleci` creates `.circleci/config.yml` with an `idiom` job and an `idiom` workflow. CircleCI lists jobs under `workflows:`, so Idiom cannot add its job to a config you already have. In that case it writes nothing, prints the job, and exits 1. Copy the `idiom` job into your `jobs:` and add `- idiom` to a workflow.

```yaml circleci
# idiom:wiring:ci-circleci:begin
# Idiom design check: gates UI changes against the merge base with IDIOM_BASE_BRANCH; the report is stored as artifacts.
# Rerun `idiom init --ci circleci` after updating Idiom to move the version pins (https://idiom.build/docs/run-idiom-in-any-ci).
version: 2.1
jobs:
  idiom:
    docker:
      - image: cimg/node:lts
    environment:
      IDIOM_VERSION: 0.27.1
      IDIOM_PLAYWRIGHT_VERSION: 1.62.1
      IDIOM_BASE_BRANCH: main
    steps:
      - checkout
      - restore_cache:
          keys:
            - idiom-ci-{{ arch }}-0.27.1-1.62.1
      - run:
          name: Install Idiom and its browser
          command: |-
            IDIOM_CI_HOME="${IDIOM_CI_HOME:-$PWD/.idiom/cache/ci}"
            export IDIOM_CI_HOME
            if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
              PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$IDIOM_CI_HOME/ms-playwright}"
              PATH="$IDIOM_CI_HOME/node_modules/.bin:$PATH"
              export PLAYWRIGHT_BROWSERS_PATH PATH
            fi
            # Idiom and its browser, pinned; set IDIOM_CI_SKIP_INSTALL=1 on an image that has both.
            if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
              mkdir -p "$IDIOM_CI_HOME"
              printf '*\n' > "$IDIOM_CI_HOME/.gitignore"
              npm install --prefix "$IDIOM_CI_HOME" --no-package-lock --no-audit --no-fund "@mattskilly/idiom@$IDIOM_VERSION"
              deps=""
              if [ "$(uname -s)" = Linux ] && { [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; }; then deps="--with-deps"; fi
              npx --yes "playwright@$IDIOM_PLAYWRIGHT_VERSION" install $deps chromium
            fi
      - save_cache:
          key: idiom-ci-{{ arch }}-0.27.1-1.62.1
          paths:
            - .idiom/cache/ci
      - run:
          name: Install app dependencies
          command: npm ci
      - run:
          name: Idiom design check
          command: |-
            IDIOM_CI_HOME="${IDIOM_CI_HOME:-$PWD/.idiom/cache/ci}"
            export IDIOM_CI_HOME
            if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
              PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$IDIOM_CI_HOME/ms-playwright}"
              PATH="$IDIOM_CI_HOME/node_modules/.bin:$PATH"
              export PLAYWRIGHT_BROWSERS_PATH PATH
            fi
            # Compare with the change's merge base.
            if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then git fetch --quiet --unshallow || true; fi
            base=""
            if [ -n "${IDIOM_BASE:-}" ]; then
              if ! git cat-file -e "$IDIOM_BASE^{commit}" 2>/dev/null; then echo "idiom-ci: IDIOM_BASE ($IDIOM_BASE) is not a commit in this clone. Fetch it, set IDIOM_BASE to a commit that is in the clone, or unset it to compare with the merge base of the default branch." >&2; exit 2; fi
              base="$IDIOM_BASE"
            fi
            if [ -z "$base" ]; then
              base_branch="${IDIOM_BASE_BRANCH:-main}"
              if git remote get-url origin >/dev/null 2>&1; then git fetch --quiet origin "+refs/heads/$base_branch:refs/remotes/origin/$base_branch" || true; fi
              base="$(git merge-base HEAD "origin/$base_branch" 2>/dev/null || git merge-base HEAD "$base_branch" 2>/dev/null || true)"
              if [ -z "$base" ]; then echo "idiom-ci: no merge base with $base_branch; set IDIOM_BASE to the commit to compare with" >&2; exit 2; fi
            fi
            status=0
            idiom check --gate --fail-on major --deferred warn --changed "$base" --summary-md .idiom/reports/summary.md || status=$?
            if [ -f .idiom/reports/summary.md ]; then cat .idiom/reports/summary.md; fi
            exit "$status"
      - store_artifacts:
          path: .idiom/reports
          destination: idiom-reports
workflows:
  idiom:
    jobs:
      - idiom
# idiom:wiring:ci-circleci:end
```

- **Base.** CircleCI has no merge request base variable for every provider, so the job compares with the merge base of `IDIOM_BASE_BRANCH`, set from your default branch when the file was written. Set `IDIOM_BASE` in the project's environment variables to compare with a fixed commit instead; if it is not a commit in the clone, the job stops with exit 2 and a message naming it, rather than falling back to the merge base.
- **Report.** The reports are stored as artifacts under `idiom-reports/`, and the summary is printed in the **Idiom design check** step.
- **Browser dependencies.** The install step adds Chromium's system packages when it can run as root or with passwordless `sudo`. On an image without either, use an image that has them.

## Bitbucket

`idiom init --ci bitbucket` creates `bitbucket-pipelines.yml` with one pull-request step. As with CircleCI, a file you already have is left alone: Idiom prints the step and exits 1, and you add it under your `pipelines:`.

```yaml bitbucket
# idiom:wiring:ci-bitbucket:begin
# Idiom design check: gates each pull request against its destination branch; the report is kept as the step's artifacts.
# Rerun `idiom init --ci bitbucket` after updating Idiom to move the version pins (https://idiom.build/docs/run-idiom-in-any-ci).
image: node:24
definitions:
  caches:
    idiom: .idiom/cache/ci
pipelines:
  pull-requests:
    "**":
      - step:
          name: Idiom design check
          clone:
            depth: full
          caches:
            - idiom
          script:
            - |-
              IDIOM_VERSION="${IDIOM_VERSION:-0.27.1}"
              IDIOM_PLAYWRIGHT_VERSION="${IDIOM_PLAYWRIGHT_VERSION:-1.62.1}"
              export IDIOM_VERSION IDIOM_PLAYWRIGHT_VERSION
            - |-
              IDIOM_CI_HOME="${IDIOM_CI_HOME:-$PWD/.idiom/cache/ci}"
              export IDIOM_CI_HOME
              if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
                PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$IDIOM_CI_HOME/ms-playwright}"
                PATH="$IDIOM_CI_HOME/node_modules/.bin:$PATH"
                export PLAYWRIGHT_BROWSERS_PATH PATH
              fi
              # Idiom and its browser, pinned; set IDIOM_CI_SKIP_INSTALL=1 on an image that has both.
              if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
                mkdir -p "$IDIOM_CI_HOME"
                printf '*\n' > "$IDIOM_CI_HOME/.gitignore"
                npm install --prefix "$IDIOM_CI_HOME" --no-package-lock --no-audit --no-fund "@mattskilly/idiom@$IDIOM_VERSION"
                deps=""
                if [ "$(uname -s)" = Linux ] && { [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; }; then deps="--with-deps"; fi
                npx --yes "playwright@$IDIOM_PLAYWRIGHT_VERSION" install $deps chromium
              fi
            - npm ci
            - |-
              IDIOM_CI_HOME="${IDIOM_CI_HOME:-$PWD/.idiom/cache/ci}"
              export IDIOM_CI_HOME
              if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
                PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$IDIOM_CI_HOME/ms-playwright}"
                PATH="$IDIOM_CI_HOME/node_modules/.bin:$PATH"
                export PLAYWRIGHT_BROWSERS_PATH PATH
              fi
              # Compare with the change's merge base.
              if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then git fetch --quiet --unshallow || true; fi
              base=""
              if [ -n "${IDIOM_BASE:-}" ]; then
                if ! git cat-file -e "$IDIOM_BASE^{commit}" 2>/dev/null; then echo "idiom-ci: IDIOM_BASE ($IDIOM_BASE) is not a commit in this clone. Fetch it, set IDIOM_BASE to a commit that is in the clone, or unset it to compare with the merge base of the default branch." >&2; exit 2; fi
                base="$IDIOM_BASE"
              fi
              if [ -z "$base" ]; then
                base_branch="${BITBUCKET_PR_DESTINATION_BRANCH:-main}"
                if git remote get-url origin >/dev/null 2>&1; then git fetch --quiet origin "+refs/heads/$base_branch:refs/remotes/origin/$base_branch" || true; fi
                base="$(git merge-base HEAD "origin/$base_branch" 2>/dev/null || git merge-base HEAD "$base_branch" 2>/dev/null || true)"
                if [ -z "$base" ]; then echo "idiom-ci: no merge base with $base_branch; set IDIOM_BASE to the commit to compare with" >&2; exit 2; fi
              fi
              status=0
              idiom check --gate --fail-on major --deferred warn --changed "$base" --summary-md .idiom/reports/summary.md || status=$?
              if [ -f .idiom/reports/summary.md ]; then cat .idiom/reports/summary.md; fi
              exit "$status"
          artifacts:
            - .idiom/reports/**
# idiom:wiring:ci-bitbucket:end
```

- **Base.** Pull-request pipelines compare with the merge base of `BITBUCKET_PR_DESTINATION_BRANCH`. `clone: depth: full` fetches the history that needs.
- **Report.** The step keeps `.idiom/reports/**` as artifacts, also when the step fails. The summary is printed at the end of the step's log.

## Any other CI: the generic script

`idiom init --ci generic` writes `scripts/idiom-ci.sh`, an executable POSIX `sh` script. Call it from any CI job, then upload `.idiom/reports/` as the job's artifact.

```sh generic
#!/bin/sh
# idiom:wiring:ci-generic:begin
# Idiom design check for any CI: installs Idiom and its browser, gates the
# change against its merge base, and prints a Markdown summary.
#   IDIOM_BASE              the commit to compare with (default: merge base with IDIOM_BASE_BRANCH)
#   IDIOM_BASE_BRANCH       the branch to compare with (default: main)
#   IDIOM_CI_SKIP_INSTALL   set when Idiom and its browser are already installed
# Exit codes: 0 pass, 1 blocking findings, 2 operational error, 3 unjudged, 4 decision needed.
# Upload .idiom/reports/ as your CI's artifact; the summary is .idiom/reports/summary.md.
# Rerun `idiom init --ci generic` after updating Idiom to move the version pins (https://idiom.build/docs/run-idiom-in-any-ci).
set -eu
IDIOM_VERSION="${IDIOM_VERSION:-0.27.1}"
IDIOM_PLAYWRIGHT_VERSION="${IDIOM_PLAYWRIGHT_VERSION:-1.62.1}"
export IDIOM_VERSION IDIOM_PLAYWRIGHT_VERSION
IDIOM_CI_HOME="${IDIOM_CI_HOME:-$PWD/.idiom/cache/ci}"
export IDIOM_CI_HOME
if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
  PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$IDIOM_CI_HOME/ms-playwright}"
  PATH="$IDIOM_CI_HOME/node_modules/.bin:$PATH"
  export PLAYWRIGHT_BROWSERS_PATH PATH
fi
# Idiom and its browser, pinned; set IDIOM_CI_SKIP_INSTALL=1 on an image that has both.
if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
  mkdir -p "$IDIOM_CI_HOME"
  printf '*\n' > "$IDIOM_CI_HOME/.gitignore"
  npm install --prefix "$IDIOM_CI_HOME" --no-package-lock --no-audit --no-fund "@mattskilly/idiom@$IDIOM_VERSION"
  deps=""
  if [ "$(uname -s)" = Linux ] && { [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; }; then deps="--with-deps"; fi
  npx --yes "playwright@$IDIOM_PLAYWRIGHT_VERSION" install $deps chromium
fi
npm ci
IDIOM_CI_HOME="${IDIOM_CI_HOME:-$PWD/.idiom/cache/ci}"
export IDIOM_CI_HOME
if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then
  PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$IDIOM_CI_HOME/ms-playwright}"
  PATH="$IDIOM_CI_HOME/node_modules/.bin:$PATH"
  export PLAYWRIGHT_BROWSERS_PATH PATH
fi
# Compare with the change's merge base.
if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then git fetch --quiet --unshallow || true; fi
base=""
if [ -n "${IDIOM_BASE:-}" ]; then
  if ! git cat-file -e "$IDIOM_BASE^{commit}" 2>/dev/null; then echo "idiom-ci: IDIOM_BASE ($IDIOM_BASE) is not a commit in this clone. Fetch it, set IDIOM_BASE to a commit that is in the clone, or unset it to compare with the merge base of the default branch." >&2; exit 2; fi
  base="$IDIOM_BASE"
fi
if [ -z "$base" ]; then
  base_branch="${IDIOM_BASE_BRANCH:-main}"
  if git remote get-url origin >/dev/null 2>&1; then git fetch --quiet origin "+refs/heads/$base_branch:refs/remotes/origin/$base_branch" || true; fi
  base="$(git merge-base HEAD "origin/$base_branch" 2>/dev/null || git merge-base HEAD "$base_branch" 2>/dev/null || true)"
  if [ -z "$base" ]; then echo "idiom-ci: no merge base with $base_branch; set IDIOM_BASE to the commit to compare with" >&2; exit 2; fi
fi
status=0
idiom check --gate --fail-on major --deferred warn --changed "$base" --summary-md .idiom/reports/summary.md || status=$?
if [ -f .idiom/reports/summary.md ]; then cat .idiom/reports/summary.md; fi
exit "$status"
# idiom:wiring:ci-generic:end
```

- **Base.** The script compares with `IDIOM_BASE` when it is set, otherwise with the merge base of `IDIOM_BASE_BRANCH` (your default branch when the file was written). Fetch enough history for the merge base, or set `IDIOM_BASE`. An `IDIOM_BASE` that is not a commit in the clone stops the script with exit 2 and a message naming it, before any check runs.
- **Preinstalled Idiom.** Set `IDIOM_CI_SKIP_INSTALL=1` on a runner image that already has Idiom and its browser on `PATH`.
- **Report.** The summary is `.idiom/reports/summary.md`, and the script prints it before it exits.

## The summary

`idiom check --summary-md <file>` writes a short Markdown summary of any check: the verdict, the new findings with links to their crops, and the coverage of each checked flow. The job writes it to `.idiom/reports/summary.md` and prints it in the log. Paste it into a merge request, or post it with your provider's API.

Links are relative to the summary file. Add `--artifact-url <url>` when the job's files are published at a URL, and evidence links point there instead:

```sh
idiom check --gate --summary-md .idiom/reports/summary.md --artifact-url https://ci.example.com/jobs/42/artifacts
```

The summary states the design verdict: **Passed**, **Failed**, **Not judged** or **Not covered**. It never changes the exit code. The check removes an older summary when it starts, so a run that stops before it has a result (exit 2) leaves none behind.

## Exit codes

The job's exit code is the gate's:

| Code | Meaning |
| --- | --- |
| `0` | pass: no new finding at or above `major`, or no UI changed |
| `1` | blocking findings: a new finding at or above `major` |
| `2` | operational error: the run could not happen, such as an app that did not start or no merge base |
| `3` | unjudged: Idiom could not judge the change, such as no usable baseline or a loosened check setting |
| `4` | decision needed: a design question needs an answer from `idiom decide` |

The job runs with `--deferred warn`: a change Idiom could not judge, or one no captured state renders, exits 0 with a **Not judged** or **Not covered** summary instead of failing the build. A loosened check setting still exits 3. See [Exit codes and setup failures](/docs/commands#exit-codes-and-setup-failures) for the full order.
