/**
 * The integrity check: did this change loosen a check, and did it edit a
 * vendored Idiom file? Both compare the working tree with the base the
 * changed check uses (the merge base with the default branch), moved up to
 * the newest commit by a person that touched the file: what a person
 * committed is theirs. Inside an Autobuild build every commit is presumed
 * the agent's. Never throws: a Git failure means no comparison.
 */
import { readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { collectChanges, type GitRead, readGit } from "../changed/git.js";
import { type ActorDependencies, resolveActor } from "../decisions/actor.js";
import { readRatifications } from "../decisions/log.js";
import { adequateReason } from "../decisions/reason.js";
import { type Ratification, ratificationSchema } from "../schemas/decision.js";
import { projectSchema } from "../schemas/project.js";
import { rulesSchema } from "../schemas/rules.js";
import {
  type ConfigFile,
  type Loosened,
  loosenedProject,
  loosenedRules,
  ratifyKey,
} from "./config.js";
import { effectiveBase, fileAt } from "./git.js";
import {
  type VendoredDependencies,
  type VendoredEdit,
  vendoredEdits,
} from "./vendored.js";

export type IntegrityResult = {
  loosened: Loosened[];
  vendored: VendoredEdit[];
  /** Inside an Autobuild build: no commit and no ratify record from the build counts. */
  presumeAgent: boolean;
  /** The base compared with, when there was one. */
  base?: string | undefined;
};

export type IntegrityOptions = {
  projectDirectory: string;
  /** Where the decision log lives, when not the project directory. */
  stateDirectory?: string | undefined;
  cwd?: string | undefined;
  /** Known already (a gate or changed check resolved it). */
  repository?: string | undefined;
  base?: string | undefined;
  git?: GitRead | undefined;
  actor?: ActorDependencies | undefined;
  vendoredDependencies?: VendoredDependencies | undefined;
  /** Skip the vendored comparison (turn end). */
  vendored?: boolean | undefined;
  /** Skip the config comparison (doctor). */
  config?: boolean | undefined;
  /** False: report loosenings even when ratified (`decide --ratify` itself). */
  honourRatifications?: boolean | undefined;
};

const PROJECT_FILE: ConfigFile = ".idiom/project.json";
const RULES_FILE: ConfigFile = ".idiom/rules.json";

const readText = (path: string) =>
  readFile(path, "utf8").then(
    (text) => text,
    () => undefined,
  );

/** A repository-relative path; both sides real, since Git reports a real top level. */
async function gitPathOf(
  repository: string,
  projectDirectory: string,
  path: string,
): Promise<string> {
  const real = async (value: string) => realpath(value).catch(() => value);
  return relative(
    await real(repository),
    join(await real(projectDirectory), path),
  )
    .split(sep)
    .join("/");
}

const NO_RULES = JSON.stringify({ version: 1, overrides: [] });

function parsed<T>(
  schema: { safeParse(value: unknown): { success: boolean; data?: T } },
  text: string | undefined,
): T | undefined {
  if (text === undefined) return undefined;
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

/** Ratify records from a decision log's text, skipping lines that do not parse. */
function ratificationsIn(text: string | undefined): Ratification[] {
  return (text ?? "").split(/\r?\n/).flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      const value = JSON.parse(line);
      if (value?.decision !== "ratify") return [];
      const result = ratificationSchema.safeParse(value);
      return result.success ? [result.data] : [];
    } catch {
      return [];
    }
  });
}

export async function integrityCheck(
  options: IntegrityOptions,
): Promise<IntegrityResult> {
  const git = options.git ?? readGit;
  const actor = await resolveActor({
    cwd: options.cwd ?? options.projectDirectory,
    projectDirectory: options.projectDirectory,
    dependencies: options.actor,
  }).catch(() => ({ actor: "human" as const, agent: undefined }));
  const presumeAgent = actor.agent?.startsWith("autobuild") === true;
  let repository = options.repository;
  let base = options.base;
  if (repository === undefined || base === undefined) {
    try {
      const changes = await collectChanges(
        options.projectDirectory,
        undefined,
        git,
      );
      repository ??= changes.repository;
      base ??= changes.resolvedBase;
    } catch {
      repository = undefined;
      base = undefined;
    }
  }
  const loosened: Loosened[] = [];
  if (
    options.config !== false &&
    repository !== undefined &&
    base !== undefined
  ) {
    for (const file of [PROJECT_FILE, RULES_FILE]) {
      try {
        const absolute = join(options.projectDirectory, file);
        const path = await gitPathOf(
          repository,
          options.projectDirectory,
          file,
        );
        const from = await effectiveBase({
          repository,
          base,
          path,
          presumeAgent,
          git,
        });
        const before = await fileAt(repository, from, path, git);
        const after = await readText(absolute);
        if (file === PROJECT_FILE) {
          const b = parsed(projectSchema, before);
          const a = parsed(projectSchema, after);
          if (b !== undefined && a !== undefined)
            loosened.push(...loosenedProject(b, a));
        } else {
          // No rules.json on the base is no overrides: `init` writes none,
          // so a new file's suppressions are compared with nothing.
          const b = parsed(rulesSchema, before ?? NO_RULES);
          const a = parsed(rulesSchema, after);
          if (b !== undefined && a !== undefined)
            loosened.push(...loosenedRules(b, a));
        }
      } catch {
        /* No comparison for this file. */
      }
    }
  }
  let open = loosened;
  if (options.honourRatifications !== false && loosened.length > 0) {
    const state = options.stateDirectory ?? options.projectDirectory;
    let records: Ratification[] = [];
    try {
      // In a build, only ratifications already on the base count: nothing
      // the build writes can ratify its own loosening.
      records =
        presumeAgent && repository !== undefined && base !== undefined
          ? ratificationsIn(
              await fileAt(
                repository,
                base,
                await gitPathOf(repository, state, ".idiom/decisions.jsonl"),
                git,
              ),
            )
          : await readRatifications(state);
    } catch {
      records = [];
    }
    const ratified = new Set(
      records
        .filter(
          (record) => record.actor === "human" && adequateReason(record.reason),
        )
        .map((record) => record.fingerprint),
    );
    open = loosened.filter(
      (entry) => !ratified.has(ratifyKey(entry).fingerprint),
    );
  }
  let vendored: VendoredEdit[] = [];
  if (options.vendored !== false) {
    const edits = await vendoredEdits(
      options.projectDirectory,
      options.vendoredDependencies,
    );
    for (const edit of edits) {
      if (
        !edit.inRepository ||
        repository === undefined ||
        base === undefined
      ) {
        vendored.push(edit);
        continue;
      }
      try {
        const absolute = join(options.projectDirectory, edit.path);
        const path = await gitPathOf(
          repository,
          options.projectDirectory,
          edit.path,
        );
        const from = await effectiveBase({
          repository,
          base,
          path,
          presumeAgent,
          git,
        });
        const before = await fileAt(repository, from, path, git);
        // Already on the base, or committed by a person: theirs to keep.
        if (before !== undefined && before === (await readText(absolute)))
          continue;
      } catch {
        /* Compare failed: report it. */
      }
      vendored.push(edit);
    }
  } else vendored = [];
  return {
    loosened: open,
    vendored,
    presumeAgent,
    ...(base === undefined ? {} : { base }),
  };
}
