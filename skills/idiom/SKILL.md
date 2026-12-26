---
name: idiom
description: Use before writing a ticket, spec or code that adds or changes UI, or when a request involves a design decision; when UI is created or changed, before declaring a UI task complete, and before a PR with UI changes. Triage design decisions with idiom brief, review public pages with Idiom quick, check configured flows against intended designs, and hand off requested repairs through fix-plan and verify.
---

# /idiom

Idiom checks UI against the project's design law and keeps human design decisions. This file routes; before following a task, read its reference below.

## Common path

1. Unsure what to do next? Call `idiom_next` (CLI: a bare `idiom`). It recommends commands and runs none. A bare `/idiom` is review mode, not this.
2. After changing UI, run `idiom check --changed` (`idiom_check` with `changed: true`) and inspect its evidence.
3. After an authorized repair, run `idiom verify <flow> --spec <ticket-or-spec>` and report the verdict.

## Honest exit

Do not declare UI work complete while blocking measured or observed findings remain under the applicable configured gates, unless the human explicitly waives them; report outstanding findings and the human waiver. Suggestions alone are not blockers. A successful check proves it ran, not that findings were fixed; missing capture or verification evidence is not a clean pass. Errors are errors, not clean results. Never decide, suppress or reword findings, or loosen config to pass; ask the human. This grants no new repair or decision authority.

## Tasks

`$ARGUMENTS` is the mode when the host supplies it; explicit modes take precedence. Automatic invocation checks, reports and stops.

| Task | Read |
| --- | --- |
| Every invocation: tools, findings, Figma, a person's UI complaint or approval of a look | [references/common.md](references/common.md) |
| `brief <request>`; before a UI ticket or spec | [references/brief.md](references/brief.md) |
| New project: no PRODUCT.md or DESIGN.md; before building UI | [references/start.md](references/start.md) |
| Before writing UI code | [references/build.md](references/build.md) |
| `check <flow>`; Playwright tests; repair rounds | [references/check.md](references/check.md) |
| Turn-end check blocks; user says ship anyway | [references/fix.md](references/fix.md) |
| `verify <flow> <ticket-or-spec>` | [references/verify.md](references/verify.md) |
| Make it bolder, quieter, denser, airier, polished | [references/steer.md](references/steer.md) |
| `init` | [references/init.md](references/init.md) and [references/common.md](references/common.md) |
| `explore ...` | [references/explore.md](references/explore.md) |
| `sweep`; build loops | [references/autobuild.md](references/autobuild.md) |
| Otherwise: review, references, rulings, decisions | [references/decisions.md](references/decisions.md) |
