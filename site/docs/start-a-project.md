---
title: Start a project
description: Record design intent before building UI. Idiom learns from your repository, asks the remaining questions together, and writes the context it will later check.
---

# Start a project

Before there is UI to review, record who it serves and what it should feel like:

```sh
idiom start
```

Idiom reads your framework, tokens, components, copy and routes first. Learned facts come with sources. It asks the remaining design questions together, with a recommended answer and reason for each: audience, outcome, feel, density, references, things to avoid, brand constraints, accessibility and themes. There are at most nine questions.

## Answer once

Reply `all recommended` to keep the recommendations, or answer by number. A numbered answer overrides a recommendation:

```text
all recommended
3: calm, exact, quiet
5: Example Editor | https://example.com | the calmest toolbar we know
```

Enter a blank line to finish. Idiom writes PRODUCT.md, DESIGN.md with your learned tokens and rules, and cited answers in `.idiom/decisions.jsonl`. It records intent; you and your agent build the UI.

## In your coding agent

Ask your agent to start the project with Idiom. It runs:

```sh
idiom start --json
```

The agent presents the facts as facts and every remaining question together, with its recommendation. It saves your reply verbatim, then runs:

```sh
idiom start --answers reply.txt --json
```

The agent must wait for your answers. Recommendations are yours to accept or change. Scripts can also supply [JSON answers by question id](/docs/commands#start).

## Keep the intent

Commit PRODUCT.md, DESIGN.md and `.idiom/decisions.jsonl`, then run `idiom init` to set up flows and checks. If tokens were found, continue with `idiom system --learn` to measure them. See [Getting started](/docs/getting-started) for capture and your first review.

Run `idiom start` again to revise. Your recorded answers become the recommendations; `all recommended` leaves them unchanged. Start preserves human edits, replaces untouched init scaffolds, and keeps rulings appended after its managed marker. The [command reference](/docs/commands#start) explains each document state and the reply format. This command is experimental.
