# Idiom: autobuild

Read for `sweep`, and when Idiom runs inside a build loop or scheduled checks.

## Sweep mode

When `$ARGUMENTS` starts with `sweep`, route it here, including `sweep --all`.
After a batch of builds lands, run `idiom sweep --all --emit-tickets .autobuild/tickets/triage`
(or MCP `idiom_sweep` with `{all:true,emitTickets:".autobuild/tickets/triage"}`).
Use `--deterministic-only` without model credentials; `--max-tickets` defaults to 10.
Inspect polish Markdown/HTML reports in severity-first order, then prominence (salience × prominence) within a tier, omitted counts and probe/model coverage limits.
Present bounded triage proposals without inventing accept/reject decisions. Never
promote them, launch dispatch or implement cleanup. Groom manually; after repairs,
run every ticket's printed verification-sidecar command for its flow and tuple.

## Build loop

In a build loop use `idiom check --gate`: it checks only what the change affects, within a time budget, and skips at once when nothing UI changed. Run the full `idiom check <flow>` on a schedule. If Idiom is slow, use `--gate` or report the `Timing:` line; don't disable it.

In plan and implement phases, run `idiom design show <state>` for each UI state the ticket touches and cite the board's control facts, as [build](build.md) describes.
