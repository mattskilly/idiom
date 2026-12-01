/**
 * Vendored Idiom files that differ from the copy Idiom installed: the
 * skills under `.agents/skills/` (against their pristine copies and every
 * released digest), the Claude Code plugin's hook files (against this CLI's
 * packaged copy, at the same version) and the marked pre-push block.
 * Customising a skill is supported (`idiom upgrade` three-way merges it);
 * this only says that it happened.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { installedPlugin } from "../doctor/surfaces.js";
import {
  canonicalPath,
  readDistribution,
  readHistory,
  skillNames,
} from "../skills/distribution.js";
import { digest, loadPristine, pristinePath } from "../skills/pristine.js";
import type { SkillName } from "../skills/types.js";
import { templatesDirectory } from "../templates.js";
import { IDIOM_VERSION } from "../version.js";
import { huskyWriter, lefthookWriter } from "../wiring/hooks.js";
import { markers, sectionSpan } from "../wiring/sections.js";

export type VendoredEdit = {
  /** Repository-relative for skills and git hooks; absolute for plugin hooks. */
  path: string;
  kind: "skill" | "hook";
  /** False for files outside the repository (the plugin's install). */
  inRepository: boolean;
  detail: string;
};

export type VendoredDependencies = {
  env?: NodeJS.ProcessEnv | undefined;
  home?: string | undefined;
  /** The packaged plugin hook directory (tests). */
  pluginHooks?: string | undefined;
};

const read = (path: string) =>
  readFile(path, "utf8").then(
    (text) => text,
    () => undefined,
  );

export const PLUGIN_HOOK_FILES = [
  "hooks.json",
  "lib.mjs",
  "post-tool-use.mjs",
  "stop.mjs",
] as const;

async function skillEdits(root: string): Promise<VendoredEdit[]> {
  const found: VendoredEdit[] = [];
  let manifest: Awaited<ReturnType<typeof loadPristine>>;
  try {
    manifest = await loadPristine(root);
  } catch {
    return [];
  }
  const distribution = await readDistribution().catch(() => undefined);
  const history = await readHistory().catch(() => undefined);
  const keys = new Set(Object.keys(manifest.files));
  for (const skill of skillNames)
    for (const name of Object.keys(distribution?.skills[skill] ?? {}))
      keys.add(`${skill}/${name}`);
  for (const key of [...keys].sort()) {
    const [skill, ...rest] = key.split("/");
    if (!skillNames.includes(skill as SkillName) || rest.length === 0) continue;
    const name = rest.join("/");
    const path = `${canonicalPath(skill as SkillName)}/${name}`;
    const local = await read(join(root, path));
    const recorded = manifest.files[key];
    if (recorded !== undefined) {
      const copy = await read(join(root, pristinePath(key)));
      if (copy === undefined || digest(copy) !== recorded.digest)
        found.push({
          path: pristinePath(key),
          kind: "skill",
          inRepository: true,
          detail: "pristine copy altered",
        });
    }
    if (local === undefined) continue;
    const known = new Set<string>();
    const shipped = (
      distribution?.skills[skill as SkillName] as
        | Record<string, { content: string }>
        | undefined
    )?.[name];
    if (shipped !== undefined) known.add(digest(shipped.content));
    for (const release of history?.releases ?? []) {
      const value = release.files[key];
      if (value !== undefined) known.add(value);
    }
    if (recorded !== undefined) known.add(recorded.digest);
    if (!known.has(digest(local)))
      found.push({
        path,
        kind: "skill",
        inRepository: true,
        detail: "edited since Idiom installed it",
      });
  }
  return found;
}

async function pluginEdits(
  root: string,
  dependencies: VendoredDependencies,
): Promise<VendoredEdit[]> {
  const env = dependencies.env ?? process.env;
  const config =
    env.CLAUDE_CONFIG_DIR?.trim() ||
    join(dependencies.home ?? homedir(), ".claude");
  const install = await installedPlugin(config, root).catch(() => undefined);
  if (install?.installPath === undefined || install.version !== IDIOM_VERSION)
    return [];
  const packaged =
    dependencies.pluginHooks ??
    join(templatesDirectory(), "..", "plugins", "claude", "hooks");
  const found: VendoredEdit[] = [];
  for (const file of PLUGIN_HOOK_FILES) {
    const installed = await read(join(install.installPath, "hooks", file));
    const shipped = await read(join(packaged, file));
    if (installed === undefined || shipped === undefined) continue;
    if (installed !== shipped)
      found.push({
        path: join(install.installPath, "hooks", file),
        kind: "hook",
        inRepository: false,
        detail: `differs from the Idiom ${IDIOM_VERSION} plugin hook`,
      });
  }
  return found;
}

async function gitHookEdits(root: string): Promise<VendoredEdit[]> {
  const found: VendoredEdit[] = [];
  for (const [path, name, writer] of [
    [".husky/pre-push", "husky", huskyWriter],
    ["lefthook.yml", "lefthook", lefthookWriter],
  ] as const) {
    const source = await read(join(root, path));
    if (source === undefined) continue;
    try {
      const pair = markers(name);
      const span = sectionSpan(source, pair);
      if (span === undefined) continue;
      const expected = writer(source).candidate;
      const ideal = sectionSpan(expected, pair);
      if (
        ideal === undefined ||
        expected.slice(ideal.start, ideal.end).replace(/\r\n/g, "\n") !==
          source.slice(span.start, span.end).replace(/\r\n/g, "\n")
      )
        found.push({
          path,
          kind: "hook",
          inRepository: true,
          detail: "the Idiom pre-push block was edited",
        });
    } catch {
      /* Malformed markers are doctor's wiring row to report. */
    }
  }
  return found;
}

/** Vendored files that differ from what Idiom installed. Never throws. */
export async function vendoredEdits(
  root: string,
  dependencies: VendoredDependencies = {},
): Promise<VendoredEdit[]> {
  const results = await Promise.all([
    skillEdits(root).catch(() => []),
    pluginEdits(root, dependencies).catch(() => []),
    gitHookEdits(root).catch(() => []),
  ]);
  return results.flat();
}
