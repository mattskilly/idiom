# Idiom

Design acceptance for AI-built software: Idiom opens your running app in a real browser, uses it the way a person would, finds the UI and UX defects a careful designer would catch, hands each one to your coding agent as a fix, and keeps them from coming back.

Agents can use the [portable Idiom skill](skills/idiom/SKILL.md): `npx skills add mattskilly/idiom --skill idiom`. [MCP setup](docs/mcp.md) connects the local tools; [distribution.md](docs/distribution.md) explains the prepared registry manifest and publication steps. The docs are at [idiom.build/docs](https://idiom.build/docs). Learn the workflow in [Design QA for Claude Code](https://idiom.build/docs/design-qa-for-claude-code) and [Testing loading, empty and error states](https://idiom.build/docs/testing-loading-empty-error-states).

**Start in one line.** Claude Code: `/plugin marketplace add mattskilly/idiom`, then `/plugin install idiom@idiom`. Codex: the plugin lines in [Use it from your agent](#use-it-from-your-agent). Any other agent: `npx skills add mattskilly/idiom --skill idiom`. Terminal: `npx @mattskilly/idiom quick http://localhost:3000`. You need Node 22.12 or newer and npm/npx; the browser Idiom captures with installs itself on the first review, once per machine (about 150 MB; see [CI and offline browser install](#ci-and-offline-browser-install)).

## Who it's for

Anyone building UI with AI coding agents such as Claude Code, Codex or Cursor. Idiom judges what actually renders, across every state, viewport and colour scheme, rather than the source code. It runs on its own from the terminal or CI. If you use Autobuild, it plugs in as a verify step, but it doesn't need Autobuild.

## How it works

1. **Check**: `idiom check <flow>` renders every state you declare at each viewport and colour scheme (`idiom quick <url>` does the same for the pages you name, with no setup) and runs more than 60 measured checks: contrast, broken links and images, fonts that fail to load, missing focus styles, controls that do nothing, duplicate entry points, content that jumps when you act, actions with no loading state or that can be submitted twice, failures with no error message or no way to retry, changes that snap with no transition, spacing, alignment, sizes off your design system and more ([docs/rules.md](docs/rules.md)). Top issues come first, ranked by severity first, then impact (more states or viewports, primary placement, interactive controls, broken behaviour), then prominence as measured by salience × prominence within each tier ([ranking](docs/ranking.md)); symptoms that share one cause are grouped into one issue. Capture waits for entrance animations to finish, then only what is actually on screen is judged: content in a closed menu or collapsed section, and hidden, fully transparent or clipped-away elements are skipped and counted in the report, not measured.
2. **Fix**: every finding names the element, the measurement and when it counts as fixed, with a cropped screenshot. It also says how Idiom knows: measured by a rule, observed during an interaction, or judged by the model critique. Measured and observed findings gate by default; judged ones only with `--fail-on-judged`. `idiom verify` reports each finding's acceptance check as passed, failed or not re-checkable. `idiom fix <flow>` hands the top findings to Claude Code or Codex, then recaptures to verify each repair.
3. **Guard**: `idiom check --changed` checks only the states your Git changes affect, following routes and imports, and lists the states it skipped. `idiom check --gate` is the build gate: it checks only what the change affects within a budget (3 minutes by default), skips docs-, test- and config-only changes in under a second, and lists anything it cut. Every check ends with a `Timing:` line saying where the time went. The first `idiom check` on a committed HEAD records today's findings as a baseline. After that, checks and the GitHub Action fail only on new findings. On a pull request, the Action posts one comment that sorts new findings into Blocks merge, Should fix and Opportunities, each with its fix and how to confirm it, and links the full HTML report. Accept and reject decisions are stored in the repo, so a settled finding stays settled.
4. **Learn**: when a person catches something Idiom missed, `idiom learn "<what was wrong>"` records it from their words and an optional screenshot, finds the flow state it applies to (or drafts one), and turns a measurable law such as "nothing in a toolbar sits closer than 4px" into configuration the next check enforces. Agents record catches as they are said with the MCP tool `idiom_learn`, `idiom learn --harvest` collects corrections already written in build answers and pull request reviews, and `idiom learn --import` loads a whole table of past misses, with `--replay` reporting how many the latest checks now catch.
5. **Stay in the build**: Idiom works inside your build pipeline so a person has less to catch and answer. In Autobuild, the opt-in `idiom-fix` verify step repairs new major findings inside the build before the pull request opens, and a finalize step advances the baseline as each build lands. `idiom watch` gates every merge to the base branch and files what it finds within minutes. `idiom escalations --answer` answers build questions that a past decision already settles, citing it, and `idiom brief lint` flags acceptance criteria that cap a size with no floor before a build starts. `idiom scorecard` reports each week who found each UI problem first, the person or Idiom. When an unattended run cannot do its job (the app will not start, no baseline, a broken state), it exits 2 with one line saying why and files one ticket.

To find out whether controls work, Idiom probes them within coverage and time budgets, reuses equivalent results across states, and captures states concurrently. Probes restore the state between interactions. The probe also opens menus, popovers and disclosures and checks what they reveal, such as a popover that covers its own field or an unstyled native file input, and the check summary says how many controls it completed, timed out on or never reached. Idiom blocks every request that could change data (anything but GET, HEAD and OPTIONS), except the setup steps you declare. `idiom quick` probes too, more strictly, within 45 seconds per page (`--no-probe` to skip).

Screenshots only show the states either side of an action, so Idiom also records what happens during it. Every page load, web step and probe click gets a timeline: layout shifts (including those right after input), elements that moved and when, content inserted or removed, animations and transitions, and the requests the action started. Actions that send requests are replayed with the responses held, as a slow network would, to see what the user waits through, and again with the request failing (answered locally, never reaching your server) to see whether the user is told and can retry. Findings that happen between states come with a filmstrip, a contact sheet of frames showing what the user saw.

A build can pass every check and still be rejected on sight, because its ticket quietly chose a control, a placement or a density nobody had decided. `idiom brief triage "<request>"` says in seconds whether a request holds a design decision, and names the open questions. Your agent researches them (or `idiom brief "<request>" --research` does it through your review provider), `idiom brief record` validates and stores the options, and `idiom brief decide` records the choice as a ticket-ready brief under `.idiom/briefs/`. `idiom brief gate <ticket.md>` warns when a ticket adds a design decision without a decided brief. A brief's acceptance criteria can carry measurable assertions, and `idiom check` reports any element that breaks one as `brief-mismatch`. See [design decision briefs](docs/brief.md). Under the hood the loop is Learn → Render → Critique → Repair → Verify → Remember.

## Compare against your design

Point Idiom at the design you meant and it reports where the build drifts: size, position, spacing, radius, typography, colour, and content that is missing or extra. Against an image it reports the regions that visibly changed.

| Source | How |
| --- | --- |
| Figma frame | Frame URL with `node-id`; needs a personal access token in `FIGMA_TOKEN`. Frames are pinned under `.idiom/designs/`. |
| Claude Design or HTML | An exported HTML file or folder, a public HTML prototype, or an accessible Claude rendered preview |
| Image | A PNG, JPEG or WebP mockup or screenshot |
| Live site | A public page, declared with `site` in a flow; quick accepts its URL |

```sh
idiom design add checkout ./designs/checkout.png
idiom design add checkout "https://www.figma.com/design/<file>/Checkout?node-id=12-34" --name figma
idiom check store
```

For one page with no setup, add `--design <source>` to `idiom quick`. With no design file, lock the look a person has already approved: `idiom approve <flow> <state> <control>` (or `--all` for every control in a state) records a crop and a style fingerprint, and later checks report an `approved-look` finding when a build changes it, until someone re-approves it or links a design. Agents call the same thing with the MCP tool `idiom_approve`, passing the person's own words as the reason.

`idiom design add` takes a Figma frame, HTML or an image. `idiom design show checkout` renders it and lists its controls for whoever builds the state. Declare a live site as `{ "site": "<url>" }` in the flow file. When element references disagree, `idiom decide --choose` records the intended reference for that element/property. See the [design comparison guide](docs/design-compare.md).

When the same off-scale value keeps appearing in one place, for example 17px padding on every table-row control between 16px and 24px steps, Idiom asks one question instead of filing every occurrence: add a step to your design system, or keep reporting it as drift. Answer with `idiom ruling`; Idiom never changes DESIGN.md without a recorded answer.

## Use it from your agent

Install the Idiom plugin from its repository marketplace. In Claude Code:

```text
/plugin marketplace add mattskilly/idiom
/plugin install idiom@idiom
```

For Codex, run in your shell:

```sh
codex plugin marketplace add mattskilly/idiom
codex plugin add idiom@idiom
codex mcp add idiom -- npx -y --package=https://github.com/mattskilly/idiom/releases/download/v0.29.0/mattskilly-idiom-0.29.0.tgz idiom mcp
```

The Claude Code plugin bundles thirty MCP tools over stdio, the Idiom skill and UI-edit and stop reminders. In Codex the plugin supplies the skill and `codex mcp add` registers the tools, because Codex starts a plugin's own MCP server in the plugin directory rather than your project. No global Idiom install is needed for the plugin. You need Node 22.12 or newer and npm/npx; the browser installs itself on the first capture. The first MCP launch downloads the exact GitHub release named by the plugin, independently of the npm registry's current version.

Update Claude Code with `/plugin marketplace update idiom`, then `/plugin update idiom@idiom`. Run `/reload-plugins` or start a new session to apply it. For Codex, run `codex plugin marketplace upgrade idiom`, then `codex plugin add idiom@idiom`, rerun the `codex mcp add` line above with the new release (it replaces the entry), and start a new session.

[docs/mcp.md](docs/mcp.md) covers standalone MCP for Cursor and Claude Desktop, timeouts, credentials, and local plugin development with `claude --plugin-dir /path/to/checkout`. When switching from standalone MCP, remove the duplicate registration with `claude mcp remove idiom`.

After an autonomous build, `idiom sweep --all` captures every flow and groups findings that share a cause into one cleanup set ranked by severity first, then impact, then the existing salience × prominence score within each tier, emitting at most 10 repair tickets for you to triage.

## Before and after

![Before: the benchmark page editor, with a bare "?" beside Layers, 12px override dots and the Name this version button flush against the Versions cards](docs/images/benchmark-before.png)

![After: the same editor with the Layers shortcut help shown, 8px override dots, labelled toolbar buttons and spaced Versions controls](docs/images/benchmark-after.png)

These are Idiom's benchmark fixture pages in `test/fixtures/benchmark/`, a reconstruction of an AI-built editor with seven defects that a human reviewer found and an earlier version of Idiom missed. The test suite checks that, with no configuration beyond the fixture's `DESIGN.md`, Idiom reports all seven on the before page and none on the after page. The seven: a bare "?" beside the Layers heading, Page settings reachable three ways, override dots at 12px against an 8px design, Button / Highlight specimen text below centre, the composer input touching Send and Versions cards flush with their button, a "Name this version" button that does nothing, and "View terms" and the top-bar Help as disabled navigation buttons. Results on real apps vary with how much of the app a flow covers.

## Install

You need Node 22.12 or newer. Install the current release:

```sh
npm install -g @mattskilly/idiom
idiom --version
idiom             # in your project: what to type next
```

A bare `idiom` reads where the project stands (set up or not, a dev server answering, UI changed since the last report, open findings, missing baselines) and recommends the two or three commands to type next, each with a reason; it runs none of them. `bun add -g @mattskilly/idiom` works too. The version command prints `<version> (<short source commit>) · interface <n>`, for example `0.29.0 (00663e4) · interface 1`. To pin a project to an exact release instead, add it as a dev dependency and run it with `bunx idiom` or `npx idiom`: `npm install -D --save-exact @mattskilly/idiom@0.29.0` or `bun add -d --exact @mattskilly/idiom@0.29.0`. Every release's tarball is also attached to its [GitHub release](https://github.com/mattskilly/idiom/releases).

### CI and offline browser install

Capture uses the Playwright-managed Chromium whose version matches the exact runtime dependency in this tag. When it is missing, the first capture installs it once per machine and prints one line saying so. Set `IDIOM_NO_BROWSER_INSTALL=1` to turn that off; a run with `CI` set and no terminal also skips it. Either way Idiom then fails fast with the install command, so pre-install deliberately:

```sh
bunx playwright@1.62.1 install chromium
# or: npx playwright@1.62.1 install chromium
```

In a Linux CI image, install Chromium and its operating-system dependencies with:

```sh
bunx playwright@1.62.1 install --with-deps chromium
```

## Try Idiom in two minutes

Start the application yourself, then point Idiom at one or more public pages from the same origin:

```sh
cd /path/to/any/uninitialized-directory
idiom quick http://127.0.0.1:3000/
```

Add explicit pages to the same command when you already know the routes; Idiom preserves their order and does not crawl links or submit forms:

```sh
idiom quick \
  http://127.0.0.1:3000/ \
  http://127.0.0.1:3000/pricing \
  http://127.0.0.1:3000/contact
```

The command captures every supplied page at desktop (1440×900) and mobile (390×844) sizes in both light and dark colour schemes. It runs the deterministic checks and prints the exact `report.md` and `report.html` paths, beneath `idiom-quick-reports/` unless you pass `--out <dir>`.

Quick review needs no Idiom files, flow manifest or model credentials. Its final **Quick-review limits** section names what a public-page pass cannot cover, such as authenticated surfaces and fixture-driven states; run `idiom init` to cover those. Details are in [docs/commands.md](docs/commands.md#quick).

## Go deeper with configured flows

Quick review is the entry point, not the coverage ceiling. `idiom coverage --states` shows which viewports, colour schemes, reduced-motion modes, replays, probe and focus sweeps and data states each flow's states were actually reviewed in, and the config change that covers each gap. Configure a flow when you need authenticated surfaces, interaction destinations, error and empty states, product-specific design guidance, durable decisions, or before/after verification:

```sh
idiom init                # scaffold, then hand setup to Claude Code or Codex (recommended)
idiom init --validate     # setup is done when this prints ready
idiom check home          # every deterministic finding; records the baseline (idiom review adds model critique)
```

`idiom init` launches your coding agent, with consent, on a repository-aware setup prompt (server, seed data from your own fixtures, a first flow) that ends only when `idiom init --validate` prints `ready`; `--print-setup-prompt` prints it for any other agent. By hand: `idiom init --yes`, `idiom init --flows` to draft flows from your routes, then `idiom validate home`.

Known setup-derived URLs, pathnames and standalone route tokens are replaced in saved capture text, including ordinary serialized forms. Navigation and screenshot pixels retain the real page; literal URLs remain recorded exactly. See [capture redaction scope](docs/commands.md#capture) for the conservative matching policy and limits.

- [docs/commands.md](docs/commands.md): every command, its flags and its output.
- [docs/configuration.md](docs/configuration.md): the project file, flows, checks and baselines.
- [docs/rules.md](docs/rules.md): every rule, why it matters, its severity and source, and how to configure or decide it.
- [GitHub Action](docs/configuration.md#github-action) and [Autobuild wiring](docs/configuration.md#autobuild) for pull-request and build gates.

## Update Idiom

```sh
idiom upgrade
```

For a global npm or bun install, `idiom upgrade` installs the latest release, then updates the current project's vendored skills with it. Other installs print their update command. When a newer release exists, `idiom check`, `review`, `doctor`, `init` and `--version` print the exact update command for your install on stderr, at most one registry check a day. Set `IDIOM_NO_UPDATE_CHECK=1` to turn it off; see [Update notices](docs/commands.md#update-notices). Check [CHANGELOG.md](CHANGELOG.md) for new configuration before updating a pinned project. Run `idiom upgrade` in each project to update its vendored skills while keeping your local edits. See [Update and roll back](https://idiom.build/docs/update-and-roll-back) for pinning, reports, manual conflicts and rollback.

## Data and privacy

Idiom sends usage reports to its maintainers only if you say yes when `init` or `upgrade` asks: versions, timings and rule counts, never source, screenshots, URLs or page content ([what is sent](docs/architecture.md#reports-to-the-maintainers); `idiom report --off` stops it). Captures, reports, decisions and the log of a server Idiom starts stay in your repository. At most once a day it asks the npm registry whether a newer version exists, sending no project data (`IDIOM_NO_UPDATE_CHECK=1` turns it off). It sends screenshots, page excerpts and findings only to the model provider you configure, and only for the optional model steps such as the critique (`--deterministic-only` skips it); otherwise it fetches only what you ask for, such as your app, a Figma frame or a live reference. Details: [data and privacy](docs/architecture.md#data-and-privacy).

## Local development

Maintainers working from a clone can build and link the checkout instead:

```sh
bun install
bun run build
bun link
```

`bun run build` writes the development CLI to the gitignored `build/cli.js`; run it with `node build/cli.js …`. `bun link` links the package `bin`, which is `dist/cli.js`: the last release's committed bundle, written only by `bun run build:release`. `npm link` is the Node-only alternative. These clone/link instructions are for repository development, not external installation.

## Documentation

| Doc | Purpose |
| --- | --- |
| [docs/commands.md](docs/commands.md) | Every command, its flags and its output |
| [docs/configuration.md](docs/configuration.md) | Project file, flows, checks, baselines, Autobuild and the GitHub Action |
| [docs/rules.md](docs/rules.md) | Every rule: what it catches, why, severity, source, and how to configure or decide it |
| [docs/troubleshooting.md](docs/troubleshooting.md) | Symptom, cause and fix for the common failures |
| [docs/upgrading.md](docs/upgrading.md) | Update by install kind, roll back, and the action each release requires |
| [docs/glossary.md](docs/glossary.md) | Idiom's terms, one or two sentences each |
| [docs/stability.md](docs/stability.md) | What is stable, the interface version, and how changes are announced |
| [docs/migrating-to-1.md](docs/migrating-to-1.md) | Moving from 0.x to 1.0 |
| [docs/design-compare.md](docs/design-compare.md) | Compare against HTML, Figma, images and live sites; resolve conflicting intent |
| [docs/mcp.md](docs/mcp.md) | MCP tools and client setup for coding agents |
| [docs/ranking.md](docs/ranking.md) | How top issues are ranked and grouped |
| [CHANGELOG.md](CHANGELOG.md) | User-visible changes in every released version |
| [docs/architecture.md](docs/architecture.md) | Technical architecture and Autobuild seam |
| [docs/releases.md](docs/releases.md) | Maintainer release checklist |
| [docs/schemas.md](docs/schemas.md) | Project, flow, finding, and decision record schemas |

**Every state, not every page. Build in your idiom.**

## License

Idiom is licensed under the [Apache License 2.0](LICENSE).
