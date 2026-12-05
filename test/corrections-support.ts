import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export const AGENT_TRAILER =
  "\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";

export type Author = { name: string; email: string };
export const person: Author = { name: "Ada", email: "ada@example.com" };

/** A scratch Git repository with deterministic, increasing commit times. */
export async function scratchRepository(directories: string[]) {
  const root = await mkdtemp(join(tmpdir(), "idiom-corrections-"));
  directories.push(root);
  let clock = 1_800_000_000;
  const git = async (cwd: string, ...args: string[]) =>
    (
      await exec("git", ["-c", "commit.gpgsign=false", ...args], {
        cwd,
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_AUTHOR_DATE: `@${clock} +0000`,
          GIT_COMMITTER_DATE: `@${clock} +0000`,
        },
      })
    ).stdout;
  await git(root, "init", "-q", "-b", "main");
  const write = async (cwd: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, path)), { recursive: true });
      await writeFile(join(cwd, path), text);
    }
  };
  const commit = async (
    files: Record<string, string>,
    options: {
      agent?: boolean;
      author?: Author;
      message?: string;
      cwd?: string;
    } = {},
  ): Promise<string> => {
    const cwd = options.cwd ?? root;
    await write(cwd, files);
    clock += 60;
    const author = options.author ?? person;
    await git(cwd, "add", "-A");
    await git(
      cwd,
      "-c",
      `user.name=${author.name}`,
      "-c",
      `user.email=${author.email}`,
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      `${options.message ?? "change"}${options.agent ? AGENT_TRAILER : ""}`,
    );
    clock += 60;
    return (await git(cwd, "rev-parse", "HEAD")).trim();
  };
  const tick = () => {
    clock += 60;
  };
  return {
    root,
    git: (...args: string[]) => git(root, ...args),
    gitIn: git,
    write,
    commit,
    tick,
    remove: (path: string) => rm(path, { recursive: true, force: true }),
    shell: async (script: string) => {
      clock += 60;
      const date = `@${clock} +0000`;
      return (
        await exec("sh", ["-c", script], {
          cwd: root,
          env: { ...process.env, GIT_COMMITTER_DATE: date },
        })
      ).stdout;
    },
  };
}

export const enabledProject = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ learn: { corrections: { enabled: true, ...extra } } });

/** Three cards with `gap-<n>` between items. */
export const cards = (
  gap: string,
  title = "Plans",
) => `export function Plans() {
  return (
    <section>
      <h2>${title}</h2>
      <div className="flex ${gap} p-4">Basic</div>
      <div className="flex ${gap} p-4">Plus</div>
      <div className="flex ${gap} p-4">Team</div>
    </section>
  );
}
`;

/**
 * A real Idiom project with correction learning on, a verified agent change
 * to three cards and a person's `gap-3` → `gap-4` correction: one proposal.
 */
export async function correctedProject(directories: string[]) {
  const { initProject } = await import("../src/commands/init.js");
  const { recordVerifiedOrigin } = await import(
    "../src/learn/corrections/origin.js"
  );
  const { readFile } = await import("node:fs/promises");
  const repo = await scratchRepository(directories);
  await initProject({ project: repo.root, yes: true });
  const projectFile = join(repo.root, ".idiom", "project.json");
  const config = JSON.parse(await readFile(projectFile, "utf8"));
  await repo.commit({
    ".idiom/project.json": JSON.stringify({
      ...config,
      learn: { corrections: { enabled: true } },
    }),
    ".gitignore": ".idiom/reports/\n",
    "src/Plans.tsx": cards("gap-2"),
  });
  const agent = await repo.commit(
    { "src/Plans.tsx": cards("gap-3") },
    { agent: true },
  );
  await recordVerifiedOrigin({
    projectDirectory: repo.root,
    source: "verify",
    commit: agent,
  });
  const human = await repo.commit({ "src/Plans.tsx": cards("gap-4") });
  return { repo, project: repo.root, agent, human };
}

/** Run the CLI in-process, capturing output. */
export async function idiom(
  args: string[],
  dependencies: Parameters<typeof import("../src/cli.js").run>[1] = {},
) {
  const { run } = await import("../src/cli.js");
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(["node", "idiom", ...args], {
    stdout: (message) => out.push(message),
    stderr: (message) => err.push(message),
    ...dependencies,
  });
  return { code, stdout: out.join(""), stderr: err.join("") };
}
