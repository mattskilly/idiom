# Idiom: explore

Read when `$ARGUMENTS` starts with `explore`.

## Explore mode

When `$ARGUMENTS` starts with `explore`, run the requested generation command
`idiom explore <flow> --state <state> (--question <text> | --decision <id>)`.
Generation publishes a run and exits successfully; do not answer a TTY prompt.
Resolve the printed run directory, then read `exploration.json` and
`exploration.md`. In A/B/C order, present every candidate's direction, rule,
reasoning, references, and all screenshots below its stored `capture` path with
the available image-viewing facility. Evidence comes before judgment.

Ask the human for A, B, C, or explicit no choice; their reason; confirmation;
and, for a candidate, whether to create repair tickets. Pass the human's reason
text unchanged as one shell-safe CLI argument. Run exactly one command:
`idiom explore resolve <runId> --candidate <A|B|C> --reason <reason> --yes`
(add `--repairs` only when requested), or
`idiom explore resolve <runId> --none --reason <reason> --yes`.
Never infer a choice, offer refinement in this detached flow, apply candidate
code, or leave the outcome only in the conversation.
