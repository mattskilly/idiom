# Upgrading

Update the CLI, run `idiom upgrade` in each project (for a global npm or bun install, that one command does both), then work through the [action-required items](#action-required-by-release) for every release you skipped. Moving from 0.x to 1.0 is covered in the [1.0 migration guide](migrating-to-1.md).

## Update by install kind

For a global npm or bun install, `idiom upgrade` installs the latest release itself and then updates the project's skills; see [upgrade](commands.md#upgrade). The commands below choose a specific release. Replace `<version>` with the release you want, without the `v`. The [changelog](../CHANGELOG.md) lists every release.

| Install | Update |
| --- | --- |
| npm, global | `idiom upgrade` for the latest release. For a specific one: `npm install -g https://github.com/mattskilly/idiom/releases/download/v<version>/mattskilly-idiom-<version>.tgz`, or `npm install -g @mattskilly/idiom@<version>` once npm serves that release |
| npm, project dependency | `npm install --save-dev --save-exact` with the same tarball URL, then commit the manifest and lockfile |
| bun | `idiom upgrade` for the latest global release. For a specific one: `bun add -g` with the same tarball URL, or `bun add -g @mattskilly/idiom@<version>` once npm serves it; `bun add -d --exact` for a project dependency |
| Claude Code plugin | `/plugin marketplace update idiom`, then `/plugin update idiom@idiom`, then `/reload-plugins` or a new session |
| Codex plugin | `codex plugin marketplace upgrade idiom`, then `codex plugin add idiom@idiom`, then rerun the `codex mcp add` line with the new release and start a new session |

The Codex line names the exact release:

```sh
codex mcp add idiom -- npx -y --package=https://github.com/mattskilly/idiom/releases/download/v<version>/mattskilly-idiom-<version>.tgz idiom mcp
```

Check the result with `idiom --version`, which prints `<version> (<short source commit>) · interface <n>` (releases before the interface version print only the first two parts). The [interface version](stability.md) moves only when a stable command, flag, JSON field, MCP tool or project file changes incompatibly. If the new release pins a different Playwright version, install its Chromium build too ([Troubleshooting](troubleshooting.md#playwright-chromium-is-missing-or-the-wrong-version)).

## Update project skills

From each project root:

```sh
idiom upgrade --dry-run
idiom upgrade
# For a pinned project dependency: npx --no-install idiom upgrade
```

`idiom upgrade` (0.16.0 and later) merges the installed release's skill templates into the project and keeps your local edits. For a global npm or bun install it first updates the CLI to the latest release and merges that release's templates; other installs print the command that updates them and merge with the installed templates. `--no-self-update` merges skills only. Commit the skills and their `.agents/skills/.idiom-pristine/` records together. Outcomes, conflicts and the manual merge workflow are in [Update and roll back](https://idiom.build/docs/update-and-roll-back) and [upgrade](commands.md#upgrade). It also brings versioned `.idiom/` files to the installed release's formats, keeping each original in `.idiom/backups/`; see [format versions](stability.md#format-versions-and-upgrade).

## Roll back to a pinned version

Install or pin the earlier release the same way, check it with `idiom --version`, and run `idiom upgrade` again so the skills match it. On a release that updates the CLI itself (after 0.18.0), add `--no-self-update`, or a global install moves straight back to the latest release:

```sh
npm install --save-dev --save-exact https://github.com/mattskilly/idiom/releases/download/v<version>/mattskilly-idiom-<version>.tgz
npx --no-install idiom --version
npx --no-install idiom upgrade
```

For a global install:

```sh
npm install -g @mattskilly/idiom@<version>   # or: bun add -g @mattskilly/idiom@<version>
idiom --version
idiom upgrade --no-self-update   # releases through 0.18.0: idiom upgrade
```

Releases before 0.16.0 cannot run `idiom upgrade`. To go back to one of them, restore the committed skill and pristine files from Git.

## Action required by release

What you must do after moving past each release, newest first. Everything else in the [changelog](../CHANGELOG.md) works without action. **Config** covers keys that were added or renamed or whose defaults changed, **Recapture** covers stored runs that lack new evidence ([why](troubleshooting.md#findings-need-a-recapture-after-an-upgrade)), and **Skills** means run `idiom upgrade`. Each release adds its own entry here ([release process](releases.md#prepare-the-tag)).

### Unreleased

None.

### v0.25.1

- **Baseline records gain a `tree` field.** Every new record in `.idiom/baselines/<flow>.json` stores its commit's Git tree id; older records stay valid. Nothing to do now. If you plan to move the repository to a new history (a squash, a filter, a move to another organisation), re-record or advance each flow first, or run `idiom baseline rebase <flow>` before the old commits are deleted: a record without `tree` can be re-anchored only while its old commit object exists. After the move, run `idiom baseline rebase <flow>` and commit the file ([baselines](commands.md#check)).
- **`idiom nightly --tracker autobuild` no longer aborts on an unusable tracker.** When `ab` is missing, `ab ticket states` fails or prints output nightly can't parse, or no state has the triage role, it used to exit `1` before checking any flow. It now checks every flow, writes the digest, prints `filing skipped: <reason>` first and exits `2`. A script that matched the old error should check for exit `2` or `filing.status` in `--json` instead. A ticket source that can't discover states (Jira, for example) can set `nightly.triageState` (or pass `--triage-state`) to file into a named state ([nightly](commands.md#nightly)).

### v0.25.0

- **`idiom upgrade` asks one new question.** It asks whether to send anonymous usage reports to the Idiom maintainers, and stores the answer as `report` in `.idiom/project.json`; commit it, since one answer covers everyone using the checkout. Non-interactive runs (`--yes`, `--json`, CI, Autobuild) never ask and send nothing. `IDIOM_NO_REPORT=1` blocks sending, and `idiom report --off` turns reports off later ([reports to the maintainers](architecture.md#reports-to-the-maintainers)).
- **Rename path-unsafe state ids with `idiom upgrade`.** `idiom validate`, `idiom doctor`, `idiom init --validate` and `idiom check` now refuse a flow or state id outside letters, numbers, dot, underscore and dash (such as `chip-warning+more`) before capturing, with a suggested id and `Fix: idiom upgrade (renames …)`. Run `idiom upgrade` (or `idiom upgrade --yes`), then commit what it rewrote: the flow manifest, the flow's baseline and pixel baselines, `decisions.jsonl`, `learned.jsonl` and `rules.json`. Commit the rename on its own, so the next gate's base already has the safe id. The old id stays in the state's `formerIds`, which keeps its decisions, finding names and baselines attached; don't remove it. A flow id must be renamed by hand, with its manifest file ([flows](configuration.md#flows)).
- **`idiom nightly` exits `2` whenever a requested flow was not checked.** Whatever the cause (a missing baseline, a dirty tree, invalid config), the run exits `2` and the first line of stdout says which flows and why. If a cron job or wrapper treated nightly as always `0`, alert on `2`. To get the flow checked again, record its baseline (`idiom baseline record <flow>`, committed), or, when the refusal was a tree dirty only in build configuration, add those paths to `baselines.ignoreDirty` as its `Fix:` line suggests ([nightly](commands.md#nightly)).
- **`idiom check --changed` now stops at a time budget and exits `3`.** It used to run until every selected state was checked, however long that took. It now enforces `checks.gate.budgetMs` (3 minutes by default): when that runs out it finishes the current state, writes the report, prints `budget reached: checked N of M states; not reached: …` and exits `3`, the deferral code. If your hook or CI runs larger changes, pass `--budget 30m`, raise `checks.gate.budgetMs`, or add `--deferred warn` to keep going to the severity gates. A bare number is milliseconds, so `--budget 30` is refused; write `--budget 30m` ([check only changed states](commands.md#check-only-changed-states)). `check --gate`, `idiom watch` and the MCP tool are unchanged.
- **A gate that cannot judge the change now exits 3, not 1 or 2.** A `check --gate` with no baseline reachable from the base (or only a stale one) and no base capture used to gate every open finding (exit 1) or exit 2 on a `baseline` condition. It now exits 3 with `unjudged: no baseline …`. A gate whose changed surface no captured state renders now exits 3 with `not covered: <files>`. With `--deferred warn` (the wired Autobuild gate) both pass with a warning. A wrapper that treats exit 3 as "busy host, retry" should read `verdict` in `--json` (`deferred`, `unjudged` or `not-covered`). To get judged gates again, run `idiom baseline advance <flow>` or wire the `autobuild-baseline` finalize step (`idiom init --wire`) so baselines stay current ([gate a build](commands.md#gate-a-build)).

### v0.24.1

- **Recapture to pick up the merged negative-spacing word-spacing finding.** A chip with negative `word-spacing` whose child has another font size is now one finding, at the chip; stored runs and baselines keep the duplicate child finding until a new capture ([negative-spacing](rules.md#negative-spacing)).
- **Re-vendor the `idiom-fix` skill.** If your gate runs `skill = "idiom-fix"`, run `idiom upgrade` so `fixed.md` opens with the line saying nothing needs a human decision. `idiom doctor` now reports the gate `stale` when `idiom-fix` is wired but its skill is not installed; `idiom upgrade` installs it.
- **`paths` on the agent gate step is kept.** `idiom init --wire` and `idiom upgrade` no longer remove a `paths` list from a `kind = "agent"` `[verify.idiom-check]` step, so you can add one to skip agent start-up on non-UI changes ([Autobuild](configuration.md#autobuild)). `paths` on the old `kind = "check"` step is still removed when it is migrated.

### v0.24.0

- **A gate with no baseline now stops instead of passing.** `idiom check --gate`, `idiom nightly` and `idiom verify` exit `2` with one `baseline` line when no recorded baseline is reachable from the base and the base could not be captured; before, the gate gated every open finding. Record a baseline on your target branch (`idiom baseline record <flow>`, committed), or let `idiom upgrade --yes` add the Autobuild finalize step that runs `idiom baseline advance --fetch` as builds land. The same exit applies when an app cannot start or a state's `expect` no longer matches ([unattended runs](commands.md#unattended-runs-never-fail-quietly)).
- **Re-vendor skills with `idiom upgrade`.** It refreshes the `idiom-verify` skill and offers the opt-in `idiom-fix` verify step (a one-line `skill = "idiom-fix"` swap on the gate step). In a script or build agent, `idiom upgrade --yes` applies what it would offer at a prompt.
- **Recapture to pick up the negative-spacing change.** Display-size type with slightly tight tracking is no longer reported, so findings in stored runs and baselines go away only after a new capture.
- **`idiom brief list --json --array` is removed.** It was deprecated in 0.23.0. Use `idiom brief list --json` and read `.briefs` from `{ interfaceVersion, briefs }`; `--array` now exits 1 with a message naming the replacement.
- **`idiom baseline advance --json` returns every flow.** The experimental payload is now `{ target, commit, fetched?, cachePath, flows: [...] }` with a per-flow `status`, instead of one flow's fields; scripts that read it must read the flow's entry from `.flows[]`.

### v0.23.0

- **`idiom brief list --json` prints an object.** Scripts that read it must read `.briefs` from `{ interfaceVersion, briefs }` instead of the bare array. For one release, `idiom brief list --json --array` still prints the old array, with a deprecation warning on stderr; it will be removed in 0.24.0. Set `IDIOM_NO_DEPRECATION_WARNINGS=1` to silence the warning.

### v0.22.0

- **Shared decision logs:** this release can append attribution corrections (`idiom decide --reattribute`). Idiom 0.21.0 and older skip those records with a "written by a newer Idiom" note and show the original actor, so upgrade every machine that shares the log.
- **Autobuild gates:** none required. To keep gates from capturing the base branch, `idiom upgrade` offers a finalize step that runs `idiom baseline advance --fetch` as builds land ([configuration](configuration.md#autobuild)).

### v0.21.0

- **Shared decision logs:** upgrade every machine and CI runner that reads `.idiom/decisions.jsonl` before anyone runs `idiom decide --ack`. Idiom 0.20.0 and older refuse a log that contains an acknowledgement; 0.21.0 and later skip record types they don't know.
- **Autobuild:** run `idiom upgrade` (or `idiom init`) and accept the shown diff to replace the old `ab-verify-idiom` agent step with the UI gate (`idiom check --gate --fail-on major --deferred warn`) and rename the verifier skill to `idiom-verify`. Until then, autobuild builds that change UI mostly skip Idiom.
- **Scripts reading results:** findings can now have severity `info`, which never counts toward a gate; `check` can exit `3` (deferred on a busy host) or `4` (a decision is needed). Accept these if your script checks a fixed list.
- **Skills:** run `idiom upgrade` so the `idiom-verify` skill checks builds that carry an Idiom design asset instead of skipping them ([attach to an autobuild ticket](brief.md#attach-to-an-autobuild-ticket)).
- **Scripts:** `idiom init --yes` now also applies the default wiring plan: a marked Design QA section in `AGENTS.md` (created if absent) and an existing `CLAUDE.md`, `.cursor/rules/idiom.mdc` when `.cursor/` exists, and `.github/workflows/idiom.yml` when `.github/workflows/` exists. Hooks, the nightly schedule, the Autobuild gate and landing rule stay off under bare `--yes`. To keep a script's old behavior, add `--skip-wiring agents --skip-wiring claude --skip-wiring cursor --skip-wiring github`, or preview first with `idiom init --dry-run`. Interactive init now asks once (`Apply all selected wiring shown above?`) instead of separately for the brief line, the Autobuild gate and the optional verifier. See [init wiring](commands.md#wire-agents-ci-hooks-and-autobuild).

### v0.20.0

- **Runtime:** Idiom now requires Node 22.12 or newer (the CLI library requires it). On older Node every entry point (CLI, `idiom mcp`, plugin and `npx`) exits 2 with a message naming both versions. Check with `node --version` before updating.

### v0.19.0

- **Scripts:** `idiom --version` now ends with ` · interface 1`; a script comparing the whole line should take the first word. Every `--json` payload except `brief list` gains a first key, `interfaceVersion`; a test comparing a whole payload should ignore it.
- **Decisions:** `brief-mismatch` findings accepted before this release reappear once, because their rule id now carries a hash of the assertion. Decide them again.
- **Behavior:** `idiom upgrade` now updates the CLI before merging skills. A script or CI job that installs Idiom itself should run `idiom upgrade --no-self-update`. Update notices are off when `CI` is set; elsewhere, turn them off with `IDIOM_NO_UPDATE_CHECK=1` or `"updateCheck": false`.
- **Skills:** run `idiom upgrade` for the setup-handoff and `idiom init --validate` guidance in the Idiom skill.

### v0.18.0

- **Recapture:** to pick up the new disclosure, nested-border, empty-container, redundant-entry-point, control-selects-parent and token-resolution checks, the probe coverage counts, and the probe fingerprints `idiom check --gate` compares against. Recapture after recording a brief with assertions.
- **Config:** `idiom check --gate` reads the optional `checks.gate` block (`budgetMs`, default three minutes; `nonUi`). `capture.hideWebdriver` and `checks.probe.disclosures` / `checks.probe.maxRevealed` are new.
- **Behavior:** a native `title` now explains a control for `unexplained-control` by default; set `checks.explanation: "visible"` to keep requiring a painted explanation.
- **Skills:** run `idiom upgrade` for the brief guidance in the Idiom skill and the before/after evidence in `idiom-verify`.

### v0.16.1

- **Codex:** the Codex plugin no longer starts the MCP server. Run `codex plugin marketplace upgrade idiom`, `codex plugin add idiom@idiom`, then the `codex mcp add` line for this release.

### v0.16.0

- **Skills:** first release with `idiom upgrade`. Run it once in each project so its pristine records exist for the next update.
- **Config:** new projects default `model.model` to `claude-sonnet-5-5`; existing projects keep theirs, so change it yourself if you want the newer model. `model.provider: "codex"` and `model.fallback` are new.
- **Behavior:** a capture now fails when a stylesheet declares color tokens and none of them resolves. Fix the token names it lists in `design.tokensFile`.

### v0.15.0

- **Skills:** the Idiom skill gained an explicit UI review and completion policy. Run `idiom upgrade` once you are on 0.16.0 or later.

### v0.14.0

- **Gates:** severity gates count measured and observed findings only. If a gate relied on judged model findings, add `--fail-on-judged`.
- **Recapture:** runs from before this release report reduced motion as missing in `idiom coverage --states`.

### v0.13.0

- **Gates:** `error-state-missing` and `retry-blocked` are new major checks, on by default, and can fail a `--fail-on major` gate. Configure them with `checks.failure`.
- **Config:** a repeated off-scale value now becomes one design-system question at `checks.scales.suggestAfter` occurrences (default 5). Answer it with `idiom ruling`.
- **Behavior:** a malformed ruling block in `DESIGN.md` now fails `idiom check`. Fix the block.
- **Recapture:** the failure checks need a fresh capture.

### v0.12.0

- **Gates:** `interaction-shift`, `loading-state-missing`, `double-submit` and `motion-snap` are new major rules, on by default, and `layout-shift` and overlay snaps are now major. Each can fail a `--fail-on major` gate.
- **Config:** new `checks.interactionShift`, `checks.loading.delayMs` (default 1500ms), `checks.motion.minExtentPx` (default 24px), `capture.filmstrips`, and `agent.uiGlobs` / `agent.hooks` for the Claude Code reminders.
- **Behavior:** `idiom quick` now runs the interaction probe; pass `--no-probe` for the static review.
- **Recapture:** timelines and filmstrips exist only in new captures; older runs report the timeline checks unavailable.
