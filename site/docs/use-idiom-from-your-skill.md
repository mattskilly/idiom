---
title: Use Idiom from your skill
description: Let a skill or agent that generates UI prove its own output with one command and act on a versioned design verdict.
---

# Use Idiom from your skill

A skill that makes UI look good still has to show that the result holds up across states, viewports, colour schemes and the project's own design system. Idiom is the check it can call. To prove your skill's output, run `npx @mattskilly/idiom check --changed --json` and act on `designVerdict.findings`.

That command reviews the states the current change touches in a project Idiom is set up in. For a page in a project with no Idiom setup, judge the URL directly:

```sh
npx @mattskilly/idiom quick http://localhost:3000/ --json
```

Both print the same `designVerdict` object. Neither needs a model or an account.

## Act on the verdict

`designVerdict.status` is one of four values. Handle each one:

- `pass`: nothing blocks. The skill is done.
- `fail`: `blocking` findings are at or above the threshold in `failOn`. Repair each finding with `blocking: true`, then run the same command again.
- `unjudged`: something stopped the design being judged, such as a capture that timed out, a missing baseline or a design decision that needs a person. Read `reason` and tell the user; do not report success.
- `not-covered`: the change touches UI that no configured state renders, so nothing was seen. `notCoveredFiles` names the files. Add a state that shows them, or say that the change was not checked.

Treat a status you do not recognise as `unjudged`.

Each finding names the rule, where it was seen, the element, what was measured, the conditions that hold once it is fixed, and absolute paths to its evidence:

```json
{
  "version": 1,
  "status": "fail",
  "failOn": "major",
  "blocking": 1,
  "findings": [
    {
      "id": "finding-3",
      "rule": "target-size",
      "severity": "major",
      "blocking": true,
      "where": "home/mobile/light",
      "element": "nav > a.menu",
      "measurement": "Tap target is 28×28 CSS px; the minimum is 44×44.",
      "fixedWhen": ["nav > a.menu measures at least 44×44 CSS px"],
      "evidence": ["/work/app/idiom-quick-reports/2026-11-30/crops/finding-3.png"]
    }
  ]
}
```

Rule ids are the ones in the [rule reference](/docs/rules). The object is versioned on its own: fields are only added within a version, and anything that would break a caller moves the version. The full promise is in [Stability](/docs/stability#json-output).

## From an MCP client

Agents that talk to Idiom's MCP server call `idiom_verdict` instead. Pass `{ "url": "http://localhost:3000/" }` for a page with no setup, or `{ "changed": true }` in a configured project; `failOn` sets the threshold there. It returns the same verdict object. The [MCP reference](/docs/mcp) covers setup.

## Your design file counts

When the project has a `DESIGN.md` in the shared design-file layout, with colours, type sizes, radii, spacing and components in YAML front matter, Idiom reads its tokens. `quick` judges colours and sizes against them and its report names the file: `Design tokens: 12 learned from DESIGN.md`. In a configured project, `idiom system --learn` proposes the same tokens for you to confirm. Values it cannot read are listed, never guessed.

Start from [Getting started](/docs/getting-started) to set up a project for `check --changed`.
