# Idiom: start a project

Before building UI, use this interview when PRODUCT.md or DESIGN.md is absent,
or both files are untouched init scaffolds. For an established project, follow
its existing intent.

1. Run `idiom start --json`. It reads the repository without a browser or model.
2. Show learned facts as facts, including their sources; do not ask them again.
3. Relay every returned question in one message, numbered, with its recommended
   answer and reason. The person may answer by number or say `all recommended`.
4. Write the person's reply verbatim to a file, then run
   `idiom start --answers <file> --json`. JSON replies may key answers by id.
   Never answer for the person or choose `all recommended` unprompted.
5. Inspect the write report. Human edits are preserved. A second interview offers
   to revise recorded answers; `all recommended` keeps them.
6. Commit PRODUCT.md, DESIGN.md and .idiom/decisions.jsonl immediately.
7. Continue with [init](../init.md) for flows, capture and integration setup.

Start records intent; it does not generate UI. Return to the caller's authorized
work once intent and setup are complete.
