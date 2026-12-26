import { execFile } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import {
  createBudget,
  DEFAULT_UI_GLOBS,
  hookBudgetMs,
  initialChanges,
  matchesUI,
  mutateState,
  normalizePath,
  probeDevServer,
  publishCheck,
  readState,
  recordEdit,
  recordTurnEnd,
  resolveContext,
  snapshot,
  suppliedOrigin,
  turnEndDue,
  validGlob,
  waitForOrigin,
} from "../plugins/claude/hooks/lib.mjs";
import { initProject } from "../src/commands/init.js";
import { projectSchema } from "../src/schemas/project.js";
import { commit, git } from "./baseline-support.js";

const exec = promisify(execFile);
// Hooks fail open once their 140ms budget is spent, and a saturated verify
// host can spend it on process start and git alone, dropping a Stop block at
// random. Spawned hooks therefore run with a 10s budget (the
// IDIOM_HOOK_BUDGET_MS test seam) unless a test is about the real deadline and
// clears it. That seam alone carries load tolerance: no test retries, so a
// timing dependency that is still raced against the real clock fails here.
const TEST_HOOK_BUDGET_MS = 10_000;
const budgetEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  IDIOM_HOOK_BUDGET_MS: String(TEST_HOOK_BUDGET_MS),
  ...env,
});
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function temporary() {
  const path = await realpath(await mkdtemp(join(tmpdir(), "idiom-hooks-")));
  roots.push(path);
  return path;
}
async function fixture(gitTree = true) {
  const root = await temporary();
  await initProject({ project: root, yes: true });
  await mkdir(join(root, "src/components"), { recursive: true });
  await writeFile(
    join(root, "src/components/Card.tsx"),
    "export const Card = 'before';",
  );
  if (gitTree) {
    await git(root, "init", "-q", "-b", "main");
    await commit(root, "fixture");
  }
  return root;
}
async function configure(root: string, agent: unknown) {
  const path = join(root, ".idiom/project.json");
  const project = JSON.parse(await readFile(path, "utf8"));
  project.agent = agent;
  await writeFile(path, JSON.stringify(project));
}
async function context(root: string) {
  const budget = createBudget(5000);
  try {
    const result = await resolveContext(root, budget);
    if (!result) throw new Error("missing context");
    return result;
  } finally {
    budget.close();
  }
}
async function evidence(root: string) {
  const ctx = await context(root);
  const budget = createBudget(5000);
  try {
    const state = await readState(ctx, budget);
    return await snapshot(
      ctx,
      budget,
      state.pending.map((entry) => entry.path),
      state.overflow,
    );
  } finally {
    budget.close();
  }
}
async function checked(root: string, startedAt = Date.now()) {
  const ctx = await context(root);
  const budget = createBudget(5000);
  try {
    const state = await readState(ctx, budget);
    const tree = await snapshot(
      ctx,
      budget,
      state.pending.map((entry) => entry.path),
      state.overflow,
    );
    expect(
      await publishCheck(
        ctx,
        tree,
        tree,
        { startedAt, editId: state.editId, flow: "studio" },
        budget,
      ),
    ).toBe(true);
  } finally {
    budget.close();
  }
}
async function state(root: string) {
  return JSON.parse(
    await readFile(join(root, ".idiom/agent-hooks/state.json"), "utf8"),
  );
}
// Write-time brief markers go to a per-test temp directory, and the brief is
// off unless a test opts in, so no test ever runs the developer's own idiom.
let markers: string | undefined;
afterEach(() => {
  markers = undefined;
});
async function hookEnv(overrides: NodeJS.ProcessEnv = {}) {
  markers ??= await temporary();
  return {
    ...process.env,
    TMPDIR: markers,
    IDIOM_HOOK_BRIEF: "off",
    ...overrides,
  };
}
async function hook(
  root: string,
  entry: "post-tool-use" | "stop",
  input: unknown,
  env?: NodeJS.ProcessEnv,
) {
  // fixture() writes flow manifests; reminder tests keep the turn-end check off.
  env ??= await hookEnv({ IDIOM_NO_TURN_END: "1" });
  const start = performance.now();
  const result = await new Promise<{ stdout: string; stderr: string }>(
    (accept, reject) => {
      const child = execFile(
        process.execPath,
        [join(import.meta.dirname, `../plugins/claude/hooks/${entry}.mjs`)],
        { cwd: root, env: budgetEnv(env) },
        (error, stdout, stderr) =>
          error ? reject(error) : accept({ stdout, stderr }),
      );
      child.stdin?.end(
        typeof input === "string"
          ? input
          : JSON.stringify({
              cwd: root,
              session_id: "one",
              ...(input as object),
            }),
      );
    },
  );
  expect(result.stderr).toBe("");
  return {
    elapsed: performance.now() - start,
    output: result.stdout.trim() ? JSON.parse(result.stdout) : undefined,
  };
}
const stop = (root: string, session_id = "one", extra = {}) =>
  hook(root, "stop", { session_id, ...extra });
const edit = (
  root: string,
  tool_name = "Edit",
  file_path = "src/components/Card.tsx",
) => hook(root, "post-tool-use", { tool_name, tool_input: { file_path } });

test.each([
  "Card.tsx",
  "src/components/Card.tsx",
  "packages/web/pages/index.ts",
  "components/Icon.js",
  "pages/home.js",
  "src/app/page.ts",
  "app/users/[id]/layout.ts",
  "styles/main.scss",
  "src/templates/page.hbs",
  "view.html",
  "src/View.vue",
  "view.svelte",
  "view.astro",
  "page.mdx",
  "view.handlebars",
  "view.ejs",
  "view.liquid",
  "view.pug",
  "src\\components\\Card.tsx",
])("defaults match %s", (path) => expect(matchesUI(path)).toBe(true));

test("globs are segment-aware, escape literal route brackets and replace defaults", () => {
  expect(matchesUI("Card.tsx", ["**/*.tsx"])).toBe(true);
  expect(matchesUI("pages/[id]/page.ts", ["pages/[id]/p?ge.ts"])).toBe(true);
  expect(matchesUI("pages/id/page.ts", ["pages/[id]/*.ts"])).toBe(false);
  expect(matchesUI("app/(private)/page.ts", ["app/(private)/*.ts"])).toBe(true);
  expect(matchesUI("a/b/c.css", ["a/*.css"])).toBe(false);
  expect(matchesUI("src/server.ts")).toBe(false);
  expect(matchesUI("node_modules/x/Card.tsx")).toBe(false);
  expect(matchesUI(".idiom/reports/page.html")).toBe(false);
  expect(matchesUI("dist/page.html")).toBe(false);
  expect(matchesUI("Card.tsx", [])).toBe(false);
  expect(matchesUI("view.custom", ["**/*.custom"])).toBe(true);
  expect(matchesUI("Card.tsx", ["**/*.custom"])).toBe(false);
  for (const glob of [
    "",
    " ",
    "../*.tsx",
    "/abs/*.tsx",
    "C:\\abs\\*.tsx",
    "**/*.{jsx,tsx}",
    "!foo",
    "@(foo)",
  ])
    expect(validGlob(glob)).toBe(false);
  expect(DEFAULT_UI_GLOBS).toContain("**/app/**/layout.ts");
});

test("strict project config and lightweight parser agree on agent configuration", async () => {
  const root = await fixture();
  const original = JSON.parse(
    await readFile(join(root, ".idiom/project.json"), "utf8"),
  );
  for (const agent of [
    {},
    { hooks: false },
    { uiGlobs: [] },
    { uiGlobs: ["**/views/*.custom"] },
  ]) {
    expect(projectSchema.safeParse({ ...original, agent }).success).toBe(true);
  }
  for (const agent of [
    null,
    { hooks: "no" },
    { extra: true },
    { uiGlobs: ["../*.tsx"] },
    { uiGlobs: ["**/*.{tsx,jsx}"] },
  ]) {
    expect(projectSchema.safeParse({ ...original, agent }).success).toBe(false);
    await configure(root, agent);
    expect((await edit(root)).output).toBeUndefined();
  }
});

test.each(["Edit", "Write", "MultiEdit"])(
  "%s emits provider context suggesting changed checks for configured flows",
  async (tool) => {
    const root = await fixture();
    await writeFile(
      join(root, ".idiom/flows/checkout.json"),
      JSON.stringify({ id: "checkout" }),
    );
    await writeFile(
      join(root, ".idiom/flows/account.json"),
      JSON.stringify({ id: "account" }),
    );
    const result = (await edit(root, tool)).output;
    expect(result.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(result.hookSpecificOutput.additionalContext).toContain(
      "src/components/Card.tsx",
    );
    expect(result.hookSpecificOutput.additionalContext).toContain("checkout");
    expect(result.hookSpecificOutput.additionalContext).toContain("account");
    expect(result.hookSpecificOutput.additionalContext).toContain(
      "idiom check --changed",
    );
    expect((await state(root)).pending[0].path).toBe("src/components/Card.tsx");
  },
);

test("flow lists are explicitly bounded and missing flows direct configuration", async () => {
  const root = await fixture();
  for (const file of (
    await exec("git", ["ls-files", ".idiom/flows"], { cwd: root })
  ).stdout
    .trim()
    .split("\n"))
    if (file) await rm(join(root, file));
  expect(
    (await edit(root)).output.hookSpecificOutput.additionalContext,
  ).toContain("idiom_flows or idiom init");
  for (let index = 0; index < 12; index++)
    await writeFile(
      join(root, `.idiom/flows/flow-${index}.json`),
      JSON.stringify({ id: `flow-${index}` }),
    );
  const message = (await edit(root)).output.hookSpecificOutput
    .additionalContext;
  expect(message).toContain("and remaining configured flows");
  expect(message.length).toBeLessThan(1300);
});

test("non-UI, unrelated tools, malformed input, uninitialized and opt-out are silent and don't write state", async () => {
  const root = await fixture();
  expect((await edit(root, "Bash")).output).toBeUndefined();
  expect((await edit(root, "Edit", "src/server.ts")).output).toBeUndefined();
  expect((await hook(root, "stop", "bad json")).output).toBeUndefined();
  expect(
    (await stop(root, "one", { stop_hook_active: "invalid" })).output,
  ).toBeUndefined();
  expect((await hook(root, "post-tool-use", "null")).output).toBeUndefined();
  const configPath = join(root, ".idiom/project.json");
  const originalConfig = await readFile(configPath, "utf8");
  await writeFile(configPath, "{}");
  expect((await edit(root)).output).toBeUndefined();
  expect((await stop(root)).output).toBeUndefined();
  await writeFile(configPath, originalConfig);
  await configure(root, { hooks: false });
  expect((await edit(root)).output).toBeUndefined();
  expect((await stop(root)).output).toBeUndefined();
  await expect(state(root)).rejects.toThrow();
  const empty = await temporary();
  expect((await edit(empty)).output).toBeUndefined();
  expect((await stop(empty)).output).toBeUndefined();
});

test("custom and empty globs replace defaults in actual hooks", async () => {
  const root = await fixture();
  await configure(root, { uiGlobs: ["**/*.custom"] });
  expect((await edit(root)).output).toBeUndefined();
  await writeFile(join(root, "view.custom"), "custom");
  expect((await edit(root, "Write", "view.custom")).output).toBeDefined();
  await configure(root, { uiGlobs: [] });
  expect((await edit(root)).output).toBeUndefined();
  expect((await stop(root)).output).toBeUndefined();
});

test("outside paths and escaping symlinks are rejected, including missing children", async () => {
  const root = await fixture();
  const outside = await temporary();
  await writeFile(join(outside, "Card.tsx"), "external");
  await symlink(outside, join(root, "escape"));
  const ctx = await context(root);
  const budget = createBudget(5000);
  try {
    for (const path of [
      join(outside, "Card.tsx"),
      "../Card.tsx",
      "escape/Card.tsx",
      "escape/New.tsx",
    ]) {
      expect(await normalizePath(ctx, path, budget)).toBeUndefined();
      expect((await edit(root, "Write", path)).output).toBeUndefined();
    }
    expect(await normalizePath(ctx, "src\\components\\Card.tsx", budget)).toBe(
      "src/components/Card.tsx",
    );
  } finally {
    budget.close();
  }
});

test("nested cwd and Git subprojects use project-relative evidence, including canonical path aliases", async () => {
  const root = await fixture();
  expect(
    (
      await hook(root, "post-tool-use", {
        cwd: join(root, "src/components"),
        tool_name: "Edit",
        tool_input: { file_path: "Card.tsx" },
      })
    ).output.hookSpecificOutput.additionalContext,
  ).toContain("src/components/Card.tsx");
  const project = join(root, "packages/web");
  await initProject({ project, yes: true });
  await writeFile(join(project, "Page.tsx"), "before");
  await commit(root, "subproject");
  expect((await stop(project)).output).toBeUndefined();
  await writeFile(join(project, "Page.tsx"), "after");
  expect((await stop(project)).output.decision).toBe("block");
  expect((await context(project)).root).toBe(project);
});

test("initial clean tree allows; tracked differences and untracked UI each block", async () => {
  const root = await fixture();
  expect((await stop(root)).output).toBeUndefined();
  await writeFile(join(root, "server.ts"), "backend");
  expect((await stop(root)).output).toBeUndefined();
  await writeFile(join(root, "src/components/Card.tsx"), "changed");
  expect((await stop(root)).output.decision).toBe("block");
  const other = await fixture();
  await writeFile(join(other, "new.tsx"), "new");
  expect((await stop(other)).output.decision).toBe("block");
});

test("single-block Stop persists across edits and commits, with independent sessions and successful-check epochs", async () => {
  const root = await fixture();
  await edit(root);
  expect(
    (await stop(root, "one", { stop_hook_active: true })).output,
  ).toBeUndefined();
  expect((await stop(root)).output).toMatchObject({
    decision: "block",
    reason: expect.stringContaining("explain why"),
  });
  expect((await state(root)).sessions.one.epoch).toBe("initial");
  expect((await stop(root)).output).toBeUndefined();
  await writeFile(join(root, "src/components/Card.tsx"), "more");
  await edit(root);
  await commit(root, "commit observed work");
  expect((await stop(root)).output).toBeUndefined();
  expect((await stop(root, "two")).output.decision).toBe("block");
  await checked(root);
  expect((await stop(root, "two")).output).toBeUndefined();
  await writeFile(join(root, "src/components/Card.tsx"), "new epoch");
  expect((await stop(root)).output.decision).toBe("block");
  expect((await stop(root)).output).toBeUndefined();
});

test("successful check on a dirty file invalidates on another edit, but staging, mtime and backend edits don't", async () => {
  const root = await fixture();
  const path = join(root, "src/components/Card.tsx");
  await writeFile(path, "dirty checked");
  await checked(root);
  const digest = (await evidence(root)).digest;
  await utimes(path, new Date(1000), new Date(1000));
  await git(root, "add", "src/components/Card.tsx");
  await writeFile(join(root, "server.ts"), "backend");
  expect((await evidence(root)).digest).toBe(digest);
  expect((await stop(root)).output).toBeUndefined();
  await writeFile(path, "dirty again");
  expect((await evidence(root)).digest).not.toBe(digest);
  expect((await stop(root)).output.decision).toBe("block");
});

test.each(["add", "delete", "rename"])(
  "%s invalidates the UI digest",
  async (operation) => {
    const root = await fixture();
    await checked(root);
    const old = (await evidence(root)).digest;
    if (operation === "add") await writeFile(join(root, "New.tsx"), "new");
    if (operation === "delete") await rm(join(root, "src/components/Card.tsx"));
    if (operation === "rename")
      await rename(
        join(root, "src/components/Card.tsx"),
        join(root, "src/components/New.tsx"),
      );
    expect((await evidence(root)).digest).not.toBe(old);
    expect((await stop(root)).output.decision).toBe("block");
  },
);

test("a first-check rename from a UI extension to a backend filename still owes a check", async () => {
  const root = await fixture();
  await git(root, "mv", "src/components/Card.tsx", "src/server.ts");
  expect((await stop(root)).output.decision).toBe("block");
});

test("corrupt evidence is never a successful check and ignore updates preserve existing lines", async () => {
  const root = await fixture();
  await writeFile(
    join(root, ".idiom/.gitignore"),
    "# custom\nreports/\nextra/",
  );
  await git(root, "rm", "-q", "--cached", "-f", ".idiom/.gitignore");
  await checked(root);
  await writeFile(join(root, ".idiom/agent-hooks/state.json"), "{broken");
  await writeFile(join(root, "src/components/Card.tsx"), "new");
  expect((await stop(root)).output.decision).toBe("block");
  await edit(root);
  expect(await readFile(join(root, ".idiom/.gitignore"), "utf8")).toBe(
    "# custom\nreports/\nextra/\n/agent-hooks/\n",
  );
  expect(
    await git(
      root,
      "check-ignore",
      ".idiom/agent-hooks/state.json",
      ".idiom/agent-hooks/lock",
      ".idiom/agent-hooks/foo.tmp",
    ),
  ).toContain("state.json");
});

test("a check leaves a tracked .idiom/.gitignore and a tracked state file alone, with one hint", async () => {
  const root = await fixture();
  const ignore = join(root, ".idiom/.gitignore");
  const statePath = join(root, ".idiom/agent-hooks/state.json");
  const record = async () => {
    const hints: string[] = [];
    const budget = createBudget(5000);
    try {
      const wrote = await mutateState(
        await context(root),
        budget,
        () => true,
        undefined,
        { leaveTracked: true, onHint: (line) => hints.push(line) },
      );
      return { wrote, hints };
    } finally {
      budget.close();
    }
  };
  await writeFile(ignore, "reports/\n");
  await commit(root, "no agent-hooks line");
  expect(await record()).toEqual({
    wrote: true,
    hints: [expect.stringContaining("does not ignore /agent-hooks/")],
  });
  expect(await readFile(ignore, "utf8")).toBe("reports/\n");

  // Ignored by another file: nothing to say.
  await writeFile(join(root, ".gitignore"), ".idiom/agent-hooks/\n");
  expect(await record()).toEqual({ wrote: true, hints: [] });

  await git(root, "add", "-f", statePath);
  await commit(root, "tracked state");
  const before = await readFile(statePath, "utf8");
  expect(await record()).toEqual({
    wrote: false,
    hints: [expect.stringContaining("git rm --cached")],
  });
  expect(await readFile(statePath, "utf8")).toBe(before);
});

test("Git-ignored observed files remain in subsequent successful-check fingerprints", async () => {
  const root = await fixture();
  await writeFile(join(root, ".gitignore"), "ignored.tsx\n");
  await writeFile(join(root, "ignored.tsx"), "before");
  await edit(root, "Write", "ignored.tsx");
  await checked(root);
  expect((await stop(root)).output).toBeUndefined();
  await writeFile(join(root, "ignored.tsx"), "after");
  expect((await stop(root)).output.decision).toBe("block");
});

test("non-Git trees need observed edits before their first check", async () => {
  const root = await fixture(false);
  expect((await stop(root)).output).toBeUndefined();
  await edit(root);
  expect((await stop(root)).output.decision).toBe("block");
  await checked(root);
  expect((await stop(root, "two")).output).toBeUndefined();
  await writeFile(join(root, "src/components/Card.tsx"), "changed");
  expect((await stop(root, "two")).output.decision).toBe("block");
});

test("linked worktrees have independent evidence and cannot borrow configuration across their boundary", async () => {
  const root = await fixture();
  const container = await temporary();
  const linked = join(container, "linked");
  await git(root, "worktree", "add", "--detach", linked);
  await checked(root);
  expect((await context(root)).identity).not.toBe(
    (await context(linked)).identity,
  );
  await writeFile(join(linked, "src/components/Card.tsx"), "linked change");
  expect((await stop(linked)).output.decision).toBe("block");
  expect((await stop(root)).output).toBeUndefined();
  // Place another linked tree inside an initialized parent to prove the boundary.
  const nested = join(root, "nested");
  await git(root, "worktree", "add", "--detach", nested);
  await rm(join(nested, ".idiom"), { recursive: true });
  expect((await edit(nested)).output).toBeUndefined();
});

test("state mutations fail open under contention or persistence failure, without a block or lost acknowledgment", async () => {
  const root = await fixture();
  await edit(root);
  await writeFile(join(root, ".idiom/agent-hooks/lock"), "held");
  expect((await stop(root)).output).toBeUndefined();
  expect(await readFile(join(root, ".idiom/agent-hooks/lock"), "utf8")).toBe(
    "held",
  );
  expect((await state(root)).sessions.one).toBeUndefined();
  await rm(join(root, ".idiom/agent-hooks/lock"));
  expect((await stop(root)).output.decision).toBe("block");
  const broken = await fixture();
  await writeFile(join(broken, ".idiom/agent-hooks"), "not a directory");
  await writeFile(join(broken, "src/components/Card.tsx"), "changed");
  expect((await stop(broken)).output).toBeUndefined();
});

test("aged orphan locks recover edit recording, single-block Stop and successful-check publication", async () => {
  const root = await fixture();
  const ctx = await context(root);
  const lockPath = join(ctx.directory, "lock");
  await mkdir(ctx.directory);
  const orphan = async () => {
    await writeFile(lockPath, "");
    const age = new Date(Date.now() - 10000);
    await utimes(lockPath, age, age);
  };
  await orphan();
  expect(
    (await edit(root)).output.hookSpecificOutput.additionalContext,
  ).toContain("Card.tsx");
  expect((await state(root)).pending[0].path).toBe("src/components/Card.tsx");
  await expect(readFile(lockPath)).rejects.toThrow();
  await orphan();
  expect((await stop(root)).output.decision).toBe("block");
  expect((await state(root)).sessions.one.epoch).toBe("initial");
  expect((await stop(root)).output).toBeUndefined();
  await orphan();
  await checked(root);
  expect((await state(root)).check.digest).toBe((await evidence(root)).digest);
  expect((await stop(root, "after-recovery")).output).toBeUndefined();
  await expect(readFile(lockPath)).rejects.toThrow();
});

test("a hook killed while holding its mutation lock cannot disable later Stop reminders", async () => {
  const root = await fixture();
  await writeFile(join(root, "src/components/Card.tsx"), "unchecked");
  const runtime = pathToFileURL(
    join(import.meta.dirname, "../plugins/claude/hooks/lib.mjs"),
  ).href;
  await expect(
    exec(process.execPath, [
      "--input-type=module",
      "-e",
      `
    import {createBudget, resolveContext, mutateState} from ${JSON.stringify(runtime)};
    const budget = createBudget();
    const context = await resolveContext(process.argv[1], budget);
    await mutateState(context, budget, () => { process.kill(process.pid, 'SIGKILL'); return true; });
  `,
      root,
    ]),
  ).rejects.toMatchObject({ signal: "SIGKILL" });
  const lockPath = join(root, ".idiom/agent-hooks/lock");
  expect(await readFile(lockPath, "utf8")).toBe("");
  const age = new Date(Date.now() - 10000);
  await utimes(lockPath, age, age);
  expect((await stop(root)).output.decision).toBe("block");
  expect((await stop(root)).output).toBeUndefined();
  await expect(readFile(lockPath)).rejects.toThrow();
});

test("a displaced writer cannot publish or remove its successor's lock", async () => {
  const root = await fixture();
  const ctx = await context(root);
  const budget = createBudget(5000);
  const lockPath = join(ctx.directory, "lock");
  try {
    expect(
      await mutateState(ctx, budget, () => {
        renameSync(lockPath, join(ctx.directory, "old-lock"));
        writeFileSync(lockPath, "successor");
        return true;
      }),
    ).toBe(false);
    expect(await readFile(lockPath, "utf8")).toBe("successor");
    await expect(state(root)).rejects.toThrow();
  } finally {
    budget.close();
  }
});

test("concurrent checks preserve newer evidence and intervening edits; expired updates publish nothing and release locks", async () => {
  const root = await fixture();
  const ctx = await context(root);
  const budget = createBudget(5000);
  try {
    const tree = await snapshot(ctx, budget);
    await checked(root, 200);
    expect(
      await publishCheck(
        ctx,
        tree,
        tree,
        { startedAt: 100, flow: "studio" },
        budget,
      ),
    ).toBe(false);
    const prior = await state(root);
    await recordEdit(ctx, "src/components/Card.tsx", budget);
    expect(
      await publishCheck(
        ctx,
        tree,
        tree,
        { startedAt: 300, flow: "studio" },
        budget,
      ),
    ).toBe(false);
    expect((await state(root)).check).toEqual(prior.check);
    const expired = createBudget(0);
    expect(await mutateState(ctx, expired, () => true)).toBe(false);
    expired.close();
    const interrupted = createBudget(5000);
    expect(
      await mutateState(ctx, interrupted, () => {
        interrupted.close();
        return true;
      }),
    ).toBe(false);
    await expect(readFile(join(ctx.directory, "lock"))).rejects.toThrow();
    // A leftover partial temporary file cannot replace the last atomic state.
    await writeFile(join(ctx.directory, "interrupted.tmp"), "{broken");
    expect((await readState(ctx, budget)).check).toEqual(prior.check);
    expect(await initialChanges(ctx, tree, budget)).toBe(false);
  } finally {
    budget.close();
  }
});

test("bounded pending/session metadata stays readable and retains the newest acknowledgment", async () => {
  const root = await fixture(false);
  const ctx = await context(root);
  const budget = createBudget(5000);
  try {
    for (let i = 0; i < 66; i++) await recordEdit(ctx, `Page-${i}.tsx`, budget);
    expect((await readState(ctx, budget)).pending).toHaveLength(64);
    expect((await readState(ctx, budget)).overflow).toBe(true);
    await checked(root);
    expect((await readState(ctx, budget)).pending).toHaveLength(0);
    expect((await readState(ctx, budget)).overflow).toBe(false);
    expect((await stop(root)).output).toBeUndefined();
    expect(
      await mutateState(ctx, budget, (state) => {
        state.sessions = Object.fromEntries(
          Array.from({ length: 65 }, (_, i) => [
            `session-${i}`,
            { at: Date.now(), epoch: "initial" },
          ]),
        );
        return true;
      }),
    ).toBe(true);
    const saved = await readState(ctx, budget);
    expect(Object.keys(saved.sessions)).toHaveLength(64);
    expect(saved.sessions["session-64"]).toBeDefined();
  } finally {
    budget.close();
  }
});

// Above this many runnable processes per core the host, not the hook, decides
// whether Node startup plus git fits the hook's 140ms deadline (2026-11-07:
// load ~20 on 11 cores failed all three tries). At or below it the 200ms
// target from docs/mcp.md and the Stop block are asserted strictly.
const HOOK_TIMING_LOAD_PER_CORE = 1.5;

test("whole Node edit and Stop invocations remain below 200ms on a modest monorepo", async (context) => {
  const root = await fixture();
  await mkdir(join(root, "packages/backend"), { recursive: true });
  await Promise.all(
    Array.from({ length: 1500 }, (_, i) =>
      writeFile(join(root, `packages/backend/file-${i}.ts`), "backend"),
    ),
  );
  await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      writeFile(join(root, `src/components/Card-${i}.tsx`), "ui"),
    ),
  );
  await commit(root, "monorepo");
  // The real 140ms budget: this test measures it.
  const env = await hookEnv({
    IDIOM_NO_TURN_END: "1",
    IDIOM_HOOK_BUDGET_MS: "",
  });
  const measure = async (round: number) => {
    const timings: number[] = [];
    const decisions: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      timings.push(
        (
          await hook(
            root,
            "post-tool-use",
            {
              tool_name: "Edit",
              tool_input: { file_path: "src/components/Card.tsx" },
            },
            env,
          )
        ).elapsed,
      );
      const result = await hook(
        root,
        "stop",
        { session_id: `timing-${round}-${i}` },
        env,
      );
      // An undefined output is the documented fail-open deadline expiry.
      decisions.push(result.output?.decision);
      timings.push(result.elapsed);
    }
    const wall = timings.map((value) => value.toFixed(1)).join(", ");
    console.log(`Node hook wall times (ms), round ${round}: ${wall}`);
    const missed = decisions.some((decision) => decision !== "block");
    const slow = Math.max(...timings) >= 200;
    return { timings, decisions, wall, missed, slow };
  };
  // A load spike shorter than the one-minute load average can starve one
  // round without moving the average past the threshold; one fresh round
  // separates that from a hook that is actually slow, which misses both.
  let measured = await measure(0);
  if (measured.missed || measured.slow) measured = await measure(1);
  const { timings, decisions, wall, missed, slow } = measured;
  if (missed || slow) {
    const cores = availableParallelism();
    const [oneMinute = 0] = loadavg();
    const perCore = oneMinute / cores;
    if (perCore > HOOK_TIMING_LOAD_PER_CORE) {
      const claims = [missed && "Stop deadline expired", slow && "over 200ms"]
        .filter(Boolean)
        .join(", ");
      const message = `hook timing skipped under host load ${perCore.toFixed(2)}/core (${cores} cores, threshold ${HOOK_TIMING_LOAD_PER_CORE}): wall times (ms) ${wall}; ${claims}`;
      console.warn(message);
      context.skip(message);
    }
  }
  for (const decision of decisions) expect(decision).toBe("block");
  expect(Math.max(...timings)).toBeLessThan(200);
});

test("the hook budget seam is off by default and bounded to positive numbers", () => {
  const saved = process.env.IDIOM_HOOK_BUDGET_MS;
  try {
    for (const value of [undefined, "", "0", "-5", "soon"]) {
      if (value === undefined) delete process.env.IDIOM_HOOK_BUDGET_MS;
      else process.env.IDIOM_HOOK_BUDGET_MS = value;
      expect(hookBudgetMs()).toBe(140);
    }
    process.env.IDIOM_HOOK_BUDGET_MS = "10000";
    expect(hookBudgetMs()).toBe(10_000);
    const budget = createBudget();
    try {
      expect(budget.remaining()).toBeGreaterThan(140);
    } finally {
      budget.close();
    }
  } finally {
    if (saved === undefined) delete process.env.IDIOM_HOOK_BUDGET_MS;
    else process.env.IDIOM_HOOK_BUDGET_MS = saved;
  }
});

test("slow Git is killed by the internal deadline without publishing evidence or stranding a lock", async () => {
  const root = await fixture();
  await writeFile(join(root, "src/components/Card.tsx"), "changed");
  const bin = await temporary();
  await writeFile(join(bin, "git"), "#!/bin/sh\nexec /bin/sleep 5\n");
  await chmod(join(bin, "git"), 0o755);
  const result = await hook(
    root,
    "stop",
    {},
    { ...process.env, PATH: bin, IDIOM_HOOK_BUDGET_MS: "" },
  );
  expect(result.output).toBeUndefined();
  // The fake Git sleeps 5s; the hook's 140ms budget plus Node startup and the
  // SIGKILL round trip sits near 200ms on a loaded machine, so bound well
  // below the sleep rather than at the budget's edge.
  expect(result.elapsed).toBeLessThan(1000);
  await expect(state(root)).rejects.toThrow();
  await expect(
    readFile(join(root, ".idiom/agent-hooks/lock")),
  ).rejects.toThrow();
});

// Write-time brief delivery: a stub `idiom` at <root>/node_modules/.bin logs
// its arguments and prints a canned brief, so these tests are deterministic.
const FLOOR_HEADING = "Every surface handles its states";
async function stubCli(root: string, body: string) {
  const bin = join(root, "node_modules/.bin");
  await mkdir(bin, { recursive: true });
  const log = join(root, "stub-args.log");
  await writeFile(join(root, "stub-brief.md"), body);
  await writeFile(
    join(bin, "idiom"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncat '${join(root, "stub-brief.md")}'\n`,
  );
  await chmod(join(bin, "idiom"), 0o755);
  return async () => (await readFile(log, "utf8").catch(() => "")).trim();
}
const cannedBrief = (scope: string, text = "STUB BRIEF TEXT") =>
  `# Design brief\n\nScope: ${scope}\n\n${text}\n`;
const briefOn = (overrides: NodeJS.ProcessEnv = {}) =>
  hookEnv({ IDIOM_HOOK_BRIEF: "", ...overrides });
const editWith = (
  root: string,
  env: NodeJS.ProcessEnv,
  file_path = "src/components/Card.tsx",
  session_id = "one",
) =>
  hook(
    root,
    "post-tool-use",
    { tool_name: "Edit", tool_input: { file_path }, session_id },
    env,
  );
const contextOf = (result: { output: unknown }) =>
  (result.output as { hookSpecificOutput: { additionalContext: string } })
    .hookSpecificOutput.additionalContext;
async function oneFlow(root: string) {
  await writeFile(
    join(root, ".idiom/flows/checkout.json"),
    JSON.stringify({ id: "checkout" }),
  );
}

test("the first UI edit per session and flow appends the brief; later edits emit only the reminder", async () => {
  const root = await fixture();
  await oneFlow(root);
  const args = await stubCli(root, cannedBrief("flow checkout"));
  const env = await briefOn();
  const first = contextOf(await editWith(root, env));
  expect(first).toContain("idiom check --changed");
  expect(first.indexOf("idiom check --changed")).toBeLessThan(
    first.indexOf("STUB BRIEF TEXT"),
  );
  expect(await args()).toMatch(/^context checkout --max-bytes=\d+$/);

  const second = await editWith(root, env);
  expect((await args()).split("\n")).toHaveLength(1);
  const twin = await fixture();
  await oneFlow(twin);
  const reminderOnly = await editWith(twin, await hookEnv());
  expect(JSON.stringify(second.output)).toBe(
    JSON.stringify(reminderOnly.output).replaceAll(twin, root),
  );
  expect(contextOf(second)).not.toContain("STUB BRIEF TEXT");
  expect(contextOf(second)).not.toContain(FLOOR_HEADING);

  expect(contextOf(await editWith(root, env, undefined, "two"))).toContain(
    "STUB BRIEF TEXT",
  );
  expect(
    (await editWith(root, env, "src/server.ts", "three")).output,
  ).toBeUndefined();
  expect((await args()).split("\n")).toHaveLength(2);
});

test("with several flows the brief is mapped from the file and sent once per flow", async () => {
  const root = await fixture();
  await oneFlow(root);
  await writeFile(
    join(root, ".idiom/flows/account.json"),
    JSON.stringify({ id: "account" }),
  );
  await writeFile(join(root, "src/components/Other.tsx"), "export {};");
  const args = await stubCli(root, cannedBrief("flow checkout"));
  const env = await briefOn();
  expect(contextOf(await editWith(root, env))).toContain("STUB BRIEF TEXT");
  expect(await args()).toMatch(
    /^context --file=src\/components\/Card\.tsx --max-bytes=\d+$/,
  );
  const other = contextOf(
    await editWith(root, env, "src/components/Other.tsx"),
  );
  expect(other).not.toContain("STUB BRIEF TEXT");
  expect(other).not.toContain(FLOOR_HEADING);
  expect((await args()).split("\n")).toHaveLength(2);
});

test("an oversized brief degrades to the floor and output stays within 8 KB", async () => {
  const root = await fixture();
  await oneFlow(root);
  await stubCli(root, cannedBrief("flow checkout", "x".repeat(20_000)));
  const result = await editWith(root, await briefOn());
  const text = contextOf(result);
  expect(Buffer.byteLength(JSON.stringify(result.output))).toBeLessThanOrEqual(
    8192,
  );
  expect(text).toContain("idiom check --changed");
  expect(text).toContain(FLOOR_HEADING);
  expect(text).not.toContain("xxxx");
});

test("with no Idiom project a UI edit gets the floor alone, once per session", async () => {
  const empty = await temporary();
  const env = await briefOn();
  const first = await editWith(empty, env, "Card.tsx");
  expect(contextOf(first)).toContain("# The Idiom design floor");
  expect(contextOf(first)).not.toContain("idiom check");
  // The fallback floor knows no state's kind, so it carries no kind lines.
  expect(contextOf(first)).not.toMatch(
    /### On (persuade|operate|read) surfaces/,
  );
  expect((await editWith(empty, env, "Card.tsx")).output).toBeUndefined();
  expect(
    (await editWith(empty, env, "server.ts", "two")).output,
  ).toBeUndefined();
});

test("a missing or hung CLI is silent: the reminder plus the floor, within budget", async () => {
  const root = await fixture();
  await oneFlow(root);
  const missing = await editWith(root, await briefOn({ PATH: "/nonexistent" }));
  expect(contextOf(missing)).toContain("idiom check --changed");
  expect(contextOf(missing)).toContain(FLOOR_HEADING);
  expect(missing.elapsed).toBeLessThan(4000);

  const hung = await fixture();
  await oneFlow(hung);
  const bin = join(hung, "node_modules/.bin");
  await mkdir(bin, { recursive: true });
  // Absolute path: PATH is empty, and a hang must really hang.
  await writeFile(join(bin, "idiom"), "#!/bin/sh\nexec /bin/sleep 30\n");
  await chmod(join(bin, "idiom"), 0o755);
  const env = await briefOn({ PATH: "/nonexistent" });
  const slow = await editWith(hung, env);
  expect(contextOf(slow)).toContain("idiom check --changed");
  expect(contextOf(slow)).toContain(FLOOR_HEADING);
  // It waited out the brief budget rather than failing fast.
  expect(slow.elapsed).toBeGreaterThanOrEqual(2000);
  expect(slow.elapsed).toBeLessThan(4000);
  // The floor arrived once; the next edit carries the reminder alone.
  const again = contextOf(await editWith(hung, env));
  expect(again).toContain("idiom check --changed");
  expect(again).not.toContain(FLOOR_HEADING);
});

test("a CLI that answers after the budget still leaves the floor", async () => {
  const root = await fixture();
  await oneFlow(root);
  const bin = join(root, "node_modules/.bin");
  await mkdir(bin, { recursive: true });
  const brief = join(root, "stub-brief.md");
  await writeFile(brief, cannedBrief("flow checkout"));
  await writeFile(
    join(bin, "idiom"),
    `#!/bin/sh\n/bin/sleep 3\n/bin/cat '${brief}'\n`,
  );
  await chmod(join(bin, "idiom"), 0o755);
  const late = await editWith(root, await briefOn({ PATH: "/nonexistent" }));
  const text = contextOf(late);
  expect(text).toContain(FLOOR_HEADING);
  expect(text).not.toContain("STUB BRIEF TEXT");
  expect(late.elapsed).toBeLessThan(4000);
});

// The project hook `idiom init` writes runs this, with no plugin root.
async function projectHook(
  cwd: string,
  input: string | object,
  env: NodeJS.ProcessEnv,
  args = ["hook", "post-tool-use"],
) {
  const result = await new Promise<{ stdout: string; stderr: string }>(
    (accept, reject) => {
      const child = execFile(
        process.execPath,
        [join(import.meta.dirname, "../build/cli.js"), ...args],
        { cwd, env: budgetEnv(env) },
        (error, stdout, stderr) =>
          error ? reject(error) : accept({ stdout, stderr }),
      );
      child.stdin?.end(
        typeof input === "string" ? input : JSON.stringify({ cwd, ...input }),
      );
    },
  );
  expect(result.stderr).toBe("");
  return {
    output: result.stdout.trim() ? JSON.parse(result.stdout) : undefined,
  };
}
const write = (file_path: string, session_id: string, tool_use_id: string) => ({
  tool_name: "Write",
  tool_input: { file_path },
  session_id,
  tool_use_id,
});
async function noPluginEnv(overrides: NodeJS.ProcessEnv = {}) {
  return hookEnv({
    CLAUDE_PLUGIN_ROOT: "",
    CLAUDE_CONFIG_DIR: await temporary(),
    IDIOM_NO_TURN_END: "1",
    ...overrides,
  });
}

test("idiom hook post-tool-use delivers what the plugin hook does, without the plugin", async () => {
  const root = await fixture();
  await oneFlow(root);
  const env = await noPluginEnv();
  const file = "src/components/Card.tsx";
  const plugin = await hook(root, "post-tool-use", write(file, "p", "a"), env);
  const cli = await projectHook(root, write(file, "c", "a"), env);
  expect(contextOf(cli)).toContain("idiom check --changed");
  expect(cli.output).toEqual(plugin.output);
  // No project: the floor alone, once per session.
  const empty = await temporary();
  const floorEnv = await noPluginEnv({ IDIOM_HOOK_BRIEF: "" });
  expect(
    contextOf(await projectHook(empty, write("Card.tsx", "f", "1"), floorEnv)),
  ).toContain("# The Idiom design floor");
  expect(
    (await projectHook(empty, write("Card.tsx", "f", "2"), floorEnv)).output,
  ).toBeUndefined();
});

test("the plugin and project hooks deliver once per edit, and the floor once per session", async () => {
  const root = await fixture();
  await oneFlow(root);
  const env = await noPluginEnv();
  const file = "src/components/Card.tsx";
  const same = await Promise.all([
    hook(root, "post-tool-use", write(file, "s", "edit-1"), env),
    projectHook(root, write(file, "s", "edit-1"), env),
  ]);
  expect(same.filter((result) => result.output !== undefined)).toHaveLength(1);
  const empty = await temporary();
  const floorEnv = await noPluginEnv({ IDIOM_HOOK_BRIEF: "" });
  const separate = await Promise.all([
    hook(empty, "post-tool-use", write("Card.tsx", "t", "e1"), floorEnv),
    projectHook(empty, write("Card.tsx", "t", "e2"), floorEnv),
  ]);
  expect(
    separate.filter((result) =>
      JSON.stringify(result.output ?? "").includes("# The Idiom design floor"),
    ),
  ).toHaveLength(1);
});

test("the project hook stands down for an enabled plugin and is silent on anything else", async () => {
  const root = await fixture();
  const file = "src/components/Card.tsx";
  const config = await temporary();
  await mkdir(join(config, "plugins"));
  await writeFile(
    join(config, "plugins/installed_plugins.json"),
    JSON.stringify({ plugins: { "idiom@idiom": [{ scope: "user" }] } }),
  );
  const env = await noPluginEnv({ CLAUDE_CONFIG_DIR: config });
  expect(
    (await projectHook(root, write(file, "d", "1"), env)).output,
  ).toBeUndefined();
  await writeFile(
    join(config, "settings.json"),
    JSON.stringify({ enabledPlugins: { "idiom@idiom": false } }),
  );
  expect(
    (await projectHook(root, write(file, "d", "2"), env)).output,
  ).toBeDefined();
  const quiet = await noPluginEnv();
  for (const [input, args] of [
    [write("src/server.ts", "q", "1"), undefined],
    ["not json", undefined],
    [write(file, "q", "2"), ["hook", "nope"]],
  ] as const)
    expect(
      (await projectHook(root, input, quiet, args ? [...args] : undefined))
        .output,
    ).toBeUndefined();
});

test("against the real CLI the project's design law precedes the floor, within 8 KB", async () => {
  // No flow manifests: the hook asks for the project-wide brief.
  const root = await fixture();
  await writeFile(
    join(root, "DESIGN.md"),
    "# Design\n\nPrimary buttons are always teal-ink on paper.\n",
  );
  const bin = join(root, "node_modules/.bin");
  await mkdir(bin, { recursive: true });
  // A warm compile cache: this test is about order and size, and a cold
  // start of the whole CLI under the full suite's load can outrun the
  // hook's brief budget on its own.
  const cache = await temporary();
  await writeFile(
    join(bin, "idiom"),
    `#!/bin/sh\nNODE_COMPILE_CACHE='${cache}' exec '${process.execPath}' '${join(import.meta.dirname, "../build/cli.js")}' "$@"\n`,
  );
  await chmod(join(bin, "idiom"), 0o755);
  await exec(join(bin, "idiom"), ["--version"], { cwd: root });
  // This test is about the brief's order and size, not its budget.
  const result = await editWith(
    root,
    await briefOn({ IDIOM_HOOK_BRIEF_BUDGET_MS: "30000" }),
  );
  const text = contextOf(result);
  expect(text).toContain("Primary buttons are always teal-ink on paper.");
  expect(text.indexOf("teal-ink")).toBeLessThan(
    text.indexOf("## Idiom design floor"),
  );
  // The whole brief arrives: generic craft no longer pushes project law out.
  expect(text).not.toContain("omitted to stay within");
  expect(Buffer.byteLength(JSON.stringify(result.output))).toBeLessThanOrEqual(
    8192,
  );
});

// Turn-end: the real Stop hook with a stubbed CLI (IDIOM_BIN). No test here
// reaches the plugin's npx launch path.
const stubs = join(import.meta.dirname, "fixtures/turn-end");
async function turnEndFixture() {
  const root = await fixture();
  await writeFile(
    join(root, ".idiom/flows/site.json"),
    JSON.stringify({ id: "site" }),
  );
  await commit(root, "flow");
  await writeFile(join(root, "src/components/Card.tsx"), "changed");
  const log = join(await temporary(), "argv.log");
  return { root, log };
}
const turnEndEnv = (
  log: string,
  stub: unknown,
  bin = "stub.mjs",
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.IDIOM_NO_TURN_END;
  delete env.CLAUDE_PLUGIN_ROOT;
  return {
    ...env,
    IDIOM_BIN: join(stubs, bin),
    // Once-per-session markers stay with this fixture, so reruns start fresh.
    TMPDIR: dirname(log),
    TURN_END_LOG: log,
    TURN_END_STUB: typeof stub === "string" ? stub : JSON.stringify(stub),
    ...extra,
  };
};
const logged = async (log: string) =>
  (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);
const turnEndStop = (root: string, env: NodeJS.ProcessEnv, extra = {}) =>
  hook(root, "stop", { session_id: "one", ...extra }, env);

test("turn-end: a blocking result passes through as exactly a block decision", async () => {
  const { root, log } = await turnEndFixture();
  const reason = "idiom: FAIL 1 of 2 states\nRound 1 of 3.";
  const { output } = await turnEndStop(
    root,
    turnEndEnv(log, { status: "fail", block: true, line: "x", reason }),
  );
  expect(output).toEqual({ decision: "block", reason });
  expect((await logged(log)).map((line) => JSON.parse(line))).toEqual([
    ["turn-end", "--session", "one", "--json"],
  ]);
});

test("turn-end: non-blocking lines reach the user as a system message; idle prints nothing", async () => {
  const { root, log } = await turnEndFixture();
  const line = "idiom: SKIPPED: no app answering at x; UI changes not checked";
  expect(
    (
      await turnEndStop(
        root,
        turnEndEnv(log, { status: "skipped", block: false, line }),
      )
    ).output,
  ).toEqual({ systemMessage: line });
  expect(
    (
      await turnEndStop(
        root,
        turnEndEnv(log, { status: "idle", block: false, line: "" }),
      )
    ).output,
  ).toBeUndefined();
});

test("turn-end: continuation Stops run due automated checks; settled and malformed Stops stay silent", async () => {
  const { root, log } = await turnEndFixture();
  const env = turnEndEnv(log, {
    status: "fail",
    block: true,
    line: "x",
    reason: "r",
  });
  for (const active of [false, true, true]) {
    await writeFile(
      join(root, "src/components/Card.tsx"),
      `edit-${active}-${(await logged(log)).length}`,
    );
    expect(
      (await turnEndStop(root, env, { stop_hook_active: active })).output,
    ).toEqual({ decision: "block", reason: "r" });
  }
  expect(await logged(log)).toHaveLength(3);
  expect(
    (await turnEndStop(root, env, { stop_hook_active: "bad" })).output,
  ).toBeUndefined();
  await checked(root);
  expect(
    (await turnEndStop(root, env, { stop_hook_active: true })).output,
  ).toBeUndefined();
  expect(await logged(log)).toHaveLength(3);
});

test("turn-end: opt-outs, no flows, a failing or garbled CLI and a reminder result fall back to the reminder", async () => {
  const reminder = expect.stringContaining("explain why");
  const block = { status: "fail", block: true, line: "x", reason: "r" };
  const cases: Array<
    [string, (root: string) => Promise<unknown>, NodeJS.ProcessEnv | undefined]
  > = [
    ["env", async () => {}, { IDIOM_NO_TURN_END: "1" }],
    [
      "config",
      async (root) => {
        const path = join(root, ".idiom/project.json");
        const project = JSON.parse(await readFile(path, "utf8"));
        project.checks = { turnEnd: { enabled: false } };
        await writeFile(path, JSON.stringify(project));
      },
      undefined,
    ],
    ["no flows", (root) => rm(join(root, ".idiom/flows/site.json")), undefined],
  ];
  for (const [name, prepare, extra] of cases) {
    const { root, log } = await turnEndFixture();
    await prepare(root);
    const { output } = await turnEndStop(
      root,
      turnEndEnv(log, block, "stub.mjs", extra),
    );
    expect(output).toMatchObject({ decision: "block", reason: reminder });
    // A loop switched off in config asks the CLI once whether this change
    // switched it; a block from that launch is never passed through.
    expect((await logged(log)).length).toBe(name === "config" ? 1 : 0);
    expect(
      (
        await turnEndStop(root, turnEndEnv(log, block, "stub.mjs", extra), {
          stop_hook_active: true,
        })
      ).output,
    ).toBeUndefined();
  }
  for (const [bin, stub] of [
    ["missing.mjs", block],
    ["fail.mjs", block],
    ["stub.mjs", "not json"],
    ["stub.mjs", { status: "reminder", block: false, line: "" }],
  ] as const) {
    const { root, log } = await turnEndFixture();
    const record = {
      rounds: 2,
      open: 1,
      digest: "before-failure",
      settled: false,
    };
    const budget = createBudget(5000);
    try {
      await recordTurnEnd(await context(root), "one", () => record, budget);
      const saved = await state(root);
      saved.sessions.one.epoch = "previous-check";
      await writeFile(
        join(root, ".idiom/agent-hooks/state.json"),
        JSON.stringify(saved),
      );
    } finally {
      budget.close();
    }
    const { output } = await turnEndStop(root, turnEndEnv(log, stub, bin));
    expect((await state(root)).sessions.one.turnEnd).toEqual(record);
    expect(
      (
        await turnEndStop(root, turnEndEnv(log, stub, bin), {
          stop_hook_active: true,
        })
      ).output,
    ).toBeUndefined();
    expect((await state(root)).sessions.one.turnEnd).toEqual(record);
    expect(
      (
        await turnEndStop(root, turnEndEnv(log, block), {
          stop_hook_active: true,
        })
      ).output,
    ).toEqual({ decision: "block", reason: "r" });
    expect((await state(root)).sessions.one.turnEnd.rounds).toBe(2);
    expect(output).toMatchObject({ decision: "block", reason: reminder });
  }
});

test("turn-end: a loop switched off in this change is stated once per session per config", async () => {
  const line =
    "idiom: turn-end check is off; config loosened: checks.turnEnd.enabled true → false (turn-end unjudged)";
  const result = {
    status: "reminder",
    block: false,
    line,
    loosened: [{ path: "checks.turnEnd.enabled" }],
  };
  for (const off of [
    (project: Record<string, Record<string, unknown>>) => {
      project.checks = { turnEnd: { enabled: false } };
    },
    (project: Record<string, Record<string, unknown>>) => {
      project.agent = { hooks: false };
    },
  ]) {
    const { root, log } = await turnEndFixture();
    const path = join(root, ".idiom/project.json");
    const project = JSON.parse(await readFile(path, "utf8"));
    off(project);
    await writeFile(path, JSON.stringify(project));
    const env = turnEndEnv(log, result);
    expect((await turnEndStop(root, env)).output).toEqual({
      systemMessage: line,
    });
    expect(await logged(log)).toHaveLength(1);
    // Same session, same config: no second launch.
    await turnEndStop(root, env);
    expect(await logged(log)).toHaveLength(1);
  }
  // Switched off with nothing loosened: what it does today.
  const { root, log } = await turnEndFixture();
  const path = join(root, ".idiom/project.json");
  const project = JSON.parse(await readFile(path, "utf8"));
  project.agent = { hooks: false };
  await writeFile(path, JSON.stringify(project));
  expect(
    (
      await turnEndStop(
        root,
        turnEndEnv(log, { status: "idle", block: false, line: "" }),
      )
    ).output,
  ).toBeUndefined();
});

test("turn-end: a CLI that outlives the hook deadline is killed by PID and reported, never a block", {
  timeout: 20_000,
}, async () => {
  // The second child ignores SIGTERM: the hook must SIGKILL it before it exits.
  for (const extra of [{}, { TURN_END_IGNORE_TERM: "1" }]) {
    const { root, log } = await turnEndFixture();
    const { output } = await turnEndStop(
      root,
      turnEndEnv(log, "", "hang.mjs", {
        IDIOM_TURN_END_HOOK_TIMEOUT_MS: "300",
        ...extra,
      }),
    );
    expect(output).toEqual({
      systemMessage: "idiom: SKIPPED: timeout after 0s; UI changes not checked",
    });
    const [pid] = await logged(log);
    expect(pid).toBeDefined();
    await new Promise((done) => setTimeout(done, 200));
    expect(() => process.kill(Number(pid), 0)).toThrow();
  }
});

test("turn-end: a failing complete check keeps session rounds; a passing one starts a new epoch", async () => {
  const root = await fixture();
  const ctx = await context(root);
  const budget = createBudget(5000);
  try {
    const record = { rounds: 2, open: 1, digest: "d", settled: false };
    expect(await recordTurnEnd(ctx, "one", () => record, budget)).toBe(true);
    const tree = await evidence(root);
    const publish = async (open?: number) => {
      const state = await readState(ctx, budget);
      return publishCheck(
        ctx,
        tree,
        tree,
        {
          startedAt: Date.now(),
          editId: state.editId,
          flow: "site",
          ...(open === undefined ? {} : { open }),
        },
        budget,
      );
    };
    expect(await publish(1)).toBe(true);
    expect((await state(root)).check.open).toBe(1);
    expect((await state(root)).sessions.one.turnEnd).toEqual(record);
    expect(await publish(0)).toBe(true);
    expect((await state(root)).sessions).toEqual({});
    await recordTurnEnd(ctx, "one", () => record, budget);
    expect(await publish()).toBe(true);
    expect((await state(root)).sessions).toEqual({});
  } finally {
    budget.close();
  }
});

test("turn-end: due only for unchecked or open work, never for a settled tree", () => {
  const base = {
    version: 1,
    identity: "i",
    pending: [],
    sessions: {},
  };
  const check = {
    startedAt: 1,
    flow: "f",
    digest: "d",
    completedAt: 2,
    id: "c",
  };
  expect(turnEndDue(base, "d", false, "one")).toBe(false);
  expect(turnEndDue(base, "d", true, "one")).toBe(true);
  expect(turnEndDue({ ...base, check }, "d", true, "one")).toBe(false);
  expect(turnEndDue({ ...base, check }, "e", false, "one")).toBe(true);
  expect(
    turnEndDue({ ...base, check: { ...check, open: 1 } }, "d", false, "one"),
  ).toBe(true);
  const settled = {
    ...base,
    check: { ...check, open: 1 },
    sessions: {
      one: {
        epoch: "c",
        at: 1,
        turnEnd: { rounds: 3, open: 1, digest: "d", settled: true },
      },
    },
  };
  expect(turnEndDue(settled, "d", false, "one")).toBe(false);
  expect(turnEndDue(settled, "e", false, "one")).toBe(true);
  expect(turnEndDue(settled, "d", false, "two")).toBe(true);
  const open = {
    ...base,
    check,
    sessions: {
      one: {
        epoch: "c",
        at: 1,
        turnEnd: { rounds: 1, open: 2, digest: "d", settled: false },
      },
    },
  };
  expect(turnEndDue(open, "d", false, "one")).toBe(true);
});

test("turn-end: strict project config and the lightweight parser agree on checks.turnEnd", async () => {
  const root = await fixture();
  const original = JSON.parse(
    await readFile(join(root, ".idiom/project.json"), "utf8"),
  );
  for (const turnEnd of [{}, { enabled: true }, { enabled: false }]) {
    const project = { ...original, checks: { turnEnd } };
    expect(projectSchema.safeParse(project).success).toBe(true);
    await writeFile(join(root, ".idiom/project.json"), JSON.stringify(project));
    expect((await context(root)).turnEnd.enabled).toBe(
      turnEnd.enabled !== false,
    );
  }
});

test("turn-end: with no project, Stop spawns nothing unless a dev server answers", async () => {
  const root = await temporary();
  await git(root, "init", "-q", "-b", "main");
  await writeFile(join(root, "page.tsx"), "x");
  const log = join(await temporary(), "argv.log");
  const block = { status: "fail", block: true, line: "x", reason: "r" };
  // A clean tree is never due, whatever is listening.
  const clean = await temporary();
  await git(clean, "init", "-q", "-b", "main");
  expect((await turnEndStop(clean, turnEndEnv(log, block))).output).toBe(
    undefined,
  );
  expect(await logged(log)).toEqual([]);
  // Opted out: silent and never spawned.
  expect(
    (
      await turnEndStop(
        root,
        turnEndEnv(log, block, "stub.mjs", { IDIOM_NO_TURN_END: "1" }),
      )
    ).output,
  ).toBeUndefined();
  expect(await logged(log)).toEqual([]);
  // A project file of any kind (here hooks off) keeps the bare path silent.
  await mkdir(join(root, ".idiom"), { recursive: true });
  await writeFile(
    join(root, ".idiom/project.json"),
    JSON.stringify({ version: 1, agent: { hooks: false } }),
  );
  expect((await turnEndStop(root, turnEndEnv(log, block))).output).toBe(
    undefined,
  );
  expect(await logged(log)).toEqual([]);
});

/** A local server on a free port answering after `delayMs`; closed after the test. */
async function slowServer(delayMs: number) {
  const server: Server = createServer((_request, response) => {
    setTimeout(() => response.end("ok"), delayMs);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  servers.push(server);
  return `http://127.0.0.1:${address.port}`;
}
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise((done) => server.close(done))),
  );
});
/** A free port with nothing listening on it. */
async function closedOrigin() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  await new Promise((done) => server.close(done));
  if (!address || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

test("turn-end origin: suppliedOrigin takes only a bare http(s) origin", () => {
  expect(
    suppliedOrigin({ IDIOM_TURN_END_ORIGIN: "http://localhost:4123" }),
  ).toBe("http://localhost:4123");
  expect(suppliedOrigin({ IDIOM_TURN_END_ORIGIN: "https://a.test" })).toBe(
    "https://a.test",
  );
  for (const value of [
    undefined,
    "",
    "localhost:4123",
    "http://localhost:4123/",
    "http://localhost:4123/app",
    "ftp://localhost:21",
  ])
    expect(suppliedOrigin({ IDIOM_TURN_END_ORIGIN: value })).toBeUndefined();
});

test("turn-end origin: waitForOrigin awaits a late listener and gives up at its deadline", async () => {
  expect(await waitForOrigin(await slowServer(0), 1000)).toBe(true);
  // Refused at first, then accepted.
  const late = createServer((_request, response) => response.end("ok"));
  servers.push(late);
  const origin = await closedOrigin();
  const port = Number(new URL(origin).port);
  setTimeout(() => late.listen(port, "127.0.0.1"), 250);
  expect(await waitForOrigin(origin, 3000)).toBe(true);
  const started = performance.now();
  expect(await waitForOrigin(await closedOrigin(), 300)).toBe(false);
  expect(performance.now() - started).toBeLessThan(1500);
});

test("turn-end origin: with no project, a supplied origin reaches the CLI, even one that answers late", async () => {
  const root = await temporary();
  await git(root, "init", "-q", "-b", "main");
  await writeFile(join(root, "page.tsx"), "x");
  const log = join(await temporary(), "origin.log");
  const idle = { status: "idle", block: false, line: "" };
  // Answers at once.
  const quick = await slowServer(0);
  await turnEndStop(
    root,
    turnEndEnv(log, idle, "origin.mjs", { IDIOM_TURN_END_ORIGIN: quick }),
    { session_id: "quick" },
  );
  // Answers after ~400ms, past the 140ms pre-filter.
  const slow = await slowServer(400);
  await turnEndStop(
    root,
    turnEndEnv(log, idle, "origin.mjs", { IDIOM_TURN_END_ORIGIN: slow }),
    { session_id: "slow" },
  );
  expect((await logged(log)).map((line) => JSON.parse(line))).toEqual([
    quick,
    slow,
  ]);
});

test("turn-end origin: an unanswered or malformed origin falls back to the common dev ports", async () => {
  const root = await temporary();
  await git(root, "init", "-q", "-b", "main");
  await writeFile(join(root, "page.tsx"), "x");
  const log = join(await temporary(), "origin.log");
  const idle = { status: "idle", block: false, line: "" };
  const values = [await closedOrigin(), "localhost:4123", "http://x.test/app"];
  for (const [index, value] of values.entries())
    await turnEndStop(
      root,
      turnEndEnv(log, idle, "origin.mjs", {
        IDIOM_TURN_END_ORIGIN: value,
        IDIOM_TURN_END_ORIGIN_WAIT_MS: "200",
      }),
      { session_id: `fallback-${index}` },
    );
  // This host may run an app on a common dev port; the hook then uses it.
  const probed = await probeDevServer(1000);
  const seen = (await logged(log)).map((line) => JSON.parse(line));
  if (probed) for (const origin of seen) expect(origin).toBe(probed);
  else expect(seen).toEqual([]);
});

test("against the real CLI a read flow's brief carries only the read kind lines, within 8 KB", async () => {
  const root = await fixture();
  await writeFile(
    join(root, ".idiom/flows/docs.json"),
    JSON.stringify({
      id: "docs",
      title: "Docs",
      intent: [],
      setup: [],
      surfaceKind: "read",
      states: [{ id: "start", description: "Start", url: "/", expect: {} }],
    }),
  );
  const bin = join(root, "node_modules/.bin");
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "idiom"),
    `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, "../build/cli.js")}' "$@"\n`,
  );
  await chmod(join(bin, "idiom"), 0o755);
  const result = await editWith(
    root,
    await briefOn({ IDIOM_HOOK_BRIEF_BUDGET_MS: "30000" }),
  );
  const text = contextOf(result);
  expect(text).toContain("## Idiom design floor");
  expect(text).toContain("### On read surfaces");
  expect(text).not.toContain("### On persuade surfaces");
  expect(text).not.toContain("### On operate surfaces");
  expect(Buffer.byteLength(JSON.stringify(result.output))).toBeLessThanOrEqual(
    8192,
  );
});
