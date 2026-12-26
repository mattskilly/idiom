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

### v0.29.0

- **On Autobuild 2, remove `nightly.triageState` or set it to `triage`.** Autobuild 2 has fixed ticket statuses and `triage` is the only one Idiom files into. With any other name there, in `.idiom/project.json` or `--triage-state`, nightly reports the tracker as unusable: it writes proposals to a directory, or files nothing under `--tracker autobuild` ([nightly](commands.md#nightly)). Autobuild 1 projects change nothing.

- **Pass `--ruling` where you relied on `idiom learn` writing a ruling.** Without it, words Idiom cannot measure (including a rejection given with `--from-brief`) are now recorded as an observation and never reach `DESIGN.md`. Update scripts and agent instructions that expect a ruling. Rulings already recorded do not change; to drop one that was only a remark, run `idiom learn --undo <id>` with its id from `idiom learn --list` and commit the files it names. Learned records that write configuration also carry a new `edit` field, which an older CLI reading the log strictly (`learn --list`, `--confirm`) rejects, so upgrade every CLI that reads `.idiom/learned.jsonl`, including CI and other checkouts.

- **On Autobuild 2, run `idiom init --wire` to add Idiom to the role skills.** Accept the `autobuild-planner`, `autobuild-coder`, `autobuild-tester` and `autobuild-code-reviewer` rows (or pass `--yes`), then commit the four `.agents/skills/ab-*/SKILL.md` files. `idiom doctor` lists each as `missing` until you do. Personal setups (`.autobuild/skills/`) are not supported yet ([Autobuild](configuration.md#autobuild)).

- **Recapture states that declare an HTML design, then fix or decide new `control-facts` findings.** `design-drift` now compares each matched control's icon, icon size, tooltip and accessible name with the board's. Older captures are not compared on these facts. The findings are minor; a gate that fails on new minor findings can newly fail until you fix them, accept them with `idiom decide`, or record the baseline again.

- **Moving to Autobuild 2: run `idiom upgrade --yes` after migrating `autobuild.toml`.** Migrate the config with Autobuild's own guide first, then run it on a clean main (`idiom init --wire --yes` does the same and also adds the role skill sections) and commit the result. It adds the gate to `[verify].commands`, and `[commands].setup` when you have none. The Autobuild 1.x `[commands].idiom-check` and `[verify.idiom-check]` entries, baseline finalize step, finding verifier and design-review merge rule do not carry over, so remove any that remain. With a personal setup (`.autobuild/autobuild.toml`), add `"idiom check --gate --fail-on major --deferred warn"` to `[verify].commands` by hand. Check with `idiom doctor`. Staying on Autobuild 1.x needs nothing. See [Autobuild 2](configuration.md#autobuild-2).

- **Private projects: run `idiom ruling import` once so rulings travel with `.idiom/`.** Rulings recorded with `idiom ruling` are blocks in `DESIGN.md`, so a machine that gets only `.idiom/` doesn't have them. Run the import in the checkout whose `DESIGN.md` has the blocks, commit or copy `.idiom/decisions.jsonl`, and check the other machine with `idiom context --require-rulings`. `idiom doctor` and `idiom init --validate` now fail where a ruling named in `.idiom/ruling-names.json` can't be read and no stored run still asks it; a checkout with no reports counts unanswered questions that way too.

- **Raise `buildRuns.maxGB` if you want more than 4 GB of kept build runs.** Runs kept in `.idiom/reports/.builds/` are now capped at 4 GB in total, so the next check in a build worktree may remove older ones (never one you decided on or have open in a review). To keep more, set [`buildRuns.maxGB`](configuration.md#build-runs) in `.idiom/project.json` and commit it, so build branches carry it. An older CLI rejects a project file with `maxGB`, so upgrade every CLI that reads the project first. `idiom doctor` also newly fails (exit 2) when the disk has under 1 GB free.

- **Rename drafts from earlier imports, if you want screen names.** `idiom learn --import` now names a proposed state after the row's `NEW:` description or surface column and shares one draft between its rows, but keeps the placements earlier imports made. To rename them, delete the draft files that `idiom learn --list --import <name>` shows as `state proposed` (leave drafts of other records alone), re-import the catalog, and commit `.idiom/learned.jsonl` and `.idiom/proposals/`. Record ids and covered marks are kept. A script that reads an import's drafts as `<learned-id>.json` must follow each record's `placement.proposal` instead: new ones are named `<state-id>.json`.

- **Rebase or record a committed baseline when check says `baseline not applied`.** `idiom check` no longer adds a record to a baseline file Git tracks. When the committed baseline has no record reachable from HEAD (after a squash merge or a history rewrite, for example), the check lists all open findings and names the fix: `idiom baseline rebase <flow>` when the same content is in history, else `idiom baseline record <flow>` on a clean tree. Run it and commit the baseline. A flow with no baseline file still gets its first one from the first check.

- **Stop committing `.idiom/finding-renames.jsonl`.** Renames of kept build runs' finding names now go to `.idiom/reports/finding-renames.jsonl`, which is gitignored. A committed `.idiom/finding-renames.jsonl` is still read and no longer written: leave it in place, since it maps names older decisions and tickets use.

- **Commit `.idiom/finding-names.json` after a decision, not after a check.** When Git tracks the name registries, names a check mints stay in `.idiom/reports/` on that machine until `idiom decide`, `idiom tickets`, `idiom learn` or another command that records something writes them to `.idiom/finding-names.json` or `.idiom/ruling-names.json`. A script that commits or restores the registries after a check no longer needs to.

- **Optional: map your design's components to the app's.** If your HTML boards name their components, `idiom check` now ends its `design: ` line with the ones it can't compare. Add them to `design.appComponents` in `.idiom/project.json` to have `design-drift` report controls that aren't the design's component ([how](design-compare.md#check-design-system-components)). Setting `design.appComponents` or `design.componentMarkers` changes what a capture records, so recapture and record the project's baselines again. A gate that fails on major findings can then newly fail on a control that isn't the board's component. Projects that set neither key keep their baselines.

- **Fix design references that do not render, or allow the error.** A design reference whose script or stylesheet fails to load, or that throws an uncaught error, now gets one major `design-drift` finding and is no longer compared, so a gate that fails on major findings can newly fail. Copy the missing file next to the board (exports often leave one out). If the board renders correctly anyway, for example when only an analytics script or a remote font stylesheet is blocked in CI, add part of the error's text or URL to `checks.designDrift.allowConsole`. Stored runs are judged the same way.

- **Expect a `design: ` line in `idiom check` output.** Each flow's text now says how many states were compared with a design, just before the coverage lines, and `--json` has `run.design`. A script that compares the whole text output needs the new line; exit codes do not change because of it.

- **Re-import existing catalogs of misses to store inferred checks.** Run `idiom learn --import <file.md>` for each catalog whose rows don't name checks, read the inferred checks with `idiom learn --list --import <name>`, and commit `.idiom/learned.jsonl`. Until then `idiom learn --replay` lists those rows as `name-check` with the candidates, and does not measure them. To overrule an inferred check, put a check id in the table's `check id` column and re-import. Upgrade every checkout and CI that reads the log first: an older CLI's `learn --import` and `--replay` reject records that have the new `checksVia` or `suggestedChecks` fields.

- **Skip the `tested: ` line if a script reads the first stderr line of `idiom check`.** Every fresh check now starts its stderr with the commit it tested, so when a run cannot happen (exit `2`) or the gate cannot judge it (exit `3`), the cause comes after that line instead of first. In a wrapper or CI step that reports the first line, ignore a line starting `tested: `, or match the cause by its prefix, such as `server failed to start:` or `baseline refused:`. With `--json`, a run that could not happen still prints `failure` on stdout, unchanged.

- **Run `idiom upgrade` to re-vendor the Idiom skill.** It now names the `idiom_approve` and `idiom_approved` MCP tools and tells agents to approve a look only with the person's own words. Commit the updated skill and its `.agents/skills/.idiom-pristine/` records together. Plugin users get it with the next plugin update.

- **Recapture states that declare a design.** `design-drift` now pairs controls with the same name across roles and pairs a lone moved image or svg, and it pairs a roleless `div` or `span` in the design with the app control of the same name; both change the saved matches, as do pairing names that differ only in capitals, counting a box or button and the label nested in it as one control, and pairing such a box only within its matched parent. A stored run whose design and app hold such elements reads "Design evidence unavailable … saved design matches disagree" until it is recaptured. New `order` and `variant` findings are major, so a gate that fails on major findings can newly fail where a design and its build differ in order or component. The recapture also records the live checked and selected state of native checkboxes, radios and options, which design comparison reads as `aria-checked` and `aria-selected`, and which disabled button is the primary action.

- **Re-decide accepted missing and extra findings about text, for HTML designs.** That text is now listed in one `text-inventory` finding per region, with its own fingerprint, so a decision on the old finding no longer applies; decide the inventory finding instead. A decision on it covers that region's whole list. Decisions on a `text` finding still apply to the `label-case` or `label-text` finding that replaces it. A gate that fails on major findings can newly fail on a reworded heading or primary action.

### v0.28.0

- **Upgrade every checkout and CI that reads `.idiom/approved/` before recording an approval with a reason.** `idiom approve --reason` and the MCP `idiom_approve` tool store the person's words with the approval, and an older CLI rejects an approvals file that has them. Approvals made without a reason are unchanged.

- **Recapture, then re-decide findings whose selector held a private route segment.** A slug-like private segment inside a class name, id or attribute value is now redacted in stored selectors, so those findings get a new fingerprint. Decisions recorded against the old, leaked selector no longer match them; re-decide them after recapturing.

- **Re-approve to lock label frames (optional).** Approvals made before this release don't record a label's own frame (border, fill, radius or padding), so a label turned into a pill or card isn't caught for them. Old approvals keep working unchanged. To lock the frame too, run `idiom approve <flow> <state> <control>` again for each; `idiom approve --list` lists them.

- **Recapture to get the right before picture on `from` states' busy-state findings.** Their pending findings now attach the screenshot of the page just before each held step, which only new captures take. Earlier captures keep the source state's screenshot, without a before crop, and say so in coverage.

- **Recapture to get busy-state checks on states without `from`.** `state-jump` now checks those states while their requests are pending, but it needs the screenshot of the page just before each held step, which only new captures take. Earlier captures leave them unchecked, as before.

- **A flow whose interaction probe reaches none of its controls now exits 3 (unjudged) instead of passing.** Probe-dependent rules had nothing to judge, so the flow no longer reads as clean. Before it gives up, `idiom check` waits up to 60 seconds for an idle host and captures once more when host load was recorded. To keep such runs passing with a warning, pass `--deferred warn`. To skip the wait and retry, set `checks.probe.idleWaitMs` to `0` in `.idiom/project.json`; the flow still reads unjudged. An older CLI rejects a project file with `idleWaitMs`.

- **Commit `.idiom/approved/` after `idiom approve`.** Approved looks are read from the checkout under review, the same as decisions, so an uncommitted approval is lost to other branches and to CI. The `approved-look` rule only runs for approved controls, and it compares them from the next capture on. An older CLI rejects a project file that sets `checks.approvedLook`.

- **Recapture for the new `keyboard-trap` and `focus-obscured` rules.** Both are on by default and read the probe pass's focus sweep, so earlier captures report them unavailable until the next capture. To turn either off, set `checks.keyboardTrap.enabled` or `checks.focusObscured.enabled` to `false`; each also takes `ignore` selectors. An older CLI rejects a project file with these keys.

- **Expect new clipping and overlap findings at your widest viewport after you recapture.** Each state is now re-checked under the WCAG 1.4.12 text-spacing override and at 200% text size (WCAG 1.4.4), and what breaks there is reported as a new finding. To scope or turn the passes off, set `"capture": { "textSpacing": false, "textResize": false }` (or a list of viewport names) in `.idiom/project.json`. Runs captured earlier show both settings as not recorded in `idiom coverage --states` until you recapture.

- **Commit `.idiom/finding-renames.jsonl` when it appears.** It records the finding names renamed in runs kept from build worktrees, and appears in the primary checkout the first time one is renamed (or on the next kept build run, for runs an earlier version renamed). Commit it with `decisions.jsonl`: once the kept run is pruned, it is what maps a build's decisions and tickets to their new names. Older CLIs ignore it.

- **On Linux, delete an old `watch.lock` left by a hard-killed watcher.** Locks written by an earlier version do not identify the pid namespace or carry a heartbeat, so Idiom waits instead of taking them over. If a watcher from an earlier version was killed outright (on Linux, or in a container), delete the lock file named in the error before restarting it. A `watch.lock` written by this version clears itself 10 minutes after its watcher stops; other locks clear themselves after their stale age.

- **Runs from build worktrees now take disk space in the primary checkout.** Each finished `idiom check` in a linked worktree is copied to the primary checkout's gitignored `.idiom/reports/.builds/` (the newest 30 from the last 14 days, plus any you decided on). Nothing to do; to keep fewer, set `buildRuns.keep` (or `0` to keep none) in `.idiom/project.json` and commit it, so build branches carry it. An older CLI rejects a project file with `buildRuns`, so upgrade every CLI that reads the project before adding it.

- **Rerun `idiom init --ci <provider>` for a project whose path has a space or shell character.** Earlier recipes wrote that path unquoted, so the job ran a broken gate command. The new recipe quotes it; projects with plain paths get an unchanged recipe.

- **Join a `ci-*` doctor row's `path` with `surfaces.root`.** For an Idiom project in a subdirectory, `idiom doctor --json` now gives the CI recipe rows' `path` relative to the project (`../../.gitlab-ci.yml`), like every other row. A script that joined it with the Git root should join it with `surfaces.root` instead. Projects at the repository root are unaffected.

- **Refresh a GitHub workflow written by `idiom init --wire`.** Its Chromium install step has failed since 0.26.1. Run `idiom init --wire` to rewrite the marked workflow; `idiom doctor` shows it as stale until you do. A hand-written workflow that runs `node_modules/playwright/cli.js` from a separate Idiom install should resolve `playwright/cli.js` from `node_modules/@mattskilly/idiom` instead.

- **`@mattskilly/idiom/playwright` needs `@playwright/test` 1.62 or later.** That is the version Idiom's capture code is tested with. If your project is on an older runner, upgrade it (`npm install -D @playwright/test@latest`, then `npx playwright install chromium`) before upgrading Idiom.

- **Playwright-sourced flows need this version on every CLI that reads them.** `idiom init --from-playwright` writes web states with `source.playwright`, `source.test` and `source.testId` (plus `source.project` for multiple projects). Older CLIs reject these fields. Upgrade local and CI CLIs before committing a proposed flow. If an experimental flow was generated before test IDs were included, rerun discovery to preserve shared-helper checkpoints and generated test cases.

### v0.27.1

None.

### v0.27.0

- **Re-record committed baselines to compare accessibility trees.** `a11y-tree-change` compares each state's accessibility tree with the baseline's. Baselines recorded before this version carry no tree, so until you re-record them the rule skips and coverage says why: run `idiom baseline record <flow>` on a clean tree and commit it. Base captures for `check --changed` and `--gate` pick it up on their own. The tree itself is kept in the Git common directory, so a baseline recorded on another machine also needs re-recording there. An older Idiom CLI cannot read a baseline file recorded by this version, so upgrade every Idiom that reads `.idiom/baselines/`, including CI.

- **A Storybook flow needs this version on every Idiom that reads it.** Nothing changes unless you add a flow with `target.kind: "storybook"`. Once you do, an older Idiom CLI rejects that manifest, and cannot read the runs it captures (their screenshots record the new `component` strategy), so upgrade every CLI that loads the project's flows, including CI, before committing one.

### v0.26.2

- **`idiom nightly` now exits 2 and files nothing when the checkout is behind its base.** Nightly fetches its base (the remote HEAD, `origin/HEAD`) and, when HEAD is behind it, still checks every flow but holds filing, so problems already fixed on the base are never filed as new. A wrapper or alert that watches for exit 2 will now see it on a stale checkout: update the checkout before nightly runs. Pass `--file-stale` to file anyway, set `nightly.requireCurrent: true` to check nothing on a stale checkout, and set `nightly.base` (for example `origin/main`) when the remote HEAD is not the branch your nightly should match.

- **Re-record committed baselines to get repeated-change questions against them.** Baselines record each repeated container's items so the gate can ask when a change touches every item. Baselines recorded before this version carry no such inventory, so a comparison against one asks nothing. Base captures and the base cache refill on their own; for committed baselines, run `idiom baseline record <flow>` on a clean tree and commit it. An older Idiom CLI cannot read a baseline file recorded by this version, so upgrade every Idiom that reads `.idiom/baselines/`, including CI.

- **Rulings can carry a `selector`.** `idiom decide --repeated-change <id> --wording "<rule>"` records a ruling bound to a container's selector. An older Idiom CLI cannot parse a design file or decision log holding such a ruling; upgrade every CLI that reads them.

- **`.idiom/learned.jsonl` records can carry `feedback`.** Misses recorded by `idiom learn --feedback` carry a new `feedback` field. An older Idiom CLI reading the log strictly (`learn --list`, `--confirm`, harvest) rejects such a line, so upgrade every Idiom CLI that reads the project's log, including CI and other checkouts. Commit `.idiom/feedback-tickets.json` with `.idiom/learned.jsonl` when you file tickets; it stops the next run filing them again.

### v0.26.1

- **`idiom init` setup refusals now exit 2 instead of 1.** `idiom init --wire` without an initialized project, conflicting wiring flags, and wiring that changed under confirmation used to end in an uncaught error with exit 1. They now print one line and a `Fix:` line and exit 2. Update a script that tested for exactly 1.

- **State-budget expiry now exits 3 instead of 1.** Update automation that treated `capture.stateMaxMinutes` expiry as a `missing-state` blocker. Time expiry and the automatic best-effort heap safeguard now leave errored, unjudged states while other states and report production continue. `--deferred warn` cannot waive either; independent blocking findings still exit 1. The diagnostic stage remains `state-budget`, baseline recording excludes these states, and resume recaptures them. No configuration change is needed.

- **A state Idiom errors on now exits 3 instead of crashing.** `idiom check` (plain, `--changed` and `--gate`) used to stop with exit 1 and no report when capturing or probing one state threw. It now records the state as `errored`, judges the rest, writes the report and exits 3 when nothing else blocks (1 when blocking findings exist elsewhere). `--deferred warn` does not waive it. A wrapper that treats exit 3 as "host busy, retry later" should also read the new `erroredStates` field in `--json` (state, viewport, colorScheme, message; flow-qualified in `--changed` and `--gate` output), and `captureFailures` items for these states carry `errored: true`.

- **An interrupted `idiom check` now writes a report and exits 3.** A check stopped by `SIGINT`/`SIGTERM` or a mid-run capture failure (a fatal browser error, `capture.maxMinutes`) used to exit 1 (130 for a signal) with no report once at least one state had been captured. Plain `check`, `--changed`, `--gate` and `nightly` now judge the finished states and exit 3 when nothing blocks (1 when a finished state has a blocking finding); `--deferred warn` does not waive it. A wrapper that branches on the exit code should read `incomplete: true` in `--json`, with `interruption` (single flow) or `interruptions` (each with `flow`) giving the reason and the state(s) in progress, and `erroredStates` items for unfinished states carrying `unfinished` (`in-progress`, `captured-probe-incomplete`, `captured-incomplete` or `not-started`). Setup failures before any state was captured keep exit 2. After a signal, `--changed`, `--gate` and `nightly` start no further flow.

### v0.26.0

- **Turn-end now re-checks within the same Claude Code turn.** Update the Claude Code plugin and run `idiom upgrade` to re-vendor the skill. Existing accepts keep their repair-judgment meaning and no longer waive a Stop block. Only when you explicitly request shipping despite a finding should the agent record `idiom decide --finding <id> --ack "User requested ship anyway" --reason "<your words>"` (at least 12 trimmed characters). The existing `--ack <reference> --note <text>` syntax still works; use one note flag, never both. The experimental turn-end JSON `accepted[]` and `; accepted:` line suffix are removed; acknowledgement lifecycle/report output remains. Unchanged skipped/deferred trees no longer rerun, and edits made during a check remain due.

- **`idiom context`'s Craft checks section now lists only configured values.** A script that reads `## Craft checks` should expect lines only for keys your `.idiom/project.json` sets under `checks`, checks a learned law in `.idiom/learned.jsonl` configures, glossary terms and DESIGN.md sizes, or the single line `No project craft values configured.` Default thresholds you never set (the 3px neighbour gap, the 4px control gap, the display-tracking exemption) are no longer restated there; the Idiom design floor states each law with its rule id. Run `idiom upgrade` to refresh a vendored skill's `references/floor.md` (now about 3.9 KB).
- **Run `idiom upgrade` (or `idiom upgrade --yes`) to add the Claude Code hook, then commit `.claude/settings.json`.** It adds one PostToolUse entry that runs `idiom hook post-tool-use`, so Claude Code gets the design brief on its first UI edit without the plugin. Your other settings and hooks are kept; a hand-formatted file is rewritten with standard JSON spacing, as the diff shows. If you also use the Claude Code plugin, update it too: an older plugin and the new hook would each print the one-line UI reminder (the brief still arrives once). Opt out with `--skip-wiring claude-hook`, or set `agent.hooks: false`, which also removes the entry. The hook needs a POSIX shell, which Claude Code uses on macOS, Linux and Windows with Git Bash ([wiring](commands.md#wire-agents-ci-hooks-and-autobuild)).
- Run `idiom upgrade` to add the steer reference to vendored skills. It maps requests like "make it bolder" or "make it airier" to `idiom steer` and its verify step ([steer](commands.md#steer)).
- **Opt in to learning from your corrections with `learn.corrections.enabled`.** Nothing changes until you set it in `.idiom/project.json`. Run `idiom upgrade` to re-vendor the Idiom skill, which now relays the daily batch of proposals. Upgrade older CLIs to read the new `correction` decision records; older readers skip them with a notice. See [learn from your own corrections](commands.md#learn-from-your-own-corrections).

- Run `idiom upgrade` to add the new-project interview reference to vendored skills. It routes projects missing PRODUCT.md or DESIGN.md through `idiom start` before building UI. Upgrade older CLIs to read the new `intent` records; older readers preserve and skip them with a notice.

- **`idiom quick` now reads a `DESIGN.md` that states tokens.** Run from a directory with no Idiom project, quick learns colours, radii, spacing and control heights from a `DESIGN.md` in the shared design-file layout and judges `token-drift` against them, so the same page can gain minor findings. The report names the file (`Design tokens: N learned from DESIGN.md`). Nothing else needs action: `designVerdict` and `quick --json` are additive.

- **Run `idiom upgrade` to move the vendored Idiom skill to its split layout.** `.agents/skills/idiom/SKILL.md` becomes a short router, and its task detail arrives as new files under `.agents/skills/idiom/references/`, plus `floor.md`, each with a pristine copy under `.agents/skills/.idiom-pristine/idiom/`. Preview with `idiom upgrade --dry-run`, then commit the updated skill, its references and the pristine files together. If you edited the old single-file skill, that edit usually overlaps the moved text: upgrade reports a conflict and leaves your file untouched until you resolve it (with an agent, or by hand), while the new references still arrive. Your edit survives; move it into the matching reference if you like.
- **Interaction removals now exit 3 in gate and verify.** Refresh historical baselines with `idiom baseline advance <flow>` (or recapture a trustworthy before run for `verify --against`): old evidence without interaction inventories remains readable but cannot judge removals. Authorize intended removals by their complete accessible name in Acceptance criteria/Out of scope, or use `idiom decide --contract-removal "button Save draft" --reason "The draft workflow is retired"`. Neither `--deferred warn` nor `--fail-on never` waives removals. Verify now covers every declared state; a no-findings spec without explicit `--against` publishes unjudged evidence instead of unconditional success. Consumers can read the additive `interactionContract` report field and `unjudgedStates` gate field without changing interface version.
- **Use the updated CLI consistently across shared worktrees when recording baselines.** New baseline tuples may carry an optional `receiptEvidence` hash for locally retained receipt crops. Older CLIs use a strict schema and reject that field. Before downgrading, remove only the optional `receiptEvidence` fields from committed baseline JSON; findings remain intact. Missing local image-cache data is safe and is disclosed in the receipt. Receipt records begin with the next verify or gate run; no recapture is required just to use the command, though old captures may lack historical images.
- **The Claude Code plugin's Stop hook now runs a check.** When a turn changed UI, it runs a bounded `idiom check --changed` against the app already answering at `server.readyUrl` (up to 90 seconds; the hook's timeout is now 120 seconds) and can block the agent up to 3 times per epoch until new major findings are fixed. It never starts a server; with no app answering it prints one line and lets the agent finish. To keep the old reminder instead, set `checks.turnEnd` to `{ "enabled": false }` in `.idiom/project.json`, or `IDIOM_NO_TURN_END=1` in the agent's environment; `agent.hooks: false` still turns both hooks off. Run `idiom upgrade` to re-vendor the Idiom skill, which now says what to do when the check blocks and how to record a user's "ship it anyway" ([turn-end check](mcp.md#turn-end-check)).
- **After moving a project to Autobuild 1.1 or later, run `idiom upgrade`.** Autobuild 1.1 no longer writes `.ab/spec.md`, so a finding verifier wired as `idiom verify <flow> --spec .ab/spec.md` stops finding its spec, and an Idiom-written `[[landing]]` rule triggers a deprecation warning on every run. `idiom upgrade` rewrites the command to `--spec ${AB_CONTEXT_DIR:-.ab}/spec.md`, re-vendors the `idiom-verify` and `idiom-fix` skills and the phase-skill sections, and offers to move the Idiom-written rule to `[[merge]]` (with UI `paths` on 1.8+); `--dry-run` shows each diff and `--yes` applies them. Resolve any skill conflicts it reports before committing: an edited `idiom-verify` skill that kept the old exact-command check fails the offline verify step against the new command. Run `ab upgrade` to rename your own `[[landing]]` rules; Idiom never touches them. `idiom doctor` names what is left ([Autobuild](configuration.md#autobuild)).
- **A bare `idiom` now prints JSON and exits 0 outside a terminal.** A script or hook that ran `idiom` with no arguments used to get the help on stderr and exit 1; it now gets `{ interfaceVersion, recommendations, signals }` on stdout and exit 0. Use `idiom --help` where you wanted the help. Run `idiom upgrade` to re-vendor the Idiom skill, which now points agents at the new `idiom_next` MCP tool when they are unsure what to do ([bare `idiom`](commands.md#bare-idiom-what-to-do-next)).
- **A new default-on check, `invented-content`, can add minor findings.** Stock names and companies, example.com emails, 555 numbers, unsourced "trusted by" claims and ratings, round or repeated stat strips and leftover markers are now reported. Recapture to pick it up: older captures report it unavailable. Declare real names that look like stock ones in `checks.copy.properNouns`, mark stand-in content `data-assumed` (it is then listed as assumed content instead), or turn the check off with `checks.inventedContent.enabled: false` ([`invented-content`](rules.md#invented-content)).
- **Update the Claude Code plugin to get the brief at write time.** The new plugin's PostToolUse hook runs your project's own `idiom` (from `node_modules/.bin`, then `PATH`) once per session per flow and adds the brief to its reminder; its timeout rises from 2 to 4 seconds. Set `IDIOM_HOOK_BRIEF=off` in the agent's environment to keep only the reminder ([MCP and hooks](mcp.md)).
- **`idiom context` output now ends with the Idiom design floor.** About 3 KB of the 12,000-byte ceiling is reserved for it, so a very long `DESIGN.md` or `PRODUCT.md` shows a few more `omitted` lines than before. A script that parses the brief by section title should expect a final `## Idiom design floor` section and a `Precedence:` line under `Scope:`.
- **A flow brief now ends with surface-kind lines after the floor.** `idiom context <flow>` (and a project-wide brief with flows) adds `### On <kind> surfaces` groups inside the final `## Idiom design floor` section, so a script that treats that section as the floor template verbatim should allow them. Severities change only once you declare `surfaceKind` on a flow or state; nothing to do until then ([surface kinds](configuration.md#surface-kinds)).
- **The Design QA section changed one line.** "Before building a new screen, read `idiom context`" now reads "Before writing UI, read `idiom context`: project law first, then the Idiom design floor." Run `idiom init --wire` to refresh the marked section in `AGENTS.md` and `CLAUDE.md`.
- **A missing browser now installs itself.** Any command that opens a browser and finds no Chromium at the pinned Playwright version downloads it (about 150 MB) instead of failing. Most CI sets `CI` with no terminal, which already keeps the old fail-fast behaviour. If your CI relied on that failure, or runs with a terminal attached, set `IDIOM_NO_BROWSER_INSTALL=1`, or keep pre-installing with `npx playwright@<pinned version> install --with-deps chromium` ([browser install](commands.md#browser-install)).
- **`idiom decide --accept` and `--reject --scope rule` now require a reason.** Give `--reason` of at least 12 characters; without it the command exits `1` and writes nothing. Update scripts that accept or rule-reject without one. Decisions already in `.idiom/decisions.jsonl` are untouched ([decide](commands.md#decide)).
- **A new default-on rule, `automation-sniffing`, and capture now masks automation.** Capture makes `navigator.webdriver` read `false` and removes the `HeadlessChrome` token from the user agent and `navigator.userAgentData`, so an app that sniffed them now renders as it does for a person. Expect new major findings for scripts that read them, and recapture or advance baselines (the new check also expires recorded baselines). For a legitimate bot-detection library, `idiom decide --finding <id> --reject --scope rule --reason "<why>"`. Opt out with `checks.automationSniffing.enabled: false`, or keep the real `webdriver` value with `capture.hideWebdriver: false` ([`automation-sniffing`](rules.md#automation-sniffing)).
- **The gate exits 3 on a loosened check configuration, and `--deferred warn` does not downgrade it.** A change that raises a tolerance, disables a rule, lowers a severity or raises `checks.turnEnd.failOn` in `.idiom/project.json` or `.idiom/rules.json` is unjudged until a person commits it or runs `idiom decide --ratify --reason "<why>"`. The default Autobuild wiring (`idiom check --gate --fail-on major --deferred warn`) now stops on it. In Autobuild, land a config loosening a build needs on the default branch, by a person, before the build that depends on it ([gate conditions](commands.md#gate-conditions)).
- **Older CLIs skip `ratify` records.** `idiom decide --ratify` writes a new record type to `.idiom/decisions.jsonl`; an older Idiom ignores it with a note, so a ratified loosening is not visible to it. Commit the log with the change.
- **Update the Claude Code plugin.** The Stop hook now asks the CLI once per session when the turn-end loop is switched off, and states it when this change is what switched it off. Run `idiom upgrade` to re-vendor the Idiom skill, which now gives the 12-character reason minimum and says never to loosen the config or edit vendored files to pass a check.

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
