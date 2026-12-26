---
title: Getting started
description: Install Idiom in one line on your surface, review a running page with no setup, hand the tools to your coding agent, then declare a flow for the full loop.
---

# Getting started

You need Node 22.12 or later and an app running locally. The first review takes a few minutes and needs no configuration and no model key.

Starting before there is UI? [Start a project](/docs/start-a-project) records your design intent first. Want it bolder, quieter, denser or airier? [Steer](/docs/steer) moves it along your own scales.

## 1. Install

One line per surface. Pick the one you work in.

In Claude Code:

```text
/plugin marketplace add mattskilly/idiom
/plugin install idiom@idiom
```

In Codex, in your shell:

```sh
codex plugin marketplace add mattskilly/idiom
codex plugin add idiom@idiom
codex mcp add idiom -- npx -y --package=https://github.com/mattskilly/idiom/releases/download/v0.25.0/mattskilly-idiom-0.25.0.tgz idiom mcp
```

Any other agent (adds the Idiom skill):

```sh
npx skills add mattskilly/idiom --skill idiom
```

In a terminal, review a running page straight away:

```sh
npx @mattskilly/idiom quick http://localhost:3000
```

The browser Idiom captures with installs itself on the first review, once per machine (about 150 MB). Nothing else to set up.

To keep the CLI on your PATH (`bun add -g @mattskilly/idiom` works too):

```sh
npm install -g @mattskilly/idiom
```

**CI and offline.** With `IDIOM_NO_BROWSER_INSTALL=1`, or with `CI` set and no terminal, Idiom does not download a browser and fails fast with the install command instead. Pre-install it deliberately with `npx playwright@1.62.1 install chromium` (add `--with-deps` on Linux CI).

Not sure where to start? Run `idiom` with no arguments in your project. It looks at what is there (an Idiom project, a dev server answering, UI changes, open findings) and suggests the next two or three commands, each with a reason. It never runs them for you; in an agent or a script it prints the same advice as JSON.

## 2. Review a page

```sh
idiom quick http://localhost:3000
```

Idiom opens the page at desktop and mobile widths, in light and dark, clicks through its controls with a probe that only lets read-only requests leave the browser, and runs every measured check. It writes `report.html` with each finding, a crop of the problem and how to fix it, plus a list of what a no-setup pass cannot reach (signed-in pages, error states that need fixtures).

## 3. Hand it to your agent

The Claude Code plugin bundles MCP tools, the Idiom skill and reminders after UI edits; in Codex the plugin adds the skill and `codex mcp add` adds the tools. A global CLI install is optional for plugin use. It needs Node 22.12 or later and npm/npx. The first MCP launch downloads the exact GitHub release named by the plugin, and the first capture installs the browser.

The install lines are the ones from step 1. In Claude Code:

```text
/plugin marketplace add mattskilly/idiom
/plugin install idiom@idiom
```

For Codex, in your shell:

```sh
codex plugin marketplace add mattskilly/idiom
codex plugin add idiom@idiom
codex mcp add idiom -- npx -y --package=https://github.com/mattskilly/idiom/releases/download/v0.29.0/mattskilly-idiom-0.29.0.tgz idiom mcp
```

Codex starts a plugin's MCP server inside the plugin's own directory rather than your project, so the Codex plugin supplies the Idiom skill and `codex mcp add` registers the MCP server, which Codex starts in each thread's project directory.

Update Claude Code with `/plugin marketplace update idiom`, then `/plugin update idiom@idiom`. Run `/reload-plugins` or start a new session to apply it. For Codex, run `codex plugin marketplace upgrade idiom`, then `codex plugin add idiom@idiom`, rerun the `codex mcp add` line above with the new release (it replaces the entry), and start a new session.

Remove a duplicate standalone server when switching (`claude mcp remove idiom` for Claude Code). For standalone clients, credentials, long-running tool timeouts and local plugin development, see [MCP](/docs/mcp). [Design QA for Claude Code](/docs/design-qa-for-claude-code) walks through the repair loop.

## 4. Declare a flow

`idiom quick` sees what a visitor sees. To cover the states a visitor rarely reaches, set up the project:

```sh
idiom init
```

`init` scaffolds the project, then offers to hand the rest of setup to Claude Code or Codex if either is installed. The agent gets a setup prompt built from your repo: how to start your app, seed data from your own fixtures (never real credentials), your routes and a first flow of 3–8 states. Using another agent? Print the prompt and paste it in:

```sh
idiom init --print-setup-prompt
```

`init` also looks for the places your project builds UI and wires Idiom into them in one plan you confirm once: a **Design QA (Idiom)** section in `AGENTS.md` (and `CLAUDE.md` or a Cursor rule when you have them) that tells every agent to triage, read context and run `idiom check --changed`, plus `.github/workflows/idiom.yml` when you use GitHub Actions. Git hooks, a nightly run and an Autobuild design-review rule are opt-in. Preview it with `idiom init --dry-run`, rerun only this step with `idiom init --wire`, and leave any surface alone with `--skip-wiring <surface>`. See [init wiring](/docs/commands#wire-agents-ci-hooks-and-autobuild).

Setup writes three things:

- `PRODUCT.md` and `DESIGN.md`: your product's purpose and design law, which your agent reads before it writes UI.
- `.idiom/project.json`: how to start your app, viewports and check settings.
- `.idiom/flows/*.json`: flows, each a list of named states with how to reach them.

Or record one: `idiom record settings` opens your app; click through it and mark each screen.

Setup is done when this prints `ready`; otherwise it names the first problem and its fix:

```sh
idiom init --validate
```

Then run the loop on a flow:

```sh
idiom check home          # every finding, in fix order
idiom fix home            # hand the top findings to your agent
idiom verify home         # prove they are gone
```

If the app will not start, `idiom doctor home` boots the server once with your settings, times each step and suggests the fix.

See [Configuration](/docs/configuration#flows) for the flow format and [Testing loading, empty and error states](/docs/testing-loading-empty-error-states) for forcing the hard states.

## 5. Gate pull requests

```sh
idiom check home                  # the first run records a baseline; commit .idiom/baselines
idiom check home --fail-on major  # later runs fail only on new problems
```

The first check on a clean commit records a baseline. After that, `check` reports only findings the baseline didn't have, and `idiom baseline accept home` accepts intentional changes. For a project without `.idiom`, [use Idiom from GitHub, no terminal](/docs/github-no-terminal). The [GitHub Action](/docs/configuration#github-action) runs this on every pull request and posts one comment; `idiom init` writes that workflow for you when `.github/workflows/` exists, with a full check of every flow on pushes to the default branch.

When `autobuild.toml` exists, interactive `idiom init` (in its wiring plan) and `idiom upgrade` offer the gate with an exact diff and confirmation. On Autobuild 2 it is one entry in `[verify].commands`, and `setup` is added only when you have none:

```toml
[commands]
setup = "npm ci"

[verify]
commands = [
  "npm test",
  "idiom check --gate --fail-on major --deferred warn",
]
```

On Autobuild 1.x it is an `idiom-check` step instead. See [Autobuild wiring](/docs/configuration#autobuild) for both.

Without a terminal (a build agent or setup script), run `idiom upgrade --yes` on a clean main: it applies the same diffs and prints them, and records the gate's first baseline (or prints the `idiom baseline record <flow>` command when HEAD is not clean). Commit the wiring and `.idiom/baselines` on main before branching builds. The gate runs `idiom check --gate --fail-on major --deferred warn`, with no path filter or verifier-skill requirement. Busy hosts warn about incomplete coverage; actual findings and run failures still fail. On Autobuild 1.x, finding verification is a separate opt-in for Idiom-originated tickets, using a detected project flow and project-derived paths. Once the gate is wired, both also offer the **fix step**, a one-line `skill = "idiom-fix"` swap on the same step (never applied by `--yes`): it fixes up to three new major findings per round inside the build, re-verifies, and fails with a short summary only for what it could not fix. See [fix findings inside the build](/docs/commands#fix-findings-inside-the-build).

To gate every build an agent makes manually, use `idiom check --gate --fail-on major --deferred warn`. It checks only what the change affects within a 3-minute budget, skips docs- and test-only changes in under a second, and ends with a `Timing:` line. Keep the full check on a schedule.

If a step fails, [Troubleshooting](/docs/troubleshooting) lists each symptom with its cause and fix, and `idiom doctor` names the step that failed.
