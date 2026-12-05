# Idiom: check

Read for `check <flow>` and for presenting and repairing check findings.

## Check mode

When `$ARGUMENTS` is `check <flow>`, run `idiom check <flow>`; present findings
in its order: severity first, then prominence (salience × prominence) within a tier, with each `Evidence:` image. For authorized repairs:
Fix the top three findings in rank order (function before appearance), re-run, and stop after three rounds, reporting what remains.
One round is one repair batch followed by one check; the initial check is not a repair round. Stop earlier when nothing remains. Repair only within the caller's authorization; remaining blocking findings still withhold completion and do not permit suppressions. Never decide, suppress or reword findings; ask the human.

In a build loop use `idiom check --gate`: it checks only what the change affects, within a time budget, and skips at once when nothing UI changed. Run the full `idiom check <flow>` on a schedule. If Idiom is slow, use `--gate` or report the `Timing:` line; don't disable it.
