// Pure helpers for `bun run release:prepare` (scripts/release-prepare.mjs).
// Every source-commit edit in docs/releases.md "Prepare the tag" is described
// here as data, computed in memory, and written only after every edit and
// check has passed. Commands are run through an injected `run`, so tests
// drive the whole sequence against a fixture with no git, network or vitest.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runReleaseDocsCheck, summaryLine } from "./release-docs-lib.mjs";

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseVersion(text) {
  const match = VERSION.exec(text);
  if (!match) throw new ReleaseError(`not a version (want 1.2.3): ${text}`);
  return match.slice(1).map(Number);
}

export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A version that ends where the version ends: 0.26.1 never matches 0.26.10.
export const versionPattern = (version) => `${escapeRegExp(version)}(?![\\d])`;
const SEMVER = "\\d+\\.\\d+\\.\\d+";

const launcher = (version) =>
  `releases/download/v${version}/mattskilly-idiom-${version}.tgz`;

function launcherRule(O, N) {
  return {
    label: "launcher URL",
    pattern: new RegExp(escapeRegExp(launcher(O)), "g"),
    replace: launcher(N),
  };
}

const jsonVersion = (O, N, count) => ({
  label: '"version"',
  pattern: new RegExp(`"version": "${escapeRegExp(O)}"`, "g"),
  replace: `"version": "${N}"`,
  ...(count === undefined ? {} : { count }),
});

/**
 * Every file docs/releases.md "Prepare the tag" names, with the exact
 * rewrites a release makes in it. Each rule must match at least once (or
 * exactly `count` times). `pristine` carries the skill-history count and
 * newest version read from test/skill-pristine.test.ts; `allowOld` lists
 * lines that legitimately still hold the old version after the edit.
 */
export function versionEdits(O, N, { date, pristine }) {
  const pin = {
    label: "exact-version pin",
    pattern: new RegExp(`@mattskilly/idiom@${versionPattern(O)}`, "g"),
    replace: `@mattskilly/idiom@${N}`,
  };
  const forIdiom = {
    label: '"For Idiom" tag',
    pattern: new RegExp(`_For Idiom v${escapeRegExp(O)}_`, "g"),
    replace: `_For Idiom v${N}_`,
  };
  const toBe = {
    label: "version literal",
    pattern: new RegExp(`toBe\\("${escapeRegExp(O)}"\\)`, "g"),
    replace: `toBe("${N}")`,
  };
  return [
    { file: "package.json", replacements: [jsonVersion(O, N)] },
    { file: "plugin.json", replacements: [jsonVersion(O, N)] },
    {
      file: ".claude-plugin/marketplace.json",
      replacements: [jsonVersion(O, N)],
    },
    { file: "server.json", replacements: [jsonVersion(O, N, 2)] },
    {
      file: "plugins/claude/.claude-plugin/plugin.json",
      replacements: [jsonVersion(O, N), launcherRule(O, N)],
    },
    {
      file: "README.md",
      replacements: [
        launcherRule(O, N),
        {
          label: "printed-version example",
          pattern: new RegExp(`\`${escapeRegExp(O)} \\(`, "g"),
          replace: `\`${N} (`,
        },
        pin,
      ],
    },
    { file: "docs/mcp.md", replacements: [launcherRule(O, N)] },
    { file: "docs/tester-kit.md", replacements: [launcherRule(O, N)] },
    { file: "site/index.html", replacements: [launcherRule(O, N)] },
    {
      file: "site/docs/getting-started.md",
      replacements: [launcherRule(O, N)],
    },
    {
      file: "site/docs/design-qa-for-claude-code.md",
      replacements: [forIdiom, launcherRule(O, N)],
    },
    {
      file: "site/docs/testing-loading-empty-error-states.md",
      replacements: [forIdiom],
    },
    { file: "site/docs/update-and-roll-back.md", replacements: [pin] },
    { file: "test/site.test.ts", replacements: [toBe] },
    {
      file: "test/site-howto.test.ts",
      replacements: [
        toBe,
        {
          label: "dated changelog heading",
          pattern: new RegExp(
            `"## \\[v${escapeRegExp(O)}\\] - \\d{4}-\\d{2}-\\d{2}"`,
            "g",
          ),
          replace: `"## [v${N}] - ${date}"`,
        },
        {
          label: "how-to version tag",
          pattern: new RegExp(`toContain\\("v${escapeRegExp(O)}"\\)`, "g"),
          replace: `toContain("v${N}")`,
        },
      ],
    },
    {
      file: "docs/releases.md",
      allowOld: [new RegExp(`previous_version="${escapeRegExp(O)}"`)],
      replacements: [
        {
          label: "smoke pair previous_version",
          pattern: new RegExp(`previous_version="${SEMVER}"`, "g"),
          replace: `previous_version="${O}"`,
        },
        {
          label: "smoke pair version",
          pattern: new RegExp(`(?<![\\w])version="${escapeRegExp(O)}"`, "g"),
          replace: `version="${N}"`,
        },
        {
          label: 'Done-when X="…"',
          pattern: new RegExp(`(?<![\\w])X="${escapeRegExp(O)}"`, "g"),
          replace: `X="${N}"`,
        },
      ],
    },
    {
      file: "test/skill-pristine.test.ts",
      allowOld: [new RegExp(`toBe\\("${escapeRegExp(O)}"\\)`)],
      replacements: pristine
        ? [
            {
              label: "skill-history release count",
              pattern: new RegExp(
                `history\\.releases\\)\\.toHaveLength\\(${pristine.count}\\)`,
                "g",
              ),
              replace: `history.releases).toHaveLength(${pristine.count + 1})`,
              count: 1,
            },
            {
              label: "skill-history newest version",
              pattern: new RegExp(
                `releases\\.at\\(-1\\)\\?\\.version\\)\\.toBe\\("${escapeRegExp(pristine.newest)}"\\)`,
                "g",
              ),
              replace: `releases.at(-1)?.version).toBe("${O}")`,
              count: 1,
            },
          ]
        : [],
    },
  ];
}

export const PRISTINE_TEST = "test/skill-pristine.test.ts";

/** The skill-history count and newest version test/skill-pristine.test.ts asserts. */
export function readPristine(text) {
  const count = /history\.releases\)\.toHaveLength\((\d+)\)/.exec(text)?.[1];
  const newest =
    /releases\.at\(-1\)\?\.version\)\.toBe\("(\d+\.\d+\.\d+)"\)/.exec(
      text,
    )?.[1];
  if (count === undefined || newest === undefined) return undefined;
  return { count: Number(count), newest };
}

/**
 * Applies every rule to every file in memory. Never throws mid-way: each
 * missing file or unmatched rule is an error naming the file and rule.
 */
export function applyEdits(files, edits) {
  const next = new Map();
  const errors = [];
  for (const { file, replacements } of edits) {
    let text = files.get(file);
    if (text === undefined) {
      errors.push({ file, label: "file is missing" });
      continue;
    }
    for (const { label, pattern, replace, count } of replacements) {
      const found = text.match(pattern)?.length ?? 0;
      if (found === 0 || (count !== undefined && found !== count)) {
        errors.push({
          file,
          label:
            found === 0
              ? `no ${label} to replace (${pattern.source})`
              : `${label} found ${found} times, want ${count}`,
        });
        continue;
      }
      text = text.replace(pattern, replace);
    }
    next.set(file, text);
  }
  return { next, errors };
}

/** Lines in the edited files that still name the old version. */
export function residualOld(next, O, edits) {
  const old = new RegExp(`(?<![\\d.])${versionPattern(O)}`);
  const found = [];
  for (const { file, allowOld = [] } of edits) {
    const text = next.get(file);
    if (text === undefined) continue;
    text.split("\n").forEach((line, index) => {
      if (old.test(line) && !allowOld.some((allowed) => allowed.test(line)))
        found.push({ file, line: index + 1, text: line.trim() });
    });
  }
  return found;
}

const isBlank = (line) => line.trim() === "";

function trimBlankLines(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && isBlank(lines[start])) start += 1;
  while (end > start && isBlank(lines[end - 1])) end -= 1;
  return lines.slice(start, end);
}

function unreleasedSection(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === "## [Unreleased]");
  if (start === -1) throw new Error("CHANGELOG.md has no ## [Unreleased]");
  let end = lines.findIndex(
    (line, index) => index > start && /^## \[/.test(line),
  );
  if (end === -1) end = lines.length;
  return {
    lines,
    start,
    end,
    body: trimBlankLines(lines.slice(start + 1, end)),
  };
}

/** True when the Unreleased section has an `### Interface` heading. */
export function hasInterfaceSection(changelog) {
  return unreleasedSection(changelog).body.some((line) =>
    /^### Interface\s*$/.test(line),
  );
}

/**
 * Moves the Unreleased body under a new dated heading, line by line. The body
 * is kept byte for byte, its `### Interface` heading and inner blank lines
 * included; only blank lines at its edges are normalized.
 */
export function moveChangelog(text, N, date) {
  const { lines, start, end, body } = unreleasedSection(text);
  if (body.length === 0)
    throw new Error(
      "CHANGELOG.md: ## [Unreleased] is empty (nothing to release)",
    );
  const rest = lines.slice(end);
  return [
    ...lines.slice(0, start),
    "## [Unreleased]",
    "",
    `## [v${N}] - ${date}`,
    "",
    ...body,
    ...(rest.length > 0 ? ["", ...rest] : [""]),
  ].join("\n");
}

/** Renames `### Unreleased` to `### vN` and starts a new one reading None. */
export function moveUpgrading(text, N) {
  const lines = text.split("\n");
  const section = lines.findIndex(
    (line) => line.trim() === "## Action required by release",
  );
  const heading = lines.findIndex(
    (line, index) => index > section && line.trim() === "### Unreleased",
  );
  if (section === -1 || heading === -1)
    throw new Error(
      "docs/upgrading.md has no ### Unreleased under ## Action required by release",
    );
  return [
    ...lines.slice(0, heading),
    "### Unreleased",
    "",
    "None.",
    "",
    `### v${N}`,
    ...lines.slice(heading + 1),
  ].join("\n");
}

/** A small line diff: one hunk per changed run, enough to read a release by eye. */
export function lineDiff(file, before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  const out = [`--- a/${file}`, `+++ b/${file}`];
  if (a.length === b.length) {
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] === b[index]) continue;
      out.push(
        `@@ -${index + 1} +${index + 1} @@`,
        `-${a[index]}`,
        `+${b[index]}`,
      );
    }
    return out.join("\n");
  }
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix])
    prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix += 1;
  const removed = a.slice(prefix, a.length - suffix);
  const added = b.slice(prefix, b.length - suffix);
  out.push(
    `@@ -${prefix + 1},${removed.length} +${prefix + 1},${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  );
  return out.join("\n");
}

export const INTERFACE_FILES = [
  "test/contract/interface.json",
  "src/interface/version.ts",
];
export const CATALOG = "templates/skill-history/catalog.json";

export const GENERATORS = [
  { step: "shrinkwrap", cmd: "node", args: ["scripts/shrinkwrap.mjs"] },
  {
    step: "skill history",
    cmd: "node",
    args: ["scripts/generate-skill-history.mjs"],
  },
  {
    step: "skill history check",
    cmd: "node",
    args: ["scripts/generate-skill-history.mjs", "--check"],
  },
  {
    step: "generated skill",
    cmd: "node",
    args: ["scripts/generate-skill.mjs"],
  },
  {
    step: "generated skill check",
    cmd: "node",
    args: ["scripts/generate-skill.mjs", "--check"],
  },
  { step: "check:plugins", cmd: "node", args: ["scripts/check-plugins.mjs"] },
];

export class ReleaseError extends Error {}

const display = (cmd, args) => [cmd, ...args].join(" ");

/**
 * Prepares the source commit for release `version`: every edit, generator and
 * check in docs/releases.md "Prepare the tag". Commits nothing. `run(cmd,
 * args, { capture })` returns `{ status, stdout }`. Throws ReleaseError on a
 * failed check, having written nothing when the failure precedes the writes.
 */
export async function prepareRelease({
  root,
  version: N,
  date,
  dryRun = false,
  fetch = true,
  run,
  log = () => {},
}) {
  const fail = (message) => {
    throw new ReleaseError(message);
  };
  const exec = (cmd, args, options = {}) => {
    const result = run(cmd, args, options);
    return { status: result?.status ?? 1, stdout: result?.stdout ?? "" };
  };
  const read = (file) =>
    readFile(join(root, file), "utf8").catch(() => undefined);

  parseVersion(N);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    fail(`not a date (want YYYY-MM-DD): ${date}`);
  const packageText = await read("package.json");
  if (packageText === undefined) fail("package.json is missing");
  const O = JSON.parse(packageText).version;
  if (compareVersions(N, O) <= 0)
    fail(`${N} is not newer than the current version ${O}`);

  if (!dryRun) {
    const status = exec("git", ["status", "--porcelain"], { capture: true });
    if (status.status !== 0) fail("git status failed");
    if (status.stdout.trim() !== "")
      fail(
        "the worktree has uncommitted changes; commit or stash them first (or use --dry-run)",
      );
  }

  // 1. Every text edit, in memory. Any error stops here, before any command.
  const pristineText = await read(PRISTINE_TEST);
  const pristine = pristineText ? readPristine(pristineText) : undefined;
  const edits = versionEdits(O, N, { date, pristine });
  const files = new Map();
  for (const file of [
    ...edits.map((edit) => edit.file),
    "CHANGELOG.md",
    "docs/upgrading.md",
  ]) {
    const text = await read(file);
    if (text !== undefined) files.set(file, text);
  }
  const { next, errors } = applyEdits(files, edits);
  const messages = errors.map(({ file, label }) => `${file}: ${label}`);
  if (pristineText !== undefined && pristine === undefined)
    messages.push(
      `${PRISTINE_TEST}: no skill-history release count and newest version to advance`,
    );
  for (const { file, line, text } of residualOld(next, O, edits))
    messages.push(`${file}:${line}: still names ${O}: ${text}`);
  const changelog = files.get("CHANGELOG.md");
  const upgrading = files.get("docs/upgrading.md");
  let interfaceNotes = false;
  for (const [file, text, move] of [
    ["CHANGELOG.md", changelog, (t) => moveChangelog(t, N, date)],
    ["docs/upgrading.md", upgrading, (t) => moveUpgrading(t, N)],
  ]) {
    if (text === undefined) {
      messages.push(`${file}: file is missing`);
      continue;
    }
    try {
      next.set(file, move(text));
    } catch (error) {
      messages.push(error.message);
    }
  }
  if (changelog?.includes("## [Unreleased]"))
    interfaceNotes = hasInterfaceSection(changelog);
  // The release docs check: what the notes add is documented, counts agree.
  let docs;
  const notes = changelog?.includes("## [Unreleased]")
    ? unreleasedSection(changelog).body.join("\n")
    : "";
  if (notes !== "") {
    const check = await runReleaseDocsCheck({
      root,
      section: { label: "## [Unreleased]", body: notes, previous: O },
      texts: next,
      run: exec,
    });
    messages.push(...check.messages);
    docs = check.items;
  }
  if (messages.length > 0)
    fail(
      `release:prepare ${N}: nothing written; fix these first:\n${messages
        .map((message) => `  - ${message}`)
        .join("\n")}`,
    );

  // 2. release carries nothing main lacks, so the release push fast-forwards.
  if (fetch && exec("git", ["fetch", "origin", "release"]).status !== 0)
    fail("git fetch origin release failed");
  const ancestor = exec("git", [
    "merge-base",
    "--is-ancestor",
    "origin/release",
    "HEAD",
  ]).status;
  if (ancestor !== 0)
    fail(
      "origin/release is not an ancestor of HEAD: it holds site-only fixes main lacks. Run `git merge --no-edit origin/release` and include the merge in the source commit.",
    );

  // 3. The interface check: a changed snapshot needs ### Interface notes.
  if (!dryRun && exec("bun", ["run", "contract:update"]).status !== 0)
    fail("bun run contract:update failed");
  const diff = exec("git", [
    "diff",
    "--quiet",
    `v${O}`,
    "--",
    ...INTERFACE_FILES,
  ]).status;
  if (diff !== 0 && diff !== 1)
    fail(
      `git diff against v${O} failed (status ${diff}); fetch the tag (git fetch origin tag v${O}) and rerun`,
    );
  const interfaceChanged = diff === 1;
  if (interfaceChanged && !interfaceNotes)
    fail(
      `the interface snapshot changed since v${O}; add an ### Interface section under ## [Unreleased] in CHANGELOG.md listing every change, then rerun`,
    );
  if (!interfaceChanged && interfaceNotes)
    log(
      `warning: CHANGELOG.md has ### Interface notes but the interface is unchanged since v${O}`,
    );

  const changed = [...next].filter(([file, text]) => files.get(file) !== text);
  if (dryRun) {
    for (const [file, text] of changed)
      log(lineDiff(file, files.get(file) ?? "", text));
    log("");
    log("Then it would run:");
    log(`  ${display("bun", ["run", "contract:update"])}`);
    for (const { cmd, args } of GENERATORS) log(`  ${display(cmd, args)}`);
    log(`release:prepare ${O} → ${N} (dry run): nothing written.`);
    return {
      from: O,
      to: N,
      files: changed.map(([file]) => file),
      interfaceChanged,
    };
  }

  // 4. Write, then regenerate and check. Edits stay uncommitted on failure.
  for (const [file, text] of changed) await writeFile(join(root, file), text);
  const failed = (step) =>
    fail(
      `${step} failed. The edits are written but uncommitted; fix and rerun from a clean tree (git checkout -- . to revert).`,
    );
  for (const { step, cmd, args } of GENERATORS) {
    if (exec(cmd, args).status !== 0) failed(step);
    if (step === "skill history" && pristine) {
      const catalog = JSON.parse((await read(CATALOG)) ?? "{}");
      const releases = catalog.releases ?? [];
      if (
        releases.length !== pristine.count + 1 ||
        releases.at(-1)?.version !== O
      )
        fail(
          `${CATALOG} has ${releases.length} releases ending ${releases.at(-1)?.version}, but ${PRISTINE_TEST} now expects ${pristine.count + 1} ending ${O}: is tag v${O} fetched locally? (git fetch origin tag v${O})`,
        );
    }
  }

  const status = exec("git", ["status", "--porcelain"], { capture: true });
  const written =
    status.status === 0 && status.stdout.trim() !== ""
      ? status.stdout
          .split("\n")
          .filter(Boolean)
          .map((line) => line.slice(3))
      : changed.map(([file]) => file);
  log(`release:prepare ${O} → ${N} (${date})`);
  log(
    `  interface: ${interfaceChanged ? `changed since v${O}, ### Interface notes present` : `unchanged since v${O}`}`,
  );
  log(
    "  passed: release docs, ancestor check, contract:update, shrinkwrap, skill history, generated skills, check:plugins",
  );
  if (docs) log(`  ${summaryLine(docs)}`);
  log("  files changed:");
  for (const file of written) log(`    ${file}`);
  log("Nothing committed. Review the diff, then commit the source commit.");
  return { from: O, to: N, files: written, interfaceChanged };
}
