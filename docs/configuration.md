# Configuration

What to write in `.idiom/project.json`, flow files, `.idiom/glossary.json`, `.idiom/baselines/`, `autobuild.toml` and the GitHub workflow. How to run each command is in [commands.md](commands.md). When something won't run, see [Troubleshooting](troubleshooting.md); terms are defined in the [Glossary](glossary.md).

## Overview

Every top-level area of `.idiom/project.json`, its purpose and the default to know. `idiom init` writes a working file, and the full field list is in [schemas.md](schemas.md).

| Area | Purpose | Notable default | Details |
| --- | --- | --- | --- |
| `version` | File format version | Always `1` | [schemas.md](schemas.md) |
| `app` | App name and framework (`nextjs` or `other`) | Required | [schemas.md](schemas.md) |
| `server` | How to build, start and reach the app | `startupTimeoutMs` 60000; free port per capture | [Project file](#project-file) |
| `viewports` | Screen sizes every state is captured at | desktop 1440×900, mobile 390×844 | [Project file](#project-file) |
| `surfaces` | Ordered inventory of product areas flows cover | `[]` | [Project file](#project-file) |
| `colorSchemes` | Color schemes to capture | `capture.colorScheme` only | [Capture settings](#capture-settings) |
| `capture` | Locale, scheme, motion, timing and filmstrips | light, reduced motion, 30-minute budget, 4 lanes | [Capture settings](#capture-settings) |
| `design` | PRODUCT.md, DESIGN.md and design tokens | `PRODUCT.md`, `DESIGN.md`; no tokens file | [token-drift](rules.md#token-drift) |
| `baselines` | Baseline directory and safe dirty-path exclusions | `.idiom/baselines` | [Baselines](#baselines) |
| `agent` | Claude Code UI-edit reminders | Plugin reminders on; built-in UI file patterns | [Claude Code reminders](mcp.md#claude-code-reminders) |
| `checks` | Per-check settings, the probe, the build gate and the turn-end check | Most rules on; probe on for web flows; turn-end check on | [Checks](#checks) |
| `coverage` | Routes `idiom coverage` leaves out | None excluded | [Coverage](#coverage) |
| `brief` | Reference products and brief template | No references | [Briefs](#briefs) |
| `findingNames` | Whether a worktree consults the primary's names | Shared with the primary checkout | [Finding names](#finding-names) |
| `buildRuns` | How many check runs from linked worktrees the primary checkout keeps | Newest 30, last 14 days, 4 GB in total | [Build runs](#build-runs) |
| `attribution` | Ticket-id pattern for a new finding's likely cause | `[A-Z]+-\d+` or `file-\d+` | [Attribution](#attribution) |
| `nightly` | What `idiom nightly` files: severity, labels, proposal directory, triage state; the base its checkout must match, and whether a stale checkout is checked | `major`, `["idiom"]`, `.idiom/reports/nightly`; base the remote HEAD; a stale checkout is checked but files nothing | [Nightly](#nightly) |
| `learn` | Whether `idiom learn --corrections` learns from your edits of verified agent UI changes, and extra agent authors | Off | [Learning from corrections](#learning-from-corrections) |
| `escalations` | Whether `idiom watch` answers Autobuild design escalations precedent settles | Off | [Escalations](#escalations) |
| `unattended` | Where nightly, the gate and the verify step file their setup breaks | tracker `auto`, labels `["idiom", "idiom-condition"]` | [Unattended conditions](#unattended-conditions) |
| `updateCheck` | The once-a-day check for a newer release | On | [Update check](#update-check) |
| `report` | Reports to the Idiom maintainers | Off until you answer yes | [Reports to the maintainers](#reports-to-the-maintainers) |
| `reportId` | The anonymous project id those reports carry | Written when reports are turned on | [Reports to the maintainers](#reports-to-the-maintainers) |
| `model` | Provider, model and fallback for the optional critique | Required; `claude-code` in new projects, at most 5 findings, no fallback | [review](commands.md#review) |

Outside the project file: [flows](#flows) in `.idiom/flows/`, [rules overrides](#rules) in `.idiom/rules.json`, the copy glossary in `.idiom/glossary.json`, [Autobuild](#autobuild) wiring in `autobuild.toml`, and the [GitHub Action](#github-action) workflow.

## Project file

Edit the generated `.idiom/project.json` so its server contract starts this application. At minimum, customize these exact fields (and choose a free port):

```json
{
  "surfaces": [
    { "id": "home", "name": "Public home page" }
  ],
  "server": {
    "build": "npm run build",
    "start": "npm start",
    "readyUrl": "http://127.0.0.1:3000/",
    "port": 3000,
    "env": {},
    "startupTimeoutMs": 60000
  }
}
```

The configured `port` is a template, not a pin. Each capture serves the application on a free port of its own and passes it as `PORT`; the configured port is swapped, as a whole number, into `readyUrl`, `server.env` values, the `build`/`start` commands and every state URL, so two captures of the same project (two worktrees, or a capture beside a running benchmark) never collide. Read `PORT` in your start command (most dev servers already do). To choose the port yourself, pass `--port <n>` to `capture`, `check`, `sweep` or `baseline record`, or set `IDIOM_PORT` (the only way for `verify` and `explore`). An application that cannot take a port sets `"fixedPort": true` in `server` and is served on `port` exactly as configured; `--port` or `IDIOM_PORT` naming another port is then an error.

To capture a dev server that is already running instead (a build loop, an agent session), set `"reuse": true` in `server` or pass `--reuse-server` to `check`. When the ready URL answers 200 within two seconds, capture uses that server at the configured origin and never builds, starts or stops it; the timing line reports `build reused, server start reused`. Otherwise the capture starts its own server as usual. The server at `readyUrl` is captured as-is: make sure it serves this checkout. `idiom check --gate` verifies reuse against `server.production.distDir/BUILD_ID` when it can ([commands.md](commands.md#gate-a-build)). `server.reuse` has no default and is not part of any baseline or capture-settings identity.

Before starting the application, Idiom checks the ready URL: if anything already answers there, the capture stops with `server failed to start: port <port> in use — <readyUrl> already answers`, followed by `cannot start application server: <readyUrl> already answers — port <port> in use by another process`, instead of capturing a server it did not start. Any server that exits or never becomes ready ends the run the same way: a first line (after `check`'s [`tested:` line](commands.md#which-commit-was-checked)) `server failed to start: <exit/signal or timeout> — <last stderr lines, redacted>`, the existing detail, a `Fix:` line, and exit code `2` (see [Exit codes and setup failures](commands.md#exit-codes-and-setup-failures)). Run `idiom doctor [flow]` to boot the server once with these settings and see which step fails. Console, DOM and accessibility evidence is recorded against the configured origin, so finding identity, decisions and baselines do not change with the port; each tuple's metadata keeps the origin actually served and records the configured one as `canonicalOrigin`.

`viewports` lists the widths every flow is captured at (default: `desktop` 1440×900 and `mobile` 390×844). When they jump from a phone (narrower than 640px) to a desktop (1200px or wider) with nothing in between, `idiom init` and `idiom init --validate` suggest adding a tablet viewport such as `{ "name": "tablet", "width": 768, "height": 1024 }` (or 1024 wide). It is a suggestion only: the defaults do not change and readiness is unaffected.

`surfaces` is an ordered project-wide inventory. Each flow in an opted-in
project names the surface it captures. Idiom can then distinguish the surface
judged by the current review, surfaces governed by other flows, and declared
surfaces no flow governs. Existing projects may leave `surfaces: []` (or omit
the defaulted field); their capture, review, verify, and report behavior stays
unchanged and flows need no `surface` field.

### Capture settings

`capture.hostPressureThreshold` is an optional finite positive ratio, default **1.5**. A run records host load at start/end and logical cores. Pressure means either 1-minute load divided by cores is strictly above this ratio, or the app's ready URL ends strictly more than **10 times** slower than its successful start measurement. Ready measurements use the effective server address, HTTP 200 and a 2-second deadline; failed/unsupported signals are unavailable, not zero. Electron has no HTTP ready measurement. Persistent navigation/readiness timeouts on a busy host defer `check` with exit 3; see [commands](commands.md#exit-codes-and-setup-failures).

`capture.maxFullPageHeight` is an optional positive integer in **CSS px**, default **16000**. Full-page screenshots capture at most this height, including tiled captures at device scale 2. The document is not resized; reports name cropped states and record original height as `croppedFromHeight`. Elements beyond the image have no screenshot crop. Viewport-only screenshots are unchanged.

Each web or Electron state may set `screenshotTimeoutMs`, an optional positive integer in **milliseconds**. When omitted, the default shared screenshot allowance is **`min(120000, 30000 + 30000 × (tileCount − 1))` ms**: 30000 ms for one shot, 120000 ms for four tiles, and still 120000 ms for larger captures (for example, 100 tiles). The count is the actual number of screenshots after the full-page height cap and device scale are applied, not the uncropped document height. Viewport, component-root and untiled full-page captures (including the oversized-memory fallback) count as one shot. Quick review uses the same default.

An explicit `screenshotTimeoutMs` sets one **fixed allowance shared across all tiles**, even when it is 30000 or exceeds the default 120000 ms ceiling; it is neither scaled nor capped. The policy applies to both the tuple screenshot and diagnostic full-page screenshots. Measurement happens before the screenshot deadline starts. A screenshot starts only with at least 10000 ms of the allowance left (or the whole allowance when it is smaller). Once a tiled screenshot has started, each later tile is attempted while at least 1000 ms is left. A shot or tile that runs out is recorded as a failed capture, `screenshot out of time`, and the run continues. Navigation retries do not double it. Operational pressure/deadline settings, including the computed allowance, do not change settings, baseline or successful finding identities; explicitly changing the height cap changes image evidence identity.

Web capture records filmstrips by default. Configure them under `capture`:

```json
"filmstrips": {
  "enabled": true,
  "offsetsMs": [0, 50, 100, 200, 400, 800],
  "actions": ["#open-panel", "load"]
}
```

`actions` defaults to `[]`: retain pixels only for actions linked to temporal findings. A CSS selector explicitly retains every measured activation of that control, including hover and held replay; `load` requests the initial navigation. These requests use the existing guarded execution and budgets. `offsetsMs` must start at zero, strictly increase, contain 1–16 nonnegative integer milliseconds, and end at or before 5000ms. A separate settle frame is always included. Set `enabled: false` for diagnosis or paired cost measurements. Quick review uses the default configuration.

Zero is actual input dispatch, after actionability waits and scrolling; load uses the navigation time origin. Settle is the original rule observation boundary, with an explicit unsettled flag at a deadline. Selected actions stay visually observed through the last offset before another action or restore. This tail does not extend rule windows. Unchanged compositor frames may be reused with their original timestamps; unobserved slots, interrupted documents and known timing misses beyond 35ms are marked unavailable.

Frames use a fixed viewport-relative region containing the effect and moved elements, padded by 24 CSS pixels, with the viewport as fallback. Contact sheets keep every requested column, label sampling times and outline subjects at their measured positions. Each sheet is capped at 4096×1536 pixels and 4MiB encoded PNG; image cells scale uniformly. Transient compressed buffers are bounded to 16MiB per action and 64MiB per collector/capture lane. Decoding rejects images above 16 million pixels. Filmstrips are web-only; Electron and design-reference capture keep their existing behavior. Historical runs without filmstrips remain readable.


The interaction probe is on by default for web flows; `checks.probe.enabled: false` turns it off, and a state's `probe: false` turns it off for that state. It runs once per state at its first selected viewport, preferring that viewport's light coordinate regardless of scheme declaration order. If light is excluded, it uses the first selected scheme without capturing an extra page. Set `checks.probe.everywhere: true` to probe every enabled selected coordinate; this setting alone never enables probes or overrides a state's `probe: false`. Probe evidence belongs only to its executed coordinate. A failed designated capture leaves its probe unavailable; sibling tuples do not retry it. Electron interaction probing remains unavailable.

The probe has hard wall-clock budgets. `checks.probe.controlTimeoutMs` defaults to **5000ms** per attempted control, including explanation sampling, the click, its effect window and the cheap restore check. Full replay has its own restore deadline (the larger of the control budget and 15 seconds, bounded by the state's remaining flow share); its expiry is reported as `timed-out: restore` on the control that needed it. The effect window ends after about 150ms with no DOM, URL, focus or network activity, capped by `checks.probe.waitMs` (default 350ms). Tooltip explanation sampling retains its independent hover/focus windows.

`checks.probe.stateTimeoutMs` defaults to **60000ms**. Web capture sizes one aggregate flow allowance from the wall clock. The run aims to finish within the flow target, `checks.probe.flowBudgetMs` (default **400000ms**, 400 seconds), keeping 20 seconds for merging, artifacts and checks. `idiom check --probe-budget <ms>` overrides it for one run. Probing may use the time left before that target on every capture lane, measured when each probe round starts. A round gives each state at most this duration, and the first round always gets at least this duration per lane. Later rounds run while unfinished work and wall time remain. Each round divides its allowance in proportion to assigned control counts, with one unit for a state's enumeration bookkeeping when it has no assigned controls. No state's share runs past the target. A finished state returns unused time to unfinished states, extending running deadlines as well as queued shares. Ordinary nested menu, panel and tab items have an additional cap of a quarter of their state's current share; they still count toward the flow allowance. In a planned flow, nested check candidates (the ranks below) are bounded only by the state deadline. This cap prevents nested work from consuming the whole share. Discovery follows at most three reveal steps and 20 controls per revealed surface. Standalone library probes without a flow allocation retain a per-state deadline. Expired attempts retain their selector and partial effects with `status: "timed-out"`, `timeoutScope` and a `skipped` reason. Their incomplete evidence cannot establish dead controls or duplicate entries. A timed-out page is retired; later assigned controls replay on a replacement. Native dialogs, print, file choosers, downloads and popups are suppressed throughout probing, and the mutation guard covers both the page and its context, including a popup's first request. Only declared state replay may send mutating requests.

When a fresh capture's probe reaches none of its in-scope candidates and the run recorded host pressure, `idiom check` waits for the host's 1-minute load per core to fall to `capture.hostPressureThreshold` (default 1.5), polling every 5 seconds for at most `checks.probe.idleWaitMs` (default **60000ms**), then captures the flow once more and reports that run. It says it waited and retried, with the load before and after. If the probe still reaches nothing, or there was no pressure to wait out, the flow is unjudged (exit 3, like a deferral; `--deferred warn` passes it with a warning) and the probe-dependent rules are listed as not judged. `checks.probe.idleWaitMs: 0` turns off the wait and retry; the flow still reads unjudged. Like `flowBudgetMs`, it is scheduling and excluded from the captured-settings identity.

`checks.probe.flowBudgetMs: 0` (or `--probe-budget 0`) sets no flow target. Each state probes until its controls are done, including nested menu items and held replays: `stateTimeoutMs`, the nested-menu cap and the held-replay reserve no longer apply. Per-control timeouts, `maxControls`, repeated-row sampling, intent and destructive skips, and `capture.maxMinutes` still do. A state that is still probing near the end of the capture lifetime stops there, and its remaining controls are reported `not reached: capture.maxMinutes`. For very large apps, raise `capture.maxMinutes` with it.

Probe coverage is always reported. `idiom check` prints one line per probed state: completed, timed out and not-reached counts, skipped controls when there are any, and the most common not-reached reason. It adds a warning when more than 10% of the run's probe candidates were not reached. `report.md` and `report.html` carry the same counts under **Interaction probe**, and `--json` and MCP `idiom_check` include them as `coverage.probeCoverage`, with the target that applied (`flowBudgetMs`, also recorded in `run.json`).

After the clicks, the probe runs a **held replay** of every probe click and web step whose action sent fetch, XHR or document requests (web steps first, at most six per state). Each replay restores a fresh copy, repeats the action and holds its same-site fetch/XHR requests (and a full-page navigation) for `checks.loading.delayMs` (default **1500ms**; it must exceed `checks.progressWithinMs`) to see what a user on a slow network sees. Held requests then go through the same mutation guard as any probe click, so the replay never sends a request the probe would not; for a pending non-safe request it activates the trigger once more and records any duplicate, which is aborted. Each replay costs about one restore plus `delayMs` and its settle, counted against the state's probe budget. While a replay that will run is pending, the clicks stop when less than the smaller of 30% of the state budget and two replays' worth remains, and never less than one replay's start (3 × `checks.loading.delayMs` + `controlTimeoutMs` + its restore, as measured in the state, else the time the state took to reach) plus one slowest click (`controlTimeoutMs` + `waitMs`); the controls left are reported `not reached: held replay reserve`. The state budget is the time the state has left after setup. A budget too small to start a replay at all keeps no reserve, so its clicks use the whole budget, and the reserve is dropped once a replay can no longer start. A web step whose replay the flow already holds, or another state runs, keeps no reserve. While a full restore is pending before the next click, the reserve grows by that restore's measured cost (before one is measured, the time the state took to reach). A replay that still does not fit is noted in coverage, never timed out. The replays feed `loading-state-missing` and `double-submit`.

Restoring between controls is cheap when it can be. The probe moves the pointer off the page and compares a state fingerprint (URL, scroll, revealed regions, element count, text, state attributes including `class` and `data-*`, form values, and which elements render; hover tooltips excluded) with the baseline. Equal means the next control runs without a reload. Otherwise it tries blur, Escape and a visible close control in a newly revealed region, and gives transient classes another moment to revert. It fully replays the state when the ladder cannot recover the baseline. Navigation, popups and retired pages always require replay. Escape and close clicks keep the mutation guard active.

All designated states are enumerated before probing begins. Within a viewport and color scheme, controls are identified by role, accessible name, region and selector signature (an authored `id`, otherwise their own and their parent's tag and classes). Each unique control is assigned to exactly one state, preferring states without a blocking modal, then those with the least assigned work. States probe in parallel in fresh contexts at `capture.concurrency`; their results merge afterwards. Other states copy the completed result using their local selector and `reusedFrom: "<assigned state id>"`, which may name a later state. When an assigned state ends with a control unprobed, or with nested items cut off by the nested-menu budget, the control goes back to a flow queue. The next round hands it to another state that shows it. Each state is offered a control at most twice and never again after attempting it. Rounds continue while unfinished work and wall time remain. A control is reported unreached only when no state that shows it can still run it: `not completed in any state that shows it (tried …)`, `flow probe time exhausted` or `timed out at state …`. Per-state dead-control, duplicate-entry and unexplained-control checks still receive every control in their view.

The probe's own check candidates run first, ranked across the flow before any ordinary control. First come controls whose accessible name occurs on another surface (duplicate-entry candidates). Next are glyph and icon-only controls (unexplained-control candidates), together with controls that declare a popup (`aria-haspopup`), whose revealed items are reached only through them. Then text-labeled buttons and menu items without an href that are not form submits (dead-control candidates). Qualifying controls in repeated rows follow the singletons. Within a rank, a state's own controls precede shared ones. Newly revealed controls use the same priorities. Ordinary repeated rows, swatches and specimen groups get their first two controls sampled; the rest are `not-reached: repeated-row sample`. Sampling never removes a check candidate. Distinct navigation and menu actions are preserved, and separate named regions have separate sample groups. `checks.probe.maxControls` counts assigned attempts. Every unattempted candidate has `status: "not-reached"` and a `skipped: "not reached: <reason>"`, including flow budget share, nested-menu budget or limit, repeated-row sample, modal blockage, an incomplete assigned state or `checks.probe.maxControls`.

`capture.animationSettleMs` defaults to **1500** milliseconds and accepts finite nonnegative values; `0` disables the extra wait. After the state's existing `settleMs`, web and Electron capture wait for running or pending finite animations and transitions to finish naturally, including chained effects, under one deadline. Static pages incur no fixed delay. Paused and infinite effects do not block capture. Unsupported animation enumeration is a no-op. Effects still at opacity zero after the bound are observed as unpainted. Evidence screenshots allow unresolved animations rather than fast-forwarding them; animated tuples do not reuse an earlier screenshot.

`capture.concurrency` defaults to **4** (1–8). Evidence collection uses one lane per viewport and color scheme, with states in flow order within each lane. The later probe pass uses independent state lanes at the same concurrency. Every capture and probe state gets a fresh context, navigation and settle. Results, timings and reports retain the original tuple order. `IDIOM_CAPTURE_CONCURRENCY` overrides the setting for one run, as a diagnostic (for example `1` for sequential execution).

`capture.maxMinutes` defaults to **30** (finite positive fractional minutes are allowed). This single budget covers the complete capture, including setup/build, readiness, launch, measurement, tuples, artifact publication and teardown, with or without probing and for web or Electron. Expiry fails with the state, viewport, scheme and step in progress (`pending` coordinates during setup). Resource cleanup has at most **5 seconds** of additional grace after the deadline. Zero never means unlimited. The expiry message also names the slowest steps so far (each tuple's capture, probe, artifact writing and secret scan), and the interrupted run's `run.json` keeps them. A baseline capture that stops on this budget, or is interrupted, keeps the tuples it finished: continue it with `idiom baseline record <flow> --resume` ([baseline](commands.md#check)).

`capture.stateMaxMinutes` sets an optional limit per state; it is off by default. A state's clock runs only while some of its own work (a tuple's capture or probe pass, or a design reference) is in flight, so time it spends queued behind other states is not charged to it. A state that exceeds it fails alone: each of its tuples fails at stage `state-budget`, with a message naming the state, the limit and the step that was running, and the rest of the run continues. These states are errored and unjudged (exit 3 when nothing else blocks), never waived by `--deferred warn`; they produce no `missing-state` finding. An automatic best-effort watchdog also expires the longest-running active state when V8 heap use exceeds 85% of its limit, using the same diagnostic stage with an explicit heap reason. It cannot preempt synchronous allocations or guarantee prevention of every out-of-memory death. `baseline record` records the other states and names the failed one; a resumed capture captures it again. It is scheduling, like `maxMinutes`, so it does not change a run's capture settings identity.

Color scheme is an opt-in capture axis. `colorSchemes` defaults to the existing `capture.colorScheme`, and a flow may narrow it with its own `colorSchemes` list. Each selected state is captured at every selected viewport and scheme. The scheme is applied through Playwright's `prefers-color-scheme` emulation; `capture.colorSchemeAttribute` can additionally name an HTML attribute such as `data-theme`, whose value is set before application scripts run. `idiom validate` prints the effective schemes for every flow. If a complete multi-scheme capture renders one declared scheme identically to the preceding declared scheme across the full stable semantic profile, review emits a `missing-state` blocker naming the inert scheme.

Some apps turn their own motion off when `navigator.webdriver` is true, so captures of them never see the animations a person sees. With `checks.automationSniffing` on (the default), capture masks the markers for you: `navigator.webdriver` reads `false` in every page and frame of the capture, including probe replays, the user agent and `navigator.userAgentData` brands name Chrome rather than `HeadlessChrome`, and a page script that reads or names them is an [`automation-sniffing`](rules.md#automation-sniffing) finding. `capture.hideWebdriver` wins when set: `true` masks `navigator.webdriver`, `false` shows the real value (reads are still recorded); a flow's own `"hideWebdriver": true` (or `false`) sets it for that flow alone, whether its states are routes, pages or steps. With `checks.automationSniffing.enabled: false` and no `hideWebdriver`, capture shows automation as before. It does not change `capture.reducedMotion`, which still sets `prefers-reduced-motion`. Electron capture does not apply it.

## Flows

Keep the rest of the generated object intact. Then define `.idiom/flows/home.json`:

```json
{
  "id": "home",
  "target": { "kind": "web" },
  "surface": "home",
  "title": "Home page",
  "intent": ["Explain the product's main action"],
  "setup": [],
  "states": [
    {
      "id": "default",
      "description": "The default home page",
      "url": "/",
      "expect": {
        "status": 200,
        "textPresent": [],
        "selectorPresent": ["main"],
        "selectorAbsent": []
      },
      "mask": []
    }
  ],
  "viewports": ["desktop"]
}
```

Flow ids and state ids become directory and file names, so they use letters, numbers, dot, underscore or dash, and start with a letter or number. `idiom validate`, `idiom doctor`, `idiom init --validate` and `idiom check` report any other id, such as a state `chip-warning+more`, with a safe suggestion (`chip-warning-more`, kept unique within the flow), before anything is captured. `idiom upgrade` offers the rename with a diff (`--yes` applies it). It rewrites the id in the flow manifest and wherever it is keyed: baseline tuples and pixel baseline names, design choices in `decisions.jsonl`, `learned.jsonl` entries and `rules.json` state matches. It also records the old id on the state as `"formerIds": ["chip-warning+more"]`. Findings are fingerprinted by state, so `formerIds` is what keeps the renamed state's decisions, finding names and baseline findings attached; leave it in place. A flow id must be renamed by hand, together with its manifest file name; a flow with an unsafe id can never have recorded a baseline, so there is no history to move.

Flow states also accept `"viewports": [...]` (narrow the flow's viewports for one state, for a panel that is offscreen by design on mobile) and `"focus": "<selector>"` (capture the state with that element focused, to catch focus rings colliding with neighbors). A web flow can list `"routes": ["/", "/leads"]` to capture plain routes without hand-writing states.

### Surface kinds

A flow, or one of its states, can say what its surface is for with `surfaceKind`, because a landing page, a booking form and a docs page are judged differently:

- `persuade`: marketing, pricing and landing pages. They earn expression and one clear call to action.
- `operate`: app screens, forms, dashboards and editors. They are judged on scanability, consistency and density.
- `read`: docs, articles and help. They are judged on a readable measure, clear hierarchy and a steady rhythm.

```json
{
  "id": "site",
  "surfaceKind": "operate",
  "states": [
    { "id": "home", "url": "/", "surfaceKind": "persuade", "...": "..." },
    { "id": "help", "url": "/help", "surfaceKind": "read", "...": "..." },
    { "id": "settings", "url": "/settings", "...": "..." }
  ]
}
```

A state's own `surfaceKind` wins over its flow's. A flow that sets neither uses the default: `persuade` for a `"kind": "published"` flow, `operate` for any other flow, web or Electron. Toggle combinations take their base state's kind; `routes`, `pages` and pattern states take the flow's. `kind` is a separate setting: it switches a web flow between `app` and `published`, so a published flow of docs pages can still say `"surfaceKind": "read"`. Any other value fails `idiom validate` with the path and the three allowed values.

What the kind changes:

- `idiom context`, and the agent hook that sends it, adds three to five floor lines for each kind among the states in scope, each naming the rules that check it.
- The model critique is told each state's kind and asked to weigh findings by what that surface is for.
- On a **declared** kind, three rules take a different severity: `line-length` is major on `read`, `primary-region` is minor on `persuade` and `read`, and `alarm-at-rest` is major on `operate` (the table is in [rules](rules.md#by-surface-kind)). A state whose kind is only the default keeps each rule's own severity, so findings and gates don't move until you declare one.

A kind never silences a finding, and `.idiom/rules.json` overrides and `idiom decide` verdicts still win. `idiom check --json` lists each reviewed state's kind and where it came from in `surfaceKinds` (`state`, `flow` or `default`), and both reports show it under each state. The kind is read when the run is reviewed, so `idiom review <flow> --from <runId>` re-judges a stored capture under a newly declared kind without recapture.

`idiom init --flows` proposes a kind for each discovered route (`/` and marketing paths such as `/pricing` propose `persuade`, `/docs` and `/help` propose `read`, app paths and routes behind sign-in propose `operate`) and shows the proposal. In a terminal it asks before writing it; with `--yes`, or when no one can answer, it writes the proposal and says how to change it. `idiom learn`'s draft state names the kind it would have.

### Intermediate widths

UI that adapts to space (toolbars, chip rows, panels) often breaks between the declared viewports: a toolbar that is one row at 768px (collapsed) and at 1280px can wrap at 900px, and no declared viewport sees it. A web state can opt into a few extra widths, captured cheaply:

```json
{ "id": "editor", "url": "/edit", "expect": {}, "intermediateWidths": true }
```

- **Where.** `intermediateWidths` goes on a web state or on a web flow (a default for its states). A state's own value wins over the flow's; `"intermediateWidths": false` opts one state out of a flow-level `true`. Electron flows do not accept it.
- **`true`, the default widths.** The midpoint (rounded) of each adjacent pair of distinct widths among the state's declared viewports, plus 900 and 768 when each lies strictly between the narrowest and widest declared width. A width equal to a declared width is dropped. Viewports 768 and 1280 give `[900, 1024]`; 375, 768 and 1280 give `[572, 900, 1024]`; a single declared viewport gives none.
- **A list.** `"intermediateWidths": [900, 1100]` captures exactly those widths (integers 200–4096, unique, at most 8; a width equal to a declared one is dropped). Listed widths may fall outside the declared range.
- **The viewport.** Each width is captured as a synthetic viewport named `intermediate-<width>` (a project or flow viewport with that name is an error), with the height and `touch` of the narrowest declared viewport wider than it, or of the widest declared viewport when none is wider: an editor at 900px is a narrowed desktop window.
- **Default color scheme only.** `capture.colorScheme` when the flow selects it, otherwise the flow's first scheme.
- **Layout checks only.** At intermediate widths Idiom runs the per-tuple layout checks: `toolbar-layout`, `overflow-clip`, `clipped-text`, `element-overlap`, `text-occlusion` and `word-break`. There is no interaction probe and no model review, and intermediate tuples never take part in cross-tuple checks (missing color scheme, spacing rhythm, scheme parity), so opting in does not change any finding at a declared viewport. Reports label each such tuple `— intermediate width (layout checks only)`.
- **Scope.** `--viewports` (an explicit width narrowing) captures no intermediate widths, nor does a `--schemes` that leaves out the default scheme. `--states` and exact tuple selections (the build gate, `--changed`) capture them for every opted-in state with at least one selected tuple.
- **Toggle combinations** take the base state's own `intermediateWidths` but not the flow default, so a flow-level `true` does not multiply by the combination count. Route, page and pattern states take the flow value.
- **Finding candidates.** `idiom coverage --states` lists states, not yet opted in, whose captures show a toolbar near a width boundary: one row at one declared width and wrapped at another, or one row filling 85% or more of its width. Each comes with the change that opts it in (`add "intermediateWidths": true to state <id> in flow <flow>`). "Toolbar" means what the toolbar-layout scan measures: `role="toolbar"` and `checks.toolbarLayout.selectors`.
- **Cost.** Each width adds one capture tuple per opted-in state: budget about one declared tuple's capture time per width, less the probe. On the test fixture (one state, viewports 768 and 1280 in light and dark), `true` added two widths, about 11s of tuple capture time and about 5s of wall clock (13s to 18s) at the default concurrency. The timing line breaks it out inside capture, for example `capture 18s (probe 1.1s; intermediate widths +11s: editor +11s over 2 widths)`, naming at most three states; the time is summed per tuple, so with several capture lanes the wall clock grows less. The build gate's line shows the same after `captures`.

### Electron flows

Flows may instead target an Electron application. The target repository supplies
the executable or Electron app entry; Idiom does not bundle Electron into its
runtime. A complete desktop flow looks like this:

```json
{
  "id": "desktop",
  "surface": "desktop",
  "title": "Desktop composer and settings",
  "intent": ["Creating availability and changing settings stay clear"],
  "setup": [
    {
      "run": "node scripts/create-capture-fixture.mjs",
      "env": { "FIXTURE_PATH": "${dataDir}/fixture.json" }
    }
  ],
  "target": {
    "kind": "electron",
    "launch": {
      "executablePath": "node_modules/electron/dist/electron",
      "args": ["apps/desktop/main.cjs", "--user-data-dir=${dataDir}/profile"],
      "cwd": ".",
      "env": { "FIXTURE_PATH": "${dataDir}/fixture.json" },
      "timeoutMs": 30000
    },
    "window": { "title": "Product capture", "timeoutMs": 10000 }
  },
  "states": [
    {
      "id": "settings",
      "description": "Settings window",
      "steps": [{ "action": "click", "selector": "#settings-tab" }],
      "expect": {
        "textPresent": ["Settings"],
        "selectorPresent": ["#account-form"],
        "selectorAbsent": []
      },
      "mask": []
    }
  ],
  "viewports": ["desktop"]
}
```

Electron state steps are the strict `click`, `fill`, and `press` locator
actions. Electron expectations deliberately reject HTTP `status`; porting a
web expectation fails validation instead of silently ignoring it. `${dataDir}`
is supported in launch args, cwd, and environment values, including
`--user-data-dir`. Every tuple receives a fresh application process. The data
directory is fresh per capture run and shared by its tuples, so an Electron
profile rooted directly beneath `${dataDir}` is also shared within that run.
Apps that require per-tuple profile isolation must clear or namespace their
own profile during launch. `executablePath` is target-owned and
project-relative or absolute; it does not accept placeholders. Project
`server` commands are ignored for an Electron flow.

The capture window must have one stable, unique exact title, remain open,
permit `BrowserWindow.setContentSize`, expose DOM-addressable controls, produce
stable results for the declared actions, respond to live color-scheme and
reduced-motion changes, and shut down cleanly. The optional root scheme
attribute and reduced-motion emulation are synchronized after Idiom selects an
already-loaded initial renderer, so an app must not sample either only during
boot. The launch `colorScheme` is a requested context preference, not proof the
initial document observed it before boot.

### Storybook flows

A design system that keeps every component state in Storybook can have Idiom judge those stories directly, with no states to write by hand. Storybook is optional; Idiom never needs it. A Storybook flow is a web flow whose target names the Storybook:

```json
{
  "id": "components",
  "title": "Components",
  "intent": ["Every component story meets the design system"],
  "setup": [],
  "target": {
    "kind": "storybook",
    "staticDir": "storybook-static",
    "include": ["Components/**"],
    "exclude": ["*--playground"],
    "tags": ["ui"]
  }
}
```

- `staticDir`: a built Storybook (`storybook build` writes `storybook-static/`), project-relative. Idiom serves it itself on a free local port for each capture.
- `url`: a running Storybook, for example `"http://localhost:6006"`. Idiom reuses it and never starts or stops it, and only a local (loopback) Storybook is captured. Give exactly one of `url` and `staticDir`.
- `include` and `exclude`: globs matched against each story's id (`components-button--primary`) and its title (`Components/Button`). A story is kept when any `include` glob matches (every story when `include` is unset), then dropped when any `exclude` glob matches. `*` stops at `/` in a title; `**` crosses it.
- `tags`: keep only stories with at least one of these tags.

Idiom reads the Storybook's `index.json` (Storybook 7 and later), or `stories.json` (6.4 and later), when flows load. Docs entries are skipped. Each remaining story becomes one state: its id is the story id, its description is the story's title and name, it loads `iframe.html?id=<story-id>&viewMode=story`, and it is ready once `#storybook-root` (or `#root`) has rendered a child. A Storybook flow takes no `states`, `routes`, `toggles`, `content` or `server` of its own, and `--prod` does not apply to it. Storybook is never required for the rest of the project. When the index cannot be read (Storybook isn't running, or `storybook-static/` isn't built, as in a fresh clone or CI), commands that load every flow, such as `idiom validate`, `check --changed`, the build gate and verify, carry on with the Storybook flow empty, and `idiom validate` prints a warning saying how to build or start it. Naming the flow (`idiom check components`, `idiom validate components`) or capturing it fails with that reason, as does a filter no story matches.

Story states are captured component-sized: at each configured viewport the screenshot runs from the page's top-left corner to the bottom-right of the rendered root, not the whole page. Element and design-system checks run as usual: contrast, control gap, token drift, scales, overflow, clipped text, target size, focus visibility and the rest. Page-level checks are reported as not applicable for story states rather than run, because an isolated component has no page around it: `heading-structure` (page title and outline), `primary-region` and `shell-visibility` (landmarks and the app shell), `band-edges` and `frame` (first-screen layout), `page-content` (the page's primary call to action) and `published-budget`. The run's check coverage lists them with the reason "page-level check; not applicable to an isolated story".

`idiom check --changed` maps a changed component file to the stories that import it, through each story's `importPath` in the index (the `*.stories.*` file). Editing `src/Card.tsx` selects the stories whose story file imports it, directly or through other modules; editing a story file selects its own stories. `importPath` is read relative to the project directory, then the repository root.

`idiom init --flows` proposes this flow as `.idiom/flows/components.json` when the project has a `.storybook/` directory: with `staticDir` when `storybook-static/` exists, otherwise with the `url` its `storybook` script serves (the port from `-p` or `--port`, else 6006), and a note on how to build or start it. An existing `components.json` is never replaced.

### Steps

Web states can reach a screen through ordered `steps`, executed after the state URL loads and before normal settle, expectations, and evidence collection:

```json
{
  "id": "create-page",
  "title": "Create from a template",
  "intent": [],
  "setup": [],
  "health": {
    "allow": { "urls": ["/optional-preview$"], "console": ["Known preview warning"] },
    "serverLog": "logs/server.log"
  },
  "states": [{
    "id": "editor",
    "description": "New page editor",
    "url": "/pages/new",
    "steps": [
      { "action": "fill", "selector": "#title", "value": "Welcome" },
      { "action": "select", "selector": "#template", "label": "Landing page" },
      { "action": "click", "selector": "button[type=submit]" },
      { "action": "expectUrl", "path": "/editor" },
      { "action": "expectText", "text": "Page created" }
    ],
    "health": { "allow": { "urls": ["/editor-help$" ] } },
    "expect": { "textPresent": ["Page created"] }
  }]
}
```

The supported action shapes are:

| Action | Fields |
| --- | --- |
| `click` | `selector`, optional `modifiers` held during the click (for example `["Shift"]` to add to a selection) |
| `dblclick` | `selector`, optional `modifiers` |
| `hover` | `selector`: moves the pointer over the element and leaves it there |
| `drag` | `selector` (the source), exactly one of `target` (a selector) or `offset` (`{ "x": …, "y": … }` in CSS pixels), optional `hold` (default `false`) |
| `fill` | `selector`, `value` (may be empty, or `{ "env": "IDIOM_PASSWORD" }` to type an environment variable's value, so a secret never sits in the manifest; an unset variable fails the step and names only the variable) |
| `press` | `selector`, `key` (for example `Enter` or `ControlOrMeta+k`), optional `count` (1–200, default 1), optional `modifiers` |
| `select` | `selector`, exactly one of `value` or `label` |
| `waitFor` | `selector`, optional `state`: `visible` (default) or `hidden` |
| `expectUrl` | exactly one of `path` or `pattern` |
| `expectText` | `text`: a literal substring of visible text; multiple matches are accepted |
| `expectVisible` | `selector`, optional `within`: requires a unique target intersecting the viewport and its clipping ancestors |
| `focus` | `selector`: moves keyboard focus to the element without clicking it |

`expectUrl.path` matches the exact pathname, beginning with `/` and containing no query or hash; it is not a glob. `pattern` is a JavaScript regular expression source matched against the full URL. Each action/assertion waits for up to 10 seconds. The existing `expect.status` still checks the initial navigation response.

Every step fails on a console error, uncaught page error, HTTP response with status ≥400, or a new matching server-log line. Flow and state `health.allow.urls` and `health.allow.console` arrays add together. Patterns are nonblank JavaScript regexp sources without slash delimiters; URL rules match the full response URL or the console record's own resource location, and console rules match diagnostic text (including page errors). Expected console records remain in `console.jsonl` with `healthAllowed: true`, so later stored deterministic reviews preserve the exemption.

`expectVisible` supports both step spellings:

```json
{ "expectVisible": { "selector": "#selected-footer", "within": ".canvas" } }
```

```json
{ "action": "expectVisible", "selector": "#selected-footer", "within": ".canvas" }
```

The assertion retries document navigation within its 10-second budget and waits for a unique, rendered target with a positive-area intersection with the viewport and every applicable clipping or scroll ancestor. Partial visibility passes. Optional `within` must uniquely match a containing element; its client box is an additional boundary. Missing or ambiguous targets/boundaries, CSS-hidden targets, and fully clipped boxes fail with `target not visible` and the limiting boundary or reason. Visibility is viewport-based even with full-page screenshots. The assertion never scrolls or focuses a target; use it after the app's own selection action to check that the selected content is in view.

`health.serverLog` is a flow-level, project-relative file path. Old bytes are ignored; newly appended content is monitored continuously, including across steps, truncation, and rotation. A log may first appear during the first step but must exist by that step's completion; missing or unreadable logs fail explicitly. Defaults match whole-word `ERROR`/`FATAL` and uncaught exception/error markers case insensitively. Set flow-level `health.serverErrorPatterns`, for example `["Failed to create page"]`, to replace those defaults with ordinary case-sensitive JavaScript regexp sources. Console allowances do not exempt server-log errors.

After each action, Idiom waits for its nonallowed requests to finish and for 250 ms of continuous quiet. Browser diagnostic activity, request starts/completions, and new log bytes reset that interval. A request that has been answered, has delivered part or all of its body, and has received no further body bytes for 1 second no longer blocks: the page is not reading it (Chromium never finishes a `no-store` response whose body the page ignores). A request that is unanswered, or answered with no body bytes yet, still blocks. The drain fails after 5 seconds with pending URLs or persistent activity; URL-allowed requests do not block it. Logs are polled at least every 50 ms during actions and drains. Requests keep their originating step identity; events without request ownership belong to the active step, and the final step remains monitored through settle and evidence collection. This bounded interval cannot predict arbitrary future timers: a timer that fires after quiet has completed may belong to the next active step.

Failures stop the sequence, name the one-based step index/action and diagnostic at stage `step`, and attach a best-effort failure screenshot through the usual baseline and review artifacts. Only the final reached state is captured. URL-only states and Electron's existing `click`/`fill`/`press` contract retain their behavior; `hover`, `dblclick`, `drag`, `modifiers` and `count` are web-only. With the optional interaction probe enabled, restoration navigates and replays the steps; use replayable actions because restoring can repeat application side effects.

### Live-editing gestures

Editors are mostly reviewed in states a person reaches with the pointer and keyboard: a block selected with its toolbar, a nudged block showing its offset, a multi-selection, inline text editing, a drag in progress, a hover-only control. These steps reach them from the flow file:

```json
"steps": [
  { "action": "click", "selector": "[data-block=button]" },
  { "action": "press", "selector": "[data-block=button]", "key": "ArrowUp", "count": 18 },
  { "action": "press", "selector": "[data-block=button]", "key": "ArrowLeft", "count": 6, "modifiers": ["Shift"] },
  { "action": "expectText", "text": "x −60 · y −18" }
]
```

```json
{ "action": "click", "selector": "[data-block=image]", "modifiers": ["Meta"] }
{ "action": "dblclick", "selector": "[data-block=heading] h2" }
{ "action": "hover", "selector": ".tile:nth-child(2)" }
{ "action": "drag", "selector": "[data-block=image]", "target": ".column:last-child", "hold": true }
{ "action": "drag", "selector": ".handle", "offset": { "x": 120, "y": 0 } }
```

- `modifiers` lists Playwright's names: `Alt`, `Control`, `ControlOrMeta`, `Meta` and `Shift`, each at most once. Use `Meta` for Cmd. A `press` puts its modifiers either in `modifiers` or in `key` (`Shift+ArrowUp`), not both.
- `count` repeats the press; each repetition resolves the selector again.
- `drag` presses on the source's centre, moves to the target's centre (or by the offset) in ten pointer moves, and releases. With `"hold": true` the pointer stays down: the state is captured mid-drag, with the preview where the drag left it, in every viewport and colour scheme. The drag is released once that capture's evidence (DOM, accessibility, observations and screenshot) is saved, so the next state starts clean. Releasing changes what the interaction probe would judge, so the probe is skipped for a state that holds a drag and is recorded as partial.
- Only `waitFor`, `expectText`, `expectVisible` and `expectUrl` may follow a held drag, in its own state and in any state reached from it with `from`. A toggle option cannot hold a drag, and toggles cannot combine with a state that holds one (list other states in `toggleStates`).
- A hover stays in place through evidence, except on a `touch` viewport, where the pointer is parked away before evidence as it always is; capture hover states at a pointer viewport.
- `hover`, `dblclick` and `drag` selectors must be nonblank, with balanced brackets, parentheses and quotes; `idiom validate` names the field and the unclosed character.

### Chained states

Many screens are one interaction away from a state you already capture. A web state may declare `from` (another state's `id` in the same flow's `states`) instead of `url` or `urlFrom`; it loads that state, its URL and steps, then runs its own `steps`:

```json
"states": [
  { "id": "empty", "description": "Editor at rest", "url": "/editor", "expect": {} },
  {
    "id": "versions",
    "description": "Versions panel",
    "from": "empty",
    "steps": [
      { "action": "click", "selector": "[aria-label=History]" },
      { "action": "click", "selector": "text=Versions" },
      { "action": "focus", "selector": "#version-search" }
    ],
    "probe": true,
    "expect": { "textPresent": ["Name this version"] }
  }
]
```

Exactly one of `url`, `urlFrom` and `from` is required. Chains may be several hops long (`named` from `versions` from `empty`) and may be declared in any order; an unknown id or a cycle fails `idiom validate` at `states[i].from`. A chained state inherits the root's URL source, every ancestor's `steps` (root first) and their `health.allow` rules; it does not inherit `expect`, `mask`, `settleMs`, `loading`, `loadingSettleMs`, `viewports`, `focus`, `probe`, `fresh`, `intentionallyEmpty`, `intentionallyHidden`, `intendedChanges`, `data` or `invariants`, so each state is judged on its own declaration. Every tuple still starts from a fresh browser context, and the probe's restoration replays the whole chain. A failing step names the state that declared it and the chain, for example `Step 1 (click) of "empty" reaching versions from empty: …`; steps of states without `from` keep the plain `Step 1 (click): …` form. Report coverage and `idiom coverage` show chained states as `versions from empty`, and capture metadata records `state.from` (the ancestors, nearest first). Toggles and `toggleStates` accept chained states as bases.

States that should share persistent chrome, such as the panels behind each rail button, can declare siblings for `sibling-chrome`. `siblingGroup: "<name>"` groups states across the whole run, including other flows; `group: "<label>"` groups states within the same flow. A state declares one or the other, not both (`idiom validate` reports `states[i].group`); Electron states accept both fields too. Toggle combinations inherit their base's declaration, while a state reached with `from` keeps only its own. Declarations are recorded in capture metadata (`state.siblingGroup` / `state.group`), so recapture after adding them. Groups are never inferred.

### Playwright-sourced states

A state can be reached by your own Playwright test instead of by steps. [`idiom init --from-playwright`](commands.md#propose-flows-from-your-playwright-tests) writes these for checkpoints the test reached only after acting on the page:

```json
{
  "id": "profile",
  "description": "account › profile",
  "url": "/home",
  "expect": { "selectorPresent": ["main"] },
  "source": { "playwright": "tests/account.spec.ts:12", "test": "tests/account.spec.ts:8", "testId": "<Playwright test ID>" }
}
```

- `source.playwright` is `"<file>:<line>"`: the checkpoint's `test.step`, `toHaveScreenshot` or `toPassIdiom` call (including its actual location inside a shared helper), with the file relative to the Playwright config and POSIX separators. `source.project` names the Playwright project to run it in; it is written only when the config has more than one project.
- `source.test` records the owning test declaration as `"<file>:<line>"`, using the same relative paths. Discovery writes it so checkpoints in hooks replay the test that produced them, even when the hook appears before all tests or after an unrelated test. `source.testId` records Playwright's test ID to distinguish generated cases sharing that declaration line. Keep both fields from discovery; if the test moves, its title changes or its ID no longer resolves, rerun discovery. Older states without `source.test` use the last test declaration at or before the checkpoint line; an ambiguous owner fails with a rerun-discovery hint.
- `idiom check` runs the owning test (`playwright test <file>:<test line> --grep=<escaped owning title> --workers=1 --retries=0 --repeat-each=1`) with Idiom's reporter. Only the requested test ID can supply the capture when `source.testId` is present. When the test reaches the checkpoint, Idiom captures the test's page exactly as `toPassIdiom` does at each of the state's viewports and color schemes in turn, and stops the test there. A test that fails first, or finishes without reaching the line, fails each of the state's tuples with the test's error. The test must import `test` and `expect` from `@mattskilly/idiom/playwright`.
- `url` is still required: it names the state and is what coverage reports. It is not navigated.
- A sourced state cannot declare `steps`, `from` or `urlFrom`, and no state may load `from` one. It is not probed, toggle combinations cannot use it as a base, and `idiom check --stress` fails its tuples.
- A sourced state costs one `playwright test` run per check, however many viewports and color schemes it is captured at. If the test is cut off partway through those captures (a checkpoint inside `expect(...).toPass({ timeout })` whose own deadline expires), the captures it missed are taken from runs of their own, so the results are the same either way.

### Signed-in flows (Playwright storage state)

Most apps worth checking sit behind a login. If a Playwright setup project already signs in and saves a storage state (cookies and localStorage) for your tests, a web flow can reuse it instead of scripting the login again or putting credentials in the flow:

```json
{
  "id": "account",
  "target": {
    "kind": "web",
    "storageState": "playwright/.auth/user.json",
    "storageStateMaxAgeHours": 24,
    "loginUrl": "/login"
  },
  "states": [
    { "id": "account", "description": "Account", "url": "/account", "expect": {} },
    { "id": "admin", "description": "Admin", "url": "/admin", "storageState": "playwright/.auth/admin.json", "expect": {} }
  ]
}
```

- `target.storageState` is a path relative to the project. It is loaded into the browser context of every state in the flow, exactly as Playwright's `storageState` option loads it. A state's own `storageState` overrides it, for a second role. Generated route, page and toggle states inherit the flow's (toggle combinations inherit their base state's).
- Idiom passes the path to Playwright and never reads, copies, logs or uploads the file. A run records only that a storage state was used (`storageState: true` in `run.json`), never its path or contents. Keep `playwright/.auth/` in `.gitignore`.
- A missing file stops the run before any server starts, as a configuration error (exit 2) with the fix line `run your Playwright auth setup (npx playwright test --project setup)`.
- A file older than `target.storageStateMaxAgeHours` (default 24) prints a warning with the same fix line; the run continues.
- `target.loginUrl` (optional; a path starting with `/` or an absolute http(s) URL) names the login page. A state whose page lands there (query and hash ignored), whether by a redirect or a client-side navigation, is reported as `errored: signed out` and is never judged, so an expired session never becomes a design finding. A state that navigates to the login page on purpose is captured normally.
- `idiom init --flows` reads `playwright.config.*` as text (it never runs it). When the config declares a `storageState` path, the generated site flow sets `target.storageState`, plus `target.loginUrl` when discovered routes redirected to a login page, and the summary explains the setup command.

### Declare data states

A state may label the data condition it shows with `"data": "empty" | "one" | "many" | "error"`. The label changes nothing about capture; it lets [`idiom coverage --states`](commands.md#coverage) report which of the four conditions the flow's latest capture saw. Once any state in a flow declares `data`, the kinds no state declares are reported missing, with the remedy to add a state seeded by a `setup` command; a flow with no `data` labels reports data states as not applicable. Toggle combinations carry their base state's `data`; a state reached with `from` does not inherit it.

```json
{ "id": "empty", "description": "No leads yet", "url": "/leads?fixture=empty", "data": "empty", "expect": {} }
```

### Force empty, error and loading states

Declare a state for each case your flow must handle. Add fixture data in a setup
script, or let your application read query flags that force an empty response,
an error, or a delayed response. For example, these entries belong in a web
flow's `states` array:

```json
[
  { "id": "empty", "description": "No leads or canvas blocks yet", "url": "/leads?fixture=empty", "expect": {} },
  { "id": "error", "description": "The leads request failed", "url": "/leads?fixture=error", "expect": { "textPresent": ["Could not load leads"] } },
  {
    "id": "loading", "description": "Generation is in progress",
    "url": "/leads?fixture=loading&delay=2000",
    "steps": [{ "action": "click", "selector": "#generate", "longRunning": true }],
    "expect": {}
  }
]
```

Your application implements these fixture flags; Idiom does not generate fixture
data. Delay the fixture response to expose loading UI and mark only genuinely
long actions `longRunning` (supported on web click, fill, press and select).
Capture installs the watcher before the action and measures progress from input
dispatch, excluding Playwright's waits for a control to become actionable. Changes
while waiting are baselined. Missing progress is reported even if the step settles
quickly. Each marked step waits for at least the configured progress window. New progressbars, `aria-busy`, infinite animations,
changed status/control text and added loading text count. Existing indicators
are baselined; a hidden running spinner counts when the action reveals it.
Unrelated changes in live status regions can still count as
progress, so use stable fixtures.

`empty-state` requires both explanatory text (including headings) and an enabled
button or link.
Auto-detection covers rendered lists, tables, grids and feeds, including nearby
messages and CTAs. Utility lists such as navigation and live regions, and lists
under 16px tall or 32px wide, are excluded. Declare genuine voids and canvases in
`checks.emptyState.regions`; `items` is required to distinguish actual content
from the empty-state message. Items using `display: contents` still count when
visible descendants or text render. Configured regions search inside the region itself.
Changes to region selectors or `emptyState.ignore` require a recapture. Progress
thresholds can rejudge stored timings; if the stored window is too short, coverage
asks for a recapture. Earlier captures show empty-state as unavailable and
progress-affordance as skipped until recaptured with marked steps.

### Capture opened drawers, dialogs and menus

A closed overlay contributes no visible contents to a capture. Name the opened
states explicitly. This complete web flow opens each overlay independently:

```json
{
  "id": "editor",
  "title": "Home editor overlays",
  "intent": ["Editing controls stay usable with their panels open."],
  "target": { "kind": "web" },
  "setup": [],
  "viewports": ["desktop"],
  "states": [
    {
      "id": "edit-home", "description": "Home editor", "url": "/editor/home",
      "expect": { "selectorPresent": ["[data-testid=editor]"] }
    },
    {
      "id": "edit-home+brand-drawer", "description": "Brand drawer open",
      "from": "edit-home",
      "steps": [{ "action": "click", "selector": "[data-testid=open-brand]" }],
      "expect": { "selectorPresent": ["[data-testid=brand-drawer]"] }
    },
    {
      "id": "edit-home+dialog", "description": "Publish dialog open",
      "from": "edit-home",
      "steps": [{ "action": "click", "selector": "[data-testid=open-publish]" }],
      "expect": { "selectorPresent": ["[data-testid=publish-dialog]"] }
    },
    {
      "id": "edit-home+menu", "description": "Page menu open",
      "from": "edit-home",
      "steps": [{ "action": "click", "selector": "[data-testid=open-page-menu]" }],
      "expect": { "selectorPresent": ["[data-testid=page-menu]"] }
    }
  ]
}
```

Replace these stable selectors and the URL with your app's. Each `from` replays
`edit-home` independently; the dialog does not depend on the drawer being open,
and the menu does not depend on the dialog. Every named state receives every
deterministic check, including component sizes and spacing targets. A disclosure
opened by the interaction probe receives the narrower revealed-state geometry,
gap, overlap and native-control checks. Use [toggles](#capture-panel-combinations)
when you need combinations of several open panels.

### Capture panel combinations

Web flows can declare named `toggles` whose options are ordinary web steps:

```json
{
  "toggles": {
    "drawer": {
      "closed": [],
      "360": [{ "action": "click", "selector": "#drawer-360" }],
      "480": [{ "action": "click", "selector": "#drawer-480" }]
    },
    "inspector": {
      "closed": [],
      "open": [{ "action": "click", "selector": "#inspector-open" }]
    }
  },
  "combinations": "all",
  "toggleStates": ["editor"],
  "toggleRegions": [".drawer", ".inspector", ".ed-controls"],
  "invariants": [{ "name": "controls", "selector": ".ed-controls", "height": 64 }]
}
```

`combinations` defaults to `"all"`. To select combinations yourself, use a list such as `[{ "drawer": "480", "inspector": "open" }]`; omitted toggles use their first option. Unknown names/options and duplicate combinations are errors. Toggle and option names must start with a letter or number and contain only letters, numbers, underscores and dashes. `toggleStates` selects declared base states; omitting it expands every declared state, while `routes` remain plain captures. Base states are still captured.

Each generated state appends the chosen options' steps after its base steps, in toggle declaration order. Order dependent toggles accordingly. Generated ids such as `editor.drawer-480.inspector-open` work with `--tuples`, and findings also show `[drawer=480, inspector=open]`. Each combination receives the same invariants and deterministic checks. Combination states are not probed unless the base explicitly sets `"probe": true`.

Before full capture, Idiom measures each combination's layout at every selected viewport and color scheme. Combinations of the same base state with identical rounded element rectangles share one layout screenshot per viewport/scheme. Every combination still collects its own expectations, DOM, console, axe and observations, so content or accessibility failures remain visible even when the rectangles match. `toggleRegions` should include the panels and the chrome they push; all effective invariant selectors are included automatically. Without either, deduplication is skipped and disclosed. A failed measurement falls back to normal capture. `combinations.json`, representative tuple metadata and `baseline.md` record equivalent combinations and collapse counts; offline review checks every combination’s retained evidence and reports the number of shared screenshots. Older captures that omitted collapsed evidence still load, with an explicit unavailable-coverage note; recapture them to check every combination. Finding verification retains separate screenshots for every requested coordinate so layouts that converge after a repair still have complete comparison attachments.

With `"all"`, at most three toggles are crossed by default; further toggles stay at their first option, with the cap recorded in the reports. Explicit lists are not capped. Keys follow JavaScript object order: integer option names such as `"360"` precede other names, so use a prefixed name such as `"width360"` when the first-option default must follow written order.

### Budget published pages

A flow with `"kind": "published"` captures rendered pages (generated sites, `/p/<id>` exports) and holds them to a hard budget. `pages` expands to `page-…` states the way `routes` does; `viewports` may name widths in pixels and defaults to 1280, 768 and 375 (heights 800, 1024 and 812). Project viewport names still work, and a project viewport wins over a same-named width.

```json
{
  "id": "published",
  "title": "Published pages",
  "intent": ["Published pages fit every viewport and load every image."],
  "setup": [],
  "kind": "published",
  "pages": ["/p/apex", "/p/harbor"],
  "viewports": [1280, 768, 375],
  "budget": { "maxDiffRatio": 0.01 }
}
```

`idiom review published --from <runId> --deterministic-only` (and `idiom check`, at its default `--fail-on major`) fails when any page:

- is wider than the viewport (`The page is 1352px wide at the 1280px viewport`);
- has a broken image: an `<img>` that finished with `naturalWidth` 0, or an image request that failed or answered 400 or above, named by URL;
- has a serious or critical axe violation (one finding per rule);
- differs from its recorded pixel baseline by more than `budget.maxDiffRatio` (a fraction of the padded screenshot area).

The first default `idiom check published`, `idiom baseline accept published` and `idiom baseline record published` also copy each tuple's screenshot to `.idiom/baselines/published.pixels/<state>--<viewport>[--<scheme>].png`, overwriting what is there and pruning images no tuple maps to. Commit that directory with the JSON; without it the pixel budget is not measured. Full-page screenshots are not small, so budget only the pages that need it. The overflow and axe parts overlap `overflow-clip` and `a11y-label` on purpose: the budget is the gate. A rejected decision still suppresses a budget finding. Only published flows record image evidence, so other flows' captures are unchanged; captures from before 0.5 report the image part as unavailable until recaptured.

Flows can also declare `content.patterns` for an advisory model pass; see [Review patterns against their intent](commands.md#review-patterns-against-their-intent).

## Production builds

To judge production output, add an optional `server.production` block in `.idiom/project.json`. For example, a Next.js project using port 3000 and the default `.next` output:

```json
{
  "server": {
    "build": "npm run build",
    "start": "npm run dev -- --port 3000",
    "readyUrl": "http://localhost:3000/",
    "port": 3000,
    "env": {},
    "production": {
      "build": "npm run build",
      "start": "npm run start -- --port 3000",
      "distDir": ".next",
      "env": {
        "PORT": "3000",
        "NEXT_PUBLIC_API_BASE": "http://localhost:3000",
        "DATA_DIR": "${dataDir}"
      }
    }
  }
}
```

```sh
idiom capture studio-lab --prod
idiom check studio-lab --prod --json
idiom review studio-lab --from <runId> --deterministic-only
```

A web flow can default to production with `"server": "production"`; fresh capture, check, and review operations then use that mode. `--prod` requires a fresh capture and cannot accompany `check --from` or `check --latest`. Projects without the production block keep their existing behavior; an explicit request without it shows the configuration to add.

Production capture uses the same free-port mechanism as every capture (see the server contract above): Idiom reserves a free port before building (or uses `--port`, `IDIOM_PORT` or `fixedPort`), replacing the configured port in build/start commands, `readyUrl`, and production environment values, and passing it as `PORT`. Build and start receive the same expanded environment, including build-time `NEXT_PUBLIC_*` values. `production.env` overlays the inherited environment; the legacy `server.env` applies to the legacy path. `${dataDir}` expands to a fresh temporary data directory. Relative state URLs work as usual; absolute literal and setup-derived URLs matching the configured local origin follow the selected production origin, preserving path, query, and fragment. Unrelated origins remain invalid.

`distDir` is a dedicated output directory inside the project, defaults to `.next`, and must match the build tool's output configuration. Idiom preserves any existing output, builds once per run by default, stops its processes, removes the new output, and restores the original directory on success, failure, or interruption. Baseline metadata and check/review reports name the production build: its `BUILD_ID` when present, otherwise a SHA-256 of the configured build command and source commit. Stored runs retain that identity when reviewed later; `--latest` on a production-default flow selects production captures.

To reuse production output across flows and scoped reruns, opt in with `server.production.reuseBuild: true`. The default is false. The local cache lives under `.idiom/cache/production/` and is ignored for source identity. Admission requires a clean source snapshot, the same commit, canonical project/output paths, build/start configuration and effective build environment, plus matching cached build identity. Input and environment values are hashed in metadata. Dirty sources build afresh; changed inputs, missing/corrupt output or IDs, and an unavailable saved port cause a rebuild. An application with a constant `BUILD_ID` cannot bypass these checks.

`idiom check --gate` reuses production builds without the setting and on a dirty tree: for that run it keys the cache on a working-tree content identity (HEAD's tree, the binary diff against it, and every untracked file's content) instead of the commit, so a build round whose inputs did not change since the last gated run restores the cached output (`build reused`). Every other admission check still applies.

Reuse always runs setup, starts an owned server and captures the selected tuples again. For clean reusable builds, setup and build/start environments share a stable cache-owned `${dataDir}` pathname, emptied before each run and removed after shutdown. The saved production port is reserved before setup/build so embedded client origins remain valid. A busy saved port selects a new one and rebuilds. The development port is unchanged. Cached output is copied into the owned output directory; pre-existing application output is restored after shutdown on hits and misses. An exclusive output lock spans preparation through restoration and data cleanup; overlapping captures fail with a retry message. Failed or canceled build/start attempts do not publish cache entries. With reuse disabled, the existing temporary-data and fresh-build path remains in use.

## Checks

Besides the original ten checks, `check` and `review` run additional checks built from real misses in an AI-built product:

| Check | Catches |
| --- | --- |
| `unexplained-control` | icon-only or single-glyph controls (`?`, `⋮`) with no tooltip or meaningful name; disabled ones with no reason |
| `dead-control` | enabled buttons that change nothing when clicked (needs the interaction probe, on by default) |
| `duplicate-entry` | two or more persistent controls that open the same panel or focus the same field (needs the probe, on by default; follows bounded nested menus and panels). Controls are identified by location (selector and nearest landmark or region), so same-name controls in different places are separate entry points; per-row actions in a repeated list are excluded; focus counts only when it is each control's sole effect. Navigation groups by destination (page links, navigating clicks, menu link rows and, with `checks.probe.commandPalette`, palette entries) and is reported when a menu item or palette entry repeats a destination reached elsewhere; `checks.duplicateEntry.navigation` chooses `pathname` (default), `query` or `full` matching |
| `dead-affordance` | "View terms", "Learn more" and similar link-like text that is not a link; `href="#"` placeholders at minor severity |
| `adjacent-gap` | neighboring controls closer than `checks.minGap`, including a focused field's ring (with its `outline-offset`), and bordered shapes that close within the same parent group or row; findings name the shared parent |
| `text-centering` | single-line labels in chips, buttons and badges sitting off their box's vertical center (painted text only; single glyphs such as + − × use their ink box) |
| `component-size` | components rendering outside their declared width, height or both, or a size stated in DESIGN.md |
| `copy-lint` | camelCase or dotted token names in copy, stutter ("On primary on primary"), sibling labels cased two ways (except declared `copy.properNouns` and `data-idiom-name` items in a list or grid), mixed locale spelling (`en-GB`, `en-US`, `en-CA`, `en-AU`), glossary terms, opt-in retired terms and jargon |
| `glyph-icon` | Unicode glyphs (`▾ ◉ ▣ ×`) standing in for icons inside controls |
| `error-text` | engineering failures on screen: "Renderer failed", stack traces, `[object Object]`, raw JSON |
| `native-control` | browser-default selects or checkboxes beside the product's own styled versions |
| `layout-invariants` | declared dimensions, edge alignment, offsets, and missing protected structure (#29) |
| `group-invariants` | declared grouping: items in a list whose attribute or text doesn't match the list owner's (#41) |
| `selected-state` | radio groups, tab lists, listboxes, segmented controls and swatch grids with no option marked selected, several selected in a single-select group, or a selected option that looks the same as its siblings (#20) |
| `dialog-shell` | open dialogs with a missing or doubled heading, no visible close control, a primary action scrolled out of view without a sticky footer, or a title size the run's other dialogs do not use (#23) |
| `disguised-control` | buttons that read or look like a text field ("Describe a change", "Search…", field border and muted left-aligned text); readonly or disabled fields drawn as editable with no stated reason (#33) |
| `fresh-state` | on states declared `fresh`: enabled undo/redo and visible "unsaved changes" indicators (#33) |
| `motion` | chrome surfaces that snap, observed durations outside the configured scale or maximum, and motion running under reduced motion (#45; needs the probe or declared web steps) |
| `element-overlap` | intersecting controls or text in the same chrome layer, including partly visible elements; names both selectors and the overlap size (#4) |
| `clipped-text` | single-line or wrapped labels cut off without an ellipsis, including clipped menu requests (#4) |
| `field-group` | touching label/control/helper stacks and insufficient space between field groups (#25) |
| `mirrored-control` | declared mirrored pairs (`checks.mirrored`) that differ in size, element kind (icon vs text glyph), type, or distance from their panel's canvas-facing edge (#24) |
| `scale-conformance` | authored spacing, control heights, corner radii (controls, cards, panels, chips) and border colors (dividers, controls) off the declared `checks.scales`, one finding per off-scale value ("3 buttons at 50px; scale is 28/32/40"); without a declared scale, only sharp outliers from the run's prevailing value (#17) |
| `control-anatomy` | a select chevron or an icon-button/segmented-control icon more than 1px off its label's ink center (or the box center); sibling selects with different inner padding or chevron size (#26) |
| `luminance-parity` | in light/dark captures, a field, card or panel whose background stays light (or dark) while its painted container and most comparable neighbors flip; primary-action labels under 4.5:1 contrast in either scheme, at any text size (#9) |
| `frame` | the configured primary frame (`checks.frame.selector`) with no fill luminance step, visible border or shadow against its surround on any visible edge (#32) |
| `primary-region` | the declared primary region (`checks.primaryRegion`) narrower than its minimum share of the viewport width; every run reports the measured share (#18) |
| `alarm-at-rest` | warning glyphs (⚠), alert-named icons, or red/configured warning colors on icons with no error or warning around them (#21) |
| `cross-surface-naming` | one `data-node-id` labeled differently across the declared surfaces (`checks.naming.surfaces`), such as tree, breadcrumb, selection chip and toolbar (#19) |
| `published-budget` | on `"kind": "published"` flows only: horizontal document overflow (with the measured width), broken images (naturalWidth 0 or a failed/≥400 image request, naming the URL), serious or critical axe violations, and pixel drift beyond `budget.maxDiffRatio` from a recorded pixel baseline; all blockers (#15) |
| `empty-state` | empty lists, tables, grids and declared canvases (`checks.emptyState.regions`) with no call to action or explanatory text (#10) |
| `progress-affordance` | web steps marked `longRunning` with no spinner, progressbar, `aria-busy` or status text change within `checks.progressWithinMs` (default 1000ms) (#10) |
| `shell-visibility` | opt-in flow shell height/viewport bounds and intersections between declared floating overlay peers (dogfooding requests #46 and #47) |
| `compound-control` | opt-in (`checks.compoundControls`): a short token such as a unit shown twice in one field (a select's value and an adornment inside the adjacent input), and short adornments that cross the input's border, sit closer to its inner edge than the input's own padding, or lie over its content box (dogfooding request #70) |
| `sibling-chrome` | opt-in (`checks.siblingChrome.regions` plus state `siblingGroup`/`group`): a named control, matched by role and accessible name, that every other declared sibling state shows inside a chrome region but one state lacks (dogfooding request #72) |
| `page-content` | opt-in page review (`idiom review --page` or `checks.page`): `lorem ipsum` and placeholder copy, a hero or final section with no button-styled call to action, images with no alt text, and (with a brief) statistics the brief does not contain (#31) |
| `band-edges` | opt-in `checks.bandEdges`: top-level page bands whose foreground content gutters differ from the dominant edges, per viewport; full-bleed media is exempt (#65) |
| `word-break` | opt-in `checks.wordBreak`: heading and button words split across rendered lines without a hyphen, per viewport (#66) |
| `touch-reachability` | opt-in (`checks.touchReachability`): on `touch: true` viewports, enabled controls hidden at rest (`visibility: hidden` or zero effective opacity) that only CSS hover on their painted owner reveals (dogfooding request #67) |
| `liveness` | opt-in (`checks.liveness`): declared or timer-like text sampled twice ~1.5s apart that stays unchanged or all zero (dogfooding request #68) |
| `media-fill` | on by default (`checks.mediaFill.auto`): image, iframe, video or canvas thumbnails in a gallery of three or more repeated cards whose frame, sampled from the screenshot, shows a solid backdrop band at an edge, letterboxing or nothing at all (dogfooding request #73) |
| `collection-actions` | opt-in (`checks.collections`): a minor heuristic when open, rename or delete is not reachable from a declared collection's items, their menu or their context menu (dogfooding request #74) |
| `font-loading` | on by default (`checks.fonts`): a web font used by visible text that failed or never loaded, or renders in the fallback; names the family, the failing URL and the affected selectors |
| `broken-link` | on by default (`checks.links`): visible links answering 4xx/5xx or failing DNS; same-origin major, external minor and opt-in (`checks.links.external`) |
| `focus-visible` | on by default (`checks.focusVisible`, needs the probe): a control whose keyboard focus changes no outline, ring, border, background or shadow |
| `line-length` | on by default (`checks.lineLength`): body paragraphs running more than 90 characters per line (`max`) |
| `orphan-word` | on by default (`checks.orphanWord`): headings and button labels whose last line holds one short word, per viewport |
| `image-distortion` | on by default (`checks.images`): images drawn with `object-fit: fill` more than 3% out of their natural aspect ratio |
| `broken-image` | on by default (`checks.images`): visible images that failed to load or decode |
| `layout-shift` | on by default (`checks.layoutShift`), major: cumulative layout shift during load above 0.1, naming the shifting elements and, with a load timeline, the late content that caused the largest shift |
| `interaction-shift` | on by default (`checks.interactionShift`), major: content outside what a probe click or web step changes moves at least 4px (`minDistance`) without animation because content was inserted, removed or resized; content arriving more than 500ms after input is reported even inside the action's own region |
| `loading-state-missing` | on by default (needs the probe): an action whose result waits on a fetch/XHR request but shows no pending feedback within `checks.progressWithinMs` while the probe holds the response for `checks.loading.delayMs`; client-side route changes that leave the main content empty or unchanged |
| `double-submit` | on by default (needs the probe): a trigger left enabled while its POST/PUT/PATCH/DELETE is pending, where a second activation issues a duplicate (observed and aborted, never sent) |
| `nested-border` | on by default (`checks.nestedBorder`): a bordered box hugging one differently shaped bordered child within 4px |
| `empty-frame` | on by default (`checks.emptyFrame`): a box at least 48×24px drawing a border or its own fill with nothing visible inside it, per viewport; `ignore` selectors, and a state's `intentionallyEmpty`, exempt boxes |
| `repeated-row-ornament` | on by default (`checks.repeatedRowOrnament`), info: the same chip, badge, icon or mark on at least 80% of 5 or more items in a list, table, grid, menu or rail |
| `glyph-over-icon` | on by default (`checks.glyphOverIcon`): a glyph or badge under 16px covering more than 25% of its box over another icon inside a control under 64px; count badges and status dots are exempt |
| `native-scrollbar` | on by default (`checks.nativeScrollbar`): an overflowing scroller showing the browser's own space-taking scrollbar inside a rounded or filled box with no `scrollbar-color`, `scrollbar-width` or `::-webkit-scrollbar` styling; one textarea per state is filled to test it; web captures only |
| `automation-sniffing` | on by default (`checks.automationSniffing`), major: a page script that reads `navigator.webdriver` or names the `HeadlessChrome` token or an Idiom capture global, one finding per marker and script with its URL and line; with it on, capture also masks those markers; web captures only |
| `browser-default-style` | on by default (`checks.browserDefaultStyle`): links left in the browser's default blue or visited purple when the tokens file declares a link or accent token |
| `unused-token` | on by default (`checks.unusedToken`), info: scrollbar, selection, caret or focus tokens in the tokens file that no applied rule in any captured state uses, once per run |
| `hidden-at-rest` | on by default (`checks.hiddenAtRest`): more than 20% of the viewport's text, by count or area, still at opacity under 0.1 or `visibility: hidden` after motion settles, once per state; a state's `intentionallyHidden` and `waitFor` hidden selectors, closed disclosures, screen-reader-only text and positioned layers are exempt |
| `edge-text` | on by default (`checks.edgeText`): body text closer than 16px (12px under 480px wide) to the viewport's left or right edge, except inside full-bleed media |
| `cramped-padding` | on by default (`checks.crampedPadding`): text closer than 4px to the inner edge of the bordered or filled box around it; boxes under 24px tall are exempt |
| `heading-rhythm` | on by default (`checks.headingRhythm`): a heading whose gap above is smaller than or equal to its gap below |
| `type-legibility` | on by default (`checks.typeLegibility`): body text under 12px or interface text under 11px, line height under 1.2 on multi-line body text, justified body text, capitals runs over 30 characters, letter-spacing beyond ±0.1em; one finding per problem and value per state |
| `numeric-align` | on by default (`checks.numericAlign`): a mostly numeric table or list column set left-aligned or without tabular figures, once per column |
| `ragged-row` | on by default (`checks.raggedRow`): cards in one visual row of a repeated collection whose bottoms differ by more than 8px, once per row |
| `row-align` | on by default (`checks.rowAlign`; `tolerance` in CSS px, default 1): among at least 3 stacked sibling rows, the same control (the j-th text input, select, switch, checkbox, button or swatch) starting off the edge most rows share, once per row group; or a row whose controls wrap onto a second line |
| `oversized-control` | on by default (`checks.oversizedControl`; `maxHeight` in CSS px, default 28): a switch, checkbox or radio drawn taller than `maxHeight`, or at least 1.5× the median of the same kind around it, measured by the part it draws, not a touch-padded hit area |
| `sibling-affordance` | on by default (`checks.siblingAffordance`; `minShare` from 0.5 to 1, default 0.6): among at least 4 sibling sections or rows, the ones missing an action (a link, button or field with the same name once the row's own label is stripped) that at least `minShare` of them carry, once per group; hidden, inert and disabled siblings, inner-row actions, a same-kind substitute action and siblings the state's HTML design also leaves without it are exempt |
| `approved-look` | opt-in: runs once a control is approved with `idiom approve` (`checks.approvedLook`; `enabled`, and `tolerances` in CSS px for `size`, `fontSize`, `padding`, `gap`, `radius`, `border` and `position`, default 1, plus `fontWeight`, default 0): an approved control whose parts, fonts, spacing, radius, border, fill or size changed, or that can no longer be found; a state that links a design is skipped |
| `text-occlusion` | on by default (`checks.textOcclusion`): text more than 30% covered, by hit test, by an opaque element painted above it in the same layer |
| `state-jump` | an element present in two linked states (a `from` state and its source, or toggle combinations of one base) that moves or changes size by more than 1px; a state's `intendedChanges` exempt elements |
| `control-gap` | on by default (`checks.controlGap`): text runs, icons and nested controls side by side inside one button, chip, pill or toolbar item whose ink sits closer than `min` (default 4px, at most 12), or a stricter `scopes[].min` inside a named surface; segmented and joined groups, keycaps and symbol affixes are exempt |
| `negative-spacing` | on by default (`checks.negativeSpacing`): a negative `letter-spacing` or `word-spacing` on interface text, once at the element that sets it, except display tracking (letter-spacing on text of at least `displaySize`, default 20px, within `displayTracking`, default -0.03em); `scope: "all"` and `include` widen it to page content, `ignore` narrows it |
| `toolbar-layout` | on by default (`checks.toolbarLayout`): a `role="toolbar"` (or a `selectors` match) whose items wrap to a second row (major), an item whose vertical centre sits more than `centreTolerance` (default 1px) from its row's, or one control whose border, radius or height differs from all its agreeing siblings; segmented groups are exempt |
| `invented-content` | on by default (`checks.inventedContent`), minor: stock names, companies, addresses, 555 phone numbers and example.com emails; unsourced social proof and ratings; all-round or repeated stat strips; leftover `lorem`, `TODO`, `TBD` and `{{…}}`. `copy.properNouns` and glossary terms are exempt; `data-assumed` elements are listed as assumed content instead |
| `component-content` | off until `checks.componentContent.scopes` names a component (major): an item showing, at rest, a kind of content (`text`, `icon`, `image`, `control`, `media`) its law does not allow there or keeps to hover and focus; `image` covers `media`; kinds are measured at capture |
| `a11y-tree-change` | on by default (`checks.a11yTree`): against the baseline's accessibility tree, a control whose name became empty or icon-only and a removed landmark or dialog (major); a heading level change, a field that lost its label, or a control that changed role (minor); a changed non-empty name is never reported; skipped with a reason when there is no baseline tree |
| `keyboard-trap` | on by default (`checks.keyboardTrap`, needs the probe): a Tab cycle smaller than the page that Tab, Shift+Tab, Escape and any visible close control never leave |
| `focus-obscured` | on by default (`checks.focusObscured`, needs the probe): a focused control entirely covered by fixed, sticky or absolutely positioned painted content; partial cover is never reported |
| `spacing-target` | ordered border-box gaps outside declared spacing targets |

Every rule, with why it matters, its severity, its source and how to configure or decide it, is listed in [rules.md](rules.md).

By default, a control whose painted text is a single glyph or symbol (`?`, `i`, `ⓘ`) is a minor `unexplained-control` finding when the probe sampled both hover and focus and neither showed a tooltip, even if it has an `aria-label` or native `title`: neither is visible. Painted `aria-describedby` text or a tooltip on either trigger clears it. Bare icon buttons are not covered by this default, and a control without hover/focus evidence (the probe is off, it was skipped, or the tuple is a sibling coordinate) is not reported. Turn it off with `checks.probe.enabled: false`, or skip specific controls with `checks.probe.skip`.

For stricter explanations (dogfooding request #55), opt in with:

```json
{
  "checks": {
    "explanation": "visible"
  }
}
```

In `visible` mode, an icon or glyph control needs meaningful painted label text, visibly rendered text referenced by `aria-describedby`, or a nonempty `role="tooltip"` observed on **both hover and focus** for that control in the same captured state and viewport. An accessible name, native `title`, hidden description, or tooltip attribute alone does not suffice. Unexplained enabled controls remain major findings; unavailable ones remain minor.

The probe (on by default) collects dynamic tooltip evidence; in visible mode it samples every glyph and icon control, in the default mode only text glyphs. Sampling isolates hover from focus, observes delayed and CSS tooltips, and respects `checks.probe.skip`, `maxControls` and `waitMs` (with a 150ms minimum sampling interval). Icon links are sampled without clicking them. Existing web-step pointer/focus transitions and `state.focus` also record evidence; a keyboard `press`/Tab records the element that actually received focus. A capture window proving only one modality does not prove both. Visible associated descriptions present at capture suffice without a probe. The setting alone does not enable a click probe.

Both modes report disabled or `aria-disabled` buttons labeled “Help”, “View terms”, “Learn more” and similar navigation copy as minor `dead-affordance` findings, suggesting a real destination or a visible placeholder anchor (`href="#"`). Native titles explaining the disabled state do not excuse this dead end; ordinary disabled actions such as Save are unaffected. Placeholder links remain minor debt in both modes. It is minor, below the default `--fail-on major` gate, and there is no separate switch: accept individual instances with a decision or ruling.

Omitting `explanation` (or setting `"default"`) keeps the default judgments, which accept native titles and meaningful accessible names except on probed text glyphs as described above. Older artifacts without painted explanation evidence report `unexplained-control` unavailable in visible mode: recapture them. A fresh static capture measures missing explanations and can report findings even without a probe; collect interaction evidence before judging dynamic tooltips. Captured explanations persist in observation artifacts for offline review. Tooltip evidence carries document/control identity so navigation or replacing a control cannot combine unrelated modalities; recapture older tooltip evidence lacking this identity. Off-screen, fully clipped and transparent text does not supply an explanation.

Opt in to page gutter alignment and word-break measurement independently:

```json
{
  "checks": {
    "bandEdges": { "tolerance": 8 },
    "wordBreak": { "enabled": true }
  }
}
```

Both blocks are absent by default, including in `review --page`. Supplying either block enables that check; `"enabled": false` disables its collection and findings. These settings work with page review, published pages and page-oriented flows, without requiring `checks.page`. Recapture after enabling them: older version 1/2 observations or captures made without the option lack the geometry and report unavailable coverage, rather than a clean result.

`band-edges` compares the first foreground content boxes inside top-level header/navigation, stacked sections and footer, including bands below the fold. It preserves container gutters rather than comparing short logo text. Left and right edges are inferred separately within each state, viewport and scheme: the largest group spanning at most `tolerance` pixels must include at least two bands and a strict majority. Its median is the dominant edge. Ties or insufficient consensus are explained in coverage and produce no finding on that side. Deviations **greater than** the tolerance (default 8px; zero allowed) produce one minor finding per band. Full-bleed foreground media is exempt from voting and reporting; a full-width background behind inset text is still assessed.

`word-break` uses text-node ranges, Unicode word/grapheme boundaries and visible line positions in headings and native/ARIA buttons. It reports one major finding per owner at every affected viewport, including inline-markup continuations. Normal space wrapping, explicit/soft hyphens and scripts with native intra-word wrapping conventions remain quiet. Vertical writing, unresolved automatic hyphenation, clamped candidates and defensive work limits produce explicit incomplete/unavailable coverage; independently confirmed splits still report. Merely enabling CSS hyphenation does not produce a finding.

The font, link, focus, typography, image, layout-shift and interaction-shift checks are on by default and configured independently:

```json
{
  "checks": {
    "fonts": { "enabled": true },
    "links": {
      "enabled": true,
      "external": false,
      "timeoutMs": 5000,
      "budgetMs": 30000,
      "concurrency": 4,
      "ignore": ["/logout"]
    },
    "focusVisible": { "enabled": true, "ignore": [".map-canvas"] },
    "keyboardTrap": { "enabled": true, "ignore": [] },
    "focusObscured": { "enabled": true, "ignore": [] },
    "lineLength": { "enabled": true, "max": 90 },
    "orphanWord": { "enabled": true, "maxChars": 7 },
    "nestedBorder": { "enabled": true },
    "emptyFrame": { "enabled": true, "ignore": [".upload-target"] },
    "repeatedRowOrnament": { "enabled": true },
    "glyphOverIcon": { "enabled": true },
    "nativeScrollbar": { "enabled": true },
    "automationSniffing": { "enabled": true },
    "browserDefaultStyle": { "enabled": true },
    "unusedToken": { "enabled": true },
    "hiddenAtRest": { "enabled": true },
    "edgeText": { "enabled": true },
    "crampedPadding": { "enabled": true },
    "headingRhythm": { "enabled": true },
    "typeLegibility": { "enabled": true },
    "numericAlign": { "enabled": true },
    "raggedRow": { "enabled": true },
    "rowAlign": { "enabled": true, "tolerance": 1 },
    "oversizedControl": { "enabled": true, "maxHeight": 28 },
    "siblingAffordance": { "enabled": true, "minShare": 0.6 },
    "approvedLook": { "enabled": true, "tolerances": { "size": 1, "fontSize": 1, "padding": 1, "gap": 1, "radius": 1, "border": 1, "position": 1, "fontWeight": 0 } },
    "textOcclusion": { "enabled": true },
    "a11yTree": { "enabled": true, "ignore": [] },
    "controlGap": { "enabled": true, "min": 4 },
    "negativeSpacing": { "enabled": true, "scope": "interface", "include": [], "ignore": [], "displaySize": 20, "displayTracking": -0.03 },
    "inventedContent": { "enabled": true },
    "toolbarLayout": { "enabled": true, "selectors": [], "centreTolerance": 1 },
    "images": { "enabled": true, "distortionTolerance": 0.03 },
    "layoutShift": { "enabled": true, "max": 0.1 },
    "interactionShift": { "enabled": true, "minDistance": 4 }
  }
}
```

`checks.a11yTree.ignore` takes two kinds of entry: a CSS selector string, whose subtree capture leaves out of the accessibility tree (recapture to apply), and a `{ "role": "button", "name": "Close" }` pair, dropped from both trees when they are compared (`name` is optional and matches case-insensitively).

`"enabled": false` reports the check skipped. Capture still records the in-page evidence (it is cheap and lets you re-enable a check without recapturing), except links, which make no requests when disabled. Links are checked once per run, after observation, through a cookie-less request context (HEAD, with a GET fallback), so a link to `/logout` cannot end the capture session. Same-origin links are checked by default and external ones only with `external: true`. `ignore` takes absolute-URL or path prefixes that are never requested. 401, 403, 407 and 429 answers and timeouts are recorded as unchecked, never broken. `concurrency` and `budgetMs` bound the work; once the budget is spent, the remaining links are unchecked and coverage says so. The focus sweep runs in the probe pass, after the screenshot, and also honors `checks.probe.skip`. Electron captures record fonts, line length, orphan words, images and layout shift, but not links or focus.

Configure the craft checks in `.idiom/project.json` (every field is optional); layout invariants live in the flow as shown below:

```json
{
  "checks": {
    "minGap": 3,
    "adjacentGap": { "regions": [], "indicatorMax": 16 },
    "centeringTolerance": 1.5,
    "components": [
      { "name": "override dot", "selector": ".bp-override-dot", "width": 8, "height": 8 }
    ],
    "copy": {
      "locale": "en-CA",
      "retired": [{ "term": "Style guide", "preferred": "Brand" }],
      "jargon": [{ "term": "nodes", "preferred": "items" }],
      "glossary": [{ "term": "Patterns-built", "preferred": "Built from patterns" }],
      "schemaWords": ["Stack", "Container"],
      "properNouns": ["Hero Centered", "CTA Centered"]
    },
    "glyphAllow": ["→"],
    "errorPatterns": ["Renderer failed"],
    "probe": { "enabled": true, "respectControlIntent": true, "skip": ["[data-destructive]"], "maxControls": 80, "waitMs": 350 },
    "selectedState": { "minColorDelta": 32 },
    "disguisedControl": { "placeholderPatterns": ["^Ask Builder\\b"], "ignore": [".cmdk-trigger"] },
    "freshState": {
      "historyNames": ["^revert\\b"],
      "historySelectors": ["[data-history]"],
      "unsavedPatterns": ["\\bdraft not saved\\b"],
      "unsavedSelectors": [".dirty-dot"]
    },
    "mirrored": [{ "name": "panel collapse", "a": "#drawer-collapse", "b": "#inspector-collapse", "axis": "vertical" }],
    "scales": {
      "controlHeights": [28, 32, 40],
      "radius": { "control": [6], "card": [8], "panel": [12], "chip": ["full"] },
      "border": { "divider": ["#E5E7EB"], "control": ["#D1D5DB"] },
      "roles": { "chip": [".tag"] }
    },
    "motion": { "maxMs": 150, "durations": [120, 150], "selectors": [".layers-panel"] },
    "fieldGroups": { "inner": 4, "between": 12 },
    "progressWithinMs": 1000,
    "loading": { "delayMs": 1500 },
    "emptyState": {
      "regions": [{ "selector": "main.canvas", "items": ".block" }],
      "auto": true,
      "ignore": [".toast-list"]
    },
    "luminanceParity": { "primarySelectors": ["#publish"], "ignore": [".artwork-preview"] },
    "frame": { "selector": "#page-frame", "minLuminanceDelta": 0.05 },
    "primaryRegion": { "selector": "main.frame", "minShare": { "desktop": 0.65, "laptop": 0.65 } },
    "alarm": { "colors": ["#F59E0B"], "brand": ["#E5484D"], "ignore": [".rating-star"] },
    "naming": {
      "surfaces": {
        "tree": "[role=tree]",
        "breadcrumb": "nav[aria-label=Breadcrumb]",
        "chip": ".selection-chip",
        "toolbar": ".toolbar .node-label"
      }
    }
  }
}
```

`checks.centeringTolerance` below 1.5px is raised to 1.5px, and large type allows 8% of its font size: font metrics and pixel-snapped line boxes alone put a symmetric label up to about 1.4px off its center.

`adjacent-gap` compares interactive controls with each other wherever they sit, so a stepper's −/+ buttons touching their number input, or a composer field's focus ring meeting Send, are reported. A non-interactive bordered shape (a card, a chip) is compared only with neighbors in the same direct parent. Layout regions are never compared: landmarks and `nav`, `main`, `aside`, `header`, `footer`, `section`, `article`, `form` and `dialog` (or the matching roles), direct children of a dialog, and panels that hold a heading or a bordered group of controls. Add selectors to `checks.adjacentGap.regions` for any other region that is flush by design; they are resolved at capture. Non-interactive boxes no larger than `checks.adjacentGap.indicatorMax` (default 16px) in both dimensions, such as status dots and badges, are indicators and are skipped; set it to 0 to compare them. A shape wrapped in an extra unbordered `div` on one side has a different parent and is not compared. Captures from before `outline-offset` was recorded measure the ring by its width alone.

`checks.copy.retired` and `checks.copy.jargon` accept arrays of `{ "term": "...", "preferred": "..." }`. Both values must be nonblank; every hit names the element, observed label, term and concrete replacement and includes an element crop. Retired phrases match case-insensitively anywhere in a longer label ("Style guide: primary color" → "Brand: primary color"). Jargon matches whole words or phrases using Unicode letter/number boundaries, so banning `en` does not ban `enabled`. Terms are literal text, with whitespace normalized. Both lists default to empty. The existing `glossary` array uses the same entry shape but allows `preferred` to be omitted for a ban without a replacement. Visible copy is checked once per element and term; matching `aria-label` and `title` values do not add duplicate hits. Hidden text, code, input contents and `translate="no"` text are excluded; recapture to record the translation attribute on older runs.

Copy owners can optionally keep these settings at the root of `.idiom/glossary.json`, without a `checks.copy` wrapper:

```json
{
  "locale": "en-CA",
  "retired": [{ "term": "Style guide", "preferred": "Brand" }],
  "jargon": [{ "term": "Disclosure", "preferred": "Expand" }],
  "glossary": [{ "term": "Patterns-built", "preferred": "Built from patterns" }],
  "schemaWords": ["Stack"],
  "properNouns": ["Hero Centered"]
}
```

A missing file is normal; malformed JSON, invalid fields or read errors name the file and fail validation. File and project arrays are additive; omitted or empty arrays do not erase the other source. Within each term field, trimmed, whitespace-normalized, case-insensitive duplicates collapse, with the last declaration winning within a source and project config winning over the file. Project locale overrides file locale. `schemaWords` and `properNouns` combine by exact string identity and retain their case-sensitive matching. If the same term appears in several fields, `retired` takes precedence over `jargon`, then `glossary`, producing one finding. Loading never rewrites either source.

Set `checks.copy.locale` to `en-GB`, `en-US`, `en-CA` or `en-AU` for explicit spelling preferences. With no locale, the existing British/American majority heuristic remains: it reports minority spellings only when both variants are present. The spelling check covers a small word list, not a dictionary or translation catalog. Canadian preferences combine `colour(s)`, `favourite(s)`, `behaviour`, `centre/centred`, `grey`, `catalogue` and doubled-l `cancelled/modelling/labelled` with `-ize` verbs (`organize`, `customize`, `optimize`, `recognize`, `synchronize`, `prioritize`, `summarize`, `visualize`, `personalize`) and `analyze`. Australian preferences use `colour(s)` and `organise` and the British forms in that bounded list. The new locales skip `licence/license` because the correct spelling depends on noun/verb context. Each explicit-locale finding gives the observed word and preferred spelling, including plurals and initial or all-capitals casing.

`copy-lint` compares the casing of shared words across sibling labels. Names are not casing slips: list them in `checks.copy.properNouns` (matched case-sensitively as whole phrases, so a mis-cased "Hero centered" is still compared), or mark each item of a picker with `data-idiom-name` when it sits in a list or grid collection (`ul`, `ol`, `li`, `table`, list/grid roles or `display: grid`). A marked item outside a collection is still compared. Glossary, token and locale rules apply to named items as usual.

`overflow-clip` reports boxes that hide part of their content. Crop-to-fit media is the design, so a box with no text of its own whose children are all `iframe`, `img`, `video` or `canvas` elements (or wrappers holding exactly one, such as a scaled thumbnail frame) is not reported, nor is a box marked `data-idiom-crop`. Text clipped inside either is still reported by `clipped-text`. `data-idiom-*` attributes are read at capture, so recapture after adding them.

`element-overlap` reuses browser hit tests across intersecting boxes, keeps menus and dialogs separate from the content beneath them, and avoids repeating narrow-viewport overlap findings. `clipped-text` measures text lines against clipping boxes and reports the owner, overflow and kind of cut; intentional ellipses, line clamps, scrollable content and peeking carousel cards are excluded. `field-group` follows labels to their controls and helper/status text: `checks.fieldGroups.inner` sets the minimum space inside each group (default 4px), and `.between` sets the minimum between groups (default 12px, at least `inner`). These measurements are stored with captures for offline review; older captures show unavailable coverage until recaptured.

`checks.components` compares every rendered match with its declared width, height or both. At least one positive finite dimension is required. `name` is optional and defaults to the selector. An omitted dimension is not checked. When `tolerance` is omitted, each dimension's allowance is the **smaller of 15% of that declared dimension and 1px** (`min(dimension * 0.15, 1)`). An 8×8px declaration allows ±1px: 12×12px is reported, while 8.5×8.5px passes. A 4×20px declaration allows ±0.6px in width and ±1px in height. Both undersize and oversize count; a difference exactly equal to the allowance passes. Findings print the applied pixel allowance for each axis.

For existing two-axis declarations, an explicitly supplied `tolerance` object keeps the earlier defaults: omitted numeric fields become `ratio: 0.25` and `px: 4`, and omitted `mode` becomes `"looser"`. Thus `"tolerance": {}` allows the **larger** of 25% and 4px, and `"tolerance": { "px": 2 }` allows the larger of 25% and 2px. Set `mode: "tighter"` to use the smaller allowance; mode alone keeps the explicit object's 25%/4px defaults. For example, these component declarations choose both policies explicitly:

```json
[
  { "name": "dot", "selector": ".dot", "width": 8, "height": 8,
    "tolerance": { "ratio": 0.15, "px": 1, "mode": "tighter" } },
  { "name": "badge", "selector": ".badge", "width": 20, "height": 12,
    "tolerance": { "ratio": 0.25, "px": 4, "mode": "looser" } }
]
```

For one-axis declarations, a lone `px` or `ratio` tolerance is the sole allowance;
no second unit is added. Ratio means the absolute target multiplied by the ratio.
With both numbers, `mode` chooses the smaller (`"tighter"`) or larger (`"looser"`,
the default). Omitted tolerance still means min(15%, 1px). An explicitly empty
or mode-only object retains the historical 25%/4px defaults.

```json
[
  { "selector": ".add-tile", "height": 56, "tolerance": { "px": 8 } },
  { "name": "sidebar", "selector": ".sidebar", "width": 280, "tolerance": { "ratio": 0.05 } }
]
```

The tile passes at heights from 48px through 64px, inclusive, whatever its width.

Captures record the selected tolerance policy for offline review. Older captures without `mode` keep the larger-of policy with their stored numbers; recapture to adopt the new omitted default.

### Declare spacing targets

`checks.spacingTargets` defaults to `[]`. Declare an ordered pair or the gap
between consecutive visible direct element children of each matched container:

```json
{
  "checks": {
    "spacingTargets": [
      { "between": [".field-group-a", ".field-group-b"], "gap": 8,
        "axis": "vertical", "tolerance": { "px": 2 } },
      { "within": ".field-groups", "gap": 8 },
      { "between": [".icon", ".label"], "gap": 0,
        "axis": "horizontal", "tolerance": { "px": 0 } }
    ]
  }
}
```

`axis` defaults to `vertical`; `horizontal` measures left-to-right instead.
A vertical gap is `second.y - (first.y + first.height)`; horizontal uses `x`
and `width`. These are signed border-box gaps in CSS pixels, independent of
CSS `gap`, margins and padding. Overlap or reversed visual order yields a
negative gap. Targets and tolerance numbers must be finite and nonnegative;
zero gaps and zero tolerance are allowed. Tolerance uses the one-axis policy
above, except omitted/empty/mode-only tolerance defaults to 1px. A ratio of
0.25 on an 8px target allows ±2px; on a zero target it allows 0px. With both
units, `mode` defaults to `looser`. Raw measurements are compared inclusively:
8±2 passes at 6 and 10; only diagnostic numbers are rounded.

`between` requires exactly one visible match per selector, in declaration
order. Missing, hidden-only, ambiguous or invalid CSS selectors produce
unavailable coverage rather than a pass. `within` measures every visible
container separately, using only direct `container.children` in DOM order:
text nodes, grandchildren and hidden or zero-size children are excluded.
Rendered boxes with visible, nonzero-opacity ancestors count even offscreen.
A missing container or one with fewer than two visible children is
unmeasurable. Other containers and pairs still produce their findings.

Failures use `idiom:spacing-target`, major by default. Configure severity using
the existing `.idiom/rules.json` policy:

```json
{
  "version": 1,
  "overrides": [{ "id": "spacing-minor", "match": { "rule": "idiom:spacing-target" },
    "action": "severity", "severity": "minor", "reason": "Low-impact layout" }]
}
```

Capture stores declarations, concrete selector identities and unrounded boxes
before interaction probing. Offline review uses that saved evidence even if
project targets later change. Older captures without spacing evidence report
unavailable coverage with a recapture reason; a captured empty list is
not applicable. Recapture to apply new or changed targets.

### Infer component sizes from design prose

Without any declaration, sizes stated in the project's design file (`design.designFile`, `DESIGN.md` by default) next to a name are inferred: "override dots … about 8px" (both axes, for round things such as dots, avatars, swatches, indicators and icons), "chips 24px high" (height only), "panels 280px wide" (width only) and "cards 320×200px". Token tables and type scales ("Spacing steps are 4px and 8px", "Body text is 13px") are ignored, as are fenced blocks. Capture resolves each inferred name to a selector, preferring the class token whose words contain the name in order (`bp-override-dot` for "override dot") and falling back to `aria-label` words, and judges it with the default tolerance. A one-axis statement checks only that axis. Findings cite the line ("inferred from DESIGN.md:12"); `idiom context` lists the inferred sizes, and report coverage shows the selector each one matched, or that nothing matched. An explicit `checks.components` entry with the same name, or with the resolved selector, wins. To stop an inference, reword the sentence or declare the component explicitly. Electron captures do not infer components.

`target-size` checks every captured viewport by input class without configuration: fine-pointer desktop viewports use a 24×24 CSS pixel minimum; widths strictly below 768px and viewports with touch signals use 44×44. `checks.targetSize` overrides these defaults:

```json
{ "checks": { "targetSize": { "fine": 24, "coarse": 44, "narrowBelow": 768 } } }
```

Every captured viewport is checked: widths strictly below `narrowBelow` use `coarse`; wider viewports also use `coarse` when captured input signals show touch points, a coarse pointer or no hover. Otherwise they use `fine`. The 24px figure comes from WCAG 2.2 AA criterion 2.5.8 (Target Size, Minimum); spacing-based exemptions are not assessed. Partial blocks fill in these defaults; values must be positive and `coarse` must be at least `fine`. Findings state the viewport, input class and minimum, and a control may produce a finding at each affected viewport.

A project viewport can set `"touch": true`, for example `{ "name": "tablet", "width": 1024, "height": 768, "touch": true }`, to enable Playwright's `hasTouch`. Capture records pointer, hover and touch-point signals for offline checks. Captures from before these signals were added classify by width alone.

`primary-region` measures the visible width of the widest element matching `checks.primaryRegion.selector` against the viewport width. `minShare` is a fraction (0–1], either one number or a record keyed by viewport name; viewports without a minimum still report the measured share in coverage. `alarm-at-rest` looks only at icon-like ink (top-level SVGs, `<i>`, icon classes, `data-icon`, symbol-only text). It reports warning glyphs and alert/warning/error-named icons, colors within reach of `checks.alarm.colors`, and saturated reds far from the brand palette (`checks.alarm.brand` plus non-warning design tokens) on icon-sized, single-hue icons. Amber is judged only when configured, because it is also a common brand and rating color. Icons inside `aria-invalid`/`role=alert` regions or error messages, beside status text ("failed", "required", `checks.errorPatterns`), in destructive controls (Delete, Remove), on states whose id names an error, or matched by `checks.alarm.ignore` are exempt. `cross-surface-naming` reads, for each `data-node-id` inside each declared surface, its `aria-label` or the text it owns (excluding nested node rows and `aria-hidden` separators), and reports a node whose labels differ, case-insensitively, as one finding listing every surface's label. Declare at least two surfaces. All three resolve their selectors at capture, so configure them before capturing; older captures report unavailable coverage until recaptured.

A web or Electron flow can declare an app shell:

```json
{ "shell": ".ed-shell" }
```

Every captured tuple checks exact `scrollHeight === clientHeight` equality and that the shell's vertical box stays inside the viewport. Shell findings name measured dimensions and extending descendants, including visually hidden, clipped or absolutely positioned elements that contribute scroll geometry. Independently scrolling panel content is bounded by its own scrollport. A missing, ambiguous or invalid shell selector fails explicitly. Ordinary scrolling pages can omit `shell`.

Declare floating overlay peers in the project's optional checks block:

```json
{
  "checks": {
    "shellVisibility": {
      "floatingOverlays": ["#selection-toolbar", "#selection-breadcrumb"]
    }
  }
}
```

Only these peers are compared, after viewport and ancestor clipping; any positive-area intersection is reported. Hidden or absent overlays are inactive, edge touching passes, and the same element or an ancestor/descendant wrapper pair is excluded. Fixed roots and `pointer-events: none` roots still count. Declarations must be nonblank and unique. Invalid CSS and missing captured measurements report unavailable coverage. Fresh captures without either declaration skip this check; older captures request recapture, as do newly configured overlay selectors absent from the capture. No panel is scrolled automatically. Shell and overlay evidence is retained separately for every tuple, including those sharing a screenshot.

Compound controls and sibling chrome are opt-in too:

```json
{
  "checks": {
    "compoundControls": { "tokenMax": 4, "minInset": 2 },
    "siblingChrome": { "regions": [".left-panel header", "nav.rail"] }
  }
}
```

`compoundControls` turns on `compound-control`; both fields are optional. `tokenMax` (1–8, default 4) is the longest adornment or select value compared, and `minInset` (default 2) is the smallest gap an adornment keeps from the input's inner edge, which is otherwise the input's own leading padding (with a 1px allowance). Adornments are short, non-interactive text painted over a text-like input; pseudo-element (`::after`) suffixes are not seen. Select values are recorded at capture, so older captures report `compound-control` as unavailable until recaptured.

`siblingChrome.regions` lists the chrome regions to compare: headers, rails and toolbars that should look the same in every sibling state. Avoid whole panels, whose content legitimately differs. States are compared only when they declare siblings (see below); a control counts when it appears in every other sibling at the same viewport and color scheme, with at least two such siblings. Region selectors are resolved at capture.

Touch emulation already existed through per-viewport `"touch": true`; `touch-reachability` adds detection on top of it. Enable it with an empty block:

```json
{ "checks": { "touchReachability": { "ignore": [".intentionally-hover-only"] } } }
```

On a tuple whose captured input is no-hover touch (`hover: none` plus a coarse pointer or touch points; narrow width alone does not count), capture looks for enabled controls in the viewport hidden by `visibility: hidden` or zero effective opacity, including an ancestor's. Display-none chains, `[hidden]`, inert and `aria-hidden` trees, closed dialogs and details, menus, listboxes, tooltips, closed popovers, disabled controls and `ignore` selectors are excluded. After the DOM, observations, screenshot and console are saved, and before the interaction probe, Chromium forces `:hover` on the nearest painted owner and its ancestors and reads the computed result. A finding needs a positive hidden-to-visible reveal and no painted, enabled, tap-focusable target in that owner (the card itself or a companion button) whose CSS `:focus`/`:focus-within` reveals it too. Keyboard focus on the invisible action does not count, because touch users cannot reach it. Hidden controls are never clicked, focused or hovered. The scope is CSS only; JavaScript tap handlers are not explored. At most 100 controls are diagnosed per tuple; the rest are reported as partial coverage. If forced states cannot be cleared, touch evidence is unavailable and the probe is skipped for that tuple. Desktop and Electron captures skip the check. Findings anchor on the visible owner and name the control in their verification params.

`liveness` samples dynamic text twice in a single ~1.5s window per tuple, before static observation and the screenshot:

```json
{ "checks": { "liveness": { "selectors": ["#published-countdown"], "auto": false } } }
```

`selectors` names exact targets, which can be split-digit markup or any text expected to change. `auto` (default `true`) also finds painted `[role="timer"]` elements and elements whose whole text is a countdown with three or more colon-separated fields (`01:23:45`, `0:00:00:00`); prose, dates and two-field times such as `10:30` are not matched. `{}` turns on automatic discovery only. A target whose numbers are all zero in both samples is reported as `idiom:liveness-all-zero`; any other identical pair is `idiom:liveness-unchanged`. Text that changed passes, including a timer that starts at zero and then begins counting. Opted-in timers are expected to update within the interval, so list finished or intentionally static timers, and minute-only counters, under `ignore`. Each tuple with the block pays the ~1.5s wait once, only when it has targets; captures without the block do not wait. Missing, invalid, detached, hidden or empty targets are reported as unavailable coverage, never as stalls. Both checks need fresh capture evidence: older captures, and captures taken with different `touchReachability` or `liveness` blocks, request recapture.

`media-fill` judges gallery thumbnails from the pixels actually captured. A frame is the visible box of an `img`, `iframe`, `video` or `canvas` at least 48×48 px, clipped by its nearest overflow-clipping ancestor inside the card; it belongs to a gallery when the card is one of three or more same-tag, same-class siblings, so a lone hero or brand tile is never sampled. At capture, each frame's edges are sampled from the screenshot: a row (or column) is solid when 98% of its samples are within `tolerance` of its commonest color, and a band is the run of solid rows of one color from an edge. A band counts only when its color is the frame's backdrop (the media's own background or the nearest opaque background behind it), so a screenshot with white margins in a tinted frame is content, not a gap. Findings are one per gallery: an edge band at least `bandThreshold` deep, matching bands on opposite edges each at least half of it (letterboxing), or an entirely blank frame. They are `major` when at least three frames and half the gallery share the defect, otherwise `minor`.

```json
{ "checks": { "mediaFill": { "bandThreshold": 0.2, "tolerance": 8, "ignore": [".hero-art"] } } }
```

`bandThreshold` (default `0.2`, between 0 and 1) is applied when checks run, so changing it re-judges stored evidence without recapturing; `tolerance` (default `8`, 0–64 per channel) is a capture-time measurement parameter. `ignore` excludes media inside matching selectors, and `"auto": false` turns the check off. Images that had not loaded at capture and frames outside the screenshot are noted in coverage, not reported. Captures from earlier versions report the check as unavailable until recaptured.

`collection-actions` is advisory and does nothing until you declare the collections of user-created objects to judge; which actions a product needs is yours to decide:

```json
{ "checks": { "collections": [{ "selector": ".page-card", "name": "page" }, { "selector": ".project-row", "actions": ["open", "delete"] }] } }
```

`actions` defaults to all of `open`, `rename` and `delete`. For up to five rendered items per collection, capture records whether the item opens (it is or contains a link, is a button, is focusable, or has a pointer cursor), the names of every control inside it (hover-revealed ones included) and its menu triggers (`aria-haspopup="menu"`, or buttons named more, options, actions, menu or `⋯`). With `checks.probe` enabled, a read-only pass on the first rendered item opens each menu trigger and right-clicks the item, and records the names of the `[role=menuitem]` entries that appear; menu items are read, never clicked, so a destructive Delete entry is seen without being invoked. Menus that are not `role=menu` (plain popovers of buttons) are not read. Verbs match whole words: open, view or edit; rename or edit name/title/details; delete, remove, trash or discard. A missing verb is a `minor` finding whose explanation starts with "Heuristic:". When an item has a menu trigger the probe did not open, the check does not guess: it notes "menu trigger(s) not probed; enable checks.probe" in coverage instead. Selectors must be unique; invalid, unmatched or newly declared selectors are coverage notes.

`selected-state` compares the selected option's background, border, outline, box-shadow, text color, weight and indicator elements against its siblings; `selectedState.minColorDelta` (default 24, on a 0–255 channel scale) is how far a color must move to count as visible. Properties that already vary between unselected options, such as each swatch's own fill, are not used. `dialog-shell` judges only dialogs already open in the captured state; use states or steps to open the ones you want reviewed. Title sizes are compared with the other dialogs captured in the same run at the same viewport, not against a fixed scale. Captures from earlier versions report both checks as unavailable until recaptured.

Patterns are case-insensitive regular expressions and extend the built-in ones (undo/redo names, "unsaved", placeholder copy); selectors are resolved at capture time and stored with the observations. `disguisedControl.ignore` exempts a deliberate field-shaped trigger. Comboboxes, popup buttons (`aria-haspopup`) and launchers that show a keyboard shortcut (`⌘K`, a `<kbd>`) are never reported as disguised, and an ellipsis alone ("Save as…", "Loading…") is not placeholder copy.

`motion` records actual geometry/opacity animation during existing web steps (`click`, `dblclick`, `drag`, `fill`, `press`, `select`) and the opt-in interaction probe. The probe is on by default (as above). Semantic panels, drawers, menus, popovers and dialogs are recognized automatically; `checks.motion.selectors` adds custom surfaces. Tooltips are checked for observed duration and reduced motion, with no missing-transition warning for tiny tooltips. The defaults are `maxMs: 150`, `durations: []` (no discrete scale), `selectors: []`, and `minExtentPx: 24`. Beyond these surfaces, `motion` reads the action timelines for content that snaps: tab and segmented-control swaps, inline expand/collapse, list items added or removed, toasts and status messages, and client-side route changes (`idiom:motion-snap`). A snap is a visible change of at least `minExtentPx` pixels with no animation or transition on the changed element or an ancestor and no View Transition; text-only changes, focus rings and changes to the clicked control are ignored. Each surface and kind of change is one finding listing every action, and its fix names a transition from `durations` (else 150–250ms ease-out) and the property to animate. Durations use milliseconds; delays and disabled effects do not count. Findings name the surface, action, property and measured value. Progressive JavaScript motion avoids a snap finding but has unavailable duration assessment.

Choose the media preference in `.idiom/project.json` for each audit:

```json
{ "capture": { "reducedMotion": false } }
```

This normal-motion capture reports snapped surface toggles as major findings, and judges every content change directly. For a reduced-motion audit, use `"capture": { "reducedMotion": true }` (the default): actual running motion is major, and disabled transitions pass. Under reduced motion an instant change is correct, so in this default capture the probe replays each suspected content snap once under normal motion to confirm it (at most one replay per surface and kind of change, six per state); the replay is evidence only, and the reduced-motion audit is unchanged. Snaps are judged only from normal-motion windows. Web steps are judged in a `reducedMotion: false` capture, or when the probe confirmed the same surface; other unconfirmed changes are listed as not judged in coverage. Overlay surface snaps still need `reducedMotion: false`. Review with `idiom review <flow> --from <runId> --deterministic-only` uses the stored action evidence. Recapture older runs to enable this check. URL-only captures without probing and unsupported capture paths, including Electron, show unavailable coverage; incomplete windows explain their limitations and cannot establish a missing transition.

`mirrored-control` compares declared pairs per capture. Selectors are resolved at capture time; recapture after adding a pair. `axis` describes the mirror line: `vertical` (the default) means left/right panels, `horizontal` means top/bottom. Each panel is inferred as the outermost ancestor on the control's side; if either control has no such panel, distances are measured to the mirror axis through their nearest shared ancestor (or the viewport center). A selector that matches nothing skips the pair with a coverage note. Kind and type comparisons exclude hidden graphics and clipped accessibility labels, and retain the computed font of visible text inside `display:contents` wrappers and literal `::before`/`::after` glyphs. Unsupported generated content (such as CSS counters) reports unavailable coverage for that pair; other configured pairs still run, with pair-specific coverage notes. Captures without this text/font evidence also show unavailable coverage and need recapturing.

`scale-conformance` judges each property and role against the scale you declare in `checks.scales`, or, where a list is empty, against what the run itself does most of the time. A declared scale reports every value off it, once per value with a count and examples, wherever it appears in the run. Without one, a value is reported only when at least three elements share a prevailing value that outnumbers everything else two to one, and the value is a sharp outlier: half or double a height or radius, square corners among rounded ones, a pill or an ellipse among rounded rectangles, or a neutral border color far from the prevailing one. Products that are uniformly tight, or split between two sizes, are not judged. Roles come from the element: buttons, selects, text inputs and ARIA buttons/comboboxes/tabs/menu items are controls; `article` is a card; `dialog`, `aside` and menus/listboxes are panels; `hr`, `role="separator"` and elements drawn with a single thin border are dividers. Chips have no default. Selectors in `scales.roles` replace the default for their role; they are resolved at capture, so recapture after adding them. Radius `"full"` means a pill or circle (`9999px`, or `50%` on a square); `50%` on a rectangle is an ellipse and never matches `"full"`. Colors may be hex or `rgb()`/`rgba()` and match within a small tolerance after compositing over the element's background. Borders drawn in a control's own fill, and the borders of focused or selected controls, are not judged; nor, without a declared scale, are circular icon buttons or hued accent rules.

`control-anatomy` measures a chevron or icon against the control's single-line label (its text ink center) when it has one, else against the box's vertical center, and reports more than 1px. It covers selects (native, `role="combobox"`, and buttons with `aria-haspopup`), icon-only buttons and segmented-control members. A chevron may be an svg/img/icon element, a `▾`-style glyph, or a `background-image`, which capture measures from computed background geometry. Native selects that keep the browser's own chevron are skipped for offset and size; chevrons drawn with `::before`/`::after`, or backgrounds idiom cannot parse, are disclosed in coverage as unmeasured rather than guessed. Captures from earlier versions report the check as unavailable until recaptured.

`luminance-parity` needs both schemes in one run (`"colorSchemes": ["light", "dark"]`); with one scheme it still measures primary-action contrast and reports parity as unavailable. Background samples use hit-tested paint stacks, including sibling backdrops behind translucent surfaces. Elements are paired across the two captures by structural path, so a theme that renames classes still matches. A surface is reported when its background does not cross relative luminance 0.5 (moving at least 0.25) in the direction its nearest painted container does, and a strict majority of its nearest four comparable neighbors (same container, controls with controls, light-scheme luminance within 0.10) flip with the container; with no comparable neighbor it is not judged, so a deliberate accent or a light canvas region stays quiet. Each finding is reported once, on the scheme where the surface disagrees with its surroundings, with both captures as evidence. `luminanceParity.ignore` exempts intentional fixed-color content (artwork, previews) from parity, never from contrast. Primary actions are form submit buttons, buttons and links marked `data-primary="true"` or `data-variant="primary"`, and anything matching `luminanceParity.primarySelectors`; disabled controls (including inherited fieldset disability) and icon-only actions are skipped. Every label color (child spans, literal `::before`/`::after` text, a submit input's explicit or browser-provided default label) is measured against its composited background and must reach 4.5:1; this does not replace or suppress the axe-based `contrast` check.

`frame` runs only when `checks.frame.selector` is set. Capture samples each matched frame at 25%, 50% and 75% along every edge, just inside and just outside, and reads the real surround from the page's paint stack, including painted layers with `pointer-events: none` such as a canvas sibling (they are made hit-testable for one synchronous pass, then their exact inline styles are restored). An edge separates when the fill luminance differs by at least `minLuminanceDelta` (default 0.05, on the 0–1 relative-luminance scale), or a painted border or an unclipped shadow shows that much difference; one such edge is enough. Fill, border and shadow measurements retain element and ancestor opacity groups. Solid inset shadows contribute to sampled backgrounds and label contrast within their opacity groups. Solid shadow layers are composited in CSS order, including exposed portions of lower layers; unsupported blurred overlaps and unresolved outer-shadow occlusion are unavailable. Blurred, rounded or transformed inset-shadow geometry is unavailable. Outer shadows that may reach a sample from outside their owner's box (ink overflow the hit stack cannot see) make that frame surround or label backdrop unavailable unless an opaque layer above them covers the point; a 2D-transformed owner's reach maps its shadow offset and blur through the composed transform matrix (translations add nothing), while 3D transforms reach everywhere. Border cues are sampled at the border itself: a border clipped away (by `overflow` or `clip-path`) or painted over is unavailable rather than measured. Unsupported border colors, shaded styles (`inset`, `outset`, `groove`, `ridge`) and border images make the border assessment unavailable; independent measured fill or shadow cues still count. Unsupported pseudo-element decoration makes the affected frame unavailable. Occluded or unresolvable edges make the check unavailable rather than report an invisible frame, and edges outside the viewport are not judged.

Both checks use solid paint only: backgrounds composited through alpha and opacity, over the browser canvas. Non-default background clipping, gradients, background images, bitmap/replaced content (including canvas and SVG), filters and blend modes that reach a measurement are reported as unmeasured in coverage instead of guessed. Selectors are resolved at capture; captures from earlier versions report both checks as unavailable until recaptured.

`fresh-state` runs only on states marked `"fresh": true` — first load, no prior interaction — and reports its coverage as skipped elsewhere. Mark only states reached with no prior interaction; for Electron states, which run after earlier steps, `fresh` is your declaration, not something idiom can enforce:

```json
{ "id": "first-load", "description": "Editor opened cold", "url": "/editor", "expect": {}, "fresh": true }
```

`empty-frame` reports a bordered or filled box with nothing visible inside it, at the viewports where it is empty. When a state shows a box empty on purpose, such as an upload area before anything is dropped, list it in the state's `intentionallyEmpty` selectors; the box and everything inside it are skipped for that state only. Use `checks.emptyFrame.ignore` for boxes that are meant to be empty everywhere:

```json
{ "id": "import", "description": "Import, nothing dropped yet", "url": "/import", "expect": {}, "intentionallyEmpty": ["#dropzone"] }
```

`hidden-at-rest` reports a state where more than a fifth of the text in the viewport is still invisible (opacity under 0.1, or `visibility: hidden`) after motion settles, which is what a scroll reveal that never fired looks like. Some states keep content hidden on purpose in the page's flow, such as a panel faded out until a choice is made. List that content in the state's `intentionallyHidden` selectors; the content and everything inside it are skipped for that state only. Selectors a `waitFor` step waits to become hidden are skipped too:

```json
{ "id": "plans", "description": "Plans, nothing chosen yet", "url": "/plans", "expect": {}, "intentionallyHidden": ["#plan-details"] }
`state-jump` compares a state with the states the flow links it to: the state it is reached `from`, or, for a toggle combination, its base and the combinations one toggle away. An element present in both that moves or changes size by more than 1px is reported, including the control that was clicked. A state reached by a step that sends a request is observed after the response has rendered, so a button that wraps once its done message appears is reported against the state before the submit. When a state moves or resizes something on purpose, such as a sidebar that collapses to a rail, list it in that state's `intendedChanges` selectors; the element and everything inside it are skipped for that state's pairs:

```json
{ "id": "rail", "description": "Sidebar collapsed to a rail", "from": "editor", "steps": [{ "action": "click", "selector": "#collapse" }], "expect": {}, "intendedChanges": ["#sidebar"] }
```

### Layout invariants

Declare structural layout constraints in a flow's optional `invariants` array. Web and Electron states can add their own assertions:

```json
{
  "id": "studio-lab",
  "title": "Studio",
  "intent": ["Keep the editor chrome aligned."],
  "setup": [],
  "invariants": [
    { "name": "controls", "selector": ".ed-controls", "height": 64 },
    { "selector": ".panel", "width": { "min": 280, "max": 480 } },
    { "align": "bottom", "selectors": [".drawer-head", ".ed-controls", ".inspector-head"], "tolerance": 0 },
    { "edge": ".canvas:top", "equals": ".ed-controls:bottom", "offset": 16 }
  ],
  "states": [
    {
      "id": "editor",
      "description": "Editor with inspector",
      "url": "/editor",
      "expect": {},
      "invariants": [
        { "name": "inspector", "selector": ".inspector", "width": 320, "tolerance": 0.5, "optional": true }
      ]
    }
  ]
}
```

State assertions add to flow assertions; an empty state `invariants` array preserves the flow assertions. Route-generated states inherit the flow assertions too. Each assertion may have a `name`. Measurements use live border boxes in CSS pixels at every viewport and color scheme, including hidden and offscreen matches. Dimensions check every match; alignment compares every matched edge and passes when the largest difference is within `tolerance`. Offsets require exactly one match per selector and mean `edge = equals + offset`; signed offsets and pseudo-classes such as `.canvas:not(.hidden):top` are supported. Edges must share an axis.

Dimensions accept exact nonnegative numbers or inclusive `{ "min": 280, "max": 480 }` ranges. `tolerance` defaults to zero and expands equality or range bounds in pixels. Missing selectors produce a distinct finding. `optional` defaults to false; setting it to true skips the whole assertion only when a required selector is absent. Present mismatches, ambiguous offsets and invalid CSS still fail.

Declarations and selector measurements are stored at capture time, so `idiom review studio-lab --from <runId> --deterministic-only` works without a browser and keeps the captured contract even after a flow edit. Unconfigured captures produce no layout findings. Legacy observations without invariant evidence still load and report this check's coverage as unavailable; recapture to measure the assertions.

A `group` invariant checks that a list only holds items that belong to it — a project's page switcher listing another project's pages. Name the list (`group`), the items inside it (`items`), and exactly one of `attribute` (compared exactly) or `text` (a regular expression; capture group 1, or the whole match without groups, is compared). Without `owner` the list element itself carries the expected value; with `owner` it comes from that selector, which must match exactly one element:

```json
"invariants": [
  { "name": "page switcher", "group": ".page-switcher", "items": ".page-link", "attribute": "data-project-id" },
  { "group": ".page-switcher", "items": "a", "owner": ".project-title", "text": "^(\\S+)" }
]
```

Every matched list is judged on its own and `items` is scoped to it; hidden items count, since a closed switcher still holds its stray pages. An item with no value (attribute missing, pattern not matched) is a stray, and an owner with no value is its own finding rather than a pass. Each polluted list is one `group-invariants` finding naming the stray items. Values are stored at capture time, so `--from <runId> --deterministic-only` re-judges them offline; earlier captures report the check as unavailable.

A `share` invariant asserts that every match of `selector` shares one edge (`top`, `right`, `bottom`, `left`) or dimension (`width`, `height`) within `tolerance`. With `within`, matches are compared only with others inside the same container: each match joins the innermost `within` match that holds its centre, and matches outside every container are not compared, so two toolbars at different heights do not fail a shared-top law. Containers are matched by geometry, so a popover overlapping another container can be grouped with it. Zero-size matches are ignored.

```json
"invariants": [
  { "name": "Toolbar buttons share a height.", "share": "height", "selector": ":is([role=\"toolbar\"]) :is(button)", "within": "[role=\"toolbar\"]", "tolerance": 1, "optional": true }
]
```

Project-wide invariants go in `checks.invariants` in `.idiom/project.json`. They are measured in every state of every flow, before the flow's and state's own, and their findings name the origin `project`. `group` invariants are flow- and state-only.

### Laws learn compiles

When a director states a measurable law, `idiom learn` (and `idiom ruling --wording`) writes configuration for the deterministic check that measures it, instead of a prose ruling only the model reviewer reads. The diff starts with one line naming the check and scope, for example `Compiles to control-gap: parts inside a control keep at least 4px apart, scoped to the toolbar ([role="toolbar"]).` Laws are written to `.idiom/project.json`, never to flow files:

| The words state | Example | Check | Configuration |
| --- | --- | --- | --- |
| A minimum gap (at most 12px) | "nothing in a toolbar sits closer than 4px, glyph to glyph or glyph to button" | `control-gap` | `checks.controlGap.scopes[]`, or `min` when no surface is named |
| No negative spacing | "never use negative word-spacing on chrome text" | `negative-spacing` | `enabled`; `scope: "all"` for any text; the surface added to `include` |
| Centring within a tolerance | "labels in the toolbar are centred within 1px" | `text-centering` | `checks.textCentering.scopes[]`, or `centeringTolerance` |
| A shared top edge or height | "toolbar buttons share a height within 2px" | `layout-invariants` | a `share` invariant in `checks.invariants` |
| Equal widths for fields | "fields in a field group are equal widths" | `layout-invariants` | a `share: "width"` invariant in `checks.invariants` |
| A surface stays on one row | "the toolbar is always exactly one row" | `toolbar-layout` | a `law: "one-row"` entry in `checks.toolbarLayout.scopes[]` |
| Controls vertically centred | "every toolbar control is vertically centred" | `toolbar-layout` | a `law: "centred"` entry (tolerance from "within Npx", default 1px) in `checks.toolbarLayout.scopes[]` |
| What a component shows | "cards show an icon and name; previews only on hover" | `component-content` | an entry in `checks.componentContent.scopes[]`: `allow` from "show A and B", `hoverOnly` from "B only on hover", everything else but the banned kinds from "no previews in cards" or "cards never show images" |

Unstated share tolerances default to 1px. Centring tolerances below 1.5px are measured at the 1.5px font-metric floor, and the diff says so. Learned scopes and invariants carry the director's sentence as their `name`, and findings cite it.

The surface comes from a fixed vocabulary, so the same words always give the same configuration: toolbar → `[role="toolbar"]`, menu → `[role="menu"], [role="menubar"]`, field group or fieldset → `fieldset, [role="group"]`, form → `form`, dialog or modal → `dialog, [role="dialog"]`, tab list or tab bar → `[role="tablist"]`, navigation or nav → `nav, [role="navigation"]`. Another surface ("in the inspector") is resolved from `--selector`, then from the state's newest capture; without either it does not compile and the diff says why. Words that do not compile stay an observation in `idiom learn` and a ruling in `idiom ruling`. `idiom ruling` uses the vocabulary only. Share laws on buttons or items must name a surface; menu items, tabs and fields imply menu, tab list and form. One-row and controls-centred laws compile only on a toolbar: the vocabulary's toolbar, or a surface outside it whose name ends in "toolbar" or "bar" ("the selection toolbar", "in the format bar"). Centring sentences about any other surface, or about labels and text, stay with text-centering or do not compile. A one-row sentence about another surface does not compile and says why. "Horizontally centred" is never a toolbar law. A content law's component is the sentence's subject ("cards show…", "section cards never show…") or the noun after "no previews in"; it resolves like any other surface, so "cards" needs `--selector .card` or a capture, and `idiom ruling` compiles it only for a vocabulary surface. Kind words: name, title, label, text, heading, caption, description, copy and link are `text` (a link is measured by what it shows); icon and glyph are `icon`; image, picture, photo, thumbnail, preview, screenshot and illustration are `image`; media, video and embed are `media`; button and control are `control`. Only an exclusive statement compiles: "show only A and B", a verb followed by nothing but kinds ("cards show an icon and name"), a ban ("never show", "no previews in") or a hover-only phrase; an item negated after a comma ("buttons show text, not icons") is banned. A ban or hover-only phrase also needs a plain list of kinds, so a limit ("no more than two buttons in the toolbar") does not compile. Observations that mention content ("the nav contains too many links", "the modal includes a button that is too small") and words that name no kinds ("the cards feel cramped") do not compile, nor do kinds with no component ("previews only on hover"), which say to name it. The surface can be the sentence's subject ("the toolbar is…"); a modified noun outside the vocabulary ("the selection toolbar") is kept whole and resolved like any other unknown surface.

Words that state a law but cannot configure it (a 16px minimum gap, a 0px centring tolerance) and every other banned property are recorded by `idiom learn` as an observation, in the director's words, with a `Not compiled to a check:` line explaining why. `idiom learn --ruling` always records a ruling, and only it does. `idiom learn --undo <id>` reverses a law's edit ([undo a learn](commands.md#undo-a-learn)). A second law for a surface that already has one is refused; edit the entry in `.idiom/project.json`. Laws are listed under Craft checks in `idiom context`.

### Probe

The interaction probe is on by default for web flows, and it clicks things. Turn it off with `"checks": { "probe": { "enabled": false } }`, or per state with `"probe": false`. It runs at each state’s designated coordinate in a disposable context, using the flow assignment and restore ladder described above, never clicks controls whose names look destructive (delete, publish, sign out, pay, …) or match `probe.skip`, and records each control's observable effect. To probe only some states, set `checks.probe.enabled: false` and give those states `"probe": true`.

The probe opens disclosures and checks what they reveal. Every `<details>` summary, `aria-haspopup` control and `aria-expanded` control it reaches is a disclosure. When one opens, the probe finds what it revealed (its `aria-controls` target, its open `<details>`, a newly opened region, or a newly visible positioned element near the trigger), probes that surface's controls as nested items even when it is a plain positioned `div`, and observes the revealed page in place. A nested item one step below a disclosure that switches it into a new mode (a new field appears or a surface opens, without navigating) is observed the same way, named `<disclosure> › <item>`. The geometry, gap, overlap and native-control checks then run on each revealed state ([rules](rules.md)). `checks.probe.disclosures` (default `true`) turns the revealed observations off; `checks.probe.maxRevealed` (default **12**, `0` records none) caps them per state, and the rest are recorded unavailable with the reason `revealed-state limit (checks.probe.maxRevealed)`. A revealed observation runs inside the control's own attempt (or the nested-menu) budget and takes at most 3 seconds; one that runs out of time is recorded unavailable and never turns the control into a timeout. A revealed state is observed once, at the state that opened it; reused results do not carry it.

`checks.probe.commandPalette` names a command palette shortcut in Playwright key syntax, for example `"Meta+K"`. It is pressed exactly as written, with no platform remapping, so use `"Control+K"` for an app that listens for Ctrl. Once per state, before the controls, the probe blurs focus, presses the shortcut, waits up to 1.5 seconds for a new dialog, listbox or menu, records up to 60 visible entries (options, menu items and links, with each link's destination), and closes it with Escape. If the page did not return to its baseline, the next control replays the state first, so control results are unaffected. The palette's entries count as entry points for [`duplicate-entry`](rules.md#duplicate-entry); a palette that does not open is noted in coverage. No shortcut is pressed when the setting is absent.

When what a click opens is an overlay (a popover, menu, listbox or dialog, not an in-flow panel), the probe also tests how it closes: Escape, a click on an empty point outside it, and a click into a visible same-origin iframe, for the [`popover-dismissal`](rules.md#popover-dismissal) and [`focus-return`](rules.md#focus-return) checks. The pass runs with `checks.probe.disclosures`, inside each control's budget, for at most 12 overlays per state; tests that run out of budget are reported as not reached in probe coverage. A flow's `explicitDismiss` selectors name modals that need an explicit action, so they are not clicked outside ([flow manifest](schemas.md)).

Disclosures the probe never opened are listed by `idiom coverage` (text and `--json`), `idiom coverage --states` and the report's coverage section, with the reason (not reached, skipped, timed out, or no probe at that state). A disclosure counts as opened when the probe completed a click on it or any captured state shows it open. Captures from before the inventory say so instead of passing.

The probe never clicks a control whose click is a no-op by design: a selected tab or option (`aria-selected="true"`), a checked radio or menu radio (`aria-checked="true"`, a `:checked` radio or its label) and the current item (`aria-current`). Their hover and focus are still sampled for tooltips. Switches and checkboxes toggle, so they are still clicked. Set `checks.probe.respectControlIntent` to `true` to also skip pressed toggles (`aria-pressed`), any other `aria-checked`/`aria-selected` control and drag handles, before sampling. It defaults to `false` and has no effect when probing is off.

With this setting, controls with `aria-pressed`, `aria-selected` or `aria-checked` equal to `"true"`, a meaningful `aria-current`, or a checked native radio are recorded with an `already selected: …` skip reason before hover or click. Empty `aria-current` and `aria-current="false"` mean no current item. Drag handles are recorded with a `drag handle: …` reason when `draggable="true"`, their `aria-roledescription` contains “drag”, or their name contains the whole word move, drag or reorder. These records retain the control's name, selector and region, including menu items; the probe does not first select a sibling. Checked radios and selected tab/radio role elements receive explicit skip records without expanding probing to unselected inputs or links.

The same option records real `filechooser` events and supported native picker activation as `filechooser`/`picker` effects. No file selection or value change is required, and no files are supplied. Successful native `showPicker()` calls and uncanceled, enabled color-input activation count; canceled clicks, disabled inputs, unsupported text inputs, range inputs with datalist ticks, listbox selects (`multiple` or `size` greater than 1), and inert picker-named buttons receive no picker exemption. Single-select dropdowns with omitted `size` or `size="1"` remain eligible. Opened non-file pickers are dismissed with Escape after recording. These effects prevent dead-control findings and count as primary actions rather than duplicate focus destinations. Recapture after enabling the option: offline review honors recorded skips/effects regardless of current settings, while older captures still load with their original evidence.

### Build gate

`idiom check --gate` ([commands.md](commands.md#gate-a-build)) reads an optional `checks.gate` block:

```json
{
  "checks": {
    "gate": {
      "budgetMs": 180000,
      "nonUi": ["server/**", "scripts/**", "migrations/**"],
      "repeatedChange": { "enabled": true, "minAreaRatio": 0.1 }
    }
  }
}
```

- `budgetMs` — the gate's wall-clock budget in positive integer milliseconds (default **180000**, three minutes). `--budget` overrides it for one run.
- `nonUi` — project-relative globs (`*`, `?`, `**`) of changed files that never affect what renders. A change touching only these, documentation, tests, CI configuration and lockfiles skips the gate. Use it for server-only directories when the import graph is incomplete (any dynamic or unresolvable import), which turns the gate's graph-based non-UI detection off.

- `repeatedChange` — the [repeated-change question](rules.md#gate-questions): when most items of a repeated container (a list, table, grid, feed or configured region) change the same way and the change is large, `check --changed` and `check --gate` ask a decision question (exit 4) instead of passing it. `enabled` (default **true**) turns it off with `false`. `minAreaRatio` (above 0, at most 1; default **0.1**) is how large the changed items' pixel difference must be, as a share of the container's former area.

No key has a default in the stored configuration, and the block is excluded from baseline configuration hashes and capture-settings identity: it changes what the gate selects, never what a check reports.

### Stress profiles

`idiom check <flow> --stress [profile]` captures worst-case content and viewports
with the existing deterministic checks ([commands](commands.md#stress-the-content-and-layout)).
Configure the opt-in `checks.stress` block in `.idiom/project.json`:

```json
{
  "checks": {
    "stress": {
      "profiles": ["long-text", "empty", "huge-numbers", "rtl", "zoom-200", "narrow"],
      "gate": true,
      "fixture": {
        "param": "stress",
        "flows": ["booking"],
        "profiles": ["long-text", "empty", "huge-numbers", "rtl"]
      }
    }
  }
}
```

- `profiles` — a nonempty list without duplicates; defaults to all six profiles.
  A specific `--stress <profile>` overrides this list for that run.
- `gate` — defaults to false. When true, `check`, `check --changed`,
  `check --gate` and baseline record/advance captures include these profiles.
  Stress findings then belong in baselines, so only new regressions block.
- `fixture.param` — a query parameter your app recognizes; a letter followed by
  letters, digits, `_` or `-`. For a booking state at `/book?slot=1`, the
  `long-text` capture visits `/book?slot=1&stress=long-text`. Have your fixture
  handler load an actual long name from this parameter. Idiom replaces an
  existing parameter of the same name and preserves other parameters and the
  fragment. This is labelled **fixture hook** in reports.
- `fixture.flows` — optional nonempty list of flow ids; absent, the hook covers
  every web flow.
- `fixture.profiles` — optional nonempty list without duplicates, from
  `long-text`, `empty`, `huge-numbers`, `rtl`; absent, all four. Viewport profiles
  cannot use a data hook.

For content profiles without a covering fixture hook, reports explicitly say
**DOM substitution**. Assertions about the state's real content pass before
substitution. `long-text` triples each text node with at least three ASCII
letters, expanding its first word without breaks (capped at 48 characters).
`empty` removes list children and clears optional text fields, retaining required
fields and navigation/menu/toolbar lists. `huge-numbers` replaces standalone
integers with `987,654,321`, retaining decimal parts, signs, currency and percent
symbols; date, time, version and phone-number patterns are left alone. Substituted
text is not translated. Code, scripts, styles, editable text, SVG, hidden content
and masked regions are skipped; optional textarea values can be cleared by
`empty`. DOM substitution does not update application data or trigger input
handlers, so a fixture hook gives stronger evidence about the real application.
`rtl` without a hook sets the root's `dir="rtl"` before app scripts.

`zoom-200` halves viewport dimensions rather than setting CSS `zoom`; `narrow`
uses 320px and borrows height and touch from the narrowest declared viewport.
Profiles run only in the default scheme on web flows, excluding generated toggle
combinations. Reserved viewport names beginning `stress-` cannot be declared.

Unlike `checks.gate`, this block is part of the baseline configuration hash.
Adding or editing it stales existing baselines; recapture and explicitly accept
a baseline after reviewing the new coverage. Nothing changes for projects that
leave the block absent.

### Turn-end check

The Claude Code plugin's Stop hook checks the UI an agent changed before the agent finishes its turn ([Claude Code reminders](mcp.md#claude-code-reminders)). It reads an optional `checks.turnEnd` block:

```json
{
  "checks": {
    "turnEnd": {
      "enabled": true,
      "budgetMs": 90000,
      "failOn": "major",
      "rounds": 3
    }
  }
}
```

- `enabled` — `false` turns the check off; the hook falls back to the once-per-epoch reminder (default **true**).
- `budgetMs` — the check's run budget in integer milliseconds, 1000 to 100000 (default **90000**). The cap keeps the check inside the hook's 120-second provider timeout.
- `failOn` — the lowest severity that blocks the agent: `blocker`, `major` or `minor` (default **major**). Judged findings never block.
- `rounds` — how many times, 1 to 8, the hook may block in one session epoch (default **3**). Continuation Stops re-check repairs in the same turn. After the final allowed block, a repair still gets checked; remaining findings report `idiom: OPEN <n> findings after <rounds> rounds` and let the agent finish. Skips, deferrals and CLI launch failures preserve used rounds.

Set `IDIOM_NO_TURN_END=1` in the agent's environment to turn the check off for one machine or session without editing the project; the hook again falls back to the reminder. `agent.hooks: false` still turns off both hooks entirely, and also the project-level hook `idiom init` writes to `.claude/settings.json`: `idiom init --wire` and `idiom upgrade` then remove Idiom's entry from that file ([commands.md](commands.md#wire-agents-ci-hooks-and-autobuild)). `IDIOM_BIN` names the Idiom CLI the hook runs (a `.js`/`.mjs`/`.cjs` path runs under Node, anything else runs directly); unset, it runs the same pinned release the plugin's MCP server uses.

Completed attempts settle the digest captured before checking. A skipped/deferred dirty tree is not checked again until it changes, without claiming successful coverage. Edits during a check stay due. To ship despite a finding, only on explicit user instruction, record an acknowledgement with `idiom decide --finding <id> --ack "User requested ship anyway" --reason "<the user's words>"`; accepts remain repair judgments and do not waive findings.

No key has a stored default, and the block is excluded from baseline configuration hashes and capture-settings identity: it decides when a check runs and what blocks the agent, never what a check reports.

### Development-server warning

A capture from a development server (a framework's dev mode instead of a production build) carries error overlays, unminified timing and dev-only console warnings, and the findings they cause are not real. `capture` and `check` look for these signs on each captured HTML page and, when one is found, print one warning naming it and record it in `run.json` as `devServer` ([commands.md](commands.md#capture)):

- a Vite client script (`/@vite/client`);
- a webpack dev-server or hot-middleware client script (`webpack-dev-server`, `__webpack_hmr`, `webpack-hot-middleware`);
- a framework error overlay element: `<vite-error-overlay>`, `<nextjs-portal>`, `#webpack-dev-server-client-overlay` or `#react-refresh-overlay`;
- a Next.js development build (`__NEXT_DATA__` with `buildId: "development"`, or a `/_next/static/development/` script);
- a React development build (a `react.development.js` or `react-dom.development.js` script, or React's development-only debug fields on rendered elements).

To fix it, capture a production build: set `server.build` and a production `start` command, or a `server.production` block (see [Production builds](#production-builds)). When a development server is intended, silence the warning:

```json
{ "checks": { "devServer": "allow" } }
```

`"warn"` (the behavior when the key is absent) detects and warns; `"allow"` skips detection, so nothing is recorded. Detection never fails a capture and changes no finding, so the key has no stored default and is excluded from baseline configuration hashes.

## Rules

The optional `.idiom/rules.json` is strict and versioned. Missing means the empty default `{ "version": 1, "overrides": [] }`; a present unreadable, malformed, or invalid file fails validation and review. Each ordered override has a unique `id`, a nonempty conjunctive `match` using `fingerprint`, `category`, `flow`, `state`, and/or `rule`, exactly one `action` (`suppress` or `severity`), and a nonblank `reason`. A severity action also requires `severity`; suppress actions forbid it. Suppression always wins, while the last matching severity override supplies the effective severity.

## Baselines

Configure a project-relative or absolute local directory in `.idiom/project.json` if needed:

```json
{
  "baselines": { "directory": ".idiom/baselines" }
}
```

A baseline is recorded only from a clean tree. `check` (when it would record the first baseline) and `baseline record|accept` check this before they start the server. These paths never make the tree dirty, because Idiom writes them during a run (`check` itself writes only those Git does not track):

- `.idiom/finding-names.json`
- `.idiom/finding-renames.jsonl`
- `.idiom/ruling-names.json`
- `.idiom/reports/`
- `.idiom/cache/`
- `.idiom/agent-hooks/`

Git-ignored paths never count either. Untracked files that are not ignored do count, and so does the baseline directory itself: commit a recorded baseline before the next run records again.

When a baseline is refused over a dirty tree, the refusal's `Fix:` line names the dirty paths and suggests them for `ignoreDirty`. Follow it only for files the application does not consume, such as build or tracker configuration.

For repositories with a busy ticket tracker, exclude its changes explicitly:

```json
{
  "baselines": { "ignoreDirty": ["tickets/**", ".ab/**"] }
}
```

Both `directory` and `ignoreDirty` are optional. Omitting `directory` retains `.idiom/baselines`; omitting `ignoreDirty` or setting it to `[]` preserves normal cleanliness rules. Patterns match normalized paths **relative to the Git repository root**, including when the Idiom project is nested in a monorepo. Supported syntax is `*` (within a segment), `?` (one character), and `**` (whole path segments, with `**/` matching zero or more directories). Absolute paths, parent traversal, negation, braces, extglobs, root aliases and repository-wide wildcard forms are refused.

`idiom validate` rejects patterns whose union excludes the entire tracked/untracked nonignored file inventory, or which overlap discoverable application inputs. Protected inputs include project/flow configuration, local design/token/reference files, manifests, lockfiles, compiler/framework configuration, conventional source/asset trees, route/layout modules and their local dependencies, literal build/setup inputs, local package scripts (including nested `--cwd`, `--prefix` and `-C` invocations), Electron entrypoints and discoverable symlink targets. A declared input directory protects future descendants as well. Errors name `baselines.ignoreDirty[index]`, the offending pattern, an input and why it is protected. Validation reads scripts without executing them. Arbitrary shell execution, dynamically constructed paths and remote dependencies cannot be exhaustively inferred: keep exclusions limited to files the application does not consume.

The same policy governs preflight, provenance and the final source snapshot after runtime teardown. `run.json` and tuple metadata retain `source.ignoredDirtyPaths`, a sorted audit of excluded dirty paths seen at either snapshot (including an empty array for an opted-in run). A rename is clean only if both old and new paths are excluded. Nonexcluded dirt at either snapshot keeps `source.dirty` true. If the source HEAD changes during capture, the initial commit remains the recorded identity, `source.changedDuringCapture` is true and baseline recording refuses. These are snapshots, not a continuous filesystem monitor. Older run records remain readable.

To isolate capture from changes or merges in the invoking checkout, use [`capture` or `check --ref HEAD~1`](commands.md#capture-a-fixed-commit). Reports and baseline records still land in the invoking project.

**The base cache.** `check --gate`, `check --changed` and `baseline advance` keep captures of a build's base commit in `<git-common-dir>/idiom/base-cache/<project key>/<flow>.json` (the project key hashes the project's path inside the repository). It sits inside Git's own directory, so it is never tracked, never makes a tree dirty, and is shared by every worktree of the checkout: a base one build captured is reused by the next. Entries use the baseline record format, keyed by commit, checks configuration hash and the Idiom build that wrote them (an entry from another Idiom version or build is never reused), with up to twenty records per flow. Deleting the directory is safe; the next gate captures the base again. See [Gate a build](commands.md#gate-a-build).

**Advancing on every merge.** `idiom baseline advance` keeps the base current so gates compare with a stored record instead of capturing the base or falling back to gating every open finding. With no flow it covers every flow, and reports one line per flow:

- `advanced`: the missing tuples were captured at the target commit and one record there was written to the base cache (and, with `--commit-file`, to `.idiom/baselines/<flow>.json`).
- `current`: a stored record already speaks for the target by the gate's own rule, so nothing was captured. The rule is the same one the gate uses: a record at the target, or at an ancestor with only non-UI or bookkeeping changes since and the same checks configuration. That rule is how the advance decides which flows a merge affected. A merge that touches no UI captures nothing.
- `covered`: another advance is already running on this commit or a newer one, so this one stops waiting, captures nothing and exits 0. It applies only when the other advance will leave nothing to do: the same Idiom build and checks configuration, every flow this one would advance, and no `--commit-file` here. If the other advance then fails, the next advance picks the commit up.
- `superseded`: a stored record is newer than the target, so the older advance writes nothing and exits 0.
- `absent`: the flow is not on the target yet. This is not a failure.
- `FAILED`: the capture threw or any tuple failed. **Nothing is written**: the previous baseline stays in place. The command prints `idiom: baseline advance failed for <flow> at <sha>: <reason>; the previous baseline is unchanged` on stderr and exits 2.

The advance captures only what the **target** commit declares (its own flow and project files), so a branch that adds states or viewports never makes the target's advance fail. Advances of one project are serialised by a lock beside the base cache (`advance.lock`). The target is resolved before waiting, and the lock records the commit its holder is advancing. A second advance that is not `covered` waits up to `--wait` (default `30m`) and then fails, naming the holder; once it has the lock it resolves the target again, in case the branch moved. A lock whose process is gone, or that is over two hours old, is taken over. If an intermediate merge's advance never ran, the next one covers everything since the last stored record.

## Finding names

In a linked Git worktree, finding names union `.idiom/finding-names.json` with the primary checkout's, so a worktree keeps the names main already gave its findings. When the two disagree, this checkout's names win and the run prints one warning line (see [finding names](commands.md#review)). A throwaway worktree that should not consult the primary at all can opt out:

```json
{
  "findingNames": { "isolatedRegistry": true }
}
```

The `--isolated-registry` flag on `check`, `review` and `baseline record|accept` does the same for one run and overrides the key. An isolated worktree still reads the primary checkout's finding renames (`.idiom/reports/finding-renames.jsonl`, and a committed `.idiom/finding-renames.jsonl`): they only map names a [kept build run](commands.md#where-gate-runs-are-kept) was renamed from, and never refuse a run.

## Build runs

A finished `idiom check` in a linked Git worktree (an Autobuild build, say) is also kept in the primary checkout's `.idiom/reports/.builds/`, so its findings can be listed, reviewed and counted after the worktree is gone ([where gate runs are kept](commands.md#where-gate-runs-are-kept)). Set `buildRuns` in `.idiom/project.json` to change how many are kept; the checked project's file (in a build, the branch's copy) decides:

```json
{
  "buildRuns": { "keep": 30, "days": 14, "maxGB": 4 }
}
```

- `keep`: the newest kept runs to retain (default 30). `0` keeps none: build runs are then seen only through the tickets they file.
- `days`: kept runs older than this are pruned (default 14, at least 1).
- `maxGB`: the most disk space kept runs may take in total, in GB of 1024³ bytes (default 4; fractions such as `0.5` work). Past it, the oldest are pruned first until the total is at or under the cap, even if that removes the run just kept.

Pruning happens on each new keep. A run with a decision recorded on its findings is never pruned; remove it by hand from `.idiom/reports/.builds/` when you no longer need it. A run open in `idiom report --review` is left until the review ends. Both still count toward `maxGB`, so the directory can stay over the cap when they alone exceed it. Pruning by size prints one line on stderr naming the runs removed and the space freed. [`idiom doctor`](commands.md#doctor) warns when the disk runs low.

## Attribution

When `check` ties a new finding to the commit that likely introduced it ([commands.md](commands.md#where-a-new-finding-came-from)), it shows any ticket id named in that commit's subject or body (a merge's pull request title included). The default pattern matches keys like `ABC-123` and local tracker ids like `file-263`. To use your tracker's form instead, set a regular expression; it replaces the default:

```json
{
  "attribution": { "ticketPattern": "#\\d+" }
}
```

Every distinct match is recorded, in order; the first is shown. The default `[A-Z]+-\d+|file-\d+` also matches strings such as `UTF-8`. A pattern that does not compile fails validation.

## Nightly

[`idiom nightly`](commands.md#nightly) files each new finding cluster at or above a severity as a triage ticket. Its flags override these:

```json
{
  "nightly": {
    "severity": "major",
    "labels": ["idiom", "design-qa"],
    "out": ".idiom/reports/nightly",
    "triageState": "Inbox",
    "base": "origin/main",
    "requireCurrent": false
  }
}
```

`severity` is `blocker`, `major` (default) or `minor`. `labels` are added to every ticket (default `["idiom"]`), each starting with a letter or digit and using only letters, digits, `:`, `.`, `_` and `-`; the first is the label nightly lists to recover what it filed when `.idiom/filed-tickets.json` is missing, so keep it stable. Each finding's category is added as a label too. `out` is where proposals go without autobuild, relative to the project. `triageState` names the state nightly creates tickets in when the ticket source can't discover states (`ab ticket states` fails); in-progress detection is then skipped. When discovery works, it must be a triage-role state, and nightly files there instead of the first one. On Autobuild 2 the only triage state is `triage`; any other name makes the tracker unusable. `--triage-state` overrides it, and `idiom watch` reads it too. Commit `.idiom/filed-tickets.json` after a run.

`base` is the ref nightly compares the checkout with before it checks anything (default the remote HEAD, `origin/HEAD`); set it when the remote HEAD is not the branch your nightly should match. Nightly fetches it first. When HEAD is behind it, nightly still checks but files nothing unless `--file-stale` is passed, and exits `2`. `requireCurrent: true` (or `--require-current`) checks nothing at all on a stale checkout. See [What was checked](commands.md#nightly).

## Escalations

[`idiom escalations --answer`](commands.md#escalations) answers Autobuild design escalations that a ruling, decision or learned law already settles. To have [`idiom watch`](commands.md#watch) run that pass on every look:

```json
{
  "escalations": { "watch": true }
}
```

`watch` is off by default. Run `idiom escalations` by hand first to see what it would answer. On Autobuild 2 the pass posts guidance to the build's channel instead of answering; the build stays blocked until its lead decides.

## Learning from corrections

[`idiom learn --corrections`](commands.md#learn-from-your-own-corrections) proposes decisions from your own edits of an agent's verified UI changes. It is off by default:

```json
{
  "learn": {
    "corrections": {
      "enabled": true,
      "agentAuthors": ["build-bot", "build-bot@example.com"]
    }
  }
}
```

`enabled: true` makes a passed gate or verify record the verified origin and lets the daily batch run. `agentAuthors` lists extra author or committer names or emails (case-insensitive, non-blank) whose commits are an agent's, beyond the built-in agent trailers and identities. Leaving the key out changes nothing else.

## Unattended conditions

When nightly, `check --gate` or `idiom verify` cannot start the app, has no usable baseline, or finds a state whose `expect` no longer matches, it exits 2 with one line and files one triage ticket per distinct cause ([commands.md](commands.md#unattended-runs-never-fail-quietly)). This sets where the gate and verify step file; nightly files through its own `--tracker`:

```json
{
  "unattended": {
    "tracker": "auto",
    "labels": ["idiom", "idiom-condition"]
  }
}
```

`tracker` is `auto` (default: file when `autobuild.toml` is above the project and `ab` is on `PATH`), `autobuild` (file, and say so on stderr when it cannot), or `off` (record for `idiom doctor` only). The environment variable `IDIOM_UNATTENDED_TRACKER=off|autobuild|auto` overrides it. `labels` follow the `nightly.labels` rules; the first is the label listed to find a condition's ticket again, so keep it stable. Conditions never change what is detected, only where they are filed.

## Update check

Idiom checks the npm registry for a newer release at most once a day and says so on stderr, in `--json` output and over MCP. To turn that off for everyone working in this project:

```json
{
  "updateCheck": false
}
```

The `IDIOM_NO_UPDATE_CHECK=1`, `NO_UPDATE_NOTIFIER` and `CI` environment variables turn it off too. See [Update notices](commands.md#update-notices) for exactly what is requested and where the answer is cached.

## Reports to the maintainers

Interactive `idiom init` and `idiom upgrade` ask once whether to send anonymous usage reports to the Idiom maintainers, and store the answer:

```json
{
  "report": true,
  "reportId": "6f1d5c1e-6a9b-4c7e-9d2a-0b1c2d3e4f50"
}
```

- `report` — `true` sends reports, `false` never does. Absent means nobody was asked, and nothing is sent. Commit it: one answer covers everyone who uses this checkout.
- `reportId` — the anonymous project id the reports carry, a random UUID written when reports are turned on. Turning reports off keeps it.
- `IDIOM_NO_REPORT=1` blocks sending whatever the project file says, and the question is not asked.

`idiom report --show` prints the next report, `idiom report --off` and `--on` change the answer. See [Reports to the maintainers](architecture.md#reports-to-the-maintainers) for exactly what is sent and what never is.

## Coverage

Leave internal fixtures and frozen prototypes out with `coverage.exclude` in `.idiom/project.json`:

```json
{ "coverage": { "exclude": ["/lab/**", "apps/web/**"] } }
```

A glob starting with `/` matches the route; any other matches the project-relative source file. `**` crosses path segments, `*` and `?` stay within one, everything else is literal (so `/p/[id]` names that dynamic route), and a trailing `/**` also matches its base (`/lab/**` matches `/lab`). Source globs exclude only that source, so a route another app also serves stays listed. The header says how many routes were excluded (`6 found, 3 excluded (coverage.exclude), …`), and `--json` lists them under `excluded`. With `--crawl`, sources are URLs, so only route globs apply.

## Briefs

`idiom brief` reads an optional `brief` block (see the [design decision briefs guide](brief.md)). `idiom init` scaffolds it with an empty `references` list and a `$comment` explaining it:

```json
{
  "brief": {
    "references": [
      { "name": "Linear", "tier": "bar", "note": "Dense lists that stay calm" },
      { "name": "Figma", "tier": "always", "note": "Canvas tile controls appear on hover and stay small" },
      { "name": "Platform defaults", "tier": "floor", "note": "Never below native control sizes and contrast" }
    ]
  }
}
```

`brief.references` names the products that set the bar for this project's UI: `name`, a lowercase `tier` (`bar`: match or beat it; `always`: always compare against it; `floor`: never fall below it), a `note` on what to take from it and an optional `url`. Triage reads them with PRODUCT.md (`design.productFile`) as context. An entry's optional `pages` (up to 20 `{ "surface", "url" }` objects) names the product's equivalent public screens, such as `{ "surface": "editor selection toolbar", "url": "https://…" }`; `idiom brief research` captures the one whose surface best matches the request ([comparable research](brief.md#comparable-research)). When `.idiom/project.json` is created and an existing PRODUCT.md lists products under `## Comparable products`, `idiom init` seeds `brief.references` from them; an existing `project.json` is left alone.

`brief.researchBudgetMs` (default `900000`, 15 minutes; 60000–3600000) is the wall-clock budget for `idiom brief "<request>" --research`, covering triage, research and options. `brief.researchMaxSearches` (default `5`; 1–20) bounds the web searches for each research question. See [brief.md](brief.md#two-ways-to-research).

`brief.ticketTemplate.sections` changes the rendered brief's headings. The default follows autobuild's spec standard: `What and why` (`decision`), `Acceptance criteria` (`criteria`), `Out of scope` (`outOfScope`) and `Evidence` (`evidence`). Each section is `{ "heading", "content" }`, with `content` one of `decision`, `options`, `criteria`, `outOfScope`, `evidence`, `references` or `text`; a `text` section carries a fixed `body`:

```json
{
  "brief": {
    "ticketTemplate": {
      "sections": [
        { "heading": "What and why", "content": "decision" },
        { "heading": "Why (evidence)", "content": "evidence" },
        { "heading": "Acceptance criteria", "content": "criteria" },
        { "heading": "Out of scope", "content": "outOfScope" }
      ]
    }
  }
}
```

`decision`, `criteria` and `evidence` must each appear exactly once, and no kind other than `text` may repeat. The `brief` block does not affect check results or baseline hashes.

## Autobuild

**Supported Autobuild versions.** Idiom's wiring works on Autobuild 1.0.x, 1.1 through 1.11.1, and 2.x through 2.1.1, the newest release it is tested with. Autobuild 2 has its own configuration, so it gets its own form of the gate.

### Autobuild 2

The gate is one entry in `[verify].commands`, the list of shell commands Autobuild runs in order for every build:

```toml
[commands]
setup = "npm ci"

[verify]
commands = [
  "npm test",
  "idiom check --gate --fail-on major --deferred warn",
]
```

`idiom init --wire --yes` and `idiom upgrade --yes` write it to the shared `autobuild.toml`, printing the diff; without `--yes` they show the diff at a prompt first. They change two keys at most:

- **`[verify].commands`** gets the gate as its last entry. Your existing commands, their order and your comments are kept, and a second run changes nothing. An entry that already passes `check --gate` to Idiom (`npx idiom check --gate …`, or a wrapper with those words) counts as the gate. A script that runs the gate without saying so on its command line is not recognised, so leave wiring off with `--skip-wiring autobuild-gate`.
- **`[commands].setup`** is written only when you have none, so a fresh build worktree has `idiom` installed. It is the install command your lockfile and `packageManager` call for (such as `npm ci`), the same one the GitHub workflow uses. An existing `setup` is never rewritten. When no `package.json` is found it is left unset, and the plan says so.

Autobuild runs the entry with `sh`, so `idiom` must be on the `PATH` of the machine that runs builds. If it is only a project dependency, write the entry as `npx --no-install idiom check --gate --fail-on major --deferred warn`; wiring leaves it as you wrote it.

If the config uses the single `[verify].command` form, or a shape that cannot be edited safely, nothing is written and the output names the change to make.

**Personal setups** (`.autobuild/autobuild.toml`) are not wired yet. Idiom reports the gate as `unavailable` and writes nothing; add `"idiom check --gate --fail-on major --deferred warn"` to `[verify].commands` there by hand. `idiom doctor` reads either file.

**Record the first baseline** on a clean main, as on Autobuild 1.x ([below](#autobuild-1x)), and commit it with the wiring.

**Autobuild 2 role skills.** Autobuild 2 replaces the 1.x phase skills with role skills, so `idiom init --wire` offers four rows for a shared setup (`.agents/skills/`), on the same terms as the [three 1.x rows](#autobuild-1x):

| Row | File | What the section asks for on UI work |
| --- | --- | --- |
| `autobuild-planner` | `.agents/skills/ab-planner/SKILL.md` | Name the flows and states the ticket touches, the design each must match, and the gate |
| `autobuild-coder` | `.agents/skills/ab-coder/SKILL.md` | Read the context and design before editing; run the gate and fix its findings before finishing |
| `autobuild-tester` | `.agents/skills/ab-tester/SKILL.md` | Run the gate, compare each changed state with its design, and report every mismatch |
| `autobuild-code-reviewer` | `.agents/skills/ab-code-reviewer/SKILL.md` | Compare the change with the design and rules, and confirm the gate passed on the current head |

Each section names `idiom context <flow>`, `idiom design show <state>` and the gate, `idiom check --gate --fail-on major`. It is a marked `### Idiom` block under the skill's `## Repository Customizations` heading, the part of a role skill Autobuild keeps for your policy; a rerun replaces only that block. `ab skills upgrade` keeps it, and Idiom never edits `.agents/skills/.ab-pristine/`. A skill without that heading is left alone; run `ab init` to restore the heading, then rerun `idiom init --wire`.

To remove a section, delete its `<!-- idiom:wiring:autobuild-planner:begin -->` / `<!-- idiom:wiring:autobuild-planner:end -->` pair, everything between, and the blank line before it (substitute the row's id for the other roles). A file that had no final newline keeps the one Idiom added. `idiom doctor` reports the four rows with the same statuses as the 1.x ones.

A personal Autobuild 2 setup (`.autobuild/skills/`) is not supported yet: the wiring plan lists these rows as `unavailable`, doctor reports them as `not-applicable`, and nothing is written. If the config and the installed Autobuild disagree on the major version, the rows are `unavailable` with that reason.

The fix step, baseline finalize step, finding verifier, design-review merge rule and `ab-plan`, `ab-implement` and `ab-code-review` skill sections have no Autobuild 2 form. `idiom init` and `idiom upgrade` list each as `unavailable`, and `idiom doctor` names them on one line. To keep the baseline current, use the GitHub job from `idiom init --wire --advance-baseline`, or run `idiom baseline advance` yourself after merges.

If the config and the installed Autobuild disagree (a config that has not been migrated under an Autobuild 2 binary, for example), nothing is written and the reason names both.

### Autobuild 1.x

On Autobuild 1.x the gate is a named step, `[verify.idiom-check]`, that runs `[commands].idiom-check`. The rest of this section applies to 1.x only.

Each wiring run (`idiom init --wire`, `idiom upgrade`, `idiom doctor`) reads the installed version once: from `node_modules/@defrex/autobuild` (in the project or a parent), then an exact or `^`/`~` pin in `package.json`, then `ab --version` when `ab` is on `PATH`. What changes by version:

- **Build inputs.** Autobuild 1.1 moved hydrated inputs (`spec.md`, `context.json`, `guidance.json`, `assets/`) from `.ab/` to a per-session directory named by `$AB_CONTEXT_DIR`. Everything Idiom writes reads `${AB_CONTEXT_DIR:-.ab}/<file>`, which is correct on every version. Idiom's own output stays under `.ab/` (`.ab/idiom`, `.ab/idiom-compare`, `.ab/idiom-decisions`).
- **Merge rules.** On 1.1 or later the design-review rule is written as `[[merge]]`; older versions, or no detectable version, get `[[landing]]`. On 1.8 or later it is scoped to the project's `agent.uiGlobs` with `paths`.
- **Verify stages.** On 1.1 or later `[verify].steps` may group steps into parallel stages (`steps = ["typecheck", ["test", "lint"]]`). Idiom appends `"idiom-check"` as its own stage after the others and leaves a gate you placed inside a stage where it is. `failFast` on the gate step is kept.
- **Verify base.** On 1.10 or later Autobuild gives check steps `AB_VERIFY_BASE`; `idiom check --gate` uses it as its base when no `--changed <base>` is given.

On an Autobuild older than the newest tested release of its own major (1.11.1 or 2.1.1), `idiom doctor` prints one line naming the gap and how to upgrade; it never tells a 1.x project to move to 2.x. After moving a project to Autobuild 1.1 or later, run `idiom upgrade`: it rewrites the finding verifier's command, re-vendors the step skills, and moves an Idiom-written `[[landing]]` rule to `[[merge]]`.

For the implementing caller after a failed check: Fix the top three findings in rank order (function before appearance), re-run, and stop after three rounds, reporting what remains. One round is one repair batch followed by one check; the initial check is not a repair round. Stop earlier when nothing remains. Repair only within the caller's authorization; remaining blocking findings still withhold completion and do not permit suppressions. The verify agent runs once and deposits its verdict; this does not change the pipeline retry policy.

When Autobuild's vendored phase skills exist, `idiom init` and `idiom init --wire` also offer three independent rows: `autobuild-plan`, `autobuild-implement`, and `autobuild-code-review`. Each appends a short marked `## Idiom` section to the corresponding canonical `.agents/skills/ab-<role>/SKILL.md`:

- Plan: for UI tickets, read `idiom context` and any Idiom design export in `${AB_CONTEXT_DIR:-.ab}/assets/design/`, and name the checks the implementation should pass.
- Implement: for UI work, run `idiom check --changed --fail-on major` before finishing, inspect and fix findings within the authorized change, or record why the check or repair could not be completed and what remains.
- Code review: when the ticket includes an Idiom design asset, compare the change with its criteria and cite mismatches in the normal review.

These rows are discovered independently of `autobuild.toml`; missing skills are never installed. At an interactive prompt they start selected, show exact diffs, and can each be deselected. One final confirmation applies all selected wiring together. Any `--dry-run` previews the offer without writing. `idiom init --wire --yes` installs them without a prompt; a plain `idiom init --yes` (no `--wire`) and report-only invocations do not install new skill sections. Reruns preserve current sections byte-for-byte and can refresh older managed sections; `--skip-wiring autobuild-plan`, `--skip-wiring autobuild-implement`, and `--skip-wiring autobuild-code-review` always leave their respective files unchanged.

To remove a section, delete its complete `<!-- idiom:wiring:autobuild-plan:begin -->` / `<!-- idiom:wiring:autobuild-plan:end -->` pair and everything between, including the section's following newline. Substitute `autobuild-implement` or `autobuild-code-review` for the other roles. Preserve all surrounding phase instructions and frontmatter. A source without a final newline gains a separator newline on installation; removal can leave that newline. A later interactive run or `idiom init --wire --yes` may add removed sections again; a plain `idiom init --yes` does not restore them.

`idiom doctor` reports each role as `wired` (current section), `missing` (installed skill without the section), `stale` (older section, malformed markers, invalid identity or unsafe/unreadable path), or `not-applicable` (absent skill). It recommends selecting the row in `idiom init --wire`, or repairing invalid files by hand first.

Commit the live skill changes so every agent shares them. Idiom never edits `.agents/skills/.ab-pristine/`: Autobuild owns that baseline and three-way merges pristine × local live skill × incoming defaults during `ab upgrade`, advancing pristine to the incoming bytes. The isolated sections survive independent upstream edits. Overlapping upstream edits can still produce ordinary Autobuild merge conflicts; inspect its upgrade report and resolve them normally.

Interactive `idiom init` (as the `autobuild-gate` row of its [wiring plan](commands.md#wire-agents-ci-hooks-and-autobuild)) and `idiom upgrade` detect `autobuild.toml` and offer the gate as the default integration, with an exact diff and confirmation. Gate setup installs `.agents/skills/idiom-verify/SKILL.md`, its `.claude/skills/idiom-verify` discovery link and pristine provenance within the same exact-diff consent and rollback boundary; flow discovery remains optional.

With no terminal (a build agent or a setup script), apply every offered change with `--yes`:

```sh
idiom upgrade --yes            # no terminal: apply every offered Autobuild change, printing each diff
idiom upgrade --yes --dry-run  # print the diffs; write nothing
```

`idiom upgrade --yes` wires the gate, installs `idiom-verify` with its discovery link and pristine record, adds the baseline finalize step below, and adds the brief instruction to `AGENTS.md`/`CLAUDE.md`. It prints the same exact diffs a prompt would show, then applies them. `--skip-wiring autobuild-gate` or `--skip-wiring autobuild-baseline` (and `agents`/`claude` for the brief instruction) leaves that surface alone. `idiom init --wire --yes` is the init equivalent, and also adds the phase skill sections above. Without `--yes`, a noninteractive run writes nothing and ends with one line naming the command: `Apply the offered wiring without a prompt: idiom upgrade --yes`.

**First run: record and commit the baseline.** The gate compares a build with the baseline committed on main; a new project has none, so its first gated build exits 2 with `no baseline reachable from base … — fix: idiom baseline record <flow> on a clean main and commit .idiom/baselines`. Run the setup on a clean main. When `idiom upgrade --yes` or `idiom init --wire --yes` wires the gate and a flow has no committed baseline, it records one at clean HEAD before writing the wiring, then names the files to commit. If HEAD is not clean, it records nothing and prints the command instead. Either way, finish on main:

```sh
idiom baseline record <flow>   # only if the setup printed this; once per flow it names
git add -A                     # main was clean: this is the wiring and .idiom/baselines
git commit -m "Wire Idiom into Autobuild"
```

Branch builds from that commit. The baseline finalize step below keeps it current as builds land.

To wire it manually, add the command under the existing `[commands]` table, append `"idiom-check"` to the existing `[verify].steps` array (as its own stage when the array groups steps into stages), and add the verify table:

```toml
[commands]
idiom-check = "idiom check --gate --fail-on major --deferred warn"

[verify.idiom-check]
kind = "agent"
skill = "idiom-verify"
```

**Fix findings inside the build.** To have the gate repair what it finds instead of escalating it, swap the one line:

```toml
[verify.idiom-check]
kind = "agent"
skill = "idiom-fix"  # fixes up to 3 new major findings per round, 3 rounds
```

Keep the same command, step name and order. Interactive `idiom init --wire` and `idiom upgrade` offer the swap (the `autobuild-fix` row) once the gate is wired, and install the `idiom-fix` skill with its discovery link. The swap stays an explicit choice: `--yes` does not apply it. A custom `idiom-check` (a check step or another skill) is never rewritten. `idiom doctor` names the wired skill and reports the gate `stale` if `idiom-fix` is wired but `.agents/skills/idiom-fix/SKILL.md` is not installed (fix: `idiom upgrade`). The full behaviour is in [commands.md](commands.md#fix-findings-inside-the-build).

A round that fixes every finding fails the step on purpose with a "fixed in-build" report, because Autobuild certifies the head it verified. That round uses one verify attempt (`[policy].maxVerifyAttempts`, default 3). The build returns to implement, which keeps the commits, and the next verify cycle passes. If the build has no attempts left, it escalates with that report as the text; its first line, `Idiom fixed every finding in this build; nothing needs a human decision.`, tells the human to let it continue.

**Skipping agent start-up on non-UI changes.** The step has no `paths` filter by default: the gate detects UI changes itself and skips in about a second. But `kind = "agent"` starts an agent session before that skip happens. To avoid the start-up on changes that cannot affect the UI, add an optional `paths` list:

```toml
[verify.idiom-check]
kind = "agent"
skill = "idiom-fix"
paths = ["src/**", "public/**", "styles/**", ".idiom/**", "DESIGN.md"]
```

When no changed file matches, Autobuild starts no agent and records the step `skipped` with `excluded by [verify.idiom-check].paths: …`. Patterns are literals, `*`, `?` and whole-segment `**`; an empty or malformed list is a configuration error, and `always = true` does not stop the skip. A change that touches nothing in the list skips the gate entirely, so the list must cover every file that affects what renders. `idiom init --wire` and `idiom upgrade` keep `paths` on the agent step, and `idiom doctor` reports it on the gate row. (`paths` on the old `kind = "check"` gate step is still treated as the old template and removed when the step is migrated.)

`--deferred warn` prints a busy-host warning for incomplete coverage and allows an otherwise passing check to exit zero. Genuine findings still fail the severity gate, and a check that cannot run still exits 2. JSON retains its deferred verdict and coordinates.

The gate checks only what the build changed, within `checks.gate.budgetMs`, against `--changed <base>` when given, else Autobuild's `AB_VERIFY_BASE` (1.10+), else the merge base with the default branch, and skips at once when no UI file changed. For complete coverage, run the full check on a schedule (nightly CI or cron): `idiom nightly` checks every flow since its baseline and files new findings into the tracker's triage. A slow gate's last stderr line (`Timing: …; slowest: …`) says where the time went. Keep the managed command canonical; shell wrappers are custom wiring and are protected. The scheduled digest recipe is in [commands.md](commands.md#run-in-autobuild).

The skill selects its gate or offline branch from the current logical verify
step in `${AB_CONTEXT_DIR:-.ab}/context.json` and the parsed repository TOML. On exit 4 it deposits
a question snapshot and report, then ends with one `ab escalate` carrying their
exact artifact revisions. Each question includes its finding, crop/evidence paths,
reference values/citations, options and exact `idiom decide` commands. Mixed
ordinary failures retain a fail verdict and disclose the questions.

Guidance resumes the same step. The verifier matches `${AB_CONTEXT_DIR:-.ab}/guidance.json` to the
saved snapshot and applies only explicit choices and reasons through validated
argument arrays with build/escalation provenance. Ambiguous answers ask for
clarification. It immediately commits only decision memory and resulting finding
names, then re-checks once. Because that changes the pinned verification HEAD,
it returns a fail report requesting normal implementation/review re-entry and
verification on the resulting head, even when that informative check passes.
This one-cycle persistence/revalidation handoff lets later builds use committed
memory without asking the resolved question again. The verifier never repairs
product code. The offline branch keeps its independent skip and paired-evidence
contract and runs no additional gate.

Managed old check recipes migrate in place to this agent recipe, preserving step
order, `always`, `afterReconcile` and comments. Custom commands are never rewritten.
Without `--yes`, noninteractive init/upgrade only reports available setup. Edited skills retain
normal upgrade protection. Manual wiring must also install the skill, which `idiom upgrade --yes` does.

Finding verification is separate and optional. The same installed skill is reused. Select `autobuild-verifier` in init's wiring plan if the project uses Idiom-originated tickets; init then offers actual detected flows by name. The selected flow supplies `[commands].idiom-verify` (`idiom verify <flow> --spec ${AB_CONTEXT_DIR:-.ab}/spec.md --out .ab/idiom`; the skill resolves that one token itself and runs no shell, and the older `--spec .ab/spec.md` form is still accepted); the `verify.idiom` agent step uses `skill = "idiom-verify"` and project UI/source, manifest and design/product paths. If narrower paths cannot be established, the preview explains the conservative `"**"` fallback. This step may skip specs without embedded findings unless the build carries an Idiom design asset; the gate covers ordinary UI builds.

Existing installs of the legacy `ab-verify-idiom` skill are offered a migration with the gate: the directory, discovery link and pristine ownership move to `idiom-verify`, and live skill references change without renaming logical steps or discarding local edits. Both-name or ownership conflicts require manual recovery. Declining the preview changes none of those destinations.

**Design assets.** `idiom brief attach <slug> --ticket <id>` pins a decided brief to a ticket as its `design` asset ([brief.md](brief.md#attach-to-an-autobuild-ticket)). In that build, the gate adds every state the asset asserts and does not skip for "no UI changes"; the verifier captures and judges those states even when the spec embeds no findings, and the `idiom-verify` skill does not skip; and the asset's `brief-mismatch` findings always block, even when a recorded baseline already holds them.

**Advance the baseline as builds land.** Interactive `idiom init` (the `autobuild-baseline` row of its [wiring plan](commands.md#wire-agents-ci-hooks-and-autobuild)) and `idiom upgrade` offer a finalize check step that runs `idiom baseline advance --fetch`, with an exact diff and confirmation. `idiom init --wire --yes` and `idiom upgrade --yes` add it; a plain `idiom init --yes` does not; a rerun keeps an existing step. To wire it by hand:

```toml
[commands]
idiom-baseline = "idiom baseline advance --fetch"

[finalize]
steps = ["idiom-baseline"]

[finalize.idiom-baseline]
kind = "check"
command = "idiom-baseline"
```

Autobuild has no post-merge hook. Finalize steps run after the PR opens and before it lands, so the step advances the target branch as fetched at that moment, which includes every build merged so far. The base cache therefore trails the branch tip by at most one merge, and the next build's finalize catches up. A failed advance is recorded on the build (exit 2 with the failure line) and never blocks the PR. `--fetch` fetches the target's remote-tracking branch first. The default target is the remote HEAD. When Autobuild's `baseBranch` is not the default branch, add `--target <remote>/<branch>`, for example `--target origin/release`. The base cache is keyed by Idiom build, so the advance helps gates run by the same installed Idiom.

To make tickets labeled `design-review` wait for a person before merging, `idiom init --wire --design-review` adds a marked consent rule (`label = "design-review"`, `mode = "consent"`) before your other merge rules. It is off by default. On Autobuild 1.1 or later it is written as `[[merge]]`, and on 1.8 or later it also carries `paths` set to the project's `agent.uiGlobs`:

```toml
[[merge]]
label = "design-review"
mode = "consent"
paths = ["src/ui/**", "src/pages/**"]
```

With `paths`, a `design-review` ticket that touches none of those paths falls through to your next rule instead of waiting. Without UI globs (or with a glob Autobuild cannot read, such as `{a,b}` braces) the rule has no `paths` and covers every change. On older Autobuild it is `[[landing]]`. Idiom follows the spelling your hand-written rules already use and never renames them; when they still use the deprecated `[[landing]]` on 1.1 or later, run `ab upgrade` to rename them. `idiom upgrade` moves only the Idiom-written block (`--dry-run` shows the diff, `--yes` applies it), and `--skip-wiring autobuild-landing` leaves it alone.

## GitHub Action

**Without `.idiom`: quick review.** [Use Idiom from GitHub, no terminal](https://idiom.build/docs/github-no-terminal) shows complete preview, local-server and production workflows; the [copy-paste deployment workflow](https://github.com/mattskilly/idiom/blob/main/docs/examples/idiom-github.yml) lives in this repository. At the event's head revision, an absent `.idiom` entry in `project` selects `idiom quick`. A present but invalid configuration is an error, never a quick fallback. Quick needs no manifest, baseline or full history, creates no `.idiom`, and does not modify the caller checkout.

| Input | Default | Meaning |
| --- | --- | --- |
| `url` | empty | One accessible HTTP(S) page for quick review; skips app setup/start. No URL credentials. |
| `start-command` | empty | Shell script started in `project` for quick review; requires `ready-url` instead of `url`. |
| `ready-url` | empty | HTTP(S) readiness endpoint and reviewed page; wait is bounded to 60 seconds. An already serving endpoint is refused. |
| `setup-command` | `npm ci` | Shell script at each revision's repository root; quick server mode runs it once at head, URL mode skips it. |
| `project` | `.` | Project directory beneath the repository root, including for mode selection. |
| `flow` | empty | Initialized projects: affected flows, or all on schedule; optional explicit flow. Unused by quick. |
| `version` | `latest` | Published npm CLI version or tag; use a compatible release containing `quick`. |
| `fail-on` | empty | Omitted/blank: advisory quick review, `major` regression guard. Explicit: `blocker`, `major`, `minor`, or `never`. |
| `token` | `github.token` | Comment publication token; never forwarded to app setup, server or CLI. |

Quick defaults to advisory for both findings and ordinary execution/upload/comment errors. Errors still appear in diagnostics and `outcome=error` for review execution failures. Explicit `blocker`, `major`, or `minor` fails on deterministic findings at or above that severity and on operational errors. Explicit `never` ignores finding severity but still fails on operational errors, in both modes. Runner cancellation or infrastructure failure outside the scripts remains a job failure. The Action does not suppress errors at job level.

Quick accepts `pull_request`, `push`, `schedule` and successful `deployment_status` events. Deployment workflows must explicitly pass `github.event.deployment_status.environment_url` as `url`; the integration must supply it. Non-success deployments are visibly skipped. Deployment comments require exactly one open PR whose current head is `deployment.sha` and whose base repository matches the caller. No match or multiple matches yields summary/artifact only; lookup errors are reported. Pushes and schedules use the job summary. URLs must be reachable by the runner without interactive login. A previous job's background server cannot be reused; let this Action start it in the review job instead.

Quick runs measured checks and the shipped safe interaction probe without model credentials or model critique. The bounded top findings describe the current page, not measured regressions. Coverage gaps and report-only findings remain in `quick/report.html` and `quick/report.md`; the comment shows at most five severity-ranked findings, coverage notices and local/init next steps. It uses the same managed comment as regression checks, so adoption updates that comment. Download and unzip the authenticated artifact, then open `index.html` or `quick/report.html`. Retention is 14 days subject to repository policy. Fork token limitations described below also apply.

Outputs retain their names: `baseline-sha` is empty for quick and scheduled runs; `new-findings` counts quick current-page findings (regression mode counts new occurrences); `outcome` is `checked`, `skipped`, `deferred` or `error` for the review step; `artifact-url` is the authenticated download URL. Upload/comment failures are added to the saved result and gate diagnostics; the review step's already emitted `outcome` cannot be rewritten by later steps.

**With `.idiom`: regression guard.** Existing configuration, setup, baseline and flow behavior follows below. Quick URL/server inputs do not replace initialized configuration. Use a published Action revision containing these inputs; `@main` examples move with the public snapshot.

When `.github/workflows/` exists, `idiom init` writes `.github/workflows/idiom.yml` for you: this Action on pull requests (first flow), plus a full check of every flow on pushes to the default branch and an optional nightly job (`--nightly`) that runs `idiom nightly --tracker directory`, keeping `.idiom/filed-tickets.json` between runs with `actions/cache` so each night proposes only new findings. See [commands.md](commands.md#wire-agents-ci-hooks-and-autobuild); `idiom init --wire --dry-run` shows the exact file. To write a workflow by hand instead, copy this into `.github/workflows/idiom.yml`, changing the setup command for your app:

```yaml
name: Idiom
on:
  pull_request: {}
  push:
    branches: [main]
  schedule:
    - cron: "17 3 * * *"
permissions:
  contents: read
  pull-requests: write
  checks: write
concurrency:
  group: idiom-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true
jobs:
  regression:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          ref: ${{ github.event.pull_request.head.sha || github.sha }}
          fetch-depth: 0
          persist-credentials: false
      - uses: mattskilly/idiom@main
        with:
          project: .
          setup-command: npm ci
          fail-on: major
          version: latest
```

The root `action.yml` installs the published `@mattskilly/idiom` CLI. It first runs the gate's plan (`idiom check --gate --plan-only`) in a worktree at head, before installing Chromium or running your setup command. For a pull request or push it then captures the base and head in separate worktrees, forces a private baseline at the base even when head contains a newer accepted record, and runs `idiom compare` for before/after evidence. A flow missing at the base fails explicitly. The caller checkout is preserved. Only the check's new deterministic findings decide the severity gate; pixel changes supply evidence.

**Advance the baseline on every merge.** `idiom init --wire --advance-baseline` (or the `advance` choice at the interactive prompt) adds a `baseline` job to the generated workflow. On each push to the default branch it runs `idiom baseline advance --target <pushed sha> --commit-file`, commits only `.idiom/baselines/` as `github-actions[bot]` with `[skip ci]`, and pushes it. CI keeps no base cache between runs, so the committed file is what carries the record to later branches and to local gates. The gate treats a commit that only touches `.idiom/baselines/` as render-neutral, so the bookkeeping commit never makes the next gate recapture. The job needs `contents: write`. Branch protection must allow `github-actions[bot]` to push to the default branch; otherwise the push fails and so does the job, loudly. With the job selected, default-branch runs queue instead of cancelling each other, and the job has its own non-cancelling concurrency group. If the push loses a race with another merge, the job resets to the new tip and advances again, up to three attempts. A newer committed record makes the older advance `superseded`. A failed capture fails the job and commits nothing.

**No UI, no cost.** When every changed file is non-UI by the gate's rules (docs, tests, CI, lockfiles, server-only modules on a complete import graph, and your `checks.gate.nonUi` globs; see [commands.md](commands.md#gate-a-build)), the Action prints `no UI changes since <base>; skipped` and exits 0 without installing browsers, running setup or capturing anything. The job summary says the same.

**Which flows.** With a `flow` input, the Action checks that flow (and still skips a change with no UI). Without one, it checks every flow the change affects according to the gate's plan, or every flow on a scheduled run. Each flow gets its own section in the comment and job summary, and its own directory in the evidence artifact; the artifact's root `index.html` links them.

**Events.** `pull_request` compares the PR's merge base with its head. `push` compares the previous commit on the branch (`event.before`) with the pushed commit; a new branch, or a force push whose previous commit is gone, compares with the parent commit instead. A push has no PR to comment on, so the job summary is the report. `schedule` checks every flow at the scheduled commit against the newest recorded baseline (`idiom check <flow> --since-baseline`), with no before capture. Commit one with `idiom baseline record <flow>` first; without it the scheduled run fails with that hint. Any other event fails with `this action supports pull_request, push and schedule events`.

**Busy runners.** When a capture or check exits 3 (the runner was too busy to finish; see [exit codes](commands.md#exit-codes-and-setup-failures)), that flow is deferred, not failed. The Action creates a neutral `Idiom` check run on the head commit with the reason. That needs `checks: write`; without it the Action prints a warning instead, and the run still passes. Failing findings in the other flows still fail the run.

`@main` is a moving example; pin a released tag containing this Action or an immutable public snapshot commit for stable consumption. Set `version` to a matching published npm version containing `--baseline-file` and baseline `--out`; the original 0.8.0 package predates these options. The no-UI skip and flow selection need `check --gate --plan-only`, in releases after 0.20.0. With an older `version` and a `flow` input the Action checks that flow without the skip and says so; without a `flow` input it fails and names the version it needs. Release the Action snapshot and compatible npm package together using [the release procedure](releases.md).

`project` names a directory beneath the repo root, for example `apps/web`. `setup-command` is an explicit shell script run once at each revision's repository root, after planning, and shared by every flow. It defaults to `npm ci`. For Bun or pnpm, install that runtime in a preceding workflow step and set the command to `bun install --frozen-lockfile` or `pnpm install --frozen-lockfile`. Commit the app's `.idiom` config and flow at both revisions. The Action supplies Node 24; it does not install your app's other package manager.

One marked bot comment is created or updated on reruns, including clean results. It groups new findings into **Blocks merge** (measured/observed findings at or above `fail-on`), **Should fix** (remaining measured/observed findings) and **Opportunities** (judged suggestions and unanswered design-system questions). Each tier shows its full count, expands the first three entries with Problem, Fix, evidence filenames and Done when, and collapses the rest. With `never`, even blockers remain visible under Should fix. Questions count once per decision, regardless of occurrences. The Action check remains deterministic and requires no model credentials; optional judged data is presented when supplied.

The comment and job summary contain crop/filmstrip filenames and the existing authenticated artifact download link. Actual thumbnails and full before/after evidence appear in the downloaded `index.html`: timeline findings prefer contact sheets, other findings use crops, and missing/partial evidence and static fallbacks are labeled. The full HTML preserves all issues and diagnostics; the comment has a 55,000 UTF-8 byte ceiling and directs overflow to it. Artifacts require GitHub login and expire after 14 days (or earlier removal/repository policy); artifact URLs are downloads, not inline image hosts. Evidence stays on GitHub.

On pull request `synchronize` events the Action also sets up and captures at most one previous revision (`event.before`), checks it against the same merge base, and rechecks the already captured current revision against a private previous-head baseline. **Resolved** separates fixes since that previous push from fixes since the merge base, with both commit labels and before/after files. This reproduces the preceding revision rather than retaining an earlier workflow run's exact pixels. Surviving regressions still gate against the merge base; this adds no cumulative cross-run state. Reruns reproduce the same event comparison. Missing local history, force pushes without ancestor history, stale checks, uncovered tuples or historical setup/check/compare failures produce resolution-evidence notices without failing a clean current check. Full fix-history presentation requires the matching candidate npm package that includes summary finding fingerprints; older packages report that detail unavailable instead of guessing. No remote history fetch, image host, additional permission or credential is introduced.

`fail-on` accepts `blocker`, `major` (default), `minor` or `never`. Operational failures still fail with `never`. Upload and comment publication precede the final gate. Fork PR tokens can be read-only: unavailable comments produce a warning while artifacts, the job summary and finding gate remain. Ordinary writable-token publication errors fail the action. Use `pull_request` for pull requests; do not run untrusted PR setup via `pull_request_target`. Outputs are `outcome` (`skipped`, `deferred`, `checked` or `error`), `baseline-sha` (empty on schedule), `new-findings` (summed over flows) and `artifact-url`.


## Design comparison

See the [design comparison guide](design-compare.md) for source setup, auth,
matching and a worked example. This section defines the settings contract.

Authored web and Electron states may declare `"design": "designs/checkout.html"`,
an HTTP(S) HTML URL, a local design image (`"design": "designs/checkout.png"`), a
live reference site (`"design": { "site": "https://example.com/checkout" }`), or a
[Figma frame URL](#figma-frames). A declaration may also be an object, or an array
of either form, to compare several references:

```json
"design": [
  { "source": "https://www.figma.com/design/AbC123/Checkout?node-id=12-34", "name": "figma", "viewport": "mobile" },
  { "source": "designs/checkout.html", "name": "prototype" }
]
```

An object has either `source` (any string form above) or `site`, plus the optional
fields. `name` is a lowercase slug (default `figma` for Figma URLs, `site` for a live
site, otherwise `design`, de-duplicated as `-2`, `-3`); explicit names must be unique. `viewport` must name a
project viewport, and `colorScheme` (`light`/`dark`) limits a reference to one
scheme. `query` and `hash` (local HTML only) and `steps` (the same [steps](#steps)
flow states use; not for images or Figma) pick the view a board shows; see
[one board file in several views](design-compare.md#compare-one-board-file-in-several-views). With one reference the run layout is unchanged (`design/` beside the
tuple); with several, each reference is saved under `design/<name>/`. Where two
element references disagree on a matched element, the check reports a design decision for
a person to settle with `idiom decide --choose` instead of drift against either;
image references report their changed regions independently. A state reached `from` another state keeps its own design;
it does not inherit the ancestor's screen. Toggle expansions retain the base state's
design. States without a declaration retain their existing behavior.

`checks.designDrift` is strict and optional; comparison is enabled by default for
captured declarations. Example:

```json
{
  "checks": {
    "designDrift": {
      "tolerance": { "ratio": 0.15, "px": 1, "mode": "tighter" },
      "gap": { "px": 2 },
      "fontWeight": 100,
      "color": 2,
      "allowConsole": ["analytics.js"]
    }
  }
}
```

Numeric policies `size`, `position`, `gap`, `radius`, `borderWidth`, `fontSize` and
`lineHeight` override the common `tolerance`. An omitted or empty override inherits
the common policy, including its mode. The default is the component-size policy:
ratio 0.15, px 1, tighter. `tighter` allows `min(abs(design) * ratio, px)`;
`looser` allows the maximum. All distances and sizes use CSS pixels. Position uses
the reference child's width/height as the tolerance basis and measures offsets
from corresponding matched parents, so translating a whole subtree does not create
child-position drift. Gaps are actual edge-to-edge distances between corresponding
adjacent matched siblings, rather than only the authored CSS `gap`.

A difference must be strictly greater than its allowance. At radius 8 the default
allowance is 1px: 9px passes, 9.01px reports. Zero is a real reference value and
gets a zero allowance under tighter mode. `fontWeight` is an absolute weight-unit
threshold (default 0); `color` is the maximum per-channel RGBA delta on a 0–255 scale
(alpha scaled to 255, default 0). Font-family lists ignore quoting/case and text
ignores whitespace runs. Families, border styles and text compare discretely.
`normal` line height and unknown color forms remain literal rather than becoming
zero/black. `enabled: false` skips comparison and prevents verification of existing
design findings.

`allowConsole` (default `[]`) lists substrings of known-harmless board errors. A
design reference whose script or stylesheet failed to load, or that threw an
uncaught error, is reported as one major `design-drift` finding and not compared;
an error whose text or URL contains an entry is ignored. A reference whose own
`steps` failed is reported the same way and cannot be exempted. See
[When a design reference does not render](design-compare.md#when-a-design-reference-does-not-render).

`design.appComponents` and `design.componentMarkers` are optional and sit under
`design`, not `checks.designDrift`. `appComponents` maps a component an HTML board
names to how the app marks it: exactly one of `attribute` (a `data-*` attribute,
optionally `=value`), `classPrefix` or `selector`, plus the app attributes holding
its `variant` and `size`. `componentMarkers` sets how a board's source names
components: `attributes` (default `["component-from-global-scope"]`), `tags`
(patterns with one `*`, default none), and the source attributes kept as `variant`
and `size` (defaults `"variant"` and `"size"`). Setting either changes what a
capture records, so recapture and record affected baselines again. See
[Check design-system components](design-compare.md#check-design-system-components).

```json
{
  "design": {
    "appComponents": {
      "Button": { "attribute": "data-slot=button", "variant": "data-variant", "size": "data-size" }
    }
  }
}
```

Measured drift is minor unless an explicitly declared scale step is crossed.
For `checks.scales.radius.card: [4, 8, 12, 16]`, a marked card changing from 8 to
12 is major, but 8 to 11 is minor. Control heights use `controlHeights`, and
positions/gaps use declared `spacing` (including `multipleOf`). `full` is the
reference element's pill/circle radius. No scale is inferred from the screenshot.
Copy and extras remain minor. Missing controls, headings, main content and its
illustrations are major; an unmatched subtree may summarize its descendants with
the highest missing-content severity.

### Image references

A local `.png`, `.jpg`/`.jpeg` or `.webp` file (a screenshot or exported frame) is
an image reference. The file's leading bytes must match its extension; GIF, SVG and
remote image URLs are rejected (download the image and reference the file). The
browser scales the image to the app tuple's viewport width and captures it as tall
as it scales, so a 2× export compares like a 1× one. Both sides are then reduced to
one pixel per CSS px, and the design is aligned vertically: the offset search covers
±240 CSS px beyond the height difference, scores every app row, and prefers the
smallest offset on ties.

The aligned images are compared on a 4 CSS px cell grid with a perceptual (YIQ)
color delta. A cell changes above a normalized delta of 0.012. Faint components
(mean delta below 0.024) are treated as resampling noise. The rest are grouped by
the smallest visible app element that contains them, and groups with fewer than
two changed cells are dropped. Overlapping groups merge, and up to 20 regions are
kept, largest first. Each region is a **minor** `design-drift` finding with a paired
Design / App capture crop and the app elements it covers. Regions are evidence for
judgment, not a pixel-exact gate. Rows with no counterpart on the other side
(an app taller than the design, say) are reported as uncompared bands, not regions.
The saved `design/regions.json` is recomputed from the saved screenshots on every
load, so replay and verification fail closed when it is tampered with or stale.

When a model provider is configured, the critique also receives each aligned
design image and its regions. It may report `design-drift` findings that name the
element and describe the visible difference. Such a finding cites the app
screenshot and the design image label `<state>/<viewport>/design`. Without a model,
only the region findings are reported. Verification of a region finding requires
the same design image bytes in the baseline and both current captures.

### Live-site references

`{ "site": "https://example.com/pricing" }` uses a live page as the intended design
("make staging match production"). The URL is used literally, with no origin or path
joining. It must be an absolute HTTP(S) URL without credentials. Idiom captures it
with the same engine, viewport and color scheme as the app tuple, and waits the
state's `settleMs`. It then runs the full element comparison described above. A
response that is not 2xx HTML, or a page that looks like a sign-in or access wall,
fails the design capture with a remedy instead of being compared.

### Figma frames

A Figma design is a frame URL with `node-id`
(`https://www.figma.com/design/<file>/<name>?node-id=12-34`; `/file/`, `/proto/`
and `/branch/<key>/` URLs also work, and `version-id=` pins a version). Idiom
reads it through the Figma REST API with a personal access token in
`FIGMA_TOKEN`: in Figma, account menu → Settings → Security → Personal access
tokens → Generate new token, with the `file_content:read` scope (add
`file_variables:read` to resolve variable names). The token is sent only as the
`X-Figma-Token` header and never written to errors, provenance or cache files.

The first fetch stores the node tree, a 2× PNG render, variables (when available)
and `meta.json` under `.idiom/designs/figma/<file>/<node>/<version>/`, with
`current.json` naming the version in use. The cache is pinned: later captures
reuse it with no network and no token until `--refresh-design` refetches. Commit
`.idiom/designs/` so CI and verify compare against the same frame without a
token. The file version, frame link and variable status are recorded in the
design descriptor and shown in reports.

The frame is normalized into the same element model as an HTML capture: bounds
relative to the frame, auto-layout padding and item spacing (measured as
positions and gaps, as for HTML), corner radii, solid strokes as borders, solid
fills, text styles, and bound variable names. A frame or instance holding one
text layer is compared as one element owning that text (a button and its label).
Hidden, zero-opacity and zero-area layers, slices, stickies and connectors are
skipped. Layer names other than Figma's automatic ones (`Frame 12`, `Rectangle 3`)
match an app element's `data-idiom-name` or accessible name; names containing
button/btn/cta, link, or input/field/textbox are treated as those controls. An
app `data-node-id` that looks like a Figma node id (`12:34`) pins the match to
that node; any other `data-node-id` is the app's own vocabulary and never blocks
a match. Findings cite the Figma layer path, link to the node and name the bound
variable.

A Figma reference applies at one viewport: the declared `viewport`, otherwise the
project viewport nearest the frame's width (the earlier one on a tie), and in the
declared `colorScheme`, otherwise `capture.colorScheme`. The page roots span the
viewport and their width and height are not compared (a frame's height is an
artboard size), though the page background is. Layers keep their frame-relative
bounds, so a layout centered in a 375px frame shown at a 390px viewport reports
half the difference as horizontal position drift; declare `viewport` when no
project viewport is close. Figma's frame fill is compared with the app `body`
background, so an app that paints its background on `html` instead reports it.
Strokes compare as borders of the same width whatever their alignment; an
outside stroke's geometry difference appears as size drift. Font families
compare Figma's single family with the first family in the app's stack.

Variable names come from Figma's variables endpoint, which only Enterprise plans
expose. Elsewhere the comparison still runs and provenance records
`variables: "unavailable: …"`.


Failure recovery checks are major and enabled by default when probing runs:

```json
{"checks":{"failure":{"mode":"status","status":500,"feedbackWithinMs":2000}}}
```

Use `network` to simulate a failed connection (the configured status is retained but ignored). Status mode accepts integer HTTP error statuses 400–599. The positive integer deadline is measured after each injected failure. Failure replays share the loading replay's reach/restore work and probe budget, including quick's per-page allowance, with a six-action cap per state. Only response-gated fetch/XHR actions qualify. Matched requests terminate locally, while other requests retain the probe guard. A handled failure or visible usable retry suppresses both rules. Disable probing to omit replay; earlier captures need recapture for failure evidence.

## Blank media and loading that persists

`idiom:visual-blank` and `idiom:loading-stuck` launch at minor severity and are on by default for web and Electron state captures. Blank media is checked independently of gallery size and load errors. Screenshots measure every interior pixel in 16-level RGB buckets; one bucket must cover at least 99.5% to count as one color. A two-color illustration can pass. The minimum layout size is 120 × 80 CSS px. Near-zero opacity (at most 1%), near-total opaque covers (98% alpha over 99.5% of visible area), and a video without a poster or painted frame are also blank reasons. Border, padding and a 2 CSS px edge inset are excluded. Masks intersecting a media crop exclude it from judgment. Unsupported geometry and crops disclose measurement limits.

```json
{ "checks": { "visualBlank": { "enabled": true, "swatchSelectors": [".palette .chip", "[data-colour-swatch]"] }, "loadingStuck": { "enabled": true } } }
```

Swatch selectors resolve against elements and their wrappers during capture. An accessible name or role description explicitly identifying a color, color or swatch also exempts decorative solid swatches.

```json
{ "id": "preview", "description": "Ready previews", "url": "/previews", "expect": {}, "settleMs": 250, "loadingSettleMs": 5000 }
```

Primary navigation reaches DOM readiness without waiting for every image or iframe request to finish. All declared readiness steps still run. Loading observation starts after those steps, overlaps visual settle and animation settling, and awaits only the remainder of its window before the final observations and screenshot. The default normal state may therefore cost up to five additional seconds. `loadingSettleMs` is a finite positive integer in milliseconds, independent of `settleMs`. A late indicator has only its actual observed age, and hiding, removal, value acquisition or replacement terminates an interval.

Use `"loading": true` on a state deliberately showing loading feedback. This skips the added loading wait and exempts only `loading-stuck`; blank media is still inspected. Disable either rule with its `enabled: false` setting. Design-reference-only captures and non-HTML documents skip these collectors. Ordinary state evidence freezes before action probes and slow/failure replays. Saved evidence supports offline review; old captures report unavailable coverage. An acceptance cannot be proven by masking/exempting media, omitting the original target's measurement, shortening the loading window or changing the intentional-loading declaration.

The local precision sweep records two false positives on the same intentionally solid brand artwork in the gallery fixtures. It has no color-swatch semantics; no exemption was added to hide it. Both rules remain minor. See `docs/field-test/blank-media.json` for the complete route/coordinate matrix.
