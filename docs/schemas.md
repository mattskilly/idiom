# Record schemas

Idiom persists project and flow configuration, managed references, findings,
unruled decisions, stable name registries, finding decisions, and recorded
design rulings. Zod schemas in `src/schemas/` and the strict ruling-block parser
are the contracts below. How they flow through the system is described in
[architecture.md](architecture.md).

## 1. Project — `.idiom/project.json`

```ts
const Project = z.object({
  version: z.literal(1),
  app: z.object({ name: z.string(), framework: z.enum(["nextjs", "other"]) }),
  server: z.object({
    build: z.string(),            // "bun run --cwd apps/web build"
    start: z.string(),            // "bun run --cwd apps/web start" (env merged from flow)
    readyUrl: z.string(),         // "http://127.0.0.1:3107/"
    port: z.number(),             // 3107
    fixedPort: z.boolean().optional(), // true keeps the configured port and environment
    env: z.record(z.string(), z.string()),    // { BOOKING_DATABASE_URL: "", BOOKING_DEMO_CALENDAR: "1", PORT: "3107", ... }
    startupTimeoutMs: z.number().default(60_000),
  }),
  viewports: z.array(z.object({ name: z.string(), width: z.number(), height: z.number() }))
    .default([
      { name: "desktop", width: 1440, height: 900 },
      { name: "mobile", width: 390, height: 844 },
    ]),
  surfaces: z.array(z.object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
  }).strict()).default([]),              // ordered; ids unique
  colorSchemes: z.array(z.enum(["light", "dark"])).min(1).optional(),
  capture: z.object({
    timezoneId: z.string().default("America/New_York"),
    locale: z.string().default("en-US"),
    colorScheme: z.enum(["light", "dark"]).default("light"),
    colorSchemeAttribute: z.string().optional(), // e.g. "data-theme"
    reducedMotion: z.boolean().default(true),
    hideWebdriver: z.boolean().optional(), // navigator.webdriver reads false (unset: follows checks.automationSniffing); flows may override
    fullPage: z.boolean().default(true),
    settleMs: z.number().default(250),
    hostPressureThreshold: z.number().finite().positive().optional(), // effective default 1.5
    maxFullPageHeight: z.number().int().positive().optional(), // CSS px, default 16000
    animationSettleMs: z.number().finite().nonnegative().default(1500),
    maxMinutes: z.number().finite().positive().default(30),
    stateMaxMinutes: z.number().finite().positive().optional(), // per state; off by default
    concurrency: z.number().int().min(1).max(8).default(4), // capture lanes at once
  }),
  design: z.object({
    tokensFile: z.string().optional(),   // "packages/design/src/theme.css"
    tokens: z.array(z.object({
      name: z.string().min(1),
      value: z.string().min(1),          // authored CSS string / alias
      kind: z.enum(["color", "spacing", "radius", "control-height", "other"]),
      source: z.object({ path: z.string(), key: z.string().min(1) }).strict(),
      theme: z.string().optional(),    // literal data-theme identity
    }).strict()).optional(),           // unique source path/key/theme identities
    productFile: z.string().default("PRODUCT.md"),
    designFile: z.string().default("DESIGN.md"),
  }),
  baselines: z.object({
    directory: z.string().min(1).optional(),
    ignoreDirty: z.array(z.string()).optional(), // validated repository-root globs; see Baselines
  }).strict().optional(),
  brief: z.object({                      // optional; read only by idiom brief
    $comment: z.string().optional(),
    ticketTemplate: z.object({
      sections: z.array(z.object({
        heading: z.string().trim().min(1).max(80),
        content: z.enum(["decision", "options", "criteria", "outOfScope", "evidence", "references", "text"]),
        body: z.string().trim().min(1).optional(), // required iff content is "text"
      }).strict()).min(1),                // decision, criteria, evidence exactly once each
    }).strict().optional(),
    references: z.array(z.object({
      name: z.string().trim().min(1),
      tier: z.string().regex(/^[a-z][a-z0-9-]*$/), // bar | always | floor
      note: z.string().trim().min(1),
      url: z.string().url().optional(),
    }).strict()).default([]),
    researchBudgetMs: z.number().int().min(60_000).max(3_600_000).optional(), // default 900000
    researchMaxSearches: z.number().int().min(1).max(20).optional(),          // default 5, per question
  }).strict().optional(),
  model: z.object({
    provider: z.enum(["claude-code", "anthropic", "codex"]),
    model: z.string(),                   // model id passed to the selected provider
    maxFindings: z.number().int().min(1).max(5).default(5),
    fallback: z.object({                 // optional; must differ from provider
      provider: z.enum(["claude-code", "anthropic", "codex"]),
      model: z.string().trim().min(1),
    }).strict().optional(),
  }),
})
```

Notes:

- `server.port` — the template port. Web captures reserve a free port by default, substitute it in server commands, environment values, ready and state URLs, and pass it as `PORT` to build and start. `--port` overrides `IDIOM_PORT`; `server.fixedPort: true` preserves the configured port without injecting `PORT` and rejects conflicting overrides. Any process already answering at the selected ready URL prevents startup.
- `server.env` — the always-on environment for capture servers. For the booking example this is where `BOOKING_DATABASE_URL` is pinned to the empty string so an inherited hosted-Postgres URL can never leak into a capture session.
- `surfaces` — the ordered project-wide surface inventory. Empty preserves the
  legacy named-flow path and does not require flow mappings. Once nonempty,
  every flow must name a declared surface; review reads all manifests before
  capture so malformed or missing associations cannot understate coverage.
- Optional `capture.hostPressureThreshold` is a finite positive load/core ratio (default 1.5); either start/end 1-minute load must strictly exceed it. A successful end ready-URL measurement over 10 times the successful start also establishes pressure. Unsupported/failed measurements remain null.
- Optional `capture.maxFullPageHeight` is a positive integer CSS height (default 16000). Optional state `screenshotTimeoutMs` is a positive integer millisecond allowance (default 30000) for web and Electron screenshots, shared across tiles; a screenshot starts only with at least 10000 ms of it left (or all of it, when smaller) and each later tile of a started tiled screenshot while at least 1000 ms is left; a shot or tile that runs out fails the tuple at stage `screenshot` with `screenshot out of time`. Screenshot geometry optionally records `croppedFromHeight > height`; drift compares the original full-page size.
- Version-1 `run.json` optionally records `host` (`loadStart`/`loadEnd`: three nonnegative averages or null; positive `coreCount`/`threshold`; positive `readyStartMs`/`readyEndMs` or null; `pressureReasons`: `load` and/or `ready-url-slowdown`), `retryCount`, `retries`, and `deferredTuples`. Retry entries carry a selected coordinate, `phase` (`capture`/`probe`), `firstTimeout` (`kind`: `navigation`/`readiness`, positive `timeoutMs`), `doubledDeadlineMs`, and `outcome` (`passed`/`timed-out`/`failed`). Coordinates are unique, retry counts agree, and deferrals require pressure plus an exhausted capture retry. Tuple failure metadata optionally carries the same typed `timeout` diagnostic. Probe artifacts optionally carry `stateReachTimeout` when replay failed but saved base evidence survived. Old records without these fields remain valid. `check --changed` runs also record `budget` (`ms`, `reached`) and `budgetTuples`: the selected coordinates its run budget stopped before their state started, whose metadata fails at stage `run-budget`.
- `capture.*` — determinism pins applied to every browser context. `settleMs` is the post-navigation wait before the screenshot.
- `colorSchemes` — the ordered, unique capture axis. When absent, it normalizes to `[capture.colorScheme]`; an explicit list must retain that legacy scalar. `capture.colorSchemeAttribute`, when present, must be an HTML-safe attribute name and receives the selected scheme before application scripts execute.
- `design.tokensFile` — ground truth for the `token-drift` check; optional because not every target has one.
- `design.tokens` — optional typed inline declarations, normally proposed by `idiom system --learn` and saved only on confirmation. Source paths must be project-relative and cannot escape the project. Original names are presentation identities, including dotted DTCG paths; they are never blindly emitted as CSS custom-property names. `other` is display-only. File tokens and inline tokens are merged by source/key/theme identity, retaining inline settings when an identity is already configured.
- A root `DESIGN.md` in the shared design-file layout (YAML front matter or fenced `yaml` blocks with `colors`, `typography`, `rounded`, `spacing` and `components` groups, or `##` sections listing them) is a `system --learn` source of kind `design-md`, proposed through the same confirmed draft. Token names are dot paths (`colors.primary`); `{colors.primary}` references are resolved; colours must be hex or functional notations; `rounded` and `spacing` values must be `px`, `rem` or `em` dimensions, and a bare number (a column count or ratio) is skipped; `typography.*.fontSize` is recorded as `other`; a control component's `height` becomes `control-height`. Values it cannot read are named in the summary, never guessed. `idiom quick` run from a directory with no Idiom project reads the same file as its inline tokens (colours on light captures only) and names it in the report and `designSource`.
- `checks.scales.spacing` — defaults to `[]`; entries are nonnegative finite CSS-pixel numbers or strict `{multipleOf: positiveFiniteNumber}` base steps (v4 `--spacing`). Declared values check visible V2 elements' authored computed padding, margin magnitudes and gap axes with 0.5px tolerance; zero/default/auto/normal and unsupported percentages are excluded. Historical observations without authorship facts disclose missing coverage. This does not change geometric `spacing-rhythm` inference.
- Confirmed imports union values into existing control heights, role radii and border lists. Theme variants retain their context in tokens; numeric scales contain the union. Rem conversions use recorded root sizes, or an explicitly disclosed 16px assumption without evidence; incompatible root conversions are omitted from numeric scales. Source dimension purpose mappings are inferred from spacing/space/gap/padding/margin, radius/radii and explicit control/button/input height names, never guessed from DTCG value shape.
- V2 `observations.json` optionally records positive finite `rootFontSize`, literal `theme`, and configured tokens' `typedValues` (`kind`, normalized `value`, optional `name`/`theme`). Configured tokens optionally record `contexts` (at most 16): each subtree whose computed `color-scheme` or referenced app custom properties differ from the body's and change a resolved colour, with its `colorScheme`, measured `usedScheme` (`light` | `dark`), the referenced properties' `environment`, colour `normalizedValues`, and `typedValues` when the root has them. `contextProperties` lists those referenced property names, and an element in such a subtree carries `tokenContext`, its index into `contexts`; token-drift judges its colours (not radii) against that context. Both are absent when no subtree differs. Old artifacts remain valid, with historical untyped token behavior and explicit missing rem coverage. Spacing-only inline tokens are valid. Recapture to enforce newly learned token rules. The system page's drift is value coverage within one selected run, not proof of variable references or project-wide unused code.
- V2 element `styles` optionally record computed `userSelect`, and `attributes` may include `inert`; `dead-affordance` uses both to recognise non-interactive illustration frames. Older artifacts without them stay valid and get no `user-select` exemption.
- Every newly observed element records `painted: { value: true }` or `{ value: false, reason, boundary? }`. Both V1 and V2 accept the optional fact. Missing facts preserve historical offline review behavior; they are never reconstructed from old styles. False reasons include `display-none`, `visibility-hidden`, `visibility-collapse`, `content-visibility-hidden`, `closed-details`, `opacity-0`, `zero-area` and `clipped-by <selector>`. `boundary` names the causal element. Eligibility includes below-fold content and partial clips, without hit testing, viewport intersection or `aria-hidden` exclusion. A closed details element and its first direct summary subtree remain eligible; other descendants do not.
- Element `spacingExcluded?: string` marks an element inside a closed `<details>` (outside its first summary) or a `hidden`, `inert` or `content-visibility: hidden` subtree (`closed-details`, `hidden`, `inert`, `content-visibility-hidden`). Spacing and gap rules (`field-group`, `spacing-rhythm`, `scale-conformance` spacing, `adjacent-gap`) skip it, and newer captures form no field groups from it. Older captures omit it.
- Element `paintedContent?: { selectors, width, height, clipped? }` retains contributor identities and the content extent without wholly unpainted descendants, separately from raw scroll measurements. `clipped: { text, interactive, marquee }` lists up to ten selectors each: painted text and controls partly cut off by the box (excluding `aria-hidden`/`inert` subtrees and content a nearer scroller owns), and the marquee tracks whose cut-off content was excluded. Older captures omit it. Selection members may carry `paintedDecoration` and `decorationOwners` alongside their unchanged raw `decoration`. These additive fields let offline rules filter contributors without changing document overflow or selection-validity checks.
- Check coverage may include `paintedSkipped: Record<string, number>`, keyed by full rule id. Counts are distinct rejected element selectors in that rule's input domain for that tuple, including zero when it ran on new evidence. Older evidence omits the field. Reasons and unavailable/skipped statuses are retained. JSON, Markdown and HTML reports expose these counts. Coverage may also include `inkSkipped: Record<string, number>`, keyed by full rule id: records dropped because the stored screenshot shows no ink where they were measured (currently `idiom:orphan-word`), present only when nonzero. Review/check JSON and MCP quick/check responses add `checkCoverage`, a coordinate-labelled array of check coverage records (without the DOM/observation payload), when painted or ink counts exist; legacy responses omit that field.
- V2 `observations.json` optionally records craft-rule evidence: `fonts` (declared faces with status and stylesheet URLs, the families visible text uses with up to five selectors and a fallback flag, and failed font requests), `links` (visible http(s) links with absolute href, same-origin flag and the run's check result: `ok`, `broken` with code or DNS reason, or `unchecked` with a reason), `focusVisible` (each keyboard focus stop with the `node.property` keys that changed and an optional visible `proxy`), `lineLengths` (paragraphs over 45 rendered characters per line), `orphanWords` (headings and button labels whose last line holds one word; newer captures add optional `rect`, the union of the owner's measured painted word rects, `lastLine`, the stranded word's rect, both viewport-relative like element rects, and `ink`, `{status: "measured", share}` with share in [0, 1] of sampled screenshot pixels under `lastLine` that differ from their modal colour, or `{status: "unavailable", reason}`), `imageRenders` (broken images and `fill` images rendered off their natural ratio) and `layoutShift` (largest session-window score and up to 150 entries with source selectors). Scans use the `{status, reason?, records}` shape; older artifacts without these fields stay valid and the checks report unavailable coverage.
- V2 `observations.json` optionally records `screenshot`: how the tuple screenshot was taken (`strategy` `viewport` | `full-page` | `tiled`, positive device `scale`, CSS `width`/`height`, `tiles` only when tiled) and, only when the full-page size changed between the start of observing and the screenshot, `drift` (`observed` and `captured` sizes) with `rects`, each observed selector's rect re-measured at screenshot time. Crops use `scale` and prefer `rects` over the observed element rect. `metadata.json` mirrors everything but `rects`. Older artifacts without it stay valid and crop as before.
- Version-1 `run.json` optionally records the run's lifecycle: `status` (`running`, `complete` or `interrupted`), `runId`, `owner` (`pid` and, when available, the process `start` time; never its command line or environment), `startedAt`, `updatedAt`, `endedAt`, `completedTuples` (selected coordinates whose evidence is saved, unique, in selected order) and `interruption` (`reason`: `signal`, `process-gone` or `capture-failed`; `signal`: `SIGINT`/`SIGTERM`). A run writes `running` in its first second, adds each finished tuple to `completedTuples`, and writes `complete` (with every selected coordinate in `completedTuples`) as the very last step of publication. Completed is not successful: a tuple whose capture failed is still completed. Readers consume only `complete` runs; a record without `status` is a legacy completed run. `running` and `interrupted` runs are unverified evidence. Older records without these fields remain valid.
- `run.json` may also record `finalTuples` (selected coordinates whose evidence is final: written by their last checkpoint, after probing and any design reference; a completed run has all of them), `idiomVersion`, `production`, `toggleIdentity` (a hash of the flow's `toggles`, `toggleRegions` and `toggleCap`) and `captureSettingsIdentity` from the start of the run, `resumedFrom` (on a run composed by `baseline record --resume`: the interrupted run's id, then the partial run's), and `interruption.budget` when `capture.maxMinutes` ended the run (`limit`, the running `step`, its `activity`, and up to five `slowest` steps, each a coordinate with `step` and `ms`). Each `timings.tuples` entry may carry `steps`: milliseconds of `capture`, `probe`, `artifacts` and `secretScan`, summed over the tuple's passes and checkpoints. An interrupted run keeps `combinations.json` and `build.json` at its root as soon as they are known.
- `baselines.ignoreDirty` — optional repository-root globs for safe dirty-path exclusions; syntax and static build-input validation are described under [Baselines](configuration.md#baselines). No exclusions are added by default. `run.json` and tuple `source` objects optionally carry `ignoredDirtyPaths: string[]` and `changedDuringCapture: boolean`; legacy version-1 records need neither field.
- `baselines.directory` — optional project-relative or absolute local directory for compact finding baselines; defaults to `.idiom/baselines`. This location is not part of the checks hash.
- `report` — optional boolean: consent to send anonymous usage reports to the Idiom maintainers. Absent means never asked, and nothing is sent. `reportId` — optional UUID, the anonymous project id those reports carry, written on consent. See [Reports to the maintainers](architecture.md#reports-to-the-maintainers).
- `model.provider` — `claude-code` is the scaffold default and uses the authenticated local CLI without an API key. `anthropic` is the explicit direct-API path and requires `ANTHROPIC_API_KEY`; it sends no `thinking` setting and caps output at 16,000 tokens, so pick a model whose thinking is off by default. A response cut off at that limit is reported as truncation, not malformed output. `codex` uses the authenticated local Codex CLI. Existing files are not migrated or reinterpreted.
- `model.fallback` — optional `{provider, model}` used, visibly, only when the primary provider fails; it must name a different provider. Review, sweep and configured page review honor it; `idiom explore` does not, and explore rejects `codex` as its provider.
- `model.maxFindings` — an integer from 1 through 5 and the material-findings cap across both evaluation layers. There is no overall score field anywhere, by design.

### Capture URL metadata

Web tuple `metadata.json` records the actual served origin in `url.origin`. Literal URLs use `{ kind: "literal", origin, url }`; setup-derived URLs use `{ kind: "setup-stdout", origin, source, pattern, append, template }`, with private seed values replaced by a stable template. Both kinds optionally carry `canonicalOrigin: string` when the served origin differs from the configured one. Derived console, DOM, axe and observation evidence uses the configured origin to keep finding identity stable. Offline review applies the same origin mapping to its document URL, preserving expected-status console suppression. Older records without `canonicalOrigin` retain their original URL interpretation.

Web `console.jsonl` records produced by a browser resource load carry `request: { resourceType, mainFrame }`, where `resourceType` uses Playwright's vocabulary (`document`, `script`, `image`, …) and `mainFrame` says whether the request came from the top-level frame. Script-originated records have no `request`. When capture recorded this provenance, `metadata.json` sets `consoleProvenance: true`, and expected-status suppression applies only to the record whose request is the main-frame document; a matching record without provenance is reported. Older artifacts and Electron tuples have no flag and keep the previous suppression by URL, status and message. The request also carries `method`, `url` (secret-named query values replaced with `[redacted]`, fragment dropped), `status` when a response arrived, and `at`/`endAt`, the epoch milliseconds the request started and its response ended.

A record for a Content Security Policy violation carries `csp: { directive, violatedDirective, blocked, element?, frame?, sample?, sourceFile?, lineNumber?, columnNumber?, documentUrl }`, where `blocked` is `inline`, `eval` or the blocked URL, `element` is the offending element's selector in its frame and `frame` the owner iframe's selector. A violation with no matching console line is recorded as `{ type: "error", text: "Content Security Policy violation", csp }`.

When Idiom started the application server, the run directory holds `server.log`: one line per server output line, `<ISO time> <stdout|stderr> <text>`, redacted and capped at 2 MB.

## 2. Flow manifest — `.idiom/flows/<id>.json`

```ts
const SharedFlow = {
  id: z.string(),                        // "booking"
  surface: z.string().trim().min(1).optional(), // declared project surface id
  title: z.string(),
  intent: z.array(z.string()),           // checkable product-intent sentences
  setup: z.array(z.object({              // sequential; each must exit 0 and fully terminate
    run: z.string(),
    cwd: z.string().optional(),
    env: z.record(z.string(), z.string()).optional(),
    captureStdout: z.boolean().default(false),  // makes setup stdout available to urlFrom
  })),
  viewports: z.array(z.string()).optional(),
  colorSchemes: z.array(z.enum(["light", "dark"])).min(1).optional(),
  hideWebdriver: z.boolean().optional(), // overrides capture.hideWebdriver
  explicitDismiss: z.array(z.string().trim().min(1)).optional(), // modals the dismissal probe does not click outside
  surfaceKind: z.enum(["persuade", "operate", "read"]).optional(), // what the flow's surfaces are for
}

const WebFlow = z.object({
  ...SharedFlow,
  // Web flows only: published flows may also name viewports by width.
  viewports: z.array(z.union([z.string(), z.number().int().positive()])).optional(),
  kind: z.enum(["app", "published"]).optional(),       // default "app"
  pages: z.array(z.string()).min(1).optional(),        // requires kind "published"
  budget: z.object({ maxDiffRatio: z.number().min(0).max(1) }).optional(),
  target: z.union([
    z.object({ kind: z.literal("web") }),
    // States come from the Storybook index; see configuration.md#storybook-flows.
    z.object({
      kind: z.literal("storybook"),
      url: z.string().url().optional(),     // a running Storybook, or:
      staticDir: z.string().optional(),     // a built one (exactly one of the two)
      include: z.array(z.string()).min(1).optional(), // globs on story id or title
      exclude: z.array(z.string()).optional(),
      tags: z.array(z.string()).min(1).optional(),
    }),
  ]).default({ kind: "web" }),
  states: z.array(z.object({
    id: z.string(),                       // letters, numbers, dot, underscore, dash
    formerIds: z.array(z.string().trim().min(1)).min(1).optional(), // ids before an idiom upgrade rename
    description: z.string(),
    url: z.string().optional(),          // literal path, OR:
    urlFrom: z.object({
      source: z.literal("setup-stdout"),
      pattern: z.string(),               // regex with exactly one capture group
      append: z.string().optional(),     // query suffix, e.g. "?tz=America/New_York"
    }).optional(),
    source: z.object({                   // reached by a Playwright test, not steps
      playwright: z.string().regex(/^[^\s].*:\d+$/), // "<file>:<line>" of the checkpoint
      project: z.string().trim().min(1).optional(),   // Playwright project to run it in
      test: z.string().regex(/^[^\s].*:\d+$/).optional(), // "<file>:<line>" of the owning test declaration
      testId: z.string().trim().min(1).optional(), // Playwright ID of the owning generated case
    }).strict().optional(),
    expect: z.object({
      status: z.number().default(200),
      path: z.string().regex(/^\/[^\s?#]*$/).optional(), // settled web destination pathname
      textPresent: z.array(z.string()).default([]),
      selectorPresent: z.array(z.string()).default([]),
      selectorAbsent: z.array(z.string()).default([]),
    }),
    mask: z.array(z.string()).default([]),  // CSS selectors for volatile regions
    settleMs: z.number().optional(),
    loading: z.boolean().optional(), // true declares intentional loading
    loadingSettleMs: z.number().int().positive().optional(), // default 5000 ms after ready
    intentionallyEmpty: z.array(z.string().trim().min(1)).optional(), // boxes empty on purpose
    intentionallyHidden: z.array(z.string().trim().min(1)).optional(), // content hidden on purpose
    intendedChanges: z.array(z.string().trim().min(1)).optional(), // moved or resized on purpose (state-jump)
    surfaceKind: z.enum(["persuade", "operate", "read"]).optional(), // overrides the flow's
    screenshotTimeoutMs: z.number().int().positive().optional(), // ms, default 30000
  })),
})

const ElectronFlow = z.object({
  ...SharedFlow,
  target: z.object({
    kind: z.literal("electron"),
    launch: z.object({
      executablePath: z.string().trim().min(1),
      args: z.array(z.string()).default([]),
      cwd: z.string().optional(),
      env: z.record(z.string(), z.string()).default({}),
      timeoutMs: z.number().positive().default(30000),
    }),
    window: z.object({
      title: z.string().trim().min(1),       // exact, unique renderer title
      timeoutMs: z.number().positive().default(10000),
    }),
  }),
  states: z.array(z.object({
    id: z.string(),                       // letters, numbers, dot, underscore, dash
    formerIds: z.array(z.string().trim().min(1)).min(1).optional(), // ids before an idiom upgrade rename
    description: z.string(),
    steps: z.array(z.discriminatedUnion("action", [
      z.object({ action: z.literal("click"), selector: z.string() }),
      z.object({ action: z.literal("fill"), selector: z.string(), value: z.string() }),
      z.object({ action: z.literal("press"), selector: z.string(), key: z.string() }),
    ])).default([]),
    expect: z.object({                         // no HTTP status field
      textPresent: z.array(z.string()).default([]),
      selectorPresent: z.array(z.string()).default([]),
      selectorAbsent: z.array(z.string()).default([]),
    }),
    mask: z.array(z.string()).default([]),
    settleMs: z.number().optional(),
    loading: z.boolean().optional(), // true declares intentional loading
    loadingSettleMs: z.number().int().positive().optional(), // default 5000 ms after ready
    intentionallyEmpty: z.array(z.string().trim().min(1)).optional(), // boxes empty on purpose
    intentionallyHidden: z.array(z.string().trim().min(1)).optional(), // content hidden on purpose
    intendedChanges: z.array(z.string().trim().min(1)).optional(), // moved or resized on purpose (state-jump)
    surfaceKind: z.enum(["persuade", "operate", "read"]).optional(), // overrides the flow's
    screenshotTimeoutMs: z.number().int().positive().optional(), // ms, default 30000
  })),
})

const Flow = z.union([ElectronFlow, WebFlow])
```

Notes:

- `intent` — per-surface product intent in checkable sentence form ("A recipient decides and books in one screen with zero learned UI"). The model critique layer evaluates against these; they are the bridge from `PRODUCT.md` prose to something an evaluator can be held to.
- `surface` — one declared project surface captured by this flow. Many flows may
  govern one surface. It is optional only while project `surfaces` is empty.
- `target` — explicit on new manifests. Omission retains the historical `{ kind: "web" }` behavior. Target and state shapes are strictly paired.
- `setup` — steps run strictly sequentially with hard process-exit waits (the PGlite single-holder constraint). `${dataDir}` in `env` values expands to the run's fresh data directory.
- Web `url` vs `urlFrom` — exactly one must be present. `urlFrom` exists because seeded URLs (offer slugs, handle codes) are minted at seed time and must be read from setup stdout rather than hardcoded.
- Web `source.playwright` — the state is reached by running that Playwright test up to the checkpoint line, then captured in the test's page (`idiom init --from-playwright` writes it). It needs `url` and rejects `steps`, `from` and `urlFrom`; no state may load `from` it, and toggles cannot combine with it. See [Playwright-sourced states](configuration.md#playwright-sourced-states).
- Electron `launch` — exposes Playwright's executable, args, cwd, string environment, and timeout. `${dataDir}` expands in args, cwd, and environment values; every other placeholder is rejected, and `executablePath` accepts none. The directory is fresh per capture run and shared by every tuple in that run, so adopters that need per-tuple profile isolation must clear or namespace the profile themselves. Environment values and expanded private paths are never persisted.
- Electron `window` and `steps` — one loaded renderer must have the exact unique title. Locator actions execute in order after native content sizing and live media synchronization. Electron `expect.status` is invalid.
- Web `expect.path` optionally requires a leading-slash pathname without query, hash, or whitespace. After settling, capture compares that pathname ignoring trailing slashes and checks the navigation URL's runtime origin (including an allocated capture port), then checks again immediately before the screenshot. A mismatch fails at the expectation stage with a setup/redirect diagnostic and saves no DOM, accessibility, observation, or screenshot evidence for that tuple. Existing expectations without `path` and Electron expectations keep their behavior. `expectUrl` steps still assert an intermediate URL during the interaction sequence.
- Web `steps` — ordered actions run after the state's URL loads: `click` (`selector`, optional `modifiers`, `longRunning`), `dblclick` (`selector`, optional `modifiers`), `hover` (`selector`), `drag` (`selector`, exactly one of `target` or `offset` `{ x, y }`, optional `hold`), `fill` (`selector`, `value`: a string, or `{ "env": "NAME" }` read from the environment when the step runs), `press` (`selector`, `key`, optional `count` 1–200 and `modifiers`), `select` (`selector`, exactly one of `value` or `label`), `focus` (`selector`), `waitFor` (`selector`, optional `state`), `expectUrl` (exactly one of `path` or `pattern`), `expectText` (`text`) and `expectVisible` (`selector`, optional `within`; also written `{ "expectVisible": { … } }`). `modifiers` lists `Alt`, `Control`, `ControlOrMeta`, `Meta` and `Shift` without repeats. A held drag (`"hold": true`) may be followed only by `waitFor`, `expectText`, `expectVisible` and `expectUrl`, in its state and in states reached from it; toggle options cannot hold one. For example `{ "action": "press", "selector": "[data-block=button]", "key": "ArrowUp", "count": 18 }`. See [steps](configuration.md#steps).
- `explicitDismiss` — selectors of modal dialogs that intentionally need an explicit action. The probe's dismissal pass does not click outside a panel that matches one, contains one or sits inside one; it still presses Escape. `role="alertdialog"` and `<dialog closedby="none">` or `closedby="closerequest"` are exempt without it. See [`popover-dismissal`](rules.md#popover-dismissal).
- `expect` — doubles as the `missing-state` check: a state that fails its `expect` block is itself a finding.
- `mask` — applied at diff time only; screenshots always record the truth.
- `surfaceKind` — what the flow's surfaces are for: `persuade`, `operate` or `read`. A state's own value wins over its flow's; unset, a published flow is `persuade` and any other flow `operate`. A declared kind moves three rule severities, adds that kind's floor lines to `idiom context` and is stated to the model critique; see [surface kinds](configuration.md#surface-kinds). `idiom check --json` reports `surfaceKinds: [{ state, kind, source }]`, where `source` is `state`, `flow` or `default`. A draft state from `idiom learn` (`.idiom/proposals/states/*.json`) carries a top-level `surfaceKind: { kind, reason }`, and its `state` sets `surfaceKind` only when that differs from what it would inherit.
- `kind: "published"` — a flow of rendered pages held to the `published-budget` check. It requires `pages`, which expand to states `page-<slug>` (`/` → `page-root`, `/p/abc` → `page-p-abc`) after any `routes` states. `pages` and `budget` are rejected on other flows, as are numeric viewports. A numeric viewport `1280` becomes the viewport name `"1280"` with a height of 800 (≥1024px wide), 1024 (≥600px) or 812; a published flow without `viewports` captures `1280`, `768` and `375`. The parsed flow carries these sizes in `viewportSizes`; a project viewport with the same name wins. States may narrow to these names like any other.
- `budget.maxDiffRatio` — the largest fraction of the padded screenshot area that may differ (pixelmatch, threshold 0.1) from the tuple's recorded pixel baseline. Without a recorded image the pixel part is not measured.

## 3. Managed reference — `.idiom/{references,anti-references}/<name>/reference.json`

```ts
const ReferenceMetadata = z.discriminatedUnion("sourceKind", [
  z.object({
    version: z.literal(1),
    name: z.string(),                    // lowercase slug; matches directory
    note: z.string().trim().min(1),      // what specifically to follow/avoid
    image: z.string(),                   // safe entry-relative image filename
    mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
    sourceKind: z.literal("url"),
    source: z.string().url(),             // exact requested URL
    capturedAt: z.string().datetime(),
    viewport: z.object({ name: z.string(), width: z.number(), height: z.number() }),
  }),
  z.object({
    version: z.literal(1),
    name: z.string(),
    note: z.string().trim().min(1),
    image: z.string(),
    mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
    sourceKind: z.literal("file"),
    source: z.string().trim().min(1),      // invocation-relative source path supplied by user
  }),
])
```

The image and record form one managed ownership boundary. The metadata name must equal the directory name, the image extension must agree with `mediaType`, and the image must be a regular file inside that directory. Loose legacy image/text files have no managed record and remain critique-only context.

## 4. Finding — entries in `.idiom/reports/<runId>/findings.json`

```ts
const Finding = z.object({
  id: z.string(),                        // "finding-<positive integer>"
  idAliases: z.array(z.string()).optional(), // unique historical noncanonical IDs
  fingerprint: z.string(),               // see "Fingerprints" below
  groupKey: z.string().optional(),       // deterministic: fingerprint inputs minus state and scheme; groups repeats
  createdAt: z.string().datetime(),
  commit: z.string(),                    // target-repo HEAD at capture
  flow: z.string(),
  state: z.string(),
  viewport: z.string(),
  colorScheme: z.enum(["light", "dark"]).optional(), // present when the axis is active
  layer: z.enum(["deterministic", "model"]),
  category: z.enum([
    "overflow-clip", "responsive-break", "contrast", "a11y-label", "target-size",
    "heading-structure", "token-drift", "console-error", "missing-state", "spacing-rhythm",
    "hierarchy", "density", "brand-alignment", "generic-pattern", "reference-mismatch",
  ]),
  severity: z.enum(["blocker", "major", "minor", "info"]),
  confidence: z.number().min(0).max(1),  // deterministic checks emit 1.0
  rule: z.string().optional(),           // "axe:color-contrast" | "idiom:token-drift"
  evidence: z.object({
    screenshots: z.array(z.string()),    // paths relative to the report dir
    references: z.array(z.string()).optional(), // exact reference/anti-reference labels cited by model
    artifacts: z.array(z.string()).optional(), // metadata/observation/etc paths for nonvisual evidence
    domSnippet: z.string().optional(),
    consoleExcerpt: z.string().optional(),
    serverLogExcerpt: z.string().optional(), // owned-server log lines around a 5xx; local only
    axeNodes: z.array(z.unknown()).optional(),
  }),
  explanation: z.string(),
  suggestedArea: z.string().optional(),  // surface-level hint, NEVER a repo file path
  basis: z.enum(["measured", "observed", "judged"]),
  basisDetails: BasisDetails,             // rule measurement, action/timing/result, or stated confidence
  acceptance: Acceptance,                // versioned rule, manual or legacy contract
  verification: z.object({
    kind: z.enum(["deterministic-check", "recapture-visual", "manual"]),
    check: z.string().optional(),        // checkId to re-run on verify
    params: z.record(z.string(), z.unknown()).optional(),
  }),
  status: z.enum(["open", "approved", "rejected", "ticketed", "verified-fixed", "verify-failed"]),
  acknowledgement: z.object({            // set while an acknowledgement is in force
    reference: z.string(),
    at: z.string().datetime(),
    until: z.string().optional(),
    note: z.string().optional(),
  }).optional(),
})
```

Notes:

- `commit` — every finding is keyed to the target repo's HEAD at capture time; this is what makes before/after comparisons meaningful.
- `evidence.artifacts` — optional for backward compatibility and nonempty when deterministic review emits a finding. Paths are report-relative, remain inside the run, and are existence-checked before output. This lets failed states cite metadata without pretending it is a screenshot.
- `evidence.references` — optional for stored-history compatibility. New model findings copy locally validated exact labels here; `reference-mismatch` model output cannot omit them.
- `suggestedArea` — deliberately surface language ("expired-state terminal copy block"), never a file path: the dogfood app's spec standard forbids path prediction in tickets, and the finding text flows into tickets verbatim.
- `acceptance.doneWhen` — observable human criteria, retained unchanged in tickets. The surrounding versioned object records whether and how a machine can recheck the rule.
- `acknowledgement` — written by the review run when the finding has an acknowledgement in force (`idiom decide <finding> --ack`); gates leave such a finding out of `--fail-on` and the new count. It is resolved fresh on every run and never carried forward from an earlier one.
- `verification` — how `idiom verify` proves resolution: re-run a named deterministic check, do a masked visual/DOM comparison against this finding's evidence baseline, or (last resort) flag for manual confirmation.

New findings always use the canonical short name. Historical findings without
`idAliases` remain valid. When a canonicalized record retains migration
history, every alias is unique, differs from `id`, and cannot itself be another
`finding-N` name.

## 5. Finding-name registry — `.idiom/finding-names.json`

```ts
const FindingNameRegistry = z.object({
  version: z.literal(1),
  next: z.number().int().positive(),
  entries: z.array(z.object({
    name: z.string().regex(/^finding-[1-9]\\d*$/),
    fingerprints: z.array(z.string().trim().min(1)).min(1),
    legacyIds: z.array(z.string().trim().min(1)),
  }).strict()),
}).strict()
```

`next` is greater than every reserved number. Names, fingerprints, and legacy
IDs have one owner; arrays contain no duplicates; canonical names never appear
in `legacyIds`. The file is committed shared memory like `decisions.jsonl`.
Missing means an unmigrated version-0 project: read-only commands reconstruct
an in-memory projection, and the next name-aware mutating command writes it
atomically. Local and primary-checkout copies are unioned only when their
identity ownership agrees.

`idiom check` never writes the file when Git tracks it. Names it mints go to
`.idiom/reports/finding-names.json`, a gitignored snapshot of the same shape
that every command reads alongside this file (this file wins a conflict). The
next command that writes this file includes them and removes the snapshot.

Renames of a kept build run's names are appended to the gitignored
`.idiom/reports/finding-renames.jsonl`, one JSON object per line. The
`.idiom/finding-renames.jsonl` earlier versions wrote, in the same format, is
read before it and never written:

```ts
const FindingRename = z.object({
  from: z.string().regex(/^finding-[1-9]\\d*$/),
  to: z.string().regex(/^finding-[1-9]\\d*$/),
  fingerprint: z.string().trim().min(1),
  runId: z.string().optional(), // the kept run that was renamed
})
```

A decision or ticket naming `fingerprint` by `from` is read under `to`
(chains follow: `A → B`, `B → C` reads `A` as `C`). Lines that do not parse
are skipped.

## 6. Unruled decision — entries in `.idiom/reports/<runId>/unruled-decisions.json`

```ts
const UnruledDecision = z.object({
  id: z.string().regex(/^ruling-[1-9]\d*$/),
  fingerprint: z.string(),              // normalized choice-key hash
  choiceKey: z.string().trim().min(1),
  question: z.string().trim().min(1),
  nearestLawExcerpt: z.string().trim().min(1),
  occurrences: z.array(z.object({
    state: z.string(),
    viewport: z.string(),
    colorScheme: z.enum(["light", "dark"]).optional(),
    screenshot: z.string(),             // exact current-run screenshot label
  }).strict()).min(2),
  candidates: z.array(z.object({
    wording: z.string().trim().min(1),
    precedent: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("law"), excerpt: z.string().trim().min(1) }),
      z.object({
        kind: z.literal("governed-surface"),
        screenshot: z.string(), state: z.string(), viewport: z.string(),
        colorScheme: z.enum(["light", "dark"]).optional(),
      }),
    ]),
  }).strict()),
}).strict()
```

Qualification is local and deterministic: at least two distinct state ids,
deduplicated coordinates and precedents, recurrence-first stable ordering, and
a fixed maximum of three records. The cap is independent of findings. An empty
candidate list is valid and means Idiom found no checkable precedent. Invalid
or unsupported observations are discarded individually and counted in the
report; they never become findings or trigger finding repair.

## 7. Ruling-name registry — `.idiom/ruling-names.json`

```ts
const RulingNameRegistry = z.object({
  version: z.literal(1),
  next: z.number().int().positive(),
  entries: z.array(z.object({
    name: z.string().regex(/^ruling-[1-9]\d*$/),
    fingerprint: z.string().trim().min(1),
  }).strict()),
}).strict()
```

Names and fingerprints each have one owner and `next` is above every reserved
number. Compatible local and primary-worktree registries union; divergent
ownership fails closed. Review persists reservations before any artifact or
report cites them; a check does so in the gitignored
`.idiom/reports/ruling-names.json` when Git tracks this file, as for
[finding names](#5-finding-name-registry--idiomfinding-namesjson).

## 8. Recorded ruling — delimited blocks appended to `DESIGN.md`

Each confirmed `idiom ruling` appends a canonical block containing strict JSON
metadata `{ id, fingerprint, choiceKey, outcome, wording?, reason?, recordedAt }` between
`<!-- idiom:ruling:start -->` and `<!-- idiom:ruling:end -->`. `outcome` is
`rule` or `no-rule`; rule outcomes require nonblank `wording`, while no-rule
outcomes forbid both fields. A rule may carry a nonblank `reason`; exploration
uses it to preserve why the chosen direction won, while old ruling blocks stay
valid. IDs and fingerprints are unique across blocks. Markers,
metadata, and placement are parsed strictly, and every pre-existing source byte
must remain an exact prefix of the completed file.

## 8a. Exploration provider output

Exploration accepts exactly three strict candidate records. Each contains a
unique nonblank label and direction, normalized `choiceKey`, generalized
`rule`, inferred `reason`, model finding `category`, repair language, exact
reference labels, and one or more `{ path, oldText, newText }` edits. Paths are
safe project-relative existing files; additions, deletions, renames, output
paths, duplicate paths, and identical old/new text are forbidden. Refinement
uses the same record without a label and is permitted once by the session state.

## 9. Decision — one JSONL line in `.idiom/decisions.jsonl`

```ts
const Decision = z.object({
  at: z.string().datetime(),
  commit: z.string(),
  findingId: z.string(),
  fingerprint: z.string(),
  decision: z.enum(["accept", "reject"]),
  scope: z.enum(["instance", "rule"]).default("instance"),
  reason: z.string().optional(),
  actor: z.string().default("human"), // historical input compatibility
  agent: z.string().min(1).optional(),
})
```

Human reference choices can add `provenance: { build: string, escalation?: string }`.
An additive `decision: "ruling"` variant carries `at`, `commit`, `findingId`,
`fingerprint`, `actor`, optional `agent`, a required nonblank `reason`, validated `resolution`
(the existing RulingResolution), and optional provenance. Its fingerprint and
findingId must match the resolution fingerprint/id. These records never enter
finding judgment, lifecycle or acknowledgement reduction. Existing log bytes and
unknown future variants are preserved. DESIGN.md and log resolutions form one
effective law, with equivalent answers deduplicated and conflicts rejected.

`check` summaries and executed gate JSON add `decisionNeeded` and
`decisionQuestion`. Each pending question has `kind` (`reference-conflict`,
`unruled`, `scaleCluster`), stable `key`, `fingerprint`, canonical `id`, optional `findingIds` (every finding occurrence
the question stands for, across viewports and schemes), `flow`,
`runDirectory`, source `artifact`, `question`, occurrence `coordinates`, resolved
`evidence` paths, `missingCropEvidence`, `citations`, and `options` with labels
and CLI `args` arrays (plus an optional custom-wording input marker). Artifact
paths remain separate from command arguments. Reference questions require both
`idiom:design-decision` and its structured evidence; category or prose alone
never qualifies. `decide --pending --json` wraps these fields with
`interfaceVersion: 1`. See [pending decisions](commands.md#pending-decisions-and-remembered-answers).

The log also holds acknowledgements (`idiom decide <finding> --ack <reference>`): a finding that is a real problem tracked elsewhere. They are not judgments; every reader of accept/reject decisions ignores them.

```ts
const Acknowledgement = z.object({
  at: z.string().datetime(),
  commit: z.string(),
  findingId: z.string(),
  fingerprint: z.string(),
  decision: z.enum(["acknowledge", "unacknowledge"]),
  reference: z.string().trim().min(1).max(500),  // single line; unacknowledge echoes the one it removed
  until: z.string().optional(),                   // YYYY-MM-DD, inclusive
  note: z.string().optional(),
  evidence: z.object({                            // required for acknowledge
    severity: z.enum(["blocker", "major", "minor", "info"]),
    rule: z.string().optional(),
    category: z.string(),
  }).optional(),
  actor: z.string().default("human"), // historical input compatibility
  agent: z.string().min(1).optional(),
})
```

The latest acknowledge or unacknowledge line on a lineage is in force. It lapses after an unacknowledge, when its reference is a ticket in the local tracker that is done, the day after `until`, or when the observed finding is more severe than `evidence.severity` or under a different rule. Idiom versions before acknowledgements reject a log containing these lines.

The file is append-only and committed — the decision history is part of the product context a future agent (or teammate) inherits.

New writes use `actor: "human" | "agent"`; `agent` is an optional runtime label on agent records only. Readers retain historical missing-actor defaults and arbitrary historical actor strings. Other historical strings are unattributed in reports. Runtime detection applies only at write time; reading history never infers an actor from the current process.

Attribution corrections are additional raw log records:

```ts
const AttributionCorrection = z.object({
  at: z.iso.datetime(),
  commit: z.string(),
  findingId: z.string(),
  fingerprint: z.string(),
  decision: z.literal("reattribute"),
  target: z.object({ line: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  actor: z.enum(["human", "agent"]),
  agent: z.string().min(1).optional(), // agent corrections only
  note: z.string().trim().min(1),
}).strict()
```

`target.line` is the original physical one-based line, counting blank and unknown records. `target.sha256` hashes that exact original UTF-8 JSON line, excluding its LF or CRLF terminator. The target must be an earlier ordinary judgment, acknowledgement or ruling with matching commit, findingId and fingerprint. Corrections cannot target corrections, unknown lines or themselves. For example, these two exact lines form a valid original and correction:

```jsonl
{"at":"2026-08-14T12:00:00.000Z","commit":"abc123","findingId":"finding-3","fingerprint":"fp","decision":"accept","scope":"instance","actor":"human"}
{"at":"2026-11-07T12:00:00.000Z","commit":"abc123","findingId":"finding-3","fingerprint":"fp","decision":"reattribute","target":{"line":1,"sha256":"f7eeb7213c3633e0579b64a8b95d8e72e3f03fe87248a80baab705db94f81ed9"},"actor":"agent","note":"Historical build agent; PR #299."}
```

A design-intent answer is a non-finding `intent` record written by `idiom start`. It carries `at`, `commit` (or `"unknown"` outside Git), `findingId: "intent:<question-id>"`, `fingerprint` (SHA-256 of `"idiom-intent-v1\0<id>\0<answer>"`), `decision: "intent"`, `actor` and optional `agent`. Its strict `subject` object has `question` (id), `prompt`, `number` (positive interview position), `answer` (nonempty text), and `source: "answered" | "recommended"`. The latest record per question wins; unchanged answers append nothing. Finding views skip it, and older CLIs preserve it as an unknown record with an upgrade notice. PRODUCT.md and DESIGN.md carry the enforced intent. See [start](commands.md#start).

A learned-correction answer is a non-finding `correction` record written by `idiom learn --accept-correction` or `--decline-correction`. It carries `at`, `commit` (the person's correcting commit), `findingId: "correction:<proposal id>"`, `fingerprint` (SHA-256 of the substitution and its commits; the id is `correction-` plus its first 12 hex characters), `decision: "correction"`, `outcome: "accept" | "decline"`, a non-blank `reason`, `actor` and optional `agent`. Its strict `subject` has `category` (`spacing`, `color`, `type` or `copy`), `statement`, `occurrences[]` (`path`, `subject`, `before`, `after`) and `evidence` (`humanSha`, `originSha`, `agentSha`, `landed`, `verifiedSha`). One answer per proposal: repeating it appends nothing and a different answer is refused. Accepted records appear in `idiom context`; declines only stop the proposal. Finding views and reattribution skip it, and older CLIs skip it as an unknown record with an upgrade notice. See [learn from your own corrections](commands.md#learn-from-your-own-corrections).

A ratification is the record `idiom decide --ratify` writes for each check setting a change loosened ([gate conditions](commands.md#gate-conditions)):

```ts
const Ratification = z.object({
  at: z.iso.datetime(),
  commit: z.string(),
  findingId: z.string().min(1),                 // config:<file>#<path>
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/), // sha256 of file, path, from, to
  decision: z.literal("ratify"),
  subject: z.object({
    file: z.enum([".idiom/project.json", ".idiom/rules.json"]),
    path: z.string().min(1),
    from: z.string(),
    to: z.string(),
  }).strict(),
  reason: z.string().trim().min(12),
  actor: z.enum(["human", "agent"]),
  agent: z.string().min(1).optional(),
}).strict()
```

It clears a loosening only with `actor: "human"` and the same file, path, from and to. It is not a finding decision: finding views, `decide --list`, scorecards and reports skip it, and it cannot be the target of a correction. Older CLIs skip it as an unknown record type.

Both effective readers project corrections onto the original event in append order: last correction wins, a human correction clears the agent label. They return ordinary events only, retaining original order, timestamp, observed commit, reason and decision semantics. Raw history remains available for audit. A correction is never a fresh acceptance, rejection, acknowledgement or ruling.

New `digest.json` records optionally carry `appliedDecisions`: exact raw source identities, decision kind, actor/agent and associated fingerprint/coordinate pairs for the deterministic occurrences actually affected. One source is counted once across coordinates. Rules-file suppression has no decision actor. Digest reads consult effective attribution for those exact sources without changing captured dispositions; older snapshots disclose attribution unavailable. Human, agent and other legacy actors have separate counts, with acknowledgements counted separately from accept/reject judgments.

## 9a. Rating — one JSONL line in `.idiom/ratings.jsonl`

Written by `idiom rate`, only when a person is at a terminal. Experimental.

```ts
const Rating = z.object({
  version: z.literal(1),
  finding: z.object({ id: z.string().min(1), fingerprint: z.string() }),
  rule: z.string().optional(), // absent for model critique
  runId: z.string().min(1),
  answer: z.enum(["real", "wrong", "unsure"]),
  at: z.iso.datetime(),
  rater: z.literal("person"),
})
```

One line per finding, keyed by `fingerprint` (by `id` when the fingerprint is empty). Rating a finding again rewrites the file with the new answer in place of the old; a reader that meets two lines for one finding (after a merge) keeps the last. Lines a reader cannot parse are skipped and kept.

## 10. Decision brief — `.idiom/briefs/<slug>.json`

Written by `idiom brief record` or `idiom brief "<request>" --research` beside the rendered `<slug>.md`. The input is the same object without `version`, `rubricVersion`, `createdAt`, `updatedAt` and `researchRun`, with `slug` optional (derived from the title). Validation rules are in [brief.md](brief.md#validation).

```ts
const StoredBrief = z.object({
  version: z.literal(1),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64),
  title: z.string().trim().min(1).max(120),
  request: z.string().trim().min(1).max(20_000),   // verbatim
  decision: z.string().trim().min(1),              // the design question
  screenQuestion: z.string().trim().min(1).optional(), // one line; CR/LF rejected
  inventory: z.array(z.string().trim().min(1)).min(1).optional(), // real objects and magnitudes
  requestNamedIdea: z.boolean(),
  triage: z.object({ verdict, reason, questions }).optional(),
  research: z.array(z.object({
    question: z.string(),
    findings: z.union([
      z.array(z.object({ claim: z.string(), source: httpUrl, verified: z.enum(["hands-on", "read"]) })).min(1),
      z.literal("nothing found"),
    ]),
  })).min(1),
  options: z.array(z.object({
    id: slug, title: z.string(), summary: z.string(),
    kind: z.enum(["requester", "alternative", "dont-build"]),
    cost: z.object({ space: z.string(), steps: z.string(), concepts: z.string(), code: z.string() }),
    rejectedBecause: z.string().optional(),       // every option but the recommendation
    label: z.string().max(40).optional(),         // one line; the answer label in the ask
    sketch: z.string().optional(),                // ASCII, ≤16 lines of ≤72 characters; the ask's preview
  })).min(2).max(4),
  recommendation: z.object({ option: slug, reason: z.string() }),
  acceptanceCriteria: z.array(z.object({
    kind: z.enum(["geometry", "input-states", "contrast", "behaviour"]),
    statement: z.string(),
  })).min(1),
  outOfScope: z.array(z.string()).default([]),
  status: z.enum(["proposed", "decided", "superseded"]).default("proposed"),
  decidedBy: z.string().optional(),               // required when decided
  supersededBy: slug.optional(),                  // required when superseded
  stakes: z.enum(["low", "high"]).optional(),     // read as "high" when absent
  reversible: z.boolean().optional(),             // read as false when absent
  chosenOption: slug.optional(),                  // decided only; the recommendation when absent
  rubricVersion: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  researchRun: z.object({                         // Idiom-owned; only --research writes it
    provider: z.enum(["claude-code", "anthropic", "codex"]),
    model: z.string(),
    budgetMs: z.number().int(), durationMs: z.number().int(), calls: z.number().int(),
    turns: z.number().int().optional(),           // each figure only when the provider exposed it
    searches: z.number().int().optional(),
    tokens: z.object({ input: z.number().int(), output: z.number().int() }).optional(),
    incomplete: z.object({                        // the run stopped at its budget or a bound
      stage: z.enum(["research", "options"]),
      note: z.string(),
      unresearched: z.array(z.string()),          // triage questions, verbatim
    }).optional(),
  }).strict().optional(),
});
```

When `researchRun.incomplete` is set, `status` must be `proposed`, `research` may be empty, and `decision`, `requestNamedIdea`, `options`, `recommendation` and `acceptanceCriteria` are either all present or all absent. Without it, every field above is required as shown.

### Stored triage — `.idiom/briefs/triage/<id>.json`

Written by every model `idiom brief triage` (and by `idiom brief plan` when it triages first). The id is `triage-` plus the first 10 hex characters of sha256(`<rubricVersion>\n<request>`), so re-triaging a request overwrites its own record.

```ts
const StoredTriage = z.object({
  version: z.literal(1),
  id: z.string().regex(/^triage-[0-9a-f]{10}$/),
  request: z.string(),
  rubricVersion: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  verdict: z.enum(["design decision", "no design decision"]),
  reason: z.string(),
  questions: z.array(z.string()),
}).strict();
```

### Research plan — `idiom brief plan --json`

```ts
type BriefPlan = {
  request: string;
  triageId?: string;
  noDecision?: true;                              // a no-design-decision triage
  questions: { question: string; check: string[] }[];
  references: Record<string, { name: string; note: string }[]>;   // by tier: bar, always, floor, …
  referencesNote?: string;                        // when none are configured
  checks: { id: "hover" | "touch" | "keyboard" | "small-screen" | "empty-state" | "error-state"; check: string }[];
  standards: { topic: string; look_for: string; url: string }[];
  budget: { minutes: number; searches: { min: 3; max: 6 } };
  rules: string[];
  inventoryInstructions: string[];                // gather screen question and real inventory before options
  stateChecklist: string[];                       // all block/item states and a named opened-state JSON example
  recordShape: object;                            // the brief input skeleton, placeholders to replace
  recordRules: string[];
  next: string[];
};
```

### Record result — `idiom brief record --json`

```ts
type BriefRecordResult = {
  slug: string;
  outcome: "created" | "updated";
  status: "proposed" | "decided" | "superseded";
  markdownPath: string;                           // project-relative
  ask: null | {                                   // null unless proposed
    decision: string;                             // ends with "?"
    recommendation: string;                       // option id
    options: { id: string; label: string; description: string; preview?: string }[];  // recommended first
    proceed: { allowed: boolean; reason: string };
    askUserQuestion: { questions: [{ question: string; header: "Design call"; multiSelect: false;
      options: { label: string; description: string; preview?: string }[] }] };
    text: string;                                 // plain-text version
  };
};
```

## Design verdict

`designVerdict` in `check --json` (full run, `--changed`, and the skipped and ran forms of `--gate`) and `quick --json`, and the whole output of the `idiom_verdict` MCP tool. It is the one object another skill or agent reads to prove UI it produced: what failed, where, the measurement, and when it counts as fixed.

```ts
designVerdict: {
  version: 1,
  status: "pass" | "fail" | "unjudged" | "not-covered",
  reason?: string,              // always present for unjudged and not-covered
  failOn: "blocker" | "major" | "minor" | "never", // the threshold blocking was computed at
  blocking: number,             // findings with blocking: true
  findings: Array<{
    id: string,
    rule: string,               // the check id, as docs/rules.md lists it
    severity: "blocker" | "major" | "minor" | "info",
    blocking: boolean,
    flow?: string,              // absent for quick
    where: string,              // "state/viewport[/scheme]"
    element?: string,           // the selector, when the finding has one
    measurement: string,        // what was measured, or the problem statement
    fixedWhen: string[],        // the conditions that hold once it is fixed
    evidence: string[],         // absolute paths: crop or screenshot, filmstrip, action timeline
  }>,
  unjudgedFlows?: string[],     // gate flows with no usable comparison
  notCoveredFiles?: string[],   // changed files no captured state renders
}
```

Status, first match wins (the same order as exits 1, 3 and 4):

1. `fail` — at least one finding blocks: at or above `failOn`, new (not pre-existing), not acknowledged, and not held as a pending reference-conflict decision. `quick` always uses `failOn: "major"`.
2. `unjudged` — something stopped the design being judged: deferred captures (host timeout or run budget), a baseline that could not be recorded, a flow with selected states that could not be checked, a gate flow with no usable comparison, check settings this change loosened, quick captures that failed, or design decisions waiting for a human (`idiom decide --pending`). `reason` says which. Flows with no affected states after changed-file mapping and explicit scope do not make the verdict unjudged.
3. `not-covered` — the change touches UI that no configured state renders, so nothing was seen; `notCoveredFiles` names the files.
4. `pass` — otherwise. A gate skipped because no UI changed passes with its skip line as `reason`.

`status` describes the design, not the process: `--deferred warn` still reports `unjudged` while exiting 0, and no exit code depends on this object. Findings from flows the gate leaves unjudged are listed with `blocking: false`. The string `verdict` field of `check --json` is unchanged. A payload with no `designVerdict` key means the run did not happen: read `failure`.

Semver rules. `version` is the verdict's own number. Within a version, fields are only added. Removing or retyping a field, adding a `status` value, or changing what a status means bumps `version` and the interface version together, under the [deprecation policy](stability.md#deprecation-policy). Rule ids follow [rules](rules.md). Consumers ignore fields they do not know and treat an unknown `status` as `unjudged`.

## Fingerprints

```
fingerprint = sha256(category | flow | state | [colorScheme] | rule | selectorHint)
```

`colorScheme` participates only when the project has activated the axis; singleton fingerprints remain byte-identical. On opt-in, the scheme equal to `capture.colorScheme` inherits both prior scheme-less hash forms as aliases.

The fingerprint is the identity of a *kind* of problem, independent of the run that observed it. Before hashing, Unicode is normalized to NFKC, whitespace and CSS combinator spacing are canonicalized, and class tokens are sorted within every compound selector. Browser-observation generated/hashed classes are discarded when the compound retains a tag, ID, attribute, or stable class. If every class in a compound is generated and no structural anchor remains, the original class token is retained: identity stability is preferable to collapsing unrelated elements into one permanent memory key. Stable IDs, attributes, tag names, pseudo-selectors, and non-CSS semantic hints remain. The previous normalization/hash is calculated as a private compatibility alias while matching, but newly written findings contain only the canonical fingerprint. Existing decisions and ticket identities therefore remain effective without rewriting append-only history.

The fingerprint serves two roles:

1. **Dedup** — the same issue re-observed in a later run joins the existing finding's lineage rather than appearing as new.
2. **Decision-memory key** — rejections with `scope: "rule"` suppress *every future finding* with a matching fingerprint.

## Finding status lifecycle

```
open ──(idiom decide --accept)──▶ approved ──(idiom tickets)──▶ ticketed ──(idiom verify)──▶ verified-fixed
  │                                                                              └──▶ verify-failed
  └──(idiom decide --reject)──▶ rejected
```

Every review artifact is an occurrence. Occurrences with a canonical fingerprint, compatibility alias, or already-reused ID form one lineage whose first published ID is permanent. The catalog retains all historical fingerprint/ID pairs. Decisions, ticket discovery, and verification checkpoints resolve canonical and historical IDs to that lineage. `idiom decide --list` reduces those sources without writing: it reports first/latest observation, count, aliases, decision, ticket, verification outcome, and the complete ordered path.

Successful canonical tracker ticket creation or generated-filename discovery atomically checkpoints `ticketed` in the latest occurrence. Custom `--out` drafts do not write lifecycle status because they are not tracker tickets and must not suppress a later canonical emission. Emission also scans strict `idiom:finding` blocks in Markdown tickets across every tracker state and matches their exact historical `{ findingId, fingerprint }` pair to a lineage. This embedded record is authoritative even when humans consolidated several findings into an arbitrarily named ticket and removed the redundant standalone files: the lineage is reported already resolved and checkpointed `ticketed`. Any historical `ticketed` or `verified-fixed` occurrence likewise suppresses re-emission even if no matching ticket file remains. The shared catalog writer can subsequently checkpoint `verified-fixed` or `verify-failed`; it rejects verification outcomes before ticketing and never downgrades a verification result on a ticket retry or embedded-record checkpoint. This is the persistence boundary for a future verification command, not verification execution. `verify-failed` means a later verifier found that the implementation did not resolve the finding.

## Decision-memory semantics

- **`scope: "instance"`** — judgment about this occurrence only. It is resolved by stable lineage ID plus the recorded commit: replaying the same commit does not re-prompt or re-ticket, while a re-observation on a later commit is open again and requires a new decision.
- **`scope: "rule"`** — standing judgment. `idiom review` consults `decisions.jsonl` before emitting: the latest rule-scope decision across a lineage's canonical and legacy fingerprints controls suppression, so a later acceptance cancels an earlier rejection. Suppressed candidates are visible, but **never counted against the configured finding cap** and never sent to the model as open issues. Every eligible deterministic finding is sent as duplicate-avoidance context; after model critique succeeds, both layers are deduplicated and ranked by severity, confidence descending, and canonical fingerprint. Only the configured number is written to `findings.json`; the report's evaluated-but-not-selected section retains the remaining eligible findings in that same order.
- `.idiom/rules.json` holds human-authored permanent suppression and severity policy — configuration, as opposed to the judgment history in `decisions.jsonl`. File-backed suppressions have the same partition/cap behavior as rule-scope rejections. Every review contains a suppressed-findings appendix naming the exact decision or rules override and reason; active severity changes name the override and show `original -> effective`.

## Project rules

An absent `.idiom/rules.json` means `{ "version": 1, "overrides": [] }`. If the file is present, read, JSON, and schema errors are fatal and use project-relative field paths. The exact shape is:

```json
{
  "version": 1,
  "overrides": [
    {
      "id": "intentional-compact-booking-action",
      "match": { "flow": "booking", "category": "target-size" },
      "action": "suppress",
      "reason": "This compact control is paired with a larger equivalent action."
    },
    {
      "id": "terminal-density-is-low-impact",
      "match": { "flow": "booking", "state": "expired", "rule": "design:terminal-density" },
      "action": "severity",
      "severity": "minor",
      "reason": "Terminal states are deliberately quiet."
    }
  ]
}
```

Override IDs must be unique and nonblank. `match` must be nonempty and supports only `fingerprint`, `category`, `flow`, `state`, and `rule`; its fields are ANDed. `action` is exactly `suppress` or `severity`. `severity` is required only for a severity action and must be `blocker`, `major`, `minor`, or `info`. `reason` is required and nonblank. Overrides run in file order: suppression dominates any severity match, and the last matching severity override is effective.

## Worked examples

### `.idiom/flows/booking.json` for the booking example

```json
{
  "id": "booking",
  "title": "Recipient booking page",
  "intent": [
    "A recipient understands whose time they are looking at and what is being offered within two seconds.",
    "A recipient decides and books in one screen with zero learned UI.",
    "Terminal states (expired, taken, withdrawn) read as calm, resolved outcomes, not errors."
  ],
  "setup": [
    {
      "run": "bun run seed:booking",
      "env": { "BOOKING_DATA_DIR": "${dataDir}", "BOOKING_DATABASE_URL": "" },
      "captureStdout": true
    }
  ],
  "states": [
    {
      "id": "valid-anonymous",
      "description": "Bookable offer, recipient not known — name and email form shown",
      "urlFrom": {
        "source": "setup-stdout",
        "pattern": "EXPECT ANONYMOUS.*http://localhost:3000(\\S+)",
        "append": "?tz=America/New_York"
      },
      "expect": { "status": 200, "selectorPresent": ["form"] },
      "mask": ["time", "[data-slot-time]"]
    },
    {
      "id": "valid-known",
      "description": "Bookable offer for a known recipient — one-click confirm",
      "urlFrom": {
        "source": "setup-stdout",
        "pattern": "EXPECT KNOWN.*http://localhost:3000(\\S+)",
        "append": "?tz=America/New_York"
      },
      "expect": { "status": 200 },
      "mask": ["time", "[data-slot-time]"]
    },
    {
      "id": "expired",
      "description": "Offer expired before booking",
      "urlFrom": {
        "source": "setup-stdout",
        "pattern": "EXPECT EXPIRED.*http://localhost:3000(\\S+)",
        "append": "?tz=America/New_York"
      },
      "expect": {
        "status": 200,
        "textPresent": ["These times have expired."],
        "selectorAbsent": ["form"]
      },
      "mask": ["time", "[data-slot-time]"]
    },
    {
      "id": "taken",
      "description": "Slot already booked by someone else",
      "urlFrom": {
        "source": "setup-stdout",
        "pattern": "EXPECT TAKEN.*http://localhost:3000(\\S+)",
        "append": "?tz=America/New_York"
      },
      "expect": {
        "status": 200,
        "textPresent": ["That time has been booked."],
        "selectorAbsent": ["form"]
      },
      "mask": ["time", "[data-slot-time]"]
    },
    {
      "id": "confirmed",
      "description": "Recipient's own completed booking",
      "urlFrom": {
        "source": "setup-stdout",
        "pattern": "EXPECT CONFIRMED.*http://localhost:3000(\\S+)",
        "append": "?tz=America/New_York"
      },
      "expect": { "status": 200, "textPresent": ["You said when."] },
      "mask": ["time", "[data-slot-time]"]
    },
    {
      "id": "withdrawn",
      "description": "Host withdrew the offer",
      "urlFrom": {
        "source": "setup-stdout",
        "pattern": "EXPECT WITHDRAWN.*http://localhost:3000(\\S+)",
        "append": "?tz=America/New_York"
      },
      "expect": { "status": 200, "selectorAbsent": ["form"] },
      "mask": ["time", "[data-slot-time]"]
    },
    {
      "id": "not-found",
      "description": "Unknown link",
      "url": "/b/nope/nope?tz=America/New_York",
      "expect": { "status": 404 }
    },
    {
      "id": "error-name",
      "description": "Form validation error: missing name",
      "urlFrom": {
        "source": "setup-stdout",
        "pattern": "EXPECT ANONYMOUS.*http://localhost:3000(\\S+)",
        "append": "?tz=America/New_York&error=name"
      },
      "expect": { "status": 200, "selectorPresent": ["form"] },
      "mask": ["time", "[data-slot-time]"]
    }
  ]
}
```

Exact `urlFrom` patterns and the seed's real stdout labels are pinned down in backlog T2 against actual seed output; the shapes above show the mechanism. Mask selectors likewise get verified against the rendered DOM.

### Example finding

```json
{
  "id": "finding-3",
  "idAliases": [
    "IDM-20260814a-3"
  ],
  "fingerprint": "9f2c41d0e6b8a75c3d1f0e9b2a4c6d8e0f1a2b3c4d5e6f708192a3b4c5d6e7f8",
  "createdAt": "2026-08-14T18:22:04Z",
  "commit": "b1946ac92492d2347c6235b4d2611184e0f7a8c3",
  "flow": "booking",
  "state": "expired",
  "viewport": "mobile",
  "layer": "deterministic",
  "category": "contrast",
  "severity": "major",
  "confidence": 1,
  "rule": "axe:color-contrast",
  "evidence": {
    "screenshots": [
      "expired/mobile/screenshot.png"
    ],
    "axeNodes": [
      {
        "target": [
          ".terminal-note"
        ],
        "contrastRatio": 3.1,
        "required": 4.5
      }
    ]
  },
  "explanation": "The explanatory note on the expired state has insufficient contrast against its background.",
  "suggestedArea": "expired-state terminal copy block",
  "acceptance": {
    "version": 1,
    "kind": "rule",
    "doneWhen": [
      "The expired-state note measures at least 4.5:1 contrast on both viewports."
    ],
    "rule": "axe:color-contrast",
    "check": "contrast",
    "coordinate": {
      "flow": "booking",
      "state": "expired",
      "viewport": "mobile"
    },
    "requiredCoordinates": [
      {
        "flow": "booking",
        "state": "expired",
        "viewport": "mobile"
      },
      {
        "flow": "booking",
        "state": "expired",
        "viewport": "desktop"
      }
    ],
    "target": {
      "kind": "selectors",
      "selectors": [
        ".terminal-note"
      ]
    },
    "condition": {
      "kind": "rule-clear",
      "parameters": {
        "required": 4.5,
        "unit": "ratio"
      },
      "settingsIdentity": "f9fea892daa53d62ed7906ad290b98cc6021dcb38fac12a7e547a9edee99d3d4",
      "allowRemoval": false
    }
  },
  "verification": {
    "kind": "deterministic-check",
    "check": "contrast"
  },
  "status": "open",
  "basis": "measured",
  "basisDetails": {
    "kind": "measured",
    "rule": "axe:color-contrast",
    "summary": "The note measures 3.1:1 contrast; the required minimum is 4.5:1.",
    "measurement": {
      "contrastRatio": 3.1,
      "required": 4.5,
      "unit": "ratio"
    }
  }
}
```

### Example `decisions.jsonl` lines

```jsonl
{"at":"2026-08-14T19:01:12Z","commit":"b1946ac92492d2347c6235b4d2611184e0f7a8c3","findingId":"finding-3","fingerprint":"9f2c41d0e6b8a75c3d1f0e9b2a4c6d8e0f1a2b3c4d5e6f708192a3b4c5d6e7f8","decision":"accept","scope":"instance","reason":"Real readability problem on the only explanatory text in the state.","actor":"human"}
{"at":"2026-08-14T19:03:40Z","commit":"b1946ac92492d2347c6235b4d2611184e0f7a8c3","findingId":"finding-5","fingerprint":"1a7e5c2b9d4f8036e1c7a9b5d3f2e8c4a6b0d9e7f5c3a1b8d6e4f2c0a9b7d5e3","decision":"reject","scope":"rule","reason":"The quiet single-column density on terminal states is intentional; do not raise density findings against booking terminal states again.","actor":"human"}
{"at":"2026-11-06T15:20:02Z","commit":"b1946ac92492d2347c6235b4d2611184e0f7a8c3","findingId":"finding-12","fingerprint":"3c9d0e7a1b5f4826c0e8a6d4b2f1e9c7a5d3b0f8e6c4a2d1b9f7e5c3a0d8b6f4","decision":"acknowledge","reference":"ABC-123","until":"2026-12-01","note":"Tracked in Jira","evidence":{"severity":"major","rule":"idiom:target-size","category":"target-size"},"actor":"human"}
```

## Recorded finding baseline — `.idiom/baselines/<flow>.json`

Published flows also record pixel baselines: `baseline record` copies each
tuple's screenshot to `<baselines>/<flow>.pixels/<state>--<viewport>[--<scheme>][--<combination-slug>].png`,
overwriting what is there and removing images no current tuple maps to. The
directory is committed beside the JSON.

Observation artifacts (version 2) of published tuples carry two optional
fields; other captures omit them, and older artifacts load without them
(the image part of `published-budget` then reports unavailable coverage):

- `images` — every `<img>` after a ~500ms decode wait: `selector`, `src`,
  `currentSrc`, `complete`, `naturalWidth`, `naturalHeight`, `visible`.
  SVG `<image>` is not recorded.
- `failedImageRequests` — `{ url, reason }` per image request that failed
  (`request.failure().errorText`) or answered 400 or above (`HTTP <status>`),
  deduplicated by URL, `data:` URLs ignored.

The strict version-1 schema lives in `src/baseline/schema.ts`. A file has
`version: 1`, `flow`, and `records` (newest recordings first, capped at 20).
Each record contains `commit` (40- or 64-character lowercase hex), optional
`tree` (the commit's Git tree id, same shape; written by Idiom 0.26 and later
and used by `idiom baseline rebase` to re-anchor a record after a history
move; older records omit it), ISO `recordedAt`, `idiomVersion`, `configHash` (`sha256:<64 hex>`), and `tuples`.
Each tuple has `state`, `viewport`, optional `colorScheme` and `combination`,
and `findings`: fingerprint, aliases, category, rule, raw severity, selector.
Empty captured tuples are retained. Screenshots and observation artifacts are
excluded. Recording the same commit replaces its record; tuples and findings
are sorted for stable diffs.

The hash covers the complete schema-normalized project `checks` block and
sorted deterministic check IDs, including capture-affecting settings. Comparison
warns on hash mismatch and uses nearest reachable Git ancestry, then recording
time for ties. `check --since-baseline` JSON exposes `findings` (new),
`preExisting`, `preExistingFindings`, `fixed`, `blocking`, and `baseline`
(commit, recording time, file path, commit distance, original config hash,
optional stale reason, uncovered tuple keys). `review --since-baseline` uses
the same fields in `comparison`, with a separate `unclassified` model count,
and persists that object as `baseline-comparison.json`. Fixed rows retain raw
baseline severity. New and pre-existing rows retain effective severity and
canonical IDs; the same ID can occur at multiple tuple coordinates. A row with
`occurrenceOnly: true` has no separately stored finding at that coordinate;
like a `deferred` row, its text has no standalone Decide command.


Probe budgets are positive integer milliseconds: `checks.probe.controlTimeoutMs`
defaults to `5000`, and `checks.probe.stateTimeoutMs` to `60000`, including when
`probe` or either field is omitted. The control budget spans explanation
hover/focus, actions, the effect window and cheap restoration. Full replay has a
separate deadline. Web captures size one flow allowance from the wall clock.
Each round gets the time left before a 400s run target (less a 20s reserve) on
every capture lane, at most stateTimeoutMs per state; the first round gets at
least stateTimeoutMs per lane. Rounds
divide it by assigned work and refund unused shares. Later rounds probe controls
that an assigned state left unfinished, in another state that shows them. Each
state's nested cap is one quarter of its current share, within that allowance;
in a planned flow, nested check candidates are bounded only by the state deadline. Standalone library probes retain the per-state
budget. Zero never disables a budget. Placement defaults are unchanged.

`checks.probe.flowBudgetMs` is the run target in non-negative integer
milliseconds. It is optional and has no schema default: an omitted key resolves
to 400000 in code, so existing configuration hashes are unchanged. `0` means no
target: each state's lease is the capture's remaining lifetime, and the nested
and held-replay fractions are off. It is scheduling, so it is excluded from the
captured-settings identity. `run.json` records the effective target as
`probe.flowBudgetMs` for web runs; older runs omit it.

`checks.probe.idleWaitMs` is the longest wait, in non-negative integer
milliseconds, for an idle host before re-capturing a flow whose probe reached
none of its candidates under host pressure. It is optional with no schema
default (resolves to 60000 in code); `0` means no wait and no retry. It is
scheduling, so it is excluded from the captured-settings identity.

`checks.probe.enabled` defaults to `true` (it was `false` through v0.8.0), so
web flows probe once per state at the first selected viewport unless it is set
to `false` or a state sets `probe: false`. Generated toggle-combination states
stay unprobed unless their base sets `probe: true`.

Component observations (`observations.components[]`) gain two optional fields
for sizes inferred from the design file. `inferred` is
`{ source, words, axis?, matchedBy? }`: `source` is `"<designFile>:<line>"`, `words` the
lowercased singular name words the selector was resolved from, and `axis`
(`width` or `height`) marks a one-axis statement, which is judged on that axis
only; the other stored dimension is the first match's measured size.
`matchedBy: "modifier"` marks a shape name (`… dot`, `circle`, `indicator`, …)
whose full word run matched nothing, resolved instead by its modifier words on
textless, non-interactive elements (`layers-override` for "override dot").
`unresolved: true` records an inferred component no class or aria-label words
matched; it has `rects: []` and an empty `selector`, which is allowed only then.
Older observations without these fields remain valid.

`capture.maxMinutes` is a finite positive number (fractional minutes allowed),
default `30`. It bounds one entire capture invocation from source/setup/build
through launch, measurement, tuples, publication and teardown, including Electron
and captures without probing. Timeout diagnostics freeze the active state,
viewport, scheme and step; coordinates are `pending` before tuple work. Owned
resources receive at most five seconds of additional cleanup grace.
`capture.stateMaxMinutes` is optional and finite positive; it limits the time
any of one state's work is in flight, and a state over it fails as
`state-budget` tuple failures while the run continues.

V2 observations remain compatible with old probe artifacts. Optional result
fields are `elapsedMs` (finite, nonnegative), `status` (`completed`, `timed-out`
or `not-reached`), `timeoutScope` (`control` or `state`) and `reusedFrom` (the
assigned state whose result for the same control was reused; it may appear
later in tuple order, and reused rows have no attempt `elapsedMs` or `timings`).
Optional `timings` records finite nonnegative `clickMs`, `effectWindowMs`,
`restoreCheckMs`, `escapeMs` and `replayMs` for an attempt. `replayRequired`
marks an attempt that left a persistent change requiring replay before the next
control. A no-replay distribution excludes that flag and attempts with positive
`replayMs`. `not-reached` results were never attempted (`maxControls`, the
flow budget share, repeated-row sample, modal blockage, no state that shows the
control able to finish it, flow probe time exhausted, or the nested-menu budget or
limit) and carry `skipped: "not reached: <reason>"`. Timed-out results retain identity,
partial effects and a `skipped: "timed-out: …"` marker, with no duplicate-entry
signature. The probe's status also accepts `timed-out`, with optional `selector`
and `step` for state expiry. Controls are never retried after timeout; partial
results survive page replacement and state expiry. `print` and `download` join
the effect enum. Native UI is suppressed for the whole disposable probe lifecycle,
independently of `respectControlIntent`.

Quick review's probe artifacts add an optional `safety` ledger; configured flows
and older artifacts omit it. `policy` is `third-party`. `origins` lists the
origins top-level navigation may stay on (the page's URL and its settled origin
after any redirect). `requests.sent` and `requests.blocked` count routed requests
by upper-case HTTP method; every method in `sent` is `GET`, `HEAD` or `OPTIONS`.
`blocked` counts `crossOriginNavigation`, `formSubmission`, `download`, `popup`,
`windowOpen`, `beforeunload` and `permission`, and `skipped.destructive` counts
controls never clicked because of a destructive name. All counts are nonnegative
integers. A blocked action maps to an existing effect so it is never judged a
dead control: a blocked navigation is `navigation`, a vetoed submission is
`network`, and a denied permission prompt is `dialog`.

Live progress is emitted only through an optional library `onProbeProgress`
callback; the CLI writes it to stderr, keeping JSON stdout parseable. `run.json`
timings optionally carry `slowestControls`, at most five entries sorted by elapsed
time descending with stable coordinate/selector/name ties. Entries contain
`state`, `viewport`, `colorScheme`, `selector`, `name`, `elapsedMs` and `outcome`
(`completed` or `timed-out`). Stored reviews replay those historical timings;
old records omit the list. Timings never participate in finding identity.
`run.json` timings also optionally carry `capture`, a phase timing (`status`,
`ms`) for the wall clock from browser (or Electron) launch to the last tuple
settled; older records omit it. Check JSON adds `timing`: `totalMs`,
`phases.{build,serverStart,capture,probe,checks}` (phase timings; `probe` is
summed lane time, included in `capture`), `slowest` (`build`, `server start`,
`capture`, `probe` or `checks`), `probeIncludedInCapture: true`, and
`historical: true` for `--from`/`--latest`. A `--gate` check's summary adds
`gate` (`plan`, `skippedWork`, `estimateMs`, `budgetMs`).

Probe artifacts optionally carry `fingerprints`, a map from control identity
key to a SHA-1 of the control's identity, rounded bounding box, a fixed set
of computed styles and trimmed text, recorded on every probed run. The build
gate (`idiom check --gate`) compares against them to probe only controls that
render differently; controls it leaves out are `not-reached` with
`skipped: "not reached: gate: unchanged since <runId>"`. Older artifacts omit
the map.

`run.json` also records `capture.reducedMotion`, the `prefers-reduced-motion`
mode every tuple was captured under (`project.capture.reducedMotion`). State
coverage reads it; records written before it existed fall back to a tuple's
motion artifact, and otherwise report both modes missing until recaptured.


## First-seen attribution — `.idiom/reports/<runId>/attribution.json`

Written by `check` beside `digest.json`, before the report renders. It is a
separate file so that a reader of `digest.json` never sees new fields. The
report, `digest` and `decide --list` only read it.

```ts
const Cause = z.object({ commit: z.string(), subject: z.string(), tickets: z.array(z.string()) });
const Attribution = z.object({
  version: z.literal(1),
  flow: z.string(),
  runId: z.string(),
  commit: z.string(),             // this run's commit
  dirty: z.boolean(),
  previous: z.object({ runId: z.string(), commit: z.string(), dirty: z.boolean(), completedAt: z.string() }).nullable(),
  configChanged: z.boolean(),     // checks configuration hash differs from previous
  introductions: z.array(z.object({
    id: z.string(),
    fingerprint: z.string(),
    where: z.string(),            // state/viewport[/scheme][#combination]
    state: z.string(),
    range: z.object({
      from: z.string(),           // full SHA, last seen without the finding
      to: z.string(),             // full SHA, this run
      commits: z.number().int().nullable(), // first-parent count; null when not linear
      linear: z.boolean(),
      fromDirty: z.boolean(),
      toDirty: z.boolean(),
    }),
    candidates: z.array(Cause).optional(),     // oldest first
    candidatesOmitted: z.string().optional(),  // why candidates were not computed
    likely: Cause.optional(),                  // exactly one candidate
  })),
});
```

`previous: null` means there was no earlier complete full run of the flow; the
file is still written. An introduction is recorded only for an open, non-info
design occurrence that is new at a coordinate both runs captured.

## Design comparison evidence

State `design` is optional. It is a nonblank string (a local HTML
file/directory, a local PNG/JPEG/WebP image, an absolute HTTP(S) HTML URL, or a
Figma frame URL with `node-id`); a `{ source, name?, viewport?, colorScheme? }` or
`{ site, name?, viewport?, colorScheme? }` object, where `site` is an absolute
HTTP(S) URL without credentials for a live reference site; or a non-empty array of
either (explicit names unique). Filesystem entry-point checks, image content
sniffing and HTTP media/status/access checks happen at capture. URL credentials,
unsupported schemes and remote image inputs are rejected. Both web and Electron
authored state schemas accept the field.

An opted-in app tuple's metadata contains a version-1 `design` descriptor: declared
source, resolved source provenance, exact state/viewport/dimensions/scheme,
reference runtime version, captured/failed status, failure reason, and contained
report-relative paths. Reference files live beneath `<state>/<viewport>[/<scheme>]/design/`:

- `observations.json`: the same V2 schema as the app, with optional border-side styles.
- `screenshot.png`, `dom.html`, `console.jsonl`, `axe.json`: captured reference evidence.
- `source.json`: source descriptor and provenance; deliberately not `metadata.json`.
- `matches.json`: version-1 one-to-one pairs with stable IDs, actual match tiers,
  matched-parent IDs, and unmatched selector sets on both sides.

`resolved.kind` is `file`, `url`, `inline`, `site`, `image` or `figma`. A site reference
writes the same seven files as an HTML design. An image reference instead records
`resolved.mediaType` and `resolved.sha256` (of the original bytes) and writes:

- `screenshot.png`: the image scaled to the tuple's viewport width, full height.
- `reference.<png|jpg|webp>`: the original image bytes.
- `console.jsonl`, `source.json`: as above.
- `regions.json`: version 1, `offset` (CSS px; design y = app y + offset),
  `compared` (the app band that overlapped), `uncompared` bands with their `side`,
  up to 20 `regions` (`region-N` id, app `rect`, `designRect`, `owner` selector or
  null, covered `elements`, `changedCells`, `cells`, `meanDelta`) and `omitted`.

For a local HTML board, `source.json` may carry `notes`: component markers in its
source that no rendered element shows. Tagged elements in `observations.json` have
a `data-idiom-component` attribute holding `{ i, name, scope?, variant?, size? }`.
In the app's own `observations.json`, `componentSignatures` lists the
`design.appComponents` names that were looked for, and an element's `components`
the ones it is marked as (`{ name, variant?, size? }`).

The descriptor schema requires exactly the artifact set for its kind. On load,
image regions are recomputed from both screenshots and the app observations and
must equal `regions.json`; the original bytes must match `sha256`.

A Figma reference has no `dom.html`, `console.jsonl` or `axe.json` (those
descriptor paths are optional); it writes `figma.json`, the frame's node tree, in
their place. Its descriptor has `resolved.kind: "figma"` and a `figma` object:
`fileKey`, `nodeId`, `version`, `lastModified`, frame `width`/`height`,
`variables` (`"resolved"` or `"unavailable: <why>"`), the node `link`, and the
project-relative `cache` directory. With several references, each descriptor
carries its `name`, files live under `design/<name>/`, metadata `design` is the
first descriptor and `designs` lists all of them. When a state's references did
not apply to a tuple (another viewport or scheme), metadata records
`designNotApplicable` and the check's coverage reason says where they apply.

Declared failures keep `source.json` and available evidence. The loader validates
schemas, path containment (including symlinks), coordinates and match agreement.
Missing required reference files yield unavailable comparison coverage. Historical
metadata without a descriptor remains undeclared even if today's manifest adds one.

`Finding.evidence.designDrift` is versioned and contains pair ID/method, property,
design/app raw and normalized values, applied numeric allowance, distinct counterpart
selectors, matched-parent contexts, optional sibling identity for gaps, and labelled
report-relative crop paths. Absent-side values/selectors are null. Image region
findings use method `region`, property `visual`, null values, and an extra `region`
object: `id`, `rect`, `designRect`, `offset`, `owner`, `elements` and
`changedArea` (the 0–1 share of the region's cells that changed). `Finding.fix`
proposes a concrete correction or normal decision-based acceptance. Pair/property
identity does not include measured values, copy, source ports or crop paths.

Figma-backed drift adds `designLayerPath` (layer names from the frame down),
`designLink` (the node URL) and `designVariable` (the bound variable, when
resolved). With several references, a finding against a reference other than the
first names it in `reference`, agreeing references are listed in
`alsoReferences`, and a finding kept after `decide --choose` carries
`chosenReference`. Crop labels are `Design`, `Design: <name>` or `App capture`,
optionally suffixed ` (absent)`.

A disagreement between references is a finding with rule `idiom:design-decision`
whose `designDrift.designDecision` holds `version`, `decisionKey`, `property`,
`appSelector`, `appValue` and `references[]` (`name`, `source`, `value`,
`allowance`, `matchesBuild`, `layerPath`, `link`, `pairId`, `designSelector`).
A decision-log record written by `decide --choose` adds `designChoice: { flow,
state, colorScheme?, decisionKey, reference }`; the last choice per key applies.


## Filmstrip evidence

Each opted-in web tuple may contain optional version-1 `filmstrips.json` and selected PNGs at `filmstrips/<action-id>/<offset-or-settle>.png`. The manifest records configured offsets/limits, stable timeline id, semantic source/kind/control/name/step/held identity, epoch dispatch anchor, timeline clock origin, native settle time and flag, fixed CSS crop region, optional tail geometry, and ordered frame slots. Each slot has requested milliseconds plus either a confined relative PNG path, paint timestamp, actual milliseconds, viewport/scroll/device/page scale geometry, or an explicit unavailable reason. Collections and actions distinguish complete, partial and unavailable evidence. Present malformed manifests or missing referenced frames are artifact errors; absent manifests remain valid historical captures.

`Finding.evidence.filmstrip` optionally records `sheet`, `manifest`, `action`, `status`, `reason`, actual `width`/`height`/`bytes`, optional `generationMs`, and configured sheet `limits`. `sheet` is absent when no usable image can be made. Sheet paths are separate from `evidence.screenshots`, so static crops keep their original filenames and semantics. `CheckTuple.filmstrips` is the validated manifest. Motion action records may have `timelineId`; transient recording keys are never serialized. Hover windows use `hover-N` while existing click, load, step and slow-replay IDs keep their namespaces.

The version-1 verification attachment manifest optionally adds `filmstrips[]`: consecutive `ordinal`, unique canonical `kind` (`idiom-filmstrip-001`, etc.), finding and tuple identity, local `before`/`after` sheet paths or explicit `beforeUnavailable`/`afterUnavailable` reasons, and optional retained `frames` paths. Validation requires every declared file and report links for sheet attachments. Existing composite kinds and ordinals are unchanged; legacy manifests omit the collection.


Failure replay extends observation v2 and timeline v1 without defaulting new fields in old artifacts. `probe.failureReplay` marks coverage even when no eligible actions exist, including queued/ran counts, completed action identities and cap/budget notes. Actions with source `failure-replay` carry strict `failure` facts: origin, source action, mode/status/deadline, response-gating evidence, dispatch/navigation, locally delivered requests, recovery interval, changed feedback, meaningful visible changes, final trigger/pending/main/retry state, completion and truncation. Null represents unknown observations. Page times are relative to trusted dispatch; request start times use the process clock. Private request URLs used for exact routing never serialize; artifacts contain method/path only. Filmstrip identity adds `failureOf` so normal and held siblings cannot own the failure recording.


## Finding basis and acceptance contracts

`basis` separates measured rule results, observed behavior, and judged model suggestions. Both measured and observed findings retain `layer: deterministic`; judged findings retain `layer: model`. `basisDetails` carries the actual measurement or action and timing/result, or the model's stated confidence. Missing historical timing is explicitly unavailable; exploration's synthetic confidence is not presented as model-stated confidence.

`acceptance` is a strict version 1 object. All variants retain `doneWhen: string[]`. A `rule` contract also carries the public `rule`, registry `check`, original `coordinate`, `requiredCoordinates`, a `target` (`selectors`, `document` scope, or stable `action` identity), and `condition: { kind: "rule-clear", parameters, settingsIdentity, allowRemoval }`. Parameters are JSON values. The condition requires the existing rule to emit no violation for that target under the recorded effective settings, with usable target evidence. Timeline IDs locate report evidence; action source/kind/selector/name/step and replay origin identify the action across runs. Structural/document scope hints are never interpreted as CSS selectors. See [the complete example](../examples/booking/records/finding.json).

A `manual` contract records judged human criteria without claiming executable proof. Historical acceptance arrays normalize to `legacy` contracts at the finding loader, without rewriting old ticket sidecars. Missing historical basis is derived only from `layer` (deterministic → measured; model → judged). Unknown versions, malformed new objects and inconsistent layer/basis combinations are rejected. Normalized JSON and embedded finding blocks expose objects; visible lists use `doneWhen`.


New `run.json` records optionally retain `captureSettingsIdentity`, a hash of predicate-relevant capture settings and flow declarations. Loading a retained run reads its original hash rather than recomputing it from edited flow files; the contract separately pins the effective offline check configuration. No URLs, environment values or runtime resources are serialized into this identity. Current expectation declarations and captured invariant/component declarations must still prove that the original condition was rechecked. Design-image targets record their document region and reference; a transient cause element need not survive a repair.

Informational (`info`) findings round-trip through findings, groups, hosted issues,
acknowledgement evidence, rule overrides, baselines and digest records. Existing
three-severity records remain valid without a version change. Effective info
sorts below minor and never trips a severity gate; an override raising it to
major restores normal gating. An acknowledgement at info lapses when severity
rises. Baseline comparison still classifies info as new, pre-existing or fixed;
digest diffs omit info before computing changes and counts.

Version 2 observations add optional `adjacentGapExcluded` on elements,
`textRect` on field-group labels, `cardAction: { card, group, status }` on overlap
pairs (`status` is `intentional` or `ambiguous`), and `openedDisclosure` on probe
results. The latter stores `root`, `kind` (`details`, `popup`, `expanded`), and
paired `trigger`/`panel` rectangles in document coordinates. These fields preserve
legacy replay when absent; recapture to obtain the new browser evidence.

## Explicit size and spacing targets

Additive to interface version 1: `checks.components[]` accepts optional `name`
(defaults to selector) and `width`/`height`, requiring at least one positive finite
dimension. Existing two-axis tolerance defaults are unchanged. One-axis entries
accept exact `{px}` or `{ratio}` allowances; both units accept `mode` (`tighter`
or `looser`). Omitted tolerance remains min(15%, 1px); explicit empty/mode-only
objects keep 25%/4px legacy defaults.

`checks.spacingTargets` defaults to `[]`. Each strict entry has exactly one of
`between: [selectorA, selectorB]` (distinct nonblank selectors) or `within: selector`,
finite nonnegative `gap`, optional `axis` (`vertical` default, or `horizontal`),
and optional tolerance (`px`, `ratio`, `mode`). Single units are exact; omitted
or empty tolerance is 1px. Both units default to the larger allowance. Zero
values are valid. See [spacing targets](configuration.md#declare-spacing-targets).

V2 `observations.components[]` may omit either target dimension but requires
at least one; historical artifacts keep their saved tolerance numbers and mode.
Optional V2 `spacingTargets[]` records `{target, pairs, status, reasons}`. `target`
is the normalized declaration; `pairs` has `first` and `second`, each with concrete
`selector` and unrounded `x`, `y`, `width`, `height`, plus `container` for within
pairs. Status is `measured` or `unmeasurable`; reasons disclose unresolved selectors
and containers while retaining measurable pairs. Absent evidence means an older
capture; `[]` means no targets at capture. Offline review reads these saved
boxes and targets. The appended check/category `spacing-target` emits rule
`idiom:spacing-target` at major by default, with existing rule severity overrides.

### State-jump and navigation entry-point evidence

Web and Electron states accept optional `intendedChanges`, a list of trimmed nonempty CSS selectors; toggle combinations inherit their base's list and a chained state does not. They resolve through selector marks with purpose `jump-ok`. The review loader carries capture metadata `state.from[0]` onto the tuple as `from`, and a combination's `base` and `options` as `combinationBase` and `combinationOptions`; metadata whose `state.from` is not an array of nonempty strings is rejected. V2 observations add optional `document.scrollX` and `document.scrollY`, the scroll offset the element rects were measured at; when both linked observations record it, `state-jump` counts an element as moved only if it moved both on screen and in the page, so a step that scrolled does not read as a jump (older observations estimate the scroll from the most common shift). The appended check and category `state-jump` emits `idiom:state-jump` (minor) with `verification.params` `{ before: { state, rect }, after: { state, rect }, delta: { dx, dy, dw, dh }, toleranceCssPx: 1 }` (grouped moves add `members`) and both tuples as evidence.

Project checks add optional, undefaulted `probe.commandPalette` (a trimmed nonempty shortcut in Playwright key syntax) and strict `duplicateEntry: { navigation?: "pathname" | "query" | "full" }` (resolved default `pathname`); absent keys add nothing to the parsed configuration. Probe artifacts add three optional fields: `results[].destination` (the full http(s) URL a navigating click reached; `signature` keeps `navigate:<pathname>`), `results[].menu.items[].href` (the absolute http(s) URL of the link a menu row is, sits in or holds) and, only when a palette shortcut is configured, `palette: { shortcut, status: "opened" | "nothing-opened" | "not-reached" | "failed", reason?, root?, entries: Array<{ name, selector, href? }> (at most 60), closed? }`. `idiom:redundant-entry-point` navigation findings use `fingerprintHint` `idiom:redundant-entry-point|navigate|<destination>` and `verification.params` `{ destination, match, members: Array<{ selector, name, persistent }> }`.

### Empty-frame, row-ornament and glyph-over-icon evidence

Project checks add strict, defaulted `emptyFrame: { enabled: true, ignore: [] }`, `repeatedRowOrnament: { enabled: true }` and `glyphOverIcon: { enabled: true }`. Web and Electron states accept optional `intentionallyEmpty`, a list of trimmed nonempty CSS selectors; a chained state does not inherit it. Both `ignore` and `intentionallyEmpty` resolve through selector marks with purpose `empty-ok`, and the capture skips matched boxes and their descendants.

V2 observations add three optional strict arrays, measured in the page at capture time: `emptyFrames` (at most 50: `selector`, `rect`, `paint` of `border`, `background` or `both`, `borderSides`, and `hiddenChildren`, the element children present but unpainted at that viewport), `rowOrnaments` (at most 100: `collection`, `collectionKind` of `list`, `table`, `grid`, `feed`, `tablist`, `menu` or `rail`, painted `items`, `count` carrying the decoration, `kind` of `icon`, `chip` or `mark`, `text`, `example` selector, `name`, `width`, `height`) and `glyphOverlaps` (at most 50: `control`, `glyph` and `icon` selectors with their rects, the intersection `overlap` and `ratio`, the intersection area over the smaller box, 0 to 1). A fourth optional strict array, `underfilledFrames` (at most 50), is recorded with `emptyFrames`: framed tiles, cards and options whose only content is one media element much smaller than the frame and pinned off-centre, each with `selector`, `rect`, the `media` selector and its `mediaRect`, `emptyShare` (1 less the media's share of the frame's inner box, 0 to 1), `side` of `left`, `right`, `top` or `bottom` (where the widest empty strip sits) and an optional `group`, the parent's selector when two or more records share it. `empty-frame` reports one finding per group; when `emptyFrames` is present but `underfilledFrames` is absent, coverage stays `ran` with a reason asking for a recapture. A disabled check's array is not recorded. Absence in older observations means unavailable coverage; `[]` means the scan ran and found nothing. The appended checks and categories `empty-frame`, `repeated-row-ornament` and `glyph-over-icon` emit `idiom:empty-frame` (minor), `idiom:repeated-row-ornament` (info) and `idiom:glyph-over-icon` (minor).

### Automation-sniffing evidence

Project checks add strict, defaulted `automationSniffing: { enabled: true }`.

V2 observations add an optional `automationReads` geometry scan (`status` of `ran`, `partial` or `unavailable`, a `reason` when not `ran`, at most 50 `records`): `marker` of `webdriver`, `headless-user-agent` or `idiom-global`; `url`, the script's URL with secret-named query values redacted, or the document URL for an inline script; optional 1-based `line` and `column`; `inline: true` for an inline script; `name`, the Idiom global found; and `count`, reads during capture (webdriver) or occurrences in the source (scan). Webdriver reads are recorded at run time through a guarded getter, with the caller's location; the other two markers come from a scan of each loaded script's source and of inline executable scripts (not JSON data blocks or import maps). The scan is collected once per state, after the probe; it is `partial` when script bodies did not finish loading in 2 s. Electron captures and captures with the check disabled do not record it, and absence means unavailable coverage. The appended check and category `automation-sniffing` emits `idiom:automation-sniffing` (major).

### Native-scrollbar, default-link and chrome-token evidence

Project checks add strict, defaulted `nativeScrollbar: { enabled: true }`, `browserDefaultStyle: { enabled: true }` and `unusedToken: { enabled: true }`.

V2 observations add three optional strict fields. `nativeScrollbars` is a geometry scan (`status` of `ran`, `partial` or `unavailable`, a `reason` when not `ran`, at most 50 `records`: `selector`, `kind` of `scroller` or `textarea`, `axes` of `vertical` and/or `horizontal`, `gutter` in CSS px, `rect`, the styled `box` selector, `boxReason` of `radius` or `background`, its `radius`, and `filled`, true for a textarea the capture filled, measured and restored). It is written by a measurement after the state's evidence is saved and before the probe, with classic scrollbars shown only for that measurement; a partial scan carries no records (an unreadable stylesheet, or a browser that cannot show classic scrollbars). If a filled textarea cannot be restored, the probe for that state is skipped. Electron captures do not record it. `browserDefaultLinks` holds `count` and at most 50 `records` (`selector`, computed `color`, `text` up to 80 characters). `browserDefaultLegends`, recorded with it, holds `count` and at most 50 `records` (`selector` of a `legend` notched into its fieldset's painted top border, its `fieldset` selector, `text` up to 80 characters); `browser-default-style` judges it without a tokens file, and when the link half is skipped its reason becomes the coverage `reason` of a `ran` result (`links not judged: …`). `chromeTokenUse` holds `candidates` (the tokens file's chrome-like names), `used` (those an applied rule or inline style references), each at most 200, and `complete`, false when a stylesheet could not be read. A disabled check's field is not recorded, and revealed observations do not record them. Absence means unavailable coverage. The appended checks and categories `native-scrollbar`, `browser-default-style` and `unused-token` emit `idiom:native-scrollbar` (minor), `idiom:browser-default-style` (minor) and `idiom:unused-token` (info).

### Legibility and layout evidence

Project checks add strict, defaulted `hiddenAtRest`, `edgeText`, `crampedPadding`, `headingRhythm`, `typeLegibility`, `numericAlign`, `raggedRow` and `textOcclusion`, each `{ enabled: true }`. Web and Electron states accept optional `intentionallyHidden`, a list of trimmed nonempty CSS selectors; a chained state does not inherit it. Those selectors, and the selectors of a state's `waitFor` steps with `state: "hidden"`, resolve through selector marks with purpose `hidden-ok`, and the hidden-at-rest scan skips matched elements and their descendants.

V2 observations add eight optional strict fields, measured in the page at capture time. `hiddenAtRest` holds `status` (`ran`, or `partial` with a `reason` when the page has more than 2000 text blocks), `total` and `hidden` text blocks in the viewport, their ink `area` and `hiddenArea` in px², `inFlight` (hidden blocks still animating, left out of both counts) and at most 20 `records` (`selector`, the hiding `root`, `cause` of `opacity` or `visibility`, effective `opacity`, `rect`, `text` up to 80 characters). Six are geometry scans (`status` of `ran`, `partial` or `unavailable`, a `reason` when not `ran`, and `records`): `edgeTexts` (at most 50: `selector`, `side` of `left` or `right`, `distance`, `threshold`, `rect`, `text`), `crampedPaddings` (at most 50: `container`, `selector`, `side`, `distance`, `rect`, `text`), `headingRhythms` (at most 50: `selector`, `level`, `text`, `gapAbove`, `gapBelow`, `above`, `below`), `typeLegibility` (at most 100: `selector`, `reason` of `small-body`, `small-ui`, `tight-leading`, `justified`, `all-caps` or `letter-spacing`, `value`, `text`, `rect`), `numericColumns` (at most 50: `container`, `kind` of `table` or `list`, 0-based `column`, `header`, `cells`, `numeric`, `problems` of `left-aligned` and/or `proportional-figures`, `example`) and `raggedRows` (at most 50: `collection`, 0-based `row`, `items`, `spread`, `heights`, `tallest`, `shortest`). `textOcclusions` is an array of at most 50 (`text` and `cover` selectors, `ratio` 0 to 1, `samples`, `covered`, `rect`), written by the overlap pass. Distances are CSS px. A disabled check's field is not recorded, and revealed observations do not record them (they record only `rowAligns` and `oversizedControls`, below). Absence in older observations means unavailable coverage; an empty result means the scan ran and found nothing. The appended checks and categories `hidden-at-rest`, `edge-text`, `cramped-padding`, `heading-rhythm`, `type-legibility`, `numeric-align`, `ragged-row` and `text-occlusion` emit the rule of the same name with the `idiom:` prefix, all minor.

Project checks also add strict, defaulted `controlGap: { enabled: true, min: 4 }` (`min` a finite CSS px value from 0 to 12) and `negativeSpacing: { enabled: true, scope: "interface", include: [], ignore: [], displaySize: 20, displayTracking: -0.03 }` (`scope` of `interface` or `all`; `include` and `ignore` trimmed nonempty CSS selectors; `displaySize` a positive finite px value; `displayTracking` a finite em value from -1 to 0). `include` and `ignore` resolve through selector marks with purpose `spacing-include` and `spacing-ignore`. V2 observations add two more optional geometry scans: `controlGaps` (at most 50: the `control` selector, the `first` and `second` part selectors, `firstKind` and `secondKind` of `text`, `icon` or `control`, the nonnegative `gap` in CSS px rounded to 0.5px, the control's `rect`, `text` up to 80 characters) records every pair of neighbouring parts closer than 12px, and the check filters by `min`; `negativeSpacings` (at most 50: `selector`, `property` of `letter-spacing` or `word-spacing`, the negative `value` in px, `em`, `text`, `rect`). Older captures report both checks unavailable. The appended checks and categories `control-gap` and `negative-spacing` emit `idiom:control-gap` (minor, `verification.params` `{ selector, first, second, gap, min, viewportWidth }`, fingerprint without the gap) and `idiom:negative-spacing` (minor, `{ selector, property, value, em }`).

Learned laws add three optional project check keys with no defaults, so configs without them normalise and hash as before. `controlGap.scopes` is an array of strict `{ name, selector, min }` (min 0 to 12, selectors unique) and resolves through selector marks with purpose `gap-scope`; fresh `controlGaps` records add optional `scopes` (the scope selectors whose matches contain the control, omitted when none do), and a scoped finding adds `scope` to its `verification.params`. `textCentering: { scopes?: [{ name, selector, tolerance }] }` resolves through purpose `centering-scope`; a scoped `idiom:label-off-centre` adds `scope` to its params. `invariants` is an array of layout invariants (not `group`) measured in every state; their `origin.scope` is `project` (`id: "project"`). Invariants gain a strict `share` form `{ name?, optional, tolerance, share: top|right|bottom|left|width|height, selector, within? }` whose selector evidence covers `selector` and `within`; its findings use rule suffix `share`. `.idiom/learned.jsonl` adds kind and candidate kind `law`, with optional `target.check` and `target.scope`.

`.idiom/learned.jsonl` entries recorded by `idiom learn --feedback` carry an optional strict `feedback` object: `source` (the feedback file), `item` (`item-N`), `line`, `key` (`feedback:` plus 12 hex characters of the SHA-256 of the item's normalised text, the re-read identity), and optional `section`, `images` and `confidence` (`high` or `low`). Older CLIs reading the log strictly reject such a line; upgrade every CLI that reads it.

Entries for a learn that writes configuration carry an optional strict `edit` object, which `idiom learn --undo` reverses: `op` (`append`, `set`, or `none` when the configuration already matched), `file`, `path` (the array appended to or the member set, as keys and array indexes; absent for `none`), `created` (the first member of `path` that did not exist before), and for `set` the `value` written and `previous`, the exact JSON text it replaced (absent when there was none). Rulings, observations and older entries have none. Older CLIs reading the log strictly reject such a line; upgrade every CLI that reads it.

Project checks add a strict, defaulted `toolbarLayout: { enabled: true, selectors: [], centreTolerance: 1 }` (`selectors` trimmed nonempty CSS selectors; `centreTolerance` a finite CSS px value from 0 to 8) and an optional `toolbarLayout.scopes` with no default: strict `{ name, selector, law: "one-row" | "centred", tolerance? }`, `tolerance` (0 to 8) only on a `centred` law, and no selector repeating a law. `selectors` and the scope selectors resolve through selector marks with purpose `toolbar-scope`. V2 observations add an optional `toolbarLayouts` geometry scan (at most 30 toolbars): `toolbar` selector, `rect`, `vertical`, `height`, `singleRowHeight`, `rows`, `items` (at most 40: `selector`, `row` from 0, `centre`, `top` and `height` in CSS px rounded to 0.5px, `text` up to 40 characters; empty for a vertical toolbar), `controls` (at most 40: `selector`, `border` of `none` or `"<width>px <style>"`, optional `radius` and `height`, `text`) and optional `scopes` (the `toolbar-scope` selectors whose matches include the toolbar). Older captures report the check unavailable. The appended check and category `toolbar-layout` emit `idiom:toolbar-wrap` (major, `verification.params` `{ selector, wrapped, height, singleRowHeight, rows, viewportWidth, scope? }`), `idiom:toolbar-off-centre` (minor, `{ selector, item, offset, tolerance, row, viewportWidth, scope? }`, a positive offset sitting low) and `idiom:toolbar-odd-control` (minor, `{ selector, control, property, value, siblings, viewportWidth }`); fingerprints name the toolbar, item or control and property, never a measured value.

Project checks add an optional `componentContent: { scopes? }` with no default, so configs without it normalise and hash as before. Each scope is strict `{ name, selector, allow, hoverOnly?, source? }`: `allow` and `hoverOnly` are arrays of `text`, `icon`, `image`, `control` and `media` that repeat no kind and share none, `source` an optional trimmed nonempty citation; selectors are unique across scopes. Scope selectors resolve through selector marks with purpose `content-scope`. V2 observations add an optional `componentContents` geometry scan (at most 100 records), recorded only when a scope is configured: strict `{ scope, item, rect, atRest, kinds, parts }`, `scope` the mark selector, `item` the item's selector, `atRest` false when the item matched `:hover` or `:focus-within`, `kinds` the distinct kinds shown at rest, and `parts` at most 12 strict `{ selector, tag, kind, rect }` (one example per kind, then the other non-text parts). Older captures report the check unavailable. The appended check and category `component-content` emit `idiom:component-content` (major, `verification.params` `{ selector, scope, rect, kinds, viewportWidth }`, `kinds` a list of `{ kind, measured, hoverOnly, element? }` where `kind` is the configured kind that matched and `measured` the element's own); fingerprints name the scope and item, never a measured value.

Project checks add strict, defaulted `rowAlign: { enabled: true, tolerance: 1 }` (`tolerance` a finite CSS px value from 0 to 16) and `oversizedControl: { enabled: true, maxHeight: 28 }` (`maxHeight` a finite CSS px value from 12 to 96). V2 observations add two optional geometry scans, and these two are the only legibility scans a revealed observation records. `rowAligns` (at most 50 groups) holds strict `{ parent, rows, slots }`: `rows` at most 40 strict `{ selector, index, height, lines }` (`index` from 0 top to bottom, `lines` the visual lines the row's controls occupy), and `slots` at most 12 strict `{ kind, ordinal, starts }`, `kind` one of `text`, `select`, `switch`, `checkbox`, `button` or `swatch`, `ordinal` from 0 (the j-th control of that kind in a row), and `starts` at most 40 strict `{ row, control, start }`, `start` the control's start edge relative to its row's content box in CSS px (left in left-to-right text, right in right-to-left). A group is recorded only when a slot held by at least 3 rows spreads by more than 0.5px or a row's controls wrap, and only those slots are kept. `oversizedControls` (at most 100 records, tallest first) holds strict `{ selector, kind, width, height, measured, boxHeight, container?, siblingMedian? }`: `kind` of `switch`, `checkbox` or `radio`; `width` and `height` the drawn part's size; `measured` of `self`, `part` (drawn descendants, or the next sibling of a visually hidden native input), `pseudo` or `content`; `boxHeight` the control's own box; `container` the nearest ancestor holding at least 3 measured controls of the kind, and `siblingMedian` the others' median drawn height. Controls drawn 12px tall or less are recorded only when at least 1.5× their siblings' median. Older captures report both checks unavailable. The appended checks and categories `row-align` and `oversized-control` emit `idiom:row-align` (minor; `verification.params` `{ kind: "drift", selector, tolerance, viewportWidth, rows }`, `rows` a list of `{ row, control, kind, offset }` with a positive offset toward the row's end edge, or `{ kind: "wrap", selector, row, lines, height, usual, viewportWidth }`) and `idiom:oversized-control` (minor; `{ selector, kind, width, height, boxHeight, measured, maxHeight, siblingMedian?, viewportWidth }`); fingerprints name the parent, row or control, never a measured value.

Project checks add a strict, defaulted `siblingAffordance: { enabled: true, minShare: 0.6 }` (`minShare` a finite share from 0.5 to 1). V2 observations add an optional `siblingAffordances` geometry scan (at most 50 groups, strongest first), recorded by a state's observation, by revealed observations and by HTML design captures (the only legibility scan a design capture records): strict `{ parent, siblings }`, `siblings` 4 to 40 strict `{ selector, index, label, actions }` in document order, `label` the sibling's heading text or its own text outside its controls (at most 80 characters, empty when neither), and `actions` at most 12 strict `{ name, kind }`, `name` the control's accessible name with the label stripped (1 to 40 characters) and `kind` one of `link`, `button`, `field` or `toggle`. A group is recorded only when some name is held exactly once by at least 2 siblings and by none of at least 1; `minShare` is applied by the check. Captures without the field report `sibling-affordance` unavailable (recapture). The appended check and category `sibling-affordance` emits `idiom:sibling-affordance` (minor, one per group, fingerprint `sibling-affordance:<parent>`, `verification.params` `{ selector, minShare, viewportWidth, actions }`, each action `{ name, carriers, siblings, missing }` and each missing entry `{ selector, label }`).

Project checks add a strict, defaulted `approvedLook: { enabled: true, tolerances: { size: 1, fontSize: 1, padding: 1, gap: 1, radius: 1, border: 1, position: 1, fontWeight: 0 } }` (each tolerance finite; CSS px from 0 to 64, `fontWeight` from 0 to 900). Approvals live in `.idiom/approved/<flow>.json`: strict `{ version: 1, flow, controls }`, each control strict `{ id, state, target, match, selector, name, approvedAt, commit, runId, group?, source?, reason?, looks }`, `source` `"all"` when `idiom approve --all` wrote it (a later `--all` in the state replaces those; absent for single approvals), `reason` the person's words approving the look, verbatim (written when `--reason` or MCP `reason` gives it; a re-approve without one drops it), `match` of `selector` or `name`, and `looks` at least one strict `{ viewport, colorScheme, fingerprint, crop, group? }` (`crop` the store-relative PNG path `<flow>/<id>--<viewport>--<scheme>.png`). A look's `group` (a repeated-group approval at that viewport and scheme) is strict `{ selector, attributes, copies }`, naming the copies compared with the representative on style and the group size when approved; a look without one is approved on its own. The control-level `group` has the same shape and is legacy: it applies to every look without its own, and is no longer written. A fingerprint is strict `{ version, box: { width, height }, radius, border, fill, padding, parts, gaps }`: `radius` and `padding` four CSS px values; `border` `{ width, style, color }` with four widths and the widest side's style and colour; `fill` the background colour, with `+image` when a background image is set; `parts` at most 16 in reading order, each `{ kind, text?, font?, rect, radius?, border?, fill?, frame? }` with `kind` of `text`, `image`, `icon`, `control` or `frame`, `rect` relative to the control's border box, `font` `{ family, weight, size }` on text parts, and `radius`, `border` and `fill` on frames; `gaps` the CSS px between consecutive parts. `version` is `1` or `2`: version 2 text parts may carry `frame` strict `{ rect, radius, border, fill, padding }`, the text element's own frame when it draws a border, fill, shadow, radius or padding; a version 1 approval recorded no label frames, so its labels' frames are not compared until it is re-approved. V2 observations add optional `approvedLooks`, at most 200, recorded only for states with an approved control: `{ target, status: "found", match, selector, name, rect, fingerprint, copies?, copiesSeen? }` (`rect` in document CSS px; `copies`, for a grouped approval, at most 200 strict `{ selector, rect, fingerprint }`, every copy or an evenly spaced sample; `copiesSeen`, with `copies`, the number of visible copies), or `{ target, status, reason, candidates? }` with `status` of `missing` or `ambiguous` and at most 5 candidate selectors. `idiom approve --all` captures also record optional `approvedLookDiscovery` strict `{ controls, truncated }`: at most 600 controls, each `{ target?, match?, selector, name, rect, fingerprint?, groupSelector, attributes, groupMatches, skipped? }` (`groupSelector` empty for a control that never groups). The appended check and category `approved-look` emits `idiom:approved-look` (major) with `evidence.approvedLook` strict `{ version: 1, control, target, status, changes, approvedCrop?, rect?, crops? }`: `status` of `changed`, `missing` or `ambiguous`; `changes` a list of `{ property, part?, before, after }`; and `crops` labelled `Approved` and `Now`. `verification.params` is `{ control, target, selector, changes }` for a change (plus `copies: { changed, of, selector }` when copies of a grouped approval changed) and `{ control, target, status }` otherwise. The fingerprint hint names the approval, never a measured value.

Project checks add `a11yTree: { enabled, ignore }` (strict; `enabled` defaults to true, `ignore` to `[]`), whose entries are a trimmed nonempty CSS selector string or a strict `{ role, name? }` pair. V2 observations add an optional `a11yTree`, recorded when the check is enabled: strict `{ version: 1, nodes, truncated }`, `nodes` at most 2,000 strict `{ role, name, level?, checked?, expanded?, selected?, disabled?, landmark, selector, labelled?, iconOnly?, clickable? }` in document order, where `role` is 1–40 characters, `name` the whitespace-collapsed accessible name of at most 120, `level` an integer 1–6 for headings, `checked` one of `true`, `false` or `mixed`, `landmark` the ancestor landmark and dialog path of at most 400 characters (`main > region "Billing"`, empty at top level), `labelled` whether a field's name came from a label, `aria-label`, `aria-labelledby` or `title`, `iconOnly` whether the name has no letter or digit or is set in an icon font, and `clickable` marks a generic element recorded because it looks clickable; `truncated` is true when the walk hit the cap. Older captures report the check unavailable. Baseline tuples add an optional `a11yTree`, the 64-hex sha256 of the tree's JSON, which is retained under `a11y-trees/<hash>.json` in the Git common state directory. The appended check and category `a11y-tree-change` emit `idiom:a11y-tree-change` (major or minor by kind; `verification.params` `{ change, before, after, selector }`, `change` one of `name-lost`, `landmark-removed`, `dialog-removed`, `heading-level`, `label-lost` and `role-changed`, `before` and `after` nodes, `after` null for a removal); fingerprints name the kind and the before node's role, name and landmark, never a measured value.

Project checks add a strict, defaulted `inventedContent: { enabled: true }`. V2 observations add an optional `assumedContent` array (at most 100 strict `{ selector, text }`, `text` whitespace-collapsed and cut at 160 characters): every rendered element carrying a `data-assumed` attribute with visible text, in document order. An empty array means the page was scanned and nothing is marked; captures without the field report `invented-content` unavailable (recapture). `data-assumed` also joins the recorded element `attributes`. The appended check and category `invented-content` emits `idiom:invented-content` (minor, `verification.params` `{ selector, patterns }`, `patterns` a list of `{ kind, matched }` with `kind` one of `stock-person`, `stock-company`, `stock-address`, `stock-phone`, `example-email`, `social-proof`, `star-rating`, `round-metrics`, `repeated-metrics`, `leftover-marker` and `matched` at most 80 characters; the fingerprint is the kinds and the first match). Report coverage and the `check --json` summary add an optional `assumedContent` list of `{ selector, text, state }` (state the display label; once per state and selector across viewports and schemes), present only when something is marked. `idiom brief plan` adds an optional `factsNeeded` string list.

### Blank-media and persistent-loading evidence

Project checks add strict, defaulted `visualBlank: { enabled: true, swatchSelectors: [] }` and `loadingStuck: { enabled: true }`. Selector lists contain trimmed nonempty CSS selectors. Both web and Electron states accept optional `loading` and positive integer `loadingSettleMs`, independently of `settleMs`. Readiness is DOM-ready navigation followed by completion of all declared steps. The default 5000 ms observation overlaps visual/animation settling; `loading: true` skips only the loading scan/wait.

V2 observations add optional strict `visualBlank` and `loadingStuck` objects. Each records ran/partial/skipped/unavailable status and reasons. Blank-media evidence retains passing and exempt targets, layout/interior/clipped geometry, scroll origin, masks, swatch declarations, opacity, cover geometry/alpha, video poster/frame facts and measured histogram/crop or unavailability. It stores algorithm `rgb16-v1`, bucket size 16, dominant threshold 0.995, opacity threshold 0.01, overlay alpha threshold 0.98 and edge inset 2 CSS px. Loading evidence retains configured/observed duration, intentional declaration, node identities and continuous visible interval ages with final active/resolved state. Millisecond durations use an in-page monotonic clock. Absence in older V1/V2 observations means unavailable coverage, while a successful empty inventory means no eligible targets. No recapture migration is required to parse old artifacts.
