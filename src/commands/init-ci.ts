/**
 * `idiom init --ci <provider>`: shows the CI recipe as a diff, asks, and
 * writes exactly one file. Nothing else is scaffolded or wired.
 */
import { readdir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { createAutobuildDiff } from "../autobuild/wiring.js";
import { playwrightVersion } from "../capture/browser-install.js";
import { readGit } from "../changed/git.js";
import {
  CI_GUIDE_URL,
  CI_TARGETS,
  type CiProvider,
  CiRecipeManual,
  ciWriter,
} from "../ci/recipes.js";
import type { Confirmation } from "../confirmation.js";
import { IdiomError, setupRefusal } from "../errors.js";
import { resolveProjectArgument } from "../project.js";
import {
  type ApplyDependencies,
  applyWrites,
  inspect,
  unchanged,
} from "../skills/paths.js";
import { IDIOM_VERSION } from "../version.js";
import { detectWiring } from "../wiring/detect.js";
import type { DetectionDependencies } from "../wiring/types.js";

export type InitCiResult = {
  provider: CiProvider;
  path: string;
  disposition: "create" | "update" | "unchanged";
  mode: "applied" | "declined" | "preview" | "available";
};

export async function initCi(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  provider: CiProvider;
  yes?: boolean | undefined;
  dryRun?: boolean | undefined;
  interactive: boolean;
  confirm: Confirmation;
  write: (line: string) => void;
  dependencies?:
    | (DetectionDependencies & { apply?: ApplyDependencies | undefined })
    | undefined;
}): Promise<InitCiResult> {
  const dependencies = options.dependencies ?? {};
  const requested = resolveProjectArgument(options.project, options.cwd);
  const project = await realpath(requested).catch(() => requested);
  let root = project;
  try {
    root = (
      await (dependencies.git ?? readGit)(project, [
        "rev-parse",
        "--show-toplevel",
      ])
    ).trim();
    root = await realpath(root).catch(() => root);
  } catch {
    /* Not a Git repository: the recipe lives in the project directory. */
  }
  const projectPath = relative(root, project).split(sep).join("/") || ".";
  if (projectPath.startsWith(".."))
    throw new IdiomError(
      `The project ${project} is outside its repository ${root}; nothing was written.`,
    );
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing exactly these characters.
  if (/[\u0000-\u001f\u007f]/.test(projectPath))
    throw new IdiomError(
      "The project path has a line break or control character, which a CI file can't carry; nothing was written.",
    );
  const detection = await detectWiring(root, dependencies);
  const target = CI_TARGETS[options.provider];
  const snapshots = new Map<string, string>();
  let existing: Awaited<ReturnType<typeof inspect>>;
  try {
    existing = await inspect(root, target.path, snapshots);
  } catch (error) {
    throw setupRefusal(
      "protected-path",
      `${target.path}: ${(error as Error).message}`,
      "move it aside or add the CI job by hand",
    );
  }
  if (existing.kind !== "absent" && existing.kind !== "file")
    throw setupRefusal(
      "protected-path",
      `${target.path} is not a regular file`,
      "move it aside or add the CI job by hand",
    );
  const source = existing.kind === "file" ? existing.content : "";
  let candidate: string;
  try {
    candidate = ciWriter(options.provider, source, {
      idiomVersion: IDIOM_VERSION,
      playwrightVersion: playwrightVersion(),
      defaultBranch: detection.defaultBranch ?? "main",
      ...(detection.setup ? { setup: detection.setup } : {}),
      projectPath,
    }).candidate;
  } catch (error) {
    if (error instanceof CiRecipeManual) {
      options.write(error.body.trimEnd());
      throw new IdiomError(
        `${error.message}; nothing was written. Add the job printed above to it by hand (see ${CI_GUIDE_URL}).`,
      );
    }
    throw new IdiomError(`${(error as Error).message}; nothing was written.`);
  }
  const disposition =
    existing.kind === "absent"
      ? "create"
      : candidate === source
        ? "unchanged"
        : "update";
  const result = (mode: InitCiResult["mode"]): InitCiResult => ({
    provider: options.provider,
    path: target.path,
    disposition,
    mode,
  });
  options.write(
    `Idiom CI recipe (${options.provider}): ${disposition} ${target.path}`,
  );
  if (disposition === "unchanged") return result("applied");
  const diff = createAutobuildDiff(source, candidate, target.path);
  options.write(diff.trimEnd());
  if (options.dryRun) return result("preview");
  if (!options.yes && !options.interactive) {
    options.write(
      `Write it without a prompt: idiom init --ci ${options.provider} --yes`,
    );
    return result("available");
  }
  if (
    !options.yes &&
    !(await options.confirm({
      kind: "apply-ci-recipe",
      path: target.path,
      prompt: `Write ${target.path}? [y/N] `,
      diff,
    }))
  ) {
    options.write("No files changed.");
    return result("declined");
  }
  try {
    await unchanged(root, snapshots);
    await applyWrites(
      root,
      [
        {
          path: target.path,
          content: candidate,
          ...(target.mode === undefined ? {} : { mode: target.mode }),
        },
      ],
      dependencies.apply,
    );
  } catch (error) {
    throw setupRefusal(
      "wiring-not-applied",
      `${target.path} was not written: ${(error as Error).message}`,
      `rerun idiom init --ci ${options.provider} to review a fresh diff`,
    );
  }
  options.write(`Commit ${target.path}.`);
  const flows = await readdir(join(project, ".idiom/flows")).catch(
    () => [] as string[],
  );
  if (!flows.some((name) => name.endsWith(".json")))
    options.write(
      "The gate needs a committed flow: run idiom init, then idiom init --validate.",
    );
  options.write(`Guide: ${CI_GUIDE_URL}`);
  return result("applied");
}
