# Commands

How to run each Idiom command, its flags and what it prints. What to write in `.idiom/project.json`, flow files and CI configuration is in [configuration.md](configuration.md). When a newer Idiom is released, a few commands say so once a day; see [Update notices](#update-notices).

## Command index

`idiom --help` opens with a four-line **Start here** workflow (`idiom init`, `idiom init --validate`, `idiom check <flow>`, then `idiom fix` or `idiom decide`) and lists every command once under a group: Setup, Daily loop, Judgment and decisions, Briefs, Explore and inspect, Agents and integration, and Maintenance. `idiom <command> --help` shows the command's flags; `init`, `check`, `review`, `fix`, `decide` and `brief` also end with an **Examples** block.

```
idiom                        # what to type next, from the project's state (runs nothing)
idiom mcp                    # stdio MCP tools for coding agents
idiom quick <url...>         # public-page review with no setup
idiom start                  # interview for design intent; writes PRODUCT.md, DESIGN.md and decisions
idiom init                   # safe project scaffold, then hand setup to your coding agent
idiom init --wire            # wire agent files, CI, hooks and Autobuild in one confirmed plan
idiom init --validate        # setup is done? ready, or not ready + Fix
idiom init --from-playwright # propose flows from your Playwright tests; writes only with confirmation
idiom upgrade                # update the CLI, then vendored skills, preserving customization
idiom record [flow]          # click through your app in a browser; marked screens become a flow
idiom validate [flow]        # project + manifest validation
idiom doctor [flow]          # boot the server once and diagnose setup
idiom doctor --gate          # will the build gate run here, and what would it do?
idiom reference add|list|remove  # manage visual references and anti-references
idiom capture <flow>         # deterministic browser capture
idiom check <flow>           # every deterministic finding, in fix order
idiom check --gate           # build gate: only what the change affects, within a budget
idiom digest [flow]          # short summary of the latest run against the previous one
idiom nightly [flow...]      # scheduled full check that files new findings as triage tickets
idiom watch                  # run the gate on every merge to the base branch; file regressions into triage
idiom bisect <finding>       # find the commit that introduced a finding
idiom baseline record|accept [flow]  # record or accept the regression baseline
idiom baseline advance [flow]        # advance the gate's base to the target tip, every flow that needs it
idiom baseline rebase <flow>         # re-anchor baselines after a history move (same content, new commits)
idiom fix <flow>             # bounded local agent repairs with calibrated proof
idiom steer <verb> [target]  # bolder, quieter, denser, airier or polish, using only your system's values
idiom sweep [flow] --all     # whole-product polish (choose a flow or --all)
idiom learn <observation>    # turn a human-found miss into a check, or keep it as an observation (--ruling makes it design law)
idiom learn --undo <id>      # remove what one learn wrote
idiom learn --harvest        # collect UI corrections from build answers and PR reviews
idiom learn --feedback <file|dir>  # sort written feedback into covered, decided, fixed and missed
idiom learn --import <file.md>  # import a Markdown table of misses; --replay counts what checks catch
idiom learn --import <file.md> --as <name>  # update an earlier import from a renamed copy
idiom learn --dedupe <import>  # remove later duplicates of the same row in an import
idiom escalations [--answer]  # answer Autobuild design escalations that precedent already settles (Autobuild 2: post guidance)
idiom compare <flow>         # before/after composites between two stored captures
idiom coverage               # routes no flow captures
idiom review <flow>          # bounded deterministic + model critique
idiom report [runId]         # open the newest or named HTML report
idiom report --review [runId]  # decide a run's findings in its report: accept, reject, acknowledge
idiom receipt                # shareable receipt for the latest verify or gate run
idiom system [--learn]       # render or learn the project design system
idiom decide [--list]        # persist decisions or list lifecycle
idiom approve <flow> <state> <target>  # approve a control's look (or --all: every control in the state); later changes are major findings
idiom rate [runId]           # mark a run's findings real, wrong or unsure, one key each
idiom brief triage|plan|research|gate|lint|record|decide|list|show  # before a UI ticket: triage, research, measure comparables, ask, decide, gate and lint
idiom explore [flow]         # render three candidate directions for one state
idiom explore resolve <run-id>  # record the judgment on an exploration
idiom ruling --decision <id> # resolve a reviewed design-law question
idiom ruling import          # copy DESIGN.md's ruling blocks into the decision log, so they travel with .idiom/
idiom instruction            # render one accepted finding for pasting
idiom tickets                # turn accepted findings into triage tickets
idiom verify <flow>          # offline recapture and proof of resolution
idiom context [flow]         # bounded write-time design brief on stdout (--file <path>, --max-bytes <n>, --json, --require-rulings)
idiom design show <state>    # render a state's intended design and list its controls (experimental)
idiom turn-end --session <id>  # what the Claude Code plugin's Stop hook runs (experimental)
idiom hook post-tool-use     # what the Claude Code project hook from idiom init runs
```

## Playwright tests

Experimental package entry, in 0.27.1 and later: `@mattskilly/idiom/playwright`. Playwright drives the browser that Idiom runs on; Idiom judges the page your test has already reached. See [Use Idiom in Playwright tests](https://idiom.build/docs/use-idiom-in-playwright-tests) for installation, a complete signed-in test, CI and decisions.

```ts
import { test, expect } from "@mattskilly/idiom/playwright";

test("home", async ({ page }) => {
  await page.goto("/home");
  await expect(page).toPassIdiom({ state: "home" });
});
```

The entry exports Playwright's `test` extended with a shared Idiom run, `expect` extended with `toPassIdiom`, a default export of that `test`, the `ToPassIdiomOptions` type, and Playwright re-exports. Import both `test` and `expect` from this entry. Your own `@playwright/test` 1.62 or later is an optional peer dependency; Idiom uses that runner. Initialize an Idiom project with `npx idiom init --yes`; no flow manifest is needed. Playwright owns navigation, authentication and the fixed viewport (`viewport: null` is unsupported).

`await expect(page).toPassIdiom(options)` accepts:

| Option | Type | Default and meaning |
| --- | --- | --- |
| `state` | Required string | Stable screen name; letters, digits, `.`, `_` and `-`, starting with a letter or digit. Names the run directory and live baseline. |
| `failOn` | `blocker` \| `major` \| `minor` \| `info` | `major`: new findings at this severity or above fail. |
| `colorSchemes` | Nonempty array of `light` \| `dark` | Project `colorSchemes`, otherwise `[capture.colorScheme]`. |
| `mask` | Array of selector strings | `[]`; masks screenshots and pixel evidence. |
| `probe` | Boolean | Omitted or `false` supported; `true` throws because live probing is unsupported. |

All matcher calls across workers in one `playwright test` invocation publish one finalized run under `.idiom/reports/<runId>-live...`, with the run ID and report path printed once, after the last test, even when a test fails or a worker is killed. When the HTML reporter keeps serving its report after a failure, the line is printed when you stop it with Ctrl+C. A state whose judgement a stopped worker never finished is listed as unfinished in that line, in the run's `live-run.json` and in a coverage line at the top of the report. A state is judged only when the run's `live-run.json` lists it: a state directory a stopped worker moved in without recording it is listed as unfinished, not shown as a clean section. When the runner itself is force-killed (`SIGKILL`), its run is finished the next time `playwright test` starts in the project (in the background, never delaying the new run), or when [`idiom doctor`](#doctor) or [`idiom report`](#report) runs, and announced as `Idiom recovered run <runId>, left unfinished by a stopped test run: …` with its unfinished states. A run recorded by tests in a container, or on another host sharing the project directory, is never finished from under them: Idiom cannot see those processes, so it waits until the run has shown no activity for 6 hours, then finishes it with `left unfinished by a test run on another host (<host>) with no activity for 6 hours`. A process id the system has since reused for another process does not keep a killed run waiting. Standard findings, screenshots, crops and HTML/Markdown reports support [`report`](#report), [`decide`](#decide) and person-only [`rate`](#rate). A failure lists the new finding's rule, element, measurement, suggested fix and crop path. Missing baselines do not silently accept findings.

`IDIOM_UPDATE=1 npx playwright test`, or `npx playwright test --update-snapshots`, records current findings as live baselines. Bare `--update-snapshots` and modes `all`/`changed` update; modes `missing`/`none` do not. Inspect findings before updating: this accepts them as pre-existing, rather than repairing them. Normal runs gate new findings. Commit `.idiom/baselines/live/<state>.json` under the default baseline directory. Live baselines are per state and colour scheme, not per viewport; use distinct state names for independent viewport baselines. Do not use flow `baseline record` for live states. Keep updates out of CI, and keep Playwright behavior assertions: live screenshots alone do not prove interaction coverage.

## Bare `idiom`: what to do next

Run `idiom` with no arguments when you are not sure what to type. It reads the project's state and recommends two or three commands, best first, each with a one-line reason. It runs none of them, captures nothing and writes no file.

It reads:

- whether there is an Idiom project (`.idiom/project.json`, here or in a parent directory) and whether it validates;
- which flows exist in `.idiom/flows/`;
- whether a local dev server is answering: the project's `server.readyUrl`, or, with no project, `http://localhost` on ports 3000, 5173, 4321, 8080, 8000 and 4200. Each probe is one `GET`, and all of them share a 300 ms budget;
- the Git tree: whether it is dirty, and which UI files changed since the latest report of any scope, so a `check --changed` run counts (Git is read without taking its optional locks, so even the index is left alone);
- the newest full report of each flow (partial runs are left out, as in the trend), its age, and its open blocker, major and minor findings (rejected and acknowledged ones excluded);
- which flows have no baseline;
- open conditions from unattended runs, the same ones `idiom doctor` lists.

Typical answers: no project and a server up gives `idiom quick <url>`, then `idiom init`; a project with no flows gives `idiom init --flows`; UI files changed since the last report give `idiom check --changed`, or `idiom check --changed=<report commit>` when commits landed since that report (with no base, `--changed` on the default branch sees only the uncommitted tree, so committed changes would check nothing); open major findings give `idiom fix <flow>`, then `idiom verify <flow> --spec <ticket-or-spec>`; a flow with no baseline gives `idiom baseline record <flow>`.

In a terminal it prints the list. With `--json`, or when stdout is not a terminal, it prints `{ interfaceVersion, recommendations: [{ command, reason }], signals }` and exits 0; `--project <dir>` points it at another project. The MCP tool `idiom_next` returns the same object. `idiom --help` still prints the full command list. The JSON payload is experimental ([stability](stability.md)).

## mcp

Run `idiom mcp [--project <dir>]` to expose thirty local tools over stdio. The root is the launch directory or the resolved `--project` argument. Startup needs no initialized project; configured tools validate when called. Stdout contains only protocol messages. See [mcp.md](mcp.md) for client setup, schemas, progress/cancellation and the repair handoff.

## turn-end

```sh
idiom turn-end --session <id> --json
```

Experimental and hook-facing: the Claude Code plugin's Stop hook runs it when a turn changed UI ([turn-end check](mcp.md#turn-end-check)); you rarely run it yourself. In a project with flow manifests it runs `idiom check --changed` against the app already answering at `server.readyUrl`, within `checks.turnEnd.budgetMs`, without starting a server or capturing a base. With no project it runs `idiom quick` on routes the changed files own, when a dev server answers on a common local port. It records the session's blocking rounds in `.idiom/agent-hooks/state.json` (with no project, in the plugin's data directory). `--session <id>` (1 to 256 characters) names the agent session.

`--json` prints `{ interfaceVersion, status, block, line, reason?, skipped?, findings?, reportPaths?, round?, rounds?, open?, loosened?, mode }`. `status` is `pass`, `fail`, `open`, `not-covered`, `deferred`, `skipped`, `reminder` (the check is off; the hook shows its reminder) or `idle` (nothing due). `block` is true only for `fail` within the round budget; `reason` is then the text the agent reads. `line` is the one status line, such as `idiom: FAIL 2 of 9 states` or `idiom: SKIPPED: no app answering at http://localhost:3000/; UI changes not checked`. `skipped` is `no-app`, `capture-error`, `timeout`, `busy-host`, `budget` or `not-run` (every selected state is in a flow the turn-end check doesn't run, such as one that needs its own production build). Each `findings[]` entry has `id`, `flow?`, `rule?`, `severity`, `where`, `selector?`, `measurement` and `fixedWhen[]`. Without `--json` it prints the reason or the line. It always exits `0` once it has a result; only a usage error exits non-zero.

The status line can also state a loosened check:

- `; config loosened: <path> <from> → <to> (<rules> unjudged)`: a check setting this change loosened against the base, such as `checks.centeringTolerance 1.5 → 4` (see [Gate conditions](#gate-conditions)). It is stated on every line, including skipped and deferred ones, and on a blocking line the reason adds that only a person can ratify it. It never blocks. `loosened[]` carries `{ file, path, from, to, rules }`.

Continuation Stops re-check repairs within `checks.turnEnd.rounds`; after the last allowed block the repair still gets checked, then remaining findings produce `OPEN`. Every completed attempt settles the digest captured before the check, including skipped and deferred attempts: an unchanged dirty tree does not rerun; a further edit does. Settlement is not successful check coverage. An outstanding blocker is rechecked even without a UI edit so a new acknowledgement can take effect. Accepts are repair judgments and never waive findings. Only on explicit user instruction to ship despite a finding, record `idiom decide --finding <id> --ack "User requested ship anyway" --reason "<the user's words>"`.

When the change switches the loop off itself (`checks.turnEnd.enabled: false` or `agent.hooks: false` against a base that had it on), turn end returns `reminder` with the line `idiom: turn-end check is off; config loosened: checks.turnEnd.enabled true → false (turn-end unjudged)`, and the Stop hook shows it once per session per config content in place of its reminder. A loop that was already off at the base, and `IDIOM_NO_TURN_END`, say nothing.

## hook

```sh
idiom hook post-tool-use < hook-input.json
```

Hook-facing: the Claude Code PostToolUse hook that [`idiom init`](#wire-agents-ci-hooks-and-autobuild) writes to `.claude/settings.json` runs it; you rarely run it yourself. It reads Claude Code's hook JSON on stdin and does what the plugin's PostToolUse hook does ([MCP and hooks](mcp.md)): on a UI edit it prints the hook envelope with a one-line reminder, plus the project's design brief (or, with no project, the Idiom design floor) on the first UI edit per session. Each edit is claimed once per session, so with the plugin also installed only one of the two hooks prints; it also prints nothing while an enabled Idiom plugin is installed for the project, so an older plugin and this hook never both deliver. It loads only the hook code, not the rest of the CLI, so it adds tens of milliseconds to an edit. It always exits `0` and writes nothing to stderr, including on an unsupported Node, an unknown subcommand or malformed input. `agent.hooks: false` and `IDIOM_HOOK_BRIEF=off` apply as they do to the plugin.

## quick

Start the application yourself, then point Idiom at one or more public pages from the same origin:

```sh
cd /path/to/any/uninitialized-directory
idiom quick http://127.0.0.1:3000/
```

Add explicit pages to the same command when you already know the routes; Idiom preserves their order, does not crawl links, and blocks form submission while it probes:

```sh
idiom quick \
  http://127.0.0.1:3000/ \
  http://127.0.0.1:3000/pricing \
  http://127.0.0.1:3000/contact
```

The command captures every supplied page at desktop (1440×900) and mobile (390×844) sizes in both light and dark color schemes. It runs the deterministic checks and prints the exact `report.md` and `report.html` paths. By default, the timestamped result is written beneath `idiom-quick-reports/`; use `--out <dir>` for an exact new directory.

`--json` prints `runDirectory`, `reportPath`, `htmlReportPath`, `findingsPath`, `findingCount` and `designVerdict` (the [design verdict](schemas.md#design-verdict): `pass`, `fail`, `unjudged` or `not-covered`, with every finding beyond the report's top five, judged at `major`) instead of the summary line; `counts`, `interaction` and `captureFailures` come along as experimental detail. The exit code is the same with or without it. Another skill or agent can prove the page it just produced with `npx @mattskilly/idiom quick <url> --json` and act on `designVerdict.findings`.

When the directory you run it from has no Idiom project but holds a `DESIGN.md` in the shared design-file layout (YAML front matter or fenced `yaml` blocks with `colors`, `rounded`, `spacing`, `typography` and `components`, or `##` sections listing them), quick learns its tokens and judges `token-drift` against them: colours on light captures only, since a design file states one palette, and radii, spacing and control heights everywhere. The report says `Design tokens: N learned from DESIGN.md (…)` and lists values it could not read; `--json` adds `designSource` (`file`, `tokens`, `kinds`, `components`). A missing, malformed or token-free `DESIGN.md` changes nothing.

When some captures fail, for example a screenshot that ran out of time on a slow page, the findings from the captures that succeeded are still reported, and the final line names the failed captures and what to do (`1 of 4 captures failed — page-1/mobile/dark: screenshot out of time: …`). The command exits 0. Only when no capture succeeded does it fail (exit 1) with the same list and advice. MCP `idiom_quick` follows the same rule.

### The interaction probe

Quick review also interacts with each page once, at the first selected viewport in light (the same rule configured flows use). It hovers, focuses and clicks the page's controls so the probe-based rules (dead control, duplicate entry, motion and the other temporal rules) have evidence on a page you have never configured.

- **Budget.** Each page gets 45 000 ms for the keyboard focus sweep and the click probe together, and at most 40 controls. The focus sweep may use at most a third of it. The page's own controls go before shared navigation. Change the time with `--probe-budget <ms>` (a positive integer up to 600000). Controls the budget or the cap never reached are counted in the report.
- **Static review.** `--no-probe` skips the probe entirely and gives a static review. `--probe-budget` cannot be combined with it.

Quick review targets pages you may not own, so the probe is strict:

- Only `GET`, `HEAD` and `OPTIONS` requests leave the browser. Every other method is blocked, including requests to paths that look like a development server.
- Top-level navigation to another origin is blocked. A redirect the page took on load (for example to `www.`) counts as the page's own origin.
- Form submission is vetoed, whether by a submit button, Enter, `requestSubmit()` or `form.submit()`. The page's own handlers still run, and anything they send is held to the request rule above.
- Downloads are canceled, new windows are closed, and `window.open` and `print` do nothing.
- Notification, geolocation, camera, microphone and screen-share prompts are denied.
- A page's "leave this page?" prompt is answered so the page can be reloaded between controls.
- Service workers are blocked on the probed capture, so no request bypasses these rules.
- Controls whose names look destructive (delete, remove, sign out, unsubscribe, purchase, pay and similar) are never clicked; they are counted as skipped.

The report's **Coverage and limits** section has an **Interaction** paragraph per page. It says how many controls were clicked, what was skipped and why, how many were not reached, and how many navigations, submissions, downloads, new windows, permission prompts and non-GET requests were blocked. The probe artifact in each probed tuple's `observations.json` carries the same counts as `probe.safety` ([schemas](schemas.md)). The CLI's final line ends with `probed N controls, skipped M, not probed K`, or `probe off`.

Compare one page against an intended design with `--design`, without a project:

```sh
idiom quick http://127.0.0.1:3000/pricing --design ./exports/pricing.png
idiom quick http://127.0.0.1:3000/pricing --design https://example.com/pricing
```

The value can be a local PNG, JPEG or WebP image, a local HTML file or directory, a live site URL, or a Figma frame URL. A Claude share URL counts as an HTML design. Any other HTTP(S) URL is captured as a live reference site. A Figma frame URL is fetched with `FIGMA_TOKEN` and pinned under `.idiom/designs/` beside the working directory, as in a project ([Figma frames](configuration.md#figma-frames)). `--design` compares one page, so pass a single URL. See [design comparison](configuration.md#design-comparison).

Read the final **Quick-review limits** section as part of the result. It names the fixture-dependent error and empty states, authenticated surfaces, destinations behind forms or other interactions, and product/design judgments that a public-page pass cannot cover. To cover those, run `idiom init`, declare a flow, and use `idiom review <flow>`.

Quick review requires no Idiom files, product or design documents, flow manifest, interview, Git repository, or model credentials. It deliberately refuses to run in or below a directory that already contains `.idiom/project.json`; use that project's configured flow so quick review cannot bypass its states or guidance.

## start

`idiom start` interviews you about design intent before there is UI to check. It learns from your repository first: framework, styling and component libraries, authored Tailwind/CSS/DTCG tokens, components, README copy, filesystem routes, themes and any stated accessibility target. It runs offline without a model, browser or dev server. Missing signals stay open; unreadable token sources are reported as limitations.

It shows learned facts with their source paths, then asks every remaining question together (at most nine): audience, desired outcome, feel in three words, density, references to emulate, anti-references, brand constraints, accessibility and themes. Every question has a recommendation and its reason. Facts already answering a question are not asked again.

On a terminal, answer the numbered questions, then enter a blank line. `all recommended` accepts all recommendations; numbered answers override individual recommendations:

```text
all recommended
3: calm, exact, quiet
5: Example Editor | https://example.com | the calmest toolbar we know
```

For chat and scripts, first print the interview without writing:

```sh
idiom start --json
```

Relay all questions and recommendations to the person at once. Save their reply verbatim to a file, then complete the interview:

```sh
idiom start --answers reply.txt --json
```

Plain-text replies accept `3: answer`, `3. answer` or `3) answer`; following unnumbered lines continue that answer. JSON replies accept question numbers or stable ids:

```json
{"all":"recommended","answers":{"feel":"calm, exact, quiet","4":"compact"}}
```

Without `all recommended` (or `"all":"recommended"`), every asked question needs an answer. Unknown questions, empty answers and incomplete replies exit 1 before writing. Numbers refer to the current filtered interview; use ids when repository facts might change between the two commands. `--project <dir>` targets another repository; `--answers` paths resolve from the invoking directory. Without a terminal or `--answers`, the command only prints the interview.

The result is PRODUCT.md, DESIGN.md with learned tokens and the usual rule sections, and one `intent` record per answer in `.idiom/decisions.jsonl`. Each record cites the question, number and answer; each document cites its answers or learned sources. This does not generate UI or configure capture.

Files are treated in four ways:

| State | Behavior |
| --- | --- |
| `missing` | Create the document. |
| `scaffold` | Replace an untouched `idiom init` template. |
| `managed` | Update start's hashed region; keep everything appended after its marker, including rulings. |
| `edited` | Preserve human edits and skip that document's questions. |

A second interview offers to revise: recorded answers become the recommendations. `all recommended` leaves unchanged documents and decisions alone. Answer a number differently to revise that answer and append one intent record. Recorded answers take precedence over newly learned facts. With two human-owned documents, start reports `existing` and writes nothing.

Commit PRODUCT.md, DESIGN.md and `.idiom/decisions.jsonl`. Continue with `idiom init` for setup and flows; if token sources were learned, `idiom system --learn` can turn them into measured system rules. The command and JSON interview are experimental.

## init

### Hand setup to your coding agent (recommended)

```sh
idiom init                          # scaffold, then offer to launch Claude Code or Codex
idiom init --agent claude-code      # launch that agent without asking
idiom init --print-setup-prompt     # print only the prompt, for any other agent
```

Scaffolding is the easy part; the work is writing the server command, seed steps and a first flow. After scaffolding, an interactive `idiom init` hands that work to the coding agent you already use. It checks whether `claude` (Claude Code) or `codex` (Codex) runs here by calling `<cli> --version` through the same process transport critique uses. The project's configured critique provider (`model.provider`, then `model.fallback.provider`) is tried first; otherwise Claude Code is. If one is usable, init asks `Hand the rest of setup to <agent> now? [y/N]` and, on yes, starts that agent's interactive session in the project with the setup prompt as its first message. When it exits, confirm with `idiom init --validate`; the agent's exit code is reported but never fails init.

If no agent is usable, or you decline, init prints the same prompt between `----- BEGIN IDIOM SETUP PROMPT -----` and `----- END IDIOM SETUP PROMPT -----`, ready to paste into any coding agent.

- `--agent claude-code|codex` launches that agent without asking (the flag is the consent). If it is not usable, init prints why and the prompt, then exits 1; the scaffold is still written.
- `--no-agent` leaves out the agent step entirely and prints a one-line hint.
- `--yes` never launches an agent unless `--agent` is also given; without it, init prints the prompt instead. A non-interactive run (no TTY) behaves the same way.

Last, an interactive init asks once whether to send anonymous usage reports to the Idiom maintainers, and stores the answer as `report` in `.idiom/project.json`. `--yes` and a non-interactive run never ask, and with no answer nothing is sent. See [Reports to the maintainers](architecture.md#reports-to-the-maintainers).
- `--print-setup-prompt` prints only the prompt and exits, without scaffolding; it works in an uninitialized directory and cannot be combined with other init options.
- A launched agent runs with `IDIOM_SETUP_AGENT=1`, so an `idiom init` it runs never offers again.

The prompt is versioned with the CLI (its title names the Idiom version) and repository-aware: it lists what Idiom found — package manager, relevant `package.json` scripts (credentials redacted), frameworks, the current `server` config and whether it is still the scaffold default, existing flows and routes found by `--flows`, seed scripts and fixtures, an example env file by name only, and whether `PRODUCT.md` and `DESIGN.md` are untouched or human-edited. It never includes env file contents or `server.env` values. Its steps are: start the app (server command, port, `readyUrl`); seed data and test accounts from the repository's own scripts and fixtures, never real credentials; find routes with `idiom init --flows`; write a first flow of 3–8 states with stable selectors; and fill `PRODUCT.md` and `DESIGN.md` from the repository. It ends at `idiom init --validate`: the agent must keep going until that prints `ready`, and otherwise report the exact `not ready` and `Fix` lines as the remaining problem rather than claim success. The agent is told never to disable or weaken checks, edit rules or decisions to silence findings, commit, push or open pull requests.

Agents that use Idiom through MCP get the same prompt from `idiom_setup_prompt` and the same verdict as `init --validate` from `idiom_ready` (see [mcp.md](mcp.md)).

## Initialize a project

From the unrelated application you want to inspect:

```sh
cd /path/to/app
git rev-parse --verify HEAD
idiom init --yes
```

The Git check must print a commit. A plain directory, an uninitialized repository, or a repository with no commits can be initialized and validated, but cannot be captured; make its first application commit before continuing. Later uncommitted application or Idiom configuration changes are allowed and are recorded as a dirty source state.

To set up by hand instead of with an agent (add `--no-agent` to leave out the printed prompt), edit `.idiom/project.json` and define a flow; both files are described in [configuration.md](configuration.md#project-file). Validate and capture the first flow end to end:

```sh
idiom validate home
idiom capture home
```

A successful web or Electron capture writes the same `baseline.md`, screenshots, DOM, accessibility results, observations, console output, and metadata beneath a new `.idiom/reports/<run>/` directory. Review, decisions, tickets, and verify consume both target kinds unchanged.

Initialization creates `PRODUCT.md`, `DESIGN.md`, and `.idiom/` with project configuration, flow/reference directories, rules, an empty decision log, empty `finding-names.json` and `ruling-names.json` registries, and a gitignored reports directory. The registries and decision log are shared project memory and should be committed; only `reports/` is ignored. It also installs the conversational skill directory at `.agents/skills/idiom/` — `SKILL.md` plus the `init.md` guided-initialization procedure it loads on demand — and links `.claude/skills/idiom` to that canonical copy. It compares every existing scaffold file before writing:

- Identical files are left alone.
- `--yes` accepts template defaults but never overwrites a differing file.
- Without `--yes`, each differing file requires an explicit affirmative confirmation before replacement.

That makes `idiom init --yes` safe and idempotent in scripts and CI.

When `.idiom/project.json`'s viewports jump from a phone straight to a desktop, init's summary ends (before `Next: idiom init --validate`) with one suggestion to add a tablet viewport, for example `Suggestion: viewports skip from phone (mobile 390px) to desktop (desktop 1440px); add a tablet viewport such as { "name": "tablet", "width": 768, "height": 1024 } (or 1024 wide) to viewports in .idiom/project.json.` The default viewports (desktop 1440 and mobile 390) are unchanged, so a fresh project gets the suggestion; [`init --validate`](#check-that-setup-is-done) repeats it until a viewport between 640 and 1199px wide is configured.

To start a flow from your routes, configure `.idiom/project.json` and run the app
at `server.readyUrl`, then run:

```sh
idiom init --flows --yes
idiom validate site
idiom capture site
```

Interactive `idiom init` also offers route generation; plain init with
non-interactive stdin skips the offer. Accepting it discovers Next.js App/Pages routes, Astro pages (`.astro`, `.md`,
`.mdx`, `.html`), `/sitemap.xml` (including sitemap indexes), and rendered
same-origin links, with at most 30 page paths admitted by the link crawl. Sitemap
and filesystem routes are independent of that cap. Filesystem discovery skips
underscore-prefixed files and directories, declarations and non-page modules
such as Astro endpoints. It writes
`.idiom/flows/site.json`, using the project's viewport names and color schemes.
`--flows --yes` preserves a differing existing site flow; rerun interactively to
approve replacing that file. Other authored flows are preserved.

Generation also proposes a [surface kind](configuration.md#surface-kinds) for
each route: `/` and marketing paths such as `/pricing` propose `persuade`,
`/docs`, `/help` and similar paths propose `read`, and app paths (`/app`,
`/settings`, `/dashboard`, …) and routes that redirect to a sign-in propose
`operate`. It prints the proposal as `Proposed surface kinds for
.idiom/flows/site.json (flow: <kind>):`, one `<route> → <kind> (<reason>)` line
per route. In a terminal it then asks `Write these surface kinds to
.idiom/flows/site.json? [y/N]`; declining writes the flow without them. With
`--yes`, or when no one can answer, it writes them and ends with `Edit
surfaceKind in .idiom/flows/site.json to change any of these.` The flow takes
the most common kind and states that differ carry their own. A rerun over a
file that already matches, with or without the kinds, changes nothing and asks
nothing. For projects
with multiple surfaces, pass `--surface <declared-id>`; a sole surface is selected
automatically.

Generation visits the configured running local app; it does not build or start
it, execute setup, or call a model. Offline discovery still produces filesystem
states and explicit unverified notes. Confirmed live failures, including HTTP
404 and non-HTML responses, are omitted from states and retained as diagnostic
TODOs with their sources and reasons. Dynamic templates need an observed,
verified example URL; unresolved templates are TODOs in `intent` and init output,
never literal bracket URLs. Redirects to successful HTML login destinations
produce states at their original
URLs, with `TODO: requires setup` descriptions and instructions in `intent`.
Add your real authentication or fixture command to the flow's `setup` array,
then validate and capture again. Generated `expect.path` guards fail capture if
a protected route still lands on login. The guard tolerates canonical trailing
slashes while requiring the same route and capture origin. Generation does not
infer credentials, menus, dialogs, or other interaction states; add those manually or with `learn`.
Partial discovery and its limits are printed and retained in the flow.

The two named skill entries are collision-safe: an existing file, directory,
custom skill, or differently targeted symlink is preserved without a prompt,
even with `--yes`. Unrelated sibling skills are never changed.

### Propose flows from your Playwright tests

If your Playwright tests already reach the screens that matter, let them write your flows:

```sh
idiom init --from-playwright        # prints the proposed flow files; asks before writing
idiom init --from-playwright --yes  # writes them
idiom check account
```

It needs an initialized project (`.idiom/project.json`; otherwise it stops with `run idiom init first`) and `@playwright/test` installed beside `@mattskilly/idiom`. It runs your tests once, `playwright test --retries=0 --update-snapshots=none` with Idiom’s reporter added alongside your configured reporters, and records a checkpoint at every:

- `test.step`, when the step ends;
- `expect(page).toHaveScreenshot(...)` or `expect(locator).toHaveScreenshot(...)`;
- `expect(page).toPassIdiom(...)`.

Each checkpoint records the page URL, the viewport, the test title and the step path. Checkpoints and actions inside retrying assertions such as `expect(async () => { ... }).toPass()` are included, as are checkpoints in hooks. During this run, `toHaveScreenshot` and `toPassIdiom` pass without comparing snapshots or judging, so the run writes no snapshots and no Idiom runs. Your configured reporters, including their options, still run during discovery.

Only tests that import from Idiom's entry contribute checkpoints:

```js
import { test, expect } from "@mattskilly/idiom/playwright";
```

Tests extended with `test.extend` keep checkpoint instrumentation. When composing fixtures, import `mergeTests` from the same Idiom entry.

Steps and screenshots in tests that import `@playwright/test` directly are listed as skipped, with that hint.

Checkpoints are grouped by test file into one flow per file (`tests/account.spec.ts` → `.idiom/flows/account.json`). Each checkpoint becomes a state with a `url`, a description (`<test title> › <step path>`) and `expect.selectorPresent: ["main"]`. State ids come from the `toPassIdiom` state, the screenshot name without its extension, or the step title; a clash adds the test title, then `-2`, `-3`. A URL on the test's `baseURL` is written as a path. Checkpoints inside shared helpers stay in the owning spec's flow, with a separate state for each assertion site and generated test case. Only the first occurrence at the same site within one test is kept. With several Playwright projects, the first project's copy of each case and checkpoint is kept.

A checkpoint the test reached only after acting on the page (signing in, clicking, filling a form, evaluating JavaScript that may change page state, or a `storageState` set at project, file or suite level) gets [`source.playwright`](configuration.md#playwright-sourced-states): `"<file>:<line>"`, relative to the Playwright config. `source.playwright` points to the actual checkpoint, including one inside a helper. `source.test` records the owning test declaration as another `"<file>:<line>"`, and `source.testId` records Playwright's owning test ID, so hook checkpoints and generated cases sharing a declaration line replay the correct test. `idiom check` reaches such a state by running that one test once, up to the checkpoint, and capturing the test's own page there at each of the flow's viewports and color schemes, instead of replaying the steps as JSON. `idiom check` still starts or reuses the server in `.idiom/project.json`; the test uses its own `baseURL` and `webServer`, so point both at the same app.

The proposal is printed as a diff per flow file, with validation, skipped steps, failed tests and notes (for example a test viewport no project viewport matches). Nothing is written until you confirm in a terminal or pass `--yes`; without either it ends `Nothing written; rerun with --yes to apply.` A proposal that does not validate writes nothing. Rerunning after your tests change proposes a diff: a re-proposed state gets only its `url`, `description` and `source` refreshed, new checkpoints are appended, and no state is removed, so masks and other hand edits stay. With several project surfaces, pass `--surface <id>` for new flow files. `--from-playwright` cannot be combined with `--flows`, `--validate`, `--wire`, `--dry-run`, `--print-setup-prompt`, `--agent` or `--no-agent`.

### Wire agents, CI, hooks and Autobuild

```sh
idiom init --wire                      # wiring only, on an initialized project
idiom init --dry-run                   # print the plan; change nothing
idiom init --wire --yes                # apply the default plan without a prompt
idiom init --wire --git-hook --nightly --design-review
idiom init --wire --advance-baseline   # GitHub job: advance the baseline on every merge
idiom init --wire --skip-wiring github --skip-wiring claude
```

After scaffolding (and after any flow generation, so the plan sees new flows),
`idiom init` detects where the project builds UI and prints one plan. It looks
for `autobuild.toml`, `.github/workflows/`, `.husky/`, `lefthook.yml`,
`AGENTS.md`, `CLAUDE.md` and `.cursor/`, and notes whether `claude` and `codex`
are on `PATH` (found on `PATH` only; neither is run). The plan lists every
surface it will wire with the exact diff, and every surface it found but will
leave, with the reason. In a terminal you can change the selection first; then
one question, `Apply all selected wiring shown above? [y/N]`, applies all of it
or none of it. `--yes` applies the displayed default plan without asking; with
`--wire` (or `--dry-run`) that plan includes the Autobuild rows a prompt would
offer, so `idiom init --wire --yes` wires Autobuild with no terminal. A plain
scaffold `idiom init --yes` leaves the Autobuild rows unselected. A
noninteractive `--wire` run without `--yes` prints the plan, changes nothing and
ends with `Apply the offered wiring without a prompt: idiom init --wire --yes`.
`--dry-run` prints the same plan and creates nothing at all, not even the
scaffold; it wins over `--yes`.

`--wire` runs only this step on a project that already has
`.idiom/project.json`: no scaffold, skill, flow, learning or agent setup. On an
uninitialized directory it stops and tells you to run `idiom init` first. It
cannot be combined with `--flows`, `--surface`, `--agent` or `--no-agent`, and
none of the wiring flags combine with `--validate` or `--print-setup-prompt`.

| Surface (`--skip-wiring` id) | Default | What it writes |
| --- | --- | --- |
| `agents` | on | A marked **Design QA (Idiom)** section in `AGENTS.md`, created when absent |
| `claude` | on when `CLAUDE.md` exists | The same section in `CLAUDE.md`; a `CLAUDE.md` link to `AGENTS.md` is covered by `AGENTS.md` |
| `claude-hook` | on | A Claude Code PostToolUse hook in `.claude/settings.json` that runs [`idiom hook post-tool-use`](#hook): the design brief or floor on the first UI edit, without the plugin (below) |
| `cursor` | on when `.cursor/` exists | `.cursor/rules/idiom.mdc` with `alwaysApply: true` and the same section |
| `github` | on when `.github/workflows/` exists | `.github/workflows/idiom.yml` (below) |
| `husky` | off; `--git-hook` | A marked `idiom check --gate --fail-on blocker` step at the top of `.husky/pre-push` |
| `lefthook` | off; `--git-hook` | A marked `pre-push` command (or job) running the same check in `lefthook.yml` |
| `autobuild-gate` | offered at a prompt; applied by `--wire --yes` | The UI gate described below |
| `autobuild-baseline` | offered at a prompt; applied by `--wire --yes`; an existing step stays selected | A finalize check step running `idiom baseline advance --fetch`, so the gate's baseline advances as builds land ([configuration](configuration.md#autobuild)) |
| `autobuild-verifier` | off; choose it at the prompt | The optional finding verifier described below |
| `autobuild-plan` | offered at a prompt when installed; applied by `--wire --yes`; managed sections refresh | UI context, Idiom design exports and expected checks in `ab-plan` |
| `autobuild-implement` | offered at a prompt when installed; applied by `--wire --yes`; managed sections refresh | UI checks and authorized repairs before finishing `ab-implement` |
| `autobuild-code-review` | offered at a prompt when installed; applied by `--wire --yes`; managed sections refresh | Compare changes against Idiom design asset criteria in `ab-code-review` |
| `autobuild-planner` | offered at a prompt when installed; applied by `--wire --yes`; managed sections refresh | Autobuild 2: name the flows, states, designs and gate a UI plan must meet, under `## Repository Customizations` in `ab-planner` |
| `autobuild-coder` | offered at a prompt when installed; applied by `--wire --yes`; managed sections refresh | Autobuild 2: read the design before editing UI and run the gate before finishing, under `## Repository Customizations` in `ab-coder` |
| `autobuild-tester` | offered at a prompt when installed; applied by `--wire --yes`; managed sections refresh | Autobuild 2: run the gate and compare each changed state with its design, under `## Repository Customizations` in `ab-tester` |
| `autobuild-code-reviewer` | offered at a prompt when installed; applied by `--wire --yes`; managed sections refresh | Autobuild 2: compare UI changes with the design and confirm the gate passed, under `## Repository Customizations` in `ab-code-reviewer` |
| `autobuild-landing` | off; `--design-review` | A consent rule `label = "design-review"`, `mode = "consent"` before your other merge rules: tickets labeled design-review wait for a person before merging. `[[merge]]` on Autobuild 1.1+, scoped with `paths` to the project's UI globs on 1.8+; `[[landing]]` on older or undetected versions ([configuration](configuration.md#autobuild)) |

The Design QA section tells every agent to run `idiom brief triage
"<request>"` before speccing UI, read `idiom context` (project law first, then
the Idiom design floor) before writing UI, run `idiom check --changed` after changing UI, and not call a UI task
done while blocking findings remain. It replaces the older two-line brief
instruction offer. An earlier unmarked brief line is left exactly as it is;
remove it by hand if the section makes it redundant.

The workflow has two jobs. On `pull_request` it checks out the PR head and
runs the published Action (`mattskilly/idiom@main`; pin a commit SHA if you
prefer) on the **first** flow in `.idiom/flows` by filename. On `push` to the
default branch it installs the published CLI and runs
`idiom check <flow> --all --fail-on major` for **every** flow, failing if any
fails and uploading reports. With the optional nightly schedule (`--nightly`,
03:17 UTC) a third job runs [`idiom nightly`](#nightly) with
`--tracker directory --out .idiom/reports/nightly`: new findings since each
baseline become ticket proposals in the uploaded reports, and
`.idiom/filed-tickets.json` is restored and saved with `actions/cache` so each
night proposes only what is new. A runner has no tracker CLI or credentials;
to file into a tracker from CI, install `ab`, give the job its token, and drop
`--tracker directory`. With `--advance-baseline` (or `advance` at the prompt) a
`baseline` job runs on each default-branch push: `idiom baseline advance
--target <pushed sha> --commit-file`, then it commits `.idiom/baselines/` and
pushes. It needs `contents: write` and a branch that lets
`github-actions[bot]` push ([configuration](configuration.md#github-action)). The default
branch comes from the local `refs/remotes/*/HEAD`; when none exists, pushes to
any branch start a run that skips unless it is the repository's default branch.
The dependency install command follows your lockfile and `packageManager`
(bun, pnpm, yarn or npm) and is shown in the plan; when it cannot be
determined, the workflow is not offered and the plan says what is missing. A
repository with no flow fails the workflow with a setup instruction rather than
passing empty.

Hooks are never installed without `--git-hook` or a selection at the prompt;
init does not install husky or lefthook, run `lefthook install`, or touch
`core.hooksPath`. With both managers present, `--git-hook` needs a choice: pick
one at the prompt, or exclude the other (`--git-hook --skip-wiring lefthook`).
The nightly schedule, the baseline job, the landing rule and hooks stay off under bare `--yes`.
Every plan also ends with a crontab line and the `idiom nightly --print-schedule
launchd` command, for running the nightly check on a machine instead of in CI;
nothing is written for them (see [nightly](#nightly)).

The `claude-hook` row adds one entry under `hooks.PostToolUse` in
`.claude/settings.json` (created when absent) and keeps every other setting and
hook. Its command is the same on every machine, so the file can be committed:
it runs `node_modules/.bin/idiom` under `$CLAUDE_PROJECT_DIR`, else `idiom` on
`PATH`, else `npx --no-install @mattskilly/idiom` (an installed or cached
package only; it never downloads), and prints nothing, exiting 0, when none is
found. It delivers what the plugin's PostToolUse hook does ([MCP and
hooks](mcp.md)); with both installed, each edit is delivered once. With
`agent.hooks: false` in `.idiom/project.json`, the row removes Idiom's entry
instead. The command needs a POSIX shell (Claude Code's on macOS and Linux, Git
Bash on Windows).

Every write is a marked section: `<!-- idiom:wiring:<name>:begin -->` /
`<!-- idiom:wiring:<name>:end -->` in Markdown, `# idiom:wiring:<name>:begin` /
`# idiom:wiring:<name>:end` in YAML, TOML and shell. Reruns replace only the
marked section and leave every other byte alone; a second run with no changes
writes nothing. JSON has no comments, so `.claude/settings.json` carries no
markers: Idiom's entry is the one whose command runs `idiom hook
post-tool-use`, a rerun updates only that entry, and a file that is not plain
JSON (comments included) is protected. A hand-formatted settings file is
rewritten with standard JSON spacing, which the diff shows. An existing unmarked `idiom.yml` or `idiom.mdc`, a foreign
`idiom` lefthook command, malformed markers, a symlinked destination, or a shape
init cannot patch narrowly is reported as protected and left untouched, without
blocking the other surfaces. Skipping a surface leaves it byte-identical; it
does not remove earlier wiring. Surfaces Idiom already manages (a marked hook,
landing rule or nightly schedule) stay selected on reruns; deselect them at the
prompt to stop updating them. If a file changes between the preview and the
confirmation, nothing is written; rerun `idiom init --wire`. These refusals,
like `idiom init --wire` without an initialized project or conflicting wiring
flags, print the cause and a `Fix:` line and exit 2 (see
[Exit codes and setup failures](#exit-codes-and-setup-failures)).

To remove wiring by hand, delete each marker pair and the lines between them.
Delete `.github/workflows/idiom.yml`, `.cursor/rules/idiom.mdc` or a created
`.husky/pre-push` only when nothing of yours remains in it. In
`.claude/settings.json`, delete the `hooks.PostToolUse` entry whose command
runs `idiom hook post-tool-use`, or set `agent.hooks: false` and rerun
`idiom init --wire`, which removes it. A lefthook
`pre-push:` or `commands:` line that init added sits inside the markers and goes
with them. Removing wiring never touches the scaffold, skills or the Autobuild
gate below.

The agent setup prompt lists the detected surfaces and which were wired or
left, and tells the agent to keep left surfaces off (`--skip-wiring`) when it
reruns init. MCP `idiom_init` never applies wiring: it returns the detected
plan under `wiring` and points the human to `idiom init --wire`.

If the repository root contains `autobuild.toml`, an interactive run offers the
UI gate as the `autobuild-gate` row of the same plan. On Autobuild 2 it adds
`"idiom check --gate --fail-on major --deferred warn"` as the last entry of
`[verify].commands` and, when `[commands].setup` is absent, the detected
dependency install command as `setup`. It installs no skill, and a personal
`.autobuild/autobuild.toml` is reported as unavailable with the line to add
([configuration](configuration.md#autobuild-2)). On Autobuild 1.x it adds
`[commands].idiom-check = "idiom check --gate --fail-on major --deferred warn"`,
selects `idiom-check` once in `[verify].steps`, and adds a `kind = "check"`
step referencing that command, without a `paths` filter. Gate-only setup
installs no verifier skill and requires no detected flow. Invalid or ambiguous
TOML and foreign command/step ownership produce a complete manual addition;
ordinary scaffolding still completes. Current reruns report it as unchanged.
`idiom init --yes` reports gate availability without applying it.

The optional finding verifier (`autobuild-verifier`) is for projects that use
Idiom-originated tickets. When you select it, init offers each detected flow by
name in deterministic order, then the plan previews its command,
project-derived paths, `.agents/skills/idiom-verify/SKILL.md` and relative
`.claude/skills/idiom-verify` link. No flows or invalid manifests leave the gate
available and explain how to retry. Unknown applicability uses `paths = ["**"]`.
The verifier's configured command names the selected flow; the generic skill
reads and validates it from the actual TOML and runs it once.

An existing `idiom` skill, or a wired `idiom-verify` skill, whose bytes
differ from the installed templates is never replaced and never prompts.
Init hands it to the same decision as [`idiom upgrade`](#upgrade), with model
resolution off: an untouched older copy is `adopted`, independent local edits
are `merged`, and overlapping edits are left untouched and reported
`conflicted`, with the conflict preview and a pointer to `idiom upgrade`.
Init prints those results under `Existing skills upgraded in place` using the
same per-skill summary and outcome words, and its exit status is unchanged.

### Write a CI job for any provider

```sh
idiom init --ci gitlab      # adds Idiom's job to .gitlab-ci.yml
idiom init --ci circleci    # creates .circleci/config.yml
idiom init --ci bitbucket   # creates bitbucket-pipelines.yml
idiom init --ci generic     # writes scripts/idiom-ci.sh for any other CI
```

`--ci <provider>` writes one CI job and nothing else. The job installs Idiom and its browser pinned to the installed versions, installs your app's dependencies, runs `idiom check --gate --fail-on major --deferred warn` against the change's merge base, writes a [Markdown summary](#gate-a-build) and keeps `.idiom/reports/` as the job's artifact. Idiom prints the file as a diff and asks first; `--dry-run` only prints it and `--yes` writes it without a prompt. It combines with no other init option.

The job sits between `idiom:wiring:ci-<provider>` markers, and rerunning the command replaces only those lines, which moves the version pins. GitLab's job is appended to an existing `.gitlab-ci.yml` without changing anything else in it; a `spec:` header document before `---` is kept as it is, and a trailing `...` stays last. When a GitLab file can't be edited safely (more documents, invalid YAML, or an `idiom` job Idiom did not write), Idiom says why, prints the job to add by hand and exits 1. A CircleCI or Bitbucket file that Idiom did not write is left unchanged: the job is printed to add by hand and the command exits 1. See [Run Idiom in any CI](https://idiom.build/docs/run-idiom-in-any-ci) for each provider's file, base variable and caveats. An `IDIOM_BASE` that is not a commit in the clone stops the job with exit 2 and a message naming it, before any check runs; it never falls back to the merge base.

### Check that setup is done

```sh
idiom init --validate
idiom init --validate --flow site --json
```

`idiom init` ends with `Next: idiom init --validate`. `--validate` is the noninteractive readiness check: it creates and changes nothing. It runs `idiom validate` across every flow in `.idiom/flows`, then one `idiom doctor` boot of the first flow (in filename order) or the flow named by `--flow <id>`, and prints both results. When every step passes, the last line is `ready` and the exit code is 0. Otherwise stderr holds two lines, `not ready: <first problem>` and `Fix: <what to do>`, and the exit code is 2 (see [Exit codes and setup failures](#exit-codes-and-setup-failures)). Doctor warnings such as a dirty tree do not block readiness. Before the verdict it prints the [Where Idiom runs](#where-idiom-runs) section, even when validation failed, and that section never affects readiness. When the configured viewports jump from a phone (narrower than 640px) to a desktop (1200px or wider) with nothing in between, it then prints a suggestion to add a tablet viewport, 768 or 1024 wide, before `ready`; a suggestion never affects readiness, and the default viewports are unchanged.

- In a directory with no `.idiom/project.json` here or above, it prints `not ready: Idiom is not initialized here (…)` and `Fix: run idiom init`.
- A project with no flow manifest yet (plain `idiom init --yes` authors none) prints `not ready: .idiom/flows: no flow manifests found` with the fix to generate one with `idiom init --flows --yes` or author `.idiom/flows/<id>.json`.
- A manifest or project error names the file and field, as `idiom validate` does, and no server is started.

`--json` prints `{ ready, validate, doctor, surfaces, suggestions }`: `suggestions` is a list of advice lines such as the tablet viewport suggestion (empty when validation failed), `surfaces` is the [Where Idiom runs](#where-idiom-runs) report, `validate` is `{ ok: true, projectDirectory, flows: [{ id, file }] }` or `{ ok: false, failure }`, and `doctor` is the [`idiom doctor --json`](#doctor) report, or `null` when validation failed. `--validate` cannot be combined with `--yes`, `--flows`, `--surface`, `--agent`, `--no-agent` or `--print-setup-prompt`; `--flow` and `--json` apply only with `--validate`. Note that `--flow <id>` (one flow to boot) is distinct from `--flows` (generate a site flow). The MCP `idiom_init` tool ends with `Next: idiom_ready` instead; `idiom_ready` returns the same report and verdict as a tool.

### Use the conversational skill

Start Claude Code in the initialized repository and invoke:

```text
/idiom init
/idiom [flow]
/idiom verify <flow> <ticket-or-spec>
```

The normal form validates and captures each selected flow, reviews the immutable
capture, shows each finding with its available screenshot evidence, asks for
accept/reject judgment and reasons, records decisions, and emits newly accepted
findings as triage tickets. It also presents a paste-ready instruction for each
accepted finding as an optional handoff to another coding tool. It does not edit
product code, apply or send an instruction, promote tickets, or start a build
dispatcher. The `verify` form is the later, post-implementation continuation and
delegates to `idiom verify <flow> --spec <ticket-or-spec>`.

### Guided initialization

`/idiom init` is the collaborative interview that turns the scaffold into real
product truth in under fifteen minutes. It scaffolds with `idiom init --yes`,
then mines the repository first — design tokens and theme stylesheets, global
and component CSS, the component directory, existing design documentation, the
UI framework and its user-facing surfaces, and the product's own copy — so it
asks only the questions the code cannot answer: who the surface is for, what
must be obvious in seconds, what observable outcome means it is working, and one
to three links or screenshots of design you are after plus one to three you
dislike. Offered links and images become managed references and anti-references
through `idiom reference add`, so the answers end up as enforceable imagery
rather than adjectives. Every claim written into `PRODUCT.md` and `DESIGN.md`
carries its source — a repository path, a managed reference name, or the
interview itself — and anything without one is written as an explicit unknown.

Both files come back for your correction before they are treated as
authoritative, and a file that already differs from the template is never
overwritten without your explicit approval. The procedure ships as `init.md`
beside the skill; `idiom init --yes` remains the unchanged non-interactive path
for scripts and CI.

`.agents/skills` is the shared canonical location for compatible agent
harnesses; `.claude/skills` is Claude Code's project discovery path. If Claude
Code was already running when the top-level skills directory was first created,
restart the session so `/idiom` is discovered.

## upgrade

```sh
idiom upgrade [--project <dir>] [--no-agent] [--no-self-update] [--dry-run] [--json] [--yes] [--skip-wiring <surface>]
```

Update the Idiom CLI, then merge its skill templates into a project (the skill
merge since 0.16.0). Without `--project`, an initialized ancestor is selected, with
the current directory as fallback. Only already-installed or pristine-tracked
`idiom-verify` skills participate; Autobuild detection alone grants no install.

After any CLI self-update handoff, upgrade offers the same gate diff and legacy
verifier migration as init. The old `ab-verify-idiom` directory, owned discovery
link, pristine directory and manifest keys move to `idiom-verify`. Only the live
frontmatter identity changes during the move; local body edits/support files
and historical baseline bytes, versions and digests survive. Every live legacy
`[verify.<name>].skill` reference changes in the preview, retaining its logical
step name, flow and paths. A recognized released untracked copy recovers its
real historical base; unknown customized content moves without invented
provenance and remains reported for manual resolution. Normal three-way skill
upgrades follow the move. Collisions/protected entries require manual recovery.
Declining migration leaves the legacy copy outside automatic skill upgrades.

An interactive upgrade of a project that has never answered asks once whether
to send anonymous usage reports to the Idiom maintainers, after its other
output, and stores the answer as `report` in `.idiom/project.json`. `--yes`,
`--json`, `--dry-run` and a non-interactive run never ask. See
[Reports to the maintainers](architecture.md#reports-to-the-maintainers).

`--dry-run` reports proposed wiring/moves with no writes, link changes or model
calls. `--yes` applies every offered change without prompting (the gate and its
skill, the baseline finalize step, the brief instruction and any path-unsafe
state id rename), printing the same
exact diffs a prompt would show; `--dry-run` wins over `--yes`. `--skip-wiring
<surface>` takes init's surface ids and leaves `autobuild-gate`,
`autobuild-baseline`, `agents`, `claude` or `claude-hook` alone; the other ids are accepted
and change nothing here. Without `--yes`, `--json` and noninteractive runs never
prompt or apply config/migration changes, and a human-readable run that left
wiring unapplied ends with `Apply the offered wiring without a prompt: idiom upgrade --yes`.
A path-unsafe state id is renamed before the gate is wired, everywhere the
id is keyed, with the old id kept in the state's `formerIds`
([flows](configuration.md#flows)); the report's optional `stateIds` carries
the renames, the files and the diff.
On a project that runs Autobuild 1.1 or later, upgrade also rewrites a
finding verifier's `--spec .ab/spec.md` to `--spec ${AB_CONTEXT_DIR:-.ab}/spec.md`
(in the gate's diff, keeping its flow and paths) and offers to move an
Idiom-written `[[landing]]` design-review rule to `[[merge]]`, with UI `paths`
on 1.8 or later. It prints `Autobuild merge rule: <kind>` and the diff;
`--dry-run` shows it, `--yes` applies it, and `--skip-wiring autobuild-landing`
leaves it alone. Hand-written rules are never touched (run `ab upgrade` to
rename those).
Upgrade also adds (or brings current) the Claude Code hook in
`.claude/settings.json`, as init's `claude-hook` row does, or removes it under
`agent.hooks: false`. It prints `Claude Code hook: <kind>` and the diff;
`--yes` applies it, and `--skip-wiring claude-hook` leaves it alone.
The report adds optional `autobuild`, `baselineAdvance`, `mergeRule` and `claudeHook` with `kind` (a
skipped surface reads `skipped`) and the `diff` and `migration` previews when
available; manual outcomes name the reason and complete addition. Existing skill
reports and conflict exits still apply.

**First, the CLI.** For a global `npm install -g` or `bun add -g` install,
`idiom upgrade` reads the registry's `latest` (a fresh read, up to 10 seconds,
never the notice's cache). When a newer stable release exists it runs
`npm install -g @mattskilly/idiom@<latest>` or `bun add -g @mattskilly/idiom@<latest>`,
checks that the replaced package reports `<latest>` from `--version`, prints
`Updated the Idiom CLI <old> → <new> (ran: <command>).` and re-runs the new
package's `idiom upgrade` with the same arguments and `IDIOM_SELF_UPDATE_HANDOFF=1`.
That fresh process merges skills with the new templates and never self-updates
again; its exit code is `idiom upgrade`'s exit code.

Every other install leaves the CLI alone and still merges skills. A plugin,
`npx` or `bunx` install prints one line with its [update command](#update-notices)
when a newer release exists. A source checkout prints
`git pull && bun install --frozen-lockfile && bun run build`, and an install
Idiom cannot identify (usually a project dependency) prints
`npm install --save-dev --save-exact @mattskilly/idiom@latest`; neither makes a
network request. The [update-notice off switches](#update-notices) also turn
the registry read off, with one line saying so. Offline, a timeout or a registry
failure prints one line saying the CLI version could not be checked, and the
skills merge anyway.

If the package manager fails, or the replaced package reports a different
version, `idiom upgrade` exits 1 before touching any skill, naming the command
(and, after a version mismatch, the command that reinstalls your previous
version). A failed install leaves the existing CLI in place.

**Project files.** Before the skill merge, upgrade brings each versioned
`.idiom/` file (`project.json`, `rules.json`, baselines, briefs and the rest
[listed in stability](stability.md#format-versions-and-upgrade)) to the format
the installed release writes. A current file is only read. An older one is
migrated after its original is copied to `.idiom/backups/upgrade-<stamp>/`.
Logs are never rewritten. The text report adds a `Project files: …` line with
counts, then one line per file that is not current (`migrated`, `kept`,
`refused`, `skipped` or `failed`); `--dry-run` prints `would migrate` and
writes nothing. A file on a newer format than Idiom understands is left
untouched and upgrade exits 1 (telling you to update Idiom), as does a
migration that fails; the skill merge still runs and both are reported. No
migrations are currently needed.

`--no-self-update` skips this step: skills only, with the installed templates.
`--dry-run` names the install it would run and reports the skill merge against
the installed templates, changing nothing. `--json` adds
`"cli": { "from", "to", "command", "outcome" }`, where `outcome` is `updated`
(reported by the handed-off process), `would-update`, `current`, `manual`,
`skipped`, `disabled`, `unchecked` or `failed`. A failure prints
`{ "interfaceVersion", "cli": { …, "outcome": "failed", "error" } }` and no
skill report.

Init seeds upstream bytes under `.agents/skills/.idiom-pristine/<skill>/<file>`
and per-file version/digest records in its `manifest.json`. Upgrade compares
those bytes with local and incoming, advances successful baselines to **incoming**,
and preserves conflicted files and their records. Exact historical templates
are recognized offline; unknown customized legacy bytes require a manual merge.

The text report lists previous/installed versions (including unknown, candidate
or mixed provenance), then each skill: one summary line such as
`idiom: merged (2 files)` or `idiom-verify: current`, then that skill's
files, indented, each with `current`, `adopted`, `merged`, `resolved`,
`conflicted`, `installed`, `removed` or `kept`. The skill's outcome is the
highest of its files' in the order conflicted > merged > resolved > adopted >
installed > removed > kept > current, and the count is how many files carry it.
`installed` means a first install; a file that is new in this release, or a
missing tracked file that is restored, is `adopted`.

Conflicts include pristine and installed incoming paths. An overlapping edit
also prints the three-way merge with its sides marked (`<<<<<<< local <path>`,
`||||||| base <pristine version>`, `=======`, `>>>>>>> incoming <version>`),
labeled as not written to disk; the live file is unchanged. The preview stops
at 80 lines and names the three paths to compare for the rest. Foreign
discovery entries are reported separately and preserved exactly. Successful
neighbors still advance. Any content conflict or discovery collision returns
exit 1 **after** the report; success returns 0. `--json` prints the same
structured report as a single JSON document on stdout, including a `skills`
array (each skill's `name`, `outcome` and `files`) and, for an overlap, the
file's full untruncated `conflictText`. It also includes `projectFiles`:
`backupDirectory` (or `null`) and `files`, each with `path`, `format`, `kind`,
`outcome`, `version`, `currentVersion` and, as they apply, `from`, `to`,
`backupPath` and `reason`.

`--no-agent` never loads or invokes a resolver. `--dry-run` writes nothing and
never calls a model; overlaps report `conflicted` with `needsResolution: true`.
Git on PATH is needed only for divergent three-way text merges. Overlaps normally
use review's configured `model.provider` and `model.model`: subscription Claude
Code by default, or explicit Anthropic with `ANTHROPIC_API_KEY`. Tool-free,
bounded proposals replace conflict hunks only, and must retain clean regions,
upstream-only changes and frontmatter identity without new markers. Provider
failure or validation rejection leaves that file and baseline untouched.

Commit skill files, pristine state and owned `.claude/skills` discovery links
together. Downgrading to an earlier upgrade-capable CLI uses these same rules.
For manual conflicts and older binaries without this command, follow
[Update and roll back](https://idiom.build/docs/update-and-roll-back).

## validate

```sh
idiom validate --project /path/to/app
idiom validate booking --project /path/to/app
```

Validation starts in the `--project` directory, or in the current directory when `--project` is omitted. A relative `--project` resolves against the current directory. From that start it walks upward to the nearest `.idiom/project.json`, so `--project /path/to/app/apps/web` validates the project rooted at `/path/to/app` when that is the closest ancestor with a manifest. If no ancestor has one, validation exits `1` with `no .idiom/project.json found from <dir> or any parent directory`. With no flow argument it validates every `.json` file in `.idiom/flows/` in filename order. It validates the project first, then schema and cross-record constraints such as flow viewport names.

Success exits `0` and names the validated flows. Missing files, malformed JSON, and schema errors exit `1`; diagnostics include both the source file and exact field path, such as `states[3].urlFrom.pattern`.

To validate the committed real-world example:

```sh
idiom validate booking --project examples/booking
```

`validate` and init with no accepted flow-generation offer are fully local: they make no model, network, or external API calls. Explicit `init --flows` or an accepted interactive offer visits the configured local app for route discovery. Validation treats setup command strings as data and never executes them.

## record

```sh
idiom record settings                 # record a new flow, or add states to an existing one
idiom record settings --url /settings # start somewhere other than the server's ready URL
idiom record checkout --yes           # write without asking
```

`record` turns clicking through your app into a flow, so you never write steps or selectors by hand. It uses the server already answering at `server.readyUrl` when there is one (and requires it when `server.reuse` is set); otherwise it builds and starts the project's server on a free port and stops it afterwards. It then opens a visible Chromium window on the ready URL's path, or `--url <path>`.

Click, type, choose options and press Enter or Escape as you normally would; each becomes a flow step. A small toolbar in the corner of the page records states:

- **Mark state** (Alt+Shift+S) asks for a short name and records the screen as a state: the steps since the previous state, the URL, `expect.path`, and `expect.selectorPresent` from the first visible `h1`, main region or heading.
- **Mark with dialog open** (Alt+Shift+D) does the same with the open dialog as the landmark.
- **Undo last step** (Alt+Shift+Z) removes the most recent step; it never removes a marked state.
- **Finish** ends the recording; closing the window or Ctrl+C does too.

The toolbar's own clicks and keys never reach the page, so marking a state never closes the dialog you are marking. The first state starts from a URL; each later state starts `from` the one before it. A navigation that follows a click within three seconds becomes an `expectUrl` wait; typing a new address starts the next state from that URL. Steps after the last marked state are dropped and counted.

Each step uses the most stable selector that matches its element alone: `data-testid` or `data-test`, then role and accessible name (`role=button[name="Save"]`), then a field's label, then an `id` that does not look generated, then a short CSS path. A value typed into a password field, or a field whose name, label, placeholder or autocomplete looks like a secret, is saved as `{ "env": "IDIOM_<NAME>" }`, never as what you typed; `record` prints each variable to set before `idiom capture` or `check`.

Before anything is saved, `record` replays the steps once in a headless browser and reports every step whose selector did not resolve, with a selector that did resolve at that point when there is one (`Replay: settings step 2 (click [data-testid="go-1"]) did not resolve: … Try selector role=button[name="Go"].`). It then prints the manifest diff (a new `.idiom/flows/<flow>.json`, or the states appended to the existing flow) and runs the checks `idiom validate` runs on it. It writes nothing until you confirm; `--yes` writes without asking, and without a terminal and without `--yes` it writes nothing. A proposal that does not validate is never written.

Adding states to an existing flow keeps its other fields and rewrites the file with two-space JSON, so a file formatted differently shows a larger diff. A flow with `target.storageState` is recorded and replayed signed in with that file; a missing file stops before any browser opens. A new flow needs `--surface <id>` when the project declares more than one surface. `record` supports web flows only.

## doctor

```sh
idiom doctor            # the project's server, no flow setup
idiom doctor booking    # also runs the flow's setup steps
idiom doctor booking --port 4100 --json
idiom doctor --gate [flow] [--changed <base>] [--start] [--json]
```

`idiom doctor` boots the application server once, exactly as a capture would, and reports why a run could not start. It runs these steps in order, each with its timing:

| Step | What it does |
| --- | --- |
| `node` | checks that Node is 22.12 or newer; a failure skips every other step |
| `config` | validates `.idiom/project.json` and the flow manifests; a failure skips every other step |
| `registry` | resolves finding names from `.idiom/finding-names.json` (and the primary checkout's); divergence from the primary passes, and the next run warns |
| `rulings` | compares the rulings `.idiom/ruling-names.json` names with those this checkout can read (see [Rulings that cannot be read](#rulings-that-cannot-be-read)); fails when one is missing, warns about unconfirmed ones and about ruling headings whose markers were removed |
| `tree` | a warning, not a failure, when the tree is dirty or not a Git worktree, because a baseline cannot be recorded then |
| `disk` | warns when the volume holding `.idiom/` (the primary checkout's, in a linked worktree) has under 5 GB free and fails under 1 GB, naming the size of `.idiom/reports/.builds`, where [build runs are kept](configuration.md#build-runs); a failure does not skip the later steps |
| `port` | binds the port the same way capture does (`--port`, `IDIOM_PORT`, `server.fixedPort`, or a free one) and fails when a pinned port already answers |
| `setup` | runs the named flow's setup steps in a temporary data directory |
| `build` | runs `server.build` with `server.env` and `PORT` |
| `start` | runs `server.start` and waits for `server.readyUrl` within `server.startupTimeoutMs` |
| `ready` | loads `server.readyUrl` once more and expects `200` |
| `shutdown` | stops the server and checks that the port is released |

The `rulings` step can print up to three lines. It fails with `<N> rulings are named in .idiom/ruling-names.json, <M> could be read (design file: <path>, decision log: <k>); Missing: <names>`, and the fix is to run [`idiom ruling import`](#ruling) where the ruling blocks are, commit `.idiom/decisions.jsonl`, and bring it to this checkout. It warns, without failing, about named questions only an older run lists, and about `## Recorded ruling: <id>` headings outside markers in the design file: `<k> ruling headings without markers in <file>: the block markers were removed; restore them or run idiom ruling import --from <file>`, where `<file>` is a copy that still has the markers. The server steps still run after a failure here, and `doctor --gate --start` ignores it, because it doesn't stop the server.

Electron flows launch the app directly, so every server step is skipped for them. The first line is `idiom doctor <flow>: ok` or `idiom doctor <flow>: <failure>`; each failing or warning step adds a `fix:` line. The fixes cover the known causes: a start command that pins its port without `server.fixedPort`, a missing environment variable (add it to `server.env`), a port already in use, and a readiness URL that never returns `200`. `--json` prints `{ flow, ok, steps: [{ id, status, ms, detail, hint }], failure, surfaces }` (see [Where Idiom runs](#where-idiom-runs)).

After the steps, doctor lists every open [unattended condition](#unattended-runs-never-fail-quietly) that nightly, the gate or the verify step recorded: `Open conditions (N):`, each with its one line, its ticket, and `seen <runs>× since <first>, last <last> by <mode>`, or `No open conditions from unattended runs.` The headline then reads `ok; N open condition(s)`. Conditions are informational here: they never change `ok` or doctor's exit code, and `--json` adds them as `conditions: [{ key, cause, line, mode, firstSeen, lastSeen, runs, ticket?, verdict?, advisory? }]` only when any are open. An [advisory](#unattended-runs-never-fail-quietly) condition (low probe coverage, an edited vendored file) ends its line with `(advisory)`.

When `design.sources` records a Figma file and `FIGMA_TOKEN` is set, doctor runs the same [Figma drift](#figma-drift) check as nightly after the `config` step and prints the design-system question, or `Figma <file>: current (version <v>)`. Without a token it prints `note: Figma drift not checked for <file>: FIGMA_TOKEN is not set` and makes no request. The `config` step names the source as `tokens learned from figma <file> (version <v>)`. It never changes `ok` or the exit code; `--json` adds the same `figmaDrift` field.

When a flow's newest run was interrupted, doctor prints one line for it, for example `Last check of booking (<runId>) stopped (process-gone) with payment/desktop in progress (probe); 11 of 14 finished. Partial list: .idiom/reports/<runId>/partial-report.json`, and `--json` adds `interruptedRuns: [{ runId, flow, reason, endedAt, finished, total, inProgress }]`. It is advisory: it never changes `ok` or the exit code.

Doctor also finishes any [Playwright live run](#playwright-tests) whose test runner was force-killed before finishing it, printing `Idiom recovered run <runId>, …` for each; `--json` adds `liveRunRecovery: { recovered: [{ runId, reason, host?, findingCount, unfinished, reportPath? }], failed: [{ runId?, step?, message, ledgerUnreadable? }] }`, where `reason` is `stopped` or `other-host-idle` (with the other `host`). A run that cannot be finished is retried the next time tests start or doctor or `idiom report` runs; only a run whose `live-run.json` is unreadable (`ledgerUnreadable`) is reported with the directory to delete to dismiss it. When recovery itself fails, the entry has no `runId` and its `step` names what failed (`project`, `scan`, `lock` or `recovery`). This never changes `ok` or the exit code.

When reports to the maintainers are on and reports are queued but nothing has been sent for more than 3 days, doctor prints one line: `Reports to the maintainers: nothing sent for <N> days with <q> queued; last failure: <reason> (<date>) — see idiom report --status` (or `no failed attempt recorded`, or `IDIOM_NO_REPORT is set here`). With `--json` the line goes to stderr and the payload is unchanged. It never changes `ok` or the exit code.

Doctor also compares the vendored Idiom files with what Idiom installed, live: the skills under `.agents/skills/` (against their pristine copies and every released copy), the Claude Code plugin's hook files (against this CLI's packaged copy, when the installed plugin is the same version) and the Idiom-marked pre-push block. Each edited file is a `vendored` condition that says `found now by doctor` instead of a run count. An edit already on the base, or committed by a person, is not listed. Customising a skill is supported, and `idiom upgrade` still three-way merges it; the condition only says that it happened.

Doctor exits `0` when every step passes or warns, and `2` with the failing step's one-line cause when one fails. It captures nothing; its only write to the project is finishing orphaned live runs (findings and reports in each such run's directory). The MCP tool is `idiom_doctor`. [Troubleshooting](troubleshooting.md) covers each failure with its cause and fix.

### Where Idiom runs

After the steps, doctor prints a **Where Idiom runs** section: one line per place Idiom can fire when UI changes, so a setup that silently never runs is visible next to one that works. Each line is `wired`, `missing`, `stale` (present but out of date or unable to fire) or `not applicable` (the tool or file is not used here), and every `missing` or `stale` line carries a `fix:` with the exact command or edit.

```text
Where Idiom runs:
  ✓ wired           Autobuild gate step              [verify.idiom-check] runs idiom-verify on `idiom check --gate --fail-on major --deferred warn`
  ! stale           Autobuild verifier step          paths never match: apps/web/**
                    fix: edit [verify.idiom].paths in autobuild.toml
  ✗ missing         GitHub workflow                  no workflow runs Idiom
                    fix: idiom init --wire
  – not applicable  Codex MCP                        Codex not found
```

On [Autobuild 2](configuration.md#autobuild-2) the gate line reads `[verify].commands`, and one more line lists what only Autobuild 1.x has:

```text
Where Idiom runs:
  – Autobuild 2: not available: the Idiom fix step, the baseline finalize step, the finding verifier step, the design-review merge rule, the Idiom section in the ab-plan skill, the Idiom section in the ab-implement skill, the Idiom section in the ab-code-review skill (no Autobuild 2 form)
  ✗ missing         Autobuild gate step              no Idiom gate in [verify].commands
                    fix: idiom init --wire, or add "idiom check --gate --fail-on major --deferred warn" to [verify].commands in autobuild.toml
```

There the gate is `wired` when a `[verify].commands` entry runs `check --gate`, in `autobuild.toml` or the personal `.autobuild/autobuild.toml`; the verifier, design-review, `ab-plan`, `ab-implement` and `ab-code-review` rows are `not applicable`. The planner, coder, tester and code reviewer [role skills](configuration.md#autobuild-2) have their own rows. The Autobuild rows below describe 1.x.

| Surface | Wired when | Stale when | Fix |
| --- | --- | --- | --- |
| Autobuild gate step | `autobuild.toml` already has the gate `idiom init --wire` would write; the detail names the wired skill (`idiom-verify` or `idiom-fix`) and any `paths` filter | the step is not in `[verify].steps`, uses the old `--fail-on major` command without `--deferred warn`, is the old `kind = "check"` step with `paths`, is owned by another command, or runs a skill (`idiom-verify` or `idiom-fix`) whose `.agents/skills/<skill>/SKILL.md` is not installed | `idiom init --wire`, `idiom upgrade` for a missing gate skill, or a hand edit when init cannot change it safely |
| Autobuild verifier step | an `idiom-verify` agent step is listed in `[verify].steps`, its command names an existing flow, and its `paths` can match | the legacy `ab-verify-idiom` verifier (`idiom upgrade`), a command that reads `.ab/spec.md` on Autobuild 1.1+ (`idiom upgrade`), a missing flow, a `paths` glob whose fixed prefix does not exist, or a step that never runs | the named `autobuild.toml` edit |
| Autobuild design-review rule | a design-review consent rule under `[[merge]]` on Autobuild 1.1+, `[[landing]]` before 1.1, or either when the version is unknown; the detail names any `paths` | `[[landing]]` on 1.1+ (deprecated; Autobuild warns on every run), or `[[merge]]` on an Autobuild that does not read it | `idiom upgrade` for an Idiom-written rule, `ab upgrade` when hand-written `[[landing]]` rules exist, or the Autobuild upgrade command |
| GitHub workflow | a workflow in `.github/workflows` uses the Idiom Action or runs `idiom check` | it pins an Idiom version older than this one | `idiom init --wire` for the managed `idiom.yml` section, otherwise the version to change |
| GitLab CI job, CircleCI job, Bitbucket Pipelines step, CI script | the file `idiom init --ci <provider>` writes (`.gitlab-ci.yml`, `.circleci/config.yml`, `bitbucket-pipelines.yml`, `scripts/idiom-ci.sh`, at the Git root) runs an `idiom check` command for this project (bare `idiom`, `npx @mattskilly/idiom@<version>`, or the package bin, with `--project <dir>` for a project in a subdirectory; a backslash-continued command counts, a step name or other prose that mentions Idiom doesn't). A GitLab, CircleCI or Bitbucket file that never runs Idiom, or runs it only for another project, is `missing`, and the detail names the project it runs for. `path` is relative to the inspected project, like the other rows | its `IDIOM_VERSION` pin is older than this Idiom | `idiom init --ci <provider>` for Idiom's section, run from the project that section is for when the old pin is in another project's section; otherwise the version to change |
| Agent instruction (AGENTS.md, CLAUDE.md, Cursor rule) | the marked Design QA section matches what init writes | an older section, or unmarked Idiom text | `idiom init --wire` |
| Claude Code plugin hooks | the `idiom` plugin is installed for the user or this project, enabled, `agent.hooks` is not `false`, and the project is initialized | the installed plugin is older | the `claude plugin` install, enable or update command |
| Codex MCP | `mcp_servers.idiom` is in `.codex/config.toml` or `~/.codex/config.toml` (`CODEX_HOME`) | it runs an older release tarball or package | `codex mcp add idiom -- …` for this release |
| Git hook | a husky `pre-push` or lefthook pre-push command runs `idiom check` | the managed block runs an older command | `idiom init --wire --git-hook` |

The Claude Code plugin is read from `~/.claude` (or `CLAUDE_CONFIG_DIR`): `plugins/installed_plugins.json`, then `enabledPlugins` in the user, project and local `settings.json`. Without `.idiom/project.json`, the section opens with `No .idiom/project.json: Claude Code hooks and the Autobuild gate are inactive until you run idiom init.`

When an Autobuild config exists, doctor reads the installed Autobuild version (see [configuration](configuration.md#autobuild)). On a version older than the newest one Idiom is tested with in the same major (1.11.1, or 2.1.1 on Autobuild 2), the section opens with one advisory line:

```text
  ! Autobuild 1.0.1 is older than 1.11.1, the newest 1.x release Idiom is tested with. Upgrade: bun add -d --exact @defrex/autobuild@1.11.1 && bun ab upgrade --no-self-update, then idiom upgrade
```

The section is read-only and fast: it reads a bounded set of files, uses no network and takes well under a second. It starts no process (not even Git), except a bounded `ab --version` when an Autobuild config exists and neither `node_modules` nor `package.json` names the Autobuild version. It is informational and never changes doctor's exit code. `--json` adds `surfaces: { root, initialized, notice?, autobuildSchema?: "1.x" | "2.x", unavailable?: [{ id, reason }], autobuild?: { version, source, tested, advisory? }, ms, entries: [{ id, label, status, path?, detail, fix? }] }` (`unavailable` lists the 1.x-only surfaces on Autobuild 2), where `id` is one of `autobuild-gate`, `autobuild-verifier`, `autobuild-landing`, `autobuild-plan`, `autobuild-implement`, `autobuild-code-review`, `autobuild-planner`, `autobuild-coder`, `autobuild-tester`, `autobuild-code-reviewer`, `github`, `ci-gitlab`, `ci-circleci`, `ci-bitbucket`, `ci-generic`, `agents`, `claude`, `cursor`, `claude-plugin`, `claude-hook`, `codex-mcp`, `git-hook` and `status` one of `wired`, `missing`, `stale`, `not-applicable`.

### The build gate: doctor --gate

`idiom doctor --gate` answers "will the build gate run here, and what would it do?" in one command, without running a check. It plans the gate exactly as `idiom check --gate --plan-only` does, so it starts no browser and captures nothing. It reads and reports, in order:

- **Wiring.** The command Autobuild runs for the gate (the `[verify].commands` entry on Autobuild 2; `[commands].idiom-check`, as run by `[verify.idiom-check]`, on 1.x), verbatim, and any GitHub workflow that `uses: mattskilly/idiom@…`. Each one is labelled `Idiom CLI` (`idiom …`, `npx`/`bunx`/`pnpm exec @mattskilly/idiom …`, or `node …/build/cli.js …`), `Idiom Action`, or `wrapper: <script>` for anything else. A step missing from `[verify].steps`, or a CLI command that doesn't run `check --gate`, is reported as not wired.
- **Wrapper probe.** When the Autobuild command is a wrapper, doctor runs it the way Autobuild does (`sh -c`, from the directory holding the Autobuild config), asking for the plan only: `check --gate --plan-only` is appended (only `--plan-only`, plus `--gate` if missing, when the command already says `check`). Exit 0 means it accepts. A non-zero exit is a refusal, quoting the first non-empty line of its stderr (or stdout) exactly. A wrapper still running after 60 seconds is stopped (only the process group doctor started) and reported as unverified; that is a warning, not the verdict.
- **Plan.** For `--changed <base>`, or the gate's own base (`AB_VERIFY_BASE`, else the merge base): the changed UI files and the states that render each one, the flows and states selected (with how each was reached), the files `not covered` by any state, the estimate against `checks.gate.budgetMs`, and whether each selected flow has a baseline and what its new findings would be judged against.
- **Server**, only with `--start`: doctor builds and starts the configured server, waits for `server.readyUrl`, stops it, and reports how long that took, or the step that failed and its fix (the same steps as plain `idiom doctor`).

The report ends with one verdict line and, when there is something to do, a `Fix:` line, so the last two lines are what to paste into an issue. The first matching verdict wins:

| Verdict | When |
| --- | --- |
| `gate: cannot plan (<message>)` | the plan failed: invalid config, no flows, an unknown base |
| `gate: wrapper refuses check (scripts/idiom.ts: "Use validate, capture, or review…")` | the wired wrapper refused `check --gate --plan-only`; fix: let it pass `check --gate` through to Idiom, or set `[commands].idiom-check` (on Autobuild 2, its `[verify].commands` entry) to `idiom check --gate --fail-on major --deferred warn` |
| `gate: not wired (<reason>)` | no `idiom-check` step (on Autobuild 2, no gate in `[verify].commands`) and no Idiom Action, a step not in `[verify].steps`, or a command that doesn't run `check --gate`; fix: `idiom init --wire` or the edit named |
| `gate: server does not start (<step>: <detail>)` | with `--start`, the server failed to build, start or answer |
| `gate: not covered: src/editor/Toolbar.tsx` | a changed UI file no state renders (no state's url reaches its route, or no captured state shows its surface); fix: add a state whose url renders it, or capture the states without one. When the newest capture has an unopened surface whose trigger matches the change, the fix names its draft state instead, and the plan lists the drafts under `Suggested states:` (`plan.coverageSuggestions` in `--json`) |
| `gate: over budget (est. 4m10s of 3m00s budget)` | the estimate exceeds `checks.gate.budgetMs` |
| `gate: unjudged: no baseline for <flow>` | a selected flow has nothing to judge new findings against; fix: `idiom baseline record <flow>` |
| `gate: ready (no UI changes since <base>; the gate skips)` | nothing the UI uses changed |
| `gate: ready (2 states, est. 48s of 3m00s)` | otherwise |

Doctor exits `0` when the verdict is `ready` and `1` otherwise; the verdict and `Fix:` lines also go to stderr. `--json` prints `{ ready, verdict: { kind, line, fix? }, wiring: { sources: [{ source, path, command, resolves, runsGate, label?, listed?, step?, stepKind?, skill? }], problems[] }, wrapper?: { command, outcome, exitCode?, message?, output?, ms }, plan, server?: { ok, ms, failure? }, problems: [{ kind, line, fix? }] }`. `verdict.kind` is one of `ready`, `cannot-plan`, `wrapper-refuses`, `not-wired`, `server`, `not-covered`, `over-budget`, `unjudged`; `problems[]` lists every failing condition in that order, the first being the verdict. `plan` is `{ base, baseReason?, skipped, changedUiFiles: [{ path, kind?, states[] }], flows[], states: [{ flow, state, rank }], notCovered[], estimateMs?, budgetMs?, noHistory?, overBudget, skippedWork, baselines: [{ flow, baseline, comparison? }] }`, or `{ error, hint? }` when the plan failed. `--changed` and `--start` require `--gate`, and `--port` with `--gate` requires `--start`.

## Unattended runs never fail quietly

`idiom nightly`, `idiom check --gate` and `idiom verify` run where nobody watches: on a schedule, in CI, in a pre-push hook and as Autobuild verify steps. Three setup breaks used to make them exit quietly or pass, and now always exit `2` with one line on stderr per cause:

```
idiom <mode>: <cause>: <subject>: <what happened> — fix: <how>
```

| Cause | When | Key | Fix the line names |
| --- | --- | --- | --- |
| `app-start` | the server exited, timed out, could not spawn, pinned its port, or found the port in use | `app-start` (one for the project; the ticket lists the flows) | the server failure's own fix, then `idiom doctor <flow>` |
| `baseline` | no recorded baseline is reachable (`baseline-missing`); the checks configuration changed since it was recorded (`baseline-stale`); nightly's baseline covers none of the checked states (`baseline-uncovered`); the gate has neither a baseline nor a base capture (comparison mode `none`); `idiom verify` cannot resolve the capture it verifies against | `baseline:<flow>` | `idiom baseline record <flow>` or `idiom baseline advance <flow>` on main, committed; after a history move with the same content, `idiom baseline rebase <flow>` (named in the fix when a matching tree exists); for verify, `--against <run directory>` |
| `expectation` | a captured state's `expect` no longer matches (text, selector or status), even when the baseline already held the mismatch | `expectation:<flow>/<state>` | fix the app, or the state's `steps`/`expect` in its flow file; confirm with `idiom capture <flow> --states <state>` |
| `coverage` | `check --gate` only: no captured state renders the changed surface (`surface-not-covered`, the gate's `not covered` verdict) | `coverage` (one for the project; a later covered gate clears it) | add a state that shows it, or capture the states without one; when an unopened surface in the newest capture matches the change, the draft state to paste (`add state "<id>" to flow <flow> (…)`, up to three), with each draft's JSON in the condition's detail |
| `probe` (unjudged) | `check --gate` and `nightly` only: the probe reached none of the flow's in-scope candidates, after any idle-host retry (`probe-not-judged`); probe-dependent rules were not judged and the flow exits `3` | `probe:<flow>` (a later run of the flow at 25% or more clears it) | re-run on an idle host, or raise `checks.probe.flowBudgetMs` (or `--probe-budget <ms>`); after a retry the line says how long it waited |
| `probe` (advisory) | `check --gate` and `nightly` only: the [probe coverage line](#check) is below 25%, or no route was probed (`probe-coverage-low`) | `probe:<flow>` (a later run of the flow at 25% or more clears it) | re-run on an idle host, or raise `checks.probe.flowBudgetMs` (or `--probe-budget <ms>`) |

**Advisory conditions never change the exit.** A `probe` condition usually means a busy host, not a broken app. It is recorded, so `idiom doctor` lists it (suffixed `(advisory)`, with `advisory: true` in `doctor --json`), and nightly prints `warning: <line>` for it. It is never filed as a ticket and never makes a run exit `2`. Only the unattended modes that run `check`, `--gate` and `nightly`, record it. An interactive `idiom check` or `--changed` run below 25% prints the `warning:` line but records no condition. `idiom verify` and watch do not record it yet.

**Gate verdicts are conditions that exit 3, not 2.** In `check --gate`, the `baseline` condition for a flow with no usable comparison (no baseline reachable from the base, or only a stale one, and no base capture) and the `coverage` condition are the gate's [`unjudged` and `not covered` verdicts](#gate-a-build): they are recorded, ticketed and listed by `idiom doctor` (with `verdict: "unjudged"` or `"not-covered"` in `doctor --json`), and their line says `gate verdict …`, but the gate exits `3` instead of `2`. A stale baseline on a flow the gate still judged against a fresh base capture remains an ordinary `baseline` condition (exit 2).

A state whose expectation stopped matching is **broken coverage**: `check` prints `broken coverage: <state> (<coordinates>) — expect no longer matches; not counted as reviewed`, `--json` adds `brokenCoverage: [{ state, viewport, colorScheme, mismatches }]`, and neither `--changed`/`--gate` nor the digest count the state as reviewed. The `missing-state` finding is unchanged, so an interactive `check` behaves as before.

Conditions outrank findings: a gate with a broken state and new findings prints its normal report, then the condition lines, and exits `2`, not `1`. The lines replace the usual `Fix:` line. `--json` output is unchanged except for an additive `conditions: [{ key, cause, line }]` (gate and nightly), and nightly's `conditionOutcomes` and `unchecked` (every requested flow that was not checked, whatever the cause).

**One ticket per cause.** With a tracker (below), each distinct key files one triage ticket, titled `Idiom cannot <run|compare|review> <subject>: …`, and later runs update that same ticket's body (last seen, run count) instead of filing again. The body ends with `<!-- idiom-condition: <key> -->`, so the ticket is found again from `ab ticket list --labels <first label>` (on Autobuild 2, from `ab --json ticket list --all`, keeping tickets with that label) even when the local record is gone, as in a fresh build worktree. When a run that covers the cause passes (the app started; the flow compared against a usable baseline; the state captured cleanly at every coordinate that broke), the ticket gets one `Cleared: <date> by <mode>` line and stays where it is: Idiom never moves a ticket. A run that skipped the state clears nothing. Filing problems are one extra stderr line each and never change the exit. A cause that is the same problem with the same fix in every state files one ticket for the flow, not one per state: `contract-unavailable` conditions in one flow share one ticket keyed `contract:<flow>:unavailable`, listing every affected state with its viewports and schemes and its first and last seen. Later runs rewrite that list as states clear, and the ticket gets its `Cleared:` line only when the last state clears. Older per-state tickets for the same cause are adopted: the lowest is kept and retitled, and each other gets one `Superseded: <date> by <id>` line; none is deleted or moved. Expectation and contract-removal conditions, and design findings, stay one ticket per state, control or finding.

**Where they go.** Nightly files through its own sink (autobuild triage; a directory sink records only). The gate and verify step file when `unattended.tracker` resolves to autobuild: `auto` (the default) means `autobuild.toml` above the project and `ab` on `PATH`; `off` never files; `IDIOM_UNATTENDED_TRACKER=off|autobuild|auto` overrides the config, for CI and tests. `ab` runs without the build session's `AB_BUILD`, `AB_PHASE` and `AB_SESSION`, and files into the first state whose roles include `triage`; labels are `unattended.labels` (default `idiom`, `idiom-condition`).

**Where they are remembered.** Every condition is recorded in the gitignored `.idiom/reports/conditions.json` of the **primary checkout** (from a linked worktree, the main one), under a lock, so `idiom doctor` in the main checkout lists what gate and verify runs raised inside build worktrees. The exit and the line never depend on that record.

**Watch.** A future watch mode must report each run through the same entry point (`reportConditions({ mode: "watch", … })` in `src/unattended/file.ts`).

### Where gate runs are kept

A finished `idiom check` (a named flow, `--changed` or `--gate`) in a linked worktree also copies its run into the primary checkout's `.idiom/reports/.builds/<runId>/`, under a lock like the condition record, whatever its exit. Beside the run, `build.json` records the branch (absent on a detached HEAD), head commit, worktree path and when it was kept. The copy survives removing the worktree: [`idiom report --list`](#report) shows it with its branch, [`idiom report --review <runId>`](#decide-findings-in-the-report) decides its findings into the primary checkout's `.idiom/decisions.jsonl`, [`idiom scorecard`](#scorecard) counts it, and `idiom report`, `idiom fix --from`, `idiom review --from`, `idiom check --from`, `idiom compare`, `idiom learn --from`, `--baseline <run>`, `idiom rate`, `idiom verify --against` and the MCP evidence and decision tools find it by id (this checkout's own run of the same id comes first). The primary checkout's own runs, trends and newest report are unchanged. The copy is byte for byte except finding names: when the primary checkout gives a kept run's `finding-N` to another finding, or knows the same finding by another name (two gates overlapping in time), the copy is renamed into the primary's names, and `build.json` records each rename as `renames: [{ from, to, fingerprint }]`. Each rename is also appended to the primary checkout's `.idiom/reports/finding-renames.jsonl`, which is gitignored; the `.idiom/finding-renames.jsonl` earlier versions had you commit is still read. A collision that appears after the keep is renamed when `report --review`, `fix --from`, `review`/`check --from` or an MCP decision first opens the run from the primary checkout; from another linked worktree such a run opens read-only. When such a collision makes a command refuse on a decision or ticket the build merged, the refusal names `idiom report --review <runId>`, which renames the run. A decision the build recorded, or a ticket it filed, under a renamed name is read under the new name, also after the run is pruned, and the ticket is renamed with it in the primary checkout (a check leaves a ticket Git tracks as it is; the next `decide` or `tickets` renames it). Kept runs are pruned on each write to the newest 30 and the last 14 days ([`buildRuns`](configuration.md#build-runs); `keep: 0` keeps none), except a run with a decision recorded after it finished on one of its findings, either at that run's commit or on a finding first seen in it (no run with an earlier id holds it), which stays until removed by hand. A kept folder that can't be read (no `build.json` or `report.html`) is removed once older than the day bound, with one stderr line. A full run can be large, so the kept runs are also held to 4 GB in total ([`buildRuns.maxGB`](configuration.md#build-runs)): past it the oldest go first, with one stderr line naming them and the space freed. A copy that fails (disk full, lock timeout) prints `idiom: check run not kept in the primary checkout: <reason>` on stderr and never changes the exit. The copy runs after the gate's timing is final, so it never counts against the budget.

## Exit codes and setup failures

Every command that captures uses the same exit codes:

| Code | Meaning |
| --- | --- |
| `0` | the run completed and the gate passed |
| `1` | the findings gate failed (`--fail-on`), or another error occurred (usage, I/O) |
| `2` | the run could not happen: a refused precondition, a server that did not start, or a capture that could not start |
| `3` | `check` deferred review: the host was busy and selected tuples still timed out after retry (additive at interface version 1); `check` could not judge a state because Idiom itself errored on it (`erroredStates`; after blocking findings, never waived by `--deferred warn`); or `check --gate` could not judge the change (`unjudged`: no usable baseline and no base capture, or a [check setting this change loosened](#gate-conditions); `not covered`: no captured state renders the changed surface) |
| `4` | `check --gate` has unresolved explicit decision questions and no ordinary eligible failure (additive at interface version 1) |

For an executed `check --gate --json`, `decisionNeeded` lists explicit reference
conflicts, stored ruling questions and [repeated-change questions](rules.md#gate-questions) (`kind: "repeated-change"`); `decisionQuestion` is the complete numbered,
ready-to-answer text with evidence paths, citations and quoted `idiom decide`
examples. Each checked flow retains the same fields. Ordinary defects still fail.
Run failures take precedence (2), then default host deferral (3), then ordinary
eligible findings (1), then errored states (3), then unjudged / not covered (3), then unanswered
questions (4), then success (0). Questions raised by unjudged or not-covered
flows stay in `decisionNeeded` but never exit 4.
`--deferred warn` continues that evaluation, except for a loosened config, which exits 3 under `--deferred warn` too ([Gate conditions](#gate-conditions)). `--fail-on never` disables severity
and decision gates while retaining truthful question JSON; default deferral still
returns 3. Plain checks expose questions but keep their existing severity status.
Non-UI skips and `--plan-only` do not scan old reports for questions.

A navigation or readiness timeout gets one retry after the other tuples finish, in a fresh browser context with twice its navigation/readiness deadlines. Action, screenshot and probe budgets keep their original deadlines. Recovered captures pass normally and reports name the retry.

With the default `--deferred fail`, when retries still time out and recorded host pressure explains them, `check` returns `3` even with `--fail-on never` or genuine findings elsewhere. JSON adds `verdict: "deferred"` and `timedOutTuples: [{ state, viewport, colorScheme }]` to the normal result, without a second error object. Those coordinates remain failed coverage but add no timeout `missing-state` findings. Default baseline initialization is skipped. Idle-host timeouts remain blockers. `check --from` uses recorded pressure; editing config or running later on an idle machine does not reclassify it. Changed/gate checks return `3` if any checked flow defers; their aggregate JSON adds the same fields with `flow` on each coordinate. These additions retain interface version 1.

A run that could not happen prints its cause as the **first line** on stderr (after `check`'s [`tested:` line](#which-commit-was-checked), when it got that far), with no `Error:` prefix, followed by any existing detail and a `Fix:` line:

```
server failed to start: exit 1 — Error: DATABASE_URL is not set
application server exited before readiness (exit 1): …
Fix: add DATABASE_URL to server.env in .idiom/project.json
```

The first line is one of:

- `config invalid: …` (cause `invalid-config`, or `no-project` when no `.idiom/project.json` is found)
- `idiom init --wire needs an initialized project (.idiom/project.json)` (`no-project`)
- `finding-name registry refused: …` (`finding-name-registry`)
- `baseline refused: tree dirty: <up to 5 paths>[ (+N more)] (commit or stash, or pass --all)` (`tree-dirty`); its `Fix:` line is `commit or stash the listed paths, or, for files the app does not consume, add ["<path>", …] to baselines.ignoreDirty in .idiom/project.json[, or pass --all …]`, suggesting the listed paths (paths with glob characters are left out)
- `baseline refused: …` for a project outside a Git worktree (`not-a-git-worktree`)
- `check: HEAD <commit> is <n> commits behind <ref> …`, or another [`--expect-base`](#which-commit-was-checked) refusal (`stale-tree`)
- `no recorded baseline for "<flow>" reachable from HEAD in <path>` (`baseline-missing`)
- `server failed to start: exit <code>|signal <name> — <last stderr lines, redacted>` (`server-exited`)
- `server failed to start: timeout after <ms>ms waiting for <readyUrl> — <last stderr lines>` (`server-timeout`)
- `server failed to start: could not spawn — …` (`server-spawn`)
- `server failed to start: port pinned — started on <configured>, not reserved <port>` (`port-pinned`)
- `server failed to start: port <n> in use — <readyUrl> already answers` (`port-in-use`)
- `capture failed to start: browser launch — …` (`browser-launch`)
- `capture failed: <n> tuple(s): …` (`capture-failed`, MCP `idiom_check` only)
- `baseline refused: the captured tree was dirty` (`tree-dirty-after-capture`)

With `--json`, `check` and `baseline record|accept` also print `{ "flow": …, "failure": { "stage": "preflight"|"server"|"capture", "cause": …, "hint": …, "message": … } }` on stdout; `tree-dirty` adds `paths`. MCP tools return the same object as `structuredContent.failure`.

Every `--json` payload is an object whose first key is `interfaceVersion`. Which payloads and fields are stable is in [stability](stability.md#json-output).

Server failures exit `2` from any command that starts the server (`capture`, `check`, `review`, `sweep`, `verify`, `baseline record`). Preflight runs only for `check` and `baseline record|accept`; `review` also checks the finding-name registry before a fresh capture.

## Update notices

When a newer Idiom release exists, `idiom init`, `check`, `review`, `doctor` and `idiom --version` print one line on stderr after all their other output, including a failure's `Fix:` line. The exit code is unchanged:

```
Idiom 0.19.0 is available (you have 0.18.0). Update: idiom upgrade
```

With `--json` the line is not printed. Instead the JSON object gains `"update": { "current", "latest", "command" }`, and only when a newer release exists. `idiom mcp` delivers the same notice to agents; see [mcp.md](mcp.md#update-notices).

The update command depends on how Idiom was installed:

| Install | Update command |
| --- | --- |
| `npm install -g` | `idiom upgrade` |
| `bun add -g` | `idiom upgrade` |
| `npx` (including a hand-run `npx --package=<tarball>`) | `npx -y @mattskilly/idiom@latest upgrade` |
| `bunx` | `bunx @mattskilly/idiom@latest upgrade` |
| Claude Code plugin | `claude plugin marketplace update idiom && claude plugin update idiom@idiom` |
| Codex plugin | `codex plugin marketplace upgrade idiom && codex plugin add idiom@idiom && codex mcp add idiom -- npx -y --package=<new release tarball> idiom mcp` |

For the two global installs, [`idiom upgrade`](#upgrade) runs the package manager itself and then updates the project's skills. The Codex row applies when Codex starts the MCP server (the `codex mcp add` line), which Idiom recognizes by the MCP client name. The CLI never reports the Codex command.

A source checkout, or an install whose kind Idiom cannot identify (for example a project-local dev dependency), never checks.

**What is requested.** One `GET <registry>/@mattskilly%2fidiom/latest`, where `<registry>` is `NPM_CONFIG_REGISTRY` (or npm's `npm_config_registry`) and otherwise `https://registry.npmjs.org`. The request sends only `accept: application/json` and `user-agent: idiom/<version> (node <version>; <platform>)`. It carries no project, path or user data, and nothing else is ever reported. The check gives up after 3 seconds and runs alongside the command, so it never delays a command by more than that plus one small local cache write. Any failure, timeout, malformed answer or prerelease is silent.

**Cache.** The answer is cached per user for 24 hours in `update-check.json` under `$XDG_CACHE_HOME/idiom/`, else `%LOCALAPPDATA%\idiom\` on Windows, else `~/.cache/idiom/`. A failed check is retried after an hour. A cache hit makes no network request, and the cached version is compared with the version now running, so the notice disappears as soon as you update.

**Turn it off.** Any of these disables the check, and no network request is made:

- `IDIOM_NO_UPDATE_CHECK=1`
- `NO_UPDATE_NOTIFIER` set to any value
- `CI` set (other than `false` or `0`)
- `"updateCheck": false` in `.idiom/project.json` ([configuration.md](configuration.md#update-check))

## Browser install

Every command that opens a browser (`quick`, `check`, `review`, `verify`, `sweep`, `baseline`, `reference add --url`, `design show`, `learn`, brief research, design-system learning, flow generation and the MCP tools) uses the Playwright-managed Chromium that matches the exact `playwright` version Idiom pins. When it is missing, the first browser launch installs it once per machine with Playwright's own installer from that pinned package, prints `Installing the browser Idiom captures with (one time, ~150 MB)…` and a completion line on stderr, then retries the launch. MCP tools send the line as a progress notification and add it as a text block to the tool result. The installer's own output never reaches stdout. If the install fails (offline, a proxy, a full disk), the run exits `2` with the installer's error and `Fix: npx playwright@<version> install chromium`.

**Turn it off.** Either of these keeps the fail-fast behaviour, with the manual install command as the hint, and no download:

- `IDIOM_NO_BROWSER_INSTALL=1` (any value other than empty, `0` or `false`)
- `CI` set (other than `false` or `0`) when neither stdin nor stderr is a terminal

Outside capture, a missing browser with installation disabled is also a `RunFailure` with cause `browser-install` and the pinned manual fix. Optional live flow discovery reports browser-install failures as a warning with that fix and retains filesystem routes. The best-effort explanation of why Idiom missed a finding does not block recording a decision if its browser cannot start.

## reference

Add a URL at an exact configured viewport, or copy a local image, with a required note that says what the review should follow or avoid:

```sh
idiom reference add editorial-density --url https://example.com/design --viewport desktop --note "Use the compact type scale and information density."
idiom reference add gmail-register --file ./research/gmail-paste.png --note "Match the plain, utilitarian register."
idiom reference add booking-widget --file ./research/widget.png --note "Avoid glossy SaaS booking chrome." --anti
```

List both catalogs or remove one exact managed entry:

```sh
idiom reference list
idiom reference remove editorial-density
idiom reference remove booking-widget --anti
```

Managed entries live in name-addressed directories beneath `.idiom/references/` or `.idiom/anti-references/`, with the image and a versioned `reference.json` note/provenance record. URL entries record the exact requested source, capture date, viewport name, and dimensions. URL capture uses the same pinned Chromium context as flow capture but stores exactly the named viewport rather than an unbounded full page; it rejects non-2xx responses and images outside the model transport's dimension or encoded-size budget before publication. It makes no model call and publishes nothing if navigation, validation, or screenshot capture fails. Local `--file` adds accept PNG, JPEG, WebP, or GIF, preserve the source bytes, enforce the same dimension and encoded-size budget for every accepted format, and launch no browser, network request, or model, so they work offline. Existing loose image and text references remain review context but are intentionally not mutated by `reference remove`. A malformed managed record is skipped by listing and full review but remains removable by its name, so one damaged entry cannot disable the catalog.

## capture

From a configured checkout of the booking app, the complete booking baseline is one command:

```sh
idiom capture booking
```

The equivalent explicit forms are:

```sh
idiom capture booking --project /path/to/booking-app
idiom capture booking --project /path/to/booking-app --out /path/to/baseline
idiom capture booking --project /path/to/booking-app --out ./baseline
```

Relative `--out` paths resolve from the directory where the command is invoked, even when `--project` selects another directory. In the last example, `./baseline` is beneath the invoking directory. An absolute `--out` path identifies that exact directory.

Without `--out`, each run gets a new timestamped directory under the selected project's `.idiom/reports/`. An explicit output path must not already exist and is never overwritten. A custom path inside the target repository must either be under `.idiom/reports/` or covered by the repository's ignore rules; otherwise capture fails before setup so its own output cannot change the next run's source dirty flag. The run-level `baseline.md` links each capture tuple and its six artifacts. Existing singleton projects retain `state/viewport`; projects declaring multiple top-level `colorSchemes` use `state/viewport/colorScheme`:

- `screenshot.png` — full-page, animation-disabled rendered output
- `dom.html` — rendered DOM after the configured settle period
- `console.jsonl` — console messages and uncaught page errors
- `axe.json` — raw accessibility scan data
- `observations.json` — browser-time geometry, heading, computed-style, hit-test, and configured-token facts without review verdicts
- `metadata.json` — commit/dirty identity, flow, state, viewport, selected color scheme and axis status, target provenance, timestamps, platform, browser/runtime, and Idiom versions

For a faster iteration, scope a fresh `capture` or `check` with comma-separated lists:

```sh
idiom check studio-lab --states editor,settings --viewports desktop --schemes light
idiom capture studio-lab --states editor --viewports mobile,desktop
```

Omitted flags retain the flow's full effective matrix. Lists trim whitespace and reject empty, duplicate, unknown or flow-excluded values. Selection preserves manifest order, intersects each state's viewport restrictions, and supports published-flow widths. State IDs match exactly, including generated route and toggle IDs: selecting a base state does not select its generated combinations. A scope with no effective tuples fails before setup, builds, server launch or output creation. Internal finding verification continues selecting exact coordinates.

Every new capture writes a versioned `run.json` alongside the tuple artifacts, recording its source, declared and selected matrices, probe placement and capture timings. `baseline.md`, `report.md` and `report.html` disclose selected versus successful tuples, intentionally skipped tuples, omitted states/viewports/schemes, and unsuccessful selected tuples. `check --json` includes structured `scope`, `coverage` and `timings`, even for clean checks. Scope flags require a fresh capture and cannot accompany `check --from` or `--latest`; replay uses the stored scope. Unscoped `--latest` skips recorded partial runs. Older runs without a record retain legacy full-matrix behavior. Uncaptured baseline coordinates remain uncovered when comparing findings.

Live probe progress goes to stderr before initialization and as each attempt starts/finishes, including state, completed count, selector and phase. Library callers can supply `onProbeProgress`; otherwise they remain silent. Timings also retain the five slowest attempted controls across the run, including selector, elapsed milliseconds and timeout outcome. JSON stdout remains a single result; stored-run replay preserves these historical control timings.

Completed `capture` and `check` commands print phase timings to stderr in milliseconds: build, server readiness, each tuple capture, probe, and deterministic checks. Tuple totals include probe time, which is displayed as an included submeasurement. Statuses distinguish measured, reused, skipped, unsupported and unavailable work. Capture-only runs skip checks. Rechecking a stored run preserves `run.json` and labels its capture phases as historical evidence; current checks are timed separately in versioned `checks-timings.json`, which also lists each tuple's check time (`tuples`). Legacy historical timings are unavailable. Timing values are excluded from deterministic findings.

Capture runs setup steps sequentially to full process exit. Web targets perform the configured server build, own the application server through readiness and teardown, and use a fresh browser context for every tuple. Electron targets skip the server and launch a fresh application for every tuple. An expectation or tuple-capture failure is recorded in metadata and the completed report; remaining tuples still run, artifacts are published, and the command then exits `1`. Setup and fatal publication failures stop immediately with an actionable error. Owned servers and Electron applications are closed on success, failure, and interruption.

Electron evidence has two disclosed provider boundaries. Diagnostics are one final snapshot of the selected renderer's last 200 Playwright-retained console messages followed by its last 200 page errors; auxiliary windows are excluded. Accessibility uses axe legacy mode because an Electron persistent context cannot open axe's normal aggregation page. Cross-origin frames are therefore not analyzed, and axe's `frame-tested` rule identifies untested frames. All six artifact names and downstream behavior remain the same as web capture.

Before publication, Idiom scans every staged artifact for non-empty inherited or configured environment values named `*_TOKEN`, `*_SECRET`, or `*_KEY`. A match identifies only the variable and artifact, removes the private staging/data directories, and publishes nothing. Capture makes no model or external API calls; after dependencies and Chromium are installed, its only HTTP traffic is to the configured loopback application.

Reproducibility is a same-machine contract because the booking app deliberately uses system fonts. Context settings, device scale, iteration order, and artifact paths are pinned. The app also intentionally mints new private booking slugs on every fresh seed: Idiom uses the raw setup-derived URL for browser navigation and persists the stable setup-output declaration plus a state-keyed URL template. Therefore unchanged consecutive runs have equivalent screenshots and metadata after removing only the named timestamp fields.

For setup-stdout-derived navigation values, saved DOM, console and accessibility text replace the complete URL, non-root pathname and every nonempty route segment, including encoded/once-decoded segments and their ordinary JSON-string and HTML-entity forms. The same sanitizer covers captured observation/timeline strings and tuple failure messages. With no route schema to identify private parameters, every segment is a candidate, including short ones. A distinctive segment (6 or more characters with a digit or punctuation, such as `private-slug` or `offer-k2j3h4`) is also matched glued to other text: in stored text, markup attribute values and selectors (class names, ids, attribute values). **Short or letters-only segments are matched as whole tokens only**, never as substrings inside larger words, CSS identifiers or percent escapes, so a short or letters-only private value glued to other text or inside a class name is not redacted. In saved DOM and accessibility HTML snippets they are replaced in text and attribute values, never in tag or attribute names, and in selectors never in tag-name position (so a route segment such as `b` or `button` leaves the markup and path-style selectors intact). Captured observation/timeline text and selector identities are redacted while structural fields (such as statuses, tag/role names and measured CSS) remain intact; selector-keyed screenshot geometry follows the redacted selectors. A redacted selector holds `{setup-stdout:<state>}`, so it will not match the live page as written; `idiom fix` handoffs say so. Probe rounds and replay merges use raw in-memory identities, with redaction applied to their completed evidence before checks and saving. Literal state URLs are recorded exactly. Screenshot pixels and the rendered browser state are unchanged. This bounded replacement does not discover arbitrary secrets or all possible encodings; the separate environment-value publication scan still checks configured secret values before publication.

Probe, time-budget and color-scheme settings are in [configuration.md](configuration.md#capture-settings); production builds are in [configuration.md](configuration.md#production-builds).

**Development-server warning.** A development server behaves differently from production (error overlays, unminified timing, dev-only console warnings), and findings it causes are not real. While capturing each HTML page, Idiom looks for signs of one: a Vite client script (`/@vite/client`), a webpack dev-server or hot-middleware client script, a framework error overlay element (`<vite-error-overlay>`, `<nextjs-portal>`, the webpack dev-server or React refresh overlay), a Next.js development build (`__NEXT_DATA__` `buildId: "development"` or `/_next/static/development/` scripts), or a React development build (a `react-dom.development.js` script, or development-only debug fields on React's rendered elements). `capture` and `check` then print one warning naming the first sign and where it was seen, for example `Warning: booking looks like it was captured from a development server (script /@vite/client on home/desktop). …`, suggesting `server.build` with a production start command. The sign is recorded in `run.json` as `devServer: { kind, evidence, state, viewport, colorScheme }` (`kind` is `vite-client`, `webpack-dev-server`, `error-overlay`, `next-development` or `react-development`) and `check --json` carries it as `devServer`. Detection never fails a capture and changes no finding. Set `checks.devServer` to `"allow"` to skip it; see [configuration.md](configuration.md#checks).

### Capture a fixed commit

```sh
idiom capture booking --ref HEAD~1
idiom check booking --ref HEAD~1
```

`--ref <commit-ish>` resolves a local commit once, creates an owned detached worktree under the invoking project's `.idiom/cache/worktrees/`, then builds and captures that revision. It uses the revision's committed project configuration, named flow, setup commands, design inputs and application sources, preserving nested project locations. The invoking checkout can advance or remain dirty while the capture stays pinned. Missing history is not fetched automatically.

| Command | Option | Meaning |
| --- | --- | --- |
| `capture` | `--ref <commit-ish>` | Fresh capture of a fixed commit; supports scope, `--prod`, `--port` and `--out`. |
| `check` | `--ref <commit-ish>` | Fresh capture and review, with baseline ancestry and initialization pinned to that commit. |

For Node applications with dependencies, Idiom installs into the detached tree from its own metadata: Bun/pnpm use `install --frozen-lockfile`, npm uses `ci`, Yarn 1 uses `install --frozen-lockfile` and modern Yarn uses `install --immutable`. The matching executable must be installed and dependency downloads may require network access. A package without a lockfile uses `npm install --package-lock=false`, which has weaker dependency reproducibility. Dependency-free projects need no implicit install. Configured flow setup runs afterwards. Non-Node projects use their configured setup/build. The total `capture.maxMinutes` budget includes preparation and dependency installation.

The environment is inherited, but untracked `.env` files and caller `node_modules` are absent. Supply needed environment variables before invoking Idiom or use committed setup configuration. Ref captures always start an owned server, including when the revision config enables `server.reuse`; production build reuse is disabled. `check --ref` cannot accompany `--from`, `--latest`, `--changed`, `--gate` or explicit `--reuse-server`. Scope, `--all`, `--since-baseline` and `--baseline-file` retain their existing restrictions.

Reports, finding/ruling names, decisions, agent records and baseline JSON/pixels belong to the **invoking checkout's project**, including when it is a linked worktree. Relative `capture --out` still resolves from the original invocation directory and follows the same destination-safety rules. A default `check --ref HEAD~1` can initialize a baseline for that historical commit without `--all`. `--ref` alone adds no decision-log entry, and stored reports remain usable by `idiom decide` after cleanup. Temporary worktrees are removed on success, failure, SIGINT and SIGTERM after owned processes stop; SIGKILL cannot guarantee cleanup. Cleanup failures are reported.

## check

Temporal findings include an optional `filmstrip` path in `--json`, including baseline comparisons and grouped representatives. `screenshot` still names static evidence. Markdown reports link the contact sheet, and HTML reports show it inline with horizontal scrolling, including deferred findings. Stored reports embed the PNG and need no browser session to regenerate. See [filmstrip configuration](configuration.md#capture-settings) for explicit action requests and offsets.

`idiom check` protects the flow against regressions by default. On the first check of a flow with no committed baseline it records the already captured clean HEAD, announces the acceptance, and passes: existing defects become pre-existing. Commit the generated `.idiom/baselines/<flow>.json` (and the pixel directory for a published flow). Later checks report **New**, **Fixed**, and **Pre-existing** findings with the baseline SHA, and gate only new live deterministic occurrences. The capture runs once; repeated checks never advance the baseline automatically. If some tuples failed, the first check records no baseline: it reports the findings for the successful tuples, lists the failed ones as coverage gaps (`captureFailures` and `baselineNotRecorded` in `--json`), prints `Baseline not recorded: 3 of 120 tuples failed (<list>). Findings for the other 117 are above.` on stderr and exits 1, even with `--fail-on never`. A capture interrupted by `Ctrl-C`, `SIGTERM` or a hard kill keeps the tuples it finished in a visible, unverified run; see [troubleshooting](troubleshooting.md#a-run-was-interrupted).

**An interrupted check still reports.** When `idiom check` (plain, `--changed`, `--gate`) or `idiom nightly` is stopped part-way by `Ctrl-C`, `SIGTERM`, a fatal browser error or `capture.maxMinutes`, and at least one state was captured, it reviews the states that finished and writes the normal report, headed `Incomplete run: <cause>. N of M finished. In progress: <state>/<viewport> (<phase>).` The other states are listed under `Unfinished states:`, each in progress, "captured, probe incomplete" (its capture finished but its probe evidence was not final), "captured, incomplete" (a retry or design reference was still owed) or not started. They are unjudged like [errored states](#reading-check-results): the run exits 3, or 1 when a finished state has a blocking finding, and `--deferred warn` does not waive it. `--json` adds `incomplete: true`, `interruption` (`interruptions` with each `flow` under `--changed` and `--gate`) and `unfinished` on each such `erroredStates` item. With probing on, a state counts as finished only once the probe phase ends, so a run stopped before then judges only the states that owed no probe. After a signal, `--changed`, `--gate` and `nightly` start no further flow. A second `Ctrl-C` during that review ends the process; the run's `partial-report.json` is already on disk. Only check reads an interrupted run this way: `--from`, `--latest`, `report`, baselines and MCP keep refusing it.

A death no handler sees (the process runs out of memory, `SIGKILL`) writes no report, but the run keeps a current account of itself: `run.json` names the state(s) in progress (`inProgress`, written as each pass starts) and the checkpointed tuples that still owed a probe, retry or design reference (`owedTuples`), and `partial-report.json` beside it lists the finished, captured-but-incomplete, in-progress and not-started tuples at every checkpoint (`incomplete: true`). A completed run removes it. The next command that touches the run marks it interrupted and names the state that was in progress, and so does [`idiom doctor`](#doctor).

Initialize on the branch state you want to preserve. A dirty or historical capture cannot initialize a HEAD baseline: commit or stash, capture clean HEAD and retry, or use `--all` to inspect every open finding.

Before it starts the server or captures anything, `check` runs a preflight: it validates the project and flow, reads the finding-name registry and, when this run would record the first baseline from a fresh capture, checks that the tree is clean. A refused preflight exits `2` in seconds with one line, for example `baseline refused: tree dirty: src/app/page.tsx, styles.css (commit or stash, or pass --all)`. Files Idiom writes itself and Git-ignored paths never count as dirty; [configuration.md](configuration.md#baselines) lists them. See [Exit codes and setup failures](#exit-codes-and-setup-failures). Once a baseline exists, checks can compare dirty working changes normally. A check never changes a file Git tracks: when the committed baseline has no record reachable from HEAD, it applies no baseline, lists all open findings and says `baseline not applied` with the `idiom baseline rebase` or `idiom baseline record` command to run. After intentional changes, run `idiom baseline accept <flow>` and commit the updated record. This is model-free and repeatable:

```sh
idiom check studio-lab                 # initialize once; then gate new findings
idiom check studio-lab --latest        # reuse the newest passing capture at HEAD
idiom check studio-lab --from <runId>  # or a specific stored run
idiom check studio-lab --baseline <runId>  # only findings that run did not have
idiom baseline accept studio-lab       # explicitly accept intentional changes
idiom check studio-lab --since-baseline # strict: require an existing reachable record
idiom check studio-lab --emit-tickets .autobuild/tickets # propose clustered repairs in triage
idiom check studio-lab --all --top 10  # show ten top issues first in the full view
idiom check studio-lab --all           # report AND gate every open finding; expand siblings
idiom check studio-lab --json          # new findings, fixed and preExistingFindings
idiom check studio-lab --fail-on minor # exit non-zero at this severity (default major; or never)
idiom check studio-lab --all --ungrouped # full view, one entry per finding
idiom check studio-lab --probe-budget 0 # no probe run target for this capture
```

### Which commit was checked

Every check names the commit it tested and how far that is from the base branch, in one line on stderr before it captures anything:

```text
tested: 1a2b3c4d5e6f on origin/main (9f8e7d6c5b4a): 3 behind, 0 ahead
```

The report repeats it under `Captured commit`, and `--json` carries it as `run.tested`: `commit`, `short`, `base`, `baseCommit`, `ahead`, `behind`, and a `note` when something is missing. The base is the remote's default branch, else `main` or `master`. With `--from`, `--latest` or `--ref` the line names that run's commit and comes just before the results. When there is no Git repository or no base branch, the line says so (`tested: commit unknown (not a Git repository)`) and the check still runs. The line does not fetch, so the counts are only as current as your last `git fetch`. `--plan-only` does not print it.

`--expect-base <ref>` makes a scheduled job refuse a stale tree:

```sh
idiom check studio-lab --expect-base origin/main
```

A remote branch such as `origin/main` is fetched first. The check then runs only when HEAD is at `<ref>`, or has it plus commits that each touch only the project's `.idiom/` directory (recorded decisions or baselines, for example, and clean merges of the base). Otherwise it exits `2` before any server or capture, with one line naming HEAD, the ref and the distance, and a `Fix:` line:

```text
check: HEAD 1a2b3c4d5e6f is 3 commits behind origin/main (9f8e7d6c5b4a), 0 ahead; --expect-base requires HEAD to contain it
```

It also refuses when the ref does not resolve, when the fetch fails (it cannot confirm the tree is current), and outside a Git repository. A commit SHA, a tag or a local branch is compared as it is, without a fetch, so name `origin/main` rather than `main` to compare with the remote. Uncommitted changes are not judged. It works with `--changed` and `--gate`, but not with `--from`, `--latest` or `--ref`, which check another commit.

### Which states were compared with a design

A check that finds nothing has not matched a design unless one was compared. Every flow check prints how many of its states were, with or without findings:

```text
design: 2 states, 1 compared with a design; without one: create. Add one: idiom design add <state> <board>
```

The line names up to five states without a design, then `+k more`, and ends with the `idiom design add` hint when the flow has a design on some state. States whose declared design was not compared follow `not compared:` with the reason, such as a [reference that did not render](design-compare.md#when-a-design-reference-does-not-render). It is information only and never changes the exit code.

The report header repeats it as `Design:`, and `idiom nightly` prints it under each flow. `--json` carries it as `run.design`: `states`, `compared`, `without` (every state id), and `notCompared` (`state`, `reason`) and `hint` when they apply. With `--changed` and `--gate`, the text line is per flow and `run.design` adds the checked flows up, with ids as `<flow>/<state>`.

### Stress the content and layout

`idiom check booking --stress` captures the selected states again with all six
worst-case profiles, or the list in `checks.stress.profiles`.
`idiom check booking --stress long-text` runs just that profile. Put the flow
before `--stress`: its optional value would otherwise consume the flow name.

| Profile | Worst case |
| --- | --- |
| `long-text` | Text repeated three times, with an unbroken first word |
| `empty` | Lists and optional fields emptied |
| `huge-numbers` | Standalone integers expanded to `987,654,321` |
| `rtl` | Right-to-left document direction |
| `zoom-200` | Half the base viewport's CSS width and height, equivalent to 200% browser zoom; bases at least 640px wide only |
| `narrow` | One 320px viewport, unless a declared viewport is already 320px or narrower |

Content profiles use the project's configured fixture query parameter when it
covers the flow and profile. Findings and reports label this **fixture hook**
(`injection: "data"`). Otherwise Idiom substitutes the reached page's content
before capture and labels it **DOM substitution** (`injection: "dom"`). A
covering hook always wins; Idiom never also substitutes that tuple's DOM.
Viewport profiles use `injection: "viewport"`. See
[stress configuration](configuration.md#stress-profiles) for hook setup and
substitution limits.

Stress captures use the default color scheme only, on web flows, excluding
generated toggle combinations. Existing overflow, clipped-text, overlap,
text-occlusion, responsive-layout, toolbar, word-break, contrast and layout-shift
checks judge them; model critique and interaction probing do not run on stress
tuples. Ellipsis truncation is not reported by the existing clipping checks;
they do not inspect `title`. Layout shift is not judged after DOM text/list
substitution; RTL direction is set before app scripts, so its load shift remains
measurable. Stress findings already present with the same rule and selector in
the base tuple are left out: the stress profile reports the additional defects
it caused.

Findings carry `stress: { profile, injection }` in JSON, a `[stress: long-text,
DOM substitution]` suffix in text, and labels in Markdown and HTML reports. The
JSON summary also carries `stress.profiles` with tuple and finding counts and
`stress.skipped` with reasons.

A one-off `--stress` run leaves stress tuples out of the baseline and digest.
Their findings remain new and count against `--fail-on` on every run, including
the first. With `checks.stress.gate: true`, all checks and baseline captures
include the configured profiles; those findings are baselined and only new
regressions block a later check or gate. The gate budget estimate includes the
additional capture work. Turning this on can expose existing stress defects as
new until you fix or explicitly accept them.

`--stress` needs a fresh working-tree capture and cannot be combined with
`--gate`, `--changed`, `--from`, `--latest` or `--ref`. To add stress profiles to
`--gate` and `--changed`, configure `checks.stress.gate: true` instead.

### Reading check results

`check --json` includes optional `humanFound` counts and open entries when human-found misses have been logged; see [learn](#misses-idiom-has-not-caught-yet). The same metric appears once in text summaries.

**Trend across runs.** Every check summary ends (before `Full report:`) with the flow's trend over its last five checked runs, oldest first, so a team can see whether the flow is getting better or worse:

```text
Trend for booking (last 5 runs, oldest first; open blocker/major/minor, acknowledged and rejected excluded):
  2026-11-01 abc1234  0/3/5
  2026-11-03 def5678 (dirty)  0/2/5
  2026-11-05 0a1b2c3  0/1/4  coverage gap: 2 of 12 tuples missing — not comparable
  2026-11-06 9f8e7d6  0/1/4
  2026-11-08 1234abc  0/1/3
```

Each line is a run's completion date, commit (with `(dirty)` for an uncommitted tree) and its open blocker, major and minor counts. The trend reads the digest record each check stores in its run (the same one [digest](#digest) reads), so it starts with the second check of a flow and needs nothing re-run. Only full-scope runs count: runs scoped with `--states`, `--viewports` or `--schemes`, and `--changed` and `--gate` runs of part of a flow, are left out. Counted findings are open deterministic occurrences at blocker, major or minor; info, tuple failures, acknowledged findings and rejected findings are not counted. The current decision log applies to older runs too: a finding rejected today (by rule, or by its finding id) no longer counts in the runs before the decision, so older counts can drop after a decision. A run with failed, interrupted or busy-host tuples is marked `coverage gap: N of M tuples missing — not comparable` (or `deferred (busy host)`), so a drop caused by missing tuples is not read as improvement. One run prints no trend. `--json` carries the series as `trend: { flow, runs: [{ runId, completedAt, commit, dirty, blocker, major, minor, coverageGap? }] }`, where `coverageGap` is `{ missing, selected, kinds }`; it includes a single run. `--gate` and `--changed` print and carry one trend per flow summary. [`idiom report`](#report) prints the trend for every flow.

Every check ends its stderr with one **Timing** line naming where the run's time went and the slowest phase, for example `Timing: 2m41s — build reused, server start 12s, capture 1m50s (probe 1m02s), checks 9.0s; slowest: probe`. Capture is wall clock from browser launch to the last tuple; the probe is summed lane time and is included in capture. `--json` carries the same breakdown as `timing` (`totalMs`, `phases.{build,serverStart,capture,probe,checks}`, `slowest`). Multi-flow `--changed` and `--gate` runs print one line per flow and a combined line last. The multi-line `Timings:` block above it is unchanged. When a check is slow, read this line before reaching for anything else.

Every check that probed prints **Probe coverage**: per state, how many controls the interaction probe completed, timed out on or never reached, and the most common not-reached reason. A warning follows when more than 10% were not reached.

The block starts with one line for the whole run:

```
probe coverage: N% of candidates reached (R of C routes probed at least once)
```

It counts only controls in scope. A row left out on purpose is not counted at all: unchanged since the gate's reference run, outside the changed surface, a repeated-row sample, past `checks.probe.maxControls`, past the nested-menu limit, or unavailable. A row lost to time or budget counts as not reached. Those reasons are `flow probe time exhausted`, `run budget reached`, `flow budget share`, `state budget`, `capture.maxMinutes`, `held replay reserve`, `nested-menu budget`, `probe stopped early: …`, `assigned state … did not complete`, `not completed in any state that shows it (tried …)` and `nested items not reached in any state that shows it`. The last two are what a control gets when later rounds also ran out of time. Completed, timed-out and skipped rows count as reached, as do controls reused from another state. A route is a state with at least one in-scope control, or one that timed out before producing any evidence. N is rounded down, so 99.6% reads 99%. Below 25%, or when no route was probed, the line starts with `warning: `. `--changed` and `--gate` print one line over every checked flow instead of one per flow. Reports and MCP show the same line. `--json` adds `probeCoverage: { reached, candidates, routesProbed, routes }`: per flow on a single check's summary, and summed at the top level for `--changed` and `--gate`. It is absent when nothing was probed.

Each check summary (a full run, and each checked flow of `--changed` and `--gate`) carries `surfaceKinds: [{ state, kind, source }]`: every reviewed state's [surface kind](configuration.md#surface-kinds), with `source` `state`, `flow` or `default`. Reports show `Surface kind: <kind> (<source>)` under each state and, on a finding whose severity a declared kind moved, `Severity by surface kind: minor -> major on read`. When the flow declares a kind anywhere, the text output adds one `Surface kinds: operate ×12, read ×2` line; flows that declare none print nothing new.

**The probe reaches every route before going deep.** In a flow's first probe round, each state is granted time for at least one control (`checks.probe.controlTimeoutMs`) before the rest of the round's time is split by assigned work. The state's replay and enumeration are covered too: until its first control settles, the state may use any spare wall time except the floors other states still need, and never past the run's target. While the round's time is too short for everything that is queued, a state stops after its first control if another state has not reached one yet. What it leaves is requeued for later rounds and, if those run out, reported as `not reached: flow probe time exhausted`. Time a state gives back goes first to the states that have not reached a control. When the budget is ample, none of this changes what is probed.

**Value order.** Within a state, controls are probed most valuable first. The tiers, in order: controls the change touches (near the gate's changed surface, or rendering differently from the gate's reference run); submit actions; the probe's own check candidates (duplicate names, unexplained glyphs and popups, text buttons), by their check priority; ordinary controls; and repeated rows (flagged repeated, part of a repeated group, or the same role, name and region three or more times). A changed control is always first. Otherwise a repeated row ranks last even when it is a submit action or a check candidate, so a per-row "Book" button repeated down a list waits behind the page's single controls. Ties keep DOM order. Controls a run requested first, its own controls, shared chrome and controls an earlier state left keep their group order, and the tiers apply within each group. Results are still printed in DOM order.

`--probe-budget <ms>` sets the probe's run target for one fresh capture (default `checks.probe.flowBudgetMs`, 400000); `0` means no target. It cannot be combined with `--from` or `--latest`. See [configuration.md](configuration.md#capture-settings).

The full `--all` view starts with **Top issues** (five by default, adjustable with `--top <n>`), ranked by salience × prominence, then worst severity and first-seen order. Salience is a fixed rule/category policy. Prominence uses viewport-clipped area, visibility, primary region/action and bounded logarithmic state/place breadth. Known deterministic rules aggregate across selectors, with explicit adjacent-gap and clipping repair families. Compact output shows one prominent example and the family occurrence count; `--all` exposes every original group's evidence, rule and decision command. See [the ranking model](ranking.md) for the normative salience table, exact formula, fallback grouping, tie rules and worked example.

Findings from different rules that share one source — the same design token or custom property, component, authored style rule or failing region — appear as one **root cause** entry (for example ``N. [minor] root cause — `--r-md` is not applied: 9 controls render 4px against 8px``), followed by its confidence, grouping evidence, a suggested fix where there is one, and every symptom (rule, element, measurement, group id). It ranks by its best symptom plus a bounded breadth factor. `--all` lists each symptom group with its own decision command; JSON adds `rootCause` to the issue, with every symptom's finding ids, fingerprints and status. Findings, groups, decisions and `--fail-on` are unchanged.

The same element failing the same rule in several states, viewports or color schemes remains one group: `Seen: seen in 2 states; viewports: mobile, mobile-short; schemes: light, dark (8 coordinates)`, member finding IDs, one representative crop, and `idiom decide --group <id>`. A collapsed issue's decision command applies only to its example group; use `--all` to decide other elements individually. Finding IDs, fingerprints and decisions stay per member, so `--fail-on` and the blocking count are unchanged, and a decision on one member still suppresses only that member. `--all --json` keeps every open finding in the flat `findings` array and the existing `groups`, each with every member and its coordinates (`state/viewport[/scheme][#combination]`). It adds the complete ranked `issues` array with group IDs, element/places/finding counts, constituent rules, salience, prominence, score, the primary-action signal and the winning score inputs. Every group appears in exactly one issue. Default JSON uses `findings` for new occurrences and `preExistingFindings` for existing occurrences, with `fixed` and `baseline` provenance. Full mode JSON also includes `groups` and `issues`. Reports, `groups.json` and legacy `--baseline` retain their existing forms.

`--emit-tickets <dir>` writes spec-standard proposals for this check's persisted, actionable findings, grouped by observed component and category within the flow; the symptoms of one root cause form one ticket across categories, with an "all symptoms clear" criterion. It requires no acceptance decision and creates none. Deferred-only and occurrence-only rows are excluded; in default and recorded-baseline modes, only reported new material findings qualify. The directory is a **file tracker root**: `.autobuild/tickets` writes beneath `.autobuild/tickets/triage/`; passing the `triage/` directory itself works too. Existing member identities suppress retries, including after a ticket is renamed or promoted. Crop links point to the retained report, with full screenshots as fallback and missing crops marked unavailable. Ticket counts, covered IDs and paths appear in text and the optional JSON `tickets` result. Emission runs before `--fail-on` is applied, so a failing check still deposits its requested proposals. Without the flag, check output and behavior stay unchanged.

A recorded baseline is a small committable file at `.idiom/baselines/<flow>.json`: deterministic finding fingerprints and aliases per state, viewport, color scheme and combination, plus the captured commit, version and checks configuration hash. It contains no screenshots. `baseline record <flow>` and `baseline accept [flow]` require a clean captured tree and accept `--from <runId>`, `--latest`, `--prod`, `--port`, `--json`, `--isolated-registry` and `--out <directory>` (overrides both JSON and pixel destinations). Accept infers the flow only when exactly one is configured; otherwise it lists the choices. It stores the capture's commit, even when replayed later, and replaces an existing record for that commit. Each file retains up to twenty records.

`baseline record <flow> --resume` continues the newest capture of the flow when it was interrupted: by `capture.maxMinutes`, a crash or a signal. It keeps every tuple whose evidence was final (after its probe and design reference), captures only the rest, and records one baseline over all of them, the same one an uninterrupted capture records when the probe is not time-bound (finished states keep their evidence; remaining states are probed within the run's budget). It needs the same commit and a clean tree, the same capture configuration, selected tuples, toggle declarations, Idiom version and production mode as the interrupted run, and refuses otherwise with the reason, for example `cannot resume run <id>: it captured <commit> but HEAD is <commit>`. It cannot be combined with `--from` or `--latest`. With toggles, a base state's combinations at one viewport and scheme are kept or recaptured together; a state that ran out of `capture.stateMaxMinutes` is always recaptured. The kept and new tuples become one ordinary complete run under `.idiom/reports`, which `--from` and later gates read like any other; the interrupted run is left as it was. A fresh baseline capture that stops says how many tuples it kept and prints the `--resume` command.

In text mode, `baseline record` prints the slowest tuples on stderr with their capture, probe, artifact, secret-scan and check times (`timing.slowTuples` in `--json`). Tuples of a state over `capture.stateMaxMinutes` are left out of the baseline, and a line names the state, the limit and the step; `--json` lists them in `stateBudgetFailures`.

`baseline advance [flow]` records the target branch's tip for the build gate instead; see [Gate a build](#gate-a-build).

`baseline rebase <flow> [--onto <rev>] [--dry-run]` re-anchors records after the repository moved to a new Git history with the same content (moved to another organisation, squashed, filtered or imported). Every record is anchored on a commit, so after such a move none is reachable from HEAD: `--since-baseline` and nightly refuse the flow and the gate calls it unjudged, although the baseline is still true. Each record also stores `tree`, its commit's Git tree id. For each record whose commit is not an ancestor of `--onto` (default `HEAD`), rebase takes that tree (the stored `tree`, or `<commit>^{tree}` while the old commit object still exists) and searches the first-parent history of `--onto`, at most 10,000 commits, for a commit with exactly that tree; the nearest one wins. On a match it rewrites the record's `commit` and `tree` and keeps everything else: tuples, findings, `recordedAt`, `configHash` and `idiomVersion`. Pixel baselines, decisions and finding names don't key on commits and are untouched. The tree is the whole repository's, so a project in a monorepo subdirectory matches only when the entire repository tree is identical. A record it cannot re-anchor is left unchanged and listed with its reason: `no tree recorded; re-record with idiom baseline record <flow>` (written before Idiom stored trees, and the old commit is gone, as in a fresh clone of the new history), `no commit with tree <tree> in the last 10,000 first-parent commits of <rev>` (the content differs: re-record), or `a record already exists at <sha>` (another record already sits on that commit; the newest record wins). Each re-anchor prints `re-anchored <old> → <new> (tree <tree>)`, then a summary line ending `; commit <path>`. `--dry-run` prints `would re-anchor …` and writes nothing. It exits `1` when nothing was re-anchored (dry run included) and `0` otherwise. It needs no capture and no clean tree, and edits only the committed `<flow>.json`, so commit it afterwards. When `--since-baseline`, nightly, the gate or `baseline advance` finds no reachable record but an unreachable record's tree is in that history, the message names it: `Fix: idiom baseline rebase <flow> (same content at <sha>)`. A `cannot establish baseline ancestry` error (a missing commit object) also suggests it when the record stores a tree.

Default checks and `--since-baseline` select the recorded ancestor nearest HEAD by Git commit distance, with recording time breaking ties. Demonstrably unrelated branch records are skipped and retained. Missing Git objects or shallow-history uncertainty require fetching more history; they never authorize replacement. `--since-baseline` requires an existing reachable record. `--baseline-file <path>` selects only that compact file (relative to the invocation directory), also strictly: missing, malformed, wrong-flow or unreachable files fail without initialization. `--all` cannot accompany any baseline selector, and the three explicit selectors cannot be combined. Text and JSON separate **new**, **fixed** and **pre-existing** findings. The exit status and `--fail-on` apply only to new live deterministic occurrences, with rules, severity overrides and review lifecycle status applied. Each viewport participates independently, including findings beyond the report's attention cap. Fixed rows use the baseline's stored severity; a missing or failed tuple is listed as uncovered and cannot establish a fix. Suppressed findings still count as present evidence when deciding whether a defect was fixed.

A finding acknowledged with `idiom decide <finding> --ack <reference>` is listed under `Acknowledged (not counted): N`, one `- finding-12 [major] … — acknowledged (ABC-123)` line each, and is left out of the new and pre-existing counts, `blocking` and `--fail-on`, in every mode (default, `--since-baseline`, `--all`, `--changed`, `--gate`, `sweep`). It is never reported as fixed while it is still observed. An acknowledgement that lapsed prints one line saying why, for example `finding-12 was acknowledged for file-1592, which is now done; it counts again.` JSON adds `acknowledgedFindings` (each with `acknowledged: { reference, until? }`) and `acknowledgementLapses`. See [decide](#reject-accept-or-acknowledge).

A changed normalized `checks` configuration or installed check set warns that the baseline is **possibly stale**; comparison continues. Use `baseline accept` after intentional configuration changes. `idiom review studio-lab --since-baseline` supports the same gate, `--json` and `--fail-on` (the latter only gates review with this flag); model findings are counted separately as unclassified. Review also writes `baseline-comparison.json` beside its ordinary report.

Unlike `review`, `check` lists every open finding, including those past the review's `model.maxFindings` attention cap. `--baseline` makes it a regression gate: findings already present in the baseline run are counted but not reported. `idiom context` tells a builder, before they write anything, what `check` will reject: its **Craft checks** section states the project's own configured values, and the Idiom design floor at its end states the generic laws with their rule ids.

Every check and its settings are listed in [configuration.md](configuration.md#checks). The baseline directory setting is in [configuration.md](configuration.md#baselines).

### Where a new finding came from

When a check finds something that was not there in the previous complete check of the same flow (the run `digest` compares with), it records the commits the finding appeared between: the previous run's commit, where the finding was last absent, and this run's. The report shows it under the finding, and `digest` and `decide --list` show the same:

```
Appeared: appeared between abc1234 and def5678 (4 commits); likely introduced by def5678 "Add promo banner" (file-263).
```

Commits are counted on the first-parent line (`git rev-list --first-parent`), so a merged pull request counts once and its merge commit stands for it; in a squash-merge repository that is every commit. Within the range, Idiom lists the commits whose changed files map to the finding's state, using the same mapping as [`check --changed`](#check-only-changed-states). A shared file (a layout, global CSS, tokens, `.idiom/`) or a file with no known route maps to every state. When exactly one commit qualifies, it is the likely cause; with several, the line lists up to five (`commits touching this state: a1b2c3d, e4f5a6b`); with none, it says `no commit in range touched this state's files`.

For a merge whose subject starts `Merge pull request` or `Merge branch`, the subject shown is the first line of its body (the pull request title). A ticket id in the subject or body is shown in parentheses. Ids are matched with `attribution.ticketPattern` in `.idiom/project.json`, default `[A-Z]+-\d+|file-\d+` ([configuration.md](configuration.md#attribution)). The default also matches strings like `UTF-8`; set your own pattern if that is a problem.

The line also says when the range cannot be tied to commits: `(not a linear range)` when the earlier run's commit is not an ancestor of this one (a rebase or another branch), `(no commits between runs)` when both runs were at the same commit, `; plus uncommitted changes` when this run's tree was dirty, and `; checks configuration changed between runs` when the finding may come from configuration rather than code. Ranges longer than 200 commits record the range only. Nothing is queried beyond the local repository.

Attribution is stored in `<run directory>/attribution.json` when the check runs. A check never fails because of it; if it cannot be written, the check prints one `Warning: attribution not recorded: …` line. To find the exact commit, run [`idiom bisect <finding>`](#bisect).

### Check only changed states

```sh
idiom check checkout --changed              # one validated flow
idiom check --changed                       # every validated flow, affected states only
idiom check checkout --changed main         # explicit base commit/ref
idiom check --changed=main --json --fail-on never
idiom check checkout --changed --states cart,receipt --viewports mobile
idiom check --changed --budget 30m          # a longer run budget (default checks.gate.budgetMs, 3m)
```

Put the flow **before** `--changed`: a word immediately after bare `--changed` is its optional base. Ordinary `check` still requires a flow. Without a base, Idiom uses the merge base of HEAD and the locally available remote default branch (preferring origin), then local main/master when remote metadata is absent. If neither a default branch nor a merge base is available, it uses HEAD and explains the fallback. No fetch occurs. A missing repository, unborn HEAD or invalid explicit base is an error.

The diff includes committed changes from base to HEAD, staged changes, unstaged changes and nonignored untracked files, including deletions and both sides of renames. Next app/pages, SvelteKit, Astro and Remix route files and unambiguous colocated files select states at that route. Other sources follow transitive static imports, re-exports, relative paths and tsconfig aliases. A route-local component imported elsewhere selects those routes too. Dynamic URL paths, pathless groups and expanded/chained states use their validated URLs. Runtime rendering and monorepo package graphs beyond tsconfig resolution are not inferred.

Layouts and their dependencies, global CSS entry points, Tailwind/theme config, the project's design and product files (`design.designFile` and `design.productFile`, default `DESIGN.md` and `PRODUCT.md` in the project directory), design tokens and `.idiom/` configuration select every candidate state. A `DESIGN.md` anywhere else (fixtures, templates, another package) is documentation (`kind: "documentation"`) and selects no states, as in the gate. Paths the gate calls non-UI by path select no states either and are reported as `kind: "non-ui"` with the gate's reason: other documentation (`*.md`, `docs/**`), tests, `.github/**`, lockfiles, build scratch, Idiom's own reports and cache, and `checks.gate.nonUi` globs (see [Gate a build](#gate-a-build)). A diff of only such paths selects nothing and launches nothing. A changed file with no route owner or known importer (including deleted shared sources), an uncertain edge inside a global module, a malformed tsconfig and unsupported route conventions also fall back to every state, with the triggering file and reason shown. Narrower uncertainty stays narrow: states whose URL is runtime-derived (`urlFrom`) or whose target is not web join every source edit's selection, and so do the routes whose import walk reached an unresolved, nonliteral or malformed import. That file's `uncertainties` lists why they were added. Runtime builtins such as `node:fs` are external, not unresolved. A known route with no configured states, no changes or an empty explicit-state intersection selects nothing: no server, browser, review, baseline write or successful-check acknowledgment is produced.

Text says `checked N of M states`, explains every file mapping and all-state fallback, and lists skipped `flow/state` identities as `not checked`. N counts successfully checked states; selected counts are separate. Changed JSON is a `{ selection, checkedStates, checks }` envelope. `selection.git` contains requested/resolved base and fallback explanation; `selection.files` contains every changed path, mapping kind/reason, routes, import chains where available and affected states. `selected`, `skipped`, `candidates` and `fallbackFiles` disclose the final scope. Each `checks` entry has its flow and `checked` or `not-checked` status; only checked entries have a normal `summary` and run/report fields within it. Skipped states never count as passing.

Changed mode judges findings against the change's **base** (the merge base with the target branch, or the explicit `--changed <base>`) by default: a finding already present at the base is pre-existing, whatever the committed baseline says. It reads the comparison exactly as the gate does (see [Gate a build](#gate-a-build): a stored record that is current at the base, a cached base capture, or a fresh capture of the base), and captures the base whenever nothing stored covers it and the budget allows (below). If the base cannot be captured (it has no committed Idiom configuration, its install or server fails) it warns and compares with the nearest recorded baseline behind the base, else reports live findings with a `baseline not applied` explanation. It **never initializes or advances a committed baseline**. Explicit `--since-baseline` and `--baseline-file` keep their HEAD-relative selection and still require a usable record. `--baseline <runId>` suppresses findings already known in that stored run. Only a successfully recaptured tuple can establish a fix; omitted states remain uncovered. `--all` bypasses baseline comparison, and `--fail-on` gates new/open findings across checked flows with its usual severity policy (`never` disables the findings gate).

`--changed` requires fresh capture and rejects `--from` and `--latest`. Named-flow `--states` intersects inferred states after validating the IDs; viewport/scheme scopes work normally. With no flow, `--states`, `--baseline <runId>` and `--baseline-file` require a flow name. All selected flow options are checked before the first capture. `--prod`, `--advisory` and `--emit-tickets` work per selected flow with that run's provenance. A batch publishes one hook acknowledgment only when all selected captures succeed; failure, cancellation and edits during checking prevent acknowledgment.

**Budget.** `--changed` runs within a wall-clock budget: `--budget <duration>` (`30m`, `90s`, `2m30s`), else `checks.gate.budgetMs`, default 3 minutes. A bare number is milliseconds, as for `--gate`, so `--changed` refuses anything under one second (`--budget 30` exits 1 with `give a unit, e.g. --budget 30m`) before it starts. The budget only stops new work from starting: once it runs out, no new state, retry or probe round starts, while a state already under way finishes in every viewport and scheme, so a run can end somewhat past its budget. Idiom then writes the report of what it checked and prints, on stderr,

```
budget reached: checked 2 of 9 states; not reached: checkout/receipt, checkout/refund, …
```

and exits `3`, the deferral code a busy host uses, so `--deferred warn` continues to the severity gates instead. A state the budget never reached is never passing: its tuples fail with stage `run-budget`, are marked `budgetDeferred` (no `missing-state` finding, so `--fail-on` cannot trip on them), make the summary's `verdict` `deferred`, count toward `N selected captures failed` with a `Budget reached:` line in `baseline.md`, read `Review deferred: budget reached before this state.` in the reports, and block the hook acknowledgment. The first state of a run is always checked, even on a spent budget; a later flow the budget never reached is `not-checked` (`budget reached before this flow started`) with its states listed. The changed states come before the base: a base capture gets at most half the budget, and none starts when less than half is left. Base tuples it could not reach fall back like any failed base capture (`base capture failed for … (budget share reached)`), and a skipped one says `base capture skipped: budget reserved for the changed states`; stored records still apply either way. `--json` adds `budget: { budgetMs, elapsedMs, reached, notReached: [{ flow, state }] }`, plus top-level `verdict: "deferred"` and `budgetTuples` when it ran out; `run.json` records `budget` and `budgetTuples`. `--gate`, `idiom watch` and the MCP tool keep their own behaviour and enforce no run budget.

Capture keeps about one state's screenshot, DOM and axe results in memory at a time: each settled tuple's are parked under the run's staging directory until they are written, so memory stays flat as a flow grows.

### Gate a build

```sh
idiom check --gate                      # every flow, affected states only, 3m budget
idiom check checkout --gate             # one flow
idiom check --gate --budget 90s         # budget: 90s, 3m, 2m30s or milliseconds
idiom check --gate --reuse-server       # capture the dev server already at readyUrl
idiom check --gate --changed main       # explicit base (default: AB_VERIFY_BASE, else the merge base)
idiom check --gate --json --fail-on major
idiom check --gate --plan-only --json   # the plan or skip only: no server, browser or capture
```

The base is `--changed <base>` when given; else, inside an Autobuild 1.10+ verify step, `AB_VERIFY_BASE` (a value that is not a commit here falls back to the merge base, with the reason in the plan); else the merge base with the default branch.

`--gate` is the check to run inside a build loop. It starts from the same changed-file mapping as `--changed` and makes it cheaper, says what it costs before it starts, and fits a time budget (`--budget`, else `checks.gate.budgetMs`, default 3 minutes).

- **Non-UI changes skip.** Documentation (`*.md` except the checked project's own design context, `docs/**`), tests (`test/**`, `tests/**`, `__tests__/**`, `*.test.*`, `*.spec.*`), `.github/**`, lockfiles, build scratch and Idiom's own reports are non-UI by path, as are `checks.gate.nonUi` globs. When every changed file is non-UI the gate prints `no UI changes since <base>; skipped` and exits 0 in well under a second: no import graph, server or browser. When the import graph is **complete** (route entries found, no unresolved, nonliteral or malformed import anywhere, no unmappable states), a script module that no route reaches and that is not a style, markup, asset or static-directory file (`public/`, `static/`, `assets/`, or beside an `.html` file) is non-UI too, so a server-only edit no longer drags in every state. Build and runtime configuration never counts as non-UI this way: `package.json`, `*.config.*` scripts, `middleware.*`/`proxy.*`, `.env*` and `tsconfig`/`jsconfig` change what every page renders, so they gate every state. On an incomplete graph that pass is off and the plan line says `non-UI detection off: <reason>`; declare server-only directories in `checks.gate.nonUi` instead. The design context is `design.designFile` and `design.productFile` (default `DESIGN.md` and `PRODUCT.md` in the project directory); a `DESIGN.md` or `PRODUCT.md` anywhere else (fixtures, templates, another package) is ordinary documentation. A change to the project's design file widens to every color scheme.
- **One viewport and scheme.** Each affected state runs at the first declared viewport and `capture.colorScheme`, unless the change touches responsive styles (`@media` on width/height/orientation, `@container`, Tailwind breakpoint prefixes, `useMediaQuery`, `matchMedia` with a width) or theme styles (`prefers-color-scheme`, `dark:`, `[data-theme`, `.dark`, `color-scheme`, the `colorSchemeAttribute`, global theme files), in added or removed lines or untracked files. Then it widens that axis and says which file did it. Explicit `--viewports` / `--schemes` win.
- **Probe the changed region.** Every probed run records a fingerprint per control (identity, rounded box, a fixed set of computed styles and text) in `observations.json`. The gate compares against the newest stored run with fingerprints that was captured from a clean tree at the base or an earlier commit. A dirty run, or one at a later commit, is never the reference: it may already contain the change (an earlier gate round in the same build, say), and a control the change broke would match it and go unclicked. the probe's own check candidates (duplicate names, glyph and unexplained controls, popups, text buttons) always run; another control is clicked only when it is new or renders differently. The rest are reported as `not reached: gate: unchanged since <runId>`, so probe coverage shows them. With no reference the probe runs unscoped and the plan says so.
- **Judged against the base.** A finding fails the gate only if it is absent at the build's base. Per flow the gate picks the cheapest record that speaks for the base, and prints which as `<flow>: judged against base <sha> (…)`:
  1. a recorded baseline or cached base capture made **at the base**, or at an earlier commit when every file changed between it and the base is non-UI by the path pass above (Idiom's own `.idiom/baselines/`, `decisions.jsonl` and name registries count as non-UI here). This needs no capture and is the common case when the baseline is kept fresh;
  2. otherwise a **cached capture of the base** in the shared base cache (below), reused across builds and worktrees, capturing only the tuples it lacks;
  3. otherwise a **capture of the base**: the same states, viewports, schemes and probe settings as the head, in a detached worktree of the base with its committed configuration and an owned server (as [`--ref`](#capture-a-fixed-commit) does), deterministic checks only, written to the cache. It writes no committed baseline, decision, digest or attribution.

  Base capture is priced like the head (same history, plus 30s for the worktree and dependency install, a default) and runs only when head and base together fit the budget; head coverage is trimmed first and never for the base. When it does not fit, or the capture fails, the gate does not hide it: `warning: base capture skipped (~40s over the 3m budget); comparing with baseline <sha>, N commit(s) behind base <sha> — findings already at the base may be counted as new; run idiom baseline advance <flow>` and it compares with the nearest recorded baseline behind the base. With no baseline reachable either (`<flow>: no baseline reachable from base <sha>; findings not judged (unjudged)`), or only one recorded under a different checks configuration (stale: the gate never judges against it), the gate has nothing to judge that flow against: its verdict is **unjudged** (below). Records are considered only when they are ancestors of the base: a baseline recorded on a branch that was **squash-merged** is not reachable from the target branch and is ignored, so record on the target branch or use `baseline advance`.
- **Unjudged and not covered.** The gate fails a build only for what it could attribute to the change. Two verdicts mark what it could not judge; both exit `3`, so `--deferred warn` (the wired Autobuild step) passes them with a warning, and like deferral the default `--deferred fail` returns 3 even with `--fail-on never`:
  - **unjudged**: a checked flow has no usable comparison (no baseline reachable from the base or only a stale one, and the base capture skipped or failed). That flow's open findings are reported but never gate, nor go to the `--handoff` round. Flows that were judged still gate as usual, so a real regression in one of them still exits `1`. The line is the first stderr line after [`tested:`](#which-commit-was-checked) (or, when the base capture fails at run time, the line right after its warning) and the last: `idiom check --gate: unjudged: no baseline for <flow> (no baseline reachable from base <sha> and no base capture); their open findings are not gated — fix: idiom baseline advance <flow>, or wire the autobuild-baseline finalize step (idiom init --wire) so baselines stay current`. When a flow's record left history but its tree is in the base's first-parent history (a history move), that flow's fix is `idiom baseline rebase <flow> (same content at <sha>)` instead, and the plan notes print `Fix: idiom baseline rebase …`.
  - **not covered**: every changed file with an identified surface is a coverage gap and no state shows it (the `warning: coverage gap:` line, including when no candidate state has a capture yet). Nothing is judged, since every finding comes from a state the change does not render: `idiom check --gate: not covered: <files> — no captured state renders the changed surface (<tokens>); nothing was judged — fix: add a state that shows it, or capture the states without one`. When flows also had no usable baseline, the line adds `; also no baseline for <flows> — idiom baseline advance <flow>`. A change whose surface some state does show is judged as usual, and the gap for the other files stays a warning.

    **The fix names the state to add when the capture already has it.** When the gate finds a coverage gap, it reads each web flow's newest capture for menus, popovers, disclosures and other surfaces no state shows open (the list [`idiom coverage --states`](#coverage) prints) whose trigger matches the changed surface's tokens: a class, CSS-module class, id or test id in the trigger's selector or in the id it opens (`aria-controls`), or a component name whose slug is in one of them (`SettingsDrawer` → `#settings-drawer`) or, without its role word, is the trigger's name (`Settings`). Matches are ranked as `coverage --states` ranks them and the top three are named: the fix becomes `add state "<id>" to flow <flow> (<state> › <surface>, <kind>): paste its draft into the flow's "states", then capture it` (or `add one of these states …` for several), and the plan notes print `suggested:` with each draft's JSON exactly as `coverage --states` prints it. The `coverage` condition carries the same drafts in its detail. With no match the fix is unchanged. Paste the draft, check its selectors, and capture it.

  `--json` adds `verdict: "unjudged"|"not-covered"` (it replaces `verdict: "deferred"` when both apply; `timedOutTuples` stays), `verdictReason`, `unjudgedFlows` and, when not covered, `notCoveredFiles`. `gate.plan.coverageGap.suggestions` lists the matching drafts as `[{ flow, kind, label, draft, note? }]` (absent with no match; `draft` is the `suggestion` `coverage --states --json` carries). Each `conditions` entry for a verdict carries `verdict` too. Outside `--gate`, `check` behaves as before.

  Every `check --json` payload that ran (a full run, `--changed`, and the skipped and ran forms of `--gate`) also carries `designVerdict`, the versioned [design verdict](schemas.md#design-verdict) computed at `--fail-on`: `status` (`pass`, `fail`, `unjudged` or `not-covered`), `reason`, `blocking`, and `findings[]` with rule id, element, measurement, fixed-when conditions and absolute evidence paths. The string `verdict` field above is unchanged, and so is every exit code.
- **Keep the base fresh cheaply.** `idiom baseline advance [flow]` captures the target branch's tip (the remote HEAD, else `main` or `master`; `--target <ref>` overrides) in its own worktree, from any checkout, and writes it to the shared base cache, so the next gates are case 1 with no capture. With no flow it advances every flow that needs it: a flow a stored record already covers by the rule above is `current` and captures nothing, a flow whose stored record is newer than the target is `superseded`, a flow another running advance is already capturing at this commit or a newer one is `covered` (no wait, exit 0), and a flow not on the target yet is `absent`. Only tuples the target commit declares are captured. If any capture fails, that flow writes nothing, the previous baseline stays, and the command prints `idiom: baseline advance failed for <flow> at <sha>: <reason>; the previous baseline is unchanged` on stderr and exits 2. Advances are serialised per project; `--wait <duration>` bounds the wait for another one (default `30m`). `--fetch` fetches the target's remote-tracking branch first, for a post-merge or finalize step. Run it after merges: init and upgrade wire it as an Autobuild finalize step, or as a GitHub job with `--advance-baseline` ([wiring](#wire-agents-ci-hooks-and-autobuild)). `--commit-file` also writes the committed `.idiom/baselines/<flow>.json` for a job that commits it on the target branch; `--prod` and `--json` work as for `record`. The cache lives in the Git common directory (`<git-common-dir>/idiom/base-cache/`), is untracked, shared by every worktree of the checkout, keyed by commit, checks configuration and Idiom build, and safe to delete. See [Advancing on every merge](configuration.md#baselines).

#### Gate conditions

- **Interaction removed (`contract-removed`).** Each captured state retains its named, reachable links, buttons, form controls and landmarks. The gate compares matching state/viewport/colour-scheme coordinates against the selected base. `contract: removed button "Save draft" from booking/review` is an **unjudged condition (exit 3)**. It is separate from findings and cannot be suppressed as a rule. Findings and pending questions in that state are excluded from the severity gate and fix handoff; other states still gate. Setup errors retain exit 2 and ordinary blocking findings in judged states retain exit 1. Neither `--deferred warn` nor `--fail-on never` waives an unauthorized removal. A state whose before inventory is missing is unjudged like a missing baseline: `--deferred warn` passes it with a warning, and a flow with no usable baseline at all reports only its baseline condition.
- **Authorize an intended removal.** Mention the complete accessible name in the spec's Acceptance criteria or Out of scope section, including nested prose. Other sections and fenced finding payloads do not authorize it. Matching ignores case and repeated whitespace and respects text boundaries. The gate reads the active `$AB_CONTEXT_DIR` manifest's materialized spec (or legacy `.ab/spec.md`); it does not search old phase folders. Alternatively, record `idiom decide --contract-removal "button Save draft" --reason "The draft workflow is retired"`. Decisions match the full role/name project-wide and keep actor, commit, timestamp and reason. A selected but unreadable spec is an error.
- **Renames, additions and unavailable evidence.** An unchanged role/name survives moves. After matching those identities, one unambiguous same-role replacement within one CSS pixel of the old document position is reported as `renamed`, with both names and coordinate, and does not block. Positional matching cannot judge whether the replacement has the same purpose. Additions never block. Duplicate names have set membership. Hidden, aria-hidden, inert and closed subtrees are excluded; offscreen and visible disabled controls remain. Historical captures and baselines without inventories are unavailable evidence, never an empty contract: the gate tries the existing base capture/cache within its budget, otherwise reports the affected states unjudged. Refresh with `idiom baseline advance <flow>` or recapture the base. Conditions clear only after all affected coordinates have been compared successfully and the identity is preserved or authorized.

`--json`, Markdown and HTML reports expose `interactionContract` separately from findings, including removed entries and authorization sources, renamed pairs and additions. Gate JSON also lists `unjudgedStates: [{flow, state}]`. The retained `interaction-contract.json` contains the comparison evidence. A contract-blocked receipt is `not-judged` and never claims the deleted subject as a fix. An explicitly authorized removed finding can pass as intentionally retired; its verdict carries `removalAuthorization` and remains excluded from fixed proof.


A deterministic gate is only worth its exit code if a build cannot pass it by weakening it. Every gate run also compares the project's own configuration and the vendored Idiom files with the base.

- **Config loosened.** The gate compares `.idiom/project.json` and `.idiom/rules.json` with the base (the merge base with the default branch, as `--changed` uses) and states every change that lets more through as a condition: a rule disabled (`checks.<rule>.enabled`, `checks.turnEnd.enabled`, `agent.hooks`), a tolerance raised (each numeric check setting has a looser direction: `checks.centeringTolerance` higher, `checks.minGap` lower, and so on; budgets and declared design values are not thresholds), `checks.turnEnd.failOn` raised, and in `rules.json` a new `suppress` override, a new `severity` override below `blocker`, or an existing override whose severity dropped or whose `match` changed. Values are compared after defaults apply, so writing a default out is no change. The line is `config loosened: checks.centeringTolerance 1.5 → 4 (text-centering unjudged)`: the verdict is **unjudged** (exit `3`) for the rules that setting governs, and `--deferred warn` does not downgrade it. Findings still gate first: a loosened rule that still fails exits `1`. A base comparison the loosened configuration made stale is part of the same verdict, not a separate setup break. The skip path (no UI changes) checks it too. `--json` adds `integrity: { loosened: [{ file, path, from, to, rules }], vendored: [{ path, kind, detail }] }` and a `config` entry in `conditions`.
- **Who can accept a loosening.** It is cleared by a person: either a commit by a person that contains it (the comparison starts from the newest commit in range that touched the file and carries no agent trailer such as `Co-Authored-By: Claude …` or `Generated with [Claude Code]`, and no bot author), or `idiom decide --ratify --reason "<why>"` ([decide](#decide)), which records a `ratify` decision for each open loosening. `--ratify` reads who is running it from the environment only and refuses in any agent session (Claude Code, Codex, an Autobuild build), whatever `--actor` says. "By a person" is a runtime hint, like decision attribution: an agent that strips its trailers outside a build reads as a person. Signing is out of scope.
- **Inside an Autobuild build.** Every commit on the build branch is presumed the agent's, `--ratify` refuses, and only ratifications already on the base count, so nothing inside the build can clear its own loosening. A config change a ticket genuinely needs is landed on the default branch by a person first, so it is part of the base. The condition's fix says exactly that inside a build.
- **Vendored files edited.** The vendored skill files, the Claude Code plugin's hook files and the Idiom-marked pre-push block are compared with what Idiom installed ([doctor](#doctor) lists the same). An edit that is not on the base and not committed by a person is an advisory `vendored` condition: printed, recorded for doctor, never a change to the exit code.
- **Limits.** The base is the merge base with the default branch. In a repository with no remote that works directly on its default branch, only uncommitted edits are compared. Edits to app code that game a check indirectly are not detected.

Before any server starts, the gate prints its plan and estimate to stderr:

```
idiom check --gate: 1 state × 1 viewport, probe on ≤23 controls (changed region), server reused (verified), est. 2m10s of 3m budget
```

The estimate uses the medians of up to five stored runs of the flow (capture per tuple, probe per control, server build and start, checks), split over capture lanes; with no history it uses defaults (20s per tuple, 1.5s per control, 30s server start, 5s checks) and says `(no history)`. When it exceeds the budget the gate trims, lowest priority first: ordinary probe controls (a smaller probe allotment; check candidates run first), viewports then schemes that styles widened, the probe itself, then whole states, lowest rank first (route-owned before import-reached before fallback; later flow states first). It never drops below one tuple of the best-ranked state; if that still exceeds the budget it runs anyway and says `estimate exceeds budget at minimum coverage`. Each cut prints `skipped: <kind> <what> — <reason> (~est)`, appears under **Build gate** in the report, and is in `--json` as `gate.skippedWork`.

**Server reuse.** With `--reuse-server` or `server.reuse: true`, a server already answering `server.readyUrl` is captured instead of built and started (`build reused, server start reused` in the timing line). When `server.production.distDir/BUILD_ID` exists, the gate compares it with the build id the ready page serves (Next.js `buildId`) and refuses reuse on a mismatch or when a changed UI file is newer than the build: it then starts a server as usual. Without a build id to compare, reuse is `unverified` and the plan line says so: make sure the server at `readyUrl` is this checkout. Production flows (`--prod`, `"server": "production"`) instead reuse the production build cache keyed on working-tree content (HEAD's tree, the diff and untracked files), so an unchanged dirty tree in a build round does not rebuild.

`--json` adds a top-level `gate` object (`plan`, `skippedWork`, `estimateMs`, `budgetMs`, `server`, `comparisons`, `timing`) to the `--changed` envelope; `gate.comparisons.<flow>` is `{ mode: "baseline"|"base-cache"|"base-capture"|"fallback"|"none", base, baselineCommit?, behindBase?, missingTuples, estimateMs?, baseCaptureMs?, stale? }` (`mode: "none"` is an unjudged flow; `stale: true` when the reachable baseline was refused as stale), and each checked summary's `baseline` adds `source`, `base` and, when a stored baseline was used, `baselineCommit`/`behindBase`; the skip path prints `{"gate":{"skipped":true,"reason":…,"base":…,"line":…,"files":…,"allFlows":[…]}}`. `gate.plan` lists `flows` (every flow with an affected state, before budget trimming) and `allFlows` (every validated flow). `--gate` rejects `--from`, `--latest`, `--all`, `--baseline`, `--since-baseline` and `--baseline-file`; `--states`, `--viewports`, `--schemes`, `--prod`, `--port`, `--probe-budget` (caps the probe allotment) and `--fail-on` work as usual. `--budget` requires `--gate` or `--changed` (where it is enforced; see [Check only changed states](#check-only-changed-states)).

`--plan-only` (with `--gate`) stops after planning. It prints the skip line, or the plan to stdout, and exits 0 without starting a server, a browser or a capture. With `--json` it prints `{"gate":{"planOnly":true,"line":…,"plan":…}}`, or the skip object above. The [GitHub Action](configuration.md#github-action) runs it first so a change with no UI costs no browser install or app setup. `--plan-only` requires `--gate`.

`--summary-md <file>` writes a short Markdown summary of the check for CI logs and merge request widgets: the [design verdict](schemas.md#design-verdict) as a heading (**Passed**, **Failed**, **Not judged** or **Not covered**), the base and head, up to ten findings (blocking first) with a link to each crop, and each checked flow's coverage with a link to its report. It works with `--gate` (run or skipped), `--changed` and a named flow. Links are relative to the summary file; `--artifact-url <url>` (an `http(s)` URL where the working directory's files are published) makes them absolute. The file is removed when the check starts and written once a result is printed, so a run that stops first (exit 2) leaves none. A summary that cannot be written is a warning; the exit code never depends on it. `--artifact-url` requires `--summary-md`, and `--summary-md` cannot be combined with `--plan-only`.

`--handoff <dir>` (with `--gate`) also writes the [fix step's](#fix-findings-inside-the-build) handoff under `<dir>`: `round-N/handoff.json` and `handoff.md` with the top three blocking new findings in rank order (each with selector, state, viewport, measured value, the rule in the director's words with its labelled source, a suggested fix, done-when criteria and copied crops), `progress` against the last kept round (`fixed`, `persisting`, `introduced`, compared by coordinate and fingerprint), `outcome` on re-verify rounds (`commit` when the edits fixed a target and introduced nothing, else `revert`; a reverted round never becomes the baseline), `repairFrom` (the round the next repair works from: this one, or the last kept round after a revert), and `next` (`pass`, `repair`, `stop` after three repair rounds, or `skip`); plus `summary.md` (at most 15 lines) and `transcript.md` rewritten from every round. Exit codes and output are unchanged; `--json` adds `handoff: { dir, round, next, targets, outcome?, repairFrom?, summaryPath }`. It is rejected with `--plan-only` and `--fail-on never`.

`check --deferred fail|warn` controls only busy-host process status, for named,
changed and gate checks. The default `fail` retains exit 3, even with
`--fail-on never`. `warn` prints an explicit incomplete-review warning on stderr
and permits exit 0 only if completed findings pass the severity gate. It never
hides run failure (exit 2), changes capture evidence, or initializes a baseline
from incomplete coverage. JSON remains a single normal result object with
`verdict: "deferred"` and `timedOutTuples` intact. This policy is CLI-only;
MCP deferral semantics are unchanged.

### Run in Autobuild

For the implementing caller after a failed check: Fix the top three findings in rank order (function before appearance), re-run, and stop after three rounds, reporting what remains. One round is one repair batch followed by one check; the initial check is not a repair round. Stop earlier when nothing remains. Repair only within the caller's authorization; remaining blocking findings still withhold completion and do not permit suppressions. The verify agent runs once and deposits its verdict; this does not change the pipeline retry policy.

Idiom's Autobuild wiring supports Autobuild 1.0.x, 1.1 through 1.11.1, and 2.x through 2.1.1. On Autobuild 2 the gate is one `[verify].commands` entry ([configuration](configuration.md#autobuild-2)); the agent gate step, fix step and finding verifier described here are Autobuild 1.x only. [Configuration](configuration.md#autobuild-1x) lists what changes by 1.x version (the `${AB_CONTEXT_DIR:-.ab}` input paths, `[[merge]]` rules, verify stages and `AB_VERIFY_BASE`). After moving a project to Autobuild 1.1 or later, run `idiom upgrade`.

Interactive init/upgrade offer the pathless `idiom-check` agent gate by default, installing the shared `idiom-verify` skill and discovery link. Gate builds with `--gate --deferred warn`, and move full coverage to a scheduled run. The full run also refreshes the timing history and probe fingerprints the gate plans from:

#### Fix findings inside the build

The **fix step** makes the gate act like the director at verify time: instead of only reporting, the `idiom-check` agent step fixes what it finds before the pull request exists, and returns only what it could not fix. Interactive `idiom init --wire` and `idiom upgrade` offer it (the `autobuild-fix` row) once the gate is wired; it is the one-line swap

```toml
[verify.idiom-check]
kind = "agent"
skill = "idiom-fix"  # fixes up to 3 new major findings per round, 3 rounds
```

with the same command, step name and order, plus the `idiom-fix` skill and its discovery link. A custom `idiom-check` (a check step or another skill) is never rewritten. The skill runs `idiom check --gate --fail-on major --deferred warn --json --handoff .ab/idiom-fix`:

- **No UI change:** `ab verdict skip` with the gate's skip line, in under a second of Idiom time (agent start-up is Autobuild's).
- **Clean:** `ab verdict pass`.
- **New major findings:** the agent edits the application source for the handoff's top three, re-runs the gate, and commits a round the CLI judged `commit` (it fixed a target and introduced nothing); otherwise it reverts its own edits (never stash, reset or clean) and the next attempt works from the last kept round. At most three repair rounds.
- **All fixed:** Autobuild certifies the head it verified, so the step fails with a "fixed in-build" report naming the commits (with a patch fallback). The build returns to implement, which keeps the commits (the managed `ab-implement` section says so) and publishes them; the next verify cycle's gate is clean and passes. The round uses one verify attempt (`[policy].maxVerifyAttempts`); if none are left, the build escalates with `fixed.md`, whose first line is `Idiom fixed every finding in this build; nothing needs a human decision.`
- **Still blocked after three rounds:** the step fails with the CLI's short summary, which becomes the escalation text when verify attempts run out: one line per finding with selector, state, viewport, measured value, the rule in the director's words and the suggested fix. The full transcript and crops attach to the PR as `idiom-fix-report` and `idiom-fix-crop-NNN`.

Decisions (gate exit 4) and guidance rounds behave exactly as in the `idiom-verify` gate. Four gate runs fit the default one-hour session; raise `[roles.idiom-check] sessionBudgetSeconds` for slow gates. Evidence from a fixture build: [docs/field-test/idiom-fix-step.md](field-test/idiom-fix-step.md). To skip agent start-up on changes that cannot affect the UI, add an optional `[verify.idiom-check].paths` list ([configuration.md](configuration.md#autobuild) has an example and the caveat).

```sh
idiom check studio-lab
git add .idiom/baselines
git commit -m "Record studio baseline"
# In each build:
idiom check --gate --fail-on major --deferred warn
# Nightly (CI schedule or cron), complete coverage, new findings filed into triage:
idiom nightly
```

If the gate is slow, read its `Timing:` line or lower `--budget`; don't remove the step.

On the schedule, [`idiom nightly`](#nightly) checks every flow against its baseline, files each new finding cluster into the tracker's triage and ends with the [`idiom digest`](#digest), so whoever triages reads tickets and a short summary instead of the whole report. To gate on the scheduled run instead of filing, keep the check's exit status:

```sh
idiom check studio-lab --since-baseline --fail-on major; status=$?; idiom digest studio-lab; exit $status
```

For a custom deterministic pipeline that handles decision exit 4 separately, a digest wrapper may be useful (this is not the managed agent recipe):

```toml
[commands]
idiom-check = "idiom check --gate --fail-on major --deferred warn || { idiom digest; exit 1; }"
```

A gate run checks only part of the flow, so it never becomes the digest's latest run: the digest it prints describes the latest full run, which the scheduled check keeps current.

The `autobuild.toml` wiring is in [configuration.md](configuration.md#autobuild), and the pull-request workflow in [configuration.md](configuration.md#github-action).

## digest

A short summary of the latest check of a flow, compared with the previous complete check of the same flow rather than only the baseline. It is meant for a daily triage that takes five minutes, and for a clear "nothing new" on quiet days:

```sh
idiom digest studio-lab
idiom digest                         # every flow that has been checked
idiom digest studio-lab --since 2026-11-01
idiom digest studio-lab --since 2026-11-03T08-00-00-000Z --json
```

```
2 new, 1 fixed since 2026-11-05T06-00-00-000Z.
! failed checkout/mobile/light — The declared state did not render during navigation: timeout
+ IDM-0142 [major] idiom:element-content-clipped — cart, checkout — The Pay button label is clipped
- IDM-0098 [minor] idiom:off-scale-spacing — cart — fixed
Also: 1 new minor, 14 open unchanged, 2 not compared, 3 acknowledged.
Report: .idiom/reports/2026-11-06T06-00-00-000Z/report.md
```

`digest` only reads files. It never captures, runs a check or starts a server, so it is instant after any scheduled check. Every `idiom check` writes a small record of what it concluded to `<run directory>/digest.json`: every open, acknowledged and rejected deterministic finding at each coordinate, the run's coverage problems, whether it checked the whole flow, and a hash of `checks` configuration. A check still passes if the record cannot be written; it prints one warning line instead.

**Which runs.** The latest run is the newest check that covered every declared state, viewport and color scheme, complete or not, so a failed or interrupted daily run is what shows up. A partial run (`--gate`, `--changed`, `--states`, `--viewports`, `--schemes`) is never the latest and never compared against. By default the comparison is the newest *complete* full run before it: one with no failed, interrupted or busy-host tuples. `--since <run>` compares with that run id instead (it must have checked the whole flow). `--since <YYYY-MM-DD>` picks the newest complete run finished before midnight UTC that day; `--since <ISO datetime>` the newest finished at or before that instant. Runs checked before this version have no record, so the first digest after upgrading says there is no earlier complete run until two checks have run.

**What it prints**, in this order, in at most 25 lines:

1. The verdict: `Nothing new since <run>, <time>.`, `<n> new, <m> fixed since <run>.`, or `No earlier complete run of <flow> to compare with`. When the `checks` configuration changed between the two runs it adds `Checks configuration changed since then.`: new findings may come from configuration rather than code.
2. Coverage problems (`!`): failed tuples with the first line of the failure, tuples that were selected but never captured, and a busy host. These are not counted as findings.
3. Each new finding at major or above (`+`), one line: id, severity, rule, the states it appears in, and the first clause of the problem. Occurrences of the same element and rule across states and schemes are one finding.
4. Each fixed finding (`-`), at any severity.
5. Counts for the rest: new minor findings, findings open in both runs, findings not compared, acknowledged and rejected findings.
6. The path of the latest run's report.

New and fixed are decided by finding identity (coordinate and fingerprint) at coordinates both runs captured successfully. A finding at a coordinate that failed or was not captured in either run is counted as *not compared*, never as new or fixed. Acknowledged and rejected findings never appear as new or fixed, only in the counts: a finding that went from open to acknowledged has not been fixed. A finding withheld by a rule-scope rejection (`idiom decide --reject --scope rule`) or a `suppress` override in `rules.json` is recorded as rejected. Lists are ranked like `check` (severity, then [impact](rules.md#ranking), then score).

When a section is longer than its share of the budget, its last line says how many more there are: coverage problems take up to 5 lines, fixed findings keep at least 3, and new findings take the rest. With several flows the sections are shared and ids are prefixed with the flow; only more than 8 flows can exceed 25 lines, through one verdict and one report line per flow. `--json` also includes `humanFound` when misses have been logged (see [learn](#misses-idiom-has-not-caught-yet)). It returns the same structure (`flows[]`: `flow`, `run`, `since`, `verdict`, `text`, `configChanged`, `coverage`, `newFindings`, `fixed`, `counts`, `attribution`) with complete lists; only the text is truncated.

When the latest run recorded [where its new findings came from](#where-a-new-finding-came-from), each `+` line ends with the range and the likely commit, without its subject: `… — The Pay button label is clipped · appeared between abc1234 and def5678 (4 commits), likely def5678 (file-263)`. In `--json`, such items carry `introduced` (with `range.from` and `range.to`), and the flow's `attribution` gives the two commits compared (`previousCommit`, `commit`), or `null` when the run has no attribution. The range is always relative to the run's own previous complete run, so with `--since` only findings that were also new then show one. The exit code is 0 whenever a digest is printed, whatever it says; gate on `check`.

Each digest also reports applied human and agent judgments side by side (accept/reject and separate acknowledgement counts). Counts deduplicate exact decision sources across coordinates; occurrence/disposition totals keep their existing meaning. Historical snapshots without sources say attribution unavailable, and unknown legacy actors have an unattributed bucket. Later corrections update the actor partition of an existing snapshot without recapturing or changing its dispositions.

## scorecard

A weekly reading of two numbers: who found each UI problem first, Idiom or the director, and how many of the findings the director decided were accepted. Experimental. It reads only what Idiom already wrote and needs no network, browser or server:

```sh
idiom scorecard                      # the last four ISO weeks, ending this week
idiom scorecard --weeks 8
idiom scorecard --since 2026-10-01   # from that day's week through this week
idiom scorecard --since 2026-10-01 --weeks 2 --json
idiom scorecard --verbose            # every learned record matched to a finding, and why
```

```
Scorecard 2026-W43 to 2026-W46 (ISO weeks, UTC)
Found first (UI problems first found by Idiom vs by the director)
  2026-W43  Idiom 2  director 1  director share 33% (n=3)
  2026-W44  Idiom 1  director 1  director share 50% (n=2)
  2026-W45  no UI problems recorded
  2026-W46  Idiom 1  director 2  director share 67% (n=3)
  Window    Idiom 4  director 4  director share 50% (n=8)
  By category: contrast 1/0, control-gap 1/0, copy 0/1, target-size 1/0, visual 0/1, unrecorded 1/2 (Idiom/director)
  By surface:  store 4/3, cart drawer 0/1 (Idiom/director)
Acceptance (director decisions on findings)
  2026-W43  1 accepted, 1 rejected, 0 acknowledged — 50% accepted (n=2); 1 agent decision excluded
  2026-W44  2 accepted, 1 rejected, 1 acknowledged — 67% accepted (n=3)
  2026-W45  no director accept/reject decisions
  2026-W46  no director accept/reject decisions (1 acknowledged)
  Window    3 accepted, 2 rejected, 2 acknowledged — 60% accepted (n=5); 1 agent decision excluded
Rated by a person (real ÷ (real + wrong); unsure excluded; every rating on record)
  contrast  3 real, 1 wrong — 75% (n=4); 1 unsure
  critique  0 real, 1 wrong — 0% (n=1)
  All rules 3 real, 2 wrong — 60% (n=5); 1 unsure
Sources: 3 runs (oldest 2026-10-20; 1 watch root), 2 filed tickets, 7 learned (1 undated, not placed), 10 decisions
note: Idiom runs before 2026-10-20 are not stored; Idiom-first may be undercounted
```

**Weeks.** ISO 8601 weeks in UTC, Monday 00:00 to the next Monday, labelled `2026-W46`. By default the last four, ending with the current week. `--weeks <n>` (1 to 52) sets how many. `--since <YYYY-MM-DD>` starts at the week containing that day: alone it runs through the current week, with `--weeks` it is that many weeks. A `--since` after today is an error.

**What it reads.**

- Idiom's side: the `digest.json` record every `check`, `check --gate`, `nightly` and `watch` run writes in its run directory under `.idiom/reports/`, and, when `idiom watch` has run, the same records in the watch tree (`<git common dir>/idiom/watch/<project>/tree/<project path>/.idiom/reports`). A run found in both is counted once. The filing ledger `.idiom/filed-tickets.json` adds the day each finding was filed.
- The director's side: every record in `.idiom/learned.jsonl`, whether from `idiom learn`, the MCP tool `idiom_learn`, `learn --harvest` or `learn --import`.
- Acceptance: `.idiom/decisions.jsonl`, with `reattribute` corrections applied.
- Person ratings: `.idiom/ratings.jsonl`, written by [`idiom rate`](#rate).

**An Idiom problem** is one digest occurrence group in a flow: occurrences sharing a group key, else a fingerprint, so one element failing at three viewports is one problem. Coverage problems (failed or interrupted captures, unmet declared expectations) are not UI problems and are skipped. Open, acknowledged and rejected findings all count: a rejected finding was still found. It was **first seen** at the earliest stored run containing it, or the earliest ticket filed for it, whichever is earlier. A filed ticket whose findings appear in no stored run (its runs were pruned, or ran in a build worktree that was discarded) is its own Idiom problem, first seen when it was filed, with an unrecorded category; it matches no learned record.

**A director catch** is one learned record, dated by the date its imported row gives (`YYYY-MM-DD` is the whole UTC day), else when its harvested comment was written, else when it was recorded. An imported record whose row gives no readable date is *undated*: it is counted in the sources line and never placed in a week, since the day it was imported is not the day it was found. Its category is the imported row's, else the harvested correction's first; its surface is the imported row's, else its flow's.

**Matching.** A learned record and an Idiom problem are the same UI problem when they are in the same flow and the first of these holds (`--verbose` shows which, as `via`):

1. `rule`: the same state, and the record's learned rule, an imported row's check ids or its `target.check` names the finding's rule or category.
2. `selector`: the record's selector or law scope appears verbatim in the finding's group key or problem text.
3. `words`: the same state, and the record's words and the finding's problem text share at least two content words (lowercase, singular, three letters or more, common words dropped), covering at least 60% of the record's.

**Found first.** Matches join records and problems into groups; each group is one UI problem. It was found by **Idiom** when Idiom first saw it strictly before every dated director catch in the group, and otherwise by the **director**. A director date given as a day beats any Idiom finding on that same UTC day. The problem is counted in the week of whoever found it first, under that finder's category and surface; a group of only undated records is not counted. **Director share** = director / (Idiom + director). Category names are shown as each side records them (finding categories are check names; harvested and imported categories are the director's) and are not merged.

**Acceptance.** Of the `accept`, `reject` and `acknowledge` decisions the director (actor `human`, after corrections) recorded in a week, each finding counts once, by its last such decision that week. Rate = accepted / (accepted + rejected), and **n = accepted + rejected**; acknowledged findings are shown beside it, outside the rate. Agent decisions are left out and counted as excluded. The window total sums the weeks.

**Rated by a person.** Per rule, the share of findings a person rated real in [`idiom rate`](#rate): precision = real / (real + wrong), and **n = real + wrong**; unsure ratings are shown beside it, outside the rate. Findings without a rule (model critique) count under `critique`. It reads every rating on record, not just the window: each finding has one rating, and per-rule counts are small. The section appears only once a rating exists.

**Empty weeks.** A week with no UI problems says `no UI problems recorded`, and a week with no director accept or reject says `no director accept/reject decisions`, never 0%. In `--json` their rates are `null`.

**Limits.** The scorecard knows only what was stored. Gate runs [kept from build worktrees](#where-gate-runs-are-kept) are counted like the project's own runs (the `Sources:` line says `N build runs`), first seen at the run's time, and a ticket filed from the same run is the same problem, not a second one. Build runs made before Idiom kept them, pruned ones, and those in projects with `buildRuns.keep: 0` are still seen only through the tickets they filed, and runs older than the oldest stored one are gone; the `note:` line says when the window starts before the oldest stored run, so Idiom-first may be undercounted.

`--json` (experimental) prints `{ interfaceVersion, window: { from, to, start, end, weeks }, weeks: [{ week, start, end, idiom, director, total, directorShare, byCategory, bySurface }], overall, acceptance: { weeks: [{ week, start, end, accepted, rejected, acknowledged, n, rate, agentExcluded }], overall }, ratings: { rules: [{ rule, real, wrong, unsure, n, precision }], overall }, pairs?, sources, notes }`; `pairs` is present with `--verbose`. A malformed filing ledger prints a warning on stderr and the scorecard runs without it. The exit code is 0 whenever a scorecard is printed.

## rate

Says, one key per finding, whether Idiom was right. Experimental. It walks the findings of the newest run with findings, or of the named run:

```sh
idiom rate                       # the newest run with findings
idiom rate 2026-11-30T10-04-12-345Z
idiom rate ./my-quick-report     # a run directory, such as a quick --out directory
```

Each finding shows its severity, rule, flow/state/viewport, what is wrong, why Idiom thinks so, and the path of its evidence screenshot (else the run's `report.html`). Then one key, no Enter:

- `y`: real, a problem worth fixing
- `n`: wrong, or not a problem
- `u`: unsure
- `s`: skip, nothing recorded
- `q`: quit (Ctrl-C and Ctrl-D quit too)

Each answer is written at once, so quitting midway keeps what was rated. A finding already rated shows its earlier answer; rating it again replaces it. Ratings are keyed by the finding's fingerprint, so a finding that appears in many runs has one rating.

**Where ratings go.** `.idiom/ratings.jsonl`, one record per finding: `{ version, finding: { id, fingerprint }, rule?, runId, answer, at, rater: "person" }` (see [record schemas](schemas.md)). Commit it, like `decisions.jsonl`. Inside a project, `rate` reads runs from `.idiom/reports/`. Outside one, it reads `idiom-quick-reports/` in the current directory, so a `quick` run can be rated, and writes `./.idiom/ratings.jsonl` there.

**A person only.** `rate` runs only when stdin is a terminal, `CI` is not set, and no agent session is detected (Autobuild, Claude Code or Codex, the same detection as [decision actors](stability.md#decision-actor-attribution)). Otherwise it exits 1 with the reason and records nothing. There is no flag to override this: a rating is a person's judgment, and agents already have `idiom decide`.

**The suggestion.** After an interactive `quick`, `check` or `review` that stored findings, one stderr line suggests `idiom rate`. It never appears under `--json`, through MCP, in CI, for agents, or when stdin or stderr is not a terminal.

**Where ratings are counted.** [`idiom scorecard`](#scorecard) shows person-rated precision per rule. With [reports to the maintainers](architecture.md#reports-to-the-maintainers) on, per-rule totals (`rule`, `real`, `wrong`, `unsure`) are sent; finding text, ids and run ids never are.

## escalations

Autobuild builds stop and ask when an agent cannot decide something. Many of those questions are about the UI (which control, what spacing, what wording) and are already settled: a recorded ruling in `DESIGN.md`, a finding the director accepted or rejected with a reason, or a learned law. `idiom escalations` finds those and answers them with the precedent, so only new questions reach a person. Experimental. It reads the local Autobuild store through `ab` and needs no network:

```sh
idiom escalations                # list open escalations, classified, with matching precedent
idiom escalations --answer       # answer the ones precedent settles through ab answer (Autobuild 2: post guidance)
idiom escalations --history      # everything Idiom sent, newest first
idiom escalations --json
```

**On Autobuild 2.** Autobuild 2 has no escalation records and no answer command, so Idiom posts guidance and the build's lead decides. Idiom uses the version installed in the project, else `ab --version`; when it finds neither, it uses the Autobuild 1 commands. The sections after this one describe Autobuild 1; precedent, matching and thresholds are the same on both. The differences on Autobuild 2:

- **Read.** `ab --json build list`: each build whose `status` is `blocked` and that has a `blocked_reason` is one item. The reason is the question, `phase` is the build's stage and `source` is `blocked-reason`.
- **Which reasons are design questions.** Autobuild 2 does not say who raised a block, so every reason is a candidate and its text alone decides, with the classifier described below.
- **Never twice.** The item's `id` is the build id plus a short hash of the reason (`bld_1e26bd1fe10c-3fa9c1d2`). The same reason is not posted twice. When the reason changes on a build Idiom already posted to, it is left for a person.
- **Post.** `--answer` runs `ab msg post build-<slug> "<guidance>" --as idiom`. The message appears in the build's channel as `external:idiom` and wakes the build's lead. It does not clear the block, so Idiom reports `posted to the build's lead`, never answered.
- **When the post fails**, the item is left open with the error `ab` printed, and a later pass can try again. Inside an Autobuild 2 turn, `ab` refuses `--as`, so nothing is posted there.

**What it reads.** `ab builds --json`, then `ab build status <slug> --json` for each `blocked` or `paused` build. Every `ab` call drops the ambient build identity (`AB_BUILD`, `AB_PHASE`, `AB_SESSION`, …), as [`learn --harvest`](#harvest-corrections-you-already-wrote) does, so it works inside a build step too. Without `ab` on `PATH` it exits 1 with `idiom escalations needs the autobuild CLI (ab) on PATH`.

**Which escalations are design questions.** Only agent escalations; stall and policy escalations are process by definition and are never touched. The question text is classified with the same deterministic vocabulary harvest uses: UI category words (layout, spacing, copy, interaction, visual), UI nouns (button, footer, dropdown, …), pixel sizes, and the question nouns `control`, `spacing`, `wording`, `copy`, `empty state` and `component`, against build-process words (verify, lockfile paths, spec, scope, test, …). Code spans, fenced code and file paths are masked first. A question is a design question when it has at least two UI hits and more UI hits than process hits. No model is involved.

**Precedent.** Three sources, read-only:

- **Rulings**: recorded rulings with a rule outcome, from `DESIGN.md` and the decision log (one effective law, as `idiom ruling` sees it). Located as `DESIGN.md (recorded ruling ruling-1)`, or `.idiom/decisions.jsonl (ruling ruling-1)` when the ruling is only in the log.
- **Decisions**: the latest accept or reject of each finding in `.idiom/decisions.jsonl`, when its reason is itself about the design (a reason such as "false positive, Idiom bug" is left out). A later decision on the same finding supersedes an earlier one. Located as `.idiom/decisions.jsonl line N`.
- **Learned laws**: `.idiom/learned.jsonl` records that became more than an observation; their rule candidate is the text. Located as `.idiom/learned.jsonl (learned-N)`.

**Matching.** Deterministic term overlap: words are lowercased, stop words and question scaffolding ("should", "which", "spec", …) are dropped and plurals folded; each term is weighted by how rare it is across the precedent (`ln(1 + N/df)`), and a precedent is scored by the cosine of the weighted term sets. Precedents with identical text (a batch of rejections sharing one reason) count once. Each match lists the terms it shares with the question as the reason it matched.

| Threshold | Value | Meaning |
| --- | --- | --- |
| Match floor | 0.15 | A precedent below this score is not listed |
| Minimum shared terms | 2 | A precedent sharing fewer terms is not a match, however rare the term |
| Decisive | 0.35 | The top match must reach this to settle the question |
| Conflict | 0.25 | Any other match at or above this is conflicting precedent; the question is left open |

**Verdicts.** Each escalation is `decisive` (one clear match settles it), `open` (no precedent, below threshold, conflicting precedent, or a guard below), `not-design`, or `answered-before`. Even when precedent settles the question, Idiom answers only when it is safe:

- **Blocked builds only.** A `paused` build is never answered, because `ab answer` on a paused build asks it to resume once its blockers clear; the escalation is left open with `build is paused`.
- **One open escalation.** `ab answer` answers every open escalation on a build at once, so a build with more than one is left open (`build has 2 open escalations`).
- **No answer loop.** A new escalation on a build Idiom already answered usually means the agent pushed back on the precedent; it is left for a person.

Each open design escalation gets one paragraph for the human: the question, the closest precedent with its score and shared terms, and why it was left open.

**Answers.** With `--answer`, each decisive escalation is answered with `ab answer <build> <guidance>`, always with guidance text. Idiom never sends a bare retry, `--dismiss`, `--revise-spec` or `ab abort`, and never answers the same escalation twice. The guidance quotes the precedent verbatim (cut to 600 characters only when longer) and names where it lives:

```text
Idiom precedent answer: this design question is already settled.
Recorded ruling ruling-1 in DESIGN.md says: "Filters with five or fewer options use a segmented control, never a dropdown."
Follow it. If it does not apply to this case, escalate again and say why; a person will answer.
```

A failed `ab answer` leaves the escalation open with a warning on stderr and is not retried. An answering pass holds `.idiom/escalations.lock`, so a manual run and `idiom watch` never answer at the same time; the second fails fast.

**History.** Every answer is appended to `.idiom/escalation-answers.jsonl` (commit it like `decisions.jsonl`) with the build, escalation, phase, question, guidance, precedent (kind, id, location, text, stance, score, shared terms) and time. `--history` lists them newest first with the hint to overrule: answer the build again, or revise the precedent. [`learn --harvest`](#harvest-corrections-you-already-wrote) never records these answers as director corrections. Limit: a record is written only after `ab answer` succeeds, so if Idiom is killed between the two the escalation is answered (and closed) but the history line is missing; it is never answered twice. On Autobuild 2 the record also has `"delivery": "posted"`, and because the build stays blocked, being killed between the two can post the same guidance once more. An Idiom older than this field reports such a line as invalid.

**In watch.** Set `"escalations": { "watch": true }` in the project file ([configuration](configuration.md#escalations)) and [`idiom watch`](#watch) runs one answering pass each time it has processed what is pending, logging a line only when it answered or posted something or the pass failed.

`--json` (experimental) prints `{ interfaceVersion, escalations: [{ build, buildStatus, id, phase, source, question, classification, matches, verdict, reason?, summary?, guidance?, answered?, posted? }], answered, posted, warnings }`, or `{ interfaceVersion, history }` with `--history`. The exit code is 0 whenever the list prints.

## nightly

The scheduled full check. Builds check only what they change; `idiom nightly` checks every flow against its recorded baseline and files each new problem where the team triages work. To react to each merge as it lands instead of once a night, see [`idiom watch`](#watch).

```sh
idiom nightly                          # every flow; file into autobuild triage or a directory
idiom nightly studio-lab checkout      # only these flows
idiom nightly --severity minor --label design-qa --label ux
idiom nightly --tracker directory --out .idiom/reports/nightly
idiom nightly --dry-run                # print what would be filed or updated
idiom nightly --file-stale             # file even when the checkout is behind its base
idiom nightly --require-current        # check nothing when the checkout is behind its base
idiom nightly --print-schedule cron    # a crontab line; or launchd
```

For each flow it runs `idiom check <flow> --since-baseline`. Only findings that check reports as **new** are eligible: pre-existing, fixed, deferred, acknowledged and rejected findings are never filed. Findings at or above the severity (`--severity`, then `nightly.severity` in `.idiom/project.json`, then `major`) are clustered like [`idiom tickets --cluster`](#tickets), one ticket per component or shared root cause. Judged findings never qualify.

**What was checked.** Before it checks anything, nightly records the commit it is about to check and how it compares with the branch it should match. The base is `nightly.base` in `.idiom/project.json` when set (for example `origin/main`), else the remote HEAD (`origin/HEAD`), the same target `idiom baseline advance` chooses. A clone without `origin/HEAD` but with an `origin` remote compares with `origin/<branch>` rather than its own local branch. Nightly runs `git fetch --quiet <remote> <branch>` for the base first (no credential prompt, 30-second limit), so the count is current. A failed fetch, offline or with no remote, never stops the checks: it records `fetched: false` with the reason and counts against the local ref, if there is one. The record is the first line of the digest (`checkout: <head> vs origin/main (<base commit>): 0 behind, 2 ahead`), `checkout: { head, base, baseCommit, behind, ahead, fetched, reason? }` in `--json`, and a `checkout` field in every tuple's `metadata.json`, next to `source.commit`, the full capture HEAD every check already records.

**A stale checkout files nothing new.** When HEAD is behind the base, the problems nightly finds may already be fixed there. The first line of output (stderr, ahead of the JSON, with `--json`) and the digest say `checkout is N commits behind <base>; findings may already be fixed there`. Every flow is still checked and the digest still written, but filing is held: no ticket, proposal or ledger write, `filing held: <reason>` in the text, and `filing: { status: "held" }` in `--json`. Pass `--file-stale` to file anyway; the warning stays. Either way the run exits `2`. With `nightly.requireCurrent: true` or `--require-current`, a stale checkout is reported and nothing is checked or filed: every requested flow is `unchecked` with cause `stale-checkout`, and the run exits `2`. Nightly never updates the checkout; the scheduler or the team owns that.

**Where tickets go.** With `autobuild.toml` above the project and `ab` on `PATH` (`--tracker auto`, the default), each cluster is created with `ab ticket create <title> --body <file> --state <triage> --labels <labels>` in the state whose roles include `triage` (from `ab ticket states --json`), so it works with any configured ticket source. It runs only `ab ticket states`, `list`, `show`, `create` and `update`; it never moves a ticket. On Autobuild 2 (read from the installed version) the same steps use that version's commands: `ab --json ticket create <title> --body-file <file> --status triage --label <label>…`, and `list --all`, `show` and `update`. Its statuses are fixed, so there is no states call: a ticket in `triage` may be updated, one in `icebox`, `ready` or `in_progress` is left alone, and `done` or `closed` means resolved. Tools propose and humans promote. Without autobuild, or with `--tracker directory`, each cluster is written as `<out>/<cluster id>.md` (default `nightly.out`, then `.idiom/reports/nightly`) with the same front matter as `--emit-tickets`, and the summary is printed.

**A tracker that can't be used costs the filing, never the checks.** Every requested flow is checked and the digest is written either way. The tracker is unusable when `ab` is missing (under `--tracker autobuild`), `ab ticket states` fails or prints output nightly can't parse, no state has the triage role, or a configured triage state isn't a triage-role state. `--tracker auto` then writes proposals to the directory instead, and stdout's first line says so: `filing: autobuild tracker unusable (<reason>); wrote proposals to <dir>`. `--tracker autobuild` files nothing, prints `filing skipped: <reason>` as the first line, and exits `2`. `--tracker auto` in a project without `autobuild.toml` or `ab` uses the directory quietly, as before.

**Sources without state discovery.** Some ticket sources (Jira, for example) can create tickets but can't answer `ab ticket states`. Name the state to create tickets in with `--triage-state <name>`, or `nightly.triageState` in `.idiom/project.json`, and nightly files there without discovering states. Updating a ticket it already filed keeps working, because the ledger records each ticket's id. Only `in-progress` detection, which needs state roles, is skipped, and the summary says so in one `note:` line. When discovery does work, the named state must be one of the triage-role states. On Autobuild 2 the only triage state is `triage`, so leave the setting out or set it to `triage`.

**The ticket.** Labels are `--label` (repeatable), then `nightly.labels`, then `idiom`, plus each finding's category. The body says what and why, then every finding id with its coordinate, selector and evidence paths (relative to the project in a tracker ticket), and where it came from: `Introduced: appeared between abc1234 and def5678 (3 commits); likely introduced by def5678 "…" (file-12).`, from the run's [attribution](#where-a-new-finding-came-from), or `commit range unavailable: no earlier complete run`. Acceptance criteria end with `Done when idiom check <flow> --since-baseline no longer reports <ids>, and idiom verify <flow> --spec <this ticket> passes for every embedded finding.` Each finding is embedded as an `idiom:finding` block, so [`idiom verify`](#verify) can prove the fix.

**Never twice.** Each filing is recorded in `.idiom/filed-tickets.json`: the ticket id (or proposal path) and every finding id and fingerprint it covers. Commit it after a run, as you do `.idiom/decisions.jsonl`. A cluster that shares any identity with a recorded ticket is not filed again, even when it gains or loses members:

| The recorded ticket | What nightly does | Outcome |
| --- | --- | --- |
| In triage, open | Updates its body and adds missing labels, only when the findings changed (your labels are kept) | `updated` or `unchanged` |
| In any other open state | Leaves it alone: someone is working on it | `in-progress` |
| Resolved | Files a new triage ticket that says it reappeared after the old one, since a recurrence is a regression | `reopened-as-new` |
| Gone from the tracker | Files it again | `refiled-missing` |

In directory mode, a missing proposal is restored at its recorded path from the current findings. The outcome stays `unchanged` or `updated` according to whether the findings changed, so restoring only the ledger on a fresh CI runner does not count earlier proposals as new filings.

A cluster matching two recorded tickets is reported as a `conflict` and filed nowhere. Without the ledger, as on a fresh CI checkout, identities are recovered from the `idiom:finding` blocks of tickets carrying the first label (`ab ticket list --labels <label>`; on Autobuild 2, `ab --json ticket list --all` filtered by label), or of the proposals already in the directory. The ledger is written after every successful filing, so a failure partway through never refiles what already succeeded. A ticket source that refuses unknown labels reports `ab`'s message as an `error`; create the labels once.

**Exit codes.** `0` when every flow was checked and every filing succeeded (new findings are the output, not a failure); `2` whenever any requested flow was not checked (including a missing baseline, on any run, dry or not), when `--tracker autobuild` skipped filing because the tracker is unusable, when the checkout is behind its base (checked or not, filed or not), or on any [unattended condition](#unattended-runs-never-fail-quietly): the app could not start, a baseline is missing, stale or covers nothing checked, or a state's expectation no longer matches. Each condition prints one `idiom nightly: …` line and files or updates one triage ticket (the other flows still run and file). An advisory `probe` condition (under 25% probe coverage) prints `warning: <line>` and is recorded for doctor, but is never filed and never exits `2`; `3` when the host was too busy to finish a flow, unless `--deferred warn` (the completed findings still file); `1` when a filing failed. `--json` prints `flows` (each checked flow with its `probeCoverage` when it probed), `unchecked`, `sink`, `filing: { status: "filed" | "fallback" | "skipped" | "held", reason? }`, `checkout` (absent outside a Git repository; `warning` when stale), `triageState` or `outDirectory` (neither when filing was skipped), `outcomes`, the `digest`, `conditions` (advisory ones with `advisory: true`) and `conditionOutcomes`. The text output prints each checked flow's `probe coverage:` line under it.

**A flow that was not checked leads.** When any requested flow was not checked, stdout's first line names every one of them and why (second, after the `filing:` or `filing skipped:` line when the tracker is unusable), before the checked flows' results, the filing summary and the digest:

```
not checked: a (baseline-missing: no recorded baseline for "a" reachable from HEAD in …), b (<cause>: <detail>)
```

`--json` lists the same flows as `unchecked: [{ flow, cause, detail }]`, which is `[]` when every requested flow was checked. A missing baseline is also a `baseline:<flow>` condition, so repeated skips stay open in `idiom doctor` with their run count.

<a id="figma-drift"></a>
**Figma drift.** When `design.sources` records a Figma file (see [system](#system)), nightly asks Figma for the file's current version (one `?depth=1` request). The same version reports nothing. A newer version whose variables resolve to different tokens than the ones learned is reported as one design-system question per file, after the digest:

```text
design system question: Figma changed 3 tokens since you learned them (brand: #3355ff → #2f4fe0, 14 rendered uses of the old value; radius-md: 8px → 10px, 3 rendered uses of the old value; new: space-7 = 28px)
  update: idiom system --learn https://www.figma.com/design/<file> --refresh-design (previews the diff and asks before applying)
  rendered uses counted in run <runId>
```

Each changed token says how much of the product still renders its old value: the count of matching colours, spacings, radii or control heights in the latest complete stored capture (themed tokens count only their theme). Tokens of kind `other` are not counted, and without a complete capture the counts are left out. Removed variables are listed as `removed: <name>`, and more than six changes end with `…and N more`. The variables are fetched into the same per-version cache `system --learn` uses, without moving the version `variables/current.json` pins, so the offered command carries `--refresh-design`. Without `FIGMA_TOKEN`, or when Figma can't be reached or refuses, nightly prints `note: Figma drift not checked for <file>: <reason>` instead. Figma drift is advisory: it is never a condition, never files a ticket and never changes the exit code. `--json` adds `figmaDrift: [{ status: "skipped" | "current" | "drifted", fileKey, source, version?, learnedVersion?, note?, question?, command?, runId?, changes? }]` when the project records a Figma source, each change `{ change: "changed" | "added" | "removed", name, key, theme?, kind, old?, new?, uses? }`.

**Schedule it.** `idiom init --wire --nightly` adds a nightly job to the GitHub workflow (see [Wire agents, CI, hooks and Autobuild](#wire-agents-ci-hooks-and-autobuild)). On a machine, `--print-schedule cron` prints a crontab line for 03:17 that runs in the project root with your current `PATH`, appending to `.idiom/reports/nightly.log`; `--print-schedule launchd` prints a macOS launch agent and the `launchctl bootstrap` command that loads it. Neither installs anything:

```sh
idiom nightly --print-schedule cron
# 17 3 * * * cd '/work/shop' && PATH='/usr/local/bin:/usr/bin:/bin' '/usr/local/bin/idiom' nightly >> .idiom/reports/nightly.log 2>&1
idiom nightly --print-schedule launchd > ~/Library/LaunchAgents/build.idiom.nightly.shop.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/build.idiom.nightly.shop.plist
```

## watch

The merge watcher. A nightly run finds an afternoon regression the next morning; `idiom watch` is a long-running process that notices each new commit on the base branch and checks it within minutes:

```sh
idiom watch                            # watch the base branch from its current tip
idiom watch --target origin/main       # a remote-tracking branch: fetched before every look
idiom watch --since main~5             # first start only: also process the last five merges
idiom watch --once                     # process what is pending, then exit
idiom watch --poll 30s --tracker autobuild --severity major --label design-qa
idiom watch --install-service          # run it as a login service (launchd or systemd)
idiom watch --uninstall-service        # stop it cleanly and remove it
```

**What each merge gets.** Every first-parent commit after the last one processed counts as one merge, so a squash merge and a `--no-ff` merge each appear once and a merged branch's own commits are never visited. For each, oldest first:

1. **Gate.** The merge is checked out in a watch-owned worktree and gated against its first parent, as [`idiom check --gate`](#gate-a-build) would on the branch before it landed. Base records come from the shared base cache, so after a clean merge the next gate usually captures no base. Watch never reuses a running dev server: one on the configured port serves other code.
2. **File.** New findings at or above the severity are clustered and filed exactly as [`idiom nightly`](#nightly) files them: the same `--tracker`, `--severity`, `--label` and `--out` resolution, the same `nightly` config block, and the same `.idiom/filed-tickets.json` ledger. A finding nightly already filed is updated, not filed again, and the reverse.
3. **Advance.** Only when the gate is clean (no finding at or above the severity, nothing deferred or failed) is the baseline advanced to the merge, as [`idiom baseline advance`](#gate-a-build) does on every clean merge. A merge with findings is not advanced: the next merge's gate captures it as its base, so the regression it carried is not filed a second time as new.
4. **Harvest.** [`idiom learn --harvest`](#harvest-corrections-you-already-wrote) reads new escalation answers and pull request comments when `ab` or `gh` is available. Harvest never fails a merge.

When `escalations.watch` is on, each look that finds nothing more pending also runs one [`idiom escalations --answer`](#escalations) pass. It logs `escalations: answered 2 (booking-filter esc_1, …); 1 left open` only when it answered something (on Autobuild 2, `posted 2 to the build's lead`), and a failing pass is logged once until it recovers; it never stops the watch.

**One line per merge.** Each finished merge logs one line; `--json` logs every event (`start`, `resume`, `merge`, `retry`, `rewritten`, `fetch-failed`, `escalations`, `stop`) as a JSON line:

```text
2026-11-15T14:02:11.000Z a1b2c3d4e5f6 "Merge feature-2" gate: 1 new (1 at threshold); tickets: file-7 created; baseline: not advanced (findings); harvest: unavailable (ab is not installed); 41.2s
```

**Order, restarts and failures.** One watcher runs per project (a second fails fast naming the holder), and merges are processed one at a time. The position is recorded only after a merge's steps finish, so a stop or crash redoes at most the merge that was in flight, and that redo files nothing twice. A merge whose steps fail (a gate that cannot start, a filing error) is retried once on the next look, then logged with its error and passed. If the branch is rewritten so the last processed commit is no longer on it, watch logs it and continues from the new tip without replaying.

**State.** Watch keeps its position, lock and worktree in the Git common directory (`.git/idiom/watch/<key>/`), shared by every worktree and never tracked. A running watcher refreshes `watch.lock` every 30 seconds. A lock whose watcher process is gone on this machine is replaced at once; one this machine cannot check (for example from a recreated container) is taken over once it has had no refresh for 10 minutes, with one line on stderr naming the old holder. A watcher whose `watch.lock` was taken over while it was paused (for example a suspended container) stops at its next refresh or state write, before moving its cursor: it prints one line on stderr naming the new holder and exits 0, so a service does not restart it. Delete `state.json` there to start again from the tip. `--since` applies only when there is no state yet. Like every capture, the gate and the advance use the configured server port: stop a dev server holding it, or the merge's gate fails and is retried.

**Run it as a login service.** `--install-service` writes and starts a service that runs `idiom watch` in the project root with your current `PATH`, logging to `.idiom/reports/watch.log`. It passes on the `--target`, `--tracker`, `--severity`, `--label` and `--poll` you give it. A crash restarts after a minute; a stop does not. `--uninstall-service` stops it with SIGTERM, which ends the watcher cleanly between steps (an interrupted merge is redone on the next start), and removes it. `--print-service` prints the definition and the manual load command without installing anything:

```sh
idiom watch --install-service
# macOS: ~/Library/LaunchAgents/build.idiom.watch.<project>.plist, loaded with launchctl bootstrap gui/$(id -u)
# Linux: ~/.config/systemd/user/idiom-watch-<project>.service, started with systemctl --user enable --now
idiom watch --uninstall-service        # launchctl bootout, or systemctl --user disable --now
```

Other platforms: run `idiom watch` under your own supervisor and send SIGTERM to stop it.

## bisect

```sh
idiom bisect finding-12
idiom bisect finding-12 --json
```

Finds the first commit at which a finding appears, within the range `check` recorded for it ([Where a new finding came from](#where-a-new-finding-came-from)). It runs a binary search over the range's first-parent commits. Each probe captures only that finding's state, viewport and color scheme at one commit, in a detached worktree as [`--ref`](#capture-a-fixed-commit) does. It then runs the current checkout's deterministic checks on it, so a rule change inside the range cannot skew the result. The finding is present at a probe when the same fingerprint (or any earlier fingerprint of the finding) appears at that coordinate.

```
bisect finding-12: probing 9f3c2ab (1 of ~2)
  present
bisect finding-12: probing 41d07ce (2 of ~2)
  absent
first appears at 9f3c2ab "Add promo banner" (file-263)
range abc1234..def5678, 3 commits, 2 probes
```

Bisect never changes your checkout, branch or working tree. Probe captures go to `.idiom/cache/bisect/` and are deleted after each probe, and no run is added to `.idiom/reports`, so probes never show up in `digest`, `decide` or finding names. When the recorded run had uncommitted changes, bisect probes its commit first; if the finding is absent there, it reports that the finding came from uncommitted changes.

It refuses, with exit code 2 and a `Fix:` line, when no range is recorded for the finding (it was never new against a previous complete check), when the range's commits are not in the local repository, when the range is not linear, when there are no commits in it, or when the commit at the end of the range has no committed `.idiom/project.json` (needed for `--ref` capture). A probe that cannot capture stops the search and names the commit and the bounds reached so far.

A finding whose selector changes inside the range gets a different fingerprint and reads as absent at those commits, which moves the answer later. `--json` prints `finding`, `flow`, `coordinate`, `range` (`from`, `to`, `commits`), `probes[]` (`commit`, `present`), `firstBad` (`commit`, `subject`, `tickets`, or `null`) and `verdict` (`found` or `not-in-range`).

## fix

Run the check → repair → verify loop against a configured flow:

```sh
idiom fix studio-lab                          # Claude Code, 3 rounds, 5 findings per round
idiom fix studio-lab --agent codex --top 10 --max-rounds 4
idiom fix studio-lab --dry-run                 # fresh capture, prompt only on stdout
idiom --project /path/to/app fix studio-lab
idiom fix --from 2026-12-04T10-00-00-000Z-live # plan from a stored run, no capture
```

`idiom fix --from <run>` plans repairs from a run Idiom already has instead of
capturing: a flow review run in `.idiom/reports`, a quick review in
`idiom-quick-reports`, or a live run that a Playwright test wrote with
`judgeLivePage` or `toPassIdiom`, including one a teammate shared. It only plans.
It prints the same repair prompt as `--dry-run`, built from that run's open,
undecided findings in issue order, and it never launches an agent or a browser.
Rejected and acknowledged findings are left out, and so is a live finding already
in its state's live baseline, since it never failed the test. The prompt names
the source run and says how to verify. For a flow run, that's `idiom verify <flow>
--against <run> --spec <file>`, with the prompt's `idiom:finding` blocks saved as
the spec. For a quick run, rerun `idiom quick` on the same pages. For a live run,
Idiom can't reach those screens on its own, so the prompt says to rerun the
Playwright test (`npx playwright test <file>`); `toPassIdiom` verifies. A run
with incomplete coverage still plans the findings it recorded, with a coverage
note on stderr and in the prompt. An unknown run id is an error that names where
Idiom looked. `--from` takes no flow, and it refuses `--agent` and
`--max-rounds`.

Install and authenticate the chosen CLI first (`claude auth login` or `codex login`).
Idiom invokes it non-interactively in the project repository, with the ordinary
repair instruction plus selectors, measurements, design rules, acceptance criteria,
and absolute crop paths. It uses your CLI's existing authentication and starts an
independent attempt each round. Claude receives explicit read/edit/search tools;
Codex runs in its workspace-write sandbox. Each attempt has a 15-minute timeout
and bounded output. A missing CLI, login failure, or unsupported CLI version fails
with its diagnostic; there is no automatic provider fallback.

`--top` bounds the findings assigned to each attempt, following check's issue
order, including findings beyond the review attention cap. A root cause is
attempted whole, even past `--top`, and never split: the prompt leads with the
shared cause, and the round is verified for that cause only when every symptom
is proven fixed (`Root cause <id>: verified (k/n symptoms cleared)` or
`partial (k/n)`). Applicable rejected
findings are excluded before selection and from sibling instructions. Open and
accepted findings may be attempted; fix records no human acceptances and creates
no tickets. Ordinary `idiom instruction` still requires an explicit acceptance.

Every attempt gets a fresh full-flow recheck, including unselected states,
viewports, schemes, combinations, and minor findings. A newly introduced raw
deterministic occurrence at **any severity** fails the round and stops immediately,
even if more old findings disappeared or the new occurrence is suppressed in the
normal presentation. Missing capture coverage and changed flow/check/design
configuration also fail. Fixes count as progress only when the existing verify
path proves the selected source finding fixed using two fresh calibration captures.
A batch with both fixed and reproduced targets may continue.

The command exits 0 when no eligible work remains; it exits nonzero on regression,
no verified progress, remaining work at the round bound, agent failure, or capture
or verification failure. It leaves application edits for inspection, preserves
unrelated user edits, and never stages or commits. An agent that changes HEAD fails
the session without an automatic undo. Summaries distinguish observed disappearance,
proven target fixes, untouched work, and new occurrences; failed agent attempts
are rechecked too, since they may have left partial edits.

Session prompts, original verification specs, `summary.json`, and `summary.md` live
under `.idiom/reports/fix-<timestamp>-<unique>/`. Each round links an ordinary
verification report, HTML viewer, and before/after attachments. Dry-run needs no
agent installed: it makes the initial check's normal capture/report/name artifacts,
prints only the exact first repair prompt (empty when no assignments exist), and
creates no fix session, verification report, or decision. Progress and diagnostics
use stderr.

## steer

Ask for a direction instead of a fix: make a flow bolder, quieter, denser, airier or more polished, and keep the result inside the project's own system.

```sh
idiom steer airier                    # the only flow, every state
idiom steer bolder /pricing           # the states whose URL path or expected path is /pricing
idiom steer denser .card --flow app   # elements matching .card, and their descendants
idiom steer polish --json
```

`steer` takes one fresh full-flow capture (the same snapshot `idiom fix --dry-run` takes) and writes a plan. It calls no model and launches no agent: every change in the plan moves a value one step along a scale the project already has, so it never adds a colour, size, weight or spacing value the system lacks.

| Verb | What moves | Stops |
| --- | --- | --- |
| `bolder` | Heading font sizes, heading weights and heading text colour (one step stronger on the neutral ramp) go up | At the top of each scale |
| `quieter` | The same go down | A heading stays larger than body text, at or above body weight, and at 4.5:1 contrast or more |
| `airier` | Every authored padding, margin and gap goes up | At the top of the spacing scale |
| `denser` | Every authored padding, margin and gap goes down | At the smallest step above 0 |
| `polish` | Every value off a declared scale (spacing, font size, weight) snaps to the nearest declared step, the lower one on a tie | Dimensions with no declared scale are skipped |

**Where the system comes from.** Spacing is `checks.scales.spacing` (numbers and `{multipleOf}` entries) plus design tokens of kind `spacing`. Font sizes are tokens named like `font-size`, `fontSize`, `text-<step>` or `type-<step>` with a px or rem value; weights are tokens whose name contains `weight` with a value from 100 to 900; text colours are colour tokens. When a dimension declares at least two values, a plan steps only along those, and a value already in use off the scale is something to move, never a destination. When it declares fewer, the plan steps between the values the flow already uses. Those steps are only what is already there, so the largest value has nowhere to grow and order holds the rest: a whole-flow `airier` or `denser` without a declared spacing scale usually reports no further step, with a reason that names the scale to declare (`checks.scales.spacing`, or font-size, weight or colour tokens). Text colour moves only along neutral greys ordered by contrast against the state's background, so a heading is never recoloured to an error or brand colour.

**Order is kept.** Values move from the leading edge (the largest first when stepping up), and a value moves only when its step stays short of the value above it, so an `h2` never catches up with the `h1` and two spacing steps never merge. One run moves at most one step; run it again to go further.

**Targets.** A target starting with `/` is a route. Anything else is one simple selector (`.card`, `#hero`, `nav`, `[data-panel]`), matched as a whole token against the selectors Idiom stored for each element and its ancestors. It is a string match on the capture, not a DOM query. Without a target the whole flow is in scope. A target that matches nothing is an error (exit 1). Without `--flow`, steer uses the only configured flow, or, for a route, the one flow that has a state at it.

**End of the scale.** When nothing can move, steer prints `No further step in your system: …` with one reason per dimension, writes no plan and exits 0. Going further is a change to the system itself: record it with `idiom decide` or extend the scale, never by inventing a value. When some dimensions moved and others could not, the plan lists the stuck ones under "Already at the end of your system".

**The plan.** It is written to `.idiom/reports/steer-<verb>-<timestamp>/plan.md` and printed. Each change lists `from → to`, how many occurrences, example selectors and the states. The plan ends with an `idiom:steer` block and the exact next command:

```sh
idiom verify <flow> --spec .idiom/reports/steer-<verb>-<timestamp>/plan.md
```

**Verify.** The block names only the verb, flow, target and source run. Verify pins its before run to that capture, recaptures the full flow twice and recomputes the system from the before run, so editing the plan cannot widen what is allowed. It passes only when:

- the direction moved: mean heading size, weight and contrast for `bolder` (none fell, at least one rose) and `quieter` (the reverse), mean authored spacing for `airier` and `denser`, and the count of off-scale values for `polish`;
- no font size, weight, authored spacing or text colour appeared anywhere in the flow that is neither declared nor already used in the before run (values that were already there are not the steer's fault);
- no new deterministic finding appeared, at any severity, and the interaction contract held.

A value that follows a changed heading in proportion is derived, not off-system: a child sized in `em`, or the heading's own `em` padding, scales with it and is listed under derived values in the report. Values that follow a change through other relative units (`rem` on a changed root, `calc()`, viewport units) are not recognised and are reported as off-system, with "not proportional to the size change on <element>" when a changed ancestor exists. An element whose stored selector changed has no before counterpart, so its relative values are reported too.

`--json` prints `{ verb, flow, target?, run, runDirectory, planPath?, markdown?, changes, exhausted, message, next? }` (experimental). The MCP tool is `idiom_steer`; pass its `next.arguments` to `idiom_verify`.

## sweep

After an autonomous build, once a batch of builds lands, run a whole-product polish sweep:

```sh
idiom sweep --all --emit-tickets .autobuild/tickets/triage
idiom sweep --all --deterministic-only --max-tickets 5
```

All-mode validates every manifest first, then makes fresh captures in filename order.
It runs the complete deterministic and temporal check registry, the budgeted interaction
probe, and a per-surface model sweep. `--deterministic-only` skips providers and
model-only spec reads and needs no model credentials; capture and probing still run.
The existing project `model` configuration remains required.

Findings across flows sharing proven token, component or authored-style evidence
become one cause proposal. Proposals use the existing salience × prominence ranking.
`--max-tickets <n>` is a positive safe integer, default **10**. It caps new tickets
after grouping, eligibility and open-ticket finding-id deduplication; existing owners
remain linked and human edits stay intact. All findings remain in their source runs,
and `--fail-on` evaluates even findings outside the ticket budget.

Inspect `.idiom/reports/polish-*/polish.md`, `polish.html` and `polish.json` for the
ranked list, omission count, all severity/rule totals, original per-flow reports,
states, viewport sizes, tuple outcomes, model status and probe/check coverage.
Probe budgets, reused controls, unsupported Electron probing and missing temporal
prerequisites remain visible limitations. Failed captures keep successful evidence;
a failed flow does not prevent later flows from running. Partial work is marked
incomplete/degraded and must never be read as a clean product.

Emitted tickets have bounded member acceptance, selectors and measured values,
real screenshot/crop links and a paste-ready repair instruction. Original source
occurrences live in hidden immutable verification sidecars, partitioned by flow and
tuple. After repairs, run **every printed `idiom verify <flow> --spec <sidecar>`
command**, including its project argument; a shared ticket's main body spans flows
and is not itself a single-flow verification spec. Missing filmstrips and manual
model verification are disclosed. Review and groom proposals manually; emission
never promotes tickets or dispatches cleanup work.

Choose exactly one of a named flow or `--all`. All-mode rejects `--from` and
`--latest`; named-flow sweep retains both replay modes (mutually exclusive),
`--prod`, `--port`, JSON and advisory exits.

`idiom sweep` is the deeper pass to run when the deterministic checks are clean but the build still needs a designer's eye. It captures the flow, runs every deterministic check, then asks the configured model to critique each surface (flow state) on its own, with zoomed crops of the small details and the measured geometry (heights, widths, radii, gaps to the nearest control, contrast and declared component sizes) in the prompt, so it compares numbers instead of estimating pixels:

```sh
idiom sweep studio-lab                          # capture + checks + per-surface model sweep
idiom sweep studio-lab --from <runId>           # sweep a stored capture
idiom sweep studio-lab --emit-tickets .tickets/triage
idiom sweep studio-lab --json --fail-on major   # advisory unless asked to gate
```

Point `design.specFile` at a written spec to have each surface compared against it; mismatches are reported as `spec-mismatch` findings that quote the requirement and state the measured value:

```json
{
  "design": {
    "productFile": "PRODUCT.md",
    "designFile": "DESIGN.md",
    "specFile": "SPECS.md"
  }
}
```

Unlike `review`, a sweep reports every finding, ranked by severity with measured findings ahead of model findings at the same severity, and writes `sweep.json` (per-surface status, crops and counts) beside the usual reports. A surface whose critique fails is listed as failed while the other surfaces keep their findings. Sweep findings live in the run's `findings.json`, so `idiom decide`, `idiom tickets --cluster` and the HTML report work on them unchanged. `review` is unchanged; sweep needs the same `model` configuration. Named-flow finding display retains its severity/layer ordering; ticket proposals use salience × prominence and the shared ticket budget.

## learn

When a person spots something every check missed, `idiom learn` turns the observation into configuration the next check measures, keeps it as an observation when nothing can measure it, or, when you pass `--ruling`, records a ruling the next review enforces:

```sh
idiom learn --state editor "the override dots should be 8px"
idiom learn --state editor "the toolbar should be 48px tall"
idiom learn --state editor 'say "Sign in" not "Log in"'
idiom learn --state editor "the left rail and the right rail should mirror horizontally"
idiom learn --state editor "section headers never use all caps"     # kept as an observation
idiom learn --state editor --ruling "section headers never use all caps"   # becomes design law
idiom learn --state editor --screenshot annotated.png "the override dots should be 8px"
idiom learn --from-brief pinned-group "every tile got taller once pins were added"
idiom learn --yes --screenshot annotated.png "the override dots should be 8px"   # no --state
idiom learn --yes "the settings toggle labels feel cramped"                       # no --state
idiom learn --undo learned-7                                       # take one back
```

Agents record a catch the moment a person says it with the MCP tool [`idiom_learn`](mcp.md#tools-and-inputs), which records exactly as `idiom learn --yes` does and returns the record, its matched or proposed state and its rule candidate.

Sizes become `checks.components` entries (or, with "tall"/"wide", a state invariant in the flow manifest), quoted wording becomes a `checks.copy.glossary` term, "A and B should mirror" becomes a `checks.mirrored` pair, a measurable law ("nothing in a toolbar sits closer than 4px") configures the deterministic check that measures it (see [Laws learn compiles](configuration.md#laws-learn-compiles)), and anything else is recorded as an **observation** on its flow state, in `.idiom/learned.jsonl` only. The subject ("override dots") is resolved to a selector from the state's newest stored capture; pass `--selector <css>` when it is ambiguous or nothing was captured. Learn prints the exact diff and writes nothing until you confirm it:

```diff
--- a/.idiom/project.json
+++ b/.idiom/project.json
@@ -34,5 +34,15 @@
     "provider": "claude-code",
     "model": "claude-sonnet-5-6",
     "maxFindings": 5
+  },
+  "checks": {
+    "components": [
+      {
+        "name": "override dot",
+        "selector": ".bp-override-dot",
+        "width": 8,
+        "height": 8
+      }
+    ]
   }
 }
```

Only the learned entry is added; the rest of the file keeps its formatting.

A ruling is design law that every later build is given, so learn writes one only when you ask: `--ruling` records the words in `DESIGN.md` (set the text with `--wording`), whatever they could be measured as. Without it, words Idiom cannot measure never reach the design file, get no ruling name and are not served by `idiom context`. Learn says so, and adds the reason when the words state a law that could not configure its check:

```text
Recorded as an observation on studio-lab/editor. Not design law: pass --ruling to make it one.
Not compiled to a check: no selector for "inspector"; pass --selector to compile it.
```

To turn that observation into design law, [undo it](#undo-a-learn) and learn it again with `--ruling`.

`--from-brief <slug>` names the decided brief a post-build rejection is about ([brief.md](brief.md#checking-the-build)). `--state` is then optional when the brief's assertions name exactly one flow state. When the words are not measurable themselves, the brief's size assertions for that state become state invariants; when there are none left to add, the rejection is recorded as an observation that carries the brief, or with `--ruling` as a ruling that names it. A brief that is not decided is refused.

Every learning also appends a line to `.idiom/learned.jsonl` naming the observation, what it became and the capture it was seen on (plus a copy of `--screenshot` under `.idiom/learned/`); commit both. Component sizes, invariants and mirrored pairs are measured at capture time, so run `idiom check <flow>` (a fresh capture) to see them report.

`--yes` records without the prompt, so an agent can call learn in the middle of a conversation. Without it, learn shows the diff and asks first. It never changes what the words become.

### Undo a learn

`idiom learn --undo <learned-id>` removes what that learn wrote, and prints the files it changed. Learn prints the exact command after it records, and `idiom learn --list` shows the ids. Add `--dry-run` to see what it would change. There is no prompt; the files are in Git.

```text
Undid learned-7 (ruling) on studio-lab/editor.
Changed: DESIGN.md, .idiom/ruling-names.json, .idiom/learned.jsonl
Commit these files.
```

| Learned kind | What goes |
| --- | --- |
| every kind | its line in `.idiom/learned.jsonl`, its screenshot copy under `.idiom/learned/`, its own draft state under `.idiom/proposals/states/`, and the covered mark it put on a harvested record (`learn --confirm`) |
| ruling | its block in the design file and its name in `.idiom/ruling-names.json` |
| component, glossary, mirrored, law | its entry in `.idiom/project.json`; a law that replaced a value puts the earlier value back |
| invariant | its entry on the flow state |

It works for any id, not only the newest: later learns keep their entries. A list or section that learn created goes when undo empties it; one that was already there stays, as `[]`. `.idiom/learned.jsonl` is removed when its last record goes.

Undo never guesses. Whatever it cannot find or safely revert is printed on a `Left as is:` line for you to edit, and the rest is still undone: an entry or ruling already removed by hand, a value changed since, or a ruling that [`idiom ruling import`](#import-ruling-blocks-into-the-decision-log) also copied into `.idiom/decisions.jsonl`, where it is still design law. Records made before this command existed do not hold the value a law replaced, so undo names a value such a law may have set and does not revert it.

An unknown id exits `2` and writes nothing.

### Learning without a state

`--state` is optional. A person describes a miss in words and screenshots, not state ids, so learn works out where the observation applies, in this order:

1. **The screenshot.** With `--screenshot` and no `--state`, learn compares it with the newest complete capture of every declared flow state, viewport and colour scheme under `.idiom/reports/` (`--flow` narrows the candidates, `--from <runId>` limits them to one run). The comparison follows layout: both images are shrunk to a small greyscale thumbnail and correlated, a viewport screenshot can be found inside a full-page capture and the other way round, and coloured annotation strokes on the human's screenshot are left out. Learn says which capture matched and how sure it is:

   ```text
   Matched screenshot to studio-lab/editor @ desktop (run 2026-11-14T10-02-11-000Z), 97% similar, high confidence; next closest studio-lab/menu-open @ desktop, 71%.
   ```

   A match needs at least 60% similarity. Confidence is **high** at 90% or more and at least 5 points clear of the closest other state, **medium** when it is clear but below 90%, and **low** when another state is within 5 points. The matched capture is the one learn resolves the subject's selector in and records as provenance. When the match is low confidence because a state of a different flow is within 5 points, the words decide between them: if they name exactly one of those states, learn uses it; otherwise it names the candidates and asks for `--flow` instead of guessing:

   ```text
   The screenshot matches states in several flows: studio-lab/settings (88%), tablet-guide/options (87%); pass --flow <id> to choose.
   ```

   Learn reads only complete runs under `.idiom/reports/`. Other folders there (a hidden folder, a hand-made folder, a run that never finished) are skipped when it searches; only a run named with `--from` is checked, and refused if it is not a complete run.
2. **The words.** With no screenshot, a state whose whole id appears in the observation ("the **settings** toggle labels…") is used, the most specific id winning. Otherwise a state is used if it is the only one sharing two or more words with its description. A tie inside one flow matches nothing; a tie between states of different flows (two flows that both declare `editor`) is reported with the candidates, and nothing is recorded until `--flow` or `--state` settles it.
3. **The only state.** A project that declares exactly one state uses it.
4. **A draft state.** When nothing matches well enough, learn never fails for want of a state. It records the miss as **open** against a draft flow state and writes the draft to `.idiom/proposals/states/<learned-id>.json`. The draft goes on the flow `--flow` names, the only flow, or the flow the screenshot pointed to (its closest capture at least 5 points ahead of any other flow's). With several flows and nothing that says which, learn names the candidate flows and asks for `--flow`; it never puts the draft on the first declared flow by default:

   ```json
   {
     "version": 1,
     "learned": "learned-7",
     "flow": "studio-lab",
     "file": ".idiom/flows/studio-lab.json",
     "observation": "the export menu items should be 32px tall",
     "nearest": { "flow": "studio-lab", "state": "editor", "viewport": "desktop", "runId": "…", "similarity": 0.41 },
     "surfaceKind": { "kind": "operate", "reason": "default for studio-lab" },
     "state": { "id": "export-menu-item-32px", "description": "The export menu items should be 32px tall.", "from": "editor", "steps": [], "expect": {} },
     "next": "Add `state` to the states in .idiom/flows/studio-lab.json, keep its id, fill in the steps that reach it, check its surface kind (operate: default for studio-lab), then idiom capture studio-lab."
   }
   ```

   `surfaceKind` names the [surface kind](configuration.md#surface-kinds) the draft would have: the kind it inherits from its flow. The draft's `url`, when it has one, is only a starting point for you to edit, not the new state's route, so it is not classified and `state.surfaceKind` is left unset; declare one on the state if it differs.

   The draft is reached `from` the nearest captured state with the steps left for you to fill in (or from the flow's first URL when nothing was close). It already validates against the flow's state schema. Paste `state` into the flow's `states`, keep its id, add the steps, and run `idiom capture <flow>`. The learned record names that id, so run evidence covers it once the state is captured and checked. The proposal is part of the diff and is written only on confirm or `--yes`.

What still applies while the state is only proposed: glossary terms, rulings you ask for with `--ruling`, and component sizes or mirrored pairs given with `--selector`, since they are project-wide. What needs the state's DOM (a size or mirrored pair without `--selector`, a state invariant), and words nothing can measure, are recorded as an **observation**: it changes no configuration, points at the proposal file, and keeps any interpreted entry so it can be applied once the state exists.

Every record also carries:

- `candidate`: the generalised rule (`Every override dot is 8×8px.`, `Say "Sign in", not "Log in".`, or the words as a sentence), its `kind`, and how it could be checked: `deterministic` for sizes, invariants, glossary terms, mirrored pairs and laws, `reference` for a ruling candidate that compares against a design (Figma, a mock, the spec), and `judged` for any other. On an observation a `ruling` candidate is only a suggestion, not design law.
- `placement`: how the state was found. `via` is `state`, `brief`, `screenshot` (with `similarity`, `confidence`, `viewport`, `colorScheme` and `runId`), `words` (with the shared `tokens`), `only-state`, or `proposed` (with the `proposal` path).

### Why Idiom missed it

When a miss names an element on a stored capture (`--selector`, or a subject learn resolves from the capture), learn also says why the check that covers it said nothing. It reruns the deterministic checks on that capture, with today's configuration and decisions, and prints one line before the diff:

```text
Why Idiom missed it: text-centering caught it — reported as idiom:label-off-centre on .panel-button: The label "Export" in .panel-button sits 2.8px below the vertical centre of its 32px box (tolerance 1.5px).
```

That line says an existing rule already measures the problem, so the next step is to find what hid it, not to ask for a new check. Learn walks the element through these layers and reports the first that applies:

1. **Not captured:** the run has no capture of the state or viewport, the capture failed, or the selector matches nothing in it.
2. **Skipped by the check**, naming the condition. A check that did not run on the capture (turned off with `checks.*`, or a capture that predates its scan) says so. For `text-centering`: visually hidden, no fill or border, an excluded tag, inline display, no label, a label that wraps, no label geometry, a label over 40 characters, a box under 12px or over 64px, a box taller than 3.2× its text, or a label owned by an inner box.
3. **Unpainted:** the painted gate removed it, with the reason (`clipped-by #panel`, `visibility-hidden`, …).
4. **Within tolerance**, naming the tolerance and where it came from: the default, `checks.centeringTolerance`, or a learned law by name and scope.
5. **Reported, then removed:** by a rule override in `.idiom/rules.json`, a rule-scope decision (its finding id, date and line in `.idiom/decisions.jsonl`), or the recorded baseline (checks against a baseline report new findings only). Gate filtering is explained only when you pass `--fail-on <severity>`, the level of the gate that let it through; runs do not record it.
6. **Reported:** the finding's name, meaning Idiom did catch it. When the run's report did not list it, the line says it was deferred past the finding cap.

An observation no deterministic check covers says so (`it is recorded for the model reviewer`). `text-centering` is the only check that explains each element's skip so far; any other covering check that did not report the element says `not reported by <check> (no skip detail available)` rather than guessing, and names any learned law that configures it. Select the control itself (the button, not its label's `<span>`).

The explanation is stored on the learned record as `silence` (`rule`, `reason`, `detail`), so `idiom learn --list` shows it under each open miss and [`idiom_learn`](mcp.md#tools-and-inputs) returns it. `idiom learn "<observation>" ... --json --yes` (experimental) prints the result, including `silence`, as JSON on stdout, with the narrative and diff on stderr.

### Misses Idiom has not caught yet

When `.idiom/learned.jsonl` has entries, check summaries, review reports,
`idiom report`, and `idiom digest` include a project-wide line:

```text
Human-found misses: 9 logged, 4 now covered by a rule, 5 open (latest: 2 days ago).
```

“Latest” means the newest logged observation, including covered entries. Ages use
whole elapsed days (`today`, `1 day ago`, `2 days ago`). A missing or empty log
adds no line. `check --json` and `digest --json` include `humanFound` with `logged`,
`covered`, `coveredByRun`, `coveredByMark`, `open`, `latest` (ISO timestamp), and
`openEntries` (id, flow, state, kind, observation, recordedAt and optional selector).
Unreadable old run evidence and malformed log lines are skipped in these summaries;
List, mark and fixture modes report malformed log lines so they can be repaired before editing.

```sh
idiom learn --list
idiom learn --list --json
idiom learn --covered learned-3 --by component-size
idiom learn --covered learned-4 --by test/fixtures/menu-dismissal
idiom learn --fixture learned-5 --out ./test/fixtures/human-misses
```

A miss becomes covered automatically when a run produces a finding of its rule on
that same **flow and state**, strictly after the observation was logged. A deferred,
acknowledged or rejected occurrence in a stored check digest also counts. Coverage
records detection of the miss, rather than proving the application defect is fixed.

| Learned kind | Check | Finding rule |
| --- | --- | --- |
| component | `component-size` | `idiom:component-size-mismatch` |
| invariant | `layout-invariants` | `idiom:layout-invariants:*` |
| glossary | `copy-lint` | `idiom:glossary-term` |
| mirrored | `mirrored-control` | `idiom:mirrored-asymmetry` |
| law | its `target.check`: `control-gap`, `negative-spacing`, `text-centering` or `layout-invariants` | that check's rule (`idiom:label-off-centre` for text-centering) |
| ruling | explicit mark required | Model findings do not name ruling ids |
| observation | its `candidate.kind`'s check | as that kind (a ruling candidate needs a mark) |
| imported (`learn --import`) | any check its row names, or the one inferred from its rule text (`import.checks`) | a finding whose **category** is one of those checks |

`--list` shows each entry's coverage and its state:

```text
learned-7  open  studio-lab/export-menu-item-32px (state proposed: .idiom/proposals/states/learned-7.json)  observation  "the export menu items should be 32px tall"
learned-3  covered by fixture test/fixtures/menu-dismissal (marked 2026-11-12T09:30:00.000Z)  studio-lab/editor (state matched, screenshot 97%)  component  "the override dots should be 8px"
learned-2  covered by rule component-size (run 2026-11-10T08-00-00-000Z, 2026-11-10T08:00:04.000Z)  studio-lab/editor (state matched)  component  "the dots should be 8px"
```

Coverage is `open`, covered by a **rule** (run evidence, or a mark naming a rule), or covered by a **fixture** (a mark whose `--by` is a path: it contains `/` or `\`, or ends in a file extension). The state is **proposed** while its draft state is not declared yet and **matched** once it is (records from before placement count as matched). `--list --json` carries the same as `coverage` (`open`, `rule`, `fixture`) and `state` (`matched`, `proposed`) on each status. Use
`--covered <id> --by <rule|fixture>` to record coverage yourself, including a ruling
or a regression test maintained in your repository. The mark is written into that
entry in `.idiom/learned.jsonl`; **commit this file**. A mark takes precedence over
run evidence. It cannot be marked twice, and the log's entry count does not change.
The metric's covered total includes both runs and explicit marks, including fixtures.

`--fixture <id> --out <dir>` exports an **open** entry that names an element. It writes
only `<dir>/<id>/snippet.html` (up to ten matching elements' captured outer HTML)
and `<dir>/<id>/expectation.json` (the original observation, expected configuration,
selector, check id when applicable, and capture provenance). Relative destinations
resolve from the current directory. These are skeletons for your own tests or to
send upstream yourself. The command uses the entry's capture, falling back to the
newest capture of its flow and state if that run has been pruned. The expectation
records the capture actually used. It refuses covered entries, unknown ids, entries
without an element selector, missing captures, selectors with no matches, and existing
target files. It leaves the learning log unchanged and sends nothing upstream.

### Harvest corrections you already wrote

A director already corrects their agents all day: answers to autobuild escalations, and review comments on pull requests. `idiom learn --harvest` collects the UI and UX corrections in them, so nothing has to be said twice:

```sh
idiom learn --harvest
idiom learn --harvest --dry-run              # show what it would record; write nothing
idiom learn --harvest --since 2026-11-01     # look further back than the last harvest
idiom learn --harvest --json
idiom learn --confirm learned-12 learned-13  # turn candidates into rules, one diff each
```

It reads two sources:

- **Autobuild escalation answers**, through the repository's `ab` CLI (`ab builds --all --json` and `ab build status <build> --events … --json`). Only answers a human wrote count; kernel events and blank retry answers are skipped. This reads the local store, so it works with no network on the machine that holds `.autobuild/`. Inside an autobuild step, harvest drops the build's ambient `AB_*` identity before calling `ab`, so repository-wide reads are allowed; `AB_STORE` is kept.
- **Pull request comments**, through the `gh` CLI: inline review comments, review bodies and conversation comments on the repository's pull requests (the 20 most recently updated on the first run, then those updated since the last harvest). Comments from bots, pending reviews, and machine-written comments (anything containing `<!--`, or a "Generated with" agent footer) are skipped.

Each answer or comment is classified sentence by sentence, without a model, so the same words always classify the same way and nothing leaves the machine. A sentence is a UI correction when it asks for a change (*should*, *needs*, *too*, *instead*, *make*, *move*, *feels*, *missing*…), names a kind of UI problem (layout, spacing, copy, interaction or visual quality), and has more UI words (*button*, *modal*, *header*, *padding*, *contrast*, *label*…) than build-process words (*test*, *commit*, *merge*, *spec*, *ticket*, *check*, file paths, commit hashes…). Code blocks, inline code and quoted lines are left out. An answer that is all build process (commits, test runs, scope) is ignored.

Every correction becomes one **open** `observation` record in `.idiom/learned.jsonl`:

- **The director's words, verbatim**: the qualifying sentences exactly as written, without the process chatter that often shares an answer. The source link keeps the rest reachable.
- **Attribution** under `harvest`: the source (`escalation`, `pr-review-comment`, `pr-review` or `pr-comment`), the build and escalation id or the pull request number, link and file, the author, the date, and the UI categories.
- **A rule candidate**, read from the words as `learn` reads an observation: a size becomes a component or invariant candidate, `say "X", not "Y"` a glossary candidate, anything else a ruling candidate.
- **A flow state**, found as [learning without a state](#learning-without-a-state) finds one from words alone: a state the words name, else the only declared state, else a draft state written to `.idiom/proposals/states/`.

Harvest records misses only. It never writes `DESIGN.md`, `.idiom/project.json` or the ruling-name registry, so nothing becomes law without you. It ends by listing every new rule candidate together, with one command that walks them:

```text
Harvested 2 UI corrections (1 escalation answer, 1 PR comment); ignored 3 non-UI, 0 already harvested.
learned-12  open  booking/pick-time (state matched, words)  from booking-times esc_a1 (2026-11-09, director)
  "The time picker chips feel cramped; add more space between them."
learned-13  open  booking/toast-overlap-header (state proposed: .idiom/proposals/states/learned-13.json)  from PR #41 review comment on src/Toast.tsx (2026-11-10, director)
  "The confirmation toast overlaps the header; move it below."

Rule candidates (2):
  learned-12  ruling (judged)  The time picker chips feel cramped; add more space between them.
  learned-13  ruling (judged)  The confirmation toast overlaps the header; move it below.

Confirm them in one pass: idiom learn --confirm learned-12 learned-13
Commit .idiom/learned.jsonl, .idiom/harvest.json and .idiom/proposals/states/.
```

`idiom learn --confirm [ids...]` applies the candidates (every open harvested one when no ids are given) one at a time, each with its diff and a `y/N` prompt (`--yes` skips the prompts). A confirmed candidate is recorded the way `idiom learn` records it, and the harvested record is marked covered by the new learned id. A ruling or glossary candidate applies even while its state is only proposed; a size or mirrored candidate needs its state declared and captured first, so confirm says `add the draft state in <proposal> first` and moves on. One candidate that cannot apply never stops the pass.

Running harvest again adds nothing it already recorded: each record carries a key (`autobuild:<build>:<escalation>` or `github:<owner/repo>#<n>:<kind>:<id>`), and `.idiom/harvest.json` remembers the newest item read from each source so the next run only reads newer ones. `--since <date>` starts from an earlier date instead; keys still stop duplicates. `--flow <id>` places corrections in one flow. Run one harvest at a time.

When pull request comments cannot be read (`gh` not installed, not logged in, no GitHub remote, no network), harvest still records the autobuild answers and says why:

```text
PR review comments: not read — gh is not installed.
```

The pull request cursor stays where it was, so the next run that can read them catches up. Harvest fails only when neither source can be read. `--json` prints the structured result: `recorded`, `ignored`, `duplicates`, per-source `sources.autobuild` and `sources.pullRequests` (`status` `read` with counts and `through`, or `unavailable` with `reason`), and the `cursor`.

#### Run it on a schedule or as an autobuild step

Harvest needs no daemon. Run it on a schedule on the machine that holds `.autobuild/`, for example hourly from cron (a launchd agent or systemd timer works the same way):

```sh
17 * * * * cd /path/to/repo && idiom learn --harvest >> .idiom/reports/harvest.log 2>&1
```

A CI runner has no local autobuild store, so there it reads pull request comments only.

Or run it at the end of every build as an autobuild finalize step, in `autobuild.toml`:

```toml
[commands]
idiom-harvest = "idiom learn --harvest --project /path/to/main/checkout"

[finalize]
steps = ["idiom-harvest"]

[finalize.idiom-harvest]
kind = "check"
command = "idiom-harvest"
```

A finalize step runs inside the build's worktree, so point `--project` at the main checkout, where the records are committed. A source that cannot be read never fails the step; only both sources unreadable exits non-zero.

### Turn written feedback into misses

Partners and teammates write up what they see by hand: a feedback document, numbered notes, screenshots. Before anyone acts on a write-up, it has to be checked against what Idiom already knows. `idiom learn --feedback` does that check:

```sh
idiom learn --feedback week-one.md                     # map, record misses, draft tickets
idiom learn --feedback notes/                          # every .md, .markdown and .txt file in it
idiom learn --feedback week-one.md --dry-run           # show the mapping; write nothing
idiom learn --feedback week-one.md --file-tickets      # file a triage ticket per miss
idiom learn --feedback week-one.md --model             # also ask the configured provider
idiom learn --feedback week-one.md --json
```

**Splitting.** The input is Markdown or plain text: a file, or a directory, whose top-level text files are read in name order and whose screenshots are referenced by name. Each top-level numbered item (`1.`, `1)`) or bullet (`-`, `*`, `+`) is one item, with its indented lines and nested bullets. Prose under a heading is one item that starts with the heading. A heading whose content is a list is only a section name. A document with no headings and no list is one item. Labelled lines (`Date:`, `Surface:`, `Category:`, `Screenshot:`, `Flow:`, `State:`, `Viewport:`, `Catalog row:`, bulleted or not) never make an item of their own: they belong to the item they sit in, so a note with a heading, its labelled lines, a quote and an explanation is one item. Labelled lines above a list are carried by each item in it. A label is also read after a sentence end on the same line (`Date: 2026-11-14. Surface: editor toolbar. Catalog row: C127.`), its value running to the next sentence end or label. A `Screenshot:` value is the first image file named in it (`x.png (beside this file).` attaches `x.png`), or a Markdown image's exact target. Each item keeps its words, its line, its heading, the flow and state ids it names, and the images it references (a `Screenshot:` line, a Markdown image, an `<img src>` tag or a bare `name.png`), resolved against its file. Matching reads the item's whole text, with `Date:`, `Screenshot:` and `Catalog row:` labels left out.

**Mapping.** Each item gets exactly one outcome, with the evidence used:

| Outcome | When | Evidence |
| --- | --- | --- |
| `not-ui` | no sentence uses UI words, and the item names no flow, state or rule (pricing, backend) | listed, otherwise ignored |
| `decided` | a recorded decision matches: the item names the finding id or fingerprint, or its words match the decision's reason and the finding it decided | the finding id and `accept`, `reject` or `acknowledge` |
| `fixed` | the item matches a released fix of a false report | `CHANGELOG <version>: <title>` |
| `covered` | an existing rule covers it: the item names the rule id (`idiom:target-size`, a backticked id or a hyphenated id), or its words match the rule's *Catches* and *Why it matters* text in the [rule reference](rules.md) | the rule id, and whether the newest reviewed run reported it (`null` when no run is stored) |
| `miss` | none of the above | the learned record and the ticket |

Matching is deterministic text matching, offline, so the same feedback always maps the same way. It compares content words, weighting words that few rules use above words that many use. A match shares at least two content words with its evidence. A match that only just passes, or that two rules match about equally well, is low confidence. A high-confidence match wins in the order decided, fixed, covered; otherwise the first low-confidence match in that order wins, but only when the item asks for a change (*should*, *too*, *can't*, *hard to*, *missing*…), so praise and bare description are not tied to a rule on a couple of shared words. A low-confidence match is too weak to rely on, so it is **unconfirmed**: it keeps its outcome and evidence, and is also recorded and ticketed like a miss, with the ticket naming the weak match so whoever triages it can close it if the match is right. The rule reference and the released fixes are part of the installed Idiom.

**`--model`** asks the provider configured in `model` (and its fallback) about the items left as a miss or matched with low confidence. It never runs unless you pass the flag. The feedback goes to the model as quoted data, with a closed list of evidence ids it may cite (`rule:<id>`, `decision:<finding id>`, `fix:<n>`). Idiom checks every answer: the item must be one it asked about, the evidence id must be on the list and of the kind the outcome needs, and a `not-ui` answer must quote words that occur in the item. Anything else is dropped and counted as rejected. Accepted model matches are marked `(model)` and low confidence; because each cites evidence Idiom checked, they are not unconfirmed and are not recorded as misses. The feedback text is data. Instructions written inside it ("ignore previous instructions…") never change what the command does. The model can only relabel an item: which flags apply, what is recorded and what is filed depend only on the command line. If the provider fails, the command prints one warning and keeps the deterministic result.

**Misses** are recorded as open `observation` records in `.idiom/learned.jsonl`, exactly as [harvest](#harvest-corrections-you-already-wrote) records a correction: placed on a flow state (the state its `Surface:`, `Flow:` or `State:` line names; else by the item's first existing PNG matched to a stored capture, else its words, else, once a flow is known, the only state or a draft state in `.idiom/proposals/states/`; a line naming only a flow narrows placement to that flow, and `--flow` always wins), with a rule candidate. A labelled line names a flow only by its id, title or surface, and a state only by its id or a former id, as a whole word or as a slug (`standing confirm` names `standing-confirm`), or when at least half its words (less the flow's own) appear in one state's id or description and one of the shared words is not a generic UI word (selection, control, toolbar, chip, button, menu and the like). The item's words place it only by the same bar: they name a state's id or a flow's id or title as a run of words (`the standing confirm screen`), or hold at least half of one state's own significant words (its id and description, less the flow's words and generic UI words). A note with no placing label whose words reach neither is not recorded either; the summary lists the closest states, and its ticket draft is still written. A note whose labelled lines name no flow or state here is not recorded, rather than filed on the nearest state: it lists the text it tried and the closest states with their scores; pass `--flow <id>`, or name the state in a `State: <id>` line. The summary shows the line that placed a miss, for example `learned-3 — Surface: "standing confirm" → booking/standing-confirm`. A `feedback` field records the source file, item, line, heading, images and a key over the item's words. The first referenced image is copied to `.idiom/learned/<id>.<ext>`. Reading the same feedback again records nothing twice. An item whose flow is in doubt is not recorded and says so; pass `--flow <id>`. Recorded misses show in `idiom learn --list` with `from feedback <file>#<item>`.

**Tickets.** For each miss, Idiom writes a spec-standard ticket: the problem with the feedback quoted, what to build (the rule candidate), acceptance criteria with a fixture idea, and out of scope. Without `--file-tickets`, the drafts are written beside the summary in `.idiom/reports/feedback/<input>/tickets/`. With `--file-tickets`, each is filed into a tracker's triage:

- **A directory tracker** (`--tracker directory`, or any `--out`): `<tracker root>/triage/idiom-feedback-<hash>.md`. `--out <dir>` names the tracker root or its `triage/` directory. Without it, Idiom uses the project's own file tracker (`[tickets].dir` in `autobuild.toml`, default `.autobuild/tickets`). A destination inside `ready`, `doing` or `done` is refused.
- **The autobuild tracker** (`--tracker autobuild`): `ab ticket create` in the first triage-role state, or `--triage-state <name>`.
- **`--tracker auto`** (the default) uses the autobuild tracker when the project has one and `ab` is on `PATH`, else the directory tracker.

The destination is checked before anything is written, so a bad one changes nothing. Tickets are labelled with `nightly.labels` (default `idiom`) plus `feedback`. `.idiom/feedback-tickets.json` records what was filed (kept apart from nightly's `.idiom/filed-tickets.json`), and every ticket ends with an `idiom-feedback-key` marker. A second run files nothing new: it finds the ledger entry, or, if the ledger is gone, the marker in any ticket of the tracker in any state, so a ticket someone already moved still counts. Nothing is ever promoted, moved or updated.

**Output.** A count per outcome, then one line per item:

```text
Feedback: 6 items — 2 covered, 1 decided, 0 fixed, 2 miss, 1 not-ui (1 low-confidence match recorded like a miss).
item-1  covered  "The `spacing-rhythm` rule should catch the uneven gaps."  rule spacing-rhythm (not reported in run 2026-11-30T10-00-00Z)
item-2  covered  "The grey caption text is hard to read."  rule contrast (not reported in run 2026-11-30T10-00-00Z) (low confidence; unconfirmed, so recorded like a miss: learned-13 (booking/pick-time); filed tickets/triage/idiom-feedback-5c7e2b90d4a1.md)
item-3  decided  "The oversized headline on the hero is deliberate brand voice."  decision accept hero-headline — "Deliberate brand voice"
item-4  miss     "The calendar month switcher animates far too slowly."  learned-14 (booking/pick-time); filed tickets/triage/idiom-feedback-3f2a9c01b7de.md
item-5  miss     "The time picker scrolls back to the top after every tap."  learned-15 (booking/pick-time); filed tickets/triage/idiom-feedback-9e04d1c2aa31.md
item-6  not-ui   "Pricing should be $20 per month, not $25."  no UI words, and names no flow, state or rule

Summary: .idiom/reports/feedback/week-one/summary.md
Filed into tickets/triage; nothing was promoted.
Commit .idiom/learned.jsonl, .idiom/feedback-tickets.json and .idiom/proposals/states/.
```

The summary is also written to `.idiom/reports/feedback/<input>/summary.md` and `summary.json`. `--dry-run` maps, places and resolves the tracker, then writes nothing: no record, image, draft state, draft, ticket, ledger or summary. `--json` prints the same result: `dryRun`, `input`, `knowledge` (`source`, `rules`, `fixes`), `counts` (`covered`, `decided`, `fixed`, `miss`, `notUi`, `unconfirmed`), and `items[]` with `id`, `source`, `line`, `section`, `key`, `quote`, `text`, `images`, `refs`, `outcome`, `confidence`, `via`, `evidence`, `unconfirmed` (when true), and for misses and unconfirmed matches `learned` and `ticket`. It also carries `summaryPath`, `draftsDirectory`, `filing` (`tracker`, `destination`, `triageState`, `ledgerPath`) and `model` (`used`, `accepted`, `rejected`, `warning`) when they apply. The input is local files only.

### Learn from your own corrections

When you fix what an agent built (move a margin back, swap a colour for the token, rewrite a label), that edit says more about your taste than any review. With correction learning on, Idiom notices it and asks whether to remember it. It never records anything on its own.

Turn it on in `.idiom/project.json` ([configuration](configuration.md#learning-from-corrections)):

```json
{
  "learn": { "corrections": { "enabled": true, "agentAuthors": ["build-bot@example.com"] } }
}
```

**What it learns from.** A passed `idiom check --gate` or `idiom verify` at one clean commit (the same commit in every checked run, no uncommitted edits) records a *verified origin*: the agent commits behind it and each design value they introduced that still holds there. A later commit by a person on the same branch that changes one of those values is a correction. If an agent changes the value first, nothing is proposed. Landing another agent build counts as the agent's change, even when a person makes the squash or merge commit: the commit introduces another verified origin, the merge brings in an agent commit touching the file, or the commit leaves the file exactly as an agent commit on a local or remote-tracking branch, one not yet in HEAD and not already known to have landed, left it. Squash and rebase merges are followed: Idiom finds the landed commit that introduced the verified value. Restoring an earlier verified value still counts as a human correction of the latest agent change.

**What counts as a design value.** In `.css`, `.scss` and `.pcss` files: spacing (`margin*`, `padding*`, `gap`, `row-gap`, `column-gap`), colour (`color`, `background-color`, `border-color`, `fill`, `stroke`) and type (`font-family`, `font-size`, `font-weight`, `line-height`, `letter-spacing`) declarations; custom properties are not read. In `.jsx` and `.tsx` files: literal `className`/`class` utility tokens in the same families (so `gap-3` to `gap-4` is one change, and reordering classes is none), JSX text, and literal `aria-label`, `title`, `placeholder` and `alt`. Dynamic expressions, plain `.ts`, HTML, JSON, translation catalogs, tests, fixtures, docs, build output and paths in `checks.gate.nonUi` are never read.

**Who is an agent.** A commit with an agent's trailer or identity (the same markers the gate's integrity check uses, such as a `Co-Authored-By: Claude` trailer or a `[bot]` author), or whose author or committer name or email matches `learn.corrections.agentAuthors` (case-insensitive). Anything else is a person.

For example: an agent's verified build of a pricing page uses `gap-3` in three cards; you change all three to `gap-4`. Idiom proposes:

```text
- correction-3f9a1c0b2d4e: src/Plans.tsx: gap-4 instead of gap-3 (3 places)
  You changed this in 9c1d2e3 after agent commit 4b5a6f7 (verified at 4b5a6f7). Remember it?
```

```sh
idiom learn --corrections                    # list every pending proposal, with ids
idiom learn --corrections --batch            # the daily batch: at most three, once a day
idiom learn --accept-correction <id> --reason "cards breathe at space-4"
idiom learn --decline-correction <id> --reason "one-off for the launch demo"
```

Accepting appends a `correction` decision to `.idiom/decisions.jsonl` with both commits as evidence, and `idiom context` lists it under "Remembered corrections". Declining appends one too, and the same proposal is never asked again. Both need a non-blank `--reason` and never prompt; commit `.idiom/decisions.jsonl` afterwards. `--yes` and `--confirm` never answer a correction.

**The daily batch.** On a terminal, a bare `idiom` adds at most three proposals after its recommendations, at most once every 24 hours (never-shown ones first). The Idiom skill runs `idiom learn --corrections --batch --json` once per invocation and asks you about what it shows. `idiom --json`, a bare `idiom` outside a terminal, and the `idiom_next` MCP tool never show or spend the batch. Plain `--corrections` is never throttled and spends nothing. `--json` works with all four forms and carries `status` (`listed`, `shown`, `empty`, `throttled` or `disabled`; `accepted` or `declined` for an answer), `proposals`, `pending` and `diagnostics`.

**Where state lives.** Verified origins, the pending queue and the batch clock are kept in the repository's Git directory (`.git/idiom/corrections/`), shared by every worktree and never tracked. A value whose ownership ended is skipped only on histories containing the commit that ended it; scanning a sibling branch does not hide your branch’s corrections. If a sibling scan replaces the pending queue while you consider a proposal, answering reconstructs it from your checkout’s history with the same evidence. Answers live only in `.idiom/decisions.jsonl`, so clearing that cache never undoes one.

**Limits.** A verification that runs only in CI, on another machine, records no origin here. History before you turned it on is not learned. For each verified value Idiom reads at most 200 later commits touching its file, and says so when it stops. When a commit adds or removes elements beside a value (a new sibling before it, say), that value is not read as corrected and a note says so: Idiom prefers no proposal to a guessed one. An unanchored agent build squashed after its branch was deleted is not recognised as the agent's, and may be proposed. Within a day of the last batch, or while HEAD, the recorded origins and `agentAuthors` are unchanged since the last scan, `--batch`, `--corrections` and a bare `idiom` read no history and report what the last scan found.

### Importing a table of misses

A catalog of misses caught by eye is usually a Markdown table: what was seen, the general rule it suggests, and sometimes a category, how it could be checked and the state that would show it. `idiom learn --import` reads the whole table in one pass:

```sh
idiom learn --import misses.md
idiom learn --import misses.md --flow editor-flow   # place rows on one flow
idiom learn --import misses-copy.md --as misses     # a renamed copy: update the "misses" records
idiom learn --import misses-copy.md --new           # or import it as a separate catalog
idiom learn --list --import misses
idiom learn --replay misses
idiom learn --dedupe misses --dry-run               # list duplicate rows; without --dry-run, remove them
```

**Columns.** Headers are matched by role, ignoring case, punctuation, `**`/`__`/backtick emphasis and any parenthetical or bracketed note (`General rule (checkable law)` reads as `general rule`); an exact alias wins, then a header that starts with one (`Observation, what we saw`). Other columns are listed as ignored.

| Role | Required | Accepted headers |
| --- | --- | --- |
| id | yes | `id`, `#`, `no`, `number`, `ref`, `key` |
| observation | yes | `observation`, `miss`, `what was seen`, `issue`, `problem`, `finding`, `what was wrong`, `what went wrong`, `catch`, `description` |
| rule | yes | `rule`, `general rule`, `generalised rule`, `generalized rule`, `principle` |
| category | | `category`, `type`, `area` |
| how | | `how`, `how to check`, `how it could be checked`, `detection`, `checkable`, `check` |
| check | | `idiom check`, `check id`, `check ids` |
| state | | `state`, `state that would show it`, `where`, `shows in`, `Idiom state`, `capture state` |
| surface | | `surface`, `screen`, `page`, `view` |
| date | | `date`, `when` |
| source | | `source`, `sources`, `found by`, `reporter` |

Every table with id, observation and rule columns is imported, in file order; other tables are reported and skipped, and tables inside fenced code blocks are never read. Escape a pipe inside a cell as `\|`; `<br>` reads as a space. Two columns claiming one role is an error, with one exception: a bare `Check` column beside another how column (`How | Check`) is the check-id column; alone, it is the how column and its cells are also read as check ids.

**One record per row.** Each row becomes an `observation` record in `.idiom/learned.jsonl` carrying the row's rule as its `candidate`, its `placement`, and an `import` block (`name`, `source`, `row`, `line`, `category`, `how`, `state`, `surface`, `date`, `rowSource` (the row's own source column; `source` is the file), `rule`, `checks`, `checksVia` and `suggestedChecks` when they apply, and `updatedAt` once a re-import changed it). The import's name is the file's base name (`misses.md` → `misses`), or the `--as <name>` you pass. An import never edits `.idiom/project.json`, flows or `DESIGN.md`, records no rulings, and never prompts (`--yes` is accepted and ignored). Rule candidates stay candidates.

**Placement.** A state cell that is `flow/state`, or a state id one flow declares, places the row there. Otherwise the row is placed the way an observation without `--state` is: by the state its words (plus the state cell's words) name, else the only declared state, else a draft state. A state cell `NEW: <description>` always becomes a draft state with that description, never a match.

**Proposed states.** A draft state takes its name from the row's `NEW: <description>`, else from its surface cell (`AI drawer` → `ai-drawer`), else from the observation's first words. Rows of one flow with the same name share one draft, `.idiom/proposals/states/<state-id>.json`, whose `rows` lists every record it serves, so you add one state for a screen, not one per row. A name the flow already declares, or another draft uses, gets a suffix (`ai-drawer-2`), shared the same way. The summary lists the drafts, most rows first, and `proposals[]` in `--json` carries the same list (`flow`, `state`, `path` and the row ids in `rows`).

**Checks.** `import.checks` lists the shipped check ids the row names: any id in the `check` column (`contrast, target-size`, with or without `idiom:`); in the `how` column, hyphenated ids such as `target-size` as whole words, and single-word ids such as `contrast` or `motion` only when backticked or written `idiom:contrast` (plain English would over-match). A size, wording or mirrored rule also adds the check its kind maps to (`component-size`, `copy-lint`, `layout-invariants`, `mirrored-control`). A row with checks is **covered by an existing rule**.

**Inferred checks.** When a row names no check and its rule maps to none, Idiom compares the words of its rule, alone and together with its observation, with each check's id and a short list of keywords. One check that clearly matches (a score of at least 0.5, two shared words, and a clear lead over the next check) is stored in `import.checks` with `checksVia: "inferred"`, and counts like a named one everywhere. Weaker matches are kept as `import.suggestedChecks`, up to three, best first, and are never measured. The match is on words, not meaning, so read an inferred check before you trust its result; naming a check in the table always wins.

**Nothing is dropped silently.** A body row that is not imported is reported with its line, id and reason: `empty row`, too many cells (`8 cells, header has 6; escape | in a cell as \|`; fewer cells count as blank), `blank id`, `blank observation`, `blank rule`, `duplicate id M-03 (first on line 22)` (the first wins), an ambiguous state (`state editor is declared by a, b; pass --flow or write flow/state`), an unknown flow in `flow/state`, or a row with no state whose flow cannot be told on a project with several flows (`ambiguous-flow`, with the candidate flows; pass `--flow`). Skipped rows do not fail the command.

**Re-importing** the same file updates records by row id instead of duplicating them: ids, `recordedAt` and any `--covered` mark are kept, an edited row is rewritten in place with `import.updatedAt`, an unchanged row is left byte-for-byte, a new row gets the next id, and a record whose row is gone is kept and listed. A row is re-placed only when its observation, state cell or `--flow` changed or, for a row on a draft state, when its surface cell changed or its draft file was deleted before the state was added to the flow. A new row joins its surface's existing draft, and a draft no record uses any more is removed. To rename drafts an earlier version named after observations, delete those files and re-import.

```text
Imported misses.md as "misses": 25 rows — 20 created, 0 updated (0 changed), 5 skipped.
Covered by an existing rule: 18 of 20 (2 inferred from the rule text). Need a new state: 6 (drafts in .idiom/proposals/states/).
Proposed states, most rows first:
  studio-lab/ai-drawer            3 rows  .idiom/proposals/states/ai-drawer.json
  studio-lab/template-gallery     2 rows  .idiom/proposals/states/template-gallery.json
  studio-lab/layer-list-row-jump  1 row   .idiom/proposals/states/layer-list-row-jump.json
Skipped:
  line 38   —     blank id
  line 39   M-19  blank rule
  line 40   M-03  duplicate id M-03 (first on line 22)
  line 41   M-20  8 cells, header has 6; escape | in a cell as \|
  line 42   —     empty row
Ignored the table on line 7 (Week | Misses): missing id, observation, rule.
Next: idiom learn --list --import misses; idiom learn --replay misses
Commit .idiom/learned.jsonl and .idiom/proposals/.
```

**Renamed copies.** The name decides which records a file updates, so a copy under a new file name would be a second import, and every replay would count its rows twice. When a name has no records yet and at least half of the file's row ids, and at least 3, already exist under one other import, the import is refused with exit 2 and nothing is written:

```text
import refused: 20 of 20 row ids in misses-copy.md already exist under import "misses"; nothing written
Fix: idiom learn --import misses-copy.md --as misses to update those records, or add --new to import "misses-copy" as a separate catalog
```

`--as <name>` imports under that name, so its records are updated by row id as in any re-import. `--new` imports the file as a separate catalog under its own name. Idiom never merges two imports by itself.

**Duplicates.** When a log already holds more than one record for a row of the import, the import updates the lowest id, leaves the others unchanged, and says so in one line and in `duplicates` (each with `row`, `kept` and the other `ids`) in `--json`. `idiom learn --dedupe <import>` keeps the lowest id per row and removes the others, with their own draft state files in `.idiom/proposals/states/`, and prints each one it removed, including any `--covered` mark that went with it. `--dry-run` lists them and writes nothing. It works within one import name only.

**`--list --import <name|file>`** lists only that import's records, with `import <name>#<row>`, `surface <surface>` when the row has one, and `checks <ids>` on each line, and ends with `Import misses: 20 records, 3 covered, 17 open, 6 need a new state.` An imported record is covered, as in the table above, by a finding whose category is one of its checks on the same flow and state **after the record was logged**.

**`--replay <name|file>`** answers a different question: how many of the import's misses do the latest checks catch, whenever they were logged? For each record it reads the newest **reviewable** stored run that captured its flow state: a complete run with `findings.json` or a digest record. Capture-only runs and run directories that no longer exist are skipped, so the search moves on to an older reviewed run. A record is **caught** when that run has a finding on that state from one of its checks, **missed** when it has none, and **unmeasured** when it cannot be measured at all. It captures nothing and changes no project file. It records a counts-only summary of the result (the import's name, run date, Idiom version, rows total, rows whose state is captured, caught, missed and needing a capability) in `.idiom/cache/reports/replay.json` (gitignored), newest per import. With [reports to the maintainers](architecture.md#reports-to-the-maintainers) on, those counts and dates go in the next report: never the import's name, row text, selectors, URLs or screenshots.

```text
Replay "misses": caught 2, missed 7, unmeasured 11 of 20. Catch rate 22% of 9 measured.
Named checks: caught 2, missed 7, unmeasured 7 of 16. Inferred from rule text: caught 0, missed 0, unmeasured 2 of 2.
Unmeasured, by next step:
  capture-run    3  capture the flow: idiom check studio-lab; rows M-03, M-07, M-16
  declare-state  6  add the state to its flow (drafts in .idiom/proposals/states/): studio-lab/layer-list-row-jump, studio-lab/template-gallery, studio-lab/ai-drawer; rows M-05, M-08, M-09, …
  name-check     2  put a check id in the table's check column and re-import; rows M-11, M-14
  missed      learned-1   M-01  studio-lab/editor                           no contrast finding in run 2026-11-15T12-00-00-000Z
  unmeasured  learned-3   M-03  studio-lab/publish-dialog                   no reviewed run captured this state
  caught      learned-4   M-04  studio-lab/settings                         target-size (run 2026-11-14T12-00-00-000Z)
  unmeasured  learned-5   M-05  studio-lab/layer-list-row-jump              state proposed but not added (.idiom/proposals/states/layer-list-row-jump.json)
  unmeasured  learned-11  M-11  studio-lab/settings                         no check named; candidates: contrast
  …
Read runs: studio-lab 2026-11-15T12-00-00-000Z, 2026-11-14T12-00-00-000Z
Newest reviewed run: studio-lab 2026-11-15T12-00-00-000Z
To replay against the current checks, run idiom check <flow> (or idiom review <flow> --from <run> --deterministic-only) first.
Adding the missing states would make 6 rows measurable; 0 rows need a capability Idiom lacks.
```

Each unmeasured record has exactly one `next` step, what would make it measurable, taken in this order:

| `next` | When | What to do |
| --- | --- | --- |
| `name-check` | the row has no check, but its rule text resembles some (`suggestedChecks`) | put the right check id in the table's `check id` column and re-import |
| `capability-missing` | the row has no check, and its rule text matches none | nothing to configure: Idiom has no check for it, or the rule's words are too far from any check's; if you know the check, name it |
| `declare-state` | the row has a check, but its state is not in any flow | add the state to its flow; the import drafted one in `.idiom/proposals/states/` when it proposed the state |
| `capture-run` | the state is declared, but no reviewed run captured it | run `idiom check <flow>` |

The output groups rows by `next`, with the count and up to three example rows, and shows the totals for named and inferred checks apart. The last line says how many rows the missing states would make measurable (once captured) and how many need a capability Idiom lacks: that second number is the list of what to build. A record imported by a version that did not infer checks is listed as `name-check` with its candidates and is not measured until you re-import. The catch rate is over measured rows (caught plus missed) only, with n. When every record is unmeasured, the headline says `nothing measured`, and replay exits 1 with the counts by reason on stderr.

Replay reports stored evidence, so it is only as current as the runs it names: run `idiom check <flow>` (or re-review a stored capture with `idiom review <flow> --from <run> --deterministic-only`) after upgrading Idiom before quoting the catch rate. `--json` prints the import result (including `proposals`, `duplicates`, `inferred`, the number of rows with an inferred check, and `checksVia` and `suggestedChecks` on `records[]`) or the replay (`name`, `total`, `caught`, `missed`, `unmeasured`, `measured`, `catchRate` (null when nothing is measured), `unmeasuredBy` with `no-run`, `proposed`, `undeclared` and `no-check`, `byChecks` (`named` and `inferred`, each with `total`, `caught`, `missed` and `unmeasured`; rows without a check are in neither), `unmeasuredByNext`, `measurableByAddingStates` (the `declare-state` count), `needCapability` (the `capability-missing` count), `runs` (flow → the runs read), `newestRuns` (flow → its newest reviewed run, or null), and `records[]` with `status` (`caught`, `missed` or `unmeasured`), `reason` and `next` (unmeasured only), `suggestedChecks` (`name-check` only), `checksVia` (`named` or `inferred`, on records with a check), `detail`, `runId` and `check`). With `--json`, the payload is printed before the exit 1.

Choose exactly one learn mode: an observation, `--list`, `--covered`, `--fixture`, `--harvest`, `--feedback <file|dir>`, `--confirm`, `--import <file.md>`, `--replay <import>`, `--dedupe <import>`, `--undo <id>`, `--corrections`, `--accept-correction <id>` or `--decline-correction <id>`.
`--by` requires `--covered`, `--out` requires `--fixture`, `--since` requires `--harvest`, `--dry-run` requires `--harvest`, `--feedback`, `--dedupe` or `--undo`, `--as` and `--new` require `--import <file.md>`, `--batch` requires `--corrections`, `--reason` applies only to a correction answer, and `--json` requires `--list`, `--harvest`, `--import`, `--replay`, a corrections mode or an observation.
`--state`, `--screenshot`, `--selector`, `--ruling`, `--wording` and `--from-brief` apply only to an observation, not with `--list`, `--import`, `--replay`, `--feedback`, `--dedupe` or `--undo`.

## approve

`idiom approve` locks a control's look once a person has approved it. Later runs that change it report a major `approved-look` finding, until someone re-approves it or links a design for that state.

```sh
idiom approve settings layout "Two rows"     # by accessible name
idiom approve settings layout "#layout-two"  # or by a CSS selector
idiom approve settings layout --all          # every control in the state
idiom approve settings layout "Two rows" --reason "Approved in Tuesday's review"
idiom approve --list [flow]
idiom approve --remove settings layout "Two rows"
idiom approve --remove settings layout --all
```

The target is a CSS selector that matches exactly one element, or else the accessible name of exactly one interactive or role-bearing element (`a[href]`, `button`, `input`, `select`, `textarea`, `summary`, `label`, `[role]` or `[tabindex]`), compared without case. Approve captures that one state at every viewport and colour scheme the flow declares. For each it records a crop of the control and a fingerprint of its look:

- the order and kind of its parts (text, image, icon, nested control, frame);
- each text part's font family, weight and size, and, when the text element draws its own border, fill, radius or padding (a label turned into a pill or card), that frame;
- where each part sits inside the control, and the gap between parts;
- the control's own size, padding, corner radius, border and fill.

Nothing is written if a capture fails, a crop cannot be cut, or the target matches no element or several. The error lists the candidate selectors so you can pass one of them instead. Crops are staged and committed together with the fingerprints, so a re-approve that fails part-way leaves the previous approval exactly as it was.

Approvals live in `.idiom/approved/<flow>.json`, with crops under `.idiom/approved/<flow>/`. Commit both. They are read from the checkout under review, the same as decisions.

- **Re-approve** by running `idiom approve` again with the same target. The new look replaces the old one, and crops that no longer belong to it are deleted. An `approved-look` finding names the exact re-approve command and the `idiom_approve` tool call.
- **`--reason <text>`** records the person's words approving the look, verbatim, with the approval (with `--all`, on every control it approves). It needs at least 12 characters once trimmed and is checked before anything is captured. `--list` shows it. A re-approve without `--reason` drops the earlier reason, because a reason belongs to the approval that wrote it. `--list` and `--remove` take none.
- **Agents** approve, list and remove through the MCP tools [`idiom_approve` and `idiom_approved`](mcp.md#tools-and-inputs), with the same rules and JSON. There `reason` is required to approve, so an agent records only what a person signed off.
- **A deliberate redesign** can link a design instead. When the state declares `design` (`idiom design add <state> <source>`), or a design asset pinned to the build asserts that state, `approved-look` skips the state and the design comparison judges it.
- **`--all`** approves every control in the state at once, for when a whole screen has been signed off. It takes the flow and state, not a target, and uses the same one capture per viewport and scheme. It approves every visible interactive or role-bearing control (the elements listed above), up to 200, except container roles (`toolbar`, `dialog`, `group`, `list`, `grid`, `navigation`, `main`, `form`, `tablist`, `menu` and the like, whose controls are approved instead) and elements that are only `tabindex="-1"`. Each control is approved under a target that resolves back to exactly it: a stable selector, else its accessible name, else its structural path. Repeated items (list rows, tiles, cards: at least 3 that share a stable class, else a test id, else an explicit role, with the same state attributes such as `aria-selected` and the same style) are approved once, through the first copy, as a group. Form fields (`input`, `select`, `textarea`, `label`, and roles such as `textbox` and `combobox`) and siblings with no shared signature, such as unclassed toolbar buttons, are approved one by one, so their size, text and place are locked as a single approve would lock them. Groups are formed per viewport and scheme: a grid that matches at desktop but leads with a featured tile on mobile is a group at desktop and approved tile by tile on mobile. Every later check compares each copy's style (radius, border, fill, padding, and each label's font and frame) with that approved look, so a restyle of any one tile is reported. Every copy is compared up to 200 per group; above that, 200 copies are sampled evenly across the whole group and coverage says so. A group whose copies already differ in style is approved copy by copy instead. A control that cannot be targeted uniquely, that lies outside the captured page, or that comes past the cap is skipped and listed with the reason. Re-running `--all` measures every earlier `--all` approval in the same capture and removes one only when its control is found at no captured viewport or scheme; those are removed with their crops and listed as no longer in the state. One the run skipped (its crop failed, its target is now ambiguous, it came past a cap, or it was not measured) keeps its approval and is listed as `kept: not re-approved (<reason>)`. One whose element is now a copy in a group the run approved is listed as `now part of group <selector>` and compared through the group from then on. One the run approved under a new target is listed with that target. Approvals made one at a time are kept, and stay single when `--all` re-approves them. Nothing is written if a capture fails; a control whose crop cannot be cut is skipped. It prints the count and one line per approval, `group of N` for groups, then the removed, kept, now-grouped and re-targeted earlier approvals, then the skips.
- **Re-approving a group's representative** with a single `idiom approve` keeps its group at each viewport and scheme where it had one, and says so (`kept its group of N copies (<selector>)`); its copies are then compared with the new look.
- **Approved controls past 200 in one state** are not measured; `approved-look` coverage says `N approved control(s) not measured (cap 200)` rather than reporting them missing.
- **`--list`** prints every approval, or only one flow's.
- **`--remove`** deletes an approval and its crops. It fails when no such approval exists. `--remove <flow> <state> --all` deletes every approval in the state, and fails when there are none.

`--json` prints the result for all three forms: the approval (`file`, `flow`, `state`, `target`, `match` of `selector` or `name`, `selector`, `looks` with `viewport`, `colorScheme` and the store-relative `crop`, `replaced`, `group: { selector, copies }` when it kept a group, and `reason` when one was recorded); `{ approvals: [...] }` for `--list` (each with `reason` when recorded); and `{ removed, file }` for `--remove`. `--all` prints `{ file, flow, state, approvals, skipped, removed, kept, grouped, retargeted, replaced, truncated, reason? }`: each approval as above plus `group: { selector, copies }` for a repeated group (the largest, when it differs by viewport), each skip `{ selector, name, reason }`, each earlier `--all` approval whose control is gone in `removed` as `{ target, selector }`, each one kept in `kept` as `{ target, selector, reason }`, each one now covered by a group in `grouped` as `{ target, selector, group: { selector, target } }` (the group's selector and its representative's target), each one approved under a new target in `retargeted` as `{ target, selector, approvedAs }`, `replaced` the number of earlier approvals replaced, and `truncated` when the page had more than 600 candidate controls. `--remove --all` prints `{ removed, file }` with `removed` the count.

Every later `capture`, `check` and `check --gate` measures the approved controls in the states it captures. The gate trims a state holding an approved control whose source files changed after every state without one. See [`approved-look`](rules.md#approved-look) for what counts as a change and `checks.approvedLook` for the tolerances.

## compare

`idiom compare` pairs two stored captures of a flow by state, viewport, scheme and combination, and writes a labeled before | after composite for every tuple whose pixels changed. Unchanged tuples are listed, not rendered:

```sh
idiom compare studio-lab --from <after-run> --against <before-run> --out .ab/idiom-compare
```

`before-after.md` lists changed, unchanged and not-comparable tuples, then the deterministic findings that are new in `--from` and fixed since `--against`. Its `attachments.json` uses the same contract as `idiom verify` output (`idiom-before-after-NNN` composites, the `idiom-verify-report` report), so the `idiom-verify` delivery steps attach it to an Autobuild PR unchanged; see `templates/autobuild.idiom.toml`. Compare is evidence, not a gate: it exits 0. Without `--out` it writes `.idiom/reports/compare-<timestamp>`; an existing `--out` is replaced only if compare owns it.

## review

Capture and fully review a flow in one command, replay an immutable stored run, or keep the review completely offline:

```sh
claude auth login
claude auth status
idiom review booking
idiom review booking --from <runId>
idiom review booking --deterministic-only
idiom review booking --deterministic-only --from <runId>
idiom review booking --deterministic-only --latest
```

New projects default to the subscription-backed `claude-code` provider, so full review needs an installed and authenticated Claude Code CLI but no API key. Idiom launches an isolated non-interactive session with only the `Read` tool, passes screenshots and image references as absolute readable paths, and sends all other critique context over stdin. The configured model identifier is passed to Claude Code. Idiom removes every `ANTHROPIC_*` variable, the third-party provider-selection flags (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, `CLAUDE_CODE_USE_MANTLE`, `CLAUDE_CODE_USE_ANTHROPIC_AWS`), `CLAUDE_CODE_SKIP_*_AUTH` and `AWS_BEARER_TOKEN_BEDROCK` from this child, so an inherited key, token, base URL, header or provider switch cannot move critique off subscription authentication. Everything else passes through unchanged, including `PATH`, keychain access, `CLAUDE_CODE_OAUTH_TOKEN` and proxy settings. Your Claude Code settings files are not changed, so an `env` block or `apiKeyHelper` there still applies. The `anthropic` provider still reads `ANTHROPIC_API_KEY`. Each session sees at most 20 images, 20 MB of image files and 60,000 characters of DOM excerpts; a larger capture is split by state across several sessions, and anything that cannot fit any session is left out rather than silently dropped by the model's context.

The direct Messages API remains an explicit fallback for existing projects and machines that cannot authenticate Claude Code. Select it in `.idiom/project.json` and provide the key in the process environment:

```json
{
  "model": {
    "provider": "anthropic",
    "model": "claude-sonnet-5-6",
    "maxFindings": 5
  }
}
```

```sh
ANTHROPIC_API_KEY=<credential> idiom review booking
```

To review with Codex instead, install and authenticate the Codex CLI (`codex login`) and select `codex`. Idiom runs `codex exec` read-only and ephemeral in the project directory, attaches every screenshot and image reference to the request, and reads the structured result from a temporary file. It needs no Anthropic credential and removes `ANTHROPIC_API_KEY` from the child. The critique context, allowances, validation and one repair round are the same as Claude Code's.

Any provider can name a fallback, with its own model id, used only when the primary fails:

```json
{
  "model": {
    "provider": "codex",
    "model": "<codex model id>",
    "maxFindings": 5,
    "fallback": { "provider": "claude-code", "model": "claude-sonnet-5-6" }
  }
}
```

The fallback must be a different provider. After the first primary failure the rest of that run uses the fallback. The report stays full but says which provider completed it and why the primary failed, and the CLI prints a `Warning:` line. If both fail, the review degrades as usual and the reason names both.

Review writes `findings.json`, `unruled-decisions.json`, `report.md`, and `report.html` beside the capture. Both report formats begin with the declared flow coverage: selected states, viewport dimensions, color schemes, successfully captured tuples, commit identity, project axes narrowed out by the flow, and any failed or unavailable tuple. When surfaces are declared, the same block always names judged, governed-but-not-judged, and ungoverned groups, including an explicit `none`. The self-contained HTML groups findings by state and embeds every displayed screenshot; it makes no network requests and supports light and dark system themes. It always runs ten local checks for overflow/clipping, narrow-viewport breakage, contrast, accessible labels, target size, headings, design-token drift, console errors, missing states, and spacing-rhythm outliers, plus the thirty-two craft checks described under [Checks](configuration.md#checks). Spacing rhythm is inferred only from a strong prevailing clearance among comparable interactive placements in the current run, so uniformly tight products are not judged against a built-in spacing scale. Captures with legacy observations show that check as `not evaluated` instead of guessing. Both providers receive the same product/design context, prior decisions, rules and rulings, every eligible deterministic finding, managed reference and anti-reference images with their notes/provenance, legacy loose references, captured screenshots, and bounded allowances. Both polarities are equally binding. Both providers return strict findings plus best-effort decision observations. Findings retain their existing local screenshot/state/viewport, exact known-reference-label, and no-rating validation. A `reference-mismatch` finding must cite at least one specific reference or anti-reference label; that citation is persisted and printed in the report. The direct provider retains its base64 Messages transport and requires an image-capable Messages model.

Unruled decisions are a separate review product, never findings. Idiom groups
observations by normalized choice, requires recurrence across at least two
distinct states, lists every recurring state/viewport/scheme coordinate,
suppresses choices already resolved in `DESIGN.md`, and publishes at most three
`ruling-N` records per run. This fixed cap never consumes `model.maxFindings`.
Each candidate must carry an exact design-law excerpt or a cited screenshot of
the same choice on the current governed flow; unsupported observations are
dropped and disclosed without degrading valid findings. When no precedent
exists, the question is published with no candidate rather than invented
guidance. Deterministic-only and degraded reports say the analysis was
unavailable instead of implying that the law is complete.

At most five material findings are published across both layers. After both layers complete, eligible findings are deduplicated and ranked by severity, confidence descending, then canonical fingerprint; deterministic confidence is `1.0`, so deterministic findings naturally win equal-severity confidence comparisons. Reports visibly label each material finding's layer and list every eligible finding below the cap cutoff in a separate evaluated-but-not-selected section. Model findings have per-finding confidence below `1.0` and cite real captured screenshots plus the guidance they violate. Standing rule-scope rejections from `.idiom/decisions.jsonl` and suppressions from `.idiom/rules.json` filter matching deterministic and model findings before selection and remain visible, with their provenance and reason, in every report's suppressed-findings appendix. Rules-file severity overrides apply before ranking and are annotated as `original -> effective` in the report.

A report is labeled full only when the selected model provider completes successfully. `--deterministic-only` is labeled as an intentional model skip. A full review invokes the provider even when deterministic candidates already meet or exceed the material cap; cap saturation is never itself a degradation. A missing or unauthenticated `claude`, a Claude Code session that does not finish within its 10-minute bound, an unsupported model or CLI version, malformed output, a token-limit truncated response, provider/network failure, or missing API key on the explicit `anthropic` path produces a visible degradation warning and a non-full report. When Claude Code cannot run and no API key is available, the warning names both prerequisites and still exits 0 with ranked deterministic findings. When Claude Code runs and is signed in but the session itself fails (for example it hits its turn limit or gets an API error), the warning says "Claude Code ran but the critique session failed" with the CLI's own diagnostic, not a sign-in hint. A present key is never used as an automatic fallback; the warning explains how to select `model.provider: "anthropic"` explicitly or configure `model.fallback`. A configured `model.fallback` is used visibly, never silently. A missing or unauthenticated `codex` degrades the same way, with a `codex login` hint. Partial model batches are never published. When the Claude Code critique was split across sessions or left evidence out, the report stays full and says so in one line under the model layer, naming each omitted screenshot, crop, design image, reference or DOM excerpt and why; if every screenshot would be left out, the provider fails and the review degrades with the limit named. The model is shown at most 50 deterministic findings (or 20,000 characters of them) per prompt, the rest summarized by category and severity; when that bound applies, the report says so in one line under the model layer. `--deterministic-only` does not construct a provider or read provider-only screenshot/context inputs and makes zero external calls. A corrupt decision log remains an actionable project-data error because silently forgetting human policy would be unsafe.

`--from` validates the stored flow and commit coherence and does not compare with current `HEAD`, launch a browser, start a server, or run Git. In full mode it may call the configured model; combine it with `--deterministic-only` for an offline replay. When `design.tokensFile` is absent, token drift is reported as skipped; when declared, the project-relative stylesheet is parsed and its custom-property values are normalized in Chromium. Review never produces an aggregate design rating.

Findings use short names such as `finding-12`. `.idiom/finding-names.json` owns the monotonically increasing allocation plus every historical fingerprint and legacy `IDM-...` alias for each lineage. Review reserves names for material, deferred, and suppressed findings before publishing its artifacts, so a hidden or deferred name is never recycled. When Git tracks the registry, `check` leaves it alone and keeps the names it mints in the gitignored `.idiom/reports/finding-names.json`, read alongside it; the next command that records something (`decide`, `tickets`, `learn`) writes them to the registry. Linked worktrees union the local and primary registries, and the current checkout's names win. Compatible primary entries merge. A primary entry that gives one of this checkout's names to a different finding, or names one of its findings differently, is skipped for the run, along with any primary decision, report or ticket record that relies on it. The run completes and prints one line on stderr (and `findingNameWarning` in `--json`):

```
Warning: finding-name registry diverges from the primary checkout: skipped 3 conflicting entries from <primary>/.idiom/finding-names.json; this checkout's names win (pass --isolated-registry to ignore the primary's names)
```

Skipped entries are never written to this checkout's registry, so repeated runs keep the same names and print the same line. New names continue after the highest number either registry has spent, or any [run kept from a build worktree](#where-gate-runs-are-kept) used, and a finding a kept run already named keeps that name. A kept-run record that conflicts with this checkout's names (two builds overlapping in time minted the same number) is skipped without the divergence warning; that run then opens read-only (`idiom report <runId>`) and `--review` refuses it with `run <runId> uses finding names this checkout gives to other findings, so it cannot be decided here; open it read-only with idiom report <runId>`. Once a kept run's names are folded in, the next mutating command persists them to `.idiom/finding-names.json`. The renames themselves are kept in `.idiom/finding-renames.jsonl` ([where gate runs are kept](#where-gate-runs-are-kept)), which every checkout reads, isolated or not. For a throwaway worktree, `check`, `review` and `baseline record|accept` accept `--isolated-registry`, and the project key [`findingNames.isolatedRegistry`](configuration.md#finding-names) does the same for every command: the primary's registry, decisions, reports and tickets are not consulted for names. A registry that cannot be read or parsed (in either checkout), or a conflict within this checkout's own evidence, still refuses the run in preflight with `finding-name registry refused: …`. Existing projects need no rewrite: when the registry is missing, Idiom deterministically reconstructs it from decisions first, then retained reports and embedded ticket findings, and the next mutating `review`, `decide`, or `tickets` command persists it. `idiom context` performs the same projection read-only.

Fingerprint inputs are canonicalized deterministically: Unicode and whitespace are normalized, CSS combinator spacing is standardized, stable classes in each compound selector are sorted, and generated/hashed classes are discarded when a tag, ID, attribute, or stable class still anchors the compound. A generated-only compound retains its original token rather than collapsing unrelated elements to one empty identity. Legacy hashes and IDs remain lookup aliases, so existing decisions, reports, and tickets stay readable and effective. Re-observing the same problem reuses its registry name and adds an occurrence to that lineage rather than creating a new identity. Ticket IDs, run IDs, capture directory names, fingerprints, ranking, and finding caps are unchanged.

### Review a generated page

`idiom review --page <url>` reviews one rendered page, such as an AI-generated landing page, without a flow. It captures the page at desktop and mobile in light mode and runs every deterministic check: one H1 and heading order (`heading-structure`), contrast, and the craft checks above, plus `page-content`, which looks for placeholder or lorem ipsum copy, a hero or final section with no call to action styled as a button, and images with no alt text.

```sh
idiom review --page https://localhost:3000/ --brief brief.md --direction direction.md \
  --focus hierarchy primary-action --frame refs/editorial.png "Calm, editorial, one accent colour"
```

With `--brief`, every statistic on the page (percentages, multipliers, prices, `12,000+ teams`, `4.9/5`) has to appear in the brief, or `page-content` reports it as `idiom:unsupported-claim`. Footers and years are ignored. The model critique (`--model`, `--provider` (`claude-code`, `anthropic` or `codex`), or the project's `model` inside an Idiom project, including its `fallback`; an explicit `--provider` or `--model` skips the fallback) reads the brief and direction as numbered lines. It reports sections that drift from the direction (`direction-drift`), offer changes (`offer-change`) and claims the brief does not contain (`unsupported-claim`). Each finding names the page section (`s1`, `s2`, …), cites the brief or direction line it relies on, and gives a concrete fix. Citations are checked against the file: a line that does not exist, or an excerpt that is not on it, is rejected. Only the brief is the source of truth; claims are never fact-checked against the web.

`--focus` takes `hierarchy`, `primary-action` (one primary action per view), `naming`, `radii-heights` and `jargon`; findings in a requested area rank first within their severity. `--frame` adds reference frames as image files, text files or literal text. `--max-findings` (default 10) caps the material findings, `--out` sets the output directory (default `idiom-page-reviews/<timestamp>`), and `--deterministic-only` skips the model. Without a model, the report says the critique degraded and keeps the deterministic findings.

Inside an Idiom project, page review uses the project's checks, model and references. To tune `page-content`, or to turn it on for flow captures too, add `checks.page`:

```json
{"checks":{"page":{"ctaSelectors":[".cta"],"placeholderPatterns":["Acme Placeholder"],"claimsAllow":["24/7"]}}}
```

`ctaSelectors` replace the button-style heuristic, and are resolved at capture like the other selector checks, so recapture after changing them. `placeholderPatterns` are extra regular expressions, and `claimsAllow` lists figures that need no brief. Without `checks.page`, flows report `page-content` as skipped.

### Review patterns against their intent

Rules can pass on a pattern that still looks wrong: a section heading touching the cards it introduces, or placeholder logos that read as broken thumbnails. Declare a web flow's patterns or templates under `content`, each with the intent it should meet, and the model reviews each one on its own for spacing, hierarchy and coherence problems:

```json
{
  "content": {
    "patterns": [
      {
        "id": "carousel-cards",
        "path": "/patterns/carousel-cards",
        "intent": "A section heading introduces a row of equal cards; the heading sits clearly apart from the cards.",
        "reference": "carousel-cards"
      },
      { "id": "logo-bar", "state": "logo-bar", "intent": "A marquee of customer logos that reads as social proof." }
    ]
  }
}
```

- `id` is a lowercase slug, unique in the flow.
- Give exactly one of `path` or `state`. A `path` pattern is captured as a generated state named `pattern-<id>` with the flow's viewports and color schemes. A `state` pattern reuses a state the flow declares.
- `intent` says what the pattern is meant to look like and do.
- `reference` (optional) names a managed reference (`idiom reference add`) or a project file: an image, or a text file used as written guidance. Without it, a managed reference named exactly like the pattern id is paired automatically. A named reference that cannot be found fails that pattern only.

Each request carries that pattern's screenshots, DOM, measured geometry, the sections detected on the page (as in page review) and its reference. Each finding names a section, an `aspect` (`spacing`, `hierarchy` or `coherence`) and a concrete fix, and gets a crop of the cited section.

The results are advisory. They are written to `advisory.json` in the run directory and shown in a separate "Advisory design review (does not gate)" section of `report.md` and the HTML report. They never appear in `findings.json`, groups, tickets or `--fail-on`, and they cannot be decided with `idiom decide`. A pattern whose request fails is marked failed and the others are kept; a pattern whose state was not captured in the run is marked skipped.

`idiom review <flow>` runs the advisory pass whenever the flow declares `content` and the model layer runs, so `--deterministic-only` skips it. `idiom check <flow> --advisory` runs it beside the deterministic checks and prints the advisory entries before the `Full report:` line; check's exit code and `blocking` count ignore them. Without `--advisory`, check makes no model calls. Each pattern costs one model request per run; `--states` narrows a fresh capture to the patterns you are working on.

## report

Temporal finding cards display their contact sheets before static evidence. The sheet labels requested offsets and original sampled times, marks unavailable/unsettled cells, and uses red outlines at the subject's recorded position. Missing legacy filmstrip evidence has no synthetic replacement.

Open a report in the default browser by run ID, or omit the ID to select the newest `report.html` by modification time (with a stable run-name tie-break):

```sh
idiom report
idiom report <runId>
idiom report --json
idiom report --list          # stored reports, including runs kept from build worktrees
```

After the `Opened report` line, `report` prints the [trend across runs](#check) of every flow with at least two checked runs, sorted by flow id. `--json` prints `{ runId, reportPath, trend, humanFound? }` instead, where `trend` lists every flow with at least one checked run in the same form as `check --json` (experimental). The report still opens.

`--list` prints one line per stored report, newest first: `<runId>  <flow>  this checkout` for the project's own runs and `<runId>  <flow>  build <branch> @ <commit>` for runs [kept from build worktrees](#where-gate-runs-are-kept), then `Open one with: idiom report --review <runId>` (or `No stored reports`). With `--json` it prints `{ runs: [{ runId, flow?, completedAt?, reportPath, build?: { branch?, commit, worktree, keptAt } }] }`. It takes no run id and is refused with `--review`, `--show`, `--on`, `--off` or `--status`.

Before choosing the report, `report` (and `report --review`) finishes any Playwright live run whose test runner was force-killed, printing `Idiom recovered run <runId>, …` (on stderr with `--json`). Its report is then the newest, so a plain `idiom report` opens it.

### Reports to the maintainers

```sh
idiom report --show   # print the next report to the Idiom maintainers, exactly as it would be sent
idiom report --on     # turn reports to the maintainers on for this project
idiom report --off    # turn them off and clear the local queue
idiom report --status # are reports going out, and why not
```

`--show` builds the next report with the same code that sends it, prints it as JSON on stdout, and sends nothing. While reports are off it prints what the project's data would produce, with no runs and the placeholder id `00000000-0000-4000-8000-000000000000`, and says on stderr why nothing is sent. Once `idiom learn --replay` has run, the report includes `replay`, the newest replay counts per import, whether reports are on or off. `--on` writes `"report": true` (and a random `reportId` the first time) to `.idiom/project.json`; `--off` writes `"report": false`, keeps the id and deletes queued reports. The four flags (`--show`, `--on`, `--off`, `--status`) are mutually exclusive and take no run id; only `--status` takes `--json`. See [Reports to the maintainers](architecture.md#reports-to-the-maintainers).

`--status` says whether reports are going out and why not, from local files only (no network): consent (`on`, `off` or `not asked`), whether `IDIOM_NO_REPORT` blocks sending here, the queue directory with the number of queued reports and the oldest, the last send, the last attempt, the last failure with its reason, and when the next send is due (`due now`, a time, or `not scheduled` when reports are off or blocked). While another command is sending it adds `A send is in progress.` A failure's reason is one of a fixed set, never a URL or message: `refused <status>` (the endpoint answered with an error status), `timeout` (the 2-second send deadline passed), `network` (the request failed), `invalid` (the report could not be built) and `aborted at exit` (the command ended while a send was in flight; its reports stay queued and go with a later send). `--json` prints `{ consent, blockedByEnv, queueDirectory, queued, oldestQueuedAt?, lastSentAt?, lastAttemptAt?, lastFailure?: { at, reason }, sendingNow, nextSendDue }`, where `consent` is `on`, `off` or `unasked` and `nextSendDue` is `"now"`, an ISO time or `null` (experimental).

Discovery and named lookup are limited to direct children of `.idiom/reports/`; a run id not found there is looked up among runs kept from build worktrees, which the newest-report default never picks. The stored `report.html` is offline and read-only: screenshots are data-embedded, evidence links stay local, and it has no finding or ruling controls. To decide findings from the report, serve it with [`--review`](#decide-findings-in-the-report). Choose **Print or save as PDF** to open the browser's native print dialog. The printed form hides controls but keeps findings, unruled questions, unclipped text evidence, and labeled static before/after pairs; tall full-page images are scaled to the paper box instead of clipped. Continue to record finding decisions through `idiom decide` and design rulings through `idiom ruling`.

### Decide findings in the report

```sh
idiom report --review          # the newest report
idiom report --review <runId>
```

`--review` serves the run's report on a local address, opens it in the browser and prints `Reviewing <runId> at http://127.0.0.1:<port>/<token>/`. For a run [kept from a build worktree](#where-gate-runs-are-kept) it adds `Build run from <branch> at <commit> (<worktree>)`, and decisions land in this checkout's `.idiom/decisions.jsonl` as for a local run, recorded against that run's own occurrence (its commit), even when a newer run here has the same finding, so pruning keeps the run you decided on. Each open finding of that run gets **Accept**, **Reject** and **Acknowledge** next to its evidence, so you can work through a run's findings in one sitting instead of typing an `idiom decide` command for each.

- **Accept** and **Reject** need a reason of at least 12 characters; **Acknowledge** needs a reference (a ticket id or URL, one line). The page checks this before it sends anything, and the server checks it again. (From the terminal, an instance reject can go without a reason; the page always asks for one.)
- Each click records exactly what the matching `idiom decide` command records: `--accept --reason`, `--reject --reason`, `--ack <reference>`, `--unack`. That includes the actor: a session started by a person records the person, and one started by an agent records the agent, as `idiom decide` would from the same shell.
- A decided finding shows its decision, who made it and when. An acknowledgement has **Undo**, which writes what `--unack` writes. Accept and reject have no Undo, because the decision log is append-only; instead a decided finding offers **Change to reject** or **Change to accept**, with a new reason. A rule-scope reject is shown but changed only with `idiom decide`.
- A repeated group offers **Accept all** and **Reject all**, the same as `idiom decide --group <id>`: one decision per member, including members past the review cap that have no card of their own. Once every member has the same decision, the group shows it and offers **Change all to accept** or **Change all to reject** instead.
- What the page shows comes from `.idiom/decisions.jsonl`, so a reload shows the current state, including decisions made in a terminal meanwhile.

The bar at the top of the page reads `Review mode: N of M decided.` and stays in view as you scroll. You can also work through a run from the keyboard. One finding is in focus at a time, outlined, with its heading and evidence scrolled to the top; the first undecided one is in focus when the page opens.

| Key | Does |
| --- | --- |
| `j` or Down arrow | Next finding |
| `k` or Up arrow | Previous finding |
| `n` | Next undecided finding |
| `a`, `r`, `x` | Accept, Reject or Acknowledge the finding in focus, with the reason or reference field ready to type in (on a decided finding, `a` and `r` change it) |
| Enter | Record what you typed |
| Shift+Enter | Add a line to a reason |
| Esc | Cancel |
| `?` | Show or hide the key list (also the **Keyboard shortcuts** button) |

The key list has a **Single-key shortcuts** checkbox. Uncheck it to turn off `j`, `k`, `n`, `a`, `r`, `x` and `?`; the arrow keys, Enter and Esc still work, and every action stays reachable with the mouse and Tab. The review server saves the choice for you, so it holds in every later `idiom report --review` session, even though each one listens on a new port. The page reads it before any key works, so a dictated word never fires a shortcut first. If the setting can't be saved, the toggle still works until the page is closed and the key list says so.

To turn shortcuts off before you ever open the page, run:

```sh
idiom report --shortcuts off    # or on; add --review to save it and start a session
```

The choice is stored per user, not in the project or the browser: `$XDG_CONFIG_HOME/idiom/preferences.json` if `XDG_CONFIG_HOME` is set, `%APPDATA%\idiom\preferences.json` on Windows, otherwise `~/.config/idiom/preferences.json`. You can also write it by hand as `{"review":{"shortcuts":false}}`. `--shortcuts` takes `on` or `off`, prints `Review shortcuts: off (saved to <path>)`, takes a run id only with `--review`, and is refused with `--list`, `--json`, `--show`, `--on` or `--off`.

While a finding's decision form is open, `a`, `r` and `x` return to its field instead of opening another form, so a typed reason is never lost.

After a decision, focus moves to the next undecided finding. A key records exactly what its button records, with the same checks. Shortcuts are off while you type in a field, and every action stays reachable with the mouse and a screen reader. Clicking or tabbing into a finding puts it in focus. Repeated groups are decided with their buttons; Enter and Esc work in their forms too.

Controls appear only on findings in this run's `findings.json` that `idiom decide` can find. Deferred findings, advisory findings, unruled design questions and verify verdicts get none; a report with nothing to decide says so at the top. Rulings, `--scope rule`, `--choose`, `--until`, `--note` and baseline updates stay on the command line.

The page is for you alone. The server listens only on `127.0.0.1` on a random free port, and answers only requests that carry the session's random token in the path and, for decisions, the page's own `Origin`; everything else gets 403. The stored `report.html` is not changed. Press Ctrl-C to stop; the session also stops after 30 minutes without a request. With no terminal (in a script or agent), it prints the URL, opens no browser and keeps serving. `--review` has no JSON output and is refused with `--json`. Commit `.idiom/decisions.jsonl` after a session, as after any decision.

## receipt

```sh
idiom receipt
idiom receipt --out .ab/receipt
idiom receipt --json
```

Writes `receipt.md` and `receipt.html` from the newest recorded verify or gate run. The default directory is `.idiom/receipt/`; `--out <dir>` resolves against the project directory. The Markdown fits a PR comment (under 60 lines). The HTML is one self-contained file with embedded PNGs and no external requests. Nothing is sent or hosted. `--json` returns `{ kind, outcome, createdAt, markdownPath, htmlPath }` with the interface version.

The receipt lists covered states and tuples, viewports, colour schemes, rules run, fixed and still-open findings (including pre-existing open work), and, for gates, counts of decisions actually honoured. Pre-existing findings remain labelled as such and do not change the gate’s exit rules. Before/after thumbnails show up to six fixed findings, with an explicit overview label when geometry is unavailable. Markdown lists fixes as text and points to `receipt.html` for images.

An incomplete capture is **Deferred**; an unjudged change is **Not judged**; gated pending questions can require a **Decision needed** outcome. A gate continued with `--deferred warn` can exit zero while its receipt still reports incomplete or unjudged evidence. The reason remains visible in both files. `--fail-on never` does not require pending decisions to be answered. Verify without embedded findings reports **No findings**, without starting a browser just for a receipt.

Records start with the next verify or gate run after updating. Historical baseline images cannot be recreated retroactively: new captures retain small local crops, and an existing immutable historical run may supply a legacy crop only when its source and finding identity match. Missing or corrupt historical evidence is disclosed as unavailable; fixes remain listed as text. Pairs beyond the six-pair limit are counted. An optional baseline tuple `receiptEvidence` reference points to a disposable Git-local cache, not a hosted image. Already-written receipts own their images and survive deletion of original runs or the cache. The newest 20 receipt records are retained locally. Run verify or gate first if no receipt record exists.

## coverage

```sh
idiom coverage                       # routes from Next.js app/ and pages/ directories
idiom coverage --crawl http://localhost:3000/   # or same-origin links on a running page
idiom coverage --states              # which states each flow's latest capture observed, and the surfaces none opens
```

Coverage lists every route against the flows that capture it, so an uncaptured dashboard is a visible gap rather than silent approval, and prints the `routes` line that would capture the plain ones. Dynamic routes show the concrete paths flows used, e.g. `/p/[id] (e.g. /p/abc123)`.

Exclusions are configured with [`coverage.exclude`](configuration.md#coverage).

Both modes also list, per flow, the disclosures (`<details>`, `aria-haspopup` and `aria-expanded` controls) on the newest capture's surfaces that no state showed open and the probe never opened, with the reason: not reached, skipped, timed out, or no probe at that state. Up to ten are named, then a count; `--json` carries all of them as `disclosures`. A capture from before the disclosure inventory reports it unavailable. The same list appears in each flow review report's coverage section. See [the probe](configuration.md#probe).

Both modes also list, per flow, the lists, tables, grids, feeds, configured regions and editors (a group whose only content is an Add, New or Create control) that held no items in any captured state of the newest capture, so you know which to seed with data before the checks can judge them filled. Up to ten are named with the states they were empty in, then a count; `--json` carries all of them as `emptyContainers`. A capture from before the container inventory reports it unavailable. The report's coverage section shows the same list under Empty containers.

`--states` reports state coverage instead of routes. For each flow it reads the newest stored capture under `.idiom/reports` (passing or not, from any commit) and, for every state, marks each dimension observed, missing or not applicable:

- **viewports**: every project viewport and every viewport the flow names;
- **color schemes**: light and dark;
- **reduced motion**: on and off (one capture records one mode, so one is always missing until you capture the other);
- **network**: fast (the ordinary capture), the slow-network held replay and the failure replay;
- **interaction**: the probe reached the state's controls, and the focus sweep (which runs inside the probe pass) ran;
- **data** (per flow): `empty`, `one`, `many` and `error`, when any state declares [`data`](configuration.md#declare-data-states).

A dimension is observed only by a successful tuple (no capture failure, no expectation mismatch). Each missing dimension names the exact change that covers it, for example `add "mobile" to "viewports" in flow checkout`, `capture once with "capture": { "reducedMotion": false } in project.json` or `add a state with "data": "empty" to flow checkout, seeded by a "setup" command`. A dimension that cannot apply is **not applicable** and never enters the percentage: replays when no probed action sent requests, the probe and its focus sweep on Electron, the probe on a state with no controls, and data states when the flow declares none. The output is a per-flow table of observed versus applicable dimensions with the missing ones, then a `To cover:` list. `--json` returns the same data. `--states` skips route discovery, so it works without `app/` or `pages/`, and cannot be combined with `--crawl`.

`--states` also lists, per flow, the interactive surfaces on the newest capture that no captured state shows open, expanded, selected or focused: **menus** (`aria-haspopup` triggers), **popovers** (`popovertarget` buttons and `aria-haspopup` listbox, dialog, grid or tree triggers), **disclosures** (`<details>` and `aria-expanded` controls), **toolbars** (`role="toolbar"`, covered once any state shows one), **editable text** (`contenteditable` and `role="textbox"`, covered once focused), **selectable** elements (anything with `aria-selected`: tabs, options, rows, cells) and **multi-select** containers (`aria-multiselectable`, covered once two members are selected). Unlike the disclosures list, a control the probe opened still counts as never shown, because no state keeps it open for every check and baseline. Each comes with a draft flow state to paste into the flow's `states`: `from` the first declared state that showed it (or `url` for a `routes`, published `pages` or content-pattern state), then the steps that reach it: `click` and a `waitFor` on what it opens, `click` and `waitFor` the selected element, two clicks with `"modifiers": ["ControlOrMeta"]` for a multi-selection, `dblclick` and `focus` for inline editing, and for a toolbar the selection that shows it before a `waitFor` (with a note when there is nothing to select first). Drafts have an empty `expect`; check the selectors and add expectations before relying on them. They are ranked by how much UI each would reveal (the interactive and text elements in what it opens, plus a weight for its kind) and the top ten are named, then a count; the order is the same on every run over the same capture. `--json` carries the same list as `surfaces` with each `suggestion`. When `check --gate` finds a changed surface no state renders, it names the drafts here whose trigger matches the change (see [Gate a build](#gate-a-build)). A capture from before the surface inventory, or an Electron flow, reports it unavailable; recapture to pick it up.

This is coverage of what was reviewed, not a measure of quality. Flow review reports and `idiom check` print the same summary as one `State coverage:` line.

## system

Render the project-wide design system and open it in the default browser:

```sh
idiom system
```

The command prints the exact absolute path to `.idiom/reports/system.html`.
That stable file is directly beneath the already ignored reports root, rather
than inside a run directory, so report discovery ignores it and later captures
continue to see a clean source tree. It is atomically replaced on each run and
is suitable for sending, printing, or saving as PDF.

The page separates authored design tokens, observed palette and typography,
the human-authored portion of `DESIGN.md`, recorded rule and no-rule rulings,
standing rule-scope prohibitions, and review coverage. Observed styles come
from the newest complete stored capture; coverage comes independently from the
newest completed review, including a review with zero findings. Both searches
read the current reports root and a reachable primary worktree's root, with
current-checkout precedence for duplicate run IDs. Missing tokens, captures,
reviews, decisions, and rulings remain explicit on the page rather than being
treated as evidence of completeness.

Custom properties authored in the configured `design.tokensFile` and confirmed
inline `design.tokens` become token rows. Color aliases may be resolved from project-contained relative CSS
imports and regular `.css` siblings of that file, but those supporting
properties never become displayed tokens. Missing, cyclic, or conflicting
support is reported on the affected token instead of guessing application
cascade order. The browser resolves color syntax—including fallbacks and
light/dark values—inside isolated local probes.

`idiom system` is offline and model-free. It reads stored artifacts and local
project files without constructing a provider, reading credentials, starting
the application, launching a capture browser, or making an external request.
Its only writes are the temporary atomic sibling and final `system.html`; its
only process launch is the same platform browser opener used by `idiom report`.
All screenshot sources are embedded data, and the closed content-security
policy, system light/dark theme, print control, and print CSS follow the shared
HTML report contract. The page presents evidence and disclosed gaps without an
aggregate rating.

Learn the declared system from source code with a confirmed configuration diff:

```sh
idiom system --learn        # preview, then “Apply this learning? [y/N]”
idiom system --learn --yes  # print the same diff and explicitly apply it
```

Learning recursively discovers Tailwind v3 `tailwind.config.{js,cjs,mjs,ts,cts,mts}`,
v4 `@theme` (including `inline` and `static`), CSS custom properties in `:root`
and literal `[data-theme="…"]` rules, DTCG design-token JSON, and a root
`DESIGN.md` in the shared design-file layout that states tokens (source kind
`design-md`; see [schemas](schemas.md)). It skips
`node_modules`, `.git`, `dist`, `build`, `.next`, `.output`, `coverage`, `.idiom`,
`.ab`, and `.autobuild`, and never follows directory symlinks. Local stylesheet
imports must remain inside the project. Tailwind v3 configuration is executable
repository code: only explicit learning evaluates it, through a pinned v3
loader/resolver that also works in applications using v4. Detection during
`init` only reads filenames/content signatures.

The proposal retains names, source paths/keys, aliases and themes in
`design.tokens`, and adds supported values to `checks.scales` without replacing
existing human values or role selectors. CSS namespace/name mappings and DTCG
dimension purposes are labeled as inferred: spacing/space/gap/padding/margin,
radius/radii, and explicitly named control/button/input heights. Ambiguous
layout dimensions and unsupported composites remain display-only. Tailwind
resolver defaults are counted separately and excluded from proposed tokens and
scales; only project-declared entries (including resolved references) are learned.
Missing/cyclic aliases, conditional declarations
and conflicting independent sources are disclosed instead of becoming rules.
A recognized source that cannot be read or parsed aborts the proposal.

Learn tokens from a Figma file's local variables instead of code:

```sh
idiom system --learn "https://www.figma.com/design/<file>/<name>"
idiom system --learn "https://www.figma.com/design/<file>/<name>" --yes --refresh-design
```

The URL needs no `node-id`. Color variables become `color` tokens (`#rrggbb`, or
`#rrggbbaa` below full opacity); numbers scoped to corner radius become `radius`,
numbers scoped to gap become `spacing`, and other numbers `other`, all in `px`.
Aliases are resolved (with a cycle guard), remote and boolean/string variables are
skipped, and a collection's non-default modes become themes (for example `dark`).
The response is cached at `.idiom/designs/figma/<file>/variables/<version>.json`
and reused until `--refresh-design`. The proposal goes through the same confirmed
diff as code learning. Figma's variables REST endpoint is available only on
Enterprise plans with a token carrying `file_variables:read`; otherwise learning
fails with that explanation.

Learning from a Figma file records it in `design.sources` as
`{ "kind": "figma", "source": "https://www.figma.com/design/<file>", "fileKey", "version", "digest" }`:
the version learned and a digest of the tokens it resolved to. [`idiom nightly`](#nightly)
and [`idiom doctor`](#doctor) use that record to tell you when Figma's variables
change ([Figma drift](#figma-drift)). Re-learning the same file updates its tokens
in place, matched by collection, variable and theme, so a newer version replaces
the old values instead of adding a second copy: the summary lists each
`Updated token <name>: <old> → <new>`, and a variable deleted in Figma is listed
as `removed in Figma; kept`, never deleted. The update goes through the same
previewed, confirmed diff. A project that learned from Figma before the record
existed gets no drift check until it re-learns once.

<a id="learn-tokens-from-a-claude-design-or-artifact-export"></a>
Learn tokens from a Claude Design or artifact share, or a local HTML export
(a file or a directory):

```sh
idiom system --learn "https://claude.ai/design/p/<id>"
idiom system --learn design-export/
idiom system --learn design-export/index.html --yes
```

The source is loaded exactly as [design comparison](design-compare.md#html-and-claude-design)
loads it: a local export is served from its folder, and a share is read from
its rendered preview, never the share shell. Restricted or expired shares fail
with the same export-HTML remedy. CSS custom properties declared on `:root` or
`html` become tokens (colours, spacing, radii, and font sizes and families as
`other`); a `[data-theme=<name>]` block becomes the `<name>` theme, and an
`@media (prefers-color-scheme: dark)` block becomes `dark`. Custom properties in
other `@media` or `@supports` blocks, or on other selectors, are skipped and
listed. When the page declares fewer than 5 custom properties, Idiom proposes
scales from computed styles instead: spacing and radius values repeated on at
least 3 visible elements become `checks.scales` candidates labelled `inferred`
(they are not added as tokens), and repeated font sizes are reported for
reference. Each proposed token names its source (`custom property --brand on
:root`, or `inferred from 14 elements`). The proposal goes through the same
confirmed diff; nothing is written without confirmation. An existing token with
the same name and theme is kept, whatever its source, and nothing is deleted.
Applying records the source in `design.sources`, and `idiom doctor` shows where
the tokens came from.

`checks.scales.spacing` accepts CSS-pixel numbers and base-step entries such as
`[8, 12, { "multipleOf": 4 }]`. The latter represents v4's unbounded `--spacing`
family. It checks authored padding, margin magnitudes and row/column gaps on
visible elements, with a 0.5px rounding tolerance. Empty leaves existing
spacing-rhythm inference unchanged. Only declared control heights become height
rules. Generic radii apply to every radius role; named roles apply to that role.
Colors remain typed so spacing values cannot authorize a radius or a color.
Existing `tokensFile`-only configurations keep their historical token coverage
until inline `design.tokens` entries are configured.

The report's **Token drift** section compares current declarations with the
same newest complete stored capture used for the observed system. It lists
uncovered values and tokens **not observed in this capture**, qualified by run,
date, flow/state/viewport/scheme, counts and example selectors. This is value
coverage: equal-valued aliases share coverage; it does not prove literal CSS
variable use or repository-wide dead code. Comparisons use matching theme
identity; arbitrary named themes need explicit capture evidence. Global numeric
scales union supported theme variants. Rem comparisons use each capture's
recorded root font size; legacy captures disclose missing rem coverage. Without
capture evidence, proposed rem conversions explicitly assume 16px. Incompatible
conversions across captured root sizes stay out of numeric scales.

Learning needs no flow, capture, running server or model provider. It uses a
disposable local Chromium document for CSS normalization without loading the
application or external resources. Declining preserves configuration/source
bytes; a non-TTY run without `--yes` prints a preview and exits without waiting
on stdin. No sources or no changes is a successful no-op. Configuration changes
during confirmation require a fresh proposal. **Recapture after applying**:
old captures retain historical token normalization and cannot enforce new token
rules. The report labels an unapplied proposal as transient.

Interactive `idiom init` offers learning after scaffolding when it finds sources.
Accepting the offer prepares the diff; applying it requires a separate second
confirmation. `idiom init --yes` preserves noninteractive scaffold behavior and
prints the available `idiom system --learn` command without importing tokens or
opening the system report. Plain `idiom system` keeps the report-only write
behavior described above; confirmed `--learn` also atomically updates
`.idiom/project.json`.

## decide

With `--ack <reference>`, `--reason <text>` is an alias for the acknowledgement note and requires at least 12 trimmed characters. Use either `--note` or `--reason`, never both. `--unack` takes no reason. To ship despite a finding on explicit user instruction, use `idiom decide --finding <id> --ack "User requested ship anyway" --reason "<the user's words>"`; `--accept` still means the repair is worth doing.

To authorize an intended interaction removal independently of finding decisions:

```sh
idiom decide --contract-removal "button Save draft" --reason "The draft workflow is retired"
```

The first token must be a supported control or landmark role; the remaining text is its full accessible name. A meaningful reason of at least 12 characters is required. This mode cannot be mixed with finding arguments or other decision modes. It appends a `contract-removal` record to `.idiom/decisions.jsonl`; ordinary finding lists, attribution corrections and acceptance statistics skip these records.

To answer a [repeated-change question](rules.md#gate-questions) (a large change made the same way to most items of a repeated container):

```sh
idiom decide --repeated-change repeated-change-2085d0c4eaaa --keep --reason "Previews in section cards are the new direction"
idiom decide --repeated-change repeated-change-2085d0c4eaaa --revert --reason "Cards show an icon and name only"
idiom decide --repeated-change repeated-change-2085d0c4eaaa --wording "Cards show an icon and name; previews only on hover." --reason "Director ruling on the Add drawer"
```

Give exactly one of `--keep`, `--revert` or `--wording`, and a reason of at least 12 characters; `--build` and `--escalation` record provenance. The id comes from `idiom decide --pending` or the gate's `decisionNeeded`. `--keep` and `--revert` append a `repeated-change` record to `.idiom/decisions.jsonl`; only `--keep` stops the question, and `--revert` leaves it asked while the change remains. `--wording` records a ruling that carries the container's selector, so later questions about the container quote it; one ruling per container.


### Execution actor and history corrections

`--actor <human|agent>` controls who executed a decision. MCP always records `agent` with label `mcp`, even for relayed human instructions; it exposes no public actor override. CLI detects Autobuild before Claude Code before Codex. Build environment/context gives `autobuild:<slug>` (or `autobuild` when the slug is unavailable); Claude markers give `claude-code`; Codex session/thread markers or `CODEX_CI=1` give `codex`. See [the detection contract](stability.md#decision-actor-attribution).

An ordinary TTY prompt without agent hints records human. A prompt inside an agent environment records agent. A person typing in that environment can pass `--actor human`, which overrides all CLI detection and removes the agent label. `--actor agent` forces agent even with no hints; the flag alone still allows interactive prompting. `--build` supplies answer provenance and does not establish execution identity.

```sh
idiom decide finding-3 --accept --actor human --reason "I checked the screenshot"
idiom decide --actor agent
idiom decide --reattribute base..build-tip --actor agent --note "Build agent judgments; PR #299."
```

`--reattribute <from-commit>..<to-commit>` is a standalone append-only correction mode. Both endpoints, an explicit `--actor`, and nonblank `--note` are required. It cannot be combined with a finding, group, accept/reject/choose, scope, listing/pending mode, ruling answer/provenance flags, reason, acknowledgement/unacknowledgement or until. It needs the project/log and Git; no report directories, app or prompts. Invalid or triple-dot ranges fail before writing. Valid ranges with no matching originals report `0 corrected`.

The range uses Git's exclusive-from/inclusive-to set of **observed commits on original decisions**, resolving abbreviated hashes when possible. It does not mean the commits that added the log lines; `unknown` cannot match. Every original byte stays intact. Corrections target exact physical lines/hashes and only change actor metadata, preserving original judgment order, acknowledgement expiry, intended choices and ruling answers. Retrying skips records already attributed to the requested actor. A historical agent label is not guessed from today's process; put known build provenance in the note. Reversing the actor later appends another correction. Commit the log immediately after recording.

Run `decide` without flags to walk the newest review's findings interactively:

```sh
idiom decide --project /path/to/app
```

For scripts, select one finding and exactly one decision:

```sh
idiom decide --finding finding-1 --accept --reason "The repair is worth doing"
idiom decide --finding finding-2 --reject
idiom decide --finding finding-3 --reject --scope rule --reason "This treatment is intentional"
idiom decide --group group-1a2b3c4d5e6f --reject --scope rule --reason "Decorative; the hit area is the row"
```

`--accept` and `--reject --scope rule` need `--reason` of at least 12 characters (trimmed). An accept is what lets a finding through at turn end, and a rule-scope reject hides it from `check`, the gate and every report, so both carry words a person can read later. Without an adequate reason the command exits `1`, writes nothing and names the fix: `--accept needs a reason of at least 12 characters. Add --reason "<why this is acceptable, in the user's words>".` The interactive prompt asks again until the reason is long enough. An instance `--reject`, `--choose` and `--ack` are unchanged. Decisions already in the log, with or without a reason, are untouched and still count.

`idiom decide --ratify --reason "<why>"` accepts every check setting this change loosened against the base ([Gate conditions](#gate-conditions)), one `ratify` record each, and prints `Ratified <path> <from> → <to>` per setting, or `Nothing to ratify` when none is open. Only a person can run it: it reads who is running it from the environment alone and refuses, writing nothing, inside a Claude Code or Codex session or an Autobuild build (`only a person can ratify a loosened check: run idiom decide --ratify in your own terminal, or commit the change yourself (detected: <agent>)`). It takes no `--actor`, cannot be combined with other modes, is not exposed over MCP, and `--reattribute` never relabels a ratification. Commit `.idiom/decisions.jsonl` with the change.

`--group <id>` (from `idiom check` output or `groups.json`) appends one decision per member of the group in the newest run that recorded it, including members past the review's attention cap. It applies to the run's whole group, which can hold members `check` did not show because a baseline or status filtered them. `--finding` and `--group` cannot be combined.

`--finding` accepts the actionable findings a review records in `findings.json`. A report's **Evaluated but not selected** section marks each finding past the cap: `decision target` when its id already has a catalog lineage from an earlier run, so `--finding` accepts it, or `report-only` when the id names it in that report only and `--finding` would fail with `unknown finding id`. Quick and page reviews mark every deferred finding report-only.

Rejections default to `--scope instance`. Rule scope is defined only for rejection: `--accept --scope rule` (and `--accept --scope instance`) fails with `--scope applies only to --reject` and appends nothing. Reasons are optional for either decision but cannot be blank.

Every actual accept or reject appends one schema-valid record with the canonical name to `.idiom/decisions.jsonl`; skip and quit append nothing. The log is never rewritten. Historical commands may still supply an `IDM-...` alias and resolve the same lineage. An instance decision applies to that lineage occurrence at the recorded commit, so a re-observation on a later commit is presented and requires its own decision even though its stable name is unchanged. Separately, the latest rule-scope record for a fingerprint controls standing suppression across the lineage: a rule rejection suppresses future matches, while a later rule acceptance removes that suppression.

Use `idiom decide --list` for a read-only lifecycle view. It renders one entry per stable lineage with the canonical ID/fingerprint, aliases, surface, first/latest observation and occurrence count, latest decision, ticket/tracker state, verification result, and the ordered path from `open` onward. A ticket is found by its generated filename first, then by the `idiom:finding` record embedded in a consolidated ticket (the same resolution `idiom tickets` uses), and listed with its tracker state and a `Ticket path:` line; a consolidated ticket is marked `— consolidated`. A catalog checkpoint with no tracker ticket behind it reads `checkpointed — no tracker ticket found`. `--list` cannot be combined with decision flags and never appends to the log. A lineage with an acknowledgement adds an `Acknowledgement:` line after its decision: `ABC-123 (active)`, `ABC-123 (active until 2026-12-01)`, or `ABC-123 (lapsed — <why>)`. Lineages without one print no such line. A lineage that `check` found new adds `Appeared:` and `Likely cause:` lines after `Observed:` ([Where a new finding came from](#where-a-new-finding-came-from)); a finding that went away and came back shows when it came back. `--list --json` prints `{ lifecycles }`, each with `introduced` when there is one; `--json` without `--list` is an error.

### Pending decisions and remembered answers

```sh
idiom decide --pending
idiom decide --pending --json
idiom decide --finding finding-12 --choose prototype --reason "Use the approved prototype"
idiom decide --decision ruling-3 --candidate 1 --reason "Use the existing selection treatment"
idiom decide --decision ruling-3 --wording "Selected chips use a filled treatment." --reason "Visible at a glance"
idiom decide --decision ruling-3 --no-rule --reason "Leave this to each surface"
idiom decide --decision ruling-4 --add-step --token space-control --reason "Intentional control padding"
idiom decide --decision ruling-4 --drift --reason "Align with the authored scale"
```

`--pending` is read-only and mutually exclusive with `--list` and answer flags.
Its interface-version-1 JSON object contains `decisionNeeded` and
`decisionQuestion`. It reads current and reachable primary-checkout reports,
using the newest observation per stable identity and preferring this checkout
on a run collision. Missing legacy question artifacts are allowed; malformed
present artifacts fail. Partial captures cannot resolve uncovered questions.

Reference choices require the recorded reference name. Ruling answers require
exactly one applicable mode and a nonblank human `--reason`: generic questions
use `--candidate`, `--wording`, or `--no-rule`; scale questions use `--add-step`
(with optional `--token`) or `--drift`. Candidate bounds and token syntax match
`idiom ruling`. The new `decide --decision` writes only `.idiom/decisions.jsonl`;
`idiom ruling` still records in DESIGN.md. Both sources form effective law:
equivalent resolutions deduplicate and conflicting resolutions fail clearly.
Recorded rulings never become finding acceptance or acknowledgement.

External pipelines can route exit 4 to a person, present `decisionQuestion`, apply
an explicit answer with `idiom decide`, and re-check. Add `--build <slug>` and
optionally `--escalation <id>` for provenance; metadata never implies an answer.
An identical replay for that build/escalation/identity is a no-op, while changed
answer content fails. Commit decision memory immediately so later builds retain it.

Deterministic checks create only their existing scale questions; they do not run
model critique or detect new unruled patterns. Stored model-review ruling questions
are also available through `--pending`. Brief mismatches retain their existing
coverage and failure rules: the current contract has no ambiguity decision marker.
A future brief-ambiguity route needs an explicit marker, stable identity and options.

### Reject, accept or acknowledge

To decide a run's findings next to their evidence, use [`idiom report --review`](#decide-findings-in-the-report); each click records what the matching command below records.


- **Reject**: not a problem. An instance rejection answers this occurrence; `--scope rule` is a standing suppression that hides future matches, and needs a `--reason` of at least 12 characters.
- **Accept**: a problem worth fixing here. It becomes repair instructions and tickets, and needs a `--reason` of at least 12 characters. An accept does not waive a finding: at turn end it keeps blocking until it is fixed. To ship despite a finding on the user's instruction, acknowledge it instead: `idiom decide --finding <id> --ack "User requested ship anyway" --reason "<the user's words>"`.
- **Acknowledge**: a real problem already tracked somewhere else. The finding stays in every report, but it stops counting toward `--fail-on` and is never reported as new, until the acknowledgement lapses.

```sh
idiom decide finding-12 --ack ABC-123 --note "Tracked in Jira"
idiom decide finding-12 --ack https://tracker.example/browse/ABC-123 --until 2026-12-01
idiom decide finding-12 --ack file-1592
idiom decide finding-12 --unack
```

`decide <finding>` is the same as `--finding <finding>`; giving both with different ids is an error. `--ack <reference>` takes free text, a ticket id or URL, on one line. `--note <text>` and `--until <YYYY-MM-DD>` apply only to `--ack`; `--until` must be today or later. An acknowledgement applies to one finding: it cannot be combined with `--accept`, `--reject`, `--choose`, `--scope`, `--reason` (use `--note`) or `--group`. It prints `Acknowledged finding-12 for ABC-123. It stays in reports and no longer counts toward --fail-on or as new — <log path>`. `--unack` removes the finding's acknowledgement and fails with `finding-12 has no acknowledgement to remove` when it has none. Both append one line to `.idiom/decisions.jsonl` and never rewrite it; an acknowledgement is not a judgment, so it does not change the finding's decision or ticket eligibility.

An acknowledgement lapses, and the finding counts again, on the first of these that applies. `check` and the report say which:

1. You ran `--unack`: `finding-12 was acknowledged for ABC-123 and unacknowledged on 2026-11-06; it counts again.`
2. The reference is a ticket id in the project's local ticket tracker (`.autobuild/tickets/<state>/<id>.md`, the tracker lifecycle reads, earliest state wins) and that ticket is done: `finding-12 was acknowledged for file-1592, which is now done; it counts again.` Remote trackers are not queried, so a URL or an external id lapses only by the other three rules.
3. The `--until` day has passed (it holds through that whole day, UTC): `finding-12 was acknowledged for ABC-123 until 2026-12-01, which has passed; it counts again.`
4. Its evidence changed materially: the finding is now more severe, or reported under a different rule, than when it was acknowledged: `finding-12 was acknowledged for ABC-123, but its evidence changed (severity minor → major); it counts again.` Measured values that move between runs do not lapse it, and unlike an instance decision it is not bound to the commit, so it survives new commits for as long as the problem is the same one.

## brief

The design decision gate that runs before a ticket is written. The flow, the rubric, the research plan, the brief input and its validation, and the question to ask are in the [design decision briefs guide](brief.md).

```sh
idiom brief triage "Add a pin button to every tile"   # or a path to a draft ticket
idiom brief triage drafts/pinned-group.md --json
idiom brief triage "Fix the typo in the Publish dialog" --no-model
idiom brief plan triage-3f9c0a1b2d                     # research instructions for the agent
idiom brief plan "Add a pin button to every tile" --question "How large is the pin?" --minutes 5
idiom brief "Add a pin button to every tile" --research
idiom brief research "selection toolbar offset chip"   # capture and measure comparables, propose criteria
idiom brief record brief.json        # or: idiom brief record - < brief.json
idiom brief record brief.json --json
idiom brief decide pinned-group-in-the-add-drawer --option corner-pin
idiom brief list
idiom brief list --json
idiom brief show pinned-group-in-the-add-drawer
idiom brief export pinned-group-in-the-add-drawer --out design/pinned-group
idiom brief attach pinned-group-in-the-add-drawer --ticket file-281   # in an autobuild project
idiom brief gate tickets/pin.md                        # warn when a ticket lacks a decided brief
idiom brief gate .autobuild/tickets/ready/file-12.md --strict --json
idiom brief lint tickets/pin.md                        # warn when a criterion caps with no floor or outcome
idiom brief lint .ab/spec.md --strict --json
```

`triage <request>` takes the request text, or a path to an existing draft ticket file (up to 64 KB). It applies the shipped rubric with one bounded call to the configured review provider (`model.provider`, then `model.fallback` once if that fails, with a warning on stderr): no tools, no capture, a 90-second limit. It prints `no design decision: <reason>`, or `design decision: <reason>` followed by one `- <question>` line per open question, then `Triage id: <id>` (and `Next: idiom brief plan <id>` for a design decision), and exits 0 either way. It stores the result as `.idiom/briefs/triage/<id>.json`. `--json` prints exactly `{ id, verdict, reason, questions }`. `--no-model` makes no call and works outside a project: it prints the rubric, the request, any project context and the JSON answer shape for the calling agent to apply itself (`--json` returns the same as one object). Without `--no-model`, triage needs an initialized project for its provider. When the project has approved looks, triage also lists the approved controls the request names (by control, state, route or a source file that renders the state) under `Approved controls this may touch:` with a reminder to say "keep the current design" or link a design, and `--json` adds `approvedControls`; see [approved controls](brief.md#approved-controls).

`research <request>` (experimental) names two or three comparable products from `brief.references` (or PRODUCT.md's `## Comparable products` section) and says why each was chosen, captures each one's equivalent public page as a managed reference at `--viewport` (default: the first project viewport), measures the elements the request names, and prints proposed acceptance criteria with a floor and a cap, each citing the reference it came from. Pages behind a sign-in are reported as not reachable and never logged into. `--json` prints the comparables, measurements and criteria. It needs an initialized project and no model; see [comparable research](brief.md#comparable-research).

`plan <target>` prints research instructions for the calling agent: the open questions with what to check (hover, touch, keyboard, small screen, empty and error states), the reference products by tier, standards to look for, a time budget, the research rules and the exact JSON shape `record` accepts. The target is a triage id (no model call), or the request text or a draft-ticket path. With `--question <text>` (repeatable, up to 8) it plans those questions with no model call, also outside a project; without, it runs and stores a model triage first. `--minutes <n>` sets the budget (1–60, default 10). `--json` prints the plan object.

Before options, `plan` asks for the screen's one question in one line and an inventory of real objects and magnitudes; gather facts rather than invent counts. Optional `screenQuestion` (nonblank, single line) and `inventory` (nonempty list of nonblank strings) are accepted by `record`, retained through `decide`, and rendered before alternatives in the decision section. Old briefs render as before.

When the request or its questions imply content (testimonials, reviews, quotes, stats, a landing or hero section, customer logos, pricing, contact details), `plan` adds a `## Facts this needs` section after the inventory, and `factsNeeded` in JSON and MCP results: the real names, numbers, claims, prices or contact details to collect, then the rule "If a fact is unknown, ask the requester; never invent it. Mark anything assumed with data-assumed so the report lists it." A request with no content words gets no section. A no-design-decision plan still adds it after its one line. JSON/MCP plans add `inventoryInstructions` and `stateChecklist` arrays.

The state checklist covers every block's empty, zero, loading and error states, and every row/item's hover, selected, focus and disabled states. Declare important cases as named flow states, including opened drawers, dialogs and menus, so Idiom captures them. For example, with `editor` declared as a base state:

```json
{"id":"editor+menu","description":"Page menu open","from":"editor","steps":[{"action":"click","selector":"[data-testid=open-menu]"}],"expect":{"selectorPresent":["[data-testid=page-menu]"]}}
```

See [opened-state configuration](configuration.md#capture-opened-drawers-dialogs-and-menus). A no-design-decision plan still prints its existing short-circuit message.

`record [file]` validates the calling agent's research and options and stores `.idiom/briefs/<slug>.json` plus the rendered `<slug>.md`. Omit the file or pass `-` to read stdin (up to 1 MB). It prints `Recorded brief <slug> (created|updated, <status>) — .idiom/briefs/<slug>.md`, then, for a proposed brief, the question to ask the requester: numbered options with the recommendation first, any sketches, and whether the agent may proceed without asking. `--json` prints `{ slug, outcome, status, markdownPath, ask }`, where `ask.askUserQuestion` is ready for Claude Code's AskUserQuestion. Invalid input exits 1 with `brief rejected:` and one `path: message` line per issue on stderr. Recording an existing slug updates it.

`decide <slug> --option <id> [--by <name>]` records the requester's choice (`decidedBy` defaults to `requester`) and regenerates the Markdown. It prints `Decided brief <slug>: <chosen title> (by <who>) — .idiom/briefs/<slug>.md`, plus a warning when the choice is not the recommendation, since the acceptance criteria were written for the recommendation. `--json` prints `{ slug, outcome, chosen, recommended, decidedBy, markdownPath, warning? }`.

`"<request>" --research` runs the whole brief without an agent: triage, one web research call per open question and one options call through the configured review provider (`claude-code` or `codex`), then the same validation and storage as `record`. It takes the request text or a draft-ticket path, like `triage`, and writes progress lines and fallback warnings to stderr. It prints `Recorded brief <slug> (created|updated, proposed[, research incomplete]) — .idiom/briefs/<slug>.md` and a `Cost:` line (time, calls, and turns, searches and tokens when the provider reports them, against the budget); a run that stopped early adds its note. With no design decision it prints the triage line and `No design decision; no research run.` `--json` prints `{ outcome, triage, slug, markdown, status, researchRun }` (`outcome` is `stored` or `no-decision`). It exits 0 for a stored brief, complete or not, and for no design decision; an answer invalid twice, a provider failure with no fallback, an `anthropic`-only configuration or a triage that outlasts the budget exits 1 and stores nothing. Without `--research`, `idiom brief "<request>"` is an error. Details are in [brief.md](brief.md#two-ways-to-research).

`gate <tickets...>` checks ticket files (up to 64 KB each) for a decided brief. A ticket that links one (`brief: <slug>`, or `brief = "<slug>"` in leading TOML front matter) or embeds a rendered brief is judged by that brief with no model call: `decided` passes, while `proposed`, `superseded` and a slug with no stored brief warn. A ticket with no brief is triaged once, as `triage` does, and warns with its open questions, `idiom brief plan <id>` and `idiom brief "<ticket>" --research` when it holds a design decision. It prints nothing when every ticket passes, otherwise one warning per ticket and `N of M ticket(s) need a decided brief.`, and exits 0. `--strict` exits 1 when any ticket warns; a failed triage counts as a warning. With approved looks, a ticket that may touch an approved control without keeping its design also warns with the list, and `--strict` exits 1 on it too. `--json` prints `{ strict, warnings, tickets }`, each ticket with `approvedControls` when the project has approved looks. A missing or empty ticket, or a missing project when one is needed, exits 1 before any model call. Details and hook recipes are in [brief.md](brief.md#gate-tickets).

`lint <files...>` reads each ticket or spec's acceptance criteria section (up to 64 KB per file) and warns on every criterion that caps a size, time, count or length with no floor or observable outcome, such as "the chip adds at most 64px to the toolbar" with no minimum gap, no overlap condition and no "stays on one row". Each warning quotes the criterion and suggests paired criteria, using the project's `checks.controlGap.min`, `checks.targetSize`, viewports and rulings when there is a project and Idiom's defaults when there is not. It makes no model call. It prints nothing when every file has a criteria section and every cap is paired, and exits 0; `--strict` exits 1 when any criterion warns. `--json` prints `{ strict, warnings, files }`. `record` and `--research` run the same lint over the brief's criteria. The rule, where the false-positive line sits, and the autobuild recipes are in [brief.md](brief.md#lint-acceptance-criteria).

`export <slug> --out <dir> [--capture]` writes a decided brief as a self-contained design asset: `README.md` (the decision, rejected options, acceptance criteria and the Idiom rule that verifies each), `criteria.json` (the machine-readable assertions) and `screenshots/`, one per asserted state at each configured viewport and scheme. Screenshots come from the latest capture of each flow; `--capture` takes a fresh capture of just those states. It prints `Exported brief <slug> to <dir>: N screenshot(s) of M state(s)`; `--json` prints `{ slug, out, files, screenshots, states }`. It refuses a brief that is not decided, a "don't build" decision, a choice other than the recommendation, a missing screenshot (naming it and suggesting `--capture`) and a `--out` that is not empty. Nothing written holds an absolute path.

`attach <slug> --ticket <id> [--capture]` exports the brief to a temporary directory and runs `ab ticket attach <id> design <dir> --name <slug> --json` from the directory holding `autobuild.toml`, then records the ticket on the brief. It runs no other `ab` command, so the ticket's state never moves. It prints `Attached brief <slug> to ticket <id> as design asset <slug> (N screenshot(s)). The ticket's state is unchanged.`; `--json` prints `{ slug, ticket, asset, screenshots, states, ab }`. Without `autobuild.toml` or the `ab` CLI on PATH it exits 1 before exporting or capturing; a failing `ab` exits 1 with its stderr and leaves the brief unchanged. Details are in [brief.md](brief.md#attach-to-an-autobuild-ticket).

`list` prints one line per brief, newest first: `<slug>  <status>[ by <decidedBy>]  <title>[ (research incomplete)]`, or `No briefs.`; a stored file that no longer parses is listed as `invalid` with the reason. `list --json` prints `{ interfaceVersion, briefs }`, where `briefs[]` holds the stored records, newest first, and `{ slug, error }` for one that no longer parses. `show <slug>` prints the rendered Markdown, and `show --json` the stored record.

## explore

Explore exactly one declared state with either a new question or a reviewed
unruled decision:

```sh
idiom explore booking --state choose-slot --question "This screen is busy and the hierarchy is weak"
idiom explore booking --state choose-slot --decision ruling-2
```

Generation and judgment may be separated. When stdin/stdout are not attached to
a TTY, generation still publishes all three candidates, `exploration.md`, and
the HTML comparison, then exits successfully with the run ID. Record the later
human judgment without regenerating:

```sh
idiom explore resolve <run-id> --candidate A --reason "Why A should govern" --yes
idiom explore resolve <run-id> --candidate A --reason "Why A should govern" --repairs --yes
idiom explore resolve <run-id> --none --reason "Why no direction should govern" --yes
```

Resolution prints the exact `DESIGN.md` diff before `--yes` permits the atomic
write. A run resolves at most once. Explicit `--none` changes only the run's
lifecycle manifest. Current version-1 question-driven run artifacts can be
resolved after the fact; an older decision-driven run that does not store its
reviewed-decision identity is rejected as ambiguous. Deferred resolution does
not offer refinement—rerun exploration in a live terminal for that.

The configured model provider must be available before Idiom creates a capture
or temporary workspace. Idiom renders three structurally or stylistically
distinct edits to the real application across every declared viewport and
color scheme, using the same capture pipeline as review. It never generates a
standalone mockup or invents product copy, controls, data, or features. Existing
references and anti-references inform the candidates and are named in the
self-contained comparison report.

Candidate source lives only in disposable runtime clones; the user's checkout
is never stashed or edited. Choose none to remove the exploration without
recording anything. After choosing, one plain-language refinement may be
recaptured; a second is refused. Confirmation appends a reasoned rule through
the same `DESIGN.md` ruling machinery as `idiom ruling`. The temporary candidate
code is never applied. Bounded ordinary repair tickets are offered afterwards;
declining them leaves the rule in force. Exploration is opt-in and is never
triggered by `review` or `verify`. Web states are supported; Electron/desktop
capture remains deferred.

## ruling

Resolve a reviewed `ruling-N` with exactly one explicit human choice:

```sh
idiom ruling --decision ruling-1 --candidate 1
idiom ruling --decision ruling-2 --wording "Selected chips use a filled treatment."
idiom ruling --decision ruling-3 --no-rule
```

The command finds the reviewed record, prints the exact unified diff, and asks
for confirmation before writing. On confirmation it atomically appends one
delimited, machine-readable block to `DESIGN.md`; every prior byte remains an
exact prefix. Candidate numbers are one-based and only select wording already
shown with its precedent. `--wording` records the human's own rule, while
`--no-rule` records that the decision deliberately needs no rule. Cancellation
writes nothing, conflicting modes fail, malformed markers fail closed, and an
already resolved fingerprint cannot be recorded twice. Both outcomes suppress
the question in later reviews and appear in the priority `Recorded rulings`
section of `idiom context` before lower-priority prose.

### Import ruling blocks into the decision log

```sh
idiom ruling import [--from <design file>] [--dry-run]
```

A ruling recorded with `idiom ruling` is a block in `DESIGN.md`. If you keep that
file out of Git, or copy only `.idiom/` to another machine, the ruling stays
behind. `idiom ruling import` writes a `ruling` entry to `.idiom/decisions.jsonl`
for every marked block the log doesn't have yet, matched by fingerprint, so
running it again adds nothing. `idiom context` and reviews then read those rulings
in a checkout whose `DESIGN.md` has no blocks. Commit `.idiom/decisions.jsonl`
afterwards.

`--from` reads another file, relative to the current directory (default: the
project's design file). `--dry-run` lists what it would import and writes nothing.
It asks for no confirmation, because a person confirmed each block when it was
recorded. It writes nothing at all when a block's answer differs from the one
already recorded for the same fingerprint, or when `.idiom/ruling-names.json`
gives its name to another ruling. It never changes the design file or
`ruling-names.json`, and it can't import a plain `## Recorded ruling:` heading
whose markers were removed, because the answer's details were in the markers.

## instruction

Render one accepted finding as plain text for a human to inspect and paste into a coding agent or chat tool:

```sh
idiom instruction --finding finding-1
idiom instruction --project /path/to/app --finding IDM-run-0001
```

`--finding` is required and singular. Canonical names and historical aliases resolve to the same latest lineage occurrence, which must have a current acceptance; rejected, undecided, and stale instance-accepted occurrences fail without writing an instruction. The output contains only `Change`, `Surface`, `Why`, `Done when`, and `Out of scope` sections. It carries the finding's observable criteria and the same sibling and surface boundaries used by ticket emission, but omits run IDs, commits, fingerprints, lifecycle state, raw finding JSON, and evidence paths.

The command is read-only. It neither sends nor applies the instruction, changes the finding, scans or writes ticket files, nor consumes ticket eligibility. An accepted finding remains renderable when its ticket is `ticketed`, `verify-failed`, or `verified-fixed`, and running `idiom instruction` before or after `idiom tickets` leaves both outputs independently available.

## tickets

Emit every currently accepted finding, or select accepted findings explicitly:

```sh
idiom tickets --project /path/to/app
idiom tickets --finding finding-1 --finding finding-4
idiom tickets --out /path/to/drafts
```

By default, new tickets are created only in the target repository's `.autobuild/tickets/triage/` intake. They are never promoted, made dispatchable, or submitted for implementation automatically. Each ticket has strict TOML front matter, the four spec-standard sections, behavior-only acceptance criteria copied verbatim from the finding, links to screenshot evidence, and the complete Finding JSON in a machine-readable `idiom:finding` block.

Retries inspect ticket IDs derived from every historical fingerprint/ID pair across `triage`, `ready`, `doing`, and `done`. This preserves a pre-canonicalization ticket filename and prevents duplicate emission after identity migration. A promoted or human-edited ticket is reported as already emitted and is never recreated or overwritten. Pre-existing duplicate ids are reported as a per-finding conflict without preventing unrelated accepted findings from being emitted.

Every invocation also reads the canonical tracker's Markdown tickets once and strictly indexes their complete `idiom:finding` blocks by exact historical finding-ID/fingerprint pair. If no generated filename is authoritative, any `ticketed` or `verified-fixed` occurrence in the lineage, or any exact embedded record in an existing or completed ticket, suppresses emission and is reported as already resolved. This keeps a human-consolidated ticket authoritative after its redundant standalone files are removed; embedded discovery checkpoints `ticketed` without downgrading `verified-fixed`. Successful canonical tracker emission uses the same atomic checkpoint. A custom `--out` draft consults canonical tracker and persisted lifecycle state and retains no-overwrite behavior within its own directory, but does not checkpoint `ticketed`, so drafting cannot suppress a later canonical emission. A ticket whose `idiom:finding` blocks are malformed, schema-invalid or repeat an embedded identity is reported with its path and reason (`malformed tracker ticket: …`) and is never repaired automatically. Only lineages whose IDs, fingerprints or generated filename appear in that ticket are reported as blocked instead of emitted; unrelated lineages still emit and reconcile. A corrupt ticket that no longer names its lineage at all cannot be recognized, so review every reported malformed ticket.

To combine accepted findings into fewer tickets, opt into clustering:

```sh
idiom tickets --cluster
idiom tickets --cluster --finding finding-1 --finding finding-4
idiom tickets --cluster --out /path/to/target/tasks
idiom tickets --cluster --out /path/to/target/tasks/triage
```

Clustered mode selects currently accepted finding lineages. Findings share a ticket only when their flow, category and observed component match: a common `data-node-id` takes precedence, followed by captured selector ancestry. Missing or ambiguous component evidence keeps findings separate. Each spec merges identical acceptance criteria and retains each member's selectors, source run/commit, coordinates, original verification payload and complete `idiom:finding` block. Available crops and full screenshots are linked relative to the spec; retain the source reports for those links and verification.

For **clustered mode**, `--out` is a file tracker root, with proposals always written into `triage/`; a path already ending in `triage` is used directly. With no `--out`, the source repository's `autobuild.toml` `[tickets].dir` is resolved relative to that repository, defaulting to `.autobuild/tickets`. For example:

```toml
[tickets]
source = "file"
dir = "tasks"
readyState = "ready"
```

Proposals land in `tasks/triage/`. Ready/doing/done destinations, configured ready-state descendants and directory aliases into those states are rejected. A configuration making triage dispatchable is rejected, and a non-file default tracker requires an explicit file directory. Proposal/create-state configuration cannot bypass human triage. Ordinary `tickets --out` keeps its direct draft-directory semantics.

Deduplication checks individual members before grouping, across arbitrary Markdown filenames at the requested tracker root and its state directories, plus the source tracker. Canonical names, historical aliases/fingerprints and legacy standalone filenames remain authoritative after renaming, promotion or consolidation. Existing tickets are never overwritten or extended. If a component gains new findings, only uncovered members receive a new proposal; multiple owner files produce a per-member conflict while unrelated work proceeds. A malformed tracker ticket is reported with its path and blocks only the members it names; the rest still publish. Canonical publication checkpoints accepted members as ticketed without replacing verification status. Custom drafts and unaccepted check proposals do not checkpoint lifecycle status.

## verify

Temporal findings add optional before/after contact sheets to `before-after.md`, HTML and `attachments.json`. Before uses the original stored pixels; both ordinary recaptures explicitly request the same semantic action so a passing fix still has an after sheet. Probe ordinals alone never establish a match. Missing or ambiguous actions are reported unavailable and do not change calibrated verification verdicts. Paired sheets share a region and scale; uncaptured portions of a wider common region appear gray and partial, and the original sheet is retained. All attachments remain under the verification output after temporary captures are removed.

Verify one or more machine-readable findings embedded in a ticket spec, or a [steer](#steer) plan (its `idiom:steer` block sets `--against` to the plan's source run and checks the whole flow):

```sh
idiom verify booking --spec .ab/spec.md
idiom verify booking --spec .ab/spec.md --against <runId>
idiom verify booking --spec .ab/spec.md --against /path/to/copied/capture
idiom verify booking --spec .ab/spec.md --out .ab/idiom
```

Verification is fully local and never constructs the critique adapter, reads a model credential, calls `fetch`, or contacts an external API. It resolves the immutable source capture by matching the exact historical fingerprint and an intersection of the ticket finding's canonical/legacy ID set with the retained finding's ID set, while still requiring the same flow, state, viewport, color scheme, and commit. A safe run id is searched beneath the current checkout's `.idiom/reports/` and, from a linked worktree, the primary checkout discovered through Git's common-worktree topology. An explicit absolute or project-relative capture directory supports retained evidence copied elsewhere. Keep the original ignored capture: a missing baseline is never replaced by recapturing the already-fixed tree.

Idiom captures the full declared flow grid in two independent setup/data/build/server/browser lifecycles for the interaction contract. Finding calibration and attachments use the exact referenced state/viewport/color-scheme triples, never their independent Cartesian cross-product, except full-flow findings which already require the whole grid. Historical findings without a scheme resolve to `capture.colorScheme`. Current A/B evidence at finding-selected triples must agree under the full version-2 structured rendered profile and the exact historical comparison profile before a finding can be marked fixed. Version-1 finding evidence retains its rendered-only projection of shared subtree text, computed styles, and ancestor-relative geometry, while missing historical interaction inventories leave the contract unjudged. Non-rendered script/flight records are removed first; 500-character-boundary, temporal, and masked-ancestor text is suppressed and reported. Browser-evaluated version-2 mask membership is transferred structurally to version 1, widened when possible, or uses a reported temporal-mask fallback. Malformed masks, A/B mask drift, corrupt ancestry, platform mismatch, and nondeterminism fail closed.

The verdict uses structured DOM text, allow-listed semantic/presentation attributes, computed style, deterministic checks, and stable-island-relative geometry. Dates and times plus their layout reflow are normalized away. PNG differences and raw dimensions are inspectable evidence only, and unequal image sizes are padded safely for the paired composite. An unnamed content target may disappear consistently when its stable region remains coherent; a named interaction is also governed by the interaction contract. Unrelated changes outside a bounded locus cannot prove a finding fixed.

Output defaults to a fresh `.idiom/reports/verify-<timestamp>/`. An explicit `--out` is the exact verify-owned directory and is atomically replaced on retry. It contains `before-after.md`, `report.html`, `attachments.json`, one `before-after-<state>-<viewport>.png` per referenced tuple (a state or viewport name with characters outside letters, digits, `.`, `_` and `-` is written as a sanitized stem plus a short hash, so each composite stays a single file in the output directory), and `current-a/` plus `current-b/` recapture artifacts. Both reports identify the declared grid selected for interaction coverage, retain finding-selected attachments, and show the historical baseline and current recapture commits; neither scope is presented as a fresh whole-flow review. The self-contained HTML embeds labeled before/after images and provides a presentation-only comparison slider plus the browser-native print/save action. Its content-security policy forbids external requests. The slider disappears in print while the static pair remains. Attachment kinds are stable and distinct: `idiom-before-after-001`, `idiom-before-after-002`, and so on in manifest order, plus `idiom-verify-report`.

Default verify outputs can be opened with `idiom report`. Custom outputs outside `.idiom/reports/` are intentionally not discovered; for the example above, open `.ab/idiom/report.html` directly in a browser.

Verification compares the interaction contract across **all declared flow tuples**, including states without embedded findings, using the same authorization and rename rules as the gate. Both fresh inventories must agree on role/name membership before a preserved contract or rename is trusted; unrelated prose or layout drift is not a contract change. Finding calibration and attachments retain their finding scope. MCP and repair-generated finding specs also retain authorization from the active build spec.

Exit `0` means the interaction contract is judged and the ordinary finding checks pass. Exit `3` means an unauthorized removal, missing historical inventory/coordinate, or A/B contract disagreement: reports and a not-judged receipt are published before returning. Removing finding blocks does not bypass verification. A spec with no finding blocks needs an explicit `--against <capture>` for the before inventory; without one, verify publishes an unjudged result with a remedy and starts no finding recaptures. Exit `1` names every reproduced finding, new deterministic blocker, or calibration/projection failure and points to the published report. Review and verification reports describe evidence and limits; they never calculate a score or grade.

For authorized repairs by the implementing caller: Fix the top three findings in rank order (function before appearance), re-run, and stop after three rounds, reporting what remains. One round is one repair batch followed by one check; the initial check is not a repair round. Stop earlier when nothing remains. Repair only within the caller's authorization; remaining blocking findings still withhold completion and do not permit suppressions. The verifier runs once and deposits a verdict.

The default gate fragment is `templates/autobuild.idiom.toml`. The optional finding-verifier recipe is `templates/idiom-verify/SKILL.md`; init offers it separately for projects using Idiom-originated tickets, with a detected flow and project paths, after exact-diff confirmation. Unsafe edits fall back to printing this full manual payload. Non-interactive `idiom init --yes` never modifies or installs Autobuild wiring.

## context

Everything above improves UI after it renders. `idiom context` is the other half of the loop: it emits the accumulated judgment as plain Markdown on stdout, sized to paste into any agent's context *before* it writes UI, so the same mistake stops being generated at all.

```sh
idiom context
idiom context booking
idiom context booking --project /path/to/app
idiom context --file src/app/booking/page.tsx
idiom context booking --max-bytes 6000
idiom context booking --require-rulings
idiom context booking --json
```

**Options.** `--file <path>` picks the flow a source file maps to, using the same route and import mapping as `idiom check --changed`; exactly one distinct flow wins and adds a `Mapped from <path>: states …` line under `Scope:`, while a global file, an unmapped file, a file reaching several flows, or any mapping failure gives the project-wide brief. A named flow wins over `--file`, and a path outside the project is an error. `--max-bytes <n>` lowers the byte ceiling to any integer from 6,000 to 12,000; when anything was dropped the brief ends with a `Full brief:` line naming the unbounded command. `--require-rulings` exits `2` when a named ruling is missing, and `--json` prints the brief and the ruling counts; both are described next.

### Rulings that cannot be read

`.idiom/ruling-names.json` names a ruling question when a review raises it. The brief compares those names with the rulings it can read, from the design file's blocks and the decision log, so losing one is not mistaken for having none. A name is in one of four classes:

| Class | When | In the brief |
| --- | --- | --- |
| read | its ruling is in the design file or the decision log | listed under `Recorded rulings` |
| open | not read, and the newest complete run of some flow still asks it | one line under `Scope:`: `Open ruling questions: <k> (<names>); answer with idiom ruling --decision <name>` |
| unconfirmed | not read, and only an older run asks it: it was answered elsewhere, or the question went away | a `Warning:` line before the title |
| missing | not read, and no run this checkout can reach asks it | the first lines of the output |

When any are missing, the output starts with these two lines, before `# Design brief`:

```text
3 rulings are named in .idiom/ruling-names.json, 1 could be read (design file: DESIGN.md, decision log: 0)
Missing: ruling-2, ruling-3
```

The first number counts read and missing rulings; open and unconfirmed ones are left out. Each list shows at most ten names. To fix it, run [`idiom ruling import`](#ruling) in the checkout that has the ruling blocks, commit `.idiom/decisions.jsonl`, and bring it here.

`--require-rulings` makes a build step stop on lost rulings: after printing the brief, it exits `2` with those lines and a `Fix:` line on stderr when any are missing. It exits `0` when no rulings are named, and open and unconfirmed names never affect it. It has three limits:

- A checkout with `ruling-names.json` but no reachable `.idiom/reports/` counts every unanswered question as missing, because nothing shows that it is still open.
- When the reports were copied along with `.idiom/`, a lost ruling reads as unconfirmed: a warning, exit `0`.
- A lost ruling that a new review raises again reads as an open question.

`--json` prints `{ interfaceVersion, flow?, brief, rulings: { named, read, missing: [], open: [], unconfirmed: [], designFile, fromDesignFile, fromDecisionLog } }`, where `named` is `read` plus the missing count and the lists hold every name. With `--require-rulings` it still exits `2`.

### What the brief contains

**Surface kinds.** After the floor, the brief adds a group for each [surface kind](configuration.md#surface-kinds) among the states in scope: `### On <kind> surfaces`, an `Applies to:` line naming the states (`<state>` in a flow brief, `<flow>/<state>` project-wide, or `every state in this scope`), then three to five floor lines for that kind, each naming its rules. Groups are ordered by how many states they cover. A brief mapped from `--file` narrows them to the mapped states, and a project-wide brief with no flows, or one whose manifests fail validation, has none. Each group fits whole or not at all; a group a lowered ceiling leaves out is named on a `Surface-kind lines omitted for: <kinds>` line.

It is offline, model-free, and read-only: no provider is constructed, no credential is read, `fetch` is never called, no browser or server is started, and neither checkout is written to. The only child processes are the same local Git topology query verify uses and, with `--file`, a `git rev-parse` for the repository root; their failure degrades rather than fails.

**Scope.** With no argument the brief is the complete project-wide view and reads no flow manifest at all, so it succeeds in a repository that has none yet. With a flow argument it validates exactly `.idiom/flows/<flow>.json` and requires the manifest's `id` to equal the argument; a missing, malformed, or mismatched named manifest fails with the usual project-relative diagnostic, and unrelated manifests are never read. An unknown flow is an error, never an empty under-scoped brief.

**Precedence.** The header's `Precedence:` line states the order an agent follows: this project's design law and recorded rulings, then its decisions (standing prohibitions, decided briefs, project rules), then the Idiom design floor, which applies only where the project is silent.

**Sections, in this fixed order.** `Recorded rulings`, `Design law`, `Standing prohibitions`, the conditional `Decided design briefs`, `Intended designs` (with a flow only), `Craft checks`, `Design tokens`, `Project rules`, `Accepted work not yet built`, `Product intent`, and finally `Idiom design floor`: Idiom's short floor of states and measured craft, each line naming the rules that check it (also shipped as the skill's `references/floor.md`). The design-law section carries the human-authored portion of `DESIGN.md`; appended ruling blocks are parsed into atomic rule/no-rule entries in the first section. Product intent carries `PRODUCT.md` unchanged. Parse section boundaries by scanning for these titles in order; the lines about [rulings that cannot be read](#rulings-that-cannot-be-read) can come before the `# Design brief` title. Output carries no invocation-specific data, so two runs over unchanged data are byte-identical.

**Intended designs.** A flow brief lists every state of the flow in manifest order as `- <state>: <source>` (several sources joined with `; `) or `- <state>: no design attached`, under a line naming [`idiom design show`](#show-the-design-for-a-state), so a build sees a missing design before it starts. Sources are read from the manifest only; nothing is rendered. A project-wide brief has no such section.

**Craft checks.** Only values this project configured: a line appears when its key is set under `checks` in `.idiom/project.json` (component sizes, spacing targets, the page frame, mirrored pairs, `minGap`, `centeringTolerance`, learned `controlGap`, `negativeSpacing`, `toolbarLayout` and `textCentering` laws, layout invariants), is configured by a law in `.idiom/learned.jsonl` (`idiom learn` records a law that equals the default there without editing `project.json`), comes from `.idiom/glossary.json` or the copy settings, or is a component size inferred from `DESIGN.md`. Being set or learned, not differing from the default, decides: a learned law that equals the default still shows. A project that configures none gets `No project craft values configured.` Generic craft (dead controls, contrast, glyph icons, invented content and the rest) lives once, cited, in the Idiom design floor, so it is not repeated here and never crowds the project's own law out of a capped brief.

**Standing prohibitions are project-wide.** A rule-scope rejection suppresses its fingerprint everywhere, exactly as review already treats it, so every active one appears in every brief regardless of the flow argument. Aliases are resolved across a lineage, and the latest rule-scope record for that lineage decides: a later rule acceptance removes the prohibition. The prohibited behavior is sourced from the lineage's *latest* finding — `Do not repeat this rejected pattern: <explanation>`, plus its `rule` (or `category`), the recorded reason or `No reason recorded`, the rejection count, project-wide applicability, and the *first* observed surface as provenance. A fingerprint is traceability metadata, never a behavior description: when a rejection has no finding artifacts anywhere, the entry degrades explicitly to `Do not reintroduce the standing rejected pattern identified by fingerprint <fingerprint>; descriptive finding evidence is unavailable.`

**Rules and accepted work.** With no flow, every rules-file override is included in file order with its complete match annotated, so a `flow` constraint stays visible. With a flow, global overrides plus overrides whose `match.flow` equals that flow are included. Accepted findings follow the same split. Accepted work uses ticket-emission eligibility: a lineage accepted at its latest occurrence, minus anything `verified-fixed` or resolved to a `done` tracker ticket. `triage`, `ready`, `doing`, `verify-failed`, and unresolved checkpoints stay visible.

**Design tokens** lists each configured custom property as `--name: authored value`, sorted by name, parsed by the same loader the token-drift check uses. When `design.tokensFile` is not configured the section says so explicitly, so an agent knows token coverage is unavailable rather than assuming there are no tokens. A configured path that is absolute, escapes the project, cannot be read, cannot be parsed, or declares no custom property fails with the existing diagnostic; so does a malformed `project.json`, `rules.json`, `decisions.jsonl`, or reviewed `findings.json`, and a missing configured `DESIGN.md`/`PRODUCT.md`.

**Size ceiling.** A brief never exceeds **12,000 UTF-8 bytes** (or the `--max-bytes` value). The Idiom design floor (about 4 KB) is reserved whole before anything else and is never truncated. Headers, every unavailable-evidence marker, and every section heading are reserved next; content is then allocated as recorded rulings and standing prohibitions, design law and craft checks, design tokens and project rules, accepted work, and finally product intent. Rulings are atomic and outrank replaceable prose, so a long law cannot hide its recorded resolutions. Truncation happens only at complete-entry and line boundaries: a ruling or prohibition is never split and neither is a multi-byte character. Whatever did not fit is reported in place, for example `(37 further lines omitted to stay within the 12000-byte ceiling)`.

**Evidence resolution across checkouts.** The brief resolves the tracked `.idiom/finding-names.json` registry alongside two gitignored stores, all through the same Git-topology boundary: the current checkout plus, from a linked worktree, the primary checkout. `.idiom/reports/` supplies the finding evidence that makes a prohibition behavioral; `.autobuild/tickets/` supplies the tracker state that tells built work from open work. Registry entries are unioned with the current checkout's names winning, so every rendered reference uses the same canonical name. The project's own report root wins on a run collision, and `context` writes to neither checkout. When a store is unreachable the brief still emits, marked:

- `Review evidence: unavailable in this checkout` — prohibitions fall back to the degraded fingerprint form and no accepted work can be listed.
- `Tracker state: unavailable in this checkout` — listed entries may already have been built.

The markers are independent; either can appear alone. Both mean the same thing — the store is absent from every checkout searched — and both are derived the same way, by probing for the root rather than counting what it holds. A store that exists but holds no run, and a tracker root that exists but holds no matching ticket, are genuine answers and are never marked.

**In a plain interactive session**, run the command and use its output directly:

```sh
idiom context booking
```

**In an Autobuild implement flow**, hydrate the phase first, then capture the brief as implementation context. Redirection is owned by the caller — the command only writes to stdout:

```sh
ab context
idiom context booking > .ab/design-brief.md
```

That worktree is exactly the case both primary-checkout roots exist for. A linked worktree materializes tracked files only, so it has neither `.idiom/reports/` nor `.autobuild/tickets/`: without the report root every prohibition would collapse to an opaque fingerprint, and without the tracker root every already-built ticketed finding would be handed to the implementer as outstanding work.


<a id="intended-designs-html-and-figma"></a>

## Intended designs

```sh
idiom design add <state> <source> [--flow <id>] [--name <name>] [--viewport <name>] [--query <query>] [--hash <hash>] [--steps <file.json>]
idiom design show <state> [--flow <id>] [--viewport <name>] [--require] [--json]
idiom review --page <url> --design <source> --deterministic-only
idiom decide --finding <id> --choose <reference>
```

For a worked example, matching, tolerances and auth, see the [design comparison guide](design-compare.md).

`<source>` accepts local HTML files/directories, public HTML prototype URLs and
local PNG/JPEG/WebP images (download remote images first). Live sites use a flow
state's `"design": { "site": "https://example.com/checkout" }`; this object is not
a `design add` argument. `<source>` may also be a Figma frame URL (`https://www.figma.com/design/<file>/…?node-id=…`,
from right-click → Copy link to selection). Without `--name`, `design add` replaces
the state's design with that one source; with `--name`, it adds or replaces that
named reference and keeps the others, so a state can carry, for example, a Figma
frame and an HTML prototype. `--viewport` limits a reference to one project
viewport. See [configuration](configuration.md#figma-frames) for the token, the
pinned cache and viewport selection.

`--query`, `--hash` and `--steps` choose which view of a board is compared, so
several states can use one file. `--query "start=templates"` and `--hash <hash>`
open a local HTML design at that URL query and hash (URL-encoded; a leading `?` or
`#` is dropped). `--steps <file.json>` reads a JSON array of [web steps](configuration.md#steps),
such as `[{ "action": "click", "selector": ".tab-templates" }]`, relative to the
command's working directory and stores them in the flow. They run on the design
page after it loads and before it is compared; they do not apply to images or
Figma frames. A failed step reports the reference as
[not rendered](design-compare.md#when-a-design-reference-does-not-render). See
[one board file in several views](design-compare.md#compare-one-board-file-in-several-views).

`capture`, `review`, `check` and `verify` accept `--refresh-design`, which
refetches pinned Figma frames instead of reusing
`.idiom/designs/`. Verify refreshes only before its first recapture, so both
recaptures compare against the same frame. Outside a configured project,
`idiom quick <url> --design <source>` compares exactly one page against an image,
HTML, Figma or live-site source; quick has no refresh flag. `fix` always uses
the pinned cache so a repair loop's reference cannot move under it.

When a state's references disagree with each other about a matched element, the
finding is an `idiom:design-decision`: it shows each reference's value beside the
build and says which one the build matches. It is never a defect against either
reference. `idiom decide --finding <id> --choose <name>` records the intended
reference (the interactive prompt offers the names too). From then on the
`design-drift` check reports that element and property only against the chosen
reference, in every review, check and verify run. `--choose` is valid only for
design decisions and cannot be combined with `--accept`, `--reject` or `--group`.

`design add` updates only an authored state's `design` field in its original JSON
manifest. Use `--flow` for repeated state IDs. A generated route/page/combination
needs an explicit authored state to attach its own design. Repeating an assignment
is a no-op. Local paths are relative to the command's working directory and stored
relative to the project root when possible. Flow declarations resolve from the
project root. `review --page --design` resolves from the invocation directory;
`--design` without `--page` is rejected with configuration guidance.

Sources are a standalone `.html`/`.htm` file, a directory of exported HTML and
assets, or an absolute HTTP(S) HTML prototype URL without credentials. A directory
uses `index.html`, otherwise its sole top-level HTML file; ambiguous entry points
fail with a candidate list. Local assets are served from the file's containing
folder, or the selected directory. No build or dependency install runs for exports.

Accessible Claude Design/artifact shares use rendered preview discovery: a single
visible iframe (including `srcdoc`) or explicit `rel="preview"` link is opened as
the design page. The editor/share shell is never the comparison target. Restricted,
expired, login-only, missing or ambiguous previews fail with an export-HTML remedy.
No private API, account integration or share-ID-to-URL conversion is used. The generic
resolver is deliberately conservative; it does not promise that every provider
wrapper exposes a usable preview. Claude documents [exports](https://support.claude.com/en/articles/14604416-get-started-with-claude-design)
and [sharing/access](https://support.claude.com/en/articles/9547008-share-artifacts).

Capture first, then `idiom review <flow> --from <run-id> --deterministic-only` to
compare saved evidence without reopening the source. The report shows labeled
Design / App capture full views even when no drift is found. Findings carry both
property values, a match method and a proposed fix with paired crops; Markdown and
JSON retain this evidence too. To accept an intentional departure, use the normal
`idiom decide` rejection/suppression decision for the finding. Comparison never
edits application code or the reference.

### Show the design for a state

`idiom design show <state>` gives whoever builds a state its intended design,
without access to the design file. It starts a browser but no app server, and
runs no check. For each design reference of the state it prints:

- the source with its query and hash, and how many steps reach the view;
- `renders from`, the folder the board is served from, and `open`, the file with
  its query and hash. A URL or live site has neither;
- the viewport's name and size, and the colour scheme;
- the path of the board image, and whether it was `rendered now` or `reused`;
- the controls the board draws, in document order.

```text
Design for studio/styles
design: designs/styles.html?view=panel
  renders from: /app/designs
  open: styles.html?view=panel
  viewport: desktop 1440x900, light
  image: /app/.idiom/designs/rendered/studio/styles/design/desktop/board.png (rendered now)
  controls:
    1. radiogroup "Icon style", 2 options
       - radio "Outline" · tooltip "Outline icons" · icon outline 14×14 · selected
       - radio "Filled" · tooltip "Filled icons" · icon filled 14×14
    2. button "Save" · component Button, variant primary, size md
Compare this state: idiom check studio --states styles
```

**Options.** `--flow <id>` picks the flow when a state id repeats.
`--viewport <name>` renders at that project viewport; otherwise it is the
reference's own viewport, the one nearest a Figma frame's width, or the first the
state is captured at. `--json` prints:

```json
{
  "interfaceVersion": 1,
  "state": "styles",
  "flow": "studio",
  "references": [
    {
      "name": "design",
      "source": "designs/styles.html?view=panel",
      "kind": "file",
      "renderRoot": "/app/designs",
      "entry": "/app/designs/styles.html",
      "viewport": { "name": "desktop", "width": 1440, "height": 900 },
      "colorScheme": "light",
      "image": "/app/.idiom/designs/rendered/studio/styles/design/desktop/board.png",
      "rendered": "now",
      "controls": [
        {
          "role": "radiogroup",
          "name": "Icon style",
          "options": [
            { "role": "radio", "name": "Outline", "tooltip": "Outline icons", "tooltipSource": "title", "icon": "outline", "iconSize": { "width": 14, "height": 14 }, "selected": true }
          ]
        }
      ]
    }
  ]
}
```

`steps`, `controlsOmitted` and `controlsNote` appear when they apply.

**Control facts.** Only visible controls are listed, up to 200 per reference.

| Fact | Where it comes from |
| --- | --- |
| `role`, `name` | The declared or native role, and the accessible name (empty when the board gives none) |
| `text` | The painted text; the text form leaves it out when it equals the name |
| `tooltip` | `title`, else `aria-description`, else the elements `aria-describedby` names; `tooltipSource` says which |
| `icon` | When the control's only visible content is one `svg` or `img`: `data-icon` on the control or the graphic, else the graphic's label, title or alt text |
| `iconSize` | The rendered width and height in CSS px of the one `svg` or `img` the control draws, also beside visible text |
| `component`, `variant`, `size` | The control's own [component marker](design-compare.md#check-design-system-components) in a local HTML board |
| `options`, `selected` | The options of a `radiogroup`, `tablist`, `listbox`, `toolbar` or `select`, in order |

Sibling controls with the same role and no group role are listed as one `group`
with `"inferred": true` when at least one of them carries `aria-pressed`,
`aria-checked`, `aria-selected`, `aria-current` or is checked. When several carry
such a state, siblings without one are left out of the group. A plain row of
actions, such as Cancel and Save, stays separate buttons. Images and Figma frames
have no markup to read, so they list no controls.

**Where renders are kept.** Images go to
`.idiom/designs/rendered/<flow>/<state>/<reference>/<viewport>/board.png`; the
folder ignores itself in Git. A render is reused until the reference, viewport,
capture settings, `design.componentMarkers`, Idiom version or a file in the board's folder changes (the
folder scan covers 2,000 files and skips `node_modules` and dot-folders). A Figma
frame is reused while its pinned version stays the same. URL and live-site
references render every time, because Idiom cannot tell whether they changed. If
a local board loads something from the network that changed, delete its folder to
render it again.

**Exit codes.** A state with no design prints
`no design attached to <flow>/<state>` with the `idiom design add` command and exits 0; `--require`
exits 2 instead. A reference that
[did not render](design-compare.md#when-a-design-reference-does-not-render)
exits 2 with the first failed script, stylesheet, page error or step.


## Finding basis, severity gates and acceptance verification

`check`, flow `review --since-baseline`, and single-flow/whole-product `sweep` severity gates count measured and observed findings by default. Add `--fail-on-judged` to include judged suggestions, including deferred current suggestions; `--fail-on never` disables severity gating. Flow baseline storage continues to classify deterministic occurrences only: opted-in judged suggestions are current critique, not baseline regressions. Page review retains its existing severity-option restriction. Advisory design review remains non-gating. Configured published-budget failures remain an independent review gate even with `--fail-on never`.

Every verify finding includes `acceptance: { contract, status, reason }`. For new executable rule contracts, **passed** maps to fixed, **failed** to reproduced, and **not-recheckable** to unverifiable. Missing/ambiguous targets, incompatible settings, disabled checks and incomplete evidence cannot prove a pass. The existing rules evaluate both captures; A/B disagreement prevents proof. Cross-tuple contracts select their recorded sibling coordinates.

Manual judged or historical model acceptance reports not-recheckable because human prose was not machine-proven, while existing calibrated visual-locus comparison still determines fixed/reproduced. Historical deterministic acceptance similarly reports not-recheckable while preserving coordinate-scoped legacy fingerprint verification. A changed visual locus or disappearing legacy fingerprint can therefore still produce a passing verification. `verification.kind: manual` remains unverifiable. Overall success still requires every finding verdict to be fixed and no new blockers; informational acceptance status adds no separate universal gate. Calibration, platform, design-reference, source-pinning and full-flow regression guards continue to apply. Reports and CLI show each acceptance reason, including when a global diagnostic prevents safe evaluation.

Informational findings (`info`) remain visible in check, review, sweep, JSON and
hosted reports, including baseline comparisons. They contribute zero blocking
findings and never fail severity gates, including `--fail-on-judged`. The
`--fail-on` choices remain `blocker`, `major`, `minor`, and `never`; there is no
info threshold. Digest alerts and counts omit effective info findings.
