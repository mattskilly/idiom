# Idiom: build

Read before writing UI code. If PRODUCT.md or DESIGN.md is missing, read [start](start.md) first.

## Before you build UI

Before writing UI code, call `idiom_context` (CLI: `idiom context [flow]`, or `idiom context --file <path>`) and follow it in its order: project design law, then decisions, then the Idiom design floor where the project is silent. With no Idiom project, read `../floor.md` relative to this file. The Claude Code plugin delivers this on the first UI edit of a session.

## Before you change a state's UI

Run `idiom design show <state>` before UI work on a state (add `--flow <flow>` when the id repeats, and `--require` in a build that must not start without a board). It renders the attached design and needs no access to the design file. Then:

1. Open the board image it prints and build to it.
2. Cite the board's control facts in the plan and in the pull request: component, variant, size, the options in order and which is selected, tooltip words and icon names.
3. Compare that one state afterwards with `idiom check <flow> --states <state>`.

If it prints `no design attached`, say so in the plan instead of guessing what the design shows. `idiom context <flow>` lists every state's design.
