---
title: Steer a design inside your system
description: Make a flow bolder, quieter, denser, airier or more polished with one word. Every change is a step on your own scales, and verify proves it stayed there.
---

# Steer a design inside your system

Sometimes the feedback is a direction, not a defect: make it bolder, quieter, denser, airier, more polished. Those words are quick to say and easy to overdo. A "bolder" pass can bring in sizes, weights and colours your product never had.

`idiom steer` takes the direction and keeps it inside your system:

```sh
idiom steer bolder
idiom steer airier /pricing
idiom steer denser .card
```

## What each verb moves

| Verb | Moves | Stops |
| --- | --- | --- |
| `bolder` | Heading size, heading weight and heading text colour, one step up | At the top of each scale |
| `quieter` | The same, one step down | Headings stay larger than body text, no lighter than body weight, and at 4.5:1 contrast or more |
| `airier` | Padding, margins and gaps, one step up | At the top of the spacing scale |
| `denser` | Padding, margins and gaps, one step down | At the smallest step above zero |
| `polish` | Values off your declared scales snap to the nearest step | Only where a scale is declared |

Steps come from what your project declares: the spacing scale in `.idiom/project.json` and your design tokens for type, weight and colour. Where nothing is declared, steer can only step between the values the flow already uses, so it often has nowhere to go; it says which scale to declare (for spacing, `checks.scales.spacing`). A heading never catches up with the one above it, and text colour moves only along your greys, never to an accent.

## When there is nowhere left to go

If a verb would need a value your system does not have, steer says `No further step in your system`, names the reason and writes no plan. Going further is a decision about the system itself, so it is yours to make, not the agent's.

## Apply, then prove it

Steer writes a plan listing every `from → to` change, with example selectors and states. Your coding agent applies it, then runs the command the plan ends with:

```sh
idiom verify <flow> --spec .idiom/reports/steer-airier-<time>/plan.md
```

Verify recaptures the whole flow and passes only when:

- the change went the right way (for example, average spacing rose for `airier`);
- no size, weight, spacing or colour appeared that your system does not have;
- nothing else regressed.

Values that follow a heading in proportion, such as an `em`-sized child, count as part of the change, not as new values.

In an agent, the same loop is `idiom_steer` followed by `idiom_verify` with the arguments it returns. See [commands](/docs/commands#steer) for every rule.
