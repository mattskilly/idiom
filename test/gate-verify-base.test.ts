import { expect, test } from "vitest";
import { collectChanges } from "../src/changed/git.js";
import { planGate } from "../src/gate/plan.js";
import { changedFixture } from "./changed-support.js";

const readHost = () => ({
  load: [0, 0, 0] as [number, number, number],
  coreCount: 11,
});

test("check --gate uses AB_VERIFY_BASE; an explicit --changed base still wins", async () => {
  const f = await changedFixture();
  try {
    const first = (await f.git("rev-parse", "HEAD")).trim();
    await f.write("README.md", "# docs only\n");
    const second = await f.commit("docs");
    const gate = (environment: NodeJS.ProcessEnv, base?: string) =>
      planGate({
        project: f.directory,
        ...(base ? { base } : {}),
        dependencies: { readHost, environment },
      });
    const since = async (result: ReturnType<typeof gate>) => {
      const plan = await result;
      if (!plan.skipped) throw new Error("expected a docs-only skip");
      return plan.base;
    };
    // Unset: today's merge base (HEAD on the default branch).
    expect(await since(gate({}))).toBe(second.slice(0, 12));
    expect(await since(gate({ AB_VERIFY_BASE: first }))).toBe(
      first.slice(0, 12),
    );
    expect(await since(gate({ AB_VERIFY_BASE: first }, second))).toBe(
      second.slice(0, 12),
    );
    // Unresolvable: falls back to the merge base instead of failing.
    expect(await since(gate({ AB_VERIFY_BASE: "not-a-commit" }))).toBe(
      second.slice(0, 12),
    );
    expect(await since(gate({ AB_VERIFY_BASE: "  " }))).toBe(
      second.slice(0, 12),
    );
  } finally {
    await f.cleanup();
  }
});

test("an implicit base carries its reason and falls back leniently", async () => {
  const f = await changedFixture();
  try {
    const first = (await f.git("rev-parse", "HEAD")).trim();
    await f.commit("second");
    const source = {
      reason: "Autobuild verify base (AB_VERIFY_BASE)",
      lenient: true,
    };
    const named = await collectChanges(f.directory, first, undefined, source);
    expect(named.resolvedBase).toBe(first);
    expect(named.baseReason).toBe(source.reason);
    expect(named.fallbackReason).toBeUndefined();
    const fallback = await collectChanges(
      f.directory,
      "missing-ref",
      undefined,
      source,
    );
    expect(fallback.baseReason).toBe("merge base with refs/heads/main");
    expect(fallback.fallbackReason).toBe(
      'Autobuild verify base (AB_VERIFY_BASE) "missing-ref" is not a commit here; using the merge base with refs/heads/main',
    );
    await expect(collectChanges(f.directory, "missing-ref")).rejects.toThrow(
      /invalid --changed base/,
    );
  } finally {
    await f.cleanup();
  }
});
