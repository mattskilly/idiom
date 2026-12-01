# Benchmark

Does an agent that builds UI with Idiom in the loop ship fewer design problems than the same agent without it? This page explains a benchmark anyone can rerun to answer that, and gives its latest result.

## What is measured

The suite is a set of small UI build tasks in [`bench/tasks.json`](../bench/tasks.json): a pricing page, an account settings form, a first-run dashboard, a booking step, an orders table, onboarding, sign-in, a checkout summary, a notification inbox, team members, search results and a document upload. Each task has a short brief, and four carry a starter `DESIGN.md` with colour, type, spacing and radius tokens. The products in the briefs are generic, and no brief names a real company or product.

Each task is built twice by the same agent and model, once in each arm, in a clean temporary project:

- **Without Idiom:** the agent and the prompt below. Nothing from Idiom is installed.
- **With Idiom:** the same agent and the same prompt, plus the Claude Code plugin installed the documented way (`claude plugin marketplace add mattskilly/idiom` then `claude plugin install idiom@idiom`, both at project scope). That gives the agent Idiom's skill, its MCP tools, the design floor on its first UI edit, and the [turn-end check](mcp.md#turn-end-check), which checks the page the agent changed before it can finish.

The arms differ only in what is installed. Both use one prompt, [`bench/prompt.md`](../bench/prompt.md): the brief, "read `DESIGN.md` if present", a generic design instruction (clear hierarchy, consistent spacing, readable contrast, phone and desktop widths, light and dark), and "a dev server is already running; do not start another". Every project starts from the same minimal Next.js app in [`bench/starter/`](../bench/starter/), and the page is built at `/`.

Both arms run with `--setting-sources project,local`, so the operator's own Claude Code plugins, hooks and settings do not load. The runner checks this from each session's start-up inventory, not from the flag: an arm without Idiom that lists any plugin, skill, MCP server or tool named `idiom`, or an arm with Idiom that does not list the plugin, is marked invalid and is never scored. Every turn-end check leaves a report, whether it passed or not. The runner reads the reports from each session, and an arm whose check ran against any server but its own is invalid too. The result says how many of the checks that ran had their server confirmed this way.

## The tasks are held out

Idiom's rules are never tuned on these tasks. If a task ever informs a rule change, that task is replaced and this page says so.

## Scoring

Each finished page is scored the same way for both arms, from this repository's build: one call to the `idiom_quick` tool of Idiom's MCP server (`idiom mcp`) with the page's URL and default options.

That captures the page at desktop and phone widths, in light and dark, with the interaction probe on. It is the same review as `idiom quick`, except that it keeps every deterministic finding rather than only the top five a quick report leads with, so a page with many problems is not scored as if it had five. The runner refuses a score built from fewer findings than the tool reports.

A **problem** is one rule on one element, counted once however many of the four captures show it; its severity is the highest of those captures. The result counts problems per task and arm, problems at major or blocker, problems per rule, the agent's wall time and its turns. All four captures must succeed before an arm can be scored or shown for blind rating.

## The human check

Idiom scoring a page its own check helped shape is biased in Idiom's favour. So a person also rates each pair blind: the rating page shows the two screenshots side by side as Left and Right, in an order fixed per run but random per task, and asks "Which would you ship?" (Left, Right or Unsure). Neither the page, its URLs, the file names nor the queue it loads names the arms; screenshots are named by an opaque id.

Each choice is resolved to the arm behind it and judged against Idiom's score: **right** when the person preferred the page Idiom scored with fewer problems, **wrong** when they preferred the other, **unsure** when they could not choose. A pair Idiom scored as a tie has no right or wrong. The result reports the **human preference rate** (pairs where the with-Idiom page was preferred, out of pairs where the person chose) and the **agreement** with Idiom's score, each with its n.

## Caveats

- **Scorer bias.** The with-Idiom arm is checked during the build by the tool that scores it. The human rate is the counterweight; read both.
- **Small n.** A smoke run is three pairs; the full suite is twelve. One run is one sample of a non-deterministic agent.
- **One agent, one model, one stack.** Claude Code with one model, building one Next.js page per task. The turn-end check exists only as the Claude Code plugin's Stop hook, so no other agent can run the with-Idiom arm yet.
- **Wall time under load.** Pairs run concurrently on one machine, so wall time includes contention. Both arms of a pair start together to keep the load even.
- **Unreleased Idiom.** Until a release includes the turn-end check, runs use `--idiom local`: this repository's build stands in for the next release (its plugin, skill, hook and MCP server). The result says which was used.
- **Your own setup.** User-level instructions such as a personal `CLAUDE.md` may still load in both arms. They are identical across arms.

## Reproduce it

You need Node 22.12 or later, Claude Code logged in (the benchmark uses your plan; no other paid service), and a clone of this repository.

```sh
bun install && bun run build
bun run bench run --tasks 3 --idiom local     # a smoke run: three tasks, both arms
bun run bench rate                            # the blind human step, in your browser
bun run bench summary                         # print and save the summary
bun run bench publish                         # write docs/benchmark/ and this page's result
```

- `--tasks n` takes the first n tasks; `--only id,id` names them. The full suite is `bun run bench run --idiom local`.
- `--agent` (only `claude` today) and `--model` (default `claude-opus-5-5`) choose who builds.
- `--idiom published` installs the released plugin with the two documented lines; `--idiom local` uses this checkout.
- `--concurrency n` runs n pairs at a time (default 2); `--session-minutes n` caps each session (default 10).
- A run is resumable: `bun run bench run --run <id>` reruns only arms that failed, timed out or were invalid, and a larger `--tasks` adds tasks to the same run. A run refuses to resume when the agent, model, install mode, prompt, tasks, starter or scorer changed.

Resume inherits the saved agent, model and install mode unless you explicitly supply them. Local plugin contents and the scorer build are fingerprinted too, so rebuilding a changed scorer requires a new run. Incomplete runs exit nonzero and keep their results for inspection and resumption.

Projects, transcripts, reports and screenshots stay outside the repository, under `~/.cache/idiom-bench/<run id>/` (`IDIOM_BENCH_RUNS` moves the root). Only the summary and the scrubbed result files in [`docs/benchmark/`](benchmark/results.json) are committed. The benchmark is never part of `bun run test`.

## Latest result

This is a three-task smoke run, not a headline result: three pairs, one model, one stack. Read it as a check that the method works end to end. With Idiom, the agents' pages had fewer design problems in all three pairs and none at major or worse. Most of the remaining problems in both arms are touch targets below the minimum size. A person's blind ratings are still pending, and the full twelve-task run has not been made.

<!-- benchmark:generated:start -->

### Run 2026-12-01T01-26-05-190Z

- **Pairs:** 3 complete
- **Agent:** claude (Claude Code 2.1.319), model `claude-opus-5-5`
- **Idiom:** 0.25.1 at `45a25bac935a`, installed `local` (this checkout stands in for the next release)
- **Dates:** 2026-12-01 to 2026-12-01
- **Scorer:** `idiom_quick MCP tool (build/cli.js mcp; desktop and mobile, light and dark, probe on; every deterministic finding, no top-five cap)`, the same for both arms
- **Turn-end check ran** in 3 of 3 with-arm sessions; its report confirmed the arm's own server in 3 of 3
- **Counted:** every deterministic finding on the page, not only the top five a quick report leads with

| Task | Problems without | Problems with | Major+ without | Major+ with |
| --- | ---: | ---: | ---: | ---: |
| Pricing page | 9 | 7 | 5 | 0 |
| Account settings | 21 | 17 | 1 | 0 |
| First-run dashboard | 18 | 1 | 7 | 0 |
| **Total** | **48** | **25** | **13** | **0** |

Design problems: **48 without Idiom, 25 with** (48% fewer with Idiom). Major or blocker: 13 without, 0 with.

Median wall time: 2.6 min without, 4.4 min with. Median turns: 21 without, 28 with.

| Rule | Without | With | Fewer with Idiom |
| --- | ---: | ---: | ---: |
| `idiom:broken-link` | 12 | 0 | +12 |
| `idiom:minimum-target-size` | 25 | 18 | +7 |
| `axe:color-contrast` | 1 | 0 | +1 |
| `idiom:invented-content` | 1 | 0 | +1 |
| `idiom:line-too-long` | 1 | 0 | +1 |
| `idiom:native-scrollbar` | 0 | 1 | -1 |
| `idiom:negative-spacing` | 1 | 0 | +1 |
| `idiom:numeric-align` | 1 | 0 | +1 |

Human rating: not yet rated: 0 of 3 pairs.

<!-- benchmark:generated:end -->
