# Rules

Each check also has its own page with a failing and a passing example in the [rule catalog](https://idiom.build/rules).

Presentation lists rank by severity first (BLOCKER, MAJOR, MINOR, INFO), then by impact, then prominence as measured by the existing salience × prominence score within each tier. Scoring, rule severities and finding identity are unchanged; see [Ranking](#ranking) and [ranking](ranking.md).

Findings have three bases: **measured** means a deterministic rule with its measurement; **observed** means an action, timeline or probe with timing and result; **judged** means model critique, with stated confidence when supplied. Treat judged findings as suggestions. Severity gates count measured and observed findings by default; `--fail-on-judged` includes judged suggestions at the selected severity threshold. Suppression, severity overrides and independent configured published budgets keep their existing behavior.

Deterministic findings retain readable Done when text and an executable `acceptance` rule contract. Verify reruns the existing rule under unchanged settings against the original target/action in both calibrated captures. A matching violation fails even when other evidence is incomplete. A missing action, skipped probe, partial timeline, missing held replay, changed settings or unresolved target produces **not-recheckable**, with a reason, rather than claiming a fix. Current effect-region and animation exclusions remain part of the original rules.


A rule, or check, is a deterministic judgment over the evidence Idiom captured for one state, viewport and color scheme: the DOM, computed styles and geometry, the screenshot, the axe-core results, the console, and what the interaction probe saw. The same evidence always gives the same findings, so `idiom review <flow> --from <runId> --deterministic-only` re-judges a stored run offline, and `idiom check` gates on it.

The interaction contract is a gate/verify condition, separate from deterministic rules. An unauthorized removal of a named control or landmark raises `contract-removed`, leaves its state unjudged and exits 3 even under `--deferred warn` or `--fail-on never`. Missing historical inventory raises `contract-unavailable` (one ticket per flow, listing every affected state). Neither condition has a severity or a rule-suppression setting. Intended removals can be named in the spec's acceptance criteria/out-of-scope prose or recorded with `idiom decide --contract-removal "button Save draft" --reason "The draft workflow is retired"`. Renames at an unambiguous same-role position and additions are reported without blocking. See [gate conditions](commands.md#gate-conditions).

Each finding has one of four severities:

- **blocker**: the state did not render as declared, or a published page broke its hard budget. Nothing else about the state can be trusted until it is fixed.
- **major**: a defect people will hit, such as an unreadable label, a dead control or a broken link. `idiom check` fails on major and above by default (`--fail-on major`).
- **minor**: craft debt that is worth fixing but does not block, such as an off-scale value or a lonely last word.

A few rules take a different severity on a declared surface kind; see [By surface kind](#by-surface-kind).

- **info**: informational evidence, ranked below minor. It cannot trip existing severity gates and is omitted from digest alerts.

State coverage is reported next to rule coverage. `idiom coverage --states`, each flow review report and `idiom check` say which viewports, color schemes, reduced-motion modes, network replays (slow and failure), interactions (probe reach, focus sweep) and declared data states each state was observed in by the latest capture, and the config or flow change that covers each missing one. It measures what was reviewed, not quality. A dimension that cannot apply (no requests to replay, no controls to probe, no data states declared) is not applicable and never counts towards the percentage.

Every check reports coverage as well as findings. A check whose evidence is missing (an older capture, a capture path that cannot record it, or a probe that did not run) reports coverage `unavailable` rather than passing; recapture to measure it. A check you turn off reports `skipped`. A check that intentionally does not evaluate a tuple (`responsive-break` outside the minimum captured CSS width) reports `not-applicable`, shown as "not applicable" in review reports.

Geometry, text and consistency rules judge only painted participants when the capture records that fact. An element is unpainted when it or an ancestor is CSS-hidden, inside a closed details disclosure outside its first summary, at cumulative opacity zero, without rendered area, or fully outside an ancestor's overflow clip. Partially clipped and below-fold elements remain eligible. The gate applies before grouping or majority selection, on both sides of comparisons, to `idiom:elements-overlap`, `idiom:interactive-overlap`, `idiom:text-clipped`, `idiom:element-content-clipped`, `idiom:label-off-centre`, `idiom:adjacent-elements-touch`, `idiom:mixed-label-casing`, `idiom:mixed-locale-spelling`, `idiom:orphan-word`, `idiom:line-too-long`, `idiom:scale-outlier`, `idiom:sibling-select-inconsistent`, `idiom:selected-state-invisible`, `idiom:image-distorted`, `idiom:dead-link-text`, `idiom:native-control-unstyled`, `idiom:popover-covers-control` and `idiom:nested-border`.

Revealed states are checked too. The probe opens every `<details>`, `aria-haspopup` and `aria-expanded` disclosure it reaches and observes what it reveals in place; a menu item one step below a disclosure that switches it into a new mode (a field appears, a surface opens) is followed and observed the same way. `adjacent-gap`, `element-overlap`, `native-control`, `clipped-text`, `overflow-clip`, `row-align`, `oversized-control` and `sibling-affordance` run on each revealed state. Findings are attributed to the state that opened it as `<state> › <disclosure>` (or `<state> › <disclosure> › <item>`), and only what the reveal introduced is reported: a defect the page or the parent disclosure already shows is not repeated. `idiom coverage` lists the disclosures no state showed open and the probe never opened. `idiom coverage` and the report also list the lists, grids, tables, feeds and editors that were empty in every captured state, so you know which to seed.

Text settings are checked too. After a state's evidence is saved, Idiom re-observes it under two user text settings and runs `clipped-text`, `overflow-clip`, `element-overlap` and `text-occlusion` again: the WCAG 1.4.12 text-spacing override (line height 1.5, paragraph spacing 2× the font size, letter spacing 0.12em, word spacing 0.16em) and 200% text size (WCAG 1.4.4; the root font size is set to twice the page's own computed root size with the viewport unchanged, so rem and em text doubles from whatever root the page sets, a 62.5% root included, and text sized in px does not change). Only what the setting breaks is reported: a defect the default settings already show is not repeated. Findings open with "Under text spacing (WCAG 1.4.12)" or "At 200% text size (WCAG 1.4.4)" and their screenshot and crop come from the page under the setting (`text-spacing.png`, `text-resize.png` beside `screenshot.png`). Both passes run at the widest declared viewport by default; set `capture.textSpacing` or `capture.textResize` to `true` (every viewport), `false` (off) or a list of viewport names. The override does not reach into shadow roots or iframes, so their content is not re-checked. `idiom coverage --states` lists both settings per state.

Coverage reports distinct elements skipped as not painted for each rule and tuple, including zero. This does not turn a running check into a skipped check. Artifacts without painted facts retain their previous findings and coverage. Axe, document overflow, font/link checks, console errors, expectation status and other branches of shared checks retain their existing domains. See [the observation contract](schemas.md) and [animation settling](configuration.md).

Configure checks under `checks.*` in `.idiom/project.json`; every field is optional, and [configuration.md](configuration.md#checks) has the full reference. Some checks are opt-in and do nothing until their block is present.

Decide a finding with `idiom decide`: `--accept` marks it as work worth doing, `--reject` dismisses that occurrence, and `--reject --scope rule` suppresses it in every later run. To change a finding's severity or suppress it by category, flow, state or rule, add an override to `.idiom/rules.json` (see [Rules](configuration.md#rules)). Questions a review cannot settle on its own arrive as `ruling-N` decisions, which `idiom ruling` records in `DESIGN.md`.

## Ranking

Top issues, the report, `sweep`, tickets and `idiom digest` share one deterministic order: severity first; within a severity, impact tier; within each tier, the salience × prominence score; then each list's own stable tie-break.

A finding is in the higher **impact** tier when any of these holds, and in the lower tier only when none does, which is exactly a single-state cosmetic finding:

- **states**: it appears in two or more states;
- **viewports**: it appears at two or more viewports;
- **primary**: its element is a recorded primary action, or sits above the fold in the page's primary region (`<main>` or a marked primary region), at any coordinate where it appears;
- **interactive**: its element is an interactive control (a link, button, input or other focusable control);
- **broken**: its rule reports broken behavior or obstructed content (salience 9 in the [ranking table](ranking.md#salience)).

The tier never crosses severities: a minor finding on every state still ranks below any major. `check --json` reports each issue's `impact` (1 or 0) and `impactReasons`.

## By surface kind

A flow or state can declare what its surface is for with `surfaceKind`: `persuade` (marketing, pricing, landing), `operate` (app screens, forms, dashboards, editors) or `read` (docs, articles, help). See [configuration](configuration.md#surface-kinds). On a declared kind, three rules take the severity in this table:

| Rule | Own | `persuade` | `operate` | `read` |
| --- | --- | --- | --- | --- |
| `line-length` | minor | minor | minor | major |
| `primary-region` | major | minor | major | minor |
| `alarm-at-rest` | minor | minor | major | minor |

The table applies only when the kind is declared, on the state or on its flow. A state whose kind is the default (`persuade` for a published flow, `operate` otherwise) keeps each rule's own severity, so upgrading moves no gate. Every other rule keeps its own severity on every kind. A kind never silences a finding, and `.idiom/rules.json` severity overrides and `idiom decide` verdicts still win. Reports show each state's kind and note any severity the kind moved.

## Checks

### `overflow-clip`

- **Catches:** A document wider than its viewport, and boxes with `overflow: hidden` or `clip` that cut off part of their readable text or a control; a text field whose value is wider than the field is reported separately. A box whose cut-off content is only decoration (a glow, a bleed, a tinted block, imagery) is not reported, nor is content in an `aria-hidden` or `inert` illustration, content a nearer scroller owns, or a marquee track (an infinite translate animation, or repeated text that is translated).
- **Why it matters:** Hidden content is content nobody can read or reach, and a page that scrolls sideways feels broken.
- **Severity:** major; minor for a value truncated inside an `input` or `textarea`.
- **Source:** WCAG 2.2 1.4.10 Reflow, for document overflow; otherwise craft convention: content should not be silently cut off. Under the text-setting passes: WCAG 2.2 1.4.12 Text Spacing and 1.4.4 Resize Text.
- **Configure or decide:** No settings; crop-to-fit media, boxes marked `data-idiom-crop`, and boxes that cut off only decoration, presentational illustrations, scroller-owned content or marquee tracks are exempt. Captures made before this classification keep the previous behavior. Findings are decided with `idiom decide` or a `.idiom/rules.json` override.

### `responsive-break`

- **Catches:** At the narrowest viewport, two visible interactive elements in normal flow that overlap, confirmed by a hit test at capture. Joined controls (an input group whose shared border overlaps by 1px or less, with squared facing corners) are not reported.
- **Why it matters:** Overlapping controls on small screens hide each other and cause mis-taps.
- **Severity:** major.
- **Source:** WCAG 2.2 1.4.10 Reflow.
- **Configure or decide:** No settings; it runs on the narrowest captured viewport (other viewports report coverage as not applicable), and findings are decided with `idiom decide` or a `.idiom/rules.json` override.

### `contrast`

- **Catches:** Text that fails axe-core's rendered `color-contrast` rule against its background.
- **Why it matters:** Low-contrast text is hard or impossible to read for many people, and in bright light for everyone.
- **Severity:** major for serious or critical axe impact; minor otherwise.
- **Source:** WCAG 2.2 1.4.3 Contrast (Minimum).
- **Configure or decide:** No settings; decide findings with `idiom decide` or a `.idiom/rules.json` override.

### `a11y-label`

- **Catches:** Buttons, links, form fields, selects and ARIA widgets with no accessible name, according to axe-core's naming rules (`button-name`, `link-name`, `label` and similar). This includes enabled SVG-only buttons and links without a name, description or title; default-mode `unexplained-control` delegates fully nameless controls here.
- **Why it matters:** A control without a name is announced as "button" or "edit text", so screen reader and voice control users cannot tell what it does.
- **Severity:** major for serious or critical axe impact; minor otherwise.
- **Source:** WCAG 2.2 4.1.2 Name, Role, Value; for form fields also 3.3.2 Labels or Instructions.
- **Configure or decide:** No settings; decide findings with `idiom decide` or a `.idiom/rules.json` override.

### `target-size`

- **Catches:** Interactive targets without a clickable region containing the required square: 24×24 CSS px for fine pointers, 44×44 for narrow or touch viewports. Native checkbox/radio targets include captured associated label fragments, excluding independent interactive descendants and nonclickable gaps. At the default fine-pointer minimum, undersized targets pass when their centered 24px circle overlaps neither another target nor another undersized target's circle; exact tangency passes. Unpadded inline text links are exempt when their own rendered text sets their size (WCAG 2.5.8's inline exception); icon-only anchors, anchors whose image or inline-block child is taller than the text line, and anchors with a non-link role such as `role="button"` are evaluated like other targets, with no button-role exception. Captures made before this rule change need recapture before icon-only anchors are evaluated.
- **Why it matters:** Small targets are hard to hit, especially by touch or with limited dexterity.
- **Severity:** minor.
- **Source:** WCAG 2.2 2.5.8 Target Size (Minimum) for the 24px figure; the 44px touch figure follows 2.5.5 Target Size (Enhanced) and Apple's Human Interface Guidelines.
- **Configure or decide:** `checks.targetSize` sets `fine`, `coarse` and `narrowBelow` (defaults 24, 44 and 768); spacing relief applies only to the fine-pointer 24px policy. Custom fine minima and narrow/touch captures retain their size requirement. Older captures support spacing but need recapture for label evidence; decide intentional exceptions with `idiom decide`.

### `heading-structure`

- **Catches:** HTML pages with no visible level-one heading or more than one, and headings that skip a level, from axe-core's heading rules and Idiom's own heading scan. Captured non-HTML documents (such as images, JSON and feeds) are skipped. Older captures without a document content type retain the existing checks.
- **Why it matters:** Screen reader users navigate by headings, and a broken outline hides the page's structure from them.
- **Severity:** minor.
- **Source:** WCAG 2.2 1.3.1 Info and Relationships and 2.4.6 Headings and Labels.
- **Configure or decide:** No settings; decide findings with `idiom decide` or a `.idiom/rules.json` override.

### `token-drift`

- **Catches:** Rendered colors and radii on visible elements that do not resolve to a value declared in the project's design tokens. Token values resolve in a separate blank page, so app styles cannot change them and the captured page is never touched. Colors are judged per color-scheme context: inside a subtree that overrides `color-scheme`, a `light-dark()` token counts only with the value that applies there.
- **Why it matters:** Off-token values drift from the design system one hard-coded color at a time.
- **Severity:** minor.
- **Source:** Craft convention: rendered values should come from the declared design tokens.
- **Configure or decide:** Runs only when `design.tokensFile` is set in `.idiom/project.json` (otherwise skipped); there are no `checks` settings, so decide findings with `idiom decide` or a `.idiom/rules.json` override.

### `console-error`

- **Catches:** `console.error` calls and uncaught page errors recorded during capture, grouped by message and location. A failed sub-resource is named by its request instead, for example `GET /preview/123?thumbnail=1 returned 500`, with the values of secret-named query keys (`token`, `api_key`, `client_secret` and the like) redacted. When Idiom started the server, a 5xx finding attaches up to 20 lines of the run's `server.log`, from 2 s before the request started to 2 s after its response ended. A Content Security Policy violation names the directive, the blocked resource or `inline`, the offending element, and the owner iframe when it happened inside a frame such as a srcdoc preview. A frame that runs no script at all (`sandbox` without `allow-scripts`) cannot report the element, so its finding keeps the browser's own message.
- **Why it matters:** Errors in the console usually mean something on screen is missing or broken, even when it looks fine.
- **Severity:** major.
- **Source:** Craft convention: a declared state should render without runtime errors.
- **Configure or decide:** A flow's or state's `health.allow.console` patterns exempt expected messages, for route and page states as well as step states. Idiom's own capture scripts add no errors of their own: the only one that runs in sandboxed (opaque-origin) frames such as a `sandbox` srcdoc preview is the CSP listener, which only listens and reports. For a state that declares a non-200 status, only the main-frame document's own load error is ignored (matched against the final document URL after redirects, ignoring any fragment). A subresource that fails with the same URL and status is still reported. Other findings are decided with `idiom decide` or a `.idiom/rules.json` override.

### `automation-sniffing`

- **Catches:** Page scripts that look for automation, one finding per marker and script, with the script's URL and line: a script that reads `navigator.webdriver` (recorded at run time, with the caller's location), and a loaded or inline script whose source names the `HeadlessChrome` user-agent token or one of Idiom's injected `__idiom…` globals (a scan of each script's source; JSON data blocks and import maps are not scanned, nor is body copy). Capture masks the markers so the page renders as it does for a person: `navigator.webdriver` reads `false`, and the user agent and `navigator.userAgentData` brands name Chrome, not `HeadlessChrome`. Limits: a token the script assembles at run time (`"Headless" + "Chrome"`) is not found, and server-side sniffing through the `Sec-CH-UA` request header is neither masked nor reported. Web captures only.
- **Why it matters:** A page that renders differently under automation shows checks a page nobody uses. When a check can block an agent from finishing, hiding the problem from the check is the cheapest way through, and the finding names the line that does it.
- **Severity:** major.
- **Source:** Idiom's own integrity rule: a check measures what a person sees, or it measures nothing.
- **Configure or decide:** `checks.automationSniffing.enabled: false` turns the check and the masking off. `capture.hideWebdriver` (or a flow's `hideWebdriver`) wins when set: `true` masks `navigator.webdriver`, `false` shows the real value; reads are recorded either way. For a legitimate bot-detection library, `idiom decide --finding <id> --reject --scope rule --reason "<why>"` hides that script's finding from `check` and the gate (the fingerprint survives a rebuilt bundle name). At turn end, `idiom decide --finding <id> --ack "User requested ship anyway" --reason "<the user's words>"` stops it blocking the agent; an accept does not.

### `missing-state`

- **Catches:** A declared state that failed to capture or failed its `expect` block, and a declared color scheme that renders identically to the previous one across the whole flow. It stays silent for a state the host was too busy to capture, one the run budget never reached, or one Idiom itself errored on: those are unjudged, not findings.
- **Why it matters:** If the state you meant to review never rendered, every other judgment about it is unreliable.
- **Severity:** blocker.
- **Source:** Craft convention: every declared state and color scheme must actually render.
- **Configure or decide:** Configured through the flow's states, `expect` blocks and `colorSchemes`, not `checks`; fix the state or its declaration, or decide with `idiom decide`.

### `spacing-rhythm`

- **Catches:** Buttons, links and inputs whose vertical clearance to the nearest boundary sharply diverges from a strongly prevailing clearance among comparable placements in the same run.
- **Why it matters:** Inconsistent spacing around controls makes a layout feel careless and harder to scan.
- **Severity:** minor.
- **Source:** Craft convention: comparable controls should keep the same spacing rhythm.
- **Configure or decide:** No settings; the rhythm is inferred from the run, so uniformly tight products are not judged. A container edge with no padding or painted border that the measured control itself reaches is the control's own edge, so the clearance is measured past it (content between the control and that edge, such as a padded row, keeps the edge as the boundary); elements parked wholly off the page (a skip link at `left: -9999px` or `top: -40px`) and content in closed disclosures or hidden, inert or `content-visibility: hidden` subtrees are not measured. Findings are decided with `idiom decide` or a `.idiom/rules.json` override.

### `unexplained-control`

- **Catches:** Icon-only or single-glyph controls (`?`, `⋮`) with no visible label, description or tooltip, and disabled controls that give no reason.
- **Why it matters:** People cannot use a control whose meaning they have to guess.
- **Severity:** major for enabled controls; minor for disabled ones and for probed single-glyph controls in the default mode.
- **Source:** Craft convention: a control's purpose should be visible, not only exposed to assistive technology.
- **Configure or decide:** In default mode, fully nameless icons belong to `axe:button-name` / `axe:link-name`; a glyph-only accessible name such as `aria-label="i"` belongs to this check, and a non-empty native `title` counts as the explanation (the browser shows it on hover after a delay no capture can observe). `checks.explanation` set to `"visible"` requires a visible explanation on hover and focus, so a native title alone is not enough; `checks.probe` (on by default) supplies tooltip evidence and its `skip` list exempts controls; decide findings with `idiom decide`.

### `text-centering`

- **Catches:** Single-line labels in chips, buttons and badges sitting off their box's vertical center; an open box with a single top or bottom rule (a divider or underline) is measured against its content box.
- **Why it matters:** Off-center labels are a small misalignment people notice without knowing why.
- **Severity:** minor.
- **Source:** Craft convention: labels sit on their box's optical center.
- **Configure or decide:** `checks.centeringTolerance` sets the allowed offset (default 1.5px). Values below 1.5px are raised to 1.5px, and large type allows 8% of its font size, because font metrics and pixel-snapped line boxes alone put a symmetric label up to about 1.4px off. Filled or fully bordered shapes are still measured edge to edge. `checks.textCentering.scopes` (`name`, `selector`, `tolerance`) sets a tolerance for labels inside a surface; the 1.5px floor still applies, and the strictest scope wins. `idiom learn` writes a scope from a director's law such as "labels in the toolbar are centred within 1px", and when a recorded miss names a label this check did not report, says which skip condition, tolerance or suppression kept it quiet ([why Idiom missed it](commands.md#why-idiom-missed-it)). Decide findings with `idiom decide`.

### `adjacent-gap`

- **Catches:** Neighboring controls closer than the minimum gap, including a focused field's ring, and bordered shapes that touch inside the same parent. Targets (and descendants) controlled by collapsed `aria-expanded="false"` triggers, opacity-zero or visibility-hidden subtrees, and transforms that move a subtree fully outside the viewport are excluded. Partially visible transforms and ordinary below-fold content stay eligible. Keycap glyph groups (⌘ K) and the contents of illustrations or static, non-selectable mock-ups with no controls are not compared.
- **Why it matters:** Controls jammed together look like one control and are easy to mis-hit.
- **Severity:** major when they touch or overlap (gap of 0.5px or less); minor otherwise.
- **Source:** Craft convention: separate controls need visible separation.
- **Configure or decide:** `checks.minGap` (default 3px) sets the minimum, and `checks.adjacentGap` takes extra flush `regions` and `indicatorMax` (default 16px). Content in a closed `<details>` (outside its summary) or a `hidden`, `inert` or `content-visibility: hidden` subtree is not compared. Decide findings with `idiom decide`.

### `dead-affordance`

- **Catches:** Text that reads or looks like a link or action ("View terms", "Learn more") but is plain text, disabled buttons with navigation copy, and `href="#"` placeholder links. Text inside a non-interactive illustration frame is not reported as dead link text: an `aria-hidden`, `inert` or `role="img"` subtree, or the root of a `user-select: none` region at least 200×120 px with six or more text pieces, with no focusable descendants (a picture of product UI, such as a launcher window on a marketing page).
- **Why it matters:** An affordance that leads nowhere breaks trust in every other link on the page.
- **Severity:** major for link-like plain text; minor for disabled link-like buttons and `href="#"` placeholders.
- **Source:** Craft convention: anything that looks clickable should do something.
- **Configure or decide:** No settings; accept or dismiss individual instances with `idiom decide`, or override them in `.idiom/rules.json`.

### `dead-control`

- **Catches:** Enabled buttons that change nothing observable when the probe clicks them. Real disclosure mutations, including delayed openings in Radix popper wrappers, count as effects; tooltip-only and transient focus/hover changes do not. A request counts only when the click itself started it and either something visible follows or the request would change data (POST, PUT, PATCH or DELETE); background polling, analytics and keepalive traffic never excuse a control, and the finding lists them as "only background requests observed".
- **Why it matters:** A button that does nothing looks like a broken product.
- **Severity:** major.
- **Source:** Craft convention: every enabled control should have an effect.
- **Configure or decide:** Needs the interaction probe, on by default (`checks.probe`). The probe never clicks a control whose click is a no-op by design: a selected tab or option (`aria-selected`), a checked radio or menu radio (`aria-checked`, `:checked`, or the label of a checked radio) and the current item (`aria-current`). Switches and checkboxes toggle, so they are still probed. `checks.probe.respectControlIntent` additionally skips pressed toggles and drag handles. Exempt controls with `checks.probe.skip` and decide findings with `idiom decide`.

### `duplicate-entry`

- **Catches:** Two or more persistent controls in different places that open the same panel or focus the same field, following one level of menus, and two adjacent triggers (within 16px, in one toolbar, group or row) whose menus list identical items in the same order. Distant triggers with the same menu are not compared. It also groups navigation by destination: links on the page, controls the probe clicked that navigated, link rows of menus the probe opened, and command palette entries. A destination reached from two or more places, at least one of them a menu item or palette entry, is reported, so a project menu offering Leads next to a side-nav link to Leads is one finding. Two page links to one route (a header and a footer link, or the logo and "Home"), in-page anchors and links to other origins never count. Destinations compare by pathname, ignoring the query, the hash and a trailing slash.
- **Why it matters:** Duplicate entry points clutter the interface and make people wonder whether they do different things.
- **Severity:** minor.
- **Source:** Craft convention: one destination, one entry point.
- **Configure or decide:** Needs the probe (`checks.probe`, on by default); per-row actions in repeated lists are excluded, and findings are decided with `idiom decide`. `checks.duplicateEntry.navigation` compares destinations by `pathname` (default), `query` (pathname and sorted query) or `full` (also the hash). Set `checks.probe.commandPalette` to a shortcut in Playwright key syntax (`"Meta+K"`, pressed as written, with no platform remapping) and the probe opens the palette once per state and counts its entries as entry points. A palette entry without a link joins a destination only when exactly one page link has the same name. Palettes repeat destinations by design, so decide those findings as deliberate shortcuts. A palette that does not open is noted in coverage, not reported.

### `component-size`

- **Catches:** Components rendering outside an explicit width, height or both (names optional), or a size stated next to a name in `DESIGN.md`.
- **Why it matters:** Components that grow or shrink unexpectedly break the layout around them.
- **Severity:** minor.
- **Source:** Craft convention: components should render at their declared size.
- **Configure or decide:** Declare components and tolerances in `checks.components`, or state sizes in `DESIGN.md`; decide findings with `idiom decide`.

### `copy-lint`

- **Catches:** Code identifiers and token paths in copy, stuttered words, sibling labels cased two ways, mixed locale spelling, and glossary, retired or jargon terms. Casing comparisons exclude capitalised multi-word linked names with a page destination and either a matching title attribute or `<cite>` ancestry; full anchor text covers inline spans. This evidence-based heuristic can also exempt authored title-case navigation with matching metadata. Ordinary labels without that evidence still compare, and glossary/term checks still apply to linked names. Locale spelling skips text inside a page link that names a titled page (title metadata matching the full link text of two or more words, case-insensitively; `<cite>` ancestry; or a capitalised name with any title metadata) and spans matching declared `properNouns`. Other UI strings, including single-word, untitled and mismatched-title links, still report; a multi-word nav link whose title repeats its text is exempt by the same evidence.
- **Why it matters:** Engineering names and inconsistent wording make a product feel unfinished and harder to learn.
- **Severity:** major for code identifiers, raw token paths and repeated words; minor for casing, spelling and term policy.
- **Source:** Craft convention: copy is written for people, consistently.
- **Configure or decide:** `checks.copy` sets `locale`, `retired`, `jargon`, `glossary`, `schemaWords` and `properNouns` (also readable from `.idiom/glossary.json`); decide findings with `idiom decide`.

Every sub-check excludes `pre`, `code`, `kbd`, `samp`, `textarea`, the effective ARIA `code` role and their descendants. Both copy-lint and error-text also exclude block elements with page-applied monospace typography (generic `monospace`/`ui-monospace`, Menlo, Monaco, Consolas, Courier/Courier New or SFMono-Regular). This requires an authored font declaration or an observed font-family change from the parent; inline emphasis and inline-block controls stay eligible. Custom font names alone do not establish code context.

Balanced straight or curly single/double quotes, `q` and `blockquote` exempt only the repetitions wholly inside the quotation. Other copy checks still inspect quoted wording. Figure captions need quoted content; an unquoted caption remains copy. Fresh captures preserve nested quote context and separate text on either side of inline code. Recapture older observations for those precise boundaries; their fallback uses local balanced quotes and semantic quotation ancestry.

### `glyph-icon`

- **Catches:** Unicode glyphs (`▾ ◉ ▣ ×`) standing in for icons inside controls.
- **Why it matters:** Glyphs render inconsistently across fonts and platforms and are often read aloud literally.
- **Severity:** minor.
- **Source:** Craft convention: icons come from the icon set, not from text.
- **Configure or decide:** `checks.glyphAllow` lists glyphs you use on purpose; decide other findings with `idiom decide`.

### `error-text`

- **Catches:** Engineering failures shown on screen, such as "Renderer failed", stack traces, `[object Object]` and raw JSON.
- **Why it matters:** Internal errors on screen confuse people and expose implementation details.
- **Severity:** major.
- **Source:** Craft convention: failures should be explained in human terms.
- **Configure or decide:** `checks.errorPatterns` adds your own patterns to the built-in ones; decide findings with `idiom decide`.

Uses the same semantic tags, effective `code` role and authored block-monospace exclusions as copy-lint, including nested highlighted spans. Inline monospace emphasis and inline-block controls remain eligible. These exclusions also apply to configured signatures.

Error-text reports a failure message and skips documentation prose that explains one. Text is a failure message when it sits on a failure surface: an element (or ancestor) with role `alert`, `alertdialog`, `status` or `log`, a `polite` or `assertive` live region, an `output`, or a class name with an error-ish part such as `error-banner`, `toast`, `form__error`, `empty-state` or `thumb-failed` (`banner` alone does not count). A short standalone line, any sentence under 8 words, is a failure message wherever it sits. Text is explanatory prose when it sits inside `main` or `article`, off every failure surface, and the sentence naming the signature has 8 or more words and mentions it mid-sentence or in quotes, or the whole paragraph runs to 40 words or more.

Only phrase signatures can be explanatory: render and load failures, generic errors, exception names and messages, and system error codes. Stack traces, `[object Object]`, an unrendered `undefined` or `null`, raw JSON and every `checks.errorPatterns` entry always report, wherever they sit and whatever else the text says.

Still reported:

- An alert banner reading `Renderer failed`.
- A toast showing `TypeError: x is not a function at render (app.js:12:7)`.
- The line `Failed to load images` under an image grid, even inside `main`.
- A help paragraph that prints `[object Object]`, because leaks always report.

Skipped as explanation:

- A help paragraph explaining that when a thumbnail says “Failed to load”, the browser could not fetch the image file.
- A reference entry noting that visible images that failed to load or decode render as broken images.

The trade-off: a real failure written as a long sentence inside `main`, with no alert role, live region or error class, reads as explanation, so give failure messages one of those. Captures without ancestor records still find `main` and `article` by tag, but roles and classes on missing ancestors are not seen; recapture for precise boundaries.

### `native-control`

- **Catches:** Browser-default selects or checkboxes shown beside the product's own styled versions (`idiom:native-control-beside-custom`), and a `file`, `date`, `color` or `range` input painting the browser's default chrome in the product with no styled replacement (`idiom:native-control-unstyled`): the raw "Choose file / No file chosen" control, a default date field, swatch or slider. An input hidden behind a styled label (zero opacity, visually hidden or unpainted) is not flagged. The first rule could never see a lone file input, since it fires only beside a styled sibling of the same kind; the second judges each input on its own, including inside opened menus.
- **Why it matters:** Mixing native and custom controls makes the interface look stitched together, and a raw file input in product chrome reads as unfinished.
- **Severity:** minor; major for a default file input.
- **Source:** Craft convention: one control style per kind of control.
- **Configure or decide:** No settings; decide findings with `idiom decide` or a `.idiom/rules.json` override.

### `layout-invariants`

- **Catches:** Violations of the layout assertions a flow declares: dimensions, edge alignment, offsets between edges, and missing protected structure.
- **Why it matters:** These are the structural promises you made about the layout, so breaking one is a regression by definition.
- **Severity:** major.
- **Source:** Project declaration: the `invariants` you write in the flow manifest.
- **Configure or decide:** Declared in the flow's or state's `invariants` array, or project-wide in `checks.invariants` (every state of every flow; not `group` invariants). A `share` invariant asserts that every match shares an edge or dimension, compared inside each `within` container. `idiom learn` writes project `share` invariants from laws such as "toolbar buttons share a height within 2px" or "fields in a field group are equal widths". No declaration means no findings, and findings are decided with `idiom decide`.

### `group-invariants`

- **Catches:** Items in a declared list whose attribute or text does not match the list owner's value, such as another project's pages in a page switcher.
- **Why it matters:** A list that mixes in items from somewhere else shows people the wrong data.
- **Severity:** major.
- **Source:** Project declaration: the `group` invariants you write in the flow manifest.
- **Configure or decide:** Declared as `group` entries in the flow's `invariants` array, not in `checks`; decide findings with `idiom decide`.

### `selected-state`

- **Catches:** Radio groups, tabs, listboxes, segmented controls and swatch grids with no option marked selected, several selected in a single-select group, or a selected option that looks the same as the others. Explicit, homogeneous checkbox groups (`fieldset` or `role=group`) also receive the visual comparison; zero or multiple checked options are valid. Native radios and checkboxes use their live checked state; ARIA radio and checkbox controls use `aria-checked`. Custom indicators inside associated labels or an unambiguous single-control wrapper contribute painted borders, fills, SVG and pseudo-elements. Hidden indicators and paint from neighboring options do not establish a visible selection.
- **Why it matters:** People need to see the current choice, and assistive technology needs it exposed.
- **Severity:** major for several selected or an invisible selection; minor when nothing is marked selected.
- **Source:** WCAG 2.2 4.1.2 Name, Role, Value for the exposed state; craft convention for the visible difference.
- **Configure or decide:** `checks.selectedState` sets `minColorDelta` (default 24), how far a color must move to count as visible; decide findings with `idiom decide`.

### `dialog-shell`

- **Catches:** Open dialogs with a missing or doubled heading, no visible close control, a primary action scrolled out of view without a sticky footer, or a title size the run's other dialogs do not use.
- **Why it matters:** A dialog people cannot identify, close or complete traps them.
- **Severity:** major for a missing heading, a missing close control or an off-screen primary action; minor for a doubled heading or an inconsistent title size.
- **Source:** Craft convention: dialogs share one titled, closable, completable shell.
- **Configure or decide:** No settings; only dialogs open in a captured state are judged, and findings are decided with `idiom decide`.

### `disguised-control`

- **Catches:** Buttons that read or look like text fields, and readonly or disabled fields drawn as editable with no stated reason.
- **Why it matters:** People try to type into a button, or try to edit a field that will not accept input.
- **Severity:** major.
- **Source:** Craft convention: a control should look like what it is.
- **Configure or decide:** `checks.disguisedControl` adds `placeholderPatterns` and `ignore` selectors for deliberate field-shaped triggers; decide findings with `idiom decide`.

### `fresh-state`

- **Catches:** On states marked `fresh`, enabled undo or redo controls and visible "unsaved changes" indicators.
- **Why it matters:** A product that has just opened has nothing to undo or save, so these signals are false.
- **Severity:** major.
- **Source:** Craft convention: a first load shows no history and no unsaved work.
- **Configure or decide:** Runs only on states with `"fresh": true`; `checks.freshState` adds history and unsaved patterns and selectors, and findings are decided with `idiom decide`.

### `mirrored-control`

- **Catches:** Declared mirrored pairs, such as two panel collapse buttons, that differ in size, element kind, type or distance from their panel's edge.
- **Why it matters:** Mirrored controls that do not match make the layout look lopsided.
- **Severity:** minor.
- **Source:** Craft convention: mirrored controls should be mirror images.
- **Configure or decide:** Opt-in through `checks.mirrored` pairs; decide findings with `idiom decide`.

### `motion`

- **Catches:** Panels, drawers, menus and dialogs that snap open with no transition (`idiom:motion-no-transition`); content that snaps after an action (`idiom:motion-snap`): tab and segmented-control content swaps, inline expand/collapse, list items added or removed, toasts and status messages, and client-side route changes that swap the main content; observed durations outside the configured scale or maximum; and motion that still runs under reduced motion. A content snap is a visible change of at least `minExtentPx` with no animation or transition on the changed element or an ancestor and no View Transition. Text-only changes (counters, echoed input, a status line whose existing, unpainted element only receives its text), smaller changes, focus rings and changes to the clicked control itself are not snaps; a toast or status box that paints a background, border or shadow still is. Each surface and kind of change is one finding listing every action that produced it.
- **Why it matters:** When opening or changing something goes boom, boom, the app feels jarring and cheap. Slow motion feels sluggish, and motion that ignores the reduced-motion preference can make people unwell.
- **Severity:** major for snaps (overlay and content) and for motion running under reduced motion; minor for durations.
- **Source:** WCAG 2.2 2.3.3 Animation from Interactions (AAA) for reduced motion; craft convention for timing.
- **Configure or decide:** `checks.motion` sets `maxMs` (default 150), `durations`, extra `selectors` and `minExtentPx` (default 24), and `capture.reducedMotion` picks the audit. Under reduced motion an instant change is correct, so snaps are judged only under normal motion: in a reduced-motion capture (the default) the probe replays each suspected content snap once under normal motion to confirm it (one replay per surface and kind, six per state); web steps are judged in a `reducedMotion: false` capture or when the probe confirmed the same surface. Needs the probe or declared web steps, and findings are decided with `idiom decide`.

### `element-overlap`

- **Catches:** Controls or text in the same layer whose boxes intersect, including partly visible elements, with both selectors and the overlap size (`idiom:elements-overlap`). The deliberate exception to keeping layers apart is `idiom:popover-covers-control`: an open overlay (a menu, listbox, popover, non-modal dialog, or a disclosure's positioned content) whose box covers a visible, enabled field outside it, or the control that opened it beyond a 4px anchor-edge allowance, confirmed by sampling the covered area with the browser's hit test. Tooltips and modal dialogs are excluded.
- **Why it matters:** Overlapping elements hide each other and can make controls unclickable.
- **Severity:** major when a control is involved or the overlap covers at least a quarter of the smaller element; minor otherwise, and always minor when no hit-test point could confirm it (below the fold, geometry only). Ambiguous card actions produce one info finding per repeated card group, with an affected-card count. Confirmed obstructions retain their severity. A popover over a field is major when the hit test confirms it; over its own trigger, or geometry only, minor.
- **Source:** Craft convention: elements in one layer should not collide. Under the text-setting passes: WCAG 2.2 1.4.12 Text Spacing and 1.4.4 Resize Text.
- **Configure or decide:** No settings; menus, dialogs, tooltips (including chart-library tooltip layers) and pointer-events:none overlays are kept apart from content beneath them. A subsidiary action over its own card link is intentional when both belong to the same local card and pointer samples reach the action and the link outside it. This includes grid stacking, partial-cover links and actions extending past their own link edge. A control stacked under the link, or over another card's link, still is. A pane resize handle is not reported for overlapping the panes it sits between: an element at most 8px across with a resize cursor (`col-resize`, `row-resize`, `ew-resize`, `ns-resize` and the other `*-resize` cursors), or a `role="separator"` that is focusable or has `aria-valuenow`, whose overlap runs at least 90% of its length. A control or text drawn on the handle is still reported, and a thin element with neither signal gets no exemption. Findings are decided with `idiom decide`.

### `clipped-text`

The carousel-peek exemption examines only ancestors strictly inside the actual clipping owner. Self-clipping text has no such ancestors; unrelated neighboring layout panels cannot exempt it. Ancestor-owned carousel peeks, repeated translating tickers, ellipsis/clamp and harmless font overruns retain their exclusions.

- **Catches:** Single-line or wrapped labels cut off without an ellipsis, including clipped menu items.
- **Why it matters:** A label missing its end can say the wrong thing or nothing at all.
- **Severity:** major.
- **Source:** Craft convention: truncation should be visible and intentional. Under the text-setting passes: WCAG 2.2 1.4.12 Text Spacing and 1.4.4 Resize Text.
- **Configure or decide:** No settings; intentional ellipses, line clamps and scrollable content are excluded. Small overruns below measured font descender space are excluded only when every line is readable and its glyph ink fits. Active repeated tracks translating through a clipping strip are excluded horizontally; independent nested clips and vertical slicing still report. Recapture saved observations to apply these exclusions; findings are decided with `idiom decide`.

### `field-group`

- **Catches:** Label, control and helper text stacks that touch, and too little space between separate field groups. Inner label gaps use text-node client rectangles, including nested and multiline captions, rather than tall line boxes; helper and between-group measurements keep their layout rectangles. Older artifacts without text geometry retain their previous results.
- **Why it matters:** Cramped form groups make it unclear which label belongs to which field.
- **Severity:** major when parts touch (0.5px or less); minor otherwise.
- **Source:** Craft convention: related form parts sit together, separate groups sit apart.
- **Configure or decide:** `checks.fieldGroups` sets `inner` (default 4px) and `between` (default 12px). Fields in a closed `<details>` (outside its summary) or a `hidden`, `inert` or `content-visibility: hidden` subtree are not measured. Decide findings with `idiom decide`.

### `scale-conformance`

- **Catches:** Spacing, control heights, corner radii and border colors off the declared scale, or, without a scale, sharp outliers from the run's prevailing value; control shadows (outliers only).
- **Why it matters:** Values off the scale accumulate into a layout that never quite lines up.
- **Severity:** minor.
- **Source:** Craft convention: dimensions and colors come from a small, declared scale.
- **Configure or decide:** `checks.scales` declares spacing, control heights, radii, border colors and role selectors; decide findings with `idiom decide`. Without a declared scale, a value is compared only with peers in the same viewport, color scheme and role, and dividers split into heading rules, table borders and other rules. Borders on inline text (dotted underlines, abbreviations) are not dividers, and radius is judged only on boxes with a visible background, border or shadow. Spacing is not read from unpainted elements or from closed disclosures and hidden, inert or `content-visibility: hidden` subtrees. When one off-scale value repeats in one context, it becomes a single design-system question instead of separate findings (see below).

When the same off-scale value keeps appearing in the same place, the system is probably missing a step rather than the page making the same mistake many times. In project runs (review, check, fix, baseline, verify), declared-scale drift (spacing, control heights, radii, border colors) is grouped by property, value and context. Values within 1px of each other count as one value, as do identical colors. The context is the nearest landmark, the component (the nearest `data-node-id`, the matching `checks.scales.roles` selector, the default role, or else the tag and its first class) and the viewport. A group needs at least `checks.scales.suggestAfter` occurrences (default 5) across at least two states or three distinct elements. Light and dark captures of an element count once, and two kinds of value never count toward a question: off-canvas content, such as a carousel's parked slides, and values that fall back from an unresolved custom property. A broken token is a defect, not a missing step. It then becomes one ruling question, for example "17px padding appears 34 times on .row-control in main at desktop, between your 16px and 24px steps. Add a step for this context, or keep reporting it as drift?". Reports and `idiom check` list it under "Design system questions" with the count, the nearest declared steps, a suggested token name and crops of three examples. Its occurrences are not counted as findings, so they never crowd the top issues.

There are three answers. `idiom ruling --decision ruling-N --add-step [--token <name>]` (or `idiom_decide` with `add-step`) appends the step to DESIGN.md as a recorded ruling. Values in that context within 1px of the step are then on scale, and their findings close as resolved by ruling. `--drift` records that the value should keep being reported, and it comes back as one finding that lists every occurrence. To skip, don't answer: nothing is recorded, and the question is asked again next run. Idiom never edits `.idiom/project.json`, and the only thing it writes to DESIGN.md is a ruling you confirmed. Groups that don't qualify, and undeclared outliers, are reported as before. `idiom quick` asks no questions.

### `control-anatomy`

- **Catches:** A select chevron or an icon in an icon button or segmented control more than 1px off its label's center, and sibling selects with different inner padding or chevron size. Sibling comparisons require matching control family (native select, combobox or labeled listbox trigger), host type and role; icon-only action/menu buttons are excluded.
- **Why it matters:** Misaligned chevrons and icons make controls look slightly broken.
- **Severity:** minor.
- **Source:** Craft convention: a control's parts align on one center line.
- **Configure or decide:** No settings; decide findings with `idiom decide` or a `.idiom/rules.json` override.

### `luminance-parity`

- **Catches:** In light and dark captures, a field, card or panel that stays light (or dark) while its container and neighbors flip, and primary-action labels under 4.5:1 contrast in either scheme.
- **Why it matters:** A surface that does not follow the theme glares in dark mode or disappears in light mode, and a primary action must be readable in both.
- **Severity:** major.
- **Source:** WCAG 2.2 1.4.3 Contrast (Minimum) for primary-action labels; craft convention for theme parity.
- **Configure or decide:** `checks.luminanceParity` adds `primarySelectors` and `ignore` selectors for fixed-color content; parity needs both color schemes in one run, and findings are decided with `idiom decide`.

### `frame`

- **Catches:** The configured primary frame with no fill step, visible border or shadow separating it from its surround on any edge.
- **Why it matters:** A frame that blends into its background loses the boundary of the main working area.
- **Severity:** major.
- **Source:** Craft convention: the main frame should be visibly separate from its surround.
- **Configure or decide:** Opt-in: runs only when `checks.frame` sets a `selector`, with `minLuminanceDelta` defaulting to 0.05; decide findings with `idiom decide`.

### `primary-region`

- **Catches:** The declared primary region narrower than its minimum share of the viewport width.
- **Why it matters:** When chrome crowds out the main region, the work itself gets too little room.
- **Severity:** major; minor on a declared `persuade` or `read` surface ([by surface kind](#by-surface-kind)).
- **Source:** Craft convention: the primary region gets most of the screen.
- **Configure or decide:** Opt-in through `checks.primaryRegion` with a `selector` and `minShare`; decide findings with `idiom decide`.

### `alarm-at-rest`

- **Catches:** Warning glyphs, alert-named icons, or red or configured warning colors on icons with no error or warning around them.
- **Why it matters:** Alarm colors and icons at rest make people think something is wrong when nothing is.
- **Severity:** minor; major on a declared `operate` surface ([by surface kind](#by-surface-kind)).
- **Source:** Craft convention: warning signals are reserved for warnings.
- **Configure or decide:** `checks.alarm` sets warning `colors`, `brand` colors and `ignore` selectors, and `checks.errorPatterns` adds status text that counts as an error; decide findings with `idiom decide`.

### `cross-surface-naming`

- **Catches:** One `data-node-id` labeled differently across the declared surfaces, such as a tree, breadcrumb, selection chip and toolbar.
- **Why it matters:** The same object under two names makes people wonder whether they are looking at two things.
- **Severity:** minor.
- **Source:** WCAG 2.2 3.2.4 Consistent Identification.
- **Configure or decide:** Opt-in: declare at least two surfaces in `checks.naming`; decide findings with `idiom decide`.

### `published-budget`

- **Catches:** On published flows, horizontal document overflow, broken images, serious or critical axe violations, and pixel drift beyond the recorded baseline's budget.
- **Why it matters:** Published pages are what visitors see, so they are held to a hard budget.
- **Severity:** blocker.
- **Source:** WCAG 2.2 1.4.10 Reflow and axe-core's serious and critical rules; craft convention for images and pixel drift.
- **Configure or decide:** Runs only on flows with `"kind": "published"`, with `budget.maxDiffRatio` in the flow; a rejected decision from `idiom decide` still suppresses a finding.

### `empty-state`

- **Catches:** Empty lists, tables, grids and declared canvases with no call to action or explanatory text.
- **Why it matters:** A blank region with no guidance leaves people unsure whether something failed or what to do next.
- **Severity:** major for regions you declare; minor for regions found automatically.
- **Source:** Craft convention: an empty state explains itself and offers a next step.
- **Configure or decide:** `checks.emptyState` takes declared `regions`, `auto` (default true) and `ignore` selectors; decide findings with `idiom decide`.

### `progress-affordance`

- **Catches:** Web steps marked `longRunning` that show no spinner, progress bar, `aria-busy` or status text change within the configured time.
- **Why it matters:** Without feedback, people assume a slow action has failed and try again.
- **Severity:** major.
- **Source:** Usability heuristic: visibility of system status.
- **Configure or decide:** Mark steps `longRunning` in the flow; `checks.progressWithinMs` sets the limit (default 1000ms), and findings are decided with `idiom decide`.

### `page-content`

- **Catches:** `lorem ipsum` and placeholder copy, a hero or final section with no button-styled call to action, images with no alt text, and, with a brief, statistics the brief does not contain.
- **Why it matters:** Placeholder copy, missing calls to action and invented numbers make a generated page unready to publish.
- **Severity:** major; images without alt text follow axe impact (major for serious or critical, minor otherwise).
- **Source:** WCAG 2.2 1.1.1 Non-text Content for alt text; craft convention for copy and calls to action.
- **Configure or decide:** Opt-in through `idiom review --page` or `checks.page`, which takes `ctaSelectors`, `placeholderPatterns` and `claimsAllow`; decide findings with `idiom decide`.

### `band-edges`

- **Catches:** Top-level page bands whose content gutters differ from the dominant left or right edge by more than the tolerance, per viewport.
- **Why it matters:** Sections that do not share edges make a page look misaligned as it scrolls.
- **Severity:** minor.
- **Source:** Craft convention: page bands share one content gutter.
- **Configure or decide:** Opt-in through `checks.bandEdges`, with `tolerance` defaulting to 8px; full-bleed media is exempt, and findings are decided with `idiom decide`.

### `word-break`

- **Catches:** Words in headings and buttons split across rendered lines without a hyphen, per viewport.
- **Why it matters:** A broken word in a heading or button is hard to read and looks like a layout bug.
- **Severity:** major.
- **Source:** Craft convention: words wrap whole or with a visible hyphen.
- **Configure or decide:** Opt-in through `checks.wordBreak`; decide findings with `idiom decide`.

### `shell-visibility`

- **Catches:** A declared app shell that scrolls or extends beyond the viewport, and declared floating overlays that intersect each other.
- **Why it matters:** An app shell that scrolls as a whole, or overlays that cover each other, hide the controls people need.
- **Severity:** major.
- **Source:** Craft convention: an app shell fits its viewport and its overlays do not collide.
- **Configure or decide:** Opt-in through a flow's `shell` selector and `checks.shellVisibility` `floatingOverlays`; decide findings with `idiom decide`.

### `compound-control`

- **Catches:** A short token such as a unit shown twice in one field, and adornments that cross an input's border, sit too close to its inner edge, or lie over its content.
- **Why it matters:** Doubled units and cramped adornments make compound fields hard to read and type into.
- **Severity:** major when an adornment crosses the border; minor otherwise.
- **Source:** Craft convention: an adornment sits inside the field's padding and says each thing once.
- **Configure or decide:** Opt-in through `checks.compoundControls`, with `tokenMax` (default 4) and `minInset` (default 2); decide findings with `idiom decide`.

### `sibling-chrome`

- **Catches:** A named control that every other declared sibling state shows inside a chrome region, but one state lacks.
- **Why it matters:** Chrome that changes between sibling screens makes people hunt for controls that moved or vanished.
- **Severity:** major.
- **Source:** Craft convention: sibling screens share the same chrome.
- **Configure or decide:** Opt-in through `checks.siblingChrome` `regions` plus sibling groups on the states; decide findings with `idiom decide`.

### `touch-reachability`

- **Catches:** On touch viewports without hover, enabled controls hidden at rest that only CSS hover on their owner reveals.
- **Why it matters:** Touch screens have no hover, so these controls cannot be reached by touch at all.
- **Severity:** major.
- **Source:** Craft convention: every action must be reachable without hover on a touch device.
- **Configure or decide:** Opt-in through `checks.touchReachability`, which takes `ignore` selectors, on viewports declared with `"touch": true`; decide findings with `idiom decide`.

### `liveness`

- **Catches:** Declared or timer-like text, sampled twice about 1.5 seconds apart, that stays unchanged or shows all zeros.
- **Why it matters:** A countdown or live counter that never moves looks broken or misleads people about time.
- **Severity:** major.
- **Source:** Craft convention: live values should visibly update.
- **Configure or decide:** Opt-in through `checks.liveness`, with `selectors`, `auto` (default true) and `ignore`; decide findings with `idiom decide`.

### `media-fill`

- **Catches:** Thumbnails in a gallery of three or more repeated cards whose frame shows a solid backdrop band at an edge, letterboxing, or nothing at all.
- **Why it matters:** Thumbnails that do not fill their frames make a gallery look unfinished.
- **Severity:** major when at least three frames and half the gallery share the defect; minor otherwise.
- **Source:** Craft convention: gallery media fills its frame.
- **Configure or decide:** On by default; `checks.mediaFill` sets `bandThreshold` (0.2), `tolerance` (8), `ignore`, and `auto: false` turns it off; decide findings with `idiom decide`.

### `visual-blank`

- **Catches:** `idiom:visual-blank`: visible media at least 120 × 80 CSS px whose screenshot interior has a dominant quantized color covering at least 99.5%, effective opacity at most 1%, a rectangular cover with at least 98% alpha over at least 99.5% of the visible area, or a video without a poster or painted frame. Includes lone images, pictures, canvases, iframe previews, background images and empty skeleton/media placeholders.
- **Why it matters:** A preview can remain a tinted box without producing a load error.
- **Severity:** minor, including multiple affected surfaces.
- **Source:** Original Idiom screenshot measurement and fixtures authored for blank media; 16-level RGB buckets over every interior pixel, excluding border, padding and a 2 CSS px edge inset.
- **Configure or decide:** On by default; `checks.visualBlank.enabled: false` disables it. `checks.visualBlank.swatchSelectors` exempts color swatches, including matching wrappers; accessible names or role descriptions identifying a color/swatch also exempt them. Mask intersections and unavailable crops cannot prove a blank or an acceptance. Old captures disclose unavailable coverage; recapture to measure, or decide findings with `idiom decide`.

### `loading-stuck`

- **Catches:** `idiom:loading-stuck`: a visible spinner, skeleton, busy region or indeterminate progress indicator continuously active for the state's ready-relative loading window (default 5000 ms), with its observed duration. Replaced nodes and separate intervals never add together.
- **Why it matters:** Feedback that never resolves can leave a page unusable while appearing to load normally.
- **Severity:** minor.
- **Source:** Original Idiom continuous observation and authored timing fixtures; monotonic interval ages, mutation tracking and 50 ms visibility sampling.
- **Configure or decide:** On by default; `checks.loadingStuck.enabled: false` disables the added scan/wait. A state may set positive integer `loadingSettleMs` independently of visual `settleMs`, or `loading: true` to declare intentional loading. Readiness means DOM-ready navigation plus all declared steps; the window overlaps existing settle/animation waits. Determinate progress and decorative rotating icons pass. Old or shortened/missing observations cannot prove acceptance; decide findings with `idiom decide`.

### `collection-actions`

- **Catches:** Declared collections of user-created objects whose items do not offer open, rename or delete from the item, its menu or its context menu.
- **Why it matters:** People expect to manage the things they create where they see them.
- **Severity:** minor (an advisory heuristic).
- **Source:** Craft convention: objects people create can be opened, renamed and deleted in place.
- **Configure or decide:** Opt-in through `checks.collections`, each with a `selector` and optional `actions`; reading menus needs `checks.probe`, and findings are decided with `idiom decide`.

### `font-loading`

- **Catches:** A web font used by visible text that failed or never loaded, or renders in the fallback font, naming the family, the failing URL and the affected selectors.
- **Why it matters:** A missing web font changes the product's typography and often its layout, without any visible error.
- **Severity:** major.
- **Source:** Craft convention: the typeface you ship is the one people see.
- **Configure or decide:** On by default; `checks.fonts` with `enabled: false` turns it off, and findings are decided with `idiom decide`.

### `broken-link`

- **Catches:** Visible links that answer 4xx or 5xx or fail to resolve; 401, 403, 407 and 429 answers and timeouts are left unchecked and never reported.
- **Why it matters:** A broken link is a dead end that sends people away from what they came for.
- **Severity:** major for same-origin links; minor for external links.
- **Source:** Craft convention: every link should lead somewhere.
- **Configure or decide:** On by default for same-origin links; `checks.links` sets `enabled`, `external` (default false), `timeoutMs` (5000), `budgetMs` (30000), `concurrency` (4) and `ignore` prefixes, and findings are decided with `idiom decide`.

### `focus-visible`

- **Catches:** A control whose keyboard focus changes no outline, ring, border, background or shadow. The focus sweep tabs through each state, follows focus into same-origin iframes, and carries on past a focus cycle that lets focus go. When it stops before the end of the page (its stop or time limit, a keyboard trap, or a cycle with a close control that holds focus), coverage reads partial with "reached N of M focusable controls" and why it stopped. When an open modal holds focus (`role="dialog"` or `alertdialog` with `aria-modal="true"`, or a `<dialog>` opened with `showModal()`) and the sweep reached every control in it, the controls behind it are not counted as unreached, and coverage reads ran. Cross-origin iframes cannot be entered; the report lists them under Limitations.
- **Why it matters:** Keyboard users cannot see where they are without a visible focus indicator.
- **Severity:** major.
- **Source:** WCAG 2.2 2.4.7 Focus Visible.
- **Configure or decide:** On by default and needs the probe pass; `checks.focusVisible` sets `enabled` and `ignore` selectors, `checks.probe.skip` also applies, and findings are decided with `idiom decide`.

### `line-length`

- **Catches:** Multiline body paragraphs whose longest rendered text line exceeds the maximum character count (grapheme clusters, including rendered internal spaces). Single-line paragraphs are exempt.
- **Why it matters:** Very long lines are tiring to read and make it hard to find the start of the next line.
- **Severity:** minor; major on a declared `read` surface ([by surface kind](#by-surface-kind)).
- **Source:** WCAG 2.2 1.4.8 Visual Presentation (AAA), which recommends at most 80 characters; the default allows 90.
- **Configure or decide:** On by default; `checks.lineLength` sets `enabled` and `max` (default 90), and findings are decided with `idiom decide`. Recapture older saved observations to replace their width-based estimates with measured rendered-line counts.

### `orphan-word`

- **Catches:** Headings and button labels whose last line holds a single short word, per viewport. Only words whose own text is painted and not clipped away by an ancestor count, and a stranded word that leaves no ink in the captured screenshot is skipped (counted in coverage as not visible in the captured screenshot). Inline buttons running through copy (for example `role="button"` sentences) are not labels, like inline links. The crop shows the measured text block.
- **Why it matters:** A lone word on the last line makes a heading or label look unbalanced.
- **Severity:** minor.
- **Source:** Craft convention: typographic orphans weaken short display text.
- **Configure or decide:** On by default; `checks.orphanWord` sets `enabled` and `maxChars` (default 7), and findings are decided with `idiom decide`.

### `image-distortion`

- **Catches:** Images drawn with `object-fit: fill` more than the tolerance out of their natural aspect ratio and by at least 1px on either axis after the best proportional scaling; SVG is exempt.
- **Why it matters:** Stretched or squashed images look broken and distort people and products.
- **Severity:** major.
- **Source:** Craft convention: images keep their natural proportions.
- **Configure or decide:** On by default; `checks.images` sets `enabled` and `distortionTolerance` (default 0.03), shared with `broken-image`. The 1px floor is fixed and applies to existing captures without recapture. Findings are decided with `idiom decide`.

### `broken-image`

- **Catches:** Visible images that failed to load or decode and render as broken images.
- **Why it matters:** A broken image leaves a hole in the page and signals neglect.
- **Severity:** major.
- **Source:** Craft convention: every image on the page should load.
- **Configure or decide:** On by default; `checks.images` with `enabled: false` turns it off together with `image-distortion`, and findings are decided with `idiom decide`.

### `layout-shift`

- **Catches:** Cumulative layout shift during load above the maximum, naming the elements that moved. When the capture recorded a load timeline, it also names the late-arriving content (inserted, removed or resized) behind the largest shift, with its measured size, and the fix reserves that space.
- **Why it matters:** Content that jumps after load makes people lose their place or click the wrong thing.
- **Severity:** major (a "feel" law: content never moves under the reader).
- **Source:** Core Web Vitals: Cumulative Layout Shift, where 0.1 or less is good.
- **Configure or decide:** On by default; `checks.layoutShift` sets `enabled` and `max` (default 0.1), and findings are decided with `idiom decide`. Older captures without a load timeline keep the previous text; recapture to get the cause.

### `interaction-shift`

- **Catches:** Content displaced by at least 4px after a probe click or web step, without animation, because content was inserted, removed or resized, outside what the action changes (the control, its `aria-controls` targets, and a local container of what it inserted or removed). Content that arrives more than 500ms after input (async data, lazy images, banners) is reported even inside that region, because the reader had already started reading it. Not a shift: scrolling, sorting or filtering rows within a list, gradual (animated) movement, overlays that displace nothing, pinned content that stays put on screen, containers that collapse to nothing, movement entirely outside the viewport, and, within 500ms, the panel the control opens, closes or dismisses, including a recorded DOM ancestor whose control overflows its measured box or that the action hides without removing it, and a container beside the clicked one that the action collapses (a sidebar toggle), when the clicked container and its content close up exactly the space released (whether it snaps is the transition rules' concern). Also within 500ms: the region a control expanded (its `aria-expanded` went to true without `aria-controls`; the appeared element closest to it in the DOM, recorded only when that is unambiguous), and inline validation it raised (fields in its form marked `aria-invalid`, the messages they reference and the form's live regions). Anything else the same click inserts, such as a banner elsewhere, is still reported. Descendants of newly inserted or removed and replaced content are new content even when their selectors are reused, and so are the members of a list whose results were taken out and re-rendered in the same batch (filtering, re-rendering). A placeholder swapped for content in its own slot (a spinner replaced by results) is not a re-rendered list: what it pushes is still reported. Attribution requires a cause that changes space in the direction of the movement and can account for its distance; a shrinking label cannot explain a downward jump. Inserted and removed slots allow for gap or margin outside their measured rectangle; resize deltas use tighter rounding slack. A chain of pushes, such as table columns widening one after another, is one finding named after the first cause. Probe clicks and replays measure real layout scrollbars while saved state captures keep their existing hidden-scrollbar environment. Scrollbar removal/addition attribution requires an actual gutter-width change and excludes stable gutters and right-side padding or margin compensation. Scrollbar-cause findings are currently withheld: the public precision gate (at least 80% with five findings) has not been met; measurements and attribution remain available in action timelines. This also prevents the same scrollbar movement from being attributed to an unrelated insertion. Each finding names the cause, the distance and direction, the time after input and up to five moved elements, ranked by area times distance, and its fix is generated from the measured size: reserve the height or aspect ratio, render a skeleton at the final size, overlay instead of pushing, or reserve the scrollbar's space.
- **Why it matters:** Content that jumps after you act makes you lose your place or click the wrong thing, and agents that only see static screenshots never notice it.
- **Severity:** major (a "feel" law: content never moves under the reader).
- **Source:** Craft law over the action timeline. Core Web Vitals deliberately exempts shifts within 500ms of input; this rule does not, because the shifts people complain about are the ones they cause.
- **Configure or decide:** On by default; `checks.interactionShift` sets `enabled` and `minDistance` (default 4px). The 500ms late boundary is fixed. Runs captured before action timelines need a recapture. Findings are decided with `idiom decide`.

### `design-drift`

- **Catches:** A state whose render departs from its declared intended design. Against an HTML design or a live reference site: size, position, gap, radius, border, typography, color or text drift on matched elements; matched siblings in a different order (one `order` finding naming the region and both sequences); a control or control group that is a different kind of component than the design's (one `variant` finding naming the role, the selection-state attribute such as `aria-checked` against `aria-pressed`, or a drawn container such as a track on one side only; a native checkbox, radio or option counts its checked or selected state as `aria-checked` or `aria-selected`); the selected item's fill and text color, compared between the two selected items when a different item is selected; matched labels that differ only in capitals (`label-case`) or in wording (`label-text`: a button, heading, description, or a field's label or placeholder); one `text-inventory` finding per region (a landmark or its outermost card) listing the text and control names the design shows and the app doesn't, and the reverse, in place of a missing or extra finding for each; a control that is not the design-system component an HTML board names for it, or is that component in another variant or size (one `component` finding, such as `board: Button neutral icon-sm; build: no Button`; only for components mapped in `design.appComponents`); a paired control whose icon, icon size (beyond 1px), tooltip or accessible name differs from the one the HTML design or reference site draws (one `control-facts` finding per fact, such as `button "Align left": icon size: board "14×14"; app "16×16"`, with `none` when the app lacks the fact; facts the design does not state are not compared, and a changed name already reported as a label is not repeated); and other design content missing from or extra in the app, such as an image or an unnamed control. Names pair even when their capitals differ. A Figma design reports text, missing and extra layers one by one. Against a design image (PNG, JPEG, WebP): visibly changed regions after alignment, naming the app elements they cover. Each is shown as labeled design and app crops. A reference that did not render (a script or stylesheet that failed to load, an uncaught error, or one of its declared `steps` that failed) gets one finding naming the first cause, such as `script 404 ./support.js`, and the app is not compared with it.
- **Why it matters:** The screen people get should be the one that was designed, and small drift adds up across a product.
- **Severity:** minor for measured drift, copy, capitals, control facts, extras, image regions and the right component in another variant or size; major for a different order or component variant, for a control that is not the component the board names, for a reworded heading or primary action, for a `text-inventory` whose design-only text includes a heading, label or control name, when a declared scale step is crossed, when controls, headings, main content or its illustrations are missing, or when the design reference did not render.
- **Source:** Craft convention: the built screen matches its intended design.
- **Configure or decide:** Opt-in per state through `design` (or `idiom design add`); `checks.designDrift` sets `enabled`, the common `tolerance` and per-property overrides, `fontWeight`, `color`, and `allowConsole` (text of board errors that do not mean it failed to render); `design.appComponents` says how the app marks each design component (without it, board components are listed and not judged), and `design.componentMarkers` how a board names them ([guide](design-compare.md#check-design-system-components)); and findings are decided with `idiom decide`.

### `loading-state-missing`

- **Catches:** An action whose visible result waits on a fetch or XHR request but shows nothing while that request is pending. The interaction probe replays each probe click and web step that sent requests with those responses held for `checks.loading.delayMs`, as a slow network would. It reports when nothing indicates pending work within `checks.progressWithinMs` and the page changes only after a response. Pending work means a spinner or progress bar, `aria-busy`, a skeleton or placeholder, a status or live-region text change, a disabled, busy or pressed trigger, or any visible content change. A class, data or style change on content that remains hidden (including through an ancestor) is not feedback, nor is removing already hidden content. Reveals and disappearance of previously rendered content still count. A client-side route change is judged only by indicators, progress text, a disabled trigger and changes inside the main region; a highlighted nav link or route announcer does not count. Carousels and tickers are never feedback and never a change after the response: subtrees marked as carousels, slides, marquees or autoplay (by ARIA, attribute or class name), subtrees seen changing before the action, and subtrees that change on a regular period of their own during the replay (a timer in step with the click or the response is the action's own and still counts). The finding names the trigger, the requests and the measured silent time. Not reported: full-page document navigations (the browser shows progress; coverage notes them once as "main-frame document navigation"), requests whose response nothing visible waits on, and declared `longRunning` steps that `progress-affordance` judged. A web step's held replay depends only on the steps through it, so it runs once per flow and every state reached through those steps receives the same evidence.
- **Why it matters:** Locally every response is instant. On a real network, a click that shows nothing for a second reads as broken, and people click again or leave.
- **Severity:** major.
- **Source:** Usability heuristic: visibility of system status.
- **Configure or decide:** `checks.loading.delayMs` sets the hold (default 1500ms; it must exceed `checks.progressWithinMs`, default 1000ms); the interaction probe must run. Skeletons whose swap displaces content are left to layout rules reading the same timeline. Findings are decided with `idiom decide` or a `.idiom/rules.json` override.

### `double-submit`

- **Catches:** A trigger that stays enabled while its non-safe request (POST, PUT, PATCH, DELETE) is pending, where activating it again issues a duplicate of that request. During the held replay Idiom activates the trigger a second time; the duplicate is observed at the route layer and aborted, never sent. A request nothing visible waits on (a beacon) is not reported.
- **Why it matters:** A double click or an impatient user submits the same order, message or payment twice.
- **Severity:** major.
- **Source:** Usability heuristic: error prevention.
- **Configure or decide:** `checks.loading.delayMs` sets how long the request is held, and `checks.progressWithinMs` sets when the second activation is tried; the interaction probe must run. Findings are decided with `idiom decide` or a `.idiom/rules.json` override.


### `error-state-missing`

- **Catches:** A response-gated fetch/XHR action that silently returns to rest after a locally injected failure. New or changed alert/status/live-region text, relevant aria-invalid, generic failure copy, or a meaningful visible result prevents a finding. Full-page navigation, beacons and independent/optimistic results are excluded. A handled failure or a usable action-related retry suppresses both failure rules.
- **Why it matters:** A silent failure makes people assume their action worked.
- **Severity:** major; enabled by default.
- **Source:** Usability heuristic: visibility of system status and recovery from errors.
- **Configure or decide:** `checks.failure.mode` is `status` (default) or `network`; `status` defaults to 500 (400–599); `feedbackWithinMs` defaults to 2000ms. The probe replays at most six actions per state within the shared probe/quick budget. Matched requests terminate locally without reaching the server; every other request retains the probe guard. Findings link the failure-replay timeline and filmstrip. Old captures require recapture. Use `idiom decide` or `.idiom/rules.json` overrides for decisions.

### `retry-blocked`

- **Catches:** After a locally injected failure and a complete recovery window, the activated trigger remains disabled, busy, hidden or inert, a pending indicator remains, or the main/action region lost its content. A visible failure message or a usable action-related retry suppresses the rule; initially empty content and replaced usable triggers are excluded.
- **Why it matters:** People need a way to recover without reloading the page.
- **Severity:** major; enabled by default.
- **Source:** Usability heuristic: user control and recovery from errors.
- **Configure or decide:** Shares `checks.failure` and the bounded replay scheduler with `error-state-missing`. The default recovery deadline is 2000ms after the last injected response. Interrupted or truncated windows cannot prove absence. Old captures require recapture. Findings name the requests and stuck UI, with timeline/filmstrip evidence and a measured recovery fix. Use `idiom decide` or `.idiom/rules.json` overrides for decisions.

### `nested-border`

- **Catches:** An element with a visible border on all four sides that contains, within 4px on every side, exactly one descendant with its own visible border of a different corner radius or border style, with nothing else painted between them (no fill, border, shadow or text on the wrappers in between or beside it). Concentric corners (the outer radius less the gap) and two pills count as the same shape. Outlines and box shadows, including focus rings, are not borders, and borders colored by a `:focus` or `:focus-within` rule are skipped.
  It also catches a *selected* choice that shows two rings: an element marked selected (`aria-selected`, `aria-checked` or `aria-pressed` set to `true`, a `checked` attribute, or a class token such as `is-selected`, `active` or `current`) with a border on all four sides, around exactly one bordered image, picture, video, canvas, svg or `role="img"` (or a text-less bordered wrapper around one). Here distance, shape and other content inside the choice do not matter: the selection ring and the media's own border paint as two concentric rings. A selected choice holding two or more bordered media, or media without a border, is not reported, and focus-sourced borders are still skipped.
- **Why it matters:** Two frames that nearly coincide read as one doubled, mismatched edge, typically a wrapper rule (`.palette button { border: … }`) also matching a component that draws its own. On a selected tile the photo's own border sits inside the selection ring, so the choice reads as framed twice.
- **Severity:** minor.
- **Source:** Craft convention: one edge per surface.
- **Configure or decide:** On by default; `checks.nestedBorder` sets `enabled`, and findings are decided with `idiom decide`. Border style is compared only in captures that record it; recapture older runs.

### `parent-selection`

- **Catches:** A button-like or link-like element (its own fill or four-sided border, link styling, or a pointer cursor) whose click marks an ancestor as selected (`aria-selected`, `aria-current`, `data-selected`, `data-current`, `data-state` `active` or `selected`, or a `selected`, `active` or `current` class) while neither selection nor focus moves to anything that matches the clicked element: an element with the same accessible name, or one that refers to it through `aria-controls`, `aria-labelledby`, `aria-describedby`, `aria-owns`, `aria-activedescendant` or `for`. Selection on the element itself or inside it, an element with its own selection role (tab, option, radio, checkbox, switch, tree item, grid cell, row), a click inside a `label`, a click that navigated or opened a popup, and a wrapper that holds nothing but the clicked element (`<li class="active"><a>`) and is less than twice its size are not reported. Besides the controls the probe clicks anyway, a selection pass clicks links and look-alike controls that sit inside a selectable container (a focusable block, or one carrying a selection attribute, `draggable` or a pointer, move or grab cursor), at most 12 per state, with link navigation suppressed after the page's own handlers ran. Like every probe click, it skips destructive names (delete, remove, publish, pay, …) and, with `respectControlIntent`, elements already selected or acting as drag handles. One finding per selected ancestor names the first clicked element and lists the others.
- **Why it matters:** In a page editor, a navigation link or call to action that selects the whole navigation block looks like a working click, but the person cannot select or edit the thing they pointed at.
- **Severity:** major.
- **Source:** Craft convention: a click acts on what was clicked.
- **Configure or decide:** Needs the interaction probe, on by default (`checks.probe`). Exempt elements with `checks.probe.skip` and decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `selection-outline`

- **Catches:** A selection or focus ring drawn by a separate positioned frame (an absolutely or fixed positioned element with no text and no fill whose only paint is an outline, a zero-blur spread `box-shadow` or a border on all four sides, and whose box matches an element's within 8px) that runs across an open menu, listbox, popover, non-modal dialog, `aria-expanded` panel or open `<details>` panel more than 4px inside its edge, when the popover is stacked above the framed element and the frame is stacked above the popover. Stacking is read from hit testing where both elements are hit-testable, otherwise from the top layer and CSS stacking contexts; a case it cannot judge is left out and named in coverage. An element's own outline, ring or border is never reported: it paints beneath a popover stacked above the element. Rings of the control that opened the popover are left to `idiom:popover-covers-control`. Popovers the probe opens are judged in their revealed state.
- **Why it matters:** A selection frame that cuts through an open dropdown draws a line across the menu's items, so the editor looks broken exactly where the person is choosing something.
- **Severity:** major.
- **Source:** Craft convention: an open popover sits above the surface it opened from, chrome included.
- **Configure or decide:** On by default. Revealed states follow `checks.probe.disclosures`; decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `disabled-highlight`

- **Catches:** A menu or listbox row marked disabled (`aria-disabled="true"`, a `disabled` attribute, or a disabled control inside the row) whose background or text color changes under the pointer to exactly the highlight an enabled row in the same menu takes. The probe hovers up to three disabled rows and the first enabled row of each menu it opens, waiting at most 250ms for transitions; a disabled row with its own distinct highlight, or no highlight, is not reported. Pointer highlights that libraries set on hover (`data-highlighted`, `aria-activedescendant`) are covered; the pressed `:active` state is not sampled, so a disabled row is never pressed.
- **Why it matters:** A row that lights up like the others looks clickable, so people try it and nothing happens.
- **Severity:** minor.
- **Source:** Craft convention: disabled rows don't respond.
- **Configure or decide:** Needs the interaction probe (`checks.probe`, on by default); only menus the probe opens are sampled, not lists that are always visible. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `brief-mismatch`

- **Catches:** A decided design brief's acceptance criteria that the built UI breaks. A criterion may carry assertions tied to a flow state and a selector: a size (`width`/`height` as pixels or a `{min,max}` range), the same size as a reference element (`sameSizeAs`), containment inside another element's rectangle (`within`), visible at rest on touch viewports (`visibleWithoutHover`), no layout shift outside the element when it is hovered (`stableOnHover`), or a minimum contrast ratio (`minContrast`). Each failing element is one finding naming the brief, the criterion and the measured values, for example `.drawer-item height 100, expected 56 (tolerance 1)` or `.drawer-item .pin extends 44px below .tile`. A subject, reference or container that matched nothing is a mismatch. An assertion that cannot be measured (a capture older than the brief, an invalid selector, no touch viewport, no hover probe reaching the element, no match with a painted foreground) is not a finding; coverage lists it with the reason. Only decided briefs are judged, and not when the decision was "don't build it" or chose an option other than the one the criteria were written for.
- **Why it matters:** The shipped UI contradicts what the requester decided. A build that doubles a drawer's height can pass every other check, and only the brief's own criteria would have failed it.
- **Severity:** major.
- **Source:** Project declaration: the assertions on a decided brief's acceptance criteria.
- **Configure or decide:** Add assertions to criteria in `.idiom/briefs/<slug>.json` with `idiom brief record`; decide findings with `idiom decide`; re-decide or supersede the brief to change the contract. Changing an assertion reopens the findings decided against it; an unchanged assertion keeps its decisions. Recapture after recording a brief so its selectors are measured.

### `popover-dismissal`

- **Catches:** A popover, menu or dialog the probe opened that stays open after Escape, after a click on an empty, non-interactive point outside it and its trigger, or after a click inside a visible same-origin or `srcdoc` iframe on the page (`idiom:popover-not-dismissed`). The probe tests what a click opens through `aria-expanded`, `aria-controls` or `aria-haspopup`, and native `popover` and `<dialog>` openings; it presses Escape first, then clicks outside, then clicks into the iframe, reopening the panel between tests. Only overlays are tested: a panel in the top layer, positioned (`absolute` or `fixed`), or with a `menu`, `listbox`, `dialog` or `alertdialog` role. An in-flow panel that pushes content down, such as an accordion section, is not a popover and is not tested, and neither is `<details>`. An iframe-click failure names the iframe. Alert dialogs (`role="alertdialog"`), dialogs matching the flow's `explicitDismiss`, and `<dialog closedby="none">` or `closedby="closerequest"` are exempt from the outside and iframe clicks, not from Escape. Cross-origin iframes, hover-opened menus and touch gestures are not tested.
- **Why it matters:** A panel that ignores clicks elsewhere or Escape traps people: it covers the page until they find its own trigger again. Clicks into an embedded canvas or preview are the easiest to miss, because the parent page never sees them.
- **Severity:** major.
- **Source:** WAI-ARIA Authoring Practices menu button and dialog patterns (Escape closes); craft convention for closing on outside clicks.
- **Configure or decide:** Needs the interaction probe (`checks.probe`, on by default) with disclosures on (`checks.probe`'s `disclosures`). Mark modals that intentionally need an explicit action with the flow's `explicitDismiss` selectors. At most 12 overlays per state are tested, inside each control's probe budget; the rest are reported as not reached in probe coverage. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `focus-return`

- **Catches:** Escape closed a popover, menu or dialog the probe opened, but focus did not return to the control that opened it (`idiom:focus-not-returned`): it went to the page body or to an unrelated element. Focus counts as returned when it is on the trigger, on an element that references the panel through `aria-controls` or `aria-owns`, or anywhere but the body when the trigger itself is gone. When focus was neither on the trigger nor in the panel before Escape, the probe focuses the trigger first, as a keyboard user's focus would be.
- **Why it matters:** Keyboard and screen-reader users lose their place and have to tab from the top of the page again.
- **Severity:** minor.
- **Source:** WCAG 2.2 success criterion 2.4.3 Focus Order; WAI-ARIA Authoring Practices menu button and dialog patterns.
- **Configure or decide:** Measured by the same dismissal pass as `popover-dismissal`: needs `checks.probe` with disclosures on, and shares its limit and budget. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `spacing-target`

- **Catches:** Ordered border-box gaps outside an authored target and its inclusive tolerance, between two selectors or consecutive visible direct children within each container.
- **Why it matters:** A layout can drift from intended spacing while remaining internally consistent.
- **Severity:** major by default; configurable through project rule overrides.
- **Source:** Project declaration: explicit spacing targets measured at capture time.
- **Configure or decide:** Declare `checks.spacingTargets`; override `idiom:spacing-target` in `.idiom/rules.json` or use `idiom decide`. Missing, invalid or ambiguous matches disclose unavailable coverage; recapture older evidence or after changing targets.

### `detached-flyout`

- **Catches:** A successfully opened disclosure panel whose nearest edge is strictly more than 24px from its trigger. Distance is Euclidean for diagonal separation; touching or overlapping rectangles have zero separation. The finding includes the measured pixel distance and nested disclosure name.
- **Why it matters:** A panel far from its opener is hard to associate with the action that revealed it.
- **Severity:** minor.
- **Source:** Craft convention: disclosure content stays near its trigger.
- **Configure or decide:** Needs successful interaction-probe geometry, captured while the panel is open. Recapture stored runs without this evidence; missing or timed-out geometry is unavailable, not a passing measurement. The 24px threshold is fixed; decide findings with `idiom decide` or override them in `.idiom/rules.json`.

### `disclosure-affordance`

- **Catches:** A disclosure trigger (a control whose `aria-expanded` toggles from false to true, or a `<details>` summary) where nothing inside or next to it looks different collapsed and expanded (`idiom:disclosure-affordance`). The probe reads the trigger just before its click and again once the opening is confirmed: graphics inside it (SVG geometry, images, background or mask images, one- or two-character glyphs such as ▸ or +), its own `::before` and `::after`, and an adjacent non-interactive sibling within 8px. Each graphic's shape, composed transform and visibility are compared. A rotated chevron, swapped plus/minus, an icon that appears or disappears, a native `<details>` marker or a change in the trigger's own text ("Show details" to "Hide details") all pass. Color changes alone do not count. Menu buttons whose label says what they open are exempt: a text-only trigger that advertises a popup (`aria-haspopup`, such as "Sort" or "File"), a text-only trigger named "More", "Menu", "Options" or "Actions", and an icon-only popup trigger with such a name (a ⋯ button labeled "More options"). So is a help toggletip whose whole visible text is a help glyph (`?`, `ⓘ`, `ℹ`), which already says it reveals an explanation. A text-only expander that reveals content in place, such as a "Settings" section, is not exempt.
- **Why it matters:** Without an indicator, people can't tell that an item has more below it or that it is open. They find the content by accident or not at all.
- **Severity:** minor.
- **Source:** WAI-ARIA Authoring Practices disclosure pattern: the expanded state is shown visually as well as programmatically.
- **Configure or decide:** Needs the interaction probe (`checks.probe`, on by default) with disclosures on (`checks.probe`'s `disclosures`). Captures from before this check have no indicator readings and report it unavailable; recapture to pick it up. Decide findings with `idiom decide` or a `.idiom/rules.json` override.

### `opener-cannot-close`

- **Catches:** A control that opened a panel, where a second click on the same control leaves the panel open and no close control sits within 24px of where the control was (`idiom:opener-cannot-close`). After the dismissal tests, the probe reopens the panel if needed and clicks the opener again at its original position. It only clicks when the opener is still visible at the same place (each edge within 4px) and is what a click there would hit. A covered or moved opener, or a modal panel (`aria-modal="true"` or a modal `<dialog>`), is recorded as not tested and never reported. A close control is any visible control within 24px of the opener's original box named close, dismiss, hide, collapse, cancel, done or back, an `×`, one with `aria-expanded="true"`, or one whose `aria-controls` names the panel. Disclosure triggers are tested, and so are plain controls that open a dialog or popover; `<details>` toggles natively and is skipped.
- **Why it matters:** People close things the way they opened them. A logo or menu button that opens a drawer but ignores the next click leaves them looking for another way out.
- **Severity:** minor.
- **Source:** Craft convention: a toggle closes what it opened.
- **Configure or decide:** Measured by the interaction probe (`checks.probe`) with disclosures on, inside each control's probe budget. At most 12 panels per state are re-clicked; the rest are counted as not reached in probe coverage. Captures from before this check report it unavailable; recapture to pick it up. Decide findings with `idiom decide` or a `.idiom/rules.json` override.

### `icon-meaning`

- **Catches:** One icon that stands for two or more different things across a flow's states (`idiom:icon-meaning`). Capture fingerprints the single icon of each interactive control: an SVG by its `viewBox` and shape geometry (paths, circles, rects, lines, polygons, and `<use>` references resolved), an icon font by its glyph and font family. Color, class and size are ignored, so the same shape in two colors is one icon. Controls whose icon is their only visible content count, and so do leading icons on controls that are not disclosures. Trailing icons (row chevrons, external-link arrows, dropdown carets) and icons on disclosure triggers with text are affordances, not meanings, and are skipped. Two controls mean the same thing when their accessible names share a meaning word after case, stopwords, numbers, plurals and a small synonym table ("Close" and "Close panel", "Dismiss" and "Close"); same-named controls are split when the probe saw both clicked and their effects share nothing. Repeated identical controls, such as "Delete" on every row, count once. The finding is reported once per icon, on the first state that carries it, and lists each meaning with the states it appears in, including probe-opened panels.
- **Why it matters:** When one icon means "collapse panel" in one place and "3-column layout" in another, people can't learn what it does and hesitate every time they see it.
- **Severity:** minor.
- **Source:** WCAG 2.2 success criterion 3.2.4 Consistent Identification.
- **Configure or decide:** Runs on every capture; it does not judge whether an icon suits its meaning, only whether it keeps one. Captures from before icon fingerprints report it unavailable; recapture to pick it up. Decide findings with `idiom decide` or a `.idiom/rules.json` override.

### `empty-frame`

- **Catches:** A visible box at least 48px wide and 24px tall that draws a border, or a background different from the one behind it, with nothing visible inside it: no text, image, icon, form field or focusable element, and no drawn `::before`/`::after`. It is judged per viewport, so a header bar whose only child is hidden above some width is reported at the widths where it is empty, and the explanation counts the children hidden there (`idiom:empty-frame`). Spacers without border or fill, loading placeholders (`aria-busy`, skeleton or shimmer classes, running animations), named graphics (an `aria-label` or `title`, `role="img"`, progress and meter parts), fills drawn by an image, background-only overlays, table cells and boxes inside a control are not reported. Content faded to opacity 0 for a scroll reveal counts as content. When an empty box contains another, only the outer one is reported.
  It also catches an *underfilled* frame: a tile, card or option whose only content is one image, picture, video, canvas, svg, `role="img"` or image-drawn box, much smaller than the frame and pinned to one side, so most of the frame sits empty (a 28×28px photo at the left of a tile stretched to its grid column). All of these must hold:
  - The frame is a choice (`button`, `label`, `a[href]`, or role `option`, `radio`, `button`, `tab`, `checkbox`, `switch`, `menuitemradio` or `gridcell`), or one of at least two framed siblings sharing its tag and `class`.
  - It draws a border on all four sides or a fill different from what is behind it, is at least 64px wide and 32px tall, and is no wider than 60% of the viewport. Header, nav, footer, banner, navigation and toolbar bars are not judged, nor is anything inside `aria-hidden="true"` or a frame drawn by its own background image.
  - It has no visible text, no other focusable element and no drawn `::before`/`::after` beyond the one media element. A labelled option (a photo with its name beside it) is never reported.
  - The media covers at most 35% of the frame's inner box (an empty share of at least 65%), and the widest empty strip beside it is at least half the inner box's size on that axis.
  - On the axis of that strip the media's centre sits more than 10% of the inner size (at least 2px) off the frame's centre. Media centred on both axes is a deliberate layout (an icon tile) and is not reported; media centred only on the cross axis, like a photo vertically centred but pinned left, is.

  Sibling frames that all do this are reported once, naming the first frame, its media, the empty share and how many siblings match. When underfilled frames nest, only the innermost is reported.
- **Why it matters:** A frame promises content. An empty bar or card reads as broken or still loading, and takes space without telling anyone anything. A tile that stretched while its photo did not reads as a layout that never finished.
- **Severity:** minor.
- **Source:** Craft convention: a drawn container holds something.
- **Configure or decide:** On by default; `checks.emptyFrame` sets `enabled`, and its `ignore` selectors exempt boxes everywhere. Mark a box that a state shows empty on purpose (a drop zone before a drop) with the state's `intentionallyEmpty` selectors; the box and everything inside it is skipped. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `repeated-row-ornament`

- **Catches:** In a list, table, grid, feed, tab list, menu or navigation rail of at least 5 visible items, a chip, badge, icon or status mark that appears on at least 80% of the items in the same position with identical size, colors, text and icon (`idiom:repeated-row-ornament`). It is reported once per collection and decoration, naming the decoration and how many items carry it, such as `repeats on 6 of 6 items`. A decoration whose value differs between items (a status column of Paid and Pending) never counts, and neither does an icon inside a per-row action button such as copy or a row menu. Decorations inside the item's own link count. A rail whose links sit in a list is judged once, as the list.
- **Why it matters:** A mark every item carries tells items apart from nothing. It adds noise to every row and dilutes the marks that do carry meaning.
- **Severity:** info.
- **Source:** Craft convention: per-item marks distinguish items; a fact true of every item is stated once.
- **Configure or decide:** On by default; `checks.repeatedRowOrnament` sets `enabled`. Whether a repeated decoration is wanted is a design call: decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `glyph-over-icon`

- **Catches:** Inside a link, button, tab, menu item or option smaller than 64×64px, a small glyph or badge under 16px (an icon, or a unicode symbol such as an arrow) whose box overlaps another, larger icon's box by more than 25% of its own area (`idiom:glyph-over-icon`). The finding names the control, the glyph and the icon, with the overlap. Numeric count badges (`3`, `9+`), plain status dots and live regions (`role="status"`, `aria-live`) are the usual unread indicators drawn over an icon on purpose and are not reported.
- **Why it matters:** A badge drawn over an icon's corner merges with it, so neither shape reads cleanly at small sizes, and the icon looks damaged.
- **Severity:** minor.
- **Source:** Craft convention: small icons keep clear space; only count and status indicators sit over them.
- **Configure or decide:** On by default; `checks.glyphOverIcon` sets `enabled`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `native-scrollbar`

- **Catches:** A visible element that scrolls (computed `overflow` of `auto` or `scroll`) and whose content overflows, showing the browser's own space-taking scrollbar track inside a styled box (`idiom:native-scrollbar`). The styled box is the scroller or one of its 3 nearest ancestors below `body` with a corner radius above 0, a background image, or a background color that is not transparent and differs from the page's canvas color. The scroller counts as unstyled when its computed `scrollbar-width` and `scrollbar-color` are both `auto` and no author `::-webkit-scrollbar` rule matches it. Capture hides scrollbars in screenshots, so after the state's evidence is saved it shows classic scrollbars for a moment and measures each candidate's track: `offsetWidth - clientWidth` less the side borders (or the height equivalent), at least 1px. One visible, enabled textarea per state is tested in an overflow state: the capture fills it with numbered lines, measures, and puts its value, selection and scroll position back. The document's own scrollbar, `select` and `iframe` are exempt. When a stylesheet cannot be read (cross-origin), scrollbar styling cannot be ruled out and the check reports nothing for that state, with the reason in coverage; so does a browser that cannot show classic scrollbars. Electron captures report the check unavailable.
- **Why it matters:** An operating-system track and gutter inside a rounded card or input breaks its corners and color, and reads as chrome nobody designed.
- **Severity:** minor.
- **Source:** Craft convention: scrollers inside designed surfaces get designed scrollbars, or none that take space.
- **Configure or decide:** On by default; `checks.nativeScrollbar` sets `enabled`. Style the scrollbar with `scrollbar-color`, `scrollbar-width` or `::-webkit-scrollbar`, or decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `browser-default-style`

- **Catches:** Visible links (`a[href]`) whose computed color is the browser's default link blue (`rgb(0, 0, 238)`) or visited purple (`rgb(85, 26, 139)`) and that no author rule or inline style gives a `color`, in a project whose `design.tokensFile` declares a link or accent token (a name with `link` or `accent` as a dash- or underscore-separated part, such as `--accent` or `--color-link`). Reported once per state, with the count and up to 3 example links (`idiom:browser-default-style`). A link set to `#0000ee` on purpose is not reported. Without a tokens file, or with inline `design.tokens` only, links are not judged.
  It also catches a fieldset `legend` notched into its fieldset's border, the browser's default fieldset look, in interface chrome: a visible `fieldset` (not `aria-hidden`, not inside `article` or editable content) whose top border paints, with a first `legend` child that has visible text, is not floated or absolutely positioned, and straddles that top border. Reported once per state with the count and up to 3 example legends. This half needs no tokens file. A borderless fieldset, a floated legend and a visually hidden notch label are not reported.
- **Why it matters:** The default blue is what links look like when nothing styled them; next to a declared accent it reads as an unfinished page. A legend cut into a grey groove is how a fieldset looks when nothing styled it, and it does not match the panel's other section headings.
- **Severity:** minor.
- **Source:** Craft convention: links use the product's link color, not the browser's.
- **Configure or decide:** On by default; `checks.browserDefaultStyle` sets `enabled`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `unused-token`

- **Catches:** Custom properties in the configured `design.tokensFile` whose names suggest browser chrome (`scrollbar`, `selection`, `caret` or `focus`) and that nothing in any captured state uses (`idiom:unused-token`). A token is used when a rule that applies to an element in the page, or an element's inline style, references it through `var()`, directly or through other custom properties. A rule applies when its selector, with pseudo-elements and state pseudo-classes such as `:hover`, `:focus-visible` and `:checked` removed, matches an element. Use is pooled over every state in the run, and each unused token is listed once per run, at the first state. When any stylesheet cannot be read, nothing is reported. Inline `design.tokens` are not judged.
- **Why it matters:** A scrollbar or selection color that was designed but never applied means the browser default still shows where the design said otherwise.
- **Severity:** info.
- **Source:** Craft convention: design tokens that exist are applied.
- **Configure or decide:** On by default; `checks.unusedToken` sets `enabled`. Apply the token, remove it from the tokens file, or decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `hidden-at-rest`

- **Catches:** A state that looks empty because its content never appeared: after the state settles, more than 20% of the text in the viewport, by count of text-bearing elements or by text area, has an effective opacity under 0.1 (its own opacity times its ancestors') or `visibility: hidden` while its layout box is not empty (`idiom:hidden-at-rest`). It is reported once per state, naming both shares, the element most of the hidden text sits under and up to 3 examples. Text that is still animating or transitioning is not at rest and is left out. Exempt, and left out of both counts: content the state declares hidden (below), the contents of a closed `details` element, the target of a control with `aria-expanded="false"`, text inside `aria-hidden="true"` or `inert`, text drawn for screen readers only (the usual clipped 1px patterns), and text hidden inside a positioned layer such as a menu, listbox, tooltip, dialog, popover, toast or an absolutely placed slide. Scroll reveals sit in the page's flow; those are what this rule is for.
- **Why it matters:** A reveal animation that never fires leaves the content at opacity 0. A person sees a blank page, while every check that only looks at painted text skips the invisible text and passes.
- **Severity:** minor.
- **Source:** Craft convention: content that is present on the page is visible once motion has finished.
- **Configure or decide:** On by default; `checks.hiddenAtRest` sets `enabled`. List content a state keeps hidden on purpose in the state's `intentionallyHidden` selectors; selectors a step waits to become hidden (`waitFor` with `state: "hidden"`) are exempt too. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `edge-text`

- **Catches:** Body text whose rendered text runs closer than 16px to the viewport's left or right edge, or closer than 12px at viewports under 480px wide (`idiom:edge-text`). It is reported once per element, naming the distance on each side and the minimum at that width. Body text is paragraph-like text: not a heading, not inside a link, button, label, form control or navigation, not code, and inside a block with at least 40 characters of text. Exempt: text inside full-bleed media (a `figure`, `picture` or `video`, or a box with a background image, spanning the viewport's width, or a caption placed over a full-width image), text inside a sideways scroller, text drawn for screen readers only, and text already partly off the screen (the overflow rules report that).
- **Why it matters:** Text that touches the screen's edge is hard to read and looks cut off, especially on phones held in a case or with rounded corners.
- **Severity:** minor.
- **Source:** Craft convention: text keeps a margin from the screen's edge.
- **Configure or decide:** On by default; `checks.edgeText` sets `enabled`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `cramped-padding`

- **Catches:** Text inside a bordered or filled box that sits closer than 4px to the box's inner edge (`idiom:cramped-padding`). The box is the nearest one, at or above the text, that draws a border or a fill of its own (a background image, or a background color at least 10% opaque that differs from the one behind it). A filled box counts all four sides; a box with only borders counts only its bordered sides, so text flush with an undrawn side is fine. One finding per box, naming the side and distance of its closest text. The top and bottom are measured a tenth of a line in from the text's line box, so line spacing alone is not mistaken for padding. Exempt: boxes under 24px tall (chips and badges), boxes as wide as the viewport (the edge-text rule covers those), inline highlights, form fields, cells of a collapsed-border table without their own fill, sides a scrolling box scrolls along, and text that overflows its box.
- **Why it matters:** Text pressed against a border reads as squeezed and makes the box look broken.
- **Severity:** minor.
- **Source:** Craft convention: a drawn container gives its content room.
- **Configure or decide:** On by default; `checks.crampedPadding` sets `enabled`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `heading-rhythm`

- **Catches:** A heading whose gap to the block above it is smaller than or equal to its gap to the content below it (`idiom:heading-rhythm`). Gaps are measured between border boxes, rounded to half a pixel, against the nearest visible block in the page's flow on each side, looking past up to 3 wrappers that add no padding, border or fill on that side. Both neighbors must be stacked with the heading in the same column. Exempt: a heading below another heading, a short smaller kicker (an eyebrow, one line of at most 40 characters) above a heading, neighbors inside the heading's own `header` or `hgroup`, headings in controls or navigation, overlapping boxes, and headings with no gap on either side.
- **Why it matters:** A heading groups with the content it introduces. When it sits as close to the section before as to its own, the page's sections blur together.
- **Severity:** minor.
- **Source:** Craft convention: proximity groups a heading with its section.
- **Configure or decide:** On by default; `checks.headingRhythm` sets `enabled`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `type-legibility`

- **Catches:** Text set in a way that is hard to read (`idiom:type-legibility`): body text under 12px; interface text (headings, labels, controls, navigation and short text) under 11px, except superscripts and subscripts; multi-line body text with a line height under 1.2 times its size (`normal` is never reported); justified multi-line body text; a run of capitals longer than 30 characters, whether typed or set with `text-transform: uppercase`; and body text with letter-spacing beyond ±0.1em. Body text is defined as for `edge-text`. Code and SVG text are not judged. Findings group by problem and value per state, so a page set at 11px reports once with a count and examples, not once per paragraph.
- **Why it matters:** Small, crowded, justified, shouted or widely tracked text slows reading and loses people with low vision.
- **Severity:** minor.
- **Source:** WCAG 2.2 success criterion 1.4.8 Visual Presentation (AAA) for line spacing and justification; craft convention for size, capitals and tracking.
- **Configure or decide:** On by default; `checks.typeLegibility` sets `enabled`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `numeric-align`

- **Catches:** A table or list column whose cells are mostly numbers (at least 3 numeric cells and more than half its non-empty cells) set left-aligned or without tabular figures (`idiom:numeric-align`), once per column. Numbers may carry a sign, parentheses, a currency symbol, digit grouping, decimals, a percent sign or a short unit. Dates and times, bare years, ids that start with `#` or a letter, and version strings do not count. A column is left-aligned when its numbers' left edges line up and their right edges do not, or, in a table where the numbers are the same width, when the cells are set `text-align: left` (or `start` in left-to-right text). Figures are proportional when most numeric cells use neither `font-variant-numeric: tabular-nums` nor the `tnum` feature, in a font that is not monospaced. Table columns come from body rows without merged cells; list columns from lists of at least 3 items with the same number of side-by-side children.
- **Why it matters:** Numbers are compared down a column. Left-aligned or proportional digits put units, tens and decimal points in different places, so values are slow to compare and easy to misread.
- **Severity:** minor.
- **Source:** Craft convention: numbers in columns align on the right or the decimal point, in figures of equal width.
- **Configure or decide:** On by default; `checks.numericAlign` sets `enabled`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `ragged-row`

- **Catches:** Cards in one visual row of a repeated collection whose bottoms differ by more than 8px (`idiom:ragged-row`), once per row. A collection is at least 3 visible siblings with the same tag and classes; a card is at least 80×40px and draws a border, a fill of its own or a shadow (itself, or a single child that fills it); a row is the cards whose tops are within 2px of each other, at least 2 of them. Exempt: transformed cards (a raised featured card), grid items spanning more than one row, absolutely placed items, multi-column (masonry) layouts, and rows partly outside a sideways scroller.
- **Why it matters:** Cards side by side read as a set; uneven bottoms make the row look unfinished and pull the eye to the difference.
- **Severity:** minor.
- **Source:** Craft convention: cards in a row share a baseline, usually by stretching to the row's height.
- **Configure or decide:** On by default; `checks.raggedRow` sets `enabled`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `text-occlusion`

- **Catches:** Text whose rendered text is more than 30% covered by an opaque element painted above it (`idiom:text-occlusion`). The capture samples a grid of points across the visible text (3 rows by up to 5 columns per line, at most 30 points) and hit-tests each; a point is covered when the topmost element above the text, or one of its ancestors below their common ancestor, is opaque: an effective opacity of at least 0.9 and a background color at least 90% opaque, a background image, or an image, video, canvas, SVG or frame. The finding names the cover and the covered share. Exempt: covers in another layer (menus, dialogs, popovers, tooltips, fixed bars, large positioned panels), pairs the `element-overlap` rule already reports, translucent scrims, and text below the fold. Covers with `pointer-events: none` cannot be hit-tested and are missed.
- **Why it matters:** Covered text cannot be read, and screenshots of a single state rarely make it obvious which element is in the way.
- **Severity:** minor.
- **Source:** Craft convention: text is never painted under another element. Under the text-setting passes: WCAG 2.2 1.4.12 Text Spacing and 1.4.4 Resize Text.
- **Configure or decide:** On by default; `checks.textOcclusion` sets `enabled`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.
### `state-jump`

- **Catches:** An element present in two states the flow links that moves or changes size by more than 1px between them (`idiom:state-jump`). Linked means a state reached with `from` and its source, or a toggle combination and its base (and two combinations of one base that differ by one toggle), at the same viewport and color scheme. Elements are matched by role and accessible name, or, when a name is missing, repeated or changed (a trigger that reads "Open menu" then "Close menu"), by an identical stable selector on the same tag. The control that changed the state is included: a logo that opens a drawer and shrinks from 28×28 to 24×24 is reported. A state reached by a step that sends a request is observed after the response has arrived and rendered (the responded phase), so a submit button that shrinks or wraps once a done message appears beside it is reported against its rest state. The same state is also observed while those requests are pending: when one of the state's own clicks, key presses, fills or selects sends a same-site fetch or XHR request, capture observes the quiet page just before that step, holds the request unanswered, observes the page once it is otherwise quiet, screenshots it, then releases it (the pending phase). Each pending phase is compared with the page as it was just before its own step, so UI an earlier step opened (a panel a later step closes) is not reported as a jump. States without `from` get the pending phase too. Capture screenshots the page just before each held step, and every pending finding attaches that screenshot and the pending one, with before and during crops, so the before picture is the page the boxes were measured on. A state gets at most 3 pending phases, and its last click or key press (its submit) is always one of them. A button whose label becomes "Saving…" and widens is reported against the page just before its step, as a finding separate from any responded-phase one, worded `between the page just before step 2 (click on #save) and "saved" while its request is pending`; an earlier step's phase is worded "while the request its fill on `#name` sent is pending". A change still there once the response has rendered (the element is unchanged between the pending and finished observations) is a lasting change. In a `from` state it is left to the finished state's comparison and never reported as pending, whatever earlier steps did. A state without `from` has no such comparison, so its lasting change is reported once in the pending phase, against the page just before the step, and says it stays once the response has rendered. A jump two phases share is reported once. Captures older than the rest screenshot attach a `from` state's source screenshot instead, without a before crop. When a pending phase cannot be observed, the coverage note names the reason: the page never settled while the request was held, or the observation did not finish within its allowance (5 s plus 1 ms per element on the page, at most 20 s) and was cancelled before the request was released (stopping it never touches the page's own scripts), or no observation could be taken just before the step (older captures: recapture). When the page scrolled between the states (a click on something below the fold scrolls it into view), an element counts as moved only if it moved both on screen and in the page, so neither fixed chrome nor scrolled content reads as moved; captures that predate the recorded scroll offset estimate it from the shift most matched elements share. Elements that move together by the same amount are one finding, naming the first three; each resized element is its own finding, outermost only. The finding shows both boxes and attaches both states' screenshots (for a pending-phase finding, the before screenshot and the pending one).
- **Why it matters:** Opening a panel or switching a toggle should change what was asked for. A button that shrinks when its label turns to "Saving…", or a section that pushes everything below it down, moves things a person was about to read or click. When the button you just pressed slides away or shrinks, the next click misses, and the interface feels unsteady.
- **Severity:** minor.
- **Source:** Craft convention: an element should not move when an unrelated part of the screen changes.
- **Configure or decide:** List elements a state moves or resizes on purpose in that state's `intendedChanges` selectors; they and their descendants are skipped for that pair (the state does not pass the list on to states reached from it). The list applies to the pending phase too. States without `from` or toggles are compared only in their pending phases. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `control-gap`

- **Catches:** Two parts set side by side inside one inline control whose painted ink sits closer than 4px (`idiom:control-gap`). A control is a button, link button, tab, menu item, option or switch; a chip or pill (an `inline-flex`, `inline-block`, `inline-grid`, `flex` or `grid` box at most 40px tall and 480px wide that draws a border or its own fill, with no heading or form field inside); or any item at most 40px tall directly inside a toolbar or menubar. Its parts are text runs (text that flows together in one block, so words of one label are one run and a space between them is never measured), icons (`svg`, `img`, `canvas`, `picture`, `role="img"`) and nested controls, each measured as one piece. The gap is the horizontal distance between the ink of neighbouring parts on the same row, rounded to half a pixel so two captures agree. The finding names the control, both parts and the measured gap. Gaps of 12px and more, and overlaps of more than 1px (the overlap rules cover those), are not recorded. Exempt: segmented groups (two nested controls inside a tablist or radiogroup, or sharing one drawn track), joined groups (two drawn nested controls touching with square facing corners), keycaps (both parts inside a `kbd`, so ⌘ K stays tight), affixes (a symbol of one or two characters next to text, such as `$` or `%`), links set inline in running text, and anything hidden, inert or marked `aria-hidden`. An icon separated from its label only by a space measures the space, about 3.5px at a 13px button font, so it is reported at the default minimum: put the room in the layout (`gap`, a margin) instead.
- **Why it matters:** A chip that reads `↑18←6`, with its reset × touching the 6, is two numbers and a button the eye cannot pull apart. The box-to-box gap rules measure separate elements, so they cannot see text and buttons crammed together inside one control.
- **Severity:** minor.
- **Source:** Craft convention: the parts of a control keep a visible gap between them.
- **Configure or decide:** On by default; `checks.controlGap` sets `enabled` and `min` (CSS px, 0 to 12, default 4). `min` applies when checks run, so changing it needs no recapture; turning the scan on does. `checks.controlGap.scopes` (`name`, `selector`, `min`) sets a minimum for controls inside a surface; the strictest scope holding the control wins, and its finding cites the law. Adding a scope needs a recapture. `idiom learn` writes a scope from a director's law such as "nothing in a toolbar sits closer than 4px". Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `negative-spacing`

- **Catches:** A negative `letter-spacing` or `word-spacing` computed on painted interface text (`idiom:negative-spacing`): text inside a control (as `control-gap` defines it), a label, a navigation region, a menu, listbox, tablist, toolbar or tooltip, or a link that is not set inline in running text. One finding per element and property, at the outermost element that carries the same value, naming the selector and the value in px and em, so a chip whose children inherit its `word-spacing: -2px` is reported once, at the chip. The `word-spacing` merge crosses font-size changes, so a chip whose count badge is set at another size is still one finding; a `letter-spacing` merge stops where the font size changes, because each size is judged on its own. A negative `letter-spacing` on text whose own computed font size is at least `displaySize` (default 20px) and no tighter than `displayTracking` (default −0.03em) is display tracking, standard practice on large type, and is not reported; below that size, or tighter than that range, it still is. Each element is judged by its own computed size, so an anchor that inherits a heading's tracking is judged like the heading, and a smaller child is reported on its own. Negative `word-spacing` is reported at every size, since it changes the gaps between words rather than tracking letters. Page content (paragraphs, headings, links inside running text) is out of reach by default, since tight tracking on a headline is a deliberate typographic choice; type-legibility still reports letter-spacing beyond ±0.1em on body text.
- **Why it matters:** Squeezing the spacing of a label is how a control gets pushed under a width cap: words and numbers run together, and the text no longer reads as the typeface was drawn. In a control it is almost never a type decision, and it hides the real problem (the control is too narrow).
- **Severity:** minor.
- **Source:** Craft convention: interface text keeps the spacing its typeface was drawn with.
- **Configure or decide:** On by default; `checks.negativeSpacing` sets `enabled`, `scope` (`interface`, the default, or `all` to judge every painted text), `include` (selectors whose text is judged whatever the scope) and `ignore` (selectors never judged; ignore wins), `displaySize` (computed font size in px from which tight letter-spacing counts as display tracking; default 20) and `displayTracking` (the tightest exempt letter-spacing in em, from -1 to 0; default -0.03; `0` turns the exemption off). The Idiom design floor states the law and its display exception in words; when the project sets `checks.negativeSpacing`, the craft brief (`idiom context`) also states it with the configured values. `idiom learn` turns "never use negative word-spacing on chrome text" into this configuration: it enables the check, sets `scope: "all"` for laws about any text, and adds the named surface to `include`. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `toolbar-layout`

- **Catches:** A toolbar whose controls do not sit on one row, are not vertically centered together, or include one control whose chrome differs from all its siblings. A toolbar is every rendered `role="toolbar"` plus every element `checks.toolbarLayout.selectors` names; hidden, inert, `aria-hidden` and visually hidden toolbars are skipped. Its items are its direct children (a `display: contents` child counts through its own children); hidden, zero-size, `aria-hidden` and absolutely or fixed positioned children (popovers, tooltips) are not items, and separators are. Items group into rows by vertical overlap (at least half the shorter box). Three rules: `idiom:toolbar-wrap` (major) when the items sit on more than one row, naming the toolbar, the items on the later rows and the toolbar's height against its single-row height (row 1's line box plus the toolbar's vertical padding and border); `idiom:toolbar-off-centre` (minor) when an item's vertical centre is more than 1px from its row's reference centre, the centre most items on the row share within the tolerance, or the midpoint of the row's line box when no centre is shared by more items than any other, naming the item and its signed offset ("2px high", "3px low"); and `idiom:toolbar-odd-control` (minor) when, among at least three controls, one control's border, radius or height differs while all the others agree, naming the property, the odd control, its value and the siblings' value. Controls are the outermost buttons, links, form fields and button-like roles inside the items. Exempt from the chrome comparison: segmented groups (controls inside a tablist or radiogroup, or two or more controls sharing one drawn track) and controls inside a nested toolbar, which is measured on its own. Radius is compared only on controls that paint a box (a visible border or a background), and height only on controls that are themselves items, so the × inside a chip is compared on border and radius but not height. Heights within 1px are equal. A vertical toolbar (`aria-orientation="vertical"` or a column flex direction) is compared on border and radius only.
- **Why it matters:** A selection toolbar that breaks onto a second row at a narrower editor width, with icons pinned to the top while a label sits in the middle and one close button wearing a border no sibling has, reads as broken: the controls stop reading as one strip of tools.
- **Severity:** major for a wrap; minor for an off-centre item or an odd control.
- **Source:** Director ruling: the selection toolbar is always exactly one row at any editor width, and every toolbar control is vertically centred.
- **Configure or decide:** On by default; `checks.toolbarLayout` sets `enabled`, `selectors` (more elements to measure as toolbars) and `centreTolerance` (CSS px, 0 to 8, default 1). The tolerance applies when checks run, so changing it needs no recapture. `checks.toolbarLayout.scopes` (`name`, `selector`, `law` of `one-row` or `centred`, and `tolerance` for `centred`) holds learned laws: a toolbar a `one-row` law names cites the law in its wrap finding, and the strictest `centred` law on a toolbar sets its tolerance and is cited. `idiom learn` and `idiom ruling --wording` write a scope from "the toolbar is always exactly one row" or "every toolbar control is vertically centred". Adding a selector or scope needs a recapture. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `invented-content`

- **Catches:** Specifics an author or agent made up to fill a gap, in rendered copy (`idiom:invented-content`), one finding per element with each matched pattern in the evidence (`verification.params.patterns`, a list of `{ kind, matched }`). Kinds: `stock-person` (template names such as `Jane Doe`, `John Smith`, `Joe Bloggs`, `Max Mustermann`), `stock-company` (fictional and template companies such as `Acme`, `Globex`, `Initech`, `Contoso`, `Your Company`), `stock-address` (`123 Main Street` and its kin, `Anytown`), `stock-phone` (any North American number on the fictional 555 exchange, `123-456-7890`, `000-000-0000`), `example-email` (addresses at `example.com`, `.org` or `.net`, `test.com`, `domain.com`, `email.com`, `company.com`, `yourcompany.com`), `social-proof` (`trusted by 10,000+`, `join 50k+`, `10,000+ teams` with no link or citation; a call-to-action link such as "Start free" is not a source), `star-rating` (`4.9/5`, `4.8 out of 5`, `5 stars`, a row of four or more stars, with no link or citation in it or directly beside it; `4/5` counts only next to a rating word), `round-metrics` (a strip of three or more short sibling stats that are all round: 500, 10k, 2M, 100%; plain prices, measures such as `100 ms`, status codes and small bare figures are not stats), `repeated-metrics` (a stat strip that shows the same figure with the same noun twice; zero, `0%`, `100%`, money and counts under 100 are values real dashboards share, so they never count) and `leftover-marker` (`lorem ipsum`, `{{…}}`, `[placeholder]`, upper-case `TODO`, `TBD`, `FIXME`, `XXX`). Names, companies, addresses, phones, emails and markers are read from an element's own text; claims and ratings from the whole text of short elements (at most 200 characters), reported once at the innermost element that holds the phrase. Stat strips inside tables, forms, navigation and controls are not judged, and years never count as stats. Text in `code`, `pre`, `kbd`, `samp` and `textarea` is skipped, and so is a short quoted run inside an unquoted sentence (a mention such as “the name ‘Jane Doe’”, not a claim). A wholly quoted element and text inside `blockquote` or `q` (a testimonial) are judged as written, and a leftover marker counts even when quoted. An element marked `data-assumed`, or inside one, is never reported: it is listed under "Assumed content" in `report.html`, the Markdown report and `check --json` (`assumedContent`: selector, text, state), so the reviewer sees what still needs real data. In page review, `page-content` already reports leftover markers (and, with a brief, figures the brief does not state), so this rule skips those kinds there and its coverage says so.
- **Why it matters:** A product that ships `Jane Doe, CEO of Acme Inc` or `Trusted by 10,000+ teams` looks fake, and a reviewer cannot tell an invented claim from a real one. Writing down what is assumed, instead of guessing, turns a silent fabrication into a list of facts to collect.
- **Severity:** minor.
- **Source:** Craft convention: gather facts before layout, and mark anything assumed so it can be replaced with real content.
- **Configure or decide:** On by default; `checks.inventedContent.enabled` turns it off. Declare real names that look like stock ones in `checks.copy.properNouns`, or as a glossary `term` or `preferred` word in `checks.copy.glossary`; a declared term is never matched, so declaring `Acme` exempts `Acme Inc`. Mark content still waiting on real data with `data-assumed` (any value) on the element or a wrapper. The Idiom design floor, which `idiom context` always carries, states the law, and `idiom brief plan` lists the facts a content request needs. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `component-content`

- **Catches:** An item of a component showing, at rest, a kind of content the component's learned content law keeps off it (`idiom:component-content`). Each scope in `checks.componentContent.scopes` names a component by `selector` (for example `.section-card`); every element it matches is an item. Capture classifies each item's descendants that are visible at rest into one kind each: `text` (an element with its own text), `icon` (an `svg`, an `img` or `role="img"` element, or an element with a background image, at most 32px on its longer side; or an icon-font glyph at most 32px: private-use characters, a private-use `::before`/`::after`, or a short word in an icon font), `image` (an `img`, `picture`, `canvas`, `video`, `iframe`, `role="img"` element, larger `svg` illustration or element with a background image that is not an icon), `media` (anything image-like over 48px) and `control` (buttons, form fields, `contenteditable` and button-like roles). A link is what it shows: a linked name is text and a linked icon is an icon, so a card whose title is a link is not showing a control. Gradients are decoration, not images, and an element with a background image and its own text is text. Visible at rest means a non-zero box that overlaps the item, `visibility` not hidden, an effective opacity (multiplied up through every ancestor) of at least 0.1, and not visually hidden (the sr-only patterns); a hidden element's subtree is skipped. An item the pointer or focus sits in when observed (`:hover` or `:focus-within`) is not at rest and is not judged. `image` in a scope covers `media` as well, so `hoverOnly: ["image"]` covers a 120×80 preview; `media` alone covers only the large ones. One finding per item names each offending kind once, hover-only kinds first, with the first element showing it and its size, and cites the law: `#features shows image at rest (img 120×80), which the law keeps to hover or focus; ruling 3: "cards show an icon and name; previews only on hover".` The review crops the item.
- **Why it matters:** A director who rules that cards show an icon and a name, with previews only on hover, has decided what the component is. A build that puts a thumbnail in one card, or adds a new card type with a preview, passes every layout check and drifts from the ruling one card at a time. Measuring the ruling makes it hold from then on.
- **Severity:** major.
- **Source:** Director ruling: section cards show an icon and name; previews appear only on hover.
- **Configure or decide:** Opt-in: runs only when `checks.componentContent.scopes` names a component, usually written by `idiom learn`. The scopes hold strict `{ name, selector, allow, hoverOnly?, source? }` entries: `allow` and `hoverOnly` are lists of `text`, `icon`, `image`, `control` and `media`, sharing no kind; `source` cites the ruling (for example `ruling 3`); selectors are unique. With no scopes the check is skipped. Kinds are measured at capture, so adding a scope needs a recapture; captures from before it report the check unavailable. `idiom learn` and `idiom ruling --wording` write a scope from words such as "cards show an icon and name; previews only on hover", "no previews in cards" or "cards never show images" ([laws learn compiles](configuration.md#laws-learn-compiles)); `idiom ruling` sets `source` to the ruling's id. Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `a11y-tree-change`

- **Catches:** A state whose accessibility tree regressed against its baseline (`idiom:a11y-tree-change`). Capture records a compact tree per state: landmarks (banner, main, navigation, contentinfo, complementary, named regions and forms, search), dialogs, headings and interactive controls (buttons, links, fields, options, tabs, menu items, tree items), plus generic elements that look clickable (an `onclick` attribute, `tabindex` of 0 or more, or their own pointer cursor). Each node keeps its role, accessible name, heading level, checked, expanded, selected and disabled states, and the landmark path it sits in; generic containers, `aria-hidden`, `inert`, `hidden` and `display: none` content are skipped, and the tree stops at 2,000 nodes. Nodes are matched by role, name and landmark path, then by role and name (so content moved out of a removed landmark still matches), then by name and landmark (a changed role), then by the same selector or the same role in the same landmark. It reports a control whose name became empty or icon-only (`button "Save" → button ""`) and a removed landmark or dialog (major), and a heading level change, a field that lost its associated label, or a control that changed role, such as a button that became a clickable `div` (minor). A changed name that is not empty is a copy change and never reported, and neither is a renamed landmark. Each finding names the before and after nodes and the landmark they sit in.
- **Why it matters:** These regressions are invisible in a screenshot: the page looks the same while a screen-reader user hears an unnamed button, loses a landmark to jump to, or meets a dialog that is no longer announced. Rule checks catch some of them in isolation, but not "this changed from what you had", and they are almost never intentional.
- **Severity:** major (lost name, removed landmark or dialog); minor (heading level, lost label, changed role).
- **Source:** WAI-ARIA and the accessible name computation (accname), and the craft convention that a build should not silently regress semantics.
- **Configure or decide:** On by default; `checks.a11yTree.enabled` turns it off. `checks.a11yTree.ignore` takes CSS selectors, whose subtrees capture skips (recapture to apply), and `{ role, name? }` pairs, dropped from both trees at check time (`name` matches case-insensitively; leave it out to ignore every node of that role). Decide a finding with `idiom decide` or `.idiom/rules.json` like any rule. The rule needs a before tree, so it runs in `check` against a recorded baseline, `--changed` and `--gate` against the build's base, `--baseline <run>` and `review --since-baseline`; otherwise coverage says why it skipped. Baselines recorded before this rule existed carry no tree: re-record them. `idiom verify` reports it not recheckable.

### `keyboard-trap`

- **Catches:** Keyboard focus that enters a widget and cannot leave it with the keyboard: a custom select, an embedded editor or a dialog with no way out. The focus sweep tabs from the top of each state. A natural walk ends on the page body; when focus instead comes back to a control it already visited, the controls since that visit are a candidate cycle. It is a trap when all of these hold: Tab and then Shift+Tab, each pressed `max(10, 2 × cycle size)` times, never land outside the cycle; the page has at least one visible tabbable control outside it (not disabled, not inside `[inert]` or a closed `<details>`, not ignored), so a dialog over an `inert` background or a page with one control is never reported; no visible control in the cycle is a close path (a `<button>` in a `form[method=dialog]`, or an accessible name starting with close, dismiss, cancel, done, exit, back, skip, got it, no thanks, ×, ✕, ✖ or x); and neither Escape nor Escape followed by Tab or Shift+Tab moves focus out or hides the cycle. Nothing is clicked. Traps inside same-origin iframes are judged like any other; a cycle through a cross-origin iframe, or through a same-origin iframe with nothing focusable, is not judged. A cycle that lets focus go (Tab or Shift+Tab moves on, or Escape or Escape then Tab leaves it) is not a trap, and the sweep carries on from where focus lands. When the Escape test changes the page, capture reaches the state again before the click probe. The finding names the cycle's container, up to three of its controls and the number of Tab presses that reproduce it (or, past a focus cycle released by Escape or Shift+Tab, the full key presses, such as `Tab ×14, Shift+Tab ×10, Escape, Tab`), and the sweep stops there (focus-visible coverage for that state reads partial, with how many focusable controls it reached; an open modal that holds focus, with every control in it reached, reads ran).
- **Why it matters:** A keyboard user who cannot Tab or Escape out of a widget is stuck and has to reload the page.
- **Severity:** major.
- **Source:** WCAG 2.2 2.1.2 No Keyboard Trap (Level A).
- **Configure or decide:** On by default and needs the probe pass; `checks.keyboardTrap` sets `enabled` and `ignore` selectors (a cycle with an ignored control is not judged), `checks.probe.skip` also applies, and findings are decided with `idiom decide`. Captures from before this rule carry no trap evidence and read unavailable until recaptured.

### `focus-obscured`

- **Catches:** A keyboard focus stop whose control is entirely hidden behind other content, such as a sticky header, cookie banner or chat bubble. At each Tab stop, after the browser scrolls focus into view, a 3×3 grid of points across the control (clipped to the viewport) is hit-tested. A point is covered when painted content (a background colour or image, a visible border, or an image, SVG, video or canvas) sits above the control and belongs to a fixed, sticky or absolutely positioned layer that does not contain the control. Transparent layers and the control's own labels do not count. Only a control covered at every in-viewport point is reported; partial cover never is. Visually hidden stand-ins are not judged: below 10% effective opacity, under 2×2px, or clipped. Overlays with `pointer-events: none` are not hit and so not seen. Controls inside same-origin iframes are hit-tested too, both against content inside the frame and against content covering the iframe itself. The finding names the control, the covering element and its position, and the number of Tab presses that reproduce it (or, past a focus cycle released by Escape or Shift+Tab, the full key presses, such as `Tab ×14, Shift+Tab ×10, Escape, Tab`).
- **Why it matters:** When focus lands on a control nobody can see, a keyboard user loses track of where they are.
- **Severity:** major.
- **Source:** WCAG 2.2 2.4.11 Focus Not Obscured (Minimum) (Level AA).
- **Configure or decide:** On by default and needs the probe pass; `checks.focusObscured` sets `enabled` and `ignore` selectors (ignored controls are not hit-tested), `checks.probe.skip` also applies, and findings are decided with `idiom decide`. The usual fix is `scroll-padding-top` or `scroll-padding-bottom` equal to the sticky bar's height. Captures from before this rule read unavailable until recaptured.


### `row-align`

- **Catches:** The same control sitting at a different place in repeated rows (`idiom:row-align`), such as the hex field of a colour list drifting from row to row, or a row with fewer parts pushing its field sideways. A row group is at least 3 visible sibling rows stacked one above the other: same parent, same tag, each with at least two children side by side and at least one control. Controls are compared by kind (text input, select, switch, checkbox, button, or a colour swatch: a colour input, or a small textless filled box named like a swatch, colour, tint, shade or hue) and position among their kind, so the first text input of every row is compared with the first text input of the others; a row with a different kind there is simply not compared for it. Each start edge is measured from the row's own content box (left in left-to-right text, right in right-to-left). A row is reported when its control starts more than the tolerance (1px) from the edge a strict majority of the rows share; with no edge most rows share, nothing is reported. One finding per group names the parent, each drifting row and its offset. The rule also reports, one finding each, a row whose controls wrap onto a second line (a swatch strip that wraps) and that is at least 4px taller than the group's usual row, when most rows hold their controls on one line; a wrapped row is not also reported as drifting. Exempt: table rows and rows of grids, trees and tree grids (the table rules cover them), rows with a different left padding from most rows (indented tree or nested rows), and anything hidden, `inert` or `aria-hidden`.
- **Why it matters:** Repeated rows read as a column; a field that jumps sideways or a strip that wraps in one row breaks the column and looks broken, though each row alone looks fine.
- **Severity:** minor.
- **Source:** Craft convention: repeated form rows share their columns, as a grid does.
- **Configure or decide:** On by default and runs on revealed states too; `checks.rowAlign` sets `enabled` and `tolerance` (CSS px, 0 to 16). Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `oversized-control`

- **Catches:** A switch, checkbox or radio drawn too large (`idiom:oversized-control`): taller than `maxHeight` (28px), or at least 1.5× the median height of the other controls of its kind in the nearest container holding at least 3 of them, such as a switch rendered as a 44px circle among 20px switches. The control is measured by the part it draws: a native checkbox or radio by the glyph the browser draws (a square of its smaller side), its own box when it paints a fill, border or shadow; otherwise the painted parts inside it, a drawn `::before` or `::after`, or its content box. A visually hidden native input is measured by the next sibling it draws (the `input.sr-only + span.slider` pattern). So a 44px touch hit area padded around a 20px switch is not reported, and neither is a `min-height: 44px` touch reset around a default checkbox. Exempt: controls holding visible text (segmented radio pills and checkbox cards), colour swatches and image tiles picked like a radio, and anything hidden, `inert` or `aria-hidden`. The finding gives the measured size and, when it differs, the hit area.
- **Why it matters:** One oversized toggle among normal ones looks like a rendering fault and draws the eye to the wrong control.
- **Severity:** minor.
- **Source:** Craft convention: toggles keep a compact, consistent size; touch targets grow by padding, not by drawing the control larger.
- **Configure or decide:** On by default and runs on revealed states too; `checks.oversizedControl` sets `enabled` and `maxHeight` (CSS px, 12 to 96). Decide findings with `idiom decide` or a `.idiom/rules.json` override. Recapture to pick this up.

### `approved-look`

- **Catches:** A control whose look changed after someone approved it with `idiom approve` (`idiom:approved-look`). An example is a tile whose normal-weight label under a square preview became bold text inside a new framed card, in a ticket that only asked for a behaviour change. Each capture of the state measures the approved control at each viewport and colour scheme it was approved at. That look is compared with the approved one: the order and kind of its parts (text, image, icon, nested control, frame), each text part's font family, weight and size and, when the text element draws its own border, fill, radius or padding, that frame (approvals recorded since label frames were added; re-approve older ones to lock it), where each part sits and how large it is, the gaps between parts, and the control's own width, height, padding, corner radius, border and fill. Part order, font family and weight, border style and colour, and fill must match exactly. A border that appears or disappears always counts, and sizes may move by the tolerance (1px). One finding per control lists every change as before → after and pairs the approved crop with the control as it looks now. An approved control that matches no element, or several, is reported too. A repeated group approved with `idiom approve --all` (at least 3 tiles, rows or cards sharing a class, test id or role and a style) also compares every copy's style with the approved representative at each viewport and scheme where it was approved as a group (its radius, border, fill and padding, and each label's font and frame, but not its content, size or position), and reports the copies that changed, naming how many and showing the first. Every copy is compared up to 200; above that, 200 are sampled evenly across the group and coverage notes it. Approved controls past the 200 measured per state are a coverage note (`not measured (cap 200)`), not a finding. A state that links a design (it declares `design`, or a design asset pinned to the build asserts it) is skipped, because the design comparison judges it instead.
- **Why it matters:** A behaviour ticket can quietly restyle a control a person already signed off. Pixel comparison is evidence, not a gate, so without this nothing stops the approved look from drifting.
- **Severity:** major.
- **Source:** Product decision: a look a person approved stays approved until a person approves its replacement.
- **Configure or decide:** Opt-in: runs once a control is approved with `idiom approve` (approvals live in `.idiom/approved/`). `checks.approvedLook` sets `enabled` and `tolerances`: `size`, `fontSize`, `padding`, `gap`, `radius`, `border` and `position` in CSS px (default 1), and `fontWeight` (default 0, exact). To accept a change, re-approve the control with `idiom approve`. For a deliberate redesign, link a design for the state with `idiom design add`. Recapture to pick this up.

### `sibling-affordance`

- **Catches:** A few siblings missing the action most of their siblings carry (`idiom:sibling-affordance`), such as a settings panel whose Fonts, Buttons, Form field and Shadows sections each end in an "Advanced settings" link while Spacing and Corner radius have none. A group is at least 4 visible sibling sections or rows: same parent, and the same tag and heading level (or the same tag and classes). A sibling's actions are its links, buttons, fields and toggles, compared by accessible name with the sibling's own heading (or short own text) stripped, so "Edit Fonts" in the Fonts row and "Edit Buttons" in the Buttons row are both "Edit". When at least `minShare` (0.6) of the siblings hold exactly one control with a name and others hold none, one finding per group names the action and the siblings without it. Not reported: groups under 4 siblings; names that differ per row; hidden, `inert`, `aria-hidden` or disabled siblings, which are neither counted nor reported; a name a sibling holds more than once (it belongs to that sibling's inner rows); a sibling whose last control of the action's kind has a name of its own in its place ("Contact sales" where the other pricing tiers say "Buy now"); and a sibling the state's design also leaves without the action. That design exception reads an HTML design captured since this rule was added (by saved element match, else by equal label); image and Figma designs exempt nothing. A revealed state is judged against the design of the state that opened it, so an intended exception stays exempt when a disclosure is probed.
- **Why it matters:** A missing trailing action is easy to overlook when each section is reviewed alone, and it leaves users unable to reach a setting the others expose.
- **Severity:** minor.
- **Source:** Craft convention: repeated sections offer the same actions; an exception is designed, not accidental.
- **Configure or decide:** On by default and runs on revealed states too; `checks.siblingAffordance` sets `enabled` and `minShare` (0.5 to 1). Decide findings with `idiom decide` or a `.idiom/rules.json` override, or mark the exception in the state's design. Recapture to pick this up.

## Gate questions

Some changes are not defects but still need a person. The gate asks about them as decision questions instead of findings, so `check --gate` exits `4` when nothing else blocks.

**A large change to every item of a repeated component.** A build that adds a preview image to every card in a drawer changes the product's design language in one go, and no rule will ever list it. `check --changed` and `check --gate` compare each repeated container (a list, table, grid, feed or configured region with 3 or more items) with the same container in the comparison base. They ask when:

- **most items changed the same way:** at least 75% of the items, and at least 3, gained or lost the same child element type (such as `img`, `svg`, `canvas` or `video`), gained or lost child elements, or changed height by at least 30% or 24px;
- **the change is large:** the changed items' pixels differ from the base by more than `minAreaRatio` (default 10%) of the container's former area. Without retained base pixels, the change in the items' area stands in;
- **no new finding explains it:** a new finding on the container is already the thing to fix.

The question names the container (its name, selector and item count), the states and viewports, what changed ("a preview image (`img`) was added to 6 of 6 items; item height +60px (median) in 6 of 6 items"), and before and after crops. When a recorded ruling names the container's selector, or its name appears in a ruling, the question quotes the ruling, since the change may contradict it. Answer with `idiom decide --repeated-change <id>` and a `--reason`:

- `--keep` records that the change is intended; the same change is not asked again.
- `--revert` records that the change will be undone; the gate keeps asking while the change is still there.
- `--wording "<rule>"` records a ruling on the container, which later questions about it quote. It does not answer this question: keep or revert it too.

Plain `idiom check` lists the question without changing its exit code. Set `checks.gate.repeatedChange.enabled` to `false` to turn it off, or `checks.gate.repeatedChange.minAreaRatio` (above 0, at most 1) to change what counts as large ([configuration](configuration.md#build-gate)). Baselines recorded by an older Idiom carry no container inventory, so nothing is asked against them until they are re-recorded.
