import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { type GitRead, readGit } from "../src/changed/git.js";
import { recordVerifiedOrigin } from "../src/learn/corrections/origin.js";
import {
  MAX_COMMITS_PER_VALUE,
  scanCorrections,
} from "../src/learn/corrections/scan.js";
import {
  cards,
  enabledProject,
  person,
  scratchRepository,
} from "./corrections-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function agentThenVerified(prefix = "", extra = {}) {
  const repo = await scratchRepository(directories);
  const project = join(repo.root, prefix);
  const at = (path: string) => (prefix === "" ? path : `${prefix}/${path}`);
  await repo.commit({
    [at(".idiom/project.json")]: enabledProject(extra),
    [at("src/My Cards.tsx")]: cards("gap-2"),
  });
  const agent = await repo.commit(
    { [at("src/My Cards.tsx")]: cards("gap-3") },
    { agent: true },
  );
  expect(
    await recordVerifiedOrigin({
      projectDirectory: project,
      source: "verify",
      commit: agent,
    }),
  ).toBeUndefined();
  return { repo, project, agent, path: at("src/My Cards.tsx") };
}

test("a person's token swap after a verified agent change is one proposal naming both commits", async () => {
  const { repo, project, agent, path } = await agentThenVerified("web app");
  const human = await repo.commit({ [path]: cards("gap-4") });
  const first = await scanCorrections({ projectDirectory: project });
  expect(first.proposals).toHaveLength(1);
  const [proposal] = first.proposals;
  expect(proposal).toMatchObject({
    category: "spacing",
    humanSha: human,
    originSha: agent,
    agentSha: agent,
    landed: false,
    statement: "web app/src/My Cards.tsx: gap-4 instead of gap-3 (3 places)",
  });
  expect(proposal?.occurrences).toHaveLength(3);
  // A rescan finds the same proposal, not a second one.
  expect(
    (await scanCorrections({ projectDirectory: project })).proposals,
  ).toEqual(first.proposals);
});

test("corrections keep repeated local test IDs scoped to their components", async () => {
  const repo = await scratchRepository(directories);
  const path = "src/Actions.tsx";
  const source = (gap: string, color: string, size: string, copy: string) => `
export function A() {
  return <div><button data-testid="save" className="${gap} ${color} ${size}">${copy}</button></div>;
}
export function B() {
  return <div><button data-testid="save" className="gap-2 text-gray-500 text-sm">Save</button></div>;
}
`;
  await repo.commit({
    ".idiom/project.json": enabledProject(),
    [path]: source("gap-2", "text-gray-500", "text-sm", "Save"),
  });
  const agent = await repo.commit(
    { [path]: source("gap-3", "text-gray-700", "text-base", "Save plan") },
    { agent: true },
  );
  await recordVerifiedOrigin({
    projectDirectory: repo.root,
    source: "verify",
    commit: agent,
  });
  const human = await repo.commit({
    [path]: source("gap-4", "text-gray-900", "text-lg", "Keep plan"),
  });
  const { proposals, diagnostics } = await scanCorrections({
    projectDirectory: repo.root,
  });
  expect(diagnostics).toEqual([]);
  expect(proposals).toHaveLength(4);
  expect(proposals.map((proposal) => proposal.category).sort()).toEqual([
    "color",
    "copy",
    "spacing",
    "type",
  ]);
  for (const proposal of proposals) {
    expect(proposal).toMatchObject({
      humanSha: human,
      originSha: agent,
      agentSha: agent,
    });
    expect(proposal.occurrences).toEqual([
      expect.objectContaining({
        path,
        subject: expect.stringMatching(/^A button#save /),
      }),
    ]);
  }
});

test.each(["linear", "squash"])(
  "a person's revert to an earlier verified value corrects the latest agent build (%s)",
  async (mode) => {
    const repo = await scratchRepository(directories);
    const project = repo.root;
    const path = "src/My Cards.tsx";
    await repo.commit({
      ".idiom/project.json": enabledProject(),
      [path]: cards("gap-2"),
    });
    const build = async (gap: string) => {
      if (mode === "squash") await repo.git("checkout", "-q", "-b", gap);
      const agent = await repo.commit({ [path]: cards(gap) }, { agent: true });
      await recordVerifiedOrigin({
        projectDirectory: project,
        source: "verify",
        commit: agent,
        base: `${agent}~1`,
      });
      if (mode === "linear") return { agent, origin: agent };
      await repo.git("checkout", "-q", "main");
      await repo.git("merge", "--squash", "-q", gap);
      const origin = await repo.commit({}, { message: `Land ${gap}` });
      // Keep the branch: its historical blob must not hide a later revert.
      return { agent, origin };
    };
    await build("gap-3");
    const { agent, origin } = await build("gap-4");
    const human = await repo.commit({ [path]: cards("gap-3") });
    const { proposals, diagnostics } = await scanCorrections({
      projectDirectory: project,
    });
    expect(diagnostics).toEqual([]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      humanSha: human,
      originSha: origin,
      agentSha: agent,
      statement: "src/My Cards.tsx: gap-3 instead of gap-4 (3 places)",
    });
    expect(proposals[0]?.occurrences).toHaveLength(3);
  },
);

test("scanning a linked worktree does not end ownership on another branch", async () => {
  const { repo, project, path, agent } = await agentThenVerified();
  const worktree = `${repo.root}-wt`;
  directories.push(worktree);
  await repo.git("worktree", "add", "-q", "-b", "sibling", worktree);
  await repo.commit({ [path]: cards("gap-4") }, { agent: true, cwd: worktree });
  expect(
    (await scanCorrections({ projectDirectory: worktree })).proposals,
  ).toEqual([]);
  const human = await repo.commit({ [path]: cards("gap-5") });
  const { proposals } = await scanCorrections({ projectDirectory: project });
  expect(proposals).toHaveLength(1);
  expect(proposals[0]).toMatchObject({
    humanSha: human,
    originSha: agent,
    agentSha: agent,
    statement: "src/My Cards.tsx: gap-5 instead of gap-3 (3 places)",
  });
  expect(proposals[0]?.occurrences).toHaveLength(3);
  expect(
    (await scanCorrections({ projectDirectory: worktree })).proposals,
  ).toEqual([]);
  expect(
    (await scanCorrections({ projectDirectory: project })).proposals,
  ).toEqual(proposals);
});

test("a squash-merged agent branch from a removed worktree still anchors a later correction", async () => {
  const repo = await scratchRepository(directories);
  await repo.commit({
    ".idiom/project.json": enabledProject(),
    "src/Plans.tsx": cards("gap-2"),
  });
  const worktree = join(repo.root, "..", `${repo.root.split("/").at(-1)}-wt`);
  directories.push(worktree);
  await repo.git("worktree", "add", "-q", "-b", "agent", worktree);
  await repo.commit(
    { "src/Plans.tsx": cards("gap-3", "Pricing") },
    {
      agent: true,
      cwd: worktree,
    },
  );
  const agent = await repo.commit(
    { "src/Plans.tsx": cards("gap-3", "Plans and pricing") },
    { agent: true, cwd: worktree },
  );
  await recordVerifiedOrigin({
    projectDirectory: worktree,
    source: "gate",
    commit: agent,
    base: "main",
  });
  await repo.git("worktree", "remove", "--force", worktree);
  repo.tick();
  await repo.git("merge", "--squash", "-q", "agent");
  const landed = await repo.commit({}, { message: "Land agent work" });
  await repo.git("branch", "-D", "agent");
  const human = await repo.commit({
    "src/Plans.tsx": cards("gap-4", "Plans and pricing"),
  });
  const { proposals } = await scanCorrections({ projectDirectory: repo.root });
  expect(proposals).toHaveLength(1);
  expect(proposals[0]).toMatchObject({
    humanSha: human,
    originSha: landed,
    agentSha: expect.stringMatching(/^[a-f0-9]{40}$/),
    landed: true,
  });
  expect(proposals[0]?.agentSha).not.toBe(landed);
});

test("agent commits are never corrections, and nothing is proposed without an anchor", async () => {
  // A later commit with an agent trailer.
  {
    const { repo, project, path } = await agentThenVerified();
    await repo.commit({ [path]: cards("gap-4") }, { agent: true });
    expect(
      (await scanCorrections({ projectDirectory: project })).proposals,
    ).toEqual([]);
  }
  // A configured agent author, by name and by email.
  for (const configured of ["Build Bot", "BOT@example.com"]) {
    const { repo, project, path } = await agentThenVerified("", {
      agentAuthors: [configured],
    });
    await repo.commit(
      { [path]: cards("gap-4") },
      {
        author: { name: "Build Bot", email: "bot@example.com" },
      },
    );
    expect(
      (await scanCorrections({ projectDirectory: project })).proposals,
    ).toEqual([]);
  }
  // A second agent edit before the person's ends the first value's ownership.
  {
    const { repo, project, path } = await agentThenVerified();
    await repo.commit({ [path]: cards("gap-5") }, { agent: true });
    await repo.commit({ [path]: cards("gap-4") });
    expect(
      (await scanCorrections({ projectDirectory: project })).proposals,
    ).toEqual([]);
  }
  // No anchor: a person's edit of an unverified agent change.
  {
    const repo = await scratchRepository(directories);
    await repo.commit({
      ".idiom/project.json": enabledProject(),
      "src/Plans.tsx": cards("gap-2"),
    });
    await repo.commit({ "src/Plans.tsx": cards("gap-3") }, { agent: true });
    await repo.commit({ "src/Plans.tsx": cards("gap-4") }, { author: person });
    expect(
      (await scanCorrections({ projectDirectory: repo.root })).proposals,
    ).toEqual([]);
  }
});

test("an origin that is not on this history is a diagnostic, never a proposal", async () => {
  const { repo, project, path } = await agentThenVerified();
  await repo.git("reset", "-q", "--hard", "HEAD~1");
  await repo.commit({ [path]: cards("gap-4") });
  const result = await scanCorrections({ projectDirectory: project });
  expect(result.proposals).toEqual([]);
  // Three anchored values in one file: one note, not three.
  expect(result.diagnostics).toEqual([
    expect.stringMatching(/not found on this branch/),
  ]);
});

test("a later agent build landed by squash or by merge commit is not a person's correction", async () => {
  // Squash: the second build's own anchor names the landed value. Merge:
  // unanchored, its merged side carries the agent commit. Unanchored squash:
  // the landed file matches the agent branch's tip.
  for (const [landing, anchored] of [
    ["squash", true],
    ["merge", false],
    ["squash", false],
  ] as const) {
    const repo = await scratchRepository(directories);
    await repo.commit({
      ".idiom/project.json": enabledProject(),
      "src/Plans.tsx": cards("gap-2"),
    });
    const build = async (branch: string, gap: string, verify: boolean) => {
      await repo.git("checkout", "-q", "-b", branch);
      const agent = await repo.commit(
        { "src/Plans.tsx": cards(gap) },
        { agent: true },
      );
      if (verify)
        await recordVerifiedOrigin({
          projectDirectory: repo.root,
          source: "gate",
          commit: agent,
          base: "main",
        });
      await repo.git("checkout", "-q", "main");
      repo.tick();
      if (landing === "squash") {
        await repo.git("merge", "--squash", "-q", branch);
        await repo.commit({}, { message: `Land ${branch}` });
      } else
        await repo.git(
          "-c",
          "user.name=Ada",
          "-c",
          "user.email=ada@example.com",
          "merge",
          "--no-ff",
          "-q",
          "-m",
          `Merge ${branch}`,
          branch,
        );
    };
    await build("one", "gap-3", true);
    await build("two", "gap-4", anchored);
    expect(
      (await scanCorrections({ projectDirectory: repo.root })).proposals,
    ).toEqual([]);
  }
});

test("a person inserting or swapping sibling elements is not read as changing their neighbours", async () => {
  const { repo, project, path } = await agentThenVerified();
  await repo.commit({
    [path]: cards("gap-3").replace(
      "<h2>Plans</h2>",
      '<h2>Plans</h2>\n      <div className="flex gap-5 p-2">Free</div>',
    ),
  });
  const result = await scanCorrections({ projectDirectory: project });
  expect(result.proposals).toEqual([]);
  expect(result.diagnostics).toEqual([
    expect.stringMatching(/elements were added or removed/),
  ]);

  // One link removed and another added in one commit: the count holds.
  const nav = (...links: string[]) => `export function Nav() {
  return (
    <nav>
${links.map((link) => `      <a className="text-sm">${link}</a>`).join("\n")}
    </nav>
  );
}
`;
  await repo.commit({ "src/Nav.tsx": nav("Start") });
  const agent = await repo.commit(
    { "src/Nav.tsx": nav("Home", "About", "Team") },
    { agent: true },
  );
  await recordVerifiedOrigin({
    projectDirectory: project,
    source: "verify",
    commit: agent,
  });
  await repo.commit({ "src/Nav.tsx": nav("About", "Team", "Contact") });
  expect(
    (await scanCorrections({ projectDirectory: project })).proposals,
  ).toEqual([]);
});

test("the per-value commit bound stops with a diagnostic", async () => {
  const { repo, project, path } = await agentThenVerified();
  // Touch the file past the bound in one shell loop (fast), as a person.
  await repo.shell(
    `for i in $(seq 0 3); do echo "// $i" >> "${path}"; git -c commit.gpgsign=false -c user.name=Ada -c user.email=ada@example.com commit -qam "touch $i"; done`,
  );
  const result = await scanCorrections({
    projectDirectory: project,
    maxCommitsPerValue: 3,
  });
  expect(result.proposals).toEqual([]);
  expect(result.diagnostics.join("\n")).toMatch(/stopped after 3 commits/);
  expect(MAX_COMMITS_PER_VALUE).toBe(200);
});

test("a pending correction's scan costs the same Git calls however many branches exist", async () => {
  const { repo, project, path } = await agentThenVerified();
  await repo.commit({ [path]: cards("gap-4") });
  let calls = 0;
  const git: GitRead = (cwd, args) => {
    calls++;
    return readGit(cwd, args);
  };
  const scan = async () => {
    calls = 0;
    const { proposals } = await scanCorrections({
      projectDirectory: project,
      git,
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]?.occurrences).toHaveLength(3);
    return calls;
  };
  await scan();
  const without = await scan();
  // Thirty branches with distinct tips, none of them landed.
  await repo.shell(
    `for i in $(seq 1 30); do git branch -q "b$i" main && git -c commit.gpgsign=false -c user.name=Ada -c user.email=ada@example.com commit -q --allow-empty -m "tip $i" && git update-ref "refs/heads/b$i" HEAD && git reset -q --hard HEAD~1; done`,
  );
  expect(await scan()).toBe(without);
});
