---
title: Design QA for Claude Code
description: Give your coding agent a repeatable UI review: capture the intended states, inspect the findings, repair the source and verify the same evidence.
---

# Design QA for Claude Code

Give your coding agent a repeatable UI review: capture the intended states, inspect the findings, repair the source and verify the same evidence.

_For Idiom v0.27.1_

## Start by looking

**Review the experience, then the evidence.**

A useful UI review begins with tasks a person can finish. These checks work with or without Idiom:

1. Follow the main task at a narrow and a wide viewport, in light and dark. Look for clipped labels, overlap, unreadable contrast and broken images.
2. Use the keyboard: controls need names, a visible focus indicator and a reachable primary action.
3. Wait for data, try an empty account and force a request to fail. The interface should explain each condition and offer a next step.
4. Compare against the intended design. Ask the human about intentional differences; record their choice and reason.

Repeat a **check–fix–verify** cycle after source edits. A check producing a report is evidence of checking; it does not establish that its findings were repaired.

## Install

**Use the local CLI and a real browser.**

Install Node 22.12 or newer, then Idiom. The browser Idiom captures with installs itself on the first capture, once per machine.

```sh example=shell
npm install -g @mattskilly/idiom
idiom init --yes
```

Run initialization from your application's repository. It scaffolds `.idiom/`, `PRODUCT.md`, `DESIGN.md` and the vendored `/idiom` skill, preserving changed files. Review the generated design documents with the human.

Deterministic checks run locally without a paid Idiom service or model key. Model critique in review or sweep is optional and uses your configured model provider. Figma references separately need a token in the server environment.

## Configure

**Make one flow reproducible.**

This complete `.idiom/project.json` example assumes a Vite-style application with working `npm run build` and `npm run dev` scripts. Adapt the start command and port to your application. Confirm that `http://127.0.0.1:3000/settings` is real HTML and renders a Settings heading, including in a fresh browser context.

```json example=project
{
  "version": 1,
  "app": {
    "name": "Example app",
    "framework": "other"
  },
  "server": {
    "build": "npm run build",
    "start": "npm run dev -- --host 127.0.0.1 --port 3000",
    "readyUrl": "http://127.0.0.1:3000/",
    "port": 3000,
    "env": {},
    "startupTimeoutMs": 60000
  },
  "viewports": [
    {
      "name": "desktop",
      "width": 1440,
      "height": 900
    },
    {
      "name": "mobile",
      "width": 390,
      "height": 844
    }
  ],
  "surfaces": [],
  "colorSchemes": [
    "light",
    "dark"
  ],
  "capture": {
    "timezoneId": "America/New_York",
    "locale": "en-US",
    "colorScheme": "light",
    "reducedMotion": true,
    "fullPage": true,
    "settleMs": 250
  },
  "design": {
    "productFile": "PRODUCT.md",
    "designFile": "DESIGN.md"
  },
  "model": {
    "provider": "claude-code",
    "model": "claude-sonnet-5-5",
    "maxFindings": 5
  }
}
```

Save this complete flow as `.idiom/flows/settings.json`. Replace the route and expectations with an actual task. Configure authentication and deterministic setup for protected routes before capturing.

```json example=flow
{
  "id": "settings",
  "title": "Settings",
  "intent": [
    "Settings remain readable and usable."
  ],
  "setup": [],
  "states": [
    {
      "id": "settings",
      "description": "Settings page at rest",
      "url": "/settings",
      "steps": [],
      "expect": {
        "textPresent": [
          "Settings"
        ],
        "selectorPresent": [
          "h1"
        ]
      }
    }
  ]
}
```

```sh example=shell
idiom validate settings
idiom check settings
idiom report
```

A finding gate can make `check` exit 1 after writing a valid report. A run that cannot start (a server that never becomes ready, a dirty tree when recording a baseline) exits 2 early with its cause and a `Fix:` line; `idiom doctor settings` boots the server once and times each step. Startup or capture errors need fixing before a clean UI claim. Read the report's coverage alongside the findings.

## Connect

**Install the plugin from the marketplace.**

In a Claude Code session:

```text
/plugin marketplace add mattskilly/idiom
/plugin install idiom@idiom
```

The plugin supplies MCP, the conversational `/idiom:idiom` skill and reminders together. It needs Node 22.12 or newer and npm/npx; the first capture installs the browser. You can use it without a global CLI install. Its first MCP launch downloads the exact GitHub release named by the plugin; the server inherits your application's working directory.

The skill loads in two parts. `SKILL.md` is a short entry, under 3 KB: the common path (`idiom`, `idiom check --changed`, `idiom verify`), the rule that UI work is not done while blocking findings remain, and a table of task manuals. Claude reads only the manual its task needs, such as `references/fix.md` when the turn-end check blocks or `references/decisions.md` for a review, so the rest stays out of context until it is used. The manuals carry the same check, repair and verify authority the single file did. A project's vendored copy keeps `references/` beside `.agents/skills/idiom/SKILL.md`; `idiom upgrade` refreshes it.

Update Claude Code with `/plugin marketplace update idiom`, then `/plugin update idiom@idiom`. Run `/reload-plugins` or start a new session to apply it. For Codex, run `codex plugin marketplace upgrade idiom`, then `codex plugin add idiom@idiom`, rerun the `codex mcp add` line above with the new release (it replaces the entry), and start a new session.

In Codex, the plugin supplies the portable skill and one more line adds the MCP server:

```sh
codex plugin marketplace add mattskilly/idiom
codex plugin add idiom@idiom
codex mcp add idiom -- npx -y --package=https://github.com/mattskilly/idiom/releases/download/v0.27.1/mattskilly-idiom-0.27.1.tgz idiom mcp
```

Codex starts a plugin's MCP server inside the plugin's own directory rather than your project, so the Codex plugin supplies the Idiom skill and `codex mcp add` registers the MCP server, which Codex starts in each thread's project directory.

### Standalone MCP

For a separate connection using the CLI installed above, run from the application directory:

```sh example=shell
claude mcp add idiom -- idiom mcp
```

To bind a different root, use `claude mcp add idiom -- idiom mcp --project /absolute/path/to/app`. Remove that registration with `claude mcp remove idiom` before switching to the plugin to avoid duplicate connections. See [MCP](/docs/mcp) for timeouts and credentials and the [Claude Code MCP reference](https://code.claude.com/docs/en/mcp) for scopes and diagnostics.

### Local plugin development

For a source checkout or unpacked package:

```sh example=shell
claude plugin validate /path/to/checkout
claude --plugin-dir /path/to/checkout
```

The release manifest still starts the pinned release server. To develop changed MCP code, run `bun run build` in the checkout, then use a separate `claude mcp add idiom-dev -- node /path/to/checkout/build/cli.js mcp` registration. Use one connection at a time. The project-vendored skill remains `/idiom`.

## Reminders

**The Stop hook checks the change; the agent fixes it before it's done.**

The plugin's PostToolUse hook reminds Claude after Edit, Write or legacy MultiEdit changes a matching UI file. It names files and configured flows/states, with a changed-check suggestion. With no usable flow it points to initialization. On the first UI edit of each flow in a session it also adds the project's design brief from `idiom context`, ending with the Idiom design floor; with no Idiom project, or when the CLI is unavailable, it adds the floor alone, once per session. `IDIOM_HOOK_BRIEF=off` turns this off. PostToolUse never launches a capture.

When Claude finishes a turn that changed UI, the Stop hook runs a bounded check of that change:

- **A project with flows and a running app:** `idiom check --changed` against the app already answering at `server.readyUrl`, within 90 seconds by default. It never starts a server and never captures a base. A flow with no baseline is unjudged: its findings are listed, never blocking.
- **No project, a dev server answering locally:** `idiom quick` on the routes the changed files own, when a route can be inferred.
- **Otherwise:** the reminder. It blocks once per reminder epoch when UI differs from the last successful live check, asking Claude to check or explain why that is impractical. The hook does not inspect the quality of the explanation.

If findings at or above `major` are new against the baseline, the hook blocks with one status line (`idiom: FAIL 2 of 9 states`), each finding's id, rule, element, measurement and the condition under which it counts as fixed, and the report path. Claude fixes them and reruns `idiom check --changed` before finishing. A passing check doesn't block and starts a new epoch.

It is bounded, never a trap. The hook blocks at most three times per epoch (`checks.turnEnd.rounds`), counting continuation Stops within the same turn: when Claude fixes a finding and tries to finish again, the hook re-checks the repair, so the loop can close inside one turn; after that it says `idiom: OPEN 1 finding after 3 rounds` and lets Claude finish. A busy host, no app answering, a capture error or a timeout never blocks; one line says what was skipped (`idiom: DEFERRED: …`, `idiom: SKIPPED: …`). When no state renders the changed files the line is `idiom: NOT COVERED: <files>`.

**Ship it anyway.** When you tell Claude to ship despite a finding, the skill records an acknowledgement with your words: `idiom decide --finding <id> --ack "User requested ship anyway" --reason "<your words>"` (at least 12 characters). That stops the block and keeps your words in `.idiom/decisions.jsonl`. An accept means the repair is worth doing, so it does not stop the block. Claude never records an acknowledgement on its own.

Change the budget, the blocking severity or the round count, or turn the check off and keep the reminder (`IDIOM_NO_TURN_END=1` in the environment does the same for one machine):

```json example=project-partial
{
  "checks": {
    "turnEnd": {
      "enabled": false
    }
  }
}
```

The keys are `enabled`, `budgetMs` (1000–100000), `failOn` (`blocker`, `major` or `minor`) and `rounds` (1–8); see the [configuration reference](/docs/configuration#turn-end-check).

These are partial project settings to merge into `.idiom/project.json`. This example replaces the default matching patterns:

```json example=project-partial
{
  "agent": {
    "uiGlobs": [
      "src/**/*.tsx",
      "src/**/*.css"
    ]
  }
}
```

Or opt out of both hooks, the turn-end check and their bookkeeping:

```json example=project-partial
{
  "agent": {
    "hooks": false
  }
}
```

The turn-end check covers the change Claude just made, within its budget. Keep a findings-completion policy in the agent's task instructions for the rest: blocking measured or observed findings must be resolved and verified, or explicitly waived by the human before UI work is declared complete. An acknowledgment of a reminder, or a deferred or skipped turn-end check, provides no repair evidence.

## Before you spec UI

**Settle the design call before the ticket exists.**

Before writing a ticket, spec or code that adds or changes visible UI, the skill has Claude triage the request first:

1. `idiom_brief_triage` with the request verbatim. `no design decision`: write the ticket as usual.
2. `design decision`: `idiom_brief_plan` with the returned triage id, then research within its budget, citing every claim.
3. `idiom_brief_record` with the filled shape. It returns the question to ask.
4. Unless the result says the call is low-stakes and reversible, Claude asks you with AskUserQuestion, recommendation first.
5. `idiom_brief_decide` with your choice. The decided brief at `.idiom/briefs/<slug>.md` becomes the ticket.

`idiom init` and `idiom upgrade` also offer to add a two-line reminder to CLAUDE.md or AGENTS.md; they only write it when you say yes. See [design decision briefs](/docs/brief).

## Close the loop

**Keep the original evidence through repair.**

1. Read `idiom_context {}` and `idiom_flows {}` for the design brief and applicable flows.
2. Call `idiom_check` with `{"flow":"settings"}`. The default can compare or bootstrap a baseline on clean committed HEAD; commit a new baseline deliberately. Use `all:true` when you need every live finding without baseline changes.
3. Inspect a returned ID with `idiom_issue`. Read its rule, selector, measurement and screenshot or temporal filmstrip. Missing evidence must be reported.
4. For requested repairs, call `idiom_fix_plan` with `{"flow":"settings"}`. It takes a full snapshot and returns the repair prompt, selected original records and a next call.
5. Make authorized application source edits, then pass the returned `next.arguments` unchanged to `idiom_verify`. Do not invent finding bodies or reconstruct references from a newer run.
6. Inspect each fixed, reproduced or unverifiable result and the introduced findings. Verify uses two calibrated captures; a target passing alone does not establish regression freedom.

Scoped or incomplete source evidence needs a full successful check or fix-plan before calibrated verification. Quick review is useful for a public, unconfigured page but cannot supply configured-flow verification references. Authentication, fixtures and deeper states require a configured flow.

Report unresolved targets, introduced findings and coverage limits. Keep model suggestions separate from deterministic evidence, and leave design judgment with the human. Never infer acceptance, rejection or a waiver. Repairs belong to the calling agent within its authorized task; review-only invocation does not authorize source changes.

Next: build the [loading, empty and error state checklist](/docs/testing-loading-empty-error-states), or read the [docs](/docs).

