# Your first week with Idiom

Idiom checks AI-built software against design intent and gives you findings with screenshot evidence. It works alongside the agent and design skill you already use: they make the UI, and Idiom checks the result and helps verify repairs.

## Choose your start

CLI and MCP routes need Node 22.12 or newer and npm/npx. Chromium installs on the first capture, once per machine.

### Terminal

Start your own app first. From a directory without Idiom configuration (including in its parent directories), run this, replacing the example URL with your app's actual URL:

```sh
npx @mattskilly/idiom quick http://localhost:3000
```

### Claude Code plugin

In Claude Code, run both lines, then start a new session in your app project:

```text
/plugin marketplace add mattskilly/idiom
/plugin install idiom@idiom
```

### Codex

In your shell, register the plugin and its MCP tools separately, then start a new Codex session in your app project:

```sh
codex plugin marketplace add mattskilly/idiom
codex plugin add idiom@idiom
codex mcp add idiom -- npx -y --package=https://github.com/mattskilly/idiom/releases/download/v0.27.1/mattskilly-idiom-0.27.1.tgz idiom mcp
```

### Any agent

This route needs **Node 22.20.0 or newer** and npm/npx because the external [skills installer](https://github.com/vercel-labs/skills#readme) has a higher minimum. From your app project:

```sh
npx skills add mattskilly/idiom --skill idiom
```

Choose your agent when prompted, then start a new agent session. The skill teaches the workflow; [MCP setup](mcp.md) connects tools for agents that support them. Your agent can also run the CLI.

### GitHub-synced, no terminal

Follow [Use Idiom from GitHub, no terminal](https://idiom.build/docs/github-no-terminal) to add one workflow file in GitHub's web editor. Review a reachable preview URL or let the Action start your app; read the PR comment and download its evidence artifact.

## Review, fix, and verify

Pick one meaningful page of your own running app. Use the terminal quick command above, or ask your installed agent: “Review this page with Idiom: http://localhost:3000” (substitute your URL). Quick needs a browser-reachable page; authentication and skipped interactions limit what it can cover. Open the returned `report.html` and inspect the findings, screenshots and coverage.

Save the **original run-directory path** before fixing anything. Quick prints paths to `report.md` and `report.html`: remove the final `/report.md` or `/report.html` to get the directory. For example, if the original HTML path is `idiom-quick-reports/2026-12-01T10-00-00-000Z/report.html`, save `idiom-quick-reports/2026-12-01T10-00-00-000Z`. Use your actual printed path, which may be absolute. Quick reports normally live in `idiom-quick-reports/`; configured runs live in `.idiom/reports/`. If your app already has `.idiom` configuration, ask your agent to check its configured flow instead: quick refuses configured projects.

Choose which findings you approve, then copy this request to your agent:

> Fix only the Idiom findings I approve: [paste finding IDs]. Preserve the app's behavior. Rerun Idiom on the same pages and states after the repairs; for a quick review, rerun the same quick URLs. Show before/after screenshot evidence, coverage gaps and any remaining findings.

A missing capture or an error is not a clean verification. For ongoing use, follow [configured-flow setup](../site/docs/getting-started.md) and [verification](commands.md#verify): the configured verification command needs a flow and a spec containing finding records, rather than a URL alone.

## Rate the original findings

In **your own terminal, outside the agent session and CI**, rate the original first review. From the directory you reviewed in, use the saved directory, without the report filename. For the original HTML path above, the command is below; replace the example directory with your own (quote it if it contains spaces):

```sh
npx @mattskilly/idiom rate idiom-quick-reports/2026-12-01T10-00-00-000Z
```

Press `y` = real, `n` = wrong, `u` = unsure, `s` = skip, `q` = quit. Answers save immediately. The explicit path keeps you from accidentally rating the repaired run. Ratings save in the project's `.idiom/ratings.jsonl`, or the current directory's `.idiom/ratings.jsonl` outside a project; retain them. Only a person can rate; never ask the agent to answer for you.

No terminal, or an older release without rating? Send this short reply in a public issue using the contact link below; omit sensitive details:

> Finding ID / rule: …
>
> Real / wrong / unsure: …
>
> Brief reason: …
>
> Optional missed problem or setup trouble: …

## Optional report-back

Run these commands from your **initialized app project**. If it is uninitialized, first run:

```sh
npx @mattskilly/idiom init --yes
```

This scaffolds project context and configuration; it is not required for quick review. After initialization, set up configured flows for further reviews; quick cannot run from that directory anymore. The `--yes` flag does not opt into reporting. Only your explicit choice below turns it on:

```sh
npx @mattskilly/idiom report --on
npx @mattskilly/idiom report --show
npx @mattskilly/idiom report --off
```

Use the first line to enable, the second to inspect the next report without sending it, and the third whenever you want to disable and clear the queue.

Report-back sends an anonymous project ID, versions/platform, command outcomes, timings and coverage, per-rule finding/decision/rating totals, unattended-condition counts, weekly scorecard totals, and reduced Idiom crash stacks. Misses you explicitly record with the learn command include your authored observation text. It sends no source, screenshots, URLs, DOM, selectors, finding text or paths. Rule IDs are sent, including your own, so avoid sensitive names. Read the [full disclosure](architecture.md#reports-to-the-maintainers) and [report controls](commands.md#reports-to-the-maintainers).

Reports queue for later CLI runs, at most daily (crashes sooner); enabling is not an immediate upload of the HTML review. The MCP server sends none. MCP/no-terminal partners who cannot enable CLI reporting can use the reply/issue route below.

## After a week

1. Could you install and complete the first review without help, and where did setup fail?
2. Did Idiom make the result better or reduce correction rounds compared with your existing agent/design-skill workflow?
3. Did you use it again on a second UI change, and why/why not?
4. Would you pay to keep it, and what would need to change?

Copy this answer template into a public issue, leaving out sensitive app details:

> 1. Setup / where I got stuck: …
>
> 2. Better result / correction rounds before and after: …
>
> 3. Second change / why or why not: …
>
> 4. Would pay / what must change: …

## Reach us

Report-back reaches the maintainers' private idiom-inbox; you do not need access to that repository. It carries the structured data described above, not arbitrary replies, screenshots or this week-one questionnaire. Send your ratings fallback, week-one answers, questions or setup trouble through a [public GitHub issue](https://github.com/mattskilly/idiom/issues/new); share only app details you are comfortable making public.

If the build gate doesn't run in your builds, or doesn't do what you expect, paste the output of `idiom doctor --gate` into the issue (run `idiom doctor --gate --start` when you suspect the server). Its last two lines name what is wrong and the fix, and the rest shows the command your builds run and what the gate would check.
