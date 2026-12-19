# The Idiom design floor

This project's design law, decisions and learned rules come first; this floor applies only where they are silent, and each line names the rules that check it.

## Every surface handles its states

- An action waiting on a request shows it is loading, and no spinner stays on once content is ready. (`loading-state-missing`, `loading-stuck`, `progress-affordance`)
- An empty list, table or grid explains itself or offers a next step, and no bordered frame sits empty. (`empty-state`, `empty-frame`)
- A failed request says so on screen and leaves a usable way to retry. (`error-state-missing`, `retry-blocked`)
- A submit acts once while its request is pending, then shows its result. (`double-submit`)
- On first load nothing claims prior work: undo and redo start disabled, no "unsaved changes" mark. (`fresh-state`)
- A single-select group shows one visibly selected option on the element itself, and a disabled row never takes the hover highlight. (`selected-state`, `disabled-highlight`, `parent-selection`, `selection-outline`)
- A dialog has one heading, a visible close control and a reachable primary action, popovers close on Escape or an outside click, and a disclosure shows whether it is open. (`dialog-shell`, `popover-dismissal`, `disclosure-affordance`)
- Every enabled control does something visible and each action has one entry point, link-like text is a link, a button never looks like a field, and icon-only or disabled controls say what or why, build after build. (`dead-control`, `duplicate-entry`, `dead-affordance`, `disguised-control`, `unexplained-control`, `a11y-label`, `a11y-tree-change`)

## Measured craft

- Text meets contrast, and in dark mode no surface stays light as its neighbours darken. (`contrast`, `luminance-parity`)
- Keyboard focus is visible, never fully hidden and never trapped. (`focus-visible`, `focus-obscured`, `keyboard-trap`)
- Interactive targets are at least 24px square, or 44px on touch, unless the project sets one. (`target-size`)
- Body paragraphs keep a readable line length. (`line-length`)
- Each page has one visible h1 and headings never skip a level. (`heading-structure`)
- Nothing moves under the reader: no shift during load or after an action, and panels transition rather than snap. (`layout-shift`, `interaction-shift`, `motion`)
- Copy names the action in product language, and errors name the fix, not engineering text. (`error-text`, `copy-lint`)
- Content is real: no stock names, companies, contacts or counts; mark unknowns data-assumed. (`invented-content`)
- No text is clipped without an ellipsis, nothing overlaps, and nothing overflows its box or the viewport at any width. (`clipped-text`, `element-overlap`, `overflow-clip`, `responsive-break`)
- Neighbouring controls, parts inside a control, field groups and toolbar items keep their gap and alignment, and labels sit centred in their box. (`adjacent-gap`, `control-gap`, `field-group`, `toolbar-layout`, `text-centering`)
- Interface text keeps its typeface's spacing; only display type tracks tighter. (`negative-spacing`)
- Icons come from the product's set, not Unicode glyphs, and keep one meaning. (`glyph-icon`, `icon-meaning`)
- Number columns align right in tabular figures. (`numeric-align`)
- Colours, radii and spacing come from the project's tokens. (`token-drift`, `scale-conformance`)
- Form controls and scrollbars are the product's styled ones, never a browser-default file, date, colour or range input. (`native-control`, `native-scrollbar`)
- Images load undistorted and fill their frames, web fonts load, and links resolve. (`broken-image`, `image-distortion`, `media-fill`, `font-loading`, `broken-link`)
- The console stays free of errors. No script sniffs automation. (`console-error`, `automation-sniffing`)
- Declared layout, group and spacing contracts and decided briefs hold. (`layout-invariants`, `group-invariants`, `spacing-target`, `brief-mismatch`)
