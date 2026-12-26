import { type GitRead, readGit } from "./git.js";

/**
 * The given absolute paths that Git tracks; a directory counts when it holds
 * a tracked file. Each path is asked about on its own, so one Git cannot
 * answer for (outside a repository, or no Git) is untracked and never hides
 * another.
 */
export async function gitTracked(
  cwd: string,
  paths: readonly string[],
  git: GitRead = readGit,
): Promise<Set<string>> {
  const tracked = new Set<string>();
  await Promise.all(
    [...new Set(paths)].map(async (path) => {
      const listed = await git(cwd, [
        "--literal-pathspecs",
        "ls-files",
        "-z",
        "--",
        path,
      ]).catch(() => "");
      if (listed !== "") tracked.add(path);
    }),
  );
  return tracked;
}
