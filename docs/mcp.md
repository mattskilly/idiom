# Idiom tools for coding agents

`idiom mcp` exposes thirty tools over stdio using the official TypeScript MCP SDK. It works with Claude Code, Codex, Cursor, Claude Desktop and other local MCP clients. No HTTP service or repair agent is required. Only model-enabled `idiom_sweep` needs model credentials, and only Figma references need `FIGMA_TOKEN`; both come from the server's environment, never from tool arguments (see [Credentials](#credentials)).

Start in one line per surface: in Claude Code, `/plugin marketplace add mattskilly/idiom` then `/plugin install idiom@idiom`; in Codex, the plugin lines under [Install the plugin](#install-the-plugin); any other agent, `npx skills add mattskilly/idiom --skill idiom`; in a terminal, `npx @mattskilly/idiom quick http://localhost:3000`. You need Node 22.12 or newer. The browser Idiom captures with installs itself on the first capture, once per machine: the tool's progress notifications carry `Installing the browser Idiom captures with (one time, ~150 MB)…`, and the tool result gets one extra text block with that line and its completion line (never a finding or structured content). `IDIOM_NO_BROWSER_INSTALL=1` in the server's environment, or `CI` with no terminal, turns that off. The application must be reachable for quick review; configured flows use their normal setup/build/server settings.

The portable Agent Skill installs with `npx skills add mattskilly/idiom --skill idiom` once the public snapshot contains it. See [distribution and registry preparation](distribution.md) for the prepared manifest and publication prerequisites; this does not announce a live registry listing. The [Claude Code how-to](https://idiom.build/docs/design-qa-for-claude-code) walks through setup and the repair loop.

## Install the plugin

The plugin includes the MCP server and Idiom skill; Claude Code also includes the UI-edit reminders described below. It needs Node 22.12 or newer and npm/npx, but no globally installed Idiom or browser: the first capture installs the browser. The first launch downloads the exact versioned GitHub release tarball named by the plugin, and MCP initialization reports that release as `serverInfo.version`. It binds to the application's working directory. Codex starts a plugin's MCP servers in the installed plugin directory and passes no project, so the Codex plugin ships only the skill and the server is registered with `codex mcp add`, which Codex starts in each thread's project directory. If any host starts the server inside Idiom's plugin directory, it uses the client's MCP root that contains `.idiom/project.json` (or its first file root) when the client offers roots, and otherwise project tools return an error rather than reading or writing the plugin directory.

In a Claude Code session:

```text
/plugin marketplace add mattskilly/idiom
/plugin install idiom@idiom
```

Or from the application directory in your shell:

```sh
claude plugin marketplace add mattskilly/idiom
claude plugin install idiom@idiom
```

For Codex (see [plugin packaging and marketplaces](https://developers.openai.com/plugins/build/plugins)):

```sh
codex plugin marketplace add mattskilly/idiom
codex plugin add idiom@idiom
codex mcp add idiom -- npx -y --package=https://github.com/mattskilly/idiom/releases/download/v0.29.0/mattskilly-idiom-0.29.0.tgz idiom mcp
```

Codex starts a plugin's MCP server inside the plugin's own directory rather than your project, so the Codex plugin supplies the Idiom skill and `codex mcp add` registers the MCP server, which Codex starts in each thread's project directory.

Update Claude Code with `/plugin marketplace update idiom`, then `/plugin update idiom@idiom`. Run `/reload-plugins` or start a new session to apply it. For Codex, run `codex plugin marketplace upgrade idiom`, then `codex plugin add idiom@idiom`, rerun the `codex mcp add` line above with the new release (it replaces the entry), and start a new session.

Remove an existing standalone server when switching to the plugin (`claude mcp remove idiom` in Claude Code, or remove the corresponding server entry in another client) to avoid duplicate tools. For long captures or optional model/Figma integrations, keep the [timeout](#codex) and [credential guidance](#credentials) below in mind. Plugin installation and tool discovery need no model credentials.

## Standalone MCP setup

These registrations are useful without a plugin, or to bind a fixed project root. Install the [CLI release](https://idiom.build/docs/getting-started) first so `idiom mcp` runs that installed version. An unversioned `npx -y @mattskilly/idiom mcp` selects npm's current release, which may lag GitHub.

### Claude Code

Run from the application directory:

```sh
claude mcp add idiom -- idiom mcp
```

To bind a fixed root:

```sh
claude mcp add idiom -- idiom mcp --project /path/to/project
```

See [Claude Code MCP configuration](https://code.claude.com/docs/en/mcp).

### Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.idiom]
command = "idiom"
args = ["mcp", "--project", "/absolute/path/to/project"]
tool_timeout_sec = 3900
# Optional: only for Figma references and idiom_sweep.
env = { FIGMA_TOKEN = "figd_…", ANTHROPIC_API_KEY = "sk-ant-…" }
```

[Codex MCP configuration](https://developers.openai.com/codex/mcp) defaults tool calls to 60 seconds. Full-flow captures and two-pass verification may take longer; the example allows two default 30-minute capture budgets plus processing. Adjust this for your project. Client timeouts can cancel work before the capture budget expires. Progress notifications do not extend every client's timeout.

### Cursor

Create `.cursor/mcp.json` in the application:

```json
{
  "mcpServers": {
    "idiom": {
      "command": "idiom",
      "args": ["mcp", "--project", "/absolute/path/to/project"]
    }
  }
}
```

See [Cursor MCP configuration](https://cursor.com/docs/mcp).

### Claude Desktop

Open Settings → Developer → Edit Config and add this to `claude_desktop_config.json`, then restart Desktop:

```json
{
  "mcpServers": {
    "idiom": {
      "command": "idiom",
      "args": ["mcp", "--project", "/absolute/path/to/project"]
    }
  }
}
```

To fetch Figma frames or run `idiom_sweep`, add `"env": { "FIGMA_TOKEN": "…", "ANTHROPIC_API_KEY": "…" }` beside `args`. Use an absolute project path because the desktop process may start in an unrelated directory. Ensure its environment can find Node and `idiom`. See [local server setup](https://modelcontextprotocol.io/docs/2026-07-28/develop/connect-local-servers).

### Credentials

Tools never accept credentials as arguments. `FIGMA_TOKEN` (for Figma frames in `idiom_design_add`, captures and comparisons) and model credentials for `idiom_sweep` (`ANTHROPIC_API_KEY`, or the authentication of the project's configured Claude Code or Codex CLI) are read from the MCP server process's environment. Claude Code and Cursor pass the environment they were launched with; Codex and Claude Desktop take an `env` entry as shown above. Restart the server after changing it. A missing `FIGMA_TOKEN` is an actionable tool error and nothing is written; a missing or failing model degrades the sweep to deterministic findings with the reason, rather than failing it. When the project configures `model.fallback`, the sweep text says which provider completed the critique after the primary failed.

## Project roots and evidence

The server resolves `--project` relative to its launch directory once; without it, the launch directory is the root. Configured operations search upward for `.idiom/project.json`. Tool arguments cannot switch projects. Quick review always reviews the explicit URL with literal defaults, including inside configured projects, and never substitutes a flow or reads its configuration. It writes under the bound root's `idiom-quick-reports/`.

The server starts without `.idiom`. Quick and `idiom_init` work there; configured tools return an actionable initialization error that points at `idiom_init`. Paths a tool accepts (`out`, `emitTickets`, local design sources) are relative to the bound root and must stay inside it, including through symlinks; ticket destinations configured by a file tracker must also resolve inside the bound project. All returned report and crop paths are absolute. `idiom_issue` returns its text/detail, then a temporal contact-sheet PNG when available, then the existing static crop (or full-page screenshot). Structured `filmstrip` detail includes the sheet and manifest paths, action identity, completeness, actual size and configured caps. A finding with no visual evidence says so; missing or unreadable referenced images are errors.

Configured findings and groups keep their canonical IDs. Quick IDs are opaque and qualified, for example `quick:<runId>:finding-1`; they can be read again after restarting the server at the same root. Quick evidence cannot receive project decisions or calibrated flow verification. Group decisions apply only to that group's members, even when a presentation issue contains several sibling groups.

## Tools and inputs

Every input is a strict JSON object. Lists, when present, must be nonempty and duplicate-free. Flow/run identifiers cannot contain path separators or equal `.` or `..`. The server advertises the complete input and output JSON schemas through MCP discovery; every successful result's `structuredContent` matches its tool's output schema and starts with `interfaceVersion`, and the text content is unchanged. Its initialize result also carries the [interface version](stability.md) under `capabilities.experimental.idiom.interfaceVersion`; which tools, inputs and outputs are stable is in [stability](stability.md#mcp).

| Tool | Input | Result |
| --- | --- | --- |
| `idiom_quick` | `{"url":"https://example.com","viewports":["desktop","mobile"],"probe":true,"probeBudgetMs":45000}`; all but `url` optional | Ranked Top 5, all deterministic findings, counts, `interaction` and Markdown/HTML/findings paths. Presets are 1440×900 and 390×844, both by default, in light/dark. The safe interaction probe runs once per page at the first viewport in light unless `probe:false`; `probeBudgetMs` (positive integer, at most 600000) cannot be combined with `probe:false`. `interaction` reports per page what was clicked, skipped, not reached and blocked, or `{"status":"off"}`. When some captures fail, the findings from the others are still returned, `captureFailures` lists each failed capture (`state`, `viewport`, `colorScheme`, `stage`, `message`, `outOfTime`) and the text names the gaps with advice; the call is an error only when no capture succeeded, as for CLI `quick`. |
| `idiom_check` | `{"flow":"checkout","states":["cart"],"viewports":["mobile"],"all":false}` or `{"changed":true}` / `{"changed":"main"}`; flow required unless changed is supplied | Top issues with selectors, measurements, fixes, crops, counts, baseline new/fixed/pre-existing collections and coverage. `all:true` returns complete live findings and bypasses baseline bootstrap/comparison. Changed calls return the shared selection envelope and per-flow rich results; skipped flows have no run or evidence. Repeated off-scale values held as questions come back as `designSystemQuestions` (ruling id, question, count, suggested token) instead of findings. When some tuples fail to capture, the result is still a normal result with findings for the rest, plus `captureFailures`; on a first check that would record the baseline it also carries `baselineNotRecorded` and records none. |
| `idiom_verdict` | `{"url":"https://example.com"}`, or `{"changed":true}` / `{"flow":"checkout"}` with optional `"failOn":"major"`; `url` cannot be combined with `flow` or `changed`, and `failOn` (`blocker`, `major`, `minor` or `never`; default `major`) applies to configured projects only | The versioned design verdict another skill or agent acts on: `status` (`pass`, `fail`, `unjudged` or `not-covered`), `reason`, `failOn`, `blocking` and `findings[]` with rule id, element, measurement, fixed-when conditions and absolute evidence paths. It is the same object as `designVerdict` in `check --json` and `quick --json` ([schemas](schemas.md#design-verdict)). `url` runs a quick review (a `DESIGN.md` in the bound directory supplies tokens); `changed` and `flow` run the configured check. |
| `idiom_issue` | `{"id":"group-…"}` | Full original record(s), coordinates, group members/siblings, verification references and crop image content. |
| `idiom_fix_plan` | `{"flow":"checkout","top":5}`, or `{"from":"<run>"}` to plan from a stored run; give `flow` or `from`, not both; top optional positive integer | Exact `idiom fix` repair prompt, selected original findings, source run and next verification arguments. A clean snapshot has an empty prompt and no next call. With `from` there is no capture: the plan uses that run (a flow review, quick review or live Playwright run) and adds `source.kind` and, for an incomplete run, `coverage`. `next` names the source run: `idiom_verify` for a flow run, `idiom_quick` with the page's `url` and `viewports` to rerun a quick review (a run over several pages also lists one call per page in `next.calls`), or `playwright` (rerun the test; `toPassIdiom` verifies) for a live run. |
| `idiom_steer` | `{"verb":"airier","flow":"checkout","target":".card"}`; `verb` is `bolder`, `quieter`, `denser`, `airier` or `polish`; `flow` and `target` (a route like `/pricing` or one simple selector) optional | A fresh full-flow snapshot, then a plan that moves heading size, weight and neutral text colour, or authored spacing, one step along the project's own scales. Returns the plan Markdown, its `changes`, the dimensions already `exhausted`, `sourceRun`, `planPath` and the `idiom_verify` call to make next. At the end of a scale the plan is empty and `next` is `null`. Never adds a value the system lacks. |
| `idiom_verify` | `{"flow":"checkout","findings":[{"id":"finding-1","runId":"…"}]}`, or `{"flow":"checkout","steer":{"verb":"airier","runId":"…"}}` from `idiom_steer`; give `findings`, `steer` or both | Two full-flow recaptures, calibrated per-finding verdicts, all-severity introduced findings, coverage, report paths, target `passed`, separate `regressionFree` and combined `success`. With `steer`, also the steer's direction metrics and any off-system values; any introduced finding fails it. |
| `idiom_context` | `{}` | Bounded design brief: tokens, scales, rules, craft checks, prohibitions and accepted work. |
| `idiom_flows` | `{}` | Sorted validated flows with ordered states, selected viewports and schemes; suggests `idiom_init` with `flows:true` if empty. |
| `idiom_decide` | `{"id":"finding-1","decision":"accept","reason":"Intentional product choice"}` or `{"id":"ruling-3","decision":"add-step","token":"space-row","reason":"Dense rows"}` | Accept/reject counts and decision log path. Reason must be nonblank and is preserved verbatim; an accept needs a reason of at least 12 characters, the human's words; instance scope only. For a design system question from `idiom_check`, `add-step` records the step in the design file (`token` is optional and defaults to the suggestion), and `drift` keeps it reported as one grouped finding. `{"id":"finding-12","decision":"acknowledge","reference":"ABC-123","until":"2026-12-01","reason":"Tracked in Jira"}` acknowledges one finding as tracked elsewhere (the reason is recorded as its note): it stays in reports but stops counting toward fail-on and as new until it lapses; `unacknowledge` removes it. |
| `idiom_init` | `{"flows":false,"surface":"web"}`; both optional | Non-interactive `idiom init`: files created/replaced/unchanged/preserved, Autobuild and design-token learning availability, `briefInstruction` (the brief instruction offer for CLAUDE.md or AGENTS.md, reported but never written), the generated site-flow outcome with `flows:true`, and next steps. Never overwrites changed files, wires Autobuild or edits agent files. |
| `idiom_setup_prompt` | `{}` | The versioned, repository-aware setup prompt `idiom init` prints or hands to a coding agent (`version`, `prompt`, and the `facts` it was built from): server command, port and readyUrl; seed data and test accounts from the repository's own fixtures only; routes; a first 3–8-state flow; PRODUCT.md and DESIGN.md; ending at `idiom_ready`. Read-only; an agent calling it follows the prompt in its own session. |
| `idiom_ready` | `{"flow":"checkout"}`; flow optional | Same verdict as `idiom init --validate`: `{ready, validate, doctor, surfaces}` (the `--json` shape) plus `problem` (`headline`, `hint`, `stage`, `cause`) when not ready. Validates every flow, then boots the first (or named) flow's server once; creates nothing. Not ready is a result, not a tool error. |
| `idiom_next` | `{}` | What to do next, the same object a bare `idiom --json` prints: `recommendations` (two or three `{command, reason}`, best first) and the `signals` they came from (project, flows, local server, git changes, newest report and its open findings, baselines, unattended conditions). Call it when unsure what to do. Runs none of the commands and writes nothing; the server probe is one GET per URL inside a shared 300 ms budget. Works before `idiom init`. |
| `idiom_design_add` | `{"state":"cart","source":"https://www.figma.com/design/…?node-id=1-2","flow":"checkout","name":"figma","viewport":"desktop"}`; flow/name/viewport optional | Same as `idiom design add`: the flow manifest written, whether it changed, the stored source and whether it is Figma. Figma sources without `FIGMA_TOKEN` in the server env fail before writing. |
| `idiom_choose` | `{"id":"finding-3","reference":"figma","reason":"Figma is the source of truth"}` | Same as `idiom decide --choose`: records the human's chosen reference for one `idiom:design-decision` finding. Reason preserved verbatim; groups and quick evidence are refused. |
| `idiom_approve` | `{"flow":"booking","state":"review","target":"Confirm","reason":"Approved in today's review"}`, `{"flow":"booking","state":"review","all":true,"reason":"…"}`, `{"flow":"booking","state":"review","target":"Confirm","remove":true}` | Same as `idiom approve --json`: locks a control's current look (with `all:true`, every control in the state, one per repeated group); later checks report `idiom:approved-look` when it changes. `reason` is required to approve: the person's words, at least 12 characters, recorded verbatim in `.idiom/approved/`; never approve on the agent's own judgment. Nothing is written unless every viewport and scheme captured and cropped. `remove:true` deletes the approval (with `all:true`, every one in the state) and takes no reason. Commit the files. |
| `idiom_approved` | `{}` or `{"flow":"booking"}` | Same as `idiom approve --list --json`: approved looks with their viewports and schemes, `approvedAt` and the recorded `reason`. Read-only; no browser. |
| `idiom_learn` | `{"observation":"The override dots should be 8px","screenshot":"shots/override.png","selector":".dot","state":"editor"}`; all but `observation` optional (`flow` too) | Same as `idiom learn --yes`: `{recorded, repeated, id, kind, flow, state, placement, proposal, candidate, record, paths, next}`. `record` is the exact `.idiom/learned.jsonl` line, `candidate` its rule candidate and checkability, `flow`/`state` the matched or proposed state (`proposal` is the draft state file when one was proposed), `paths` the absolute files written. Words Idiom cannot measure are recorded as an observation, with the reason in `next` when they state a law that did not compile; this tool never writes a ruling. Calling it again with the same words (whitespace aside) and the same screenshot bytes returns the existing record with `recorded:false`, `repeated:true`, and writes nothing. `screenshot` is a PNG inside the bound root. |
| `idiom_tickets` | `{"findings":["finding-1"],"out":"tickets/triage"}`; both optional | Same as `idiom tickets --cluster`: accepted findings clustered into triage proposals, absolute created paths and per-finding outcomes. Never writes to ready. |
| `idiom_sweep` | `{"flow":"checkout","latest":false,"emitTickets":".autobuild/tickets/triage"}`; from/latest/emitTickets optional | Same as `idiom sweep`: every ranked deterministic and model finding, per-surface status, report paths, optional ticket outcomes and `degraded` with the reason when the critique could not run. Choose exactly one of optional `flow` or `all:true`. `deterministicOnly:true` skips model credentials; `maxTickets` is a positive safe integer (default 10). All-mode makes fresh captures and rejects `from`/`latest`; its typed `scope:"all"` result includes flow/probe/check coverage, bounded cross-flow root-cause proposals, omission counts and Markdown/HTML/JSON polish paths. |
| `idiom_coverage` | `{"crawl":"http://localhost:3000"}` or `{"states":true}`; both optional | Same as `idiom coverage`: every discovered route with the flows/states that capture it, exclusions and unmatched runtime-URL states, plus `states` (each flow's state coverage, as `idiom coverage --states --json`) and one state-coverage line per flow. `states:true` returns only the state coverage and skips route discovery. |
| `idiom_doctor` | `{"flow":"checkout"}`; flow optional | Same as `idiom doctor`: boots the server once and returns `ok`, every step (`config`, `registry`, `tree`, `disk`, `port`, `setup`, `build`, `start`, `ready`, `shutdown`) with status, milliseconds, detail and fix, the first `failure`, and `surfaces` (where Idiom is wired, as in [doctor](commands.md#where-idiom-runs)). A failed step is a result, not a tool error. |
| `idiom_baseline` | `{"action":"show","flow":"checkout"}`; `{"action":"record","flow":"checkout","latest":true}` | `show`: recorded commits with counts and which record applies at HEAD. `record`: same as `idiom baseline record`, with the file path and the deliberate-commit guidance. `{"action":"advance","target":"main"}`: same as `idiom baseline advance`, recording the target branch tip in the untracked base cache the build gate compares with; without a `flow` it advances every flow that needs it, and a failed capture changes nothing and returns an error result. |
| `idiom_brief_triage` | `{"request":"Add a pinned group to the Add drawer"}` or `{"file":"tickets/draft.md"}`; `noModel` optional | Same as `idiom brief triage --json`: `{id, verdict, reason, questions}` plus `warnings`, and `approvedControls` when the project has approved looks, stored under `.idiom/briefs/triage/`. With `noModel:true`, the rubric, context and answer shape instead, and nothing is stored. Call it before writing a ticket, spec or code that adds or changes visible UI. |
| `idiom_brief_plan` | `{"triage":"triage-0123abcdef"}` or `{"request":"…","questions":["How large is the pin?"]}`; `minutes` optional (1–60, default 10) | Same as `idiom brief plan --json`: open questions with per-input checks, reference products by tier, standards to look for, the time budget, the research rules and the exact record shape. A request without questions runs (and stores) a model triage first. |
| `idiom_brief_record` | `{"brief":{…}}` | Same as `idiom brief record --json`: `{slug, outcome, status, markdownPath, ask}`. Invalid input is a tool error listing every `path: message`. `ask.askUserQuestion` is ready for AskUserQuestion; `ask.proceed` says whether you may proceed without asking. |
| `idiom_brief_decide` | `{"slug":"pinned-group","option":"corner-pin","by":"requester"}`; `by` and `ticket` optional | Same as `idiom brief decide --json`: the chosen and recommended option ids, who decided, the Markdown path and a `warning` when the choice differs from the recommendation. With `ticket`, it then attaches the decided brief to that autobuild ticket as `idiom_brief_attach` does and adds `attach`; if attaching fails, the decision stands and the error says `decided; attach failed: …`. |
| `idiom_brief_export` | `{"slug":"pinned-group","out":"design/pinned-group"}`; `capture` optional | Same as `idiom brief export --json`: `{slug, out, files, screenshots, states}`. `out` must be inside the bound root and new or empty. |
| `idiom_brief_attach` | `{"slug":"pinned-group","ticket":"file-281"}`; `capture` optional | Same as `idiom brief attach --json`: `{slug, ticket, asset, screenshots, states, ab}`. Runs only `ab ticket attach <id> design`; it never moves the ticket's state. Refuses without `autobuild.toml` or `ab` on PATH. |

Changed checking accepts `changed:true` for the default merge base or a nonempty base string. Omit `flow` to consider every validated flow. `states` requires a named flow and intersects the inferred scope. Selection, Git bases, import/global fallbacks, no-op behavior and baseline rules match [the CLI](commands.md#check-only-changed-states). Each checked flow returns its ordinary top issues, counts, baseline comparison, coverage, report paths and verification references; not-checked flows register no evidence. Partial checking never records a new baseline or marks omitted findings fixed. A zero selection or failed/aborted batch does not acknowledge hook success.

After an autonomous build, once a batch lands, call
`idiom_sweep` with `{"all":true,"emitTickets":".autobuild/tickets/triage"}`
(or add `"deterministicOnly":true` without model credentials). Inspect the polish
reports and omitted count, then groom proposals manually. Ticket caps apply after
finding-id deduplication; shared causes include all flows and occurrence evidence.
Probe budgets, unavailable temporal evidence, model failures and failed/unreviewed
flows remain explicit coverage limitations. Partial results are degraded, never a
clean-product claim. Use every printed sidecar verify command after repairs.
The tool never promotes tickets, dispatches builds or accepts findings for you.

Before writing a ticket, spec or code that adds or changes visible UI, call `idiom_brief_triage` with the request verbatim. On `design decision`, call `idiom_brief_plan` with the returned id and follow it within its budget, then `idiom_brief_record` with the filled shape. Unless `ask.proceed.allowed`, ask the human with `ask.askUserQuestion` verbatim, then record their choice with `idiom_brief_decide` and use `.idiom/briefs/<slug>.md` as the ticket. In an autobuild project, pass `ticket` to `idiom_brief_decide` (or call `idiom_brief_attach`) to pin the decided brief to the ticket as its design asset. See [brief](brief.md).

When a person points out a UI or UX problem in conversation, call `idiom_learn` with their words verbatim, plus their screenshot (saved inside the project first), the selector and the state when known. Then tell them what was recorded: the id, the matched or proposed state and the rule candidate. An `observation` is not design law: when the person wants it to be a rule for every build, they undo it (`idiom learn --undo <id>`) and run `idiom learn --ruling` (both CLI-only). A repeated call returns the existing record; say so rather than recording it again. See [learn](commands.md#learn).

Captures, fix-plan, verify, sweep and baseline record write reports and may start the configured app; doctor starts it once and writes nothing except finishing orphaned Playwright live runs. Brief triage and plan may make one model call and store the triage. Decide, choose and brief decide write judgment; learn writes the learned log and any check configuration, screenshot copy or draft state it implies; init, design add, tickets, brief record and brief export write project files; brief attach (and brief decide with `ticket`) runs `ab ticket attach` and records the ticket on the brief; context/flows/issue/coverage and baseline show are read-only. None changes Git or launches a coding agent.

### Output status

A tool's output has its own status. A stable-additive output promises the fields named in [stability](stability.md#mcp), including the finding detail an agent needs to review, fix and verify; its other fields are experimental, and that page says why for each.

| Tool | Status | Output |
| --- | --- | --- |
| `idiom_quick` | stable | stable-additive |
| `idiom_check` | stable | stable-additive |
| `idiom_issue` | stable | stable-additive |
| `idiom_fix_plan` | stable | experimental |
| `idiom_verify` | stable | stable-additive |
| `idiom_context` | stable | experimental |
| `idiom_flows` | stable | experimental |
| `idiom_decide` | stable | experimental |
| `idiom_init` | stable | experimental |
| `idiom_doctor` | stable | stable-additive |
| `idiom_verdict` | stable | stable-additive |
| `idiom_baseline` | stable | experimental |
| `idiom_design_add` | experimental | experimental |
| `idiom_choose` | experimental | experimental |
| `idiom_approve` | experimental | experimental |
| `idiom_approved` | experimental | experimental |
| `idiom_learn` | experimental | experimental |
| `idiom_tickets` | experimental | experimental |
| `idiom_sweep` | experimental | experimental |
| `idiom_coverage` | experimental | experimental |
| `idiom_brief_triage` | experimental | experimental |
| `idiom_brief_plan` | experimental | experimental |
| `idiom_brief_record` | experimental | experimental |
| `idiom_brief_decide` | experimental | experimental |
| `idiom_brief_export` | experimental | experimental |
| `idiom_brief_attach` | experimental | experimental |
| `idiom_setup_prompt` | experimental | experimental |
| `idiom_ready` | experimental | experimental |
| `idiom_next` | experimental | experimental |
| `idiom_steer` | experimental | experimental |

## Repair sequence

1. Read `idiom_context` and `idiom_flows` before building UI.
2. Call `idiom_check` for the flow. The default preserves recorded-baseline semantics, including an automatically recorded first baseline on clean committed HEAD; its response explains this. Commit that baseline deliberately. Use `all:true` for the complete live issue list without baseline changes.
3. Inspect issues with `idiom_issue`, then call `idiom_fix_plan`. The plan takes a fresh full snapshot and excludes rejected findings. Use its exact source references for verification. To plan from a run that already exists, such as a quick review or a live Playwright run, pass `from` instead of `flow`; nothing is captured, and the returned `next` says how to verify it.
4. Edit the application source as requested. The caller owns repairs and human judgment.
5. Pass the returned `next.arguments` to `idiom_verify`. Verification resolves original records from that exact run even if another check has happened. It never accepts caller-authored finding bodies. Scoped/incomplete or failed source coverage must be replaced by a full successful check/fix-plan first.

Reproduced/unverifiable targets and introduced findings are completed verification results, not tool execution errors. `success` requires every target fixed and no introduced finding at any severity. Failed calibration yields no claim of regression freedom (`regressionFree:null`). Capture/startup/invalid-input failures return MCP tool errors with recovery instructions (a run that could not happen also carries `structuredContent.failure` with its stage, cause and hint); the next call can still run. Report the error instead of silently rerunning via the CLI.

When a flow's states declare a Figma frame, `idiom_check`, `idiom_fix_plan` and `idiom_verify` compare against it like any other design reference. When Figma's own MCP server is connected, use it to read the frame for intent and context, and pass the frame URL (with `node-id`) to Idiom for the measured comparison through `idiom_design_add`; never transcribe Figma values by hand. The first fetch needs `FIGMA_TOKEN` in the server's environment; later runs reuse the pinned cache. When references disagree, ask the human which one is intended and record it with `idiom_choose` and their reason. See the [design comparison guide](design-compare.md) for all reference sources, attachment, auth and a worked example; MCP `idiom_quick` has no design input.

This deterministic loop complements model review: `idiom_sweep` runs the model critique over a flow. The commands that stay CLI-only, and why, are listed under [CLI parity](#cli-parity).

## Progress, cancellation and limits

Captures emit increasing progress notifications when the request supplies a progress token, including setup, tuple and probe activity; `idiom_quick` reports its probe activity the same way. Verification keeps one increasing sequence across both captures. Counters describe activity, not percentages. Calls are serialized to avoid concurrent report/decision writes; discovery stays immediate. Cancelling queued work skips it; active cancellation aborts capture resources and guards later publication. Disconnect, stdin EOF, SIGINT and SIGTERM abort work and close the session. Cleanup has a five-second grace for capture-owned resources, including late-acquired browsers/workspaces.

The existing capture limits apply: `capture.maxMinutes` defaults to 30 per capture, probe control/state budgets default to 5000/60000 milliseconds. `idiom_quick` uses its own probe limits: 45000 milliseconds per page for the focus sweep and the click probe together, and at most 40 controls. Its probe only lets `GET`, `HEAD` and `OPTIONS` requests leave the browser and blocks cross-origin navigation, form submission, downloads, new windows and permission prompts ([quick](commands.md#the-interaction-probe)). Missing Chromium is installed on the first capture; when that is turned off, the error suggests `npx playwright install chromium`, and a failed install names its error and `npx playwright@1.62.1 install chromium`; pinned-port errors tell you to free the port or correct server settings; time-allowance errors (a screenshot or capture timeout) never do. Stdout is reserved for protocol JSON; diagnostics go to stderr.

## CLI parity

Every CLI command is either reachable as an MCP tool or deliberately CLI-only. A test keeps this table in step with `idiom --help` and the advertised tools, so a new command or tool cannot ship without a row here.

| CLI command | MCP tool | Reason |
| --- | --- | --- |
| `idiom` | `idiom_next` | The bare run with no command; `--json` or no terminal prints the same object. |
| `start` | CLI-only | Interviews for design intent before setup; agents relay `idiom start --json`, wait for the person's answers, then run `idiom start --answers <file> --json`. |
| `init` | `idiom_init`, `idiom_ready`, `idiom_setup_prompt` | Non-interactive; Autobuild wiring, design-token learning and adding the brief instruction need the interactive CLI. `idiom_ready` is `init --validate`; `idiom_setup_prompt` is `init --print-setup-prompt`. Launching a setup agent (`--agent`) is CLI-only, because an MCP caller is already the agent. |
| `record` | CLI-only | A person clicks through the running app in a headed browser and confirms the proposed flow; an MCP caller writes flows with `idiom_init` (`flows:true`) or edits the manifest. |
| `upgrade` | CLI-only | Maintaining the agent’s vendored skills is an explicit project maintenance operation, separate from design checks. |
| `mcp` | CLI-only | It is the MCP server itself. |
| `turn-end` | CLI-only | What the Claude Code plugin's Stop hook runs; an MCP caller checks its change with `idiom_check` and `changed: true`. |
| `hook post-tool-use` | CLI-only | What the Claude Code project hook from `idiom init` runs on each edit; it delivers the design brief or floor that `idiom_context` returns to an MCP caller. |
| `quick` | `idiom_quick`, `idiom_verdict` | `--design` and `--out` are CLI-only; MCP writes under the bound root. `idiom_verdict` with `url` returns `quick --json`'s `designVerdict`. |
| `capture` | CLI-only | Raw capture without review; MCP captures run inside check, fix-plan, verify, sweep and baseline record. |
| `reference add` | CLI-only | Curating liked and disliked examples with notes is a human taste step; `idiom_sweep` reads the catalog. |
| `reference list` | CLI-only | Part of human reference curation; see `reference add`. |
| `reference remove` | CLI-only | Part of human reference curation; see `reference add`. |
| `design add` | `idiom_design_add` | |
| `design show` | CLI-only | Renders one state's intended design to a local image and prints its paths and control facts; an agent building the state runs the CLI and opens those files. |
| `baseline record` | `idiom_baseline` | `action:"record"`; `action:"show"` reads the file. `--out`, `--prod` and `--port` are CLI-only. |
| `baseline accept` | `idiom_baseline` | Alias of `baseline record`. |
| `baseline advance` | `idiom_baseline` | `action:"advance"` with optional `target` and `flow`. `--commit-file`, `--fetch`, `--wait` and `--prod` are CLI-only. |
| `baseline rebase` | CLI-only | A one-off repair after a history move that rewrites the committed baseline file; run it, review the re-anchors and commit them. |
| `review` | CLI-only | Page review with interactive page and brief options; use `idiom_check` (deterministic) or `idiom_sweep` (model) for flows. |
| `fix` | `idiom_fix_plan` | MCP returns the repair prompt and selected findings; launching a repair agent is CLI-only. |
| `check` | `idiom_check`, `idiom_issue`, `idiom_verdict` | `idiom_issue` reads the full evidence for findings `idiom_check` returns; `idiom_verdict` returns only the design verdict. |
| `sweep` | `idiom_sweep` | `--prod`, `--port` and `--fail-on` are CLI-only. |
| `coverage` | `idiom_coverage` | |
| `explore` | CLI-only | Renders design directions and asks a human to rule interactively. |
| `explore resolve` | CLI-only | Records a human's choice against an exploration run, which only the CLI creates. |
| `steer` | `idiom_steer` | MCP returns the plan and the `idiom_verify` arguments; the plan file is written either way. |
| `verify` | `idiom_verify` | MCP verifies returned finding references or `idiom_steer`'s steer arguments; spec-file verification is CLI-only. |
| `digest` | CLI-only | Reads stored digest records after a scheduled check; for a human or PM agent reading the day's run, not the write loop. |
| `scorecard` | CLI-only | A weekly reading for the director and the 1.0 gates, not the write loop. |
| `rate` | CLI-only | A person's one-key judgment of findings; it refuses agents, so no tool can record it. |
| `escalations` | CLI-only | Answers another process's builds; for a director or `idiom watch`, not the write loop. |
| `nightly` | CLI-only | A scheduled run that files tickets into a tracker; for cron, launchd or CI, not the write loop. |
| `watch` | CLI-only | A long-running process that gates each merge and files regressions into triage; for a login service, not the write loop. |
| `bisect` | CLI-only | Captures one finding's state at several commits in detached worktrees to find where it first appears; for a human tracing a regression, not the write loop. |
| `compare` | CLI-only | Writes composites between two stored captures for a human to look at. |
| `report` | CLI-only | Opens a report in a browser; MCP tools return report paths. |
| `receipt` | CLI-only | Writes a local Markdown and HTML receipt for the latest verify or gate run; agents run the CLI to share it. |
| `approve` | `idiom_approve`, `idiom_approved` | MCP approvals need the person's words as `reason`; the CLI's `--reason` is optional. `idiom_approved` is `approve --list`. |
| `decide` | `idiom_decide`, `idiom_choose` | The interactive walk, `--list` and rule-scope rejections are CLI-only. `--ack` / `--unack` are `acknowledge` / `unacknowledge`. |
| `brief` | CLI-only | `idiom brief "<request>" --research` runs research through the review provider for CLI and CI use; an agent researches with its own tools from `brief plan` and calls `brief record`. |
| `brief triage` | `idiom_brief_triage` | `request` or a draft-ticket `file` inside the bound root; `noModel` returns the rubric. Fallback warnings go in the result, not stderr. |
| `brief plan` | `idiom_brief_plan` | |
| `brief research` | CLI-only | Captures public pages in a browser and stores references; agents run the CLI and paste its proposed criteria. |
| `brief gate` | CLI-only | A ticket-lint and pre-commit gate for scripts and hooks; agents call `idiom_brief_triage` before writing the ticket. |
| `brief lint` | CLI-only | A ticket and spec lint for scripts, hooks and plan-review; deterministic, no model. |
| `brief record` | `idiom_brief_record` | The brief is passed as a JSON object instead of a file or stdin. |
| `brief decide` | `idiom_brief_decide` | `ticket` also attaches the decided brief, as `brief attach` does. |
| `brief export` | `idiom_brief_export` | `out` must be inside the bound root. |
| `brief attach` | `idiom_brief_attach` | |
| `brief list` | CLI-only | Read-only views; agents read `.idiom/briefs/<slug>.md` or use the CLI. |
| `brief show` | CLI-only | Read-only views; agents read `.idiom/briefs/<slug>.md` or use the CLI. |
| `ruling` | CLI-only | Records a design-law ruling after interactive human confirmation. |
| `ruling import` | CLI-only | Copies the design file's ruling blocks into the decision log. |
| `learn` | `idiom_learn` | Observation mode only, always as `--yes`; `--from-brief`, `--from`, `--ruling`, `--wording`, `--list`, `--covered`, `--fixture` and `--undo` are CLI-only. |
| `instruction` | CLI-only | Produces a paste-ready handoff for a human. |
| `tickets` | `idiom_tickets` | Clustered proposals only; per-finding tickets are CLI-only. |
| `context` | `idiom_context` | Rulings that cannot be read open the brief text; `--json` and `--require-rulings` are CLI-only. |
| `system` | CLI-only | Opens the design-system page in a browser and learns interactively. |
| `doctor` | `idiom_doctor` | `--port` is CLI-only. |
| `validate` | `idiom_flows` | `idiom_flows` lists validated manifests; every configured tool validates first and returns validation errors as tool errors. |

## Update notices

When a newer Idiom release exists, the server tells the agent once per session. If the answer is already cached, the notice is the initialize `instructions`. Otherwise the server checks the registry in the background, and the first `idiom_check` or `idiom_doctor` result after that check finishes carries it. The result gains a final text line, for example `Idiom 0.19.0 is available (you have 0.18.0). Update: claude plugin marketplace update idiom && claude plugin update idiom@idiom`, plus `structuredContent.update` (`current`, `latest`, `command`). Agents can relay the line to you. For the Codex install (`codex mcp add`), the notice always arrives in the first `idiom_check` or `idiom_doctor` result, never in the initialize instructions, because the update command depends on which client connected. Nothing is written to stdout outside the protocol.

`IDIOM_NO_UPDATE_CHECK=1`, `NO_UPDATE_NOTIFIER`, `CI` or `"updateCheck": false` in `.idiom/project.json` turn it off. See [Update notices](commands.md#update-notices) for the exact request, cache and per-install commands.

## Local plugin development

From a source checkout or unpacked package, validate and load the local Claude Code plugin:

```sh
claude plugin validate /path/to/checkout
claude --plugin-dir /path/to/checkout
```

The skill is namespaced as `/idiom:idiom`, for example `/idiom:idiom check checkout`. The release manifest still starts its pinned release server even with `--plugin-dir`. To develop changed MCP code, build the checkout with `bun run build` and register it separately with `claude mcp add idiom-dev -- node /path/to/checkout/build/cli.js mcp`, using one MCP connection at a time. See the [plugin manifest reference](https://code.claude.com/docs/en/plugins/manifest-reference).

## Claude Code reminders

The plugin also enables two lightweight Node hooks by default:

- After `Edit`, `Write` or legacy `MultiEdit` changes a UI file, a short context line names the file and suggests `idiom check --changed` or `idiom_check` with `changed:true` for the configured flows. The check validates flows and resolves route ownership and static imports; global or unresolved changes fall back to all candidate states with an explanation. Hooks only read a bounded manifest list and never run that analysis themselves. Large lists explicitly include remaining flows. With no usable flows, the reminder directs the agent to `idiom_flows` or initialization first.
- Before stopping, if UI changed since the last successful check, the Stop hook runs a bounded turn-end check (below) and hands the findings back so the agent fixes them before saying it's done.

### Turn-end check

When the agent finishes a turn that changed UI, the Stop hook runs `idiom turn-end` (experimental; [commands.md](commands.md#turn-end)):

- **With a project, flow manifests and a reachable app:** `idiom check --changed` against the app already answering at `server.readyUrl`, within `checks.turnEnd.budgetMs` (default 90 seconds; [configuration](configuration.md#turn-end-check)). It never builds, starts or stops a server and never captures a base: findings are judged against the recorded baseline or the cached base. A flow with no usable comparison is unjudged; its findings are listed but never block, and the status line names the fix (`idiom baseline advance <flow>`). Flows that need their own production build are not run.
- **With no project and a dev server answering on a common local port:** `idiom quick` on up to three routes the changed files own (only when a route can be inferred). Its reports and state live in the plugin's data directory, never in the repository. When your dev server is not on a common port, set `IDIOM_TURN_END_ORIGIN=http://localhost:<port>` in the agent's environment: the hook waits up to two seconds for that origin to answer (a page may still be compiling), and falls back to the common ports when it does not.
- **Otherwise:** the once-per-epoch reminder below, for a project that turned the check off or has no flow manifests, or when the CLI cannot be launched.

If findings at or above `checks.turnEnd.failOn` (default `major`) are new against the baseline, the hook blocks with a compact reason: one status line (`idiom: FAIL 2 of 9 states`), each finding's id, rule, severity, where, selector, measurement and `Fixed when:` condition, the report path, and what to do next. An active acknowledgement never blocks: only when the user explicitly says to ship despite a finding, the skill records their words with `idiom decide --finding <id> --ack "User requested ship anyway" --reason "<the user's words>"`. An accept means the repair is worth doing and does not waive it.

Every other outcome is one line shown to the user, and never blocks:

| Line | When |
| --- | --- |
| `idiom: PASS 9 states` | Nothing blocking; starts a new epoch |
| `idiom: OPEN 1 finding after 3 rounds; report: <path>` | Findings remain after `checks.turnEnd.rounds` blocking rounds this epoch |
| `idiom: NOT COVERED: <files>` | UI files changed but no state renders them |
| `idiom: DEFERRED: budget (checked 4 of 9 states)` | The budget ran out; what was checked had nothing blocking (with blocking findings it is `FAIL …; DEFERRED: budget (<n> not reached)` and blocks) |
| `idiom: DEFERRED: busy host (<n> states timed out); UI changes not checked` | The host was too busy to capture |
| `idiom: SKIPPED: no app answering at <readyUrl>; UI changes not checked` | Nothing answers at `server.readyUrl` |
| `idiom: SKIPPED: capture error: <message>` | The capture or check failed; a missing browser names the one-time fix |
| `idiom: SKIPPED: timeout after <n>s; UI changes not checked` | The check outran its hard deadline |
| `idiom: SKIPPED: <flow>: needs its own build; not run at turn end; UI changes not checked` | Every selected state is in a flow that needs its own production build |

When only some selected states are in such a flow, the `PASS` or `FAIL` line ends with `; not run: <flow> (needs its own build)`, and a flow with no usable baseline adds `; unjudged: <flow> (no baseline; idiom baseline advance <flow>)`.

The loop is bounded by Idiom's persisted rounds, including continuation Stops (`stop_hook_active: true`) in the same turn. It allows at most `checks.turnEnd.rounds` (default 3) blocking rounds per epoch, then `OPEN`. A repair after the final allowed block still gets checked and can pass. A complete check that still has blocking findings keeps the session's round count; a passing one starts a new epoch. An open finding is rechecked on the next Stop even with no further UI edit, so an acknowledgement can take effect. Every completed attempt settles its pre-check tree digest: unchanged skipped/deferred trees are left alone until another edit. Skips and deferrals never publish successful coverage or clear pending edits; a change made during the check stays due. Legacy reminders and CLI launch-failure fallbacks never block a continuation. Launch failures preserve used rounds.

Turn the check off with `checks.turnEnd.enabled: false` or `IDIOM_NO_TURN_END=1`; the hook then falls back to the reminder.

**The reminder.** If the UI contents differ from the last successful live `idiom check <flow>` or `idiom_check`, the hook blocks once and asks the agent to check or explain why checking is impractical. Further edits do not reset that session's reminder. A successful check starts a new epoch; another session can receive its own reminder. Claude's `stop_hook_active` continuation always passes. The hook does not judge the agent's explanation.

**Without the plugin.** `idiom init` and `idiom upgrade` also write a project-level PostToolUse hook to `.claude/settings.json` that runs [`idiom hook post-tool-use`](commands.md#hook) through the project's own Idiom: the same reminder, brief and floor, with no plugin installed (the Stop hook stays plugin-only). Each edit is claimed once per session, so with both installed the edit is delivered once. Skip it with `idiom init --skip-wiring claude-hook`; `agent.hooks: false` removes it on the next `idiom init --wire` or `idiom upgrade` ([wiring](commands.md#wire-agents-ci-hooks-and-autobuild)).

The PostToolUse hook never starts a capture. Disable both hooks and their bookkeeping in `.idiom/project.json`:

```json
{ "agent": { "hooks": false } }
```

`agent.uiGlobs` replaces the default UI patterns. An empty array selects no files. For example:

```json
{ "agent": { "uiGlobs": ["apps/web/**/*.tsx", "packages/theme/**/*.css"] } }
```

Patterns are relative to the project containing `.idiom/project.json`. Both slash styles are normalized. Supported syntax is `*` (within one segment), `?` (one non-slash character), and whole-segment `**` (any depth, including zero directories in `**/`). Brackets such as `[id]` are literal route names. Braces, negation and extglobs are unsupported; use individual patterns for alternatives. Absolute paths and `..` segments are rejected. Paths and symlinks outside the project are excluded.

The exact default patterns are:

```text
**/*.jsx        **/*.tsx        **/*.vue        **/*.svelte
**/*.astro      **/*.css        **/*.scss       **/*.sass
**/*.less       **/*.html       **/*.mdx        **/*.hbs
**/*.handlebars **/*.ejs        **/*.liquid     **/*.pug
**/components/**/*.js          **/pages/**/*.js
**/app/**/page.js              **/app/**/layout.js
**/components/**/*.ts          **/pages/**/*.ts
**/app/**/page.ts              **/app/**/layout.ts
```

Dependency, Git, Idiom metadata/report and generated-output directories are excluded before matching (`node_modules`, `vendor`, `.git`, `.idiom`, `dist`, `build`, `out`, `.next`, `.nuxt`, `.output`, `coverage`, `.svelte-kit`, `.astro`, `.turbo`).

Working-tree evidence is local in `.idiom/agent-hooks/state.json`. Initialization ignores `/agent-hooks/` in `.idiom/.gitignore`; existing projects get that missing rule on their first state write, preserving existing lines. State contains a content digest, project/worktree and glob identities, check start/completion times, flow/scope metadata, the last complete check's blocking count at the turn-end threshold (`check.open`), bounded observed path examples and per-session reminders and turn-end rounds. It stores no source contents. Linked worktrees keep independent state, and an uninitialized worktree cannot borrow its parent's configuration.

A completed scoped live check counts even when it finds design problems or the CLI exits for findings: this records that checking happened. Failed/incomplete captures, cancellation, stored `--from`/`--latest` reviews, repair snapshots, and UI changes during the check do not advance the record. Staging identical contents, touching files or changing backend files does not invalidate it. Before the first check, tracked UI differences from HEAD, untracked UI files or observed hook edits establish work to check; a clean tree without observed edits passes.

Hooks use a short internal deadline (140ms of work, targeting complete Node invocations below 200ms); the PostToolUse hook's provider timeout is four seconds (ten for the project hook, which may start through `npx`). On Stop that deadline covers the pre-filter that decides whether a turn-end check is due; the check itself has its own hard deadline (at most 108 seconds), the hook stops its own child process by PID at 112 seconds (SIGTERM, then SIGKILL if it is still running 2 seconds later), and the provider timeout is 120 seconds. Malformed input/configuration, contention, unavailable Git, an oversized tree or deadline expiry allow the agent to continue quietly and never publish partial check evidence. A mutation lock left by an interrupted process is reclaimed once it is at least five seconds old; the next writer retries once without waiting. A completed check records its evidence under its own 10-second deadline and waits for a busy state lock, rather than the hooks' 140ms; recording still never changes the check's result. Without Git, a bounded filesystem snapshot is used; before the first check only observed edits trigger a reminder. Metadata and pending paths are bounded; if path examples overflow, snapshots conservatively walk the project with the same exclusions.

On the first UI edit per session per flow, PostToolUse also appends a write-time brief to its reminder: the project's local `idiom context` (from `node_modules/.bin`, then `PATH`; never `npx`), with `--file <path>` when several flows are configured. The brief runs after the reminder's 140ms work, under its own 2.5-second budget, and total output stays within 8 KB. With no Idiom project, or when the CLI is missing, fails or runs out of time, the hook appends the plugin's own `references/floor.md` instead, at most once per session; later edits in the same session and flow get only the reminder. Dedupe markers are atomic files in a private per-user directory under the system temp directory, never in the project. Set `IDIOM_HOOK_BRIEF=off` to turn the brief off and keep the reminder.


Finding projections in check/quick/sweep, evidence and fix plans include `basis`, `basisDetails`, and the versioned `acceptance` contract alongside evidence paths and verification references. Group representatives carry their basis; members retain individual acceptance contracts, including separate action identities. `idiom_verify` returns the same per-finding `{ contract, status, reason }` acceptance results as the CLI and reports. A not-recheckable machine acceptance on an otherwise fixed historical or judged finding does not introduce a failure cause or independently fail the repair loop; existing finding verdicts and regression checks determine success. See [verification semantics](commands.md#finding-basis-severity-gates-and-acceptance-verification).
