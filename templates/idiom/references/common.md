# Idiom: common rules

Applies to every invocation, automatic or explicit.

## Common rules

Unsure what to do next? Call `idiom_next` (CLI: a bare `idiom`; it prints JSON outside a terminal). It reads the project's state and recommends two or three commands with reasons, and runs none of them. When UI is created or changed, before declaring a UI task complete, and before a PR with UI changes: run the relevant check, inspect its evidence, hand authorized repairs to the caller, and verify. Do not declare UI work complete while blocking measured or observed findings remain under the applicable configured gates, unless the human explicitly waives them. Report outstanding findings and the human waiver. Suggestions alone are not blockers. A successful check proves it ran, not that findings were fixed; missing capture or verification evidence is not a clean pass. This policy withholds completion claims; it grants no new repair or decision authority.

For automatic or natural-language invocation, select applicable configured flow(s) with `idiom_flows` and use `idiom_check` (CLI equivalents if MCP is absent). Inspect returned evidence; use `idiom_fix_plan` and `idiom_verify` for requested repairs within the caller's authorized task. For a suitable unconfigured public page use `idiom_quick`, disclosing authentication, fixture and probe-coverage limits. Errors are errors, not clean results. After reporting the automatic check/repair outcome, stop; do not enter the conversational review loop. Explicit modes below take precedence; `$ARGUMENTS` means the requested mode/flow text when the host supplies it, not a required host variable.

Findings are measured (a deterministic rule with its measurement), observed (an action or probe with its timing and result), or judged (model critique with stated confidence when supplied). Treat judged findings as suggestions: severity gates count measured and observed findings by default; --fail-on-judged opts judged suggestions in.

Ask only for design judgment; report execution errors. When available, prefer MCP tools: `idiom_next` (what now), `idiom_quick`, `idiom_check`, `idiom_context`, `idiom_flows`, `idiom_fix_plan`, `idiom_verify`, `idiom_decide`, `idiom_init` (init), `idiom_design_add` (design add), `idiom_choose` (decide --choose), `idiom_learn` (learn), `idiom_tickets` (clustered tickets), `idiom_sweep` (sweep), `idiom_coverage` (coverage), `idiom_baseline` (baseline show/record) and `idiom_brief_triage`, `idiom_brief_plan`, `idiom_brief_record`, `idiom_brief_decide` (brief). Keep human judgment and an explicit reason for decisions. Use CLI for absent tools or CLI-only workflows (page review, explore, rulings, other learn modes, references, per-finding tickets and instructions, spec-based verify, report/system); never silently retry a tool error via CLI. Verify mode owns verification only; fix-plan hands repairs to the caller only when requested. Figma: when Figma's own MCP server is connected, use it to read the frame for intent and context, then pass the frame URL (with `node-id`) to Idiom (prefer `idiom_design_add` when present, else `idiom design add <state> <frame-url>`, or `review --page <url> --design <frame-url>`) for the measured comparison; never transcribe Figma values by hand. The first fetch needs `FIGMA_TOKEN` (a personal access token with `file_content:read`), in the MCP server's environment for tools. When references disagree, a finding is a design decision: ask the human which reference is intended and their reason, then record exactly that with `idiom_choose` when present, else `idiom decide --finding <id> --choose <name> --reason <reason>`.

Approved looks have two more MCP tools:

- `idiom_approve` (approve): lock a control's current look (`target`) or every control in a state (`all: true`); needs `reason`, the person's words.
- `idiom_approved` (approve --list): list approved looks with their recorded reasons; read-only.

When a person says a control or screen looks right ("keep this", "that's the look"), call `idiom_approve` with their words verbatim as `reason`, then commit `.idiom/approved/` (CLI: `idiom approve <flow> <state> <control> --reason "<their words>"`, or `--all` for the whole state). `reason` needs at least 12 characters: pass enough of their message to say what they approved, and ask them if they said too little; never add words of your own. Never approve on your own judgment: a passing check, your own fix or a person's silence is not approval.

An `approved-look` finding means a look a person approved has changed. Fix it by restoring the approved look. Re-approve only when the person asks for the new look, with their words as `reason`; never re-approve to pass a check.

When a person asks for a direction (bolder, quieter, denser, airier, more polished), use `idiom_steer` (CLI: `idiom steer`); see [steer.md](steer.md).

Whenever a person points out a UI or UX problem, record it at once: call `idiom_learn` with their words verbatim, plus their screenshot (saved inside the project), the selector and the state when known (CLI: `idiom learn "<words>" --yes`). Then say back what was recorded: the id, the matched or proposed state, and the rule candidate. A repeat returns the existing record and writes nothing; say so.

Once per invocation, and never in the middle of a build phase, run `idiom learn --corrections --batch --json`. When `status` is `shown`, relay each proposal (its statement and commits) to the person and ask whether to remember it, with their reason; run `idiom learn --accept-correction <id> --reason "<reason>"` or `idiom learn --decline-correction <id> --reason "<reason>"` only after they choose. A person's earlier edit is not consent. `disabled`, `empty` and `throttled` mean say nothing.

## Init mode

When `$ARGUMENTS` is `init`, read `../init.md` relative to this file. Scaffold with `idiom init --yes`, mine evidence, capture liked/disliked references, and hand `PRODUCT.md` and `DESIGN.md` back. Never overwrite either without approval. Setup is done when `idiom init --validate` prints `ready` (exit 0).
