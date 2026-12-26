# Compare a build against its intended design

Attach the intended screen to an authored flow state, then run `idiom check <flow>`.
Idiom compares what renders and saves Design / App capture evidence. HTML, live
sites and Figma frames support measured element comparison; images produce
changed-region evidence. Comparison does not edit either side.

## Choose a source

| Source | Declaration or attachment |
| --- | --- |
| HTML export | `idiom design add checkout ./designs/checkout.html` (a directory also works) |
| Public prototype or Claude share | `idiom design add checkout "https://example.com/prototype"` |
| Figma frame | `idiom design add checkout "https://www.figma.com/design/AbC123/Checkout?node-id=12-34"` |
| Image | `idiom design add checkout ./designs/checkout.png` |
| Live site | Put `"design": { "site": "https://example.com/checkout" }` in the state |

### HTML and Claude Design

A local `.html`/`.htm` file is served with assets from its containing folder.
An export directory uses `index.html`, or its sole top-level HTML file. Ambiguous
entries fail with a candidate list. Export a standalone page: Idiom does not
build the reference or install its dependencies, and assets outside the entry
folder are unavailable.

An absolute HTTP(S) HTML prototype URL must load without credentials. Claude
Design/artifact shares use one accessible rendered preview: a visible iframe
(including `srcdoc`) or explicit `rel="preview"` link. The editor/share shell is
never the target. Missing, ambiguous, restricted or expired previews fail with
an export-HTML remedy; not every share wrapper exposes a usable preview.

The same export or share can seed the design system:
[`idiom system --learn <source>`](commands.md#learn-tokens-from-a-claude-design-or-artifact-export)
proposes its custom properties as tokens.
Public previews need no Claude account integration.

### Figma frames and authentication

Copy a link to the selected frame, including `node-id`. Idiom accepts HTTPS
`figma.com`/`www.figma.com` URLs with `/design/`, `/file/` or `/proto/`, including
`/<file>/branch/<key>/...` and optional `version-id=<version>`.

For the first fetch, set `FIGMA_TOKEN` in the environment running Idiom. Create a
personal access token in Figma's account Settings → Security → Personal access
tokens with `file_content:read`. Idiom sends it as `X-Figma-Token`; it is not saved
in the cache or provenance. See Figma's [token instructions](https://developers.figma.com/docs/rest-api/personal-access-tokens/).
The token's account must have access to the file. Optional `file_variables:read`
resolves variable names where available and requires Enterprise; lacking variables
does not prevent the frame comparison. See Figma's [scopes and permissions](https://developers.figma.com/docs/rest-api/scopes/).
A connected Figma MCP server can provide intent/context to an agent, but does not
replace Idiom's REST token.

The first fetch pins the node tree, 2× PNG render, available variables and metadata
under `.idiom/designs/figma/<file>/<node>/<version>/`; `current.json` selects the
cached version. Commit `.idiom/designs/` so later captures and CI can reuse it
offline without a token. `capture`, `review`, `check` and `verify` accept
`--refresh-design` to refetch. Verify refreshes before its first recapture only;
`fix` keeps the pinned cache. Quick has no refresh flag.

Without an explicit `viewport`, a Figma frame applies at the project viewport
closest to its width (first declared on ties). An explicit viewport name wins.
It defaults to `project.capture.colorScheme`; declare `colorScheme` to override.
Tuples outside that viewport/scheme do not compare this frame. Geometry retains
frame coordinates; the frame does not scale to fit like an image. Layer bounds,
auto-layout spacing, corners, solid strokes/fills, typography and variable names
are normalized for measurement; the PNG supplies visual evidence.

### Images

Use local PNG, JPEG (`.jpg`/`.jpeg`) or WebP files. Download remote images first;
GIF, SVG and remote image URLs are unsupported. Leading bytes must agree with
the extension. Images must have readable dimensions no greater than 8000px on
either axis and a base64-encoded size no greater than 10 MiB.

The browser scales an image to the app viewport width with its aspect ratio
preserved, then both captures are reduced to one pixel per CSS px. Vertical
alignment searches beyond their height difference by ±240 CSS px. A 2× export
therefore compares like a 1× export. Changed regions use a deterministic 4 CSS px
cell grid and perceptual color difference, discard faint/resampling noise and
very small groups, merge overlaps and keep up to 20 regions, largest first.
Each region is a **minor** finding with paired crops and the app elements it
covers. Rows lacking a counterpart are disclosed as uncompared bands.

These regions are evidence for judgment, without a pixel-perfect guarantee.
They have no reference DOM matching and no property-level reference choices.
`checks.designDrift` numeric tolerances do not configure the region algorithm.
When model critique is configured, it can separately critique the aligned design
image and regions; `check` needs no model for deterministic region findings.

### Live sites and application auth

A flow's `{ "site": "https://example.com/checkout" }` uses the URL literally,
without joining it to the app origin/path. It must be absolute HTTP(S), without
embedded credentials. The reference uses the app tuple's viewport and color
scheme, and the state's `settleMs` (falling back to project capture settings).
HTML/image references otherwise apply across captured viewports and schemes
unless explicitly limited.

Browser references load in fresh contexts. They do not replay the application's
login/setup steps or inherit a signed-in desktop session. Configure authenticated
**app** states through their own flow setup and steps. References must be
accessible independently: non-2xx/non-HTML responses, sign-in/access walls and
empty/error previews fail with a remedy to use an accessible page or export.

## Declare and attach references

The `design` field accepts a bare source string, an object with `source` or
`site`, or a nonempty array. Objects may set `name`, `viewport` and `colorScheme`,
and [`query`, `hash` and `steps`](#compare-one-board-file-in-several-views) to pick
the board's view.
For example, this is a state-field fragment, not a complete flow:

```json
"design": [
  { "source": "designs/checkout.html", "name": "prototype", "viewport": "desktop", "colorScheme": "light" },
  { "site": "https://example.com/checkout", "name": "production" }
]
```

Names are lowercase slugs. Defaults are `figma`, `site` and otherwise `design`,
de-duplicated with `-2`, `-3`; explicit names must be unique. Without `--name`,
`idiom design add <state> <source>` replaces the entire declaration. With
`--name`, it adds or replaces that explicitly named entry, preserving others.
`--viewport <name>` limits the attachment to a project viewport. Set scheme in
the flow JSON. Use `--flow <id>` when state IDs repeat across flows.

Attachment changes only an authored state's `design` field in its original
manifest. Generated pages/routes/combinations need an explicit authored state.
Repeating an assignment is a no-op. Local command paths resolve from the invocation
directory and are stored project-relative when possible; paths authored directly
in flows resolve from the project root. A state reached `from` another state keeps
its own design rather than inheriting its ancestor's screen; toggle expansions
retain the base state's design.

### Compare one board file in several views

One HTML board often draws several views, chosen by its URL or by a click. Give
each state's reference the `query`, `hash` or `steps` that show the view that
state should match. Several states may use the same file. This is a fragment of a
flow's states:

```json
[
  { "id": "typing", "design": { "source": "designs/create.html", "query": "start=typing" } },
  {
    "id": "templates",
    "design": {
      "source": "designs/create.html",
      "query": "start=ai",
      "steps": [
        { "action": "click", "selector": ".tab-templates" },
        { "action": "waitFor", "selector": ".template-grid" }
      ]
    }
  }
]
```

The same from the command line, with the steps as a JSON array in a file:

```sh
idiom design add typing designs/create.html --query "start=typing"
idiom design add templates designs/create.html --query "start=ai" --steps templates-steps.json
```

| Field | Applies to | What it does |
| --- | --- | --- |
| `query`, `hash` | Local HTML files and directories | Opens the board at `/<file>?<query>#<hash>`, so its scripts read them from `location.search` and `location.hash`. Write them URL-encoded, without the leading `?` or `#`. For a prototype URL or live site, put them in the URL. |
| `steps` | Local HTML, prototype URLs and live sites | Runs the same [web steps](configuration.md#steps) flow states use after the page loads and before it is compared. A step cannot hold a drag. |

Images and Figma frames take none of the three; the flow is rejected with the
field named. Steps start from a freshly loaded page: they do not replay the
state's own setup, steps or login. If a step follows a link, the page it lands on
is the one compared. `idiom validate` checks the steps' form; whether a selector
matches is known at capture.

### See which states were compared

Every `idiom check` says how many of the states it checked were compared with a
design, even when it finds nothing:

```text
design: 2 states, 1 compared with a design; without one: create. Add one: idiom design add <state> <board>
```

Up to five states without a design are named, then `+k more`. The `Add one` hint
appears when the flow has a design on some state. A state whose design was
declared but not compared is listed under `not compared` with the reason. The
line never changes the exit code. The report header repeats it, and `--json`
carries every state as `run.design` (see [commands](commands.md#which-states-were-compared-with-a-design)).

### When a design reference does not render

A board that cannot load its script shows an unrendered template, and comparing
the app with that is meaningless. Idiom reads what the browser reported while it
captured the reference. The reference counts as not rendered when:

- a script or stylesheet request failed (any response that is not 2xx, or a
  network failure),
- an uncaught error was thrown, or
- one of the reference's own [`steps`](#compare-one-board-file-in-several-views)
  failed, so the board never reached the intended view.

`design-drift` then reports one **major** finding for that reference and compares
nothing with it:

```text
The design reference did not render: script 404 ./support.js. The app was not compared with it.
```

A failed step names the step and the reason, and the steps after it do not run:

```text
The design reference did not render: step 2 (click .tab-templates) failed: locator.click: Timeout 10000ms exceeded. The app was not compared with it.
```

An export that lacks a file its page loads, such as `./support.js`, is the usual
cause: export or copy the file next to the board and check again. Other
references on the state are still compared. Failed images, fonts and data
requests, and plain `console.error` messages, do not count.

When a board renders correctly despite an error, list part of the error's text or
of the failed URL:

```json
{ "checks": { "designDrift": { "allowConsole": ["analytics.js", "ResizeObserver loop"] } } }
```

The setting applies when a run is judged, so `idiom check <flow> --latest` picks
it up without a new capture. Adding an entry is reported as loosened configuration.
A failed step is never exempted: fix its selector or the board.

To see a board and the controls it draws without checking the app, run
[`idiom design show <state>`](commands.md#show-the-design-for-a-state).

## Check design-system components

Some design tools name the component behind each control in the HTML they export:

```html
<x-import component-from-global-scope="Kit.Button" variant="neutral" size="icon-sm" aria-label="Add a reference file"></x-import>
```

Rendering removes that tag, so Idiom reads these **component markers** from the
board's source and follows each one to the element it renders. Reports then list
what the board uses, such as `Board components: Button neutral icon-sm ×2, Card`.
Tell Idiom how your app marks the same components, and `design-drift` reports a
matched control that is something else. In `.idiom/project.json`:

```json
{
  "design": {
    "appComponents": {
      "Button": { "attribute": "data-slot=button", "variant": "data-variant", "size": "data-size" },
      "Badge": { "classPrefix": "badge-" },
      "Kit.Card": { "selector": "section.card" }
    }
  }
}
```

- **The key** is the component's name, the part after the last dot in the marker
  (`Button` for `Kit.Button`). Use the full `Kit.Button` when two kits share a
  name; it wins over the short one. Capitals don't count.
- **The mark** is exactly one of `attribute` (`data-slot=button`, or
  `data-button` for presence alone), `classPrefix` (any class starting with it) or
  `selector` (any CSS selector). It can sit on the matched element, on any element
  around it, or on the only child of a wrapper.
- **`variant` and `size`** are optional: the app attributes that hold them. Leave
  one out when the app doesn't expose it, and it is not compared.

The app's marks are read at capture, so capture again after changing the mapping.

A different component is a major `component` finding: `board: Button neutral
icon-sm; build: no Button`. The right component with another variant or size is
minor: `board: Button neutral icon-sm; build: Button primary icon-sm`. A component
the app doesn't render at all is reported as missing content, as before. Without
an `appComponents` entry nothing is reported against the app; `idiom check` names
the components and the key to set:

```text
design: 1 state, 1 compared with a design; board components not compared: create (Button neutral icon-sm ×2, Card). Map them: design.appComponents
```

When your boards mark components another way, set `design.componentMarkers`. Each
field replaces its default:

```json
{
  "design": {
    "componentMarkers": {
      "attributes": ["component-from-global-scope", "data-component"],
      "tags": ["ds-*"],
      "variant": "variant",
      "size": "size"
    }
  }
}
```

`attributes` (default `["component-from-global-scope"]`) are attributes whose value
is the component's name. `tags` (default none) are tag patterns where one `*` is
the name: `ds-*` reads `<ds-button>` as `button`. `variant` and `size` are the
source attributes to keep. Empty `attributes` and `tags` lists turn markers off.

Idiom ties a marker to an element when the board keeps the tag, copies its
attributes, or replaces it with one other element, looking inside wrappers that
draw nothing. When a script removes the marker and draws the control in a separate
step, Idiom doesn't guess. The report then says `Design note: component marker
Button neutral icon-sm (line 42) was not found on a rendered element`, and that
component is not compared. A board with
[several views](#compare-one-board-file-in-several-views) can show this note for controls
its script left out of the view. Markers are read from local HTML boards only, and
not from markup inside a `<script>`.

## Understand matches and measurements

Element matching tries strong `data-node-id` and `data-idiom-name` keys first,
then accessible role/name and text, first exactly and then ignoring capitals (HTML
designs). Matched content can anchor containers;
container/position fallback handles limited wrapper changes. By position, a primary
action pairs with the other side's primary action when both have one left, so
controls added before a renamed button don't take its place. A disabled one still
counts. Ambiguous repeated
candidates are not arbitrarily paired. Give corresponding HTML elements the same
unique `data-idiom-name` to make intent explicit.

Two controls with the same accessible name or text pair even when their roles
differ (a design `role="radio"` and an app `<button>`), so the difference is
reported as a component variant rather than as missing and extra content. Under
a matched parent, the only unmatched image or svg left on each side pairs
wherever it sits, so a logo that swapped places still pairs. Other items with no
name, text, role or id pair by position in their row: when two of them swap, what
is reported is each slot's own difference (its color or size), not an order
difference. Give them the same `data-idiom-name` on both sides to have a swap
reported as one.

A flat board often draws a button as a plain box. A design `div` or `span` with
no role pairs with the app control of the same accessible name or text when
neither has another match. The pair is compared for order, size, color, text and
any state attribute the design carries, but not for role, because the board
states none. Text that matches no control is still reported as design-only text. Other
elements (`p`, list items) and form fields, which are named by their label, do
not pair this way.

A box whose text sits in one label inside it (`<div><span>Save</span></div>`)
is one control, and so is an app button with a nested label: the label is not
reported separately. A box with several labels (`Save` and `⌘S`) pairs by all
its words together. A box around a paragraph or heading is not a control. A box
pairs only with a control inside its matched parent; when the control sits in a
different matched group within that parent, it must be the only candidate. Of two
boxes with the same name, the one in the control's position pairs.

For Figma, meaningful layer names match `data-idiom-name` or accessible names;
automatic names such as `Frame 12` are ignored. An app `data-node-id="12:34"`
pins to that Figma node. App-specific non-Figma node IDs do not block a Figma match.
If a difference looks implausible, inspect the reported match method, selectors,
values and paired crops before changing the app. Add stronger names or correct a
misleading layer name and capture again.

Measurements include width/height, position relative to matched parents, actual
edge gaps between adjacent matched siblings, corner radii, border widths/styles,
font size/line height/weight/family, colors and owned text. Translating a subtree
does not produce a position finding for every descendant.

Matched siblings are also compared as a group:

- **Order.** When siblings form one clean row or column on both sides and their
  sequence differs, one `order` finding names the region and both sequences
  (`header: design Logo, Exit, Bookings; app Exit, Logo, Bookings`) in place of
  position and gap drift along that axis for the moved items. Groups that wrap,
  overlap or form a row on one side and a column on the other are not judged for
  order; their position drift is reported as before.
- **Component variant.** For a group of controls, one `variant` finding names
  what makes it a different component: the container's role (`radiogroup`
  against none), the items' role (`radio` against `button`), the selection-state
  attribute (`aria-checked`, `aria-selected`, `aria-pressed`, or `aria-current`
  used anywhere in the group), and a track, a container with its own fill or
  border around the items on one side only. A role is compared only where the
  design declares one. Which item is selected or current is state, not a variant.
  A track's fill, border and corners and a track wrapper's missing or extra
  finding are folded into the variant. A lone control of another kind (a design
  link built as a button) is its own `variant` finding.
- **Design-system component.** Where the board names a component and
  `design.appComponents` maps it, one `component` finding says what the build has
  instead ([how](#check-design-system-components)).
- **Selected item.** The selected item's fill and text color are compared. When
  a different item is selected on each side, the two selected items are compared
  as `selected.backgroundColor` and `selected.color` instead of each item's own
  fill.

Against an HTML design, words are reported the way a reviewer reads a screen:

- **Labels.** When a matched pair's names differ only in capitals, one
  `label-case` finding names both (`design "Create new page"; app "Create New
  Page"`). When the wording differs, it is one `label-text` finding. The name is
  what the page shows: a button's or heading's text, a field's label, or its
  placeholder when it has no label. Capitals made by `text-transform` count, and
  a fuller `aria-label` over the same visible words is not a difference.
- **Text inventory.** Per region (a landmark such as `main` or `form`, or the
  outermost bordered or filled card inside it), one `text-inventory` finding
  lists the text and control names the design shows and the app doesn't, and the
  reverse. It replaces the separate missing and extra findings for that text.

**Control facts.** For each matched control, one `control-facts` finding per fact
says where the app departs from the board:

```text
control-facts: button "Align left": icon size: board "14×14"; app "16×16". Match: role-name.
```

- **Icon.** Compared when the control draws exactly one `svg` or `img`. Its
  rendered width and height may differ by 1px. Its name comes from `data-icon` on
  the control or the graphic, else the graphic's label, title or alt text, and is
  compared only when both sides have one. Native fields draw their own marks, so
  their icons are not compared.
- **Tooltip.** The words in `title`, else `aria-description`, else the elements
  `aria-describedby` names. A tooltip the app adds only on hover, with none of
  these in the page, reads as `none`.
- **Accessible name.** Reported here only when no label finding covers the
  change, for example two `aria-label`s over the same visible word. Capitals are
  ignored.

A fact the board doesn't state is not compared; one the app lacks reads `none`.
An icon the comparison also matches or misses as an element of its own keeps its
size or missing finding. Captures made before these facts were recorded are not
compared until you recapture.

Content an inventory can't name, such as an image or an unnamed field, is still
reported as missing or extra, and an unmatched subtree can summarize its
descendants. Figma layers have no roles, so a Figma design keeps `text`, missing
and extra findings per layer.

Reports show full Design / App capture views even when clean. Findings include
both values, match evidence, a proposed fix and paired design/app crops in the
Markdown, HTML and JSON evidence.

## Set tolerances and severity

The following **designDrift settings** go under `checks.designDrift` in
`.idiom/project.json` (not in the flow):

```json
{
  "tolerance": { "ratio": 0.15, "px": 1, "mode": "tighter" },
  "gap": { "px": 2 },
  "fontWeight": 100,
  "color": 2,
  "allowConsole": ["analytics.js"]
}
```

The default common tolerance is ratio 0.15, px 1, `tighter`.
`tighter` allows `min(abs(design) * ratio, px)`; `looser` allows the maximum.
Per-property `size`, `position`, `gap`, `radius`, `borderWidth`, `fontSize` and
`lineHeight` overrides inherit omitted fields from the common policy. Position
uses the reference child's width/height as its basis. Measurements use CSS px.
A difference must be **strictly greater** than its allowance: radius 8 → 9 passes,
while 8 → 9.01 reports under defaults. Zero is a real reference value and has
zero allowance in tighter mode.

`fontWeight` is an absolute weight-unit threshold (default 0); `color` is the
maximum per-channel RGBA delta on a 0–255 scale, including alpha (default 0).
Font families ignore case/quoting; Figma compares its family with the first app
family. Text ignores whitespace runs. Text, families and border styles compare
discretely; `normal` line height and unknown colors stay literal. `allowConsole`
(default `[]`) exempts board errors from
[not rendered](#when-a-design-reference-does-not-render).

Measured drift, copy, control facts, extras and image regions are normally minor. A different
order, component variant or design-system component is major (the right component
in another variant or size is minor), and so are a reworded heading or primary
action and a text inventory whose design-only text includes a heading, label or
control name. Body text that is only missing is minor in an inventory. A declared
scale step can make numeric drift major: a marked card with
`checks.scales.radius.card: [4, 8, 12, 16]` changing 8 → 12 is major, but 8 → 11
is minor. No scale is inferred from a screenshot. Missing controls, headings,
main content and its illustrations are major, and so is a reference that did not
render. `enabled: false` skips design
comparison and prevents verification of existing design findings. See the full
[settings contract](configuration.md#design-comparison) and [design-drift rule](rules.md#design-drift).

## Resolve conflicting intent and verify repairs

When element references disagree about one matched element/property, Idiom emits
`idiom:design-decision`, showing each reference's value and what the app matches.
It is a question for a person, rather than a defect against either reference.
Use the actual finding ID from the report:

```sh
idiom decide --finding <id> --choose <name> --reason "This is the approved reference for this property."
```

The recorded choice applies to that element/property in its flow/state/scheme
scope; it does not make one reference win across the project. It is stored in
`.idiom/decisions.jsonl`; commit the log immediately. Later comparisons use the
chosen reference for that property. `--choose` is CLI-only, requires a design
decision, and cannot combine with `--accept`, `--reject` or `--group`.
For an intentional departure from an agreed design, record an ordinary finding
rejection with a human reason instead.

Capture once, then replay with
`idiom review <flow> --from <run-id> --deterministic-only` for offline review of
saved evidence without reopening the source. Verification needs continuous,
comparable reference evidence in the source run and both current captures;
missing/changed references cannot prove a repair. Image-region verification
requires the same source image bytes in all three. Keep Figma caches pinned and
references stable during repairs. See [commands](commands.md#intended-designs)
and the [MCP repair sequence](mcp.md#repair-sequence).

## Worked example: an 8px card rendered at 12px

Install Idiom as in the [README](../README.md); the browser installs itself on the first capture.
Use a disposable directory. Run `idiom init --yes` there; retain the generated
project configuration and PRODUCT.md/DESIGN.md. Configure the project with a
`desktop` viewport (1440×900), light color scheme and no `checks.scales` for this
example. Create `designs/` and `app/` directories. Set the project's
**server settings** below, keeping the rest of the generated project object.
Python 3 must be installed. Idiom starts and stops the static server on its allocated port;
leave that port free rather than starting the server yourself.

```json
{
  "build": "true",
  "start": "python3 -m http.server 3000 --bind 127.0.0.1 --directory app",
  "readyUrl": "http://127.0.0.1:3000/",
  "port": 3000,
  "env": {}
}
```

`true` is the no-op build command on macOS/Linux. Idiom substitutes the allocated
port for 3000 in the start command and ready URL. See [server configuration](configuration.md#project-file).

Save this as `designs/card.html`:

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Card example</title>
<style>
  body { margin: 32px; font: 16px/24px Arial, sans-serif; }
  article { width: 320px; padding: 24px; border: 1px solid #777; border-radius: 8px; }
</style>
<article data-idiom-name="checkout-card">Order summary</article>
</html>
```

Copy it to `app/index.html`, changing only `border-radius: 8px` to
`border-radius: 12px`. Both sides keep the same `data-idiom-name`.
Create `.idiom/flows/store.json` with this complete **worked flow**:

```json
{
  "id": "store",
  "title": "Store card",
  "intent": ["Render the approved order summary card"],
  "setup": [],
  "target": { "kind": "web" },
  "viewports": ["desktop"],
  "colorSchemes": ["light"],
  "states": [
    {
      "id": "checkout",
      "description": "Order summary card",
      "url": "/",
      "steps": [],
      "expect": { "status": 200 },
      "design": { "source": "designs/card.html", "name": "approved" }
    }
  ]
}
```

From the project root, validate and attach (the identical attachment is a no-op):

```sh
idiom validate store
idiom design add checkout ./designs/card.html --flow store --name approved
idiom check store --all --fail-on never
```

`--all` displays minor findings and bypasses baseline bootstrap/comparison.
`--fail-on never` permits findings while still failing operational errors. With
no configured scales, this 8 → 12 drift is minor and does not fail the default
major gate. Illustrative measurement, not a stable output/ID:

```text
[minor] idiom:design-drift
borderTopLeftRadius: design "8px"; app "12px" (allowance 1). Match: data-idiom-name.
```

Other corners can produce findings too. Follow the command's printed `report.md`
or `report.html` under `.idiom/reports/<run-id>/`. In `report.md`, each finding's
`Evidence:` paths resolve relative to that run directory and show paired
Design / App capture crops;
use its `findings.json` for exact IDs and measurements.

To exercise a decision, copy `designs/card.html` to `designs/card-round.html` and
change its radius to 16px. Add it beside the named original reference:

```sh
idiom design add checkout ./designs/card-round.html --flow store --name round
idiom check store --all --fail-on never
```

Find an `idiom:design-decision` for the card's radius in this report.
Ask the person responsible which reference is intended, then use that decision's
actual ID in place of `<id>` (repeat for other properties/corners as needed):

```sh
idiom decide --finding <id> --choose approved --reason "The approved order-summary card uses 8px corners."
idiom check store --all --fail-on never
```

Choosing `approved` returns that property to ordinary 8px-versus-12px drift.
Change the app to 8px and recapture to check the repair.

For a separate one-page image comparison, start the app yourself (for this static
example, `python3 -m http.server 3000 --directory app`). Run quick outside any
configured project:

```sh
cd /path/to/uninitialized-directory
idiom quick http://127.0.0.1:3000/ --design /absolute/path/to/checkout.png
```

Quick accepts exactly one page with `--design`. A Figma URL stays Figma, a
recognized Claude share stays an HTML design, and other HTTP(S) URLs become live
sites. MCP `idiom_quick` has no design argument; use configured flow declarations
with `idiom_check`, `idiom_fix_plan` and `idiom_verify`. See [MCP setup](mcp.md).
