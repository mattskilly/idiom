import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
// @ts-expect-error The release helpers are plain Node ESM without declarations.
import * as lib from "../scripts/release-lib.mjs";

const repositoryRoot = join(import.meta.dirname, "..");
const N = "9.9.9";
const DATE = "2030-01-02";
const BODY = "- one\n- two\n\n### Interface\n\n- the interface moved";
const UPGRADE = "- act on this";

const SNAPSHOT = "test/contract/interface.json";
// What the release docs check reads beyond the version-edited files.
const DOCS_CHECKED = [
  "README.md",
  "docs/commands.md",
  "docs/rules.md",
  "docs/mcp.md",
  "site/index.html",
  SNAPSHOT,
];

type Call = { cmd: string; args: string[] };
type Edit = { file: string };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const O: string = JSON.parse(
  readFileSync(join(repositoryRoot, "package.json"), "utf8"),
).version;
const pristine = lib.readPristine(
  readFileSync(join(repositoryRoot, lib.PRISTINE_TEST), "utf8"),
);
const listed: string[] = lib
  .versionEdits(O, N, { date: DATE, pristine })
  .map((edit: Edit) => edit.file);

function withUnreleased(changelog: string, body: string) {
  const start = changelog.indexOf("## [Unreleased]\n");
  const end = changelog.indexOf("\n## [", start + 1);
  return `${changelog.slice(0, start)}## [Unreleased]\n\n${body}\n${changelog.slice(end)}`;
}

function fixture({ body = BODY } = {}) {
  const root = mkdtempSync(join(tmpdir(), "idiom-release-prepare-"));
  roots.push(root);
  const siteDocs = readdirSync(join(repositoryRoot, "site/docs"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `site/docs/${name}`);
  for (const file of new Set([
    ...listed,
    ...siteDocs,
    ...DOCS_CHECKED,
    "CHANGELOG.md",
    "docs/upgrading.md",
  ])) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(repositoryRoot, file), join(root, file));
  }
  const changelog = join(root, "CHANGELOG.md");
  writeFileSync(
    changelog,
    withUnreleased(readFileSync(changelog, "utf8"), body),
  );
  const upgrading = join(root, "docs/upgrading.md");
  const text = readFileSync(upgrading, "utf8");
  const start = text.indexOf("### Unreleased\n");
  const end = text.indexOf("\n### ", start + 1);
  writeFileSync(
    upgrading,
    `${text.slice(0, start)}### Unreleased\n\n${UPGRADE}\n${text.slice(end)}`,
  );
  return root;
}

function tree(root: string) {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.set(relative(root, path), readFileSync(path, "utf8"));
    }
  };
  walk(root);
  return files;
}

function stub(
  root: string,
  {
    interfaceDiff = 0,
    previousSnapshot = undefined as string | undefined,
  } = {},
) {
  const calls: Call[] = [];
  const run = (cmd: string, args: string[]) => {
    calls.push({ cmd, args });
    // The previous release's snapshot: the fixture's own unless given, so
    // nothing is new by default.
    if (cmd === "git" && args[0] === "show")
      return {
        status: 0,
        stdout: previousSnapshot ?? readFileSync(join(root, SNAPSHOT), "utf8"),
      };
    if (cmd === "git" && args[0] === "diff") return { status: interfaceDiff };
    if (cmd === "git" && args[0] === "status") return { status: 0, stdout: "" };
    if (args.join(" ") === "scripts/generate-skill-history.mjs") {
      const releases = Array.from({ length: pristine.count + 1 }, (_, i) => ({
        version: i === pristine.count ? O : `0.0.${i}`,
      }));
      mkdirSync(join(root, dirname(lib.CATALOG)), { recursive: true });
      writeFileSync(join(root, lib.CATALOG), JSON.stringify({ releases }));
    }
    return { status: 0, stdout: "" };
  };
  return { calls, run };
}

const prepare = (root: string, run: unknown, extra = {}) =>
  lib.prepareRelease({ root, version: N, date: DATE, run, ...extra });

describe("release:prepare", () => {
  test(`makes exactly the documented edits for ${N}`, async () => {
    const root = fixture();
    const before = tree(root);
    const { calls, run } = stub(root);
    await prepare(root, run);
    const after = tree(root);

    // The same files, plus the catalog the stubbed generator wrote.
    expect([...after.keys()].sort()).toEqual(
      [...before.keys(), lib.CATALOG].sort(),
    );
    const previous = /previous_version="(\d+\.\d+\.\d+)"/.exec(
      before.get("docs/releases.md") ?? "",
    )?.[1];
    const expectLine = (file: string, line: string) => {
      if (file === lib.PRISTINE_TEST)
        return line
          .replace(
            `toHaveLength(${pristine.count})`,
            `toHaveLength(${pristine.count + 1})`,
          )
          .replace(`toBe("${pristine.newest}")`, `toBe("${O}")`);
      let next = line.replaceAll(O, N);
      if (file === "docs/releases.md")
        next = next.replaceAll(
          `previous_version="${previous}"`,
          `previous_version="${O}"`,
        );
      if (file === "test/site-howto.test.ts")
        next = next.replace(/\] - \d{4}-\d{2}-\d{2}"/, `] - ${DATE}"`);
      return next;
    };
    for (const file of listed) {
      const old = (before.get(file) ?? "").split("\n");
      const next = (after.get(file) ?? "").split("\n");
      expect(next, file).toHaveLength(old.length);
      expect(next, file).toEqual(old.map((line) => expectLine(file, line)));
      expect(next, `${file} changed`).not.toEqual(old);
    }

    expect(after.get("CHANGELOG.md")).toContain(
      `## [Unreleased]\n\n## [v${N}] - ${DATE}\n\n${BODY}\n\n## [v${O}]`,
    );
    expect(after.get("docs/upgrading.md")).toContain(
      `### Unreleased\n\nNone.\n\n### v${N}\n\n${UPGRADE}\n`,
    );
    expect(after.get(lib.PRISTINE_TEST)).toContain(
      `history.releases).toHaveLength(${pristine.count + 1})`,
    );

    expect(
      calls
        .map(({ cmd, args }) => [cmd, ...args].join(" "))
        .filter(
          (line) =>
            !line.startsWith("git status") && !line.startsWith("git show"),
        ),
    ).toEqual([
      "git fetch origin release",
      "git merge-base --is-ancestor origin/release HEAD",
      "bun run contract:update",
      `git diff --quiet v${O} -- test/contract/interface.json src/interface/version.ts`,
      "node scripts/shrinkwrap.mjs",
      "node scripts/generate-skill-history.mjs",
      "node scripts/generate-skill-history.mjs --check",
      "node scripts/generate-skill.mjs",
      "node scripts/generate-skill.mjs --check",
      "node scripts/check-plugins.mjs",
    ]);
  });

  test("names the file that lacks the old version and writes nothing", async () => {
    const root = fixture();
    const file = join(root, "site/docs/update-and-roll-back.md");
    writeFileSync(file, readFileSync(file, "utf8").replaceAll(O, "0.0.0"));
    const before = tree(root);
    const { calls, run } = stub(root);
    await expect(prepare(root, run)).rejects.toThrow(
      /site\/docs\/update-and-roll-back\.md: no exact-version pin/,
    );
    expect(tree(root)).toEqual(before);
    expect(
      calls.every(({ args }) => args[0] === "status" || args[0] === "show"),
    ).toBe(true);
  });

  test("a changed interface needs ### Interface notes", async () => {
    const root = fixture({ body: "- one" });
    const before = tree(root);
    const { calls, run } = stub(root, { interfaceDiff: 1 });
    await expect(prepare(root, run)).rejects.toThrow(/### Interface/);
    expect(tree(root)).toEqual(before);
    expect(calls.some(({ args }) => args[0]?.startsWith("scripts/"))).toBe(
      false,
    );

    const noted = fixture();
    await expect(
      prepare(noted, stub(noted, { interfaceDiff: 1 }).run),
    ).resolves.toMatchObject({ interfaceChanged: true });
  });

  test("--dry-run prints the diff and writes nothing", async () => {
    const root = fixture();
    const before = tree(root);
    const { calls, run } = stub(root);
    const lines: string[] = [];
    await prepare(root, run, {
      dryRun: true,
      log: (line: string) => lines.push(line),
    });
    expect(tree(root)).toEqual(before);
    expect(lines.join("\n")).toContain(
      `--- a/package.json\n+++ b/package.json\n@@ -3 +3 @@\n-  "version": "${O}",\n+  "version": "${N}",`,
    );
    expect(
      calls.some(
        ({ args }) =>
          args.includes("contract:update") || args[0]?.startsWith("scripts/"),
      ),
    ).toBe(false);
  });
  test("a new command missing from docs/commands.md fails and writes nothing", async () => {
    const snapshot = JSON.parse(
      readFileSync(join(repositoryRoot, SNAPSHOT), "utf8"),
    );
    snapshot.commands = snapshot.commands.filter(
      (command: { path: string }) => command.path !== "approve",
    );
    const root = fixture({ body: "- `idiom approve` locks a look." });
    const commands = join(root, "docs/commands.md");
    writeFileSync(
      commands,
      readFileSync(commands, "utf8").replace(
        /idiom approve(?![\w-])/g,
        "idiom",
      ),
    );
    const before = tree(root);
    for (const dryRun of [false, true]) {
      const { run } = stub(root, {
        previousSnapshot: JSON.stringify(snapshot),
      });
      await expect(prepare(root, run, { dryRun })).rejects.toThrow(
        /nothing written[\s\S]*docs\/commands\.md: missing `idiom approve`/,
      );
      expect(tree(root)).toEqual(before);
    }
  });
});

describe("release-lib", () => {
  test("Unreleased moves keep headings and inner blank lines", () => {
    const changelog = `# Changelog\n\n## [Unreleased]\n\n\n${BODY}\n\n\n## [v1.0.0] - 2020-01-01\n\n- old\n`;
    expect(lib.moveChangelog(changelog, "1.1.0", DATE)).toBe(
      `# Changelog\n\n## [Unreleased]\n\n## [v1.1.0] - ${DATE}\n\n${BODY}\n\n## [v1.0.0] - 2020-01-01\n\n- old\n`,
    );
    expect(() =>
      lib.moveChangelog(
        "# C\n\n## [Unreleased]\n\n## [v1.0.0]\n",
        "1.1.0",
        DATE,
      ),
    ).toThrow(/nothing to release/);
    expect(() => lib.moveChangelog("# C\n", "1.1.0", DATE)).toThrow(
      /Unreleased/,
    );
    expect(
      lib.moveUpgrading(
        "## Action required by release\n\n### Unreleased\n\n- a\n\n- b\n\n### v1.0.0\n",
        "1.1.0",
      ),
    ).toBe(
      "## Action required by release\n\n### Unreleased\n\nNone.\n\n### v1.1.0\n\n- a\n\n- b\n\n### v1.0.0\n",
    );
    expect(() =>
      lib.moveUpgrading("## Action required by release\n", "1.1.0"),
    ).toThrow(/### Unreleased/);
  });

  test("a version never matches inside a longer one", () => {
    const pattern = new RegExp(lib.versionPattern("0.26.1"));
    expect(pattern.test("@mattskilly/idiom@0.26.10")).toBe(false);
    expect(pattern.test("@mattskilly/idiom@0.26.1`")).toBe(true);
    expect(lib.compareVersions("0.26.10", "0.26.9")).toBe(1);
  });
});

describe("release docs", () => {
  test("releases.md documents both commands and package.json defines them", () => {
    const releases = readFileSync(
      join(repositoryRoot, "docs/releases.md"),
      "utf8",
    );
    expect(releases).toContain("bun run release:prepare <version>");
    expect(releases).toContain("bun run release:verify <version>");
    expect(releases).toContain("bun run release:prepare --check");
    expect(releases).toContain("release-docs-skip");
    for (const file of listed.filter((name) => name !== "docs/releases.md"))
      expect(releases, file).toContain(file);
    const scripts = JSON.parse(
      readFileSync(join(repositoryRoot, "package.json"), "utf8"),
    ).scripts;
    expect(scripts["release:prepare"]).toBe("node scripts/release-prepare.mjs");
    expect(scripts["release:verify"]).toBe("node scripts/release-verify.mjs");
  });
});
