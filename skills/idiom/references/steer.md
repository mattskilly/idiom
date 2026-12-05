# Idiom: steer

Read when a person asks for a direction rather than a fix: "make it bolder", "quieter", "more compact" or "denser", "give it room" or "airier", "tidy it up" or "more polished".

## Map the request

| Request | Verb |
| --- | --- |
| bolder, punchier, more emphasis, stronger headings | `bolder` |
| quieter, calmer, softer, less shouty | `quieter` |
| denser, tighter, more compact | `denser` |
| airier, more room, more breathing space | `airier` |
| polish, tidy, clean up, more consistent | `polish` |

Run `idiom steer <verb> [target]` (MCP: `idiom_steer`). The target is optional: a route such as `/pricing`, or one simple selector such as `.card`. Add `--flow <id>` (MCP: `flow`) when the project has more than one flow.

## Apply, then verify

1. Apply only the changes the plan lists, in application source. Change the token or shared style that sets a value where one exists. Never introduce a colour, size, weight or spacing value the plan does not list.
2. Verify with the exact command the plan prints (`idiom verify <flow> --spec <plan>`), or pass `idiom_steer`'s `next.arguments` to `idiom_verify`.
3. Report the verdict: the direction metrics, any off-system values and any new findings. A failed verify is reported, not loosened.

## No further step

When Idiom says "No further step in your system", tell the person which dimension is at the end of its scale and stop. Going further changes the system itself: that is their decision (`idiom decide`, or reading `idiom system`), never a value you invent.
