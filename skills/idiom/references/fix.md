# Idiom: fix

Read when a turn-end check blocks, when the user asks to ship despite a finding, or when a repair is requested.

## When the turn-end check blocks

A Stop block that starts `idiom: FAIL` lists findings measured on your change. Fix each until its `Fixed when:` condition holds, rerun `idiom check --changed` (or `idiom_check` with `changed: true`), then finish. Continuing Stops re-check repairs within the configured round limit. When your own check reports states not reached (budget), a deferral, a capture failure or no affected states, say so in your final message and do not claim the UI was checked; when findings remain after your fix, list them as open. Ship it anyway: only when the user tells you to ship despite a finding, run `idiom decide --finding <id> --ack "User requested ship anyway" --reason "<the user's words>"` with their words verbatim (at least 12 characters). An accept means the finding needs a repair and does not waive it. This is the one exception to never deciding findings yourself; never acknowledge one on your own initiative. Never loosen `.idiom/project.json` or `.idiom/rules.json`, or edit the vendored Idiom skill or hooks, to pass a check: the gate states it and stops judging those rules until a person ratifies it.

An `approved-look` finding is fixed by restoring the approved look, not by approving the new one; re-approve only when the person asks ([common.md](common.md)).

## Requested repairs

Inspect returned evidence; use `idiom_fix_plan` and `idiom_verify` for requested repairs within the caller's authorized task. Verify mode owns verification only; fix-plan hands repairs to the caller only when requested.

For authorized repairs:
Fix the top three findings in rank order (function before appearance), re-run, and stop after three rounds, reporting what remains.
One round is one repair batch followed by one check; the initial check is not a repair round. Stop earlier when nothing remains. Repair only within the caller's authorization; remaining blocking findings still withhold completion and do not permit suppressions. Never decide, suppress or reword findings; ask the human.
