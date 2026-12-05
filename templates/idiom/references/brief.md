# Idiom: brief

Read before writing a ticket, spec or code that adds or changes visible UI.

## Before you spec UI

Before writing a ticket, spec or code that adds or changes visible UI, or when `$ARGUMENTS` is `brief <request>`, never write the ticket first:

Build every block's empty, zero, loading and error states; every row/item's hover, selected, focus and disabled states. Empty and zero are distinct; loading does not replace error. Declare important cases as named flow states so Idiom captures them, including opened drawers, dialogs and menus. With `editor` also declared as a base state, an opened state is:
`{"id":"editor+menu","description":"Page menu open","from":"editor","steps":[{"action":"click","selector":"[data-testid=open-menu]"}],"expect":{"selectorPresent":["[data-testid=page-menu]"]}}`

1. Call `idiom_brief_triage` with the request verbatim (CLI: `idiom brief triage "<request>" --json`). `no design decision`: proceed as usual.
2. `design decision`: call `idiom_brief_plan` with the triage id (CLI: `idiom brief plan <id>`) and follow it within its budget. Cite every claim, label it hands-on or read, and write "nothing found" rather than guess.
3. Call `idiom_brief_record` (CLI: `idiom brief record --json`) with the filled shape; fix every `path: message` issue it returns.
4. If `ask.proceed.allowed`, proceed on the recommendation and tell the human what you chose. Otherwise ask with AskUserQuestion using `ask.askUserQuestion` verbatim (`ask.text` where that tool is absent).
5. Call `idiom_brief_decide` (CLI: `idiom brief decide <slug> --option <id>`) with their choice, then use `.idiom/briefs/<slug>.md` as the ticket.
