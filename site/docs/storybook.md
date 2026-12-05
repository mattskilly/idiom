---
title: Check every component story
description: Point Idiom at your Storybook and every story becomes a state it judges, captured component-sized, with page-level checks set aside and only the stories a change touches rechecked.
---

# Check every component story

If your design system lives in Storybook, every component already has its states written down: the default button, the long-label input, the empty and error cards. Idiom can judge those stories directly. You don't describe them again in a flow, and a broken variant no longer hides because no page happens to render it.

Storybook is optional. Projects without it work exactly as before.

## Add the flow

In a project with a `.storybook/` directory, run:

```sh
idiom init --flows
```

It writes `.idiom/flows/components.json`. If you have built Storybook (`storybook-static/` exists), the flow points at the build and Idiom serves it itself:

```json
{
  "id": "components",
  "title": "Components",
  "intent": ["Every component story meets the design system"],
  "setup": [],
  "target": { "kind": "storybook", "staticDir": "storybook-static" }
}
```

Otherwise it points at the address your `storybook` script serves, such as `"url": "http://localhost:6006"`, and Idiom uses that running Storybook. Rebuild or start Storybook before you check, so the stories Idiom reads are current.

## Choose the stories

Each story becomes one state, named by its story id. Docs pages are skipped. To check only some stories, add filters to the target:

```json
"target": {
  "kind": "storybook",
  "staticDir": "storybook-static",
  "include": ["Components/**"],
  "exclude": ["*--playground"],
  "tags": ["ui"]
}
```

`include` and `exclude` match the story id (`components-button--primary`) or its title (`Components/Button`). In a title, `*` stays within one level and `**` crosses levels. `tags` keeps stories with at least one of the listed tags.

## What gets checked

```sh
idiom check components
```

Each story is captured at your project's viewports, cropped to the rendered component rather than the whole page. Everything that applies to a component runs: contrast, control gap, token drift, your spacing and type scales, overflow, clipped text, target size and focus visibility, among others.

Checks about a whole page don't apply to an isolated component, so Idiom lists them as not applicable instead of reporting findings about a page that isn't there: the page outline and its single top heading, landmarks and the app shell, first-screen layout, and the page's main call to action.

## Recheck only what changed

```sh
idiom check --changed
```

Idiom reads which file each story comes from, and follows that story file's imports. Edit `src/Card.tsx` and only the stories whose story file imports it, directly or through other modules, are captured again. Edit a story file and its own stories are rechecked. The build gate uses the same mapping.

See [Storybook flows](/docs/configuration#storybook-flows) for every option.
