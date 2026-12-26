# Rule examples

Failing and passing cases for each check in the [rule reference](rules.md). These reduce the checks’ fixtures to relevant markup or captured evidence, with other inputs assumed valid. They illustrate a rule, rather than a complete runnable page. A passing example clears the illustrated condition; it does not certify a whole interface.

### `overflow-clip`

#### Fails

A fixed-width label hides readable text.

```html
<div style="width:80px;overflow:hidden;white-space:nowrap">Confirm your booking details</div>
```

#### Passes

The label can wrap inside its box.

```html
<div style="width:80px">Confirm your booking details</div>
```

### `responsive-break`

#### Fails

Two controls overlap at the narrowest captured width.

```text
390px viewport: Save and Cancel overlap by 12px; hit test confirms obstruction.
```

#### Passes

Both controls remain separately reachable.

```text
390px viewport: Save and Cancel have disjoint clickable rectangles.
```

### `contrast`

#### Fails

Body text has insufficient contrast on white.

```html
<p style="color:#aaa;background:#fff">Booking details</p>
```

#### Passes

Body text has sufficient contrast on white.

```html
<p style="color:#333;background:#fff">Booking details</p>
```

### `a11y-label`

#### Fails

An icon button has no accessible name.

```html
<button><svg aria-hidden="true"><path d="M0 0h10"/></svg></button>
```

#### Passes

The icon button announces its action.

```html
<button aria-label="Close"><svg aria-hidden="true"><path d="M0 0h10"/></svg></button>
```

### `target-size`

#### Fails

Closely spaced touch controls are too small.

```text
Viewport: 390px; pointer: coarse. Button targets: 20×20px; gap: 2px.
```

#### Passes

Touch controls meet the required square.

```text
Viewport: 390px; pointer: coarse. Button targets: 44×44px.
```

### `heading-structure`

#### Fails

A document has two visible primary headings.

```html
<h1>Bookings</h1><h1>Settings</h1>
```

#### Passes

The document uses a single primary heading.

```html
<h1>Bookings</h1><h2>Settings</h2>
```

### `token-drift`

#### Fails

A painted radius departs from the declared token.

```text
Declared radius: 8px. Visible card border-radius: 13px.
```

#### Passes

The card uses the declared radius.

```text
Declared radius: 8px. Visible card border-radius: 8px.
```

### `console-error`

#### Fails

Capture records an uncaught page error.

```text
pageerror: ReferenceError: booking is not defined
```

#### Passes

Capture records no console errors or uncaught errors.

```text
console.error calls: 0; uncaught page errors: 0; failed resources: 0.
```

### `automation-sniffing`

#### Fails

A page script hides content when it sees automation.

```js
// /app.js, line 3
if (navigator.webdriver) document.querySelector(".banner").style.display = "none";
```

#### Passes

The page renders the same for a person and for a capture.

```js
document.querySelector(".banner").hidden = !userDismissedBanner();
```

### `missing-state`

#### Fails

The declared confirmation state fails its expectation.

```text
State confirmed: expect.selectorPresent = ["#confirmation"]; matches: 0.
```

#### Passes

The declared confirmation state captures successfully.

```text
State confirmed: expect.selectorPresent = ["#confirmation"]; matches: 1.
```

### `spacing-rhythm`

#### Fails

One comparable control sits far from the prevailing clearance.

```text
Comparable placements: 16,16,16,16,16,16,16,16px clearance; outlier: 2px.
```

#### Passes

Comparable controls share the same clearance.

```text
Comparable placements: 16,16,16,16,16,16,16,16,16px clearance.
```

### `unexplained-control`

#### Fails

A disabled action gives no explanation.

```html
<button disabled>Continue</button>
```

#### Passes

A disabled action explains what is needed.

```html
<p id="reason">Choose a date to continue.</p><button disabled aria-describedby="reason">Continue</button>
```

### `text-centering`

#### Fails

A filled chip's label is visibly off centre.

```text
Chip vertical centre: 20px; single-line label centre: 26px; tolerance: 2px.
```

#### Passes

The label sits at the chip's centre.

```text
Chip vertical centre: 20px; single-line label centre: 20px; tolerance: 2px.
```

### `adjacent-gap`

#### Fails

A focused field's ring touches the Send button.

```text
Composer field focus ring → Send button: 0px clearance.
```

#### Passes

The focused field and action have room between them.

```text
Composer field focus ring → Send button: 8px clearance.
```

### `dead-affordance`

#### Fails

A placeholder link advertises an action without a destination.

```html
<a href="#">View terms</a>
```

#### Passes

The link opens the promised page.

```html
<a href="/terms">View terms</a>
```

### `dead-control`

#### Fails

An enabled button has no observable effect when clicked.

```text
Click Save: completed; no visible change, navigation, disclosure or action-owned request.
```

#### Passes

The button produces an observable result.

```text
Click Save: completed; visible status changes to Saved.
```

### `duplicate-entry`

#### Fails

Two adjacent toolbar triggers open identical menus.

```text
Toolbar gap: 8px. More menu: Rename, Delete. Options menu: Rename, Delete.
```

#### Passes

The toolbar has one entry point for those actions.

```text
Toolbar: one More trigger. Menu: Rename, Delete.
```

### `component-size`

#### Fails

A declared component renders above its target height.

```text
Declared .tile height: 56px ±1px; observed height: 100px.
```

#### Passes

The component meets its target height.

```text
Declared .tile height: 56px ±1px; observed height: 56px.
```

### `copy-lint`

#### Fails

A user-facing label repeats a word.

```html
<button>Save save changes</button>
```

#### Passes

The label uses the word once.

```html
<button>Save changes</button>
```

### `glyph-icon`

#### Fails

A control substitutes a text glyph for an icon.

```html
<button aria-label="Close">×</button>
```

#### Passes

The control uses the product's vector icon.

```html
<button aria-label="Close"><svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="m4 4 8 8m0-8-8 8"/></svg></button>
```

### `error-text`

#### Fails

The interface exposes an unformatted object failure.

```html
<div role="alert">[object Object]</div>
```

#### Passes

The interface gives a usable explanation.

```html
<div role="alert">We could not save your changes. Try again.</div>
```

### `native-control`

#### Fails

A visible file field paints browser-default chrome.

```html
<input type="file">
```

#### Passes

A styled label presents the hidden file input.

```html
<label class="upload-button">Upload image<input type="file" style="opacity:0;width:1px;height:1px"></label>
```

### `layout-invariants`

#### Fails

A measured edge breaks a declared alignment assertion.

```text
Declared: .footer right edge = .panel right edge ±1px. Measured difference: 24px.
```

#### Passes

The asserted edges align.

```text
Declared: .footer right edge = .panel right edge ±1px. Measured difference: 0px.
```

### `group-invariants`

#### Fails

An item belongs to a different owner than the declared list.

```text
List owner data-project-id: p1. Item data-project-id: p2.
```

#### Passes

Each item belongs to the list owner.

```text
List owner data-project-id: p1. All item data-project-id values: p1.
```

### `selected-state`

#### Fails

A single-select tab group marks two tabs selected.

```html
<div role="tablist"><button role="tab" aria-selected="true">One</button><button role="tab" aria-selected="true">Two</button></div>
```

#### Passes

The group marks one visibly distinct selected tab.

```html
<div role="tablist"><button role="tab" aria-selected="true" style="background:#ddd">One</button><button role="tab" aria-selected="false">Two</button></div>
```

### `dialog-shell`

#### Fails

An open dialog lacks a visible close control.

```text
Open dialog: one heading, primary action in view, no visible close control.
```

#### Passes

The dialog provides a visible close control.

```text
Open dialog: one heading, visible Close button, primary action in view.
```

### `disguised-control`

#### Fails

A read-only field looks editable and gives no reason.

```text
Input: readonly; editable-looking border and fill; description: none.
```

#### Passes

The field explains its read-only state.

```text
Input: readonly; description: Managed by your administrator.
```

### `fresh-state`

#### Fails

A freshly created state offers Undo before any edits.

```text
State fresh: true. Undo button: visible, enabled.
```

#### Passes

Undo is unavailable until there is history.

```text
State fresh: true. Undo button: visible, disabled.
```

### `mirrored-control`

#### Fails

Declared mirrored controls differ in size.

```text
Declared panel pair: left collapse 24×24px; right collapse 32×32px.
```

#### Passes

The pair uses matching dimensions and edge offsets.

```text
Declared panel pair: both collapse controls 24×24px, each 8px from its panel edge.
```

### `motion`

#### Fails

A drawer opens instantly without a transition.

```text
Click Open drawer: panel inserted and painted; animation: none; transition: none.
```

#### Passes

The drawer's opening records a permitted transition.

```text
Click Open drawer: panel transforms over 150ms; allowed durations: [150ms]; reduced-motion disables it.
```

### `element-overlap`

#### Fails

Same-layer text and a control intersect.

```text
Label and Save button overlap by 20×12px; both painted in the same layer.
```

#### Passes

The label and button occupy separate boxes.

```text
Label and Save button: no intersecting painted area.
```

### `clipped-text`

#### Fails

A menu item loses the end of its text without an ellipsis.

```text
Menu item: Archive booking; rendered tail clipped by 30px; text-overflow: clip.
```

#### Passes

The menu item displays its full label.

```text
Menu item: Archive booking; rendered text fits; overflow: 0px.
```

### `field-group`

#### Fails

A label touches its field.

```text
Label text bottom: 40px. Field top: 40px. Inner gap: 0px.
```

#### Passes

The stack keeps space between the label and field.

```text
Label text bottom: 40px. Field top: 48px. Inner gap: 8px.
```

### `scale-conformance`

#### Fails

A control height is outside the authored scale.

```text
Declared control heights: [32,40]px. Observed control height: 57px.
```

#### Passes

The control uses a declared height.

```text
Declared control heights: [32,40]px. Observed control height: 40px.
```

### `control-anatomy`

#### Fails

A select chevron sits below its label centre.

```text
Select label centre y: 20px. Chevron centre y: 25px. Tolerance: 1px.
```

#### Passes

The select's chevron and label share a centre.

```text
Select label centre y: 20px. Chevron centre y: 20px.
```

### `luminance-parity`

#### Fails

A primary action's label is unreadable in dark mode.

```text
Primary action label contrast: light 7:1; dark 2:1; minimum 4.5:1.
```

#### Passes

The primary action meets contrast in both schemes.

```text
Primary action label contrast: light 7:1; dark 7:1.
```

### `frame`

#### Fails

The declared frame has no separation from its surround.

```text
Declared primary frame: same fill as canvas; no border; no shadow on any edge.
```

#### Passes

The declared frame has a visible boundary.

```text
Declared primary frame: contrasting fill with a visible 1px border on all edges.
```

### `primary-region`

#### Fails

The primary region falls below its declared width share.

```text
Declared minimum share: 0.6. Viewport: 1000px. Region width: 400px.
```

#### Passes

The primary region meets its minimum share.

```text
Declared minimum share: 0.6. Viewport: 1000px. Region width: 700px.
```

### `alarm-at-rest`

#### Fails

A warning icon appears in an otherwise healthy resting state.

```text
Resting state: no error or warning text. Icon: alert-triangle, painted red.
```

#### Passes

The resting state uses a neutral status icon.

```text
Resting state: no error or warning text. Icon: circle-check, neutral foreground.
```

### `cross-surface-naming`

#### Fails

One node has inconsistent labels in declared surfaces.

```text
Node n1: tree label Projects; breadcrumb label Workspaces.
```

#### Passes

The node keeps its name across surfaces.

```text
Node n1: tree label Projects; breadcrumb label Projects.
```

### `published-budget`

#### Fails

A published page exceeds its configured pixel budget.

```text
Published flow pixel budget: 0.01; measured drift ratio: 0.2.
```

#### Passes

The published page stays within its pixel budget.

```text
Published flow pixel budget: 0.01; measured drift ratio: 0.005; other budget checks clean.
```

### `empty-state`

#### Fails

An empty collection gives no explanation or next action.

```text
Declared collection: zero items; explanatory text: none; CTA: none.
```

#### Passes

The empty collection explains its state and offers an action.

```text
Declared collection: zero items; text: No bookings yet; CTA: Create booking.
```

### `progress-affordance`

#### Fails

A declared long-running action shows no pending feedback.

```text
longRunning step: export. Configured feedback window: 500ms. No spinner, status change or aria-busy in window.
```

#### Passes

The action acknowledges its pending work in time.

```text
longRunning step: export. Within 100ms: aria-busy=true and status Exporting.
```

### `page-content`

#### Fails

A public page retains placeholder copy.

```html
<main><h1>Booking</h1><p>Lorem ipsum dolor sit amet.</p><a class="button" href="/start">Start booking</a></main>
```

#### Passes

The page contains authored copy and an action.

```html
<main><h1>Book a time</h1><p>Choose an available time to reserve your visit.</p><a class="button" href="/start">Start booking</a></main>
```

### `band-edges`

#### Fails

One page band departs from the dominant gutter.

```text
Viewport 1200px: three band left edges at 48px; one at 90px; tolerance 4px.
```

#### Passes

Page bands share their gutter.

```text
Viewport 1200px: four band left edges at 48px; tolerance 4px.
```

### `word-break`

#### Fails

A heading splits a word across lines without a hyphen.

```text
Heading rendered lines: Book your appoint / ment; no hyphen at split.
```

#### Passes

The heading wraps at a word boundary.

```text
Heading rendered lines: Book your / appointment.
```

### `shell-visibility`

#### Fails

A declared shell extends beyond the viewport.

```text
Declared shell: height 1100px; viewport height 800px; document scrolls vertically.
```

#### Passes

The declared shell fits its viewport.

```text
Declared shell: height 800px; viewport height 800px; no document overflow.
```

### `compound-control`

#### Fails

A field displays its unit twice.

```text
Field value: 12 px. Adjacent field suffix: px.
```

#### Passes

The field separates the value and one unit adornment.

```text
Field value: 12. Adjacent field suffix: px; adornment inside border, clear of text.
```

### `sibling-chrome`

#### Fails

A named control is missing from one declared sibling state.

```text
Declared siblings A,B,C: chrome has Search in A and B; Search absent in C.
```

#### Passes

The common control is present in every sibling state.

```text
Declared siblings A,B,C: chrome has Search in A, B and C.
```

### `touch-reachability`

#### Fails

A touch user can reveal an action only by hovering.

```text
Touch viewport, hover:none. Delete: hidden at rest, revealed only by owner:hover.
```

#### Passes

The action is visible without hover on touch.

```text
Touch viewport, hover:none. Delete: visible and enabled at rest.
```

### `liveness`

#### Fails

A declared live timer stays unchanged between samples.

```text
Declared timer: sample at 0ms = 00:15; sample at 1500ms = 00:15.
```

#### Passes

The live timer advances between samples.

```text
Declared timer: sample at 0ms = 00:15; sample at 1500ms = 00:16.
```

### `media-fill`

#### Fails

Repeated gallery cards letterbox their thumbnails.

```text
Gallery: three repeated media cards; each frame has solid top and bottom bands.
```

#### Passes

The thumbnails fill their frames.

```text
Gallery: three repeated media cards; each frame has painted media to every edge.
```

### `visual-blank`

#### Fails

A large preview has no visible content.

```text
Visible canvas: 240×160px; dominant screenshot colour share: 100%; no semantic content.
```

#### Passes

The preview paints visible content.

```text
Visible canvas: 240×160px; varied painted content; no opaque cover; opacity: 1.
```

### `loading-stuck`

#### Fails

One spinner stays active through the entire loading window.

```text
Ready-relative window: 5000ms. Same spinner continuously visible from 0 to 5200ms.
```

#### Passes

The loading indicator ends before the window elapses.

```text
Ready-relative window: 5000ms. Spinner visible from 0 to 800ms, then replaced by content.
```

### `collection-actions`

#### Fails

A declared user-created collection has no item actions.

```text
Collection item: Project draft. Open: absent; rename: absent; delete: absent; no menu.
```

#### Passes

The item exposes the required actions.

```text
Collection item: Project draft. Open on item; item menu contains Rename and Delete.
```

### `font-loading`

#### Fails

A font used by visible text fails to load.

```text
Used family: Product Sans. FontFace status: error; visible text uses fallback.
```

#### Passes

The used font loads and paints the text.

```text
Used family: Product Sans. FontFace status: loaded; visible text uses Product Sans.
```

### `broken-link`

#### Fails

A visible local link returns a missing-page response.

```text
Visible link /terms: GET returned 404.
```

#### Passes

The destination responds successfully.

```text
Visible link /terms: GET returned 200.
```

### `focus-visible`

#### Fails

Keyboard focus changes none of the observed paint properties.

```text
Tab to Save: outline, border, shadow and background unchanged.
```

#### Passes

Keyboard focus adds a visible ring.

```text
Tab to Save: outline changes to 2px solid; focus ring visible.
```

### `line-length`

#### Fails

A multiline paragraph exceeds the configured line length.

```text
Maximum: 80 graphemes. Paragraph: 3 lines; longest rendered line: 120 graphemes.
```

#### Passes

The paragraph stays within the configured measure.

```text
Maximum: 80 graphemes. Paragraph: 4 lines; longest rendered line: 72 graphemes.
```

### `orphan-word`

#### Fails

A heading strands one short word on its last painted line.

```text
Heading lines: Choose a time for / you; last word: you; visible ink recorded.
```

#### Passes

The heading wraps into balanced word groups.

```text
Heading lines: Choose a time / for you.
```

### `image-distortion`

#### Fails

A raster image is stretched to a different aspect ratio.

```html
<img src="/photo.png" width="300" height="100" style="object-fit:fill" alt="Landscape"><!-- natural: 200×100 -->
```

#### Passes

The image preserves its natural proportions.

```html
<img src="/photo.png" width="200" height="100" alt="Landscape"><!-- natural: 200×100 -->
```

### `broken-image`

#### Fails

A visible image fails to load.

```text
img /photo.png: complete=true; naturalWidth=0; decode failed.
```

#### Passes

The image loads and decodes.

```text
img /photo.png: complete=true; naturalWidth=640; decode succeeded.
```

### `layout-shift`

#### Fails

Loading content causes excessive cumulative layout shift.

```text
Configured CLS maximum: 0.1. Measured load CLS: 0.25; late banner inserted above main.
```

#### Passes

The page reserves space before loading content.

```text
Configured CLS maximum: 0.1. Measured load CLS: 0.01; banner space reserved.
```

### `interaction-shift`

#### Fails

Late content displaces what the reader has started reading.

```text
800ms after click: banner inserted; unrelated visible paragraph moves down 80px; no animation.
```

#### Passes

Loading content keeps unrelated content stable.

```text
800ms after click: banner fills reserved region; unrelated visible paragraph moves 0px.
```

### `design-drift`

#### Fails

The app breaks the intended design's measured height.

```text
Matched design button height: 40px. App button height: 64px. Comparison tolerance: 1px.
```

#### Passes

The app matches the intended design.

```text
Matched design button height: 40px. App button height: 40px; all other compared properties match.
```

### `loading-state-missing`

#### Fails

A response-gated action gives no feedback while its request is held.

```text
Click Load: fetch held; no visible pending feedback; content appears only after response.
```

#### Passes

The held request has visible pending feedback.

```text
Click Load: fetch held; visible status Loading appears within the configured feedback window.
```

### `double-submit`

#### Fails

A pending write can be submitted twice.

```text
Click Save: POST pending; trigger enabled. Replay click: identical POST intercepted and aborted.
```

#### Passes

The pending write disables repeat submission.

```text
Click Save: POST pending; trigger disabled. Replay click: no duplicate request.
```

### `error-state-missing`

#### Fails

An injected failure silently returns the action to rest.

```text
Click Save; inject fetch failure; no changed error/status text, no retry, no usable result.
```

#### Passes

The failure shows an actionable error.

```text
Click Save; inject fetch failure; alert Could not save. Try again; Save usable.
```

### `retry-blocked`

#### Fails

An injected failure leaves the action unusable.

```text
Recovery window complete: Save still disabled and busy; no error explanation or usable retry.
```

#### Passes

The action recovers after failure.

```text
Recovery window complete: Save enabled; error shown; retry available.
```

### `nested-border`

#### Fails

Two tightly nested borders draw mismatched shapes.

```text
Outer border radius: 16px. Sole descendant inset: 2px; border radius: 0px; no paint between.
```

#### Passes

The borders use concentric corners.

```text
Outer border radius: 16px. Sole descendant inset: 2px; border radius: 14px.
```

### `parent-selection`

#### Fails

A button-like child selects an unrelated ancestor.

```text
Click child Open (painted as button): ancestor becomes selected; no related selection or focus moves to Open.
```

#### Passes

The control performs its advertised action.

```text
Click child Open: opens the named panel and moves focus to its related content.
```

### `selection-outline`

#### Fails

A separate selection frame paints across an open popover.

```text
Selected tile below menu; positioned outline above menu; ring crosses 12px inside menu edge.
```

#### Passes

The selection frame stays below the popover.

```text
Selected tile and its positioned outline below menu; no ring crosses menu interior.
```

### `disabled-highlight`

#### Fails

A disabled menu item adopts the enabled hover highlight.

```text
Disabled Delete: rest transparent, hover blue. Enabled Rename: rest transparent, hover same blue.
```

#### Passes

The disabled row stays visually inactive.

```text
Disabled Delete: rest and hover transparent. Enabled Rename: hover blue.
```

### `brief-mismatch`

#### Fails

A built tile breaks its decided brief's height assertion.

```text
Decided brief criterion: .tile height 56px ±1px. Captured .tile height: 100px.
```

#### Passes

The tile satisfies the decided brief.

```text
Decided brief criterion: .tile height 56px ±1px. Captured .tile height: 56px.
```

### `popover-dismissal`

#### Fails

An opened menu ignores Escape.

```text
Open Menu; press Escape; menu still visible.
```

#### Passes

Escape dismisses the opened menu.

```text
Open Menu; press Escape; menu hidden. Outside and iframe dismissal tests also pass.
```

### `focus-return`

#### Fails

Dismissal sends focus to the document body.

```text
Trigger opens Menu; focus in Menu; Escape closes Menu; activeElement=body.
```

#### Passes

Dismissal restores focus to the opener.

```text
Trigger opens Menu; focus in Menu; Escape closes Menu; activeElement=trigger.
```

### `spacing-target`

#### Fails

A measured gap falls outside an authored target.

```text
Authored vertical gap: 16px ±1px. Measured border-box gap: 4px.
```

#### Passes

The gap meets the inclusive target tolerance.

```text
Authored vertical gap: 16px ±1px. Measured border-box gap: 16px.
```

### `detached-flyout`

#### Fails

A successfully opened panel is detached from its trigger.

```text
Opened panel nearest-edge distance to trigger: 40px; maximum: 24px.
```

#### Passes

The panel stays close to its opener.

```text
Opened panel nearest-edge distance to trigger: 8px; maximum: 24px.
```

### `disclosure-affordance`

#### Fails

An in-flow disclosure toggles without changing its indicator.

```text
Settings expands false→true; text unchanged; no marker or changing graphics beside trigger.
```

#### Passes

The disclosure indicator reflects its state.

```text
Settings expands false→true; adjacent chevron rotates to show the open state.
```

### `opener-cannot-close`

#### Fails

A stable nonmodal opener cannot toggle its panel shut.

```text
Opener visible and hit-testable at same position; second click leaves panel open; no close within 24px.
```

#### Passes

The opener toggles its panel closed.

```text
Opener visible at same position; second click closes panel.
```

### `icon-meaning`

#### Fails

The same icon is assigned unrelated actions.

```text
Same SVG geometry: control 1 Delete; control 2 Download; icon-only controls.
```

#### Passes

The icon keeps one meaning across states.

```text
Same SVG geometry: Delete in list state; Delete in detail state.
```

### `empty-frame`

#### Fails

A painted frame contains nothing visible.

```html
<div style="width:200px;height:60px;border:1px solid #777"></div>
```

#### Passes

The frame contains visible content.

```html
<div style="width:200px;height:60px;border:1px solid #777">Booking details</div>
```

### `repeated-row-ornament`

#### Fails

Every collection row repeats the same decorative badge.

```text
Collection: 6 visible rows. Identical static New badge in the same position on 6/6 rows.
```

#### Passes

The repeated decoration is removed.

```text
Collection: 6 visible rows. No static repeated badge; meaningful row text retained.
```

### `glyph-over-icon`

#### Fails

A small arrow obscures a larger icon inside a control.

```text
Button 40×40px: 10px arrow overlaps 60% of its area with a 24px icon; not a count badge.
```

#### Passes

The glyph and icon have separate painted areas.

```text
Button 40×40px: arrow and icon do not overlap.
```

### `native-scrollbar`

#### Fails

A styled box shows an unstyled space-taking scrollbar.

```text
Rounded scroller overflows; classic track width: 15px; scrollbar-width:auto; scrollbar-color:auto; no author scrollbar rule.
```

#### Passes

The scroller uses authored scrollbar styling.

```css
.scroller { overflow:auto; border-radius:8px; scrollbar-width:thin; scrollbar-color:#777 transparent; }
```

### `browser-default-style`

#### Fails

A tokenized product leaves links browser blue.

```text
tokensFile declares --accent. Visible link: rgb(0,0,238); no author color declaration.
```

#### Passes

The product applies its link token.

```css
a { color:var(--accent); }
```

### `unused-token`

#### Fails

A declared chrome token is never used by matching rules.

```css
:root { --focus-ring:#345; }
button:focus-visible { outline:2px solid #345; }
```

#### Passes

A matching rule references the chrome token.

```css
:root { --focus-ring:#345; }
button:focus-visible { outline:2px solid var(--focus-ring); }
```

### `hidden-at-rest`

#### Fails

Settled content remains hidden after a reveal should finish.

```text
At rest: 40% of viewport text has effective opacity 0; no running animation or declared hidden state.
```

#### Passes

Settled content is painted.

```text
At rest: viewport text effective opacity 1; no hidden text outside declared hidden regions.
```

### `edge-text`

#### Fails

Body text has too little phone-width gutter.

```text
Viewport 390px: paragraph text begins 2px from left edge; minimum 12px.
```

#### Passes

The paragraph keeps its phone-width gutter.

```text
Viewport 390px: paragraph text begins 16px from left edge.
```

### `cramped-padding`

#### Fails

A filled card's text nearly touches its inner edge.

```text
Filled card 240×100px: nearest text-to-inner-edge distance 1px; minimum 4px.
```

#### Passes

The card gives its text room.

```text
Filled card 240×100px: nearest text-to-inner-edge distance 12px.
```

### `heading-rhythm`

#### Fails

A heading sits closer to the preceding paragraph than its own content.

```text
Same-column paragraph → heading gap: 8px. Heading → paragraph gap: 24px.
```

#### Passes

The heading groups with the content below it.

```text
Same-column paragraph → heading gap: 32px. Heading → paragraph gap: 12px.
```

### `type-legibility`

#### Fails

Body text is too small to read comfortably.

```html
<p style="font-size:10px">Choose a time to reserve your visit. You can change it later from your booking.</p>
```

#### Passes

Body text uses a readable size and line height.

```html
<p style="font-size:16px;line-height:1.5">Choose a time to reserve your visit. You can change it later from your booking.</p>
```

### `numeric-align`

#### Fails

A numeric column uses proportional figures and left alignment.

```text
Table body column: 3 numeric cells 12, 250, 4000; text-align:left; proportional font; no tabular figures.
```

#### Passes

The numeric column aligns its figures.

```text
Table body column: 3 numeric cells 12, 250, 4000; text-align:right; font-variant-numeric:tabular-nums.
```

### `ragged-row`

#### Fails

Cards in one repeated row end at different heights.

```text
Three filled cards, tops 0,0,0px; widths 200px; heights 80,120,80px; no transforms or masonry.
```

#### Passes

The cards share a bottom edge.

```text
Three filled cards, tops 0,0,0px; widths 200px; heights 120,120,120px.
```

### `text-occlusion`

#### Fails

Opaque same-layer content covers readable text.

```text
Visible text: 60% sampled points covered by opaque same-layer image; no overlay exemption.
```

#### Passes

The text remains unobstructed.

```text
Visible text: 0% sampled points covered by another element.
```

### `state-jump`

#### Fails

An opener shrinks when its linked drawer state appears.

```text
State editor → editor+drawer: same logo trigger 28×28px → 24×24px; viewport and scheme unchanged.
```

#### Passes

The opener stays the same size across linked states.

```text
State editor → editor+drawer: same logo trigger 28×28px → 28×28px; position unchanged.
```

### `control-gap`

#### Fails

An inline control crowds its icon against its label.

```text
Painted icon → label gap in one button: 2px; configured minimum: 4px.
```

#### Passes

The control separates its parts with layout spacing.

```text
Painted icon → label gap in one button: 8px; configured minimum: 4px.
```

### `negative-spacing`

#### Fails

Small interface text squeezes its letters together.

```html
<button style="font-size:13px;letter-spacing:-1px">Continue</button>
```

#### Passes

The small label uses normal tracking.

```html
<button style="font-size:13px;letter-spacing:normal">Continue</button>
```

### `toolbar-layout`

#### Fails

A horizontal toolbar wraps controls onto a second row.

```text
Toolbar: first row Save, Undo; second row Redo; measured height exceeds one-row height.
```

#### Passes

The toolbar's controls share a centered row.

```text
Toolbar: one row Save, Undo, Redo; all centres aligned; matching control chrome.
```

### `invented-content`

#### Fails

A template identity is presented as real content.

```html
<p>Jane Doe</p>
```

#### Passes

Unconfirmed content is explicitly marked as assumed.

```html
<p data-assumed>Jane Doe</p>
```

### `component-content`

#### Fails

Under the law "cards show an icon and name; previews only on hover", one card shows its preview at rest.

```html
<div class="card"><svg aria-hidden="true">…</svg><span>Features</span><img src="preview.png" width="120" height="80" alt=""></div>
```

#### Passes

The preview appears only on hover; at rest the card shows its icon and name.

```html
<style>.card img { display: none } .card:hover img { display: block }</style>
<div class="card"><svg aria-hidden="true">…</svg><span>Features</span><img src="preview.png" width="120" height="80" alt=""></div>
```

### `a11y-tree-change`

#### Fails

The baseline had a "Save" text button; the change swaps it for an unlabelled icon button (`button "Save" → button ""`).

```html
<main><button type="button"><svg viewBox="0 0 16 16">…</svg></button></main>
```

#### Passes

The change renames the button; a copy change on a non-empty name is not reported.

```html
<main><button type="button">Save changes</button></main>
```

### `keyboard-trap`

#### Fails

A colour picker wraps Tab and Shift+Tab among its swatches and ignores Escape, with page controls before and after it.

```text
Tab 2 times: focus enters Red. Tab and Shift+Tab, 10 presses each: Red → Green → Blue → Red. Escape: no effect.
```

#### Passes

The same widget lets Escape go, or holds a visible Close button.

```text
Escape, then Tab: focus moves to After.
```

### `focus-obscured`

#### Fails

A fixed 80px header covers a control that focus lands on near the top of the viewport.

```text
Tab to Buy: all 9 sample points under header.site (fixed).
```

#### Passes

`scroll-padding-top: 96px` keeps the focused control below the header.

```text
Tab to Buy: control at y=96, header ends at 80; no sample point covered.
```

### `row-align`

#### Fails

Six colour rows (label, swatch strip, hex field); two rows push their hex field 24px right.

```text
section.colours: rows 1, 2, 4, 6 hex field at 152px; rows 3 and 5 at 176px (+24px).
```

#### Passes

Every row gives the label and the strip fixed widths, so the hex field starts at the same edge.

```text
section.colours: rows 1–6 hex field at 152px.
```

### `oversized-control`

#### Fails

One notification switch is drawn as a 44px circle among 36×20px switches.

```text
button[role=switch] "Push": drawn 44×44px; cap 28px; siblings' median 20px.
```

#### Passes

The switch keeps a 44px touch area by padding around a 36×20px track.

```text
button[role=switch] "Push": hit area 44×44px; drawn track 36×20px.
```

### `approved-look`

#### Fails

A behaviour ticket restyles an approved layout tile: its label moves into a new bordered card and turns bold.

```text
Approved look of "Two rows" changed: parts image, text → frame, image, text; label "Two rows" font-weight 400 → 700; border-width 0px → 1px; border-radius 0px → 12px.
```

#### Passes

The ticket changes what the tile does and leaves its look alone, or the director re-approves the new tile.

```text
button#two "Two rows": parts image, text; label weight 400; no border — matches its approval.
```

### `sibling-affordance`

#### Fails

Six settings sections; four end in an "Advanced settings" link, Spacing and Corner radius have none.

```text
div.panel: 4 of 6 sections carry "Advanced settings"; Spacing and Corner radius do not.
```

#### Passes

Every section carries the link, or the design leaves Spacing without it on purpose.

```text
div.panel: 6 of 6 sections carry "Advanced settings".
```
