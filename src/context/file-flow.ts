import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { readGit } from "../changed/git.js";
import { selectChangedStates } from "../changed/select.js";
import { IdiomError } from "../errors.js";
import { resolveGateConfig } from "../schemas/project.js";
import { loadProjectContext, validateProject } from "../validation.js";

export type FileFlow = {
  /** The one flow the file reaches; undefined means the project-wide brief. */
  flow: string | undefined;
  /** The file, relative to the project directory. */
  path: string;
  states: string[];
};

const inside = (directory: string, path: string) => {
  const rel = relative(directory, path);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
};

/**
 * Map one source file to the flow it renders in, the same way
 * `idiom check --changed` maps a changed file. Exactly one distinct flow wins;
 * zero or several (global or unresolved files reach every state) give the
 * project-wide brief. Any mapping failure also falls back to project-wide.
 */
export async function flowForFile(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  file: string;
}): Promise<FileFlow> {
  const context = await loadProjectContext(options);
  const projectDirectory = await realpath(context.projectDirectory);
  const requested = resolve(options.cwd ?? process.cwd(), options.file);
  const absolute = await realpath(requested).catch(() => requested);
  if (
    !inside(projectDirectory, absolute) &&
    !inside(context.projectDirectory, requested)
  )
    throw new IdiomError(
      `--file ${JSON.stringify(options.file)} is outside the project at ${projectDirectory}`,
    );
  const canonical = inside(projectDirectory, absolute)
    ? absolute
    : resolve(projectDirectory, relative(context.projectDirectory, requested));
  const path = relative(projectDirectory, canonical).replaceAll(sep, "/");
  const projectWide = { flow: undefined, path, states: [] };
  try {
    const validated = await validateProject(options);
    let repository = projectDirectory;
    try {
      repository = await realpath(
        (
          await readGit(projectDirectory, ["rev-parse", "--show-toplevel"])
        ).trimEnd(),
      );
    } catch {
      /* Not a Git checkout: the project directory is the repository. */
    }
    const selection = await selectChangedStates(
      projectDirectory,
      validated.flows.map((record) => record.flow),
      {
        repository,
        head: "",
        requestedBase: null,
        resolvedBase: "",
        baseReason: "write-time file mapping",
        files: [
          {
            path: relative(repository, canonical).replaceAll(sep, "/"),
            absolute: canonical,
          },
        ],
      },
      {
        design: validated.project.design,
        nonUi: resolveGateConfig(validated.project).nonUi,
      },
    );
    const states = selection.files[0]?.states ?? [];
    const flows = [...new Set(states.map((state) => state.flow))];
    if (flows.length !== 1) return projectWide;
    return { flow: flows[0], path, states: states.map((state) => state.state) };
  } catch {
    return projectWide;
  }
}
