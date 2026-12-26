import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initProject } from "../src/commands/init.js";
import { readDecisionLog } from "../src/decisions/log.js";
import { readNamedDecisionLog } from "../src/decisions/named.js";
import { RunFailure } from "../src/errors.js";
import {
  loadReviewCatalog,
  newestOpenFindings,
} from "../src/review/catalog.js";
import {
  compareFindingNames,
  FindingNameConflict,
  FindingNamingSession,
  findingNameDivergenceWarning,
  findingNameRegistrySchema,
  findingNameStaleReportWarning,
  findingNamesOverlayPath,
  findingNameWarnings,
  loadFindingNames,
  persistFindingNames,
  preflightFindingNameRegistry,
} from "../src/review/names.js";
import { findingSchema } from "../src/schemas/finding.js";
import { commit, git } from "./baseline-support.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function project(label = "idiom-finding-names-"): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), label));
  directories.push(directory);
  await initProject({ project: directory, yes: true });
  return directory;
}

async function writeRegistry(
  directory: string,
  entries: Array<{ name: string; fingerprints: string[]; legacyIds: string[] }>,
): Promise<void> {
  const next =
    Math.max(0, ...entries.map(({ name }) => Number(name.slice(8)))) + 1;
  await writeFile(
    join(directory, ".idiom", "finding-names.json"),
    `${JSON.stringify({ version: 1, next, entries })}\n`,
  );
}

async function writeReport(
  directory: string,
  runId: string,
  findings: unknown[],
): Promise<void> {
  const run = join(directory, ".idiom", "reports", runId);
  await mkdir(run, { recursive: true });
  await writeFile(join(run, "findings.json"), JSON.stringify(findings));
}

function finding(id: string, fingerprint: string) {
  return findingSchema.parse({
    id,
    fingerprint,
    createdAt: "2026-08-20T13:43:38.374Z",
    commit: "legacy-commit",
    flow: "booking",
    state: "ready",
    viewport: "mobile",
    layer: "deterministic",
    category: "target-size",
    severity: "major",
    confidence: 1,
    rule: "idiom:target-size",
    evidence: { screenshots: [] },
    explanation: "The action is too small.",
    acceptance: ["The action is at least 44px."],
    verification: { kind: "deterministic-check", check: "target-size" },
    status: "open",
  });
}

describe("finding-name registry", () => {
  test("rejects sequence, name, alias, and identity corruption", () => {
    expect(
      findingNameRegistrySchema.safeParse({
        version: 1,
        next: 2,
        entries: [
          {
            name: "finding-2",
            fingerprints: ["print-a"],
            legacyIds: [],
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      findingNameRegistrySchema.safeParse({
        version: 1,
        next: 3,
        entries: [
          {
            name: "finding-1",
            fingerprints: ["shared"],
            legacyIds: [],
          },
          {
            name: "finding-2",
            fingerprints: ["shared"],
            legacyIds: ["finding-1"],
          },
        ],
      }).success,
    ).toBe(false);
  });

  test("bootstraps all 19 legacy rows as 16 stable lineages", async () => {
    const directory = await project();
    const fixture = await readFile(
      join(import.meta.dirname, "fixtures", "finding-names", "decisions.jsonl"),
      "utf8",
    );
    await writeFile(join(directory, ".idiom", "decisions.jsonl"), fixture);

    const decisions = await readDecisionLog(directory);
    expect(decisions).toHaveLength(19);
    expect(new Set(decisions.map((decision) => decision.findingId)).size).toBe(
      16,
    );
    const reportDirectory = join(
      directory,
      ".idiom",
      "reports",
      "legacy-review",
    );
    await mkdir(reportDirectory, { recursive: true });
    await writeFile(
      join(reportDirectory, "findings.json"),
      `${JSON.stringify(
        Array.from({ length: 16 }, (_, index) =>
          finding(
            `IDM-2026-08-20T13-43-38-374Z-${String(index + 1).padStart(4, "0")}`,
            `fingerprint-${String(index + 1).padStart(2, "0")}`,
          ),
        ),
      )}\n`,
    );
    const state = await loadFindingNames({ projectDirectory: directory });
    expect(state.registry.entries).toHaveLength(16);
    expect(state.registry.next).toBe(17);
    expect(state.registry.entries.map((entry) => entry.name)).toEqual(
      Array.from({ length: 16 }, (_, index) => `finding-${index + 1}`),
    );
    expect(
      new FindingNamingSession(state).name(
        finding("draft-new", "unrelated-new-fingerprint"),
        [],
        { preserveIdAsAlias: false },
      ).id,
    ).toBe("finding-17");
    const catalog = await loadReviewCatalog({ project: directory });
    expect(newestOpenFindings(catalog, decisions)).toEqual([]);
    await persistFindingNames(state);
    const bytes = await readFile(state.path, "utf8");

    await rm(join(directory, ".idiom", "reports"), {
      recursive: true,
      force: true,
    });
    const reloaded = await loadFindingNames({ projectDirectory: directory });
    expect(reloaded.changed).toBe(false);
    await persistFindingNames(reloaded);
    expect(await readFile(state.path, "utf8")).toBe(bytes);
  });

  test("recovers canonical claims before allocating remaining legacy identities", async () => {
    const directory = await project();
    const rows = [
      {
        at: "2026-08-20T10:00:00.000Z",
        commit: "one",
        findingId: "IDM-legacy-first",
        fingerprint: "legacy-first",
        decision: "accept",
        scope: "instance",
        actor: "human",
      },
      {
        at: "2026-08-20T10:01:00.000Z",
        commit: "three",
        findingId: "finding-3",
        fingerprint: "claimed-three",
        decision: "accept",
        scope: "instance",
        actor: "human",
      },
      {
        at: "2026-08-20T10:02:00.000Z",
        commit: "nine",
        findingId: "finding-9",
        fingerprint: "claimed-nine",
        decision: "reject",
        scope: "rule",
        actor: "human",
      },
    ];
    await writeFile(
      join(directory, ".idiom", "decisions.jsonl"),
      `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    );
    await rm(join(directory, ".idiom", "finding-names.json"));

    const state = await loadFindingNames({ projectDirectory: directory });
    expect(state.registry.entries.map(({ name }) => name)).toEqual([
      "finding-3",
      "finding-9",
      "finding-10",
    ]);
    expect(state.registry.next).toBe(11);
    expect(
      state.registry.entries.find(({ name }) => name === "finding-10")
        ?.legacyIds,
    ).toEqual(["IDM-legacy-first"]);
  });

  test("unions compatible primary memory and lets this checkout win divergent allocations", async () => {
    const local = await project("idiom-finding-names-local-");
    const primary = await project("idiom-finding-names-primary-");
    await writeFile(
      join(primary, ".idiom", "finding-names.json"),
      `${JSON.stringify({
        version: 1,
        next: 2,
        entries: [
          {
            name: "finding-1",
            fingerprints: ["primary-print"],
            legacyIds: ["IDM-primary"],
          },
        ],
      })}\n`,
    );
    const merged = await loadFindingNames({
      projectDirectory: local,
      gitTopology: async () => primary,
    });
    expect(merged.registry.entries[0]).toMatchObject({
      name: "finding-1",
      legacyIds: ["IDM-primary"],
    });

    await writeFile(
      join(local, ".idiom", "finding-names.json"),
      `${JSON.stringify({
        version: 1,
        next: 2,
        entries: [
          {
            name: "finding-1",
            fingerprints: ["unrelated-print"],
            legacyIds: ["IDM-local"],
          },
        ],
      })}\n`,
    );
    const diverged = await loadFindingNames({
      projectDirectory: local,
      gitTopology: async () => primary,
    });
    expect(diverged.registry.entries).toEqual([
      {
        name: "finding-1",
        fingerprints: ["unrelated-print"],
        legacyIds: ["IDM-local"],
      },
    ]);
    const primaryRegistry = join(primary, ".idiom", "finding-names.json");
    expect(diverged.divergence).toEqual({ path: primaryRegistry, skipped: 1 });
    const warning = findingNameDivergenceWarning(diverged);
    expect(warning).toContain("skipped 1 conflicting entry from");
    expect(warning).toContain(primaryRegistry);
    expect(warning).toContain("--isolated-registry");
    expect(warning?.split("\n")).toHaveLength(1);
  });

  test("keeps this checkout's name when the primary names the identity differently", async () => {
    const local = await project("idiom-finding-names-local-");
    const primary = await project("idiom-finding-names-primary-");
    await writeRegistry(primary, [
      { name: "finding-1", fingerprints: ["shared-print"], legacyIds: [] },
      { name: "finding-2", fingerprints: ["primary-only"], legacyIds: [] },
    ]);
    await writeRegistry(local, [
      { name: "finding-3", fingerprints: ["shared-print"], legacyIds: [] },
    ]);
    const state = await loadFindingNames({
      projectDirectory: local,
      gitTopology: async () => primary,
    });
    expect(state.registry.entries.map(({ name }) => name)).toEqual([
      "finding-2",
      "finding-3",
    ]);
    expect(
      state.registry.entries.find(({ name }) => name === "finding-3")
        ?.fingerprints,
    ).toEqual(["shared-print"]);
    expect(state.divergence?.skipped).toBe(1);
  });

  test("divergent allocations resolve stably and never cross-merge inherited evidence", async () => {
    const local = await project("idiom-finding-names-local-");
    const primary = await project("idiom-finding-names-primary-");
    await writeRegistry(primary, [
      { name: "finding-1", fingerprints: ["primary-print"], legacyIds: [] },
      { name: "finding-2", fingerprints: ["primary-two"], legacyIds: [] },
      { name: "finding-5", fingerprints: ["compatible"], legacyIds: [] },
    ]);
    await writeReport(primary, "run-primary", [
      finding("finding-1", "primary-print"),
      finding("finding-2", "primary-two"),
    ]);
    await writeRegistry(local, [
      { name: "finding-1", fingerprints: ["local-print"], legacyIds: [] },
      { name: "finding-2", fingerprints: ["local-two"], legacyIds: [] },
    ]);
    await writeReport(local, "run-local", [
      finding("finding-1", "local-print"),
      finding("finding-2", "local-two"),
    ]);
    const first = await loadFindingNames({
      projectDirectory: local,
      gitTopology: async () => primary,
    });
    expect(first.registry.entries).toEqual([
      { name: "finding-1", fingerprints: ["local-print"], legacyIds: [] },
      { name: "finding-2", fingerprints: ["local-two"], legacyIds: [] },
      { name: "finding-5", fingerprints: ["compatible"], legacyIds: [] },
    ]);
    expect(first.registry.next).toBe(6);
    // Two registry entries and the two primary report records naming them.
    expect(first.divergence?.skipped).toBe(4);
    const warning = findingNameDivergenceWarning(first);
    expect(warning).toContain("skipped 4 conflicting entries");

    await persistFindingNames(first);
    const second = await loadFindingNames({
      projectDirectory: local,
      gitTopology: async () => primary,
    });
    expect(second.registry).toEqual(first.registry);
    expect(second.changed).toBe(false);
    expect(findingNameDivergenceWarning(second)).toBe(warning);
  });

  test("an inherited report cannot claim a local name for another fingerprint", async () => {
    const local = await project("idiom-finding-names-local-");
    const primary = await project("idiom-finding-names-primary-");
    await writeRegistry(local, [
      { name: "finding-1", fingerprints: ["local-print"], legacyIds: [] },
    ]);
    await writeReport(primary, "run-primary", [
      finding("finding-1", "primary-print"),
    ]);
    const state = await loadFindingNames({
      projectDirectory: local,
      gitTopology: async () => primary,
    });
    expect(state.registry.entries).toEqual([
      { name: "finding-1", fingerprints: ["local-print"], legacyIds: [] },
    ]);
    expect(state.divergence).toEqual({
      path: join(primary, ".idiom"),
      skipped: 1,
    });
  });

  test("an isolated registry ignores the primary by option or by config", async () => {
    const local = await project("idiom-finding-names-local-");
    const primary = await project("idiom-finding-names-primary-");
    await writeRegistry(primary, [
      { name: "finding-1", fingerprints: ["primary-print"], legacyIds: [] },
      { name: "finding-7", fingerprints: ["other"], legacyIds: [] },
    ]);
    await writeRegistry(local, [
      { name: "finding-1", fingerprints: ["local-print"], legacyIds: [] },
    ]);
    const isolated = await loadFindingNames({
      projectDirectory: local,
      gitTopology: async () => primary,
      isolatedRegistry: true,
    });
    expect(isolated.registry.entries.map(({ name }) => name)).toEqual([
      "finding-1",
    ]);
    expect(isolated.registry.next).toBe(2);
    expect(isolated.divergence).toBeUndefined();

    const configPath = join(local, ".idiom", "project.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    await writeFile(
      configPath,
      JSON.stringify({ ...config, findingNames: { isolatedRegistry: true } }),
    );
    const configured = await loadFindingNames({
      projectDirectory: local,
      gitTopology: async () => primary,
    });
    expect(configured.registry).toEqual(isolated.registry);
    expect(configured.divergence).toBeUndefined();
    const overridden = await loadFindingNames({
      projectDirectory: local,
      gitTopology: async () => primary,
      isolatedRegistry: false,
    });
    expect(overridden.divergence?.skipped).toBe(1);
  });

  test("a stale own run folder yields to the local registry with a warning", async () => {
    const local = await project("idiom-finding-names-local-");
    await writeRegistry(local, [
      { name: "finding-1", fingerprints: ["one"], legacyIds: [] },
      { name: "finding-2", fingerprints: ["two"], legacyIds: [] },
    ]);
    await writeReport(local, "run-local", [finding("finding-1", "two")]);

    const state = await loadFindingNames({ projectDirectory: local });
    expect(
      state.registry.entries.map(({ name, fingerprints }) => [
        name,
        fingerprints,
      ]),
    ).toEqual([
      ["finding-1", ["one"]],
      ["finding-2", ["two"]],
    ]);
    expect(state.changed).toBe(false);
    expect(state.staleReports).toEqual([
      expect.objectContaining({
        runDirectory: join(local, ".idiom", "reports", "run-local"),
        reason: expect.stringMatching(/conflicting finding/),
      }),
    ]);
    const warning = findingNameStaleReportWarning(state);
    expect(warning).toContain(".idiom/reports/run-local");
    expect(warning).toContain("1 stale run folder ");
    expect(warning).not.toContain("git checkout");
    expect(findingNameWarnings(state)).toBe(warning);
    expect(state.divergence).toBeUndefined();
    await expect(
      preflightFindingNameRegistry({ projectDirectory: local }),
    ).resolves.toBeUndefined();

    const catalog = await loadReviewCatalog({ project: local });
    expect(catalog.runs).toEqual([]);
  });

  test("the run under review stays strict against the local registry", async () => {
    const local = await project("idiom-finding-names-local-");
    await writeRegistry(local, [
      { name: "finding-1", fingerprints: ["one"], legacyIds: [] },
      { name: "finding-2", fingerprints: ["two"], legacyIds: [] },
    ]);
    await writeReport(local, "run-local", [finding("finding-1", "two")]);
    const run = join(local, ".idiom", "reports", "run-local");

    const refusal = await loadFindingNames({
      projectDirectory: local,
      currentRunDirectory: run,
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(FindingNameConflict);
    const conflict = refusal as FindingNameConflict;
    expect(conflict.file).toBe(run);
    expect(conflict.message).toMatch(/conflicting finding/);
    expect(conflict.message).toContain(join(run, "findings.json"));
    expect(conflict.fix).toContain(".idiom/reports/run-local");
    expect(conflict.fix).not.toContain("finding-names.json");
  });

  test("a stale run folder sits out whole, clean records included", async () => {
    const local = await project("idiom-finding-names-local-");
    await writeRegistry(local, [
      { name: "finding-1", fingerprints: ["one"], legacyIds: [] },
      { name: "finding-2", fingerprints: ["two"], legacyIds: [] },
    ]);
    await writeReport(local, "run-old", [
      finding("finding-7", "brand-new"),
      finding("finding-1", "two"),
    ]);

    const state = await loadFindingNames({ projectDirectory: local });
    expect(state.staleReports?.map(({ source }) => source)).toEqual([
      `${join(local, ".idiom", "reports", "run-old", "findings.json")}[1]`,
    ]);
    expect(
      state.registry.entries.some(({ fingerprints }) =>
        fingerprints.includes("brand-new"),
      ),
    ).toBe(false);
    expect(state.changed).toBe(false);
  });

  test("an own ticket's name outranks a stale run folder", async () => {
    const local = await project("idiom-finding-names-local-");
    await writeRegistry(local, [
      { name: "finding-1", fingerprints: ["one"], legacyIds: [] },
    ]);
    const done = join(local, ".autobuild", "tickets", "done");
    await mkdir(done, { recursive: true });
    await writeFile(
      join(done, "ticketed.md"),
      `\`\`\`idiom:finding\n${JSON.stringify(finding("finding-5", "ticketed"))}\n\`\`\`\n`,
    );
    await writeReport(local, "run-old", [finding("finding-6", "ticketed")]);

    const state = await loadFindingNames({ projectDirectory: local });
    expect(
      state.registry.entries.find(({ fingerprints }) =>
        fingerprints.includes("ticketed"),
      )?.name,
    ).toBe("finding-5");
    expect(state.staleReports?.map(({ runDirectory }) => runDirectory)).toEqual(
      [join(local, ".idiom", "reports", "run-old")],
    );
  });

  test("without a local registry, disagreeing run folders still refuse", async () => {
    const local = await project("idiom-finding-names-local-");
    await rm(join(local, ".idiom", "finding-names.json"), { force: true });
    await writeReport(local, "run-a", [finding("finding-1", "one")]);
    await writeReport(local, "run-b", [finding("finding-2", "one")]);

    await expect(loadFindingNames({ projectDirectory: local })).rejects.toThrow(
      /conflicting finding names/,
    );
    const refusal = await preflightFindingNameRegistry({
      projectDirectory: local,
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(RunFailure);
    const failure = refusal as RunFailure;
    expect(failure).toMatchObject({
      stage: "preflight",
      cause: "finding-name-registry",
    });
    expect(failure.headline).toMatch(
      /^finding-name registry refused: conflicting finding names/,
    );
    expect(failure.hint).toContain(".idiom/reports/run-b");
    expect(failure.hint).not.toContain("git checkout");
    expect(failure.paths).toEqual([join(local, ".idiom", "reports", "run-b")]);
  });

  test("a decisions line conflicting with the registry refuses and names the log", async () => {
    const local = await project("idiom-finding-names-local-");
    await writeRegistry(local, [
      { name: "finding-1", fingerprints: ["one"], legacyIds: [] },
    ]);
    await writeFile(
      join(local, ".idiom", "decisions.jsonl"),
      `${JSON.stringify({
        at: "2026-08-20T10:00:00.000Z",
        commit: "one",
        findingId: "finding-4",
        fingerprint: "one",
        decision: "accept",
        scope: "instance",
        actor: "human",
      })}\n`,
    );
    const refusal = await preflightFindingNameRegistry({
      projectDirectory: local,
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(RunFailure);
    const failure = refusal as RunFailure;
    expect(failure.paths).toEqual([join(local, ".idiom", "decisions.jsonl")]);
    expect(failure.hint).toContain(".idiom/decisions.jsonl");
  });

  test("preflight passes divergence and refuses a corrupt primary registry", async () => {
    const local = await project("idiom-finding-names-local-");
    const primary = await project("idiom-finding-names-primary-");
    await writeRegistry(primary, [
      { name: "finding-1", fingerprints: ["primary-print"], legacyIds: [] },
    ]);
    await writeRegistry(local, [
      { name: "finding-1", fingerprints: ["local-print"], legacyIds: [] },
    ]);
    await expect(
      preflightFindingNameRegistry({
        projectDirectory: local,
        gitTopology: async () => primary,
      }),
    ).resolves.toBeUndefined();

    await writeFile(
      join(primary, ".idiom", "finding-names.json"),
      '{"version":1,"entries":"nope"}',
    );
    const refusal = await preflightFindingNameRegistry({
      projectDirectory: local,
      gitTopology: async () => primary,
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(RunFailure);
    expect(refusal).toMatchObject({
      stage: "preflight",
      cause: "finding-name-registry",
    });
    expect((refusal as RunFailure).hint).toContain("--isolated-registry");
    await expect(
      preflightFindingNameRegistry({
        projectDirectory: local,
        gitTopology: async () => primary,
        isolatedRegistry: true,
      }),
    ).resolves.toBeUndefined();
  });

  test("names aliases once, persists atomically, and reuses them without reports", async () => {
    const directory = await project();
    const state = await loadFindingNames({ projectDirectory: directory });
    const session = new FindingNamingSession(state);
    const migrated = session.name(finding("IDM-old", "stable-print"));
    expect(migrated).toMatchObject({
      id: "finding-1",
      idAliases: ["IDM-old"],
    });
    expect(
      session.name(finding("draft-next", "stable-print"), [], {
        preserveIdAsAlias: false,
      }),
    ).toMatchObject({ id: "finding-1", idAliases: ["IDM-old"] });
    await persistFindingNames(state);
    const reloaded = await loadFindingNames({ projectDirectory: directory });
    expect(
      new FindingNamingSession(reloaded).name(
        finding("draft-replay", "stable-print"),
        [],
        { preserveIdAsAlias: false },
      ),
    ).toMatchObject({ id: "finding-1", idAliases: ["IDM-old"] });
  });

  test("runs kept from build worktrees name recurring findings and continue the numbers", async () => {
    const keptRun = async (
      directory: string,
      runId: string,
      records: unknown[],
    ) => {
      const run = join(directory, ".idiom", "reports", ".builds", runId, runId);
      await mkdir(run, { recursive: true });
      await writeFile(join(run, "findings.json"), JSON.stringify(records));
      return run;
    };
    const named = (state: Awaited<ReturnType<typeof loadFindingNames>>) => {
      const session = new FindingNamingSession(state);
      const draft = { preserveIdAsAlias: false };
      return [
        session.name(finding("draft-new", "new-print"), [], draft).id,
        session.name(finding("draft-again", "kept-print"), [], draft).id,
      ];
    };
    const primary = await project("idiom-finding-names-primary-");
    await writeRegistry(primary, [
      { name: "finding-4", fingerprints: ["local-print"], legacyIds: [] },
    ]);
    await keptRun(primary, "run-a", [finding("finding-41", "kept-print")]);
    const state = await loadFindingNames({ projectDirectory: primary });
    expect(named(state)).toEqual(["finding-42", "finding-41"]);
    expect(state.keptConflicts).toBeUndefined();
    expect(state.divergence).toBeUndefined();

    // From a linked worktree the primary's kept runs count, unless isolated.
    const worktree = await project("idiom-finding-names-worktree-");
    const linked = {
      projectDirectory: worktree,
      gitTopology: async () => primary,
    };
    expect(named(await loadFindingNames(linked))).toEqual([
      "finding-42",
      "finding-41",
    ]);
    expect(
      named(await loadFindingNames({ ...linked, isolatedRegistry: true })),
    ).not.toContain("finding-41");

    // Another build that minted a local name for a different finding is
    // tallied against its run, never a divergence or a refusal.
    const clashing = await keptRun(primary, "run-b", [
      finding("finding-4", "other-print"),
    ]);
    const conflicted = await loadFindingNames({ projectDirectory: primary });
    expect(conflicted.keptConflicts).toEqual([clashing]);
    expect(conflicted.divergence).toBeUndefined();
    await persistFindingNames(conflicted);
    expect(
      (await loadFindingNames({ projectDirectory: primary })).changed,
    ).toBe(false);

    // Opted in, each refusing record reports the name it has here instead:
    // a name taken by another finding, and a fingerprint named differently.
    const renamedAway = await keptRun(primary, "run-c", [
      finding("finding-50", "kept-print"),
    ]);
    const plain = await loadFindingNames({ projectDirectory: primary });
    expect(plain.keptConflicts?.sort()).toEqual([clashing, renamedAway]);
    expect(plain.keptRenames).toBeUndefined();
    const renaming = await loadFindingNames({
      projectDirectory: primary,
      renameKept: true,
    });
    expect(renaming.keptConflicts).toBeUndefined();
    expect(renaming.keptRenames).toEqual([
      {
        runDirectory: clashing,
        from: "finding-4",
        to: "finding-42",
        fingerprint: "other-print",
      },
      {
        runDirectory: renamedAway,
        from: "finding-50",
        to: "finding-41",
        fingerprint: "kept-print",
      },
    ]);
  });

  test("sorts canonical names numerically before degraded identities", () => {
    expect(
      ["fingerprint-z", "finding-10", "finding-2", "fingerprint-a"].sort(
        compareFindingNames,
      ),
    ).toEqual(["finding-2", "finding-10", "fingerprint-a", "fingerprint-z"]);
  });
});

describe("malformed tracker tickets during name bootstrap", () => {
  async function writeTicket(
    root: string,
    state: string,
    name: string,
    body: string,
  ): Promise<string> {
    const path = join(root, state, name);
    await mkdir(join(root, state), { recursive: true });
    await writeFile(path, body);
    return path;
  }
  const block = (value: unknown) =>
    `\`\`\`idiom:finding\n${JSON.stringify(value)}\n\`\`\`\n`;

  test("a malformed own ticket is reported while valid tickets still name lineages", async () => {
    const directory = await project();
    const tickets = join(directory, ".autobuild", "tickets");
    await writeTicket(
      tickets,
      "done",
      "valid.md",
      block(finding("IDM-valid-0001", "valid-print")),
    );
    const broken = await writeTicket(tickets, "done", "broken.md", block({}));

    const state = await loadFindingNames({ projectDirectory: directory });

    expect(state.malformedTickets).toEqual([
      {
        path: broken,
        error: expect.stringContaining(
          `cannot parse tracker ticket ${broken}: invalid idiom:finding`,
        ),
      },
    ]);
    expect(state.registry.entries).toEqual([
      {
        name: "finding-1",
        fingerprints: ["valid-print"],
        legacyIds: ["IDM-valid-0001"],
      },
    ]);
    await expect(
      preflightFindingNameRegistry({ projectDirectory: directory }),
    ).resolves.toBeUndefined();
  });

  test("a duplicate embedded identity in one own ticket is reported, not thrown", async () => {
    const directory = await project();
    const tickets = join(directory, ".autobuild", "tickets");
    const record = finding("IDM-dup-0001", "dup-print");
    const path = await writeTicket(
      tickets,
      "triage",
      "dup.md",
      block(record) + block({ ...record, explanation: "Different." }),
    );

    const state = await loadFindingNames({ projectDirectory: directory });

    expect(state.malformedTickets.map((ticket) => ticket.path)).toEqual([path]);
    expect(state.malformedTickets[0]?.error).toMatch(/incompatible|ambiguous/);
  });

  test("a name minted for a lineage a malformed ticket mentions is provisional", async () => {
    const directory = await project();
    await writeReport(directory, "2026-08-20T13-43-38-374Z", [
      finding("IDM-run-0001", "mentioned-print"),
      finding("IDM-run-0002", "unmentioned-print"),
    ]);
    await writeTicket(
      join(directory, ".autobuild", "tickets"),
      "done",
      "broken.md",
      block({ id: "IDM-run-0001", fingerprint: "mentioned-print", x: 1 }),
    );

    const state = await loadFindingNames({ projectDirectory: directory });
    expect(state.registry.entries.map((entry) => entry.name)).toEqual([
      "finding-1",
      "finding-2",
    ]);
    expect(state.provisional).toEqual(["finding-1"]);
    await persistFindingNames(state);

    const written = JSON.parse(await readFile(state.path, "utf8")) as {
      next: number;
      entries: Array<{ name: string; fingerprints: string[] }>;
    };
    expect(written.next).toBe(3);
    expect(written.entries).toEqual([
      expect.objectContaining({
        name: "finding-2",
        fingerprints: ["unmentioned-print"],
      }),
    ]);
    // Still resolvable in memory for this run.
    expect(state.registry.entries).toHaveLength(2);
  });

  test("a malformed inherited ticket counts as divergence and is not reported as own", async () => {
    const directory = await project();
    const inherited = await mkdtemp(join(tmpdir(), "idiom-inherited-tracker-"));
    directories.push(inherited);
    await writeTicket(inherited, "done", "broken.md", block({}));

    const state = await loadFindingNames({
      projectDirectory: directory,
      additionalTrackerRoots: [inherited],
      isolatedRegistry: true,
    });

    expect(state.malformedTickets).toEqual([]);
    expect(state.divergence?.skipped).toBeGreaterThanOrEqual(1);
  });
});

test("a build ticket follows its kept run's rename: folded under the new name, then rewritten", async () => {
  const block = (id: string) =>
    `\`\`\`idiom:finding\n${JSON.stringify(finding(id, "x"))}\n\`\`\`\n`;
  const setup = async (registry: Parameters<typeof writeRegistry>[1]) => {
    const local = await project();
    await writeRegistry(local, registry);
    const triage = join(local, ".autobuild", "tickets", "triage");
    await mkdir(triage, { recursive: true });
    const ticket = join(triage, "build.md");
    await writeFile(ticket, `Fix finding-12.\n\n${block("finding-12")}`);
    return { local, ticket };
  };
  const keepRenamed = async (local: string) => {
    const container = join(local, ".idiom", "reports", ".builds", "run-k");
    await mkdir(join(container, "run-k"), { recursive: true });
    await writeFile(
      join(container, "run-k", "findings.json"),
      JSON.stringify([finding("finding-15", "x")]),
    );
    await writeFile(join(container, "run-k", "report.html"), "");
    await writeFile(
      join(container, "build.json"),
      JSON.stringify({
        version: 1,
        runId: "run-k",
        commit: "abc",
        worktree: local,
        keptAt: "2026-12-01T00:00:00.000Z",
        renames: [{ from: "finding-12", to: "finding-15", fingerprint: "x" }],
      }),
    );
  };

  // The primary gives finding-12 to another finding, finding-15 to this one.
  const primary = await setup([
    { name: "finding-12", fingerprints: ["y"], legacyIds: [] },
    { name: "finding-15", fingerprints: ["x"], legacyIds: [] },
  ]);
  await expect(
    loadFindingNames({ projectDirectory: primary.local }),
  ).rejects.toBeInstanceOf(FindingNameConflict);
  await keepRenamed(primary.local);
  const state = await loadFindingNames({ projectDirectory: primary.local });
  expect(state.ticketRenames).toEqual([
    {
      path: primary.ticket,
      from: "finding-12",
      to: "finding-15",
      fingerprint: "x",
    },
  ]);
  await persistFindingNames(state);
  expect(await readFile(primary.ticket, "utf8")).toBe(
    `Fix finding-15.\n\n${block("finding-15")}`,
  );
  expect(
    (await loadFindingNames({ projectDirectory: primary.local })).ticketRenames,
  ).toBeUndefined();

  // The ledger alone, with no kept run left, maps the ticket the same way.
  const pruned = await setup([
    { name: "finding-12", fingerprints: ["y"], legacyIds: [] },
    { name: "finding-15", fingerprints: ["x"], legacyIds: [] },
  ]);
  await writeLedger(pruned.local, [
    { from: "finding-12", to: "finding-15", fingerprint: "x" },
  ]);
  const ledgered = await loadFindingNames({ projectDirectory: pruned.local });
  expect(ledgered.ticketRenames).toEqual([
    {
      path: pruned.ticket,
      from: "finding-12",
      to: "finding-15",
      fingerprint: "x",
    },
  ]);
  await persistFindingNames(ledgered);
  expect(await readFile(pruned.ticket, "utf8")).toBe(
    `Fix finding-15.\n\n${block("finding-15")}`,
  );
  expect(
    (await loadFindingNames({ projectDirectory: pruned.local })).ticketRenames,
  ).toBeUndefined();

  // Where the old name is still this finding's, the ticket loads as written.
  const minted = await setup([
    { name: "finding-12", fingerprints: ["x"], legacyIds: [] },
  ]);
  await keepRenamed(minted.local);
  const own = await loadFindingNames({ projectDirectory: minted.local });
  expect(own.ticketRenames).toBeUndefined();
  await persistFindingNames(own);
  expect(await readFile(minted.ticket, "utf8")).toBe(
    `Fix finding-12.\n\n${block("finding-12")}`,
  );
});

describe("names a check mints while Git tracks the registry", () => {
  const registryPath = (directory: string) =>
    join(directory, ".idiom", "finding-names.json");
  const text = (path: string) => readFile(path, "utf8").catch(() => undefined);
  const track = async (directory: string) => {
    await git(directory, "init", "-q", "-b", "main");
    await commit(directory, "tracked");
  };
  // Not Git's answer: macOS temp paths resolve through a symlink, so the
  // checkout would read as a linked worktree of itself.
  const load = (projectDirectory: string, leaveTracked?: boolean) =>
    loadFindingNames({
      projectDirectory,
      leaveTracked,
      gitTopology: async () => undefined,
    });
  /** Names `fingerprint` and persists, as a check (or a command) does. */
  const mint = async (
    directory: string,
    fingerprint: string,
    leaveTracked?: boolean,
  ) => {
    const state = await load(directory, leaveTracked);
    const { id } = new FindingNamingSession(state).name(
      finding("draft", fingerprint),
    );
    await persistFindingNames(state);
    return id;
  };
  const one = { name: "finding-1", fingerprints: ["a"], legacyIds: [] };

  test("go to the overlay, keep their numbers, and reach the registry with the next command", async () => {
    const directory = await project();
    await writeRegistry(directory, [one]);
    await track(directory);
    const tracked = await text(registryPath(directory));
    const overlay = findingNamesOverlayPath(directory);

    expect(await mint(directory, "a", true)).toBe("finding-1");
    expect(await mint(directory, "b", true)).toBe("finding-2");
    expect(await mint(directory, "b", true)).toBe("finding-2");
    expect(await text(registryPath(directory))).toBe(tracked);
    expect(await text(overlay)).toContain("finding-2");

    // A decision reader without a loaded registry sees the overlay's names.
    await writeFile(
      join(directory, ".idiom", "decisions.jsonl"),
      `${JSON.stringify({
        at: "2026-12-01T10:00:00.000Z",
        commit: "c",
        findingId: "finding-7",
        fingerprint: "b",
        decision: "accept",
        scope: "instance",
        actor: "human",
      })}\n`,
    );
    expect(await readNamedDecisionLog(directory)).toMatchObject([
      { findingId: "finding-2" },
    ]);
    await rm(join(directory, ".idiom", "decisions.jsonl"));

    expect(await mint(directory, "b")).toBe("finding-2");
    expect(await text(registryPath(directory))).toContain("finding-2");
    expect(await text(overlay)).toBeUndefined();
  });

  test("an untracked registry is written as before", async () => {
    const directory = await project();
    await git(directory, "init", "-q", "-b", "main");
    await mint(directory, "a", true);
    expect(await text(registryPath(directory))).toContain("finding-1");
    expect(await text(findingNamesOverlayPath(directory))).toBeUndefined();
  });

  test("yield to a tracked name, and an unreadable overlay holds none", async () => {
    const directory = await project();
    await writeRegistry(directory, [one]);
    await track(directory);
    await mint(directory, "b", true);
    await writeRegistry(directory, [
      one,
      { name: "finding-2", fingerprints: ["c"], legacyIds: [] },
    ]);
    const state = await load(directory);
    expect(state.registry.entries.map((entry) => entry.name)).toEqual([
      "finding-1",
      "finding-2",
    ]);
    expect(findingNameWarnings(state)).toBeUndefined();
    await writeFile(findingNamesOverlayPath(directory), "{broken");
    expect(await mint(directory, "b", true)).toBe("finding-3");
  });

  test("rename only the tickets Git does not track", async () => {
    const directory = await project();
    await writeRegistry(directory, [
      { name: "finding-12", fingerprints: ["y"], legacyIds: [] },
      { name: "finding-15", fingerprints: ["x"], legacyIds: [] },
    ]);
    await writeLedger(directory, [
      { from: "finding-12", to: "finding-15", fingerprint: "x" },
    ]);
    const triage = join(directory, ".autobuild", "tickets", "triage");
    await mkdir(triage, { recursive: true });
    const ticket = `\`\`\`idiom:finding\n${JSON.stringify(finding("finding-12", "x"))}\n\`\`\`\n`;
    await writeFile(join(triage, "tracked.md"), ticket);
    await track(directory);
    await writeFile(join(triage, "untracked.md"), ticket);
    await persistFindingNames(await load(directory, true));
    expect(await text(join(triage, "tracked.md"))).toBe(ticket);
    expect(await text(join(triage, "untracked.md"))).toContain("finding-15");
  });
});

async function writeLedger(
  directory: string,
  records: Array<{ from: string; to: string; fingerprint: string }>,
): Promise<void> {
  await writeFile(
    join(directory, ".idiom", "finding-renames.jsonl"),
    records.map((record) => `${JSON.stringify(record)}\n`).join(""),
  );
}

describe("decisions under a build-local name the rename ledger maps", () => {
  const decide = (directory: string, findingId: string, fingerprint: string) =>
    writeFile(
      join(directory, ".idiom", "decisions.jsonl"),
      `${JSON.stringify({
        at: "2026-12-01T10:00:00.000Z",
        commit: "c",
        findingId,
        fingerprint,
        decision: "accept",
        scope: "instance",
        actor: "human",
      })}\n`,
    );
  const names = async (directory: string) =>
    Object.fromEntries(
      (await loadFindingNames({ projectDirectory: directory })).registry.entries
        .filter((entry) => entry.fingerprints.includes("x"))
        .map((entry) => [entry.name, entry.fingerprints]),
    );
  const renamed = [{ from: "finding-12", to: "finding-15", fingerprint: "x" }];

  test("fold under the new name, never by the old name another finding holds", async () => {
    const directory = await project();
    await writeRegistry(directory, [
      { name: "finding-12", fingerprints: ["y"], legacyIds: [] },
      { name: "finding-15", fingerprints: ["x"], legacyIds: [] },
    ]);
    await decide(directory, "finding-12", "x");
    await expect(
      loadFindingNames({ projectDirectory: directory }),
    ).rejects.toBeInstanceOf(FindingNameConflict);
    await writeLedger(directory, renamed);
    expect(await names(directory)).toEqual({ "finding-15": ["x"] });

    // No entry for the new name yet: it is claimed, and 12 stays y's.
    await writeRegistry(directory, [
      { name: "finding-12", fingerprints: ["y"], legacyIds: [] },
    ]);
    expect(await names(directory)).toEqual({ "finding-15": ["x"] });

    // The new name went to yet another finding: x gets a name of its own.
    await writeRegistry(directory, [
      { name: "finding-12", fingerprints: ["y"], legacyIds: [] },
      { name: "finding-15", fingerprints: ["z"], legacyIds: [] },
    ]);
    expect(await names(directory)).toEqual({ "finding-16": ["x"] });
  });

  test("the checkout that minted the old name keeps reading it as written", async () => {
    const directory = await project();
    await writeRegistry(directory, [
      { name: "finding-12", fingerprints: ["x"], legacyIds: [] },
    ]);
    await decide(directory, "finding-12", "x");
    await writeLedger(directory, renamed);
    expect(await names(directory)).toEqual({ "finding-12": ["x"] });
  });

  test("an isolated worktree still reads the primary's ledger", async () => {
    const primary = await project("idiom-finding-names-primary-");
    const worktree = await project("idiom-finding-names-worktree-");
    await writeRegistry(worktree, [
      { name: "finding-12", fingerprints: ["y"], legacyIds: [] },
      { name: "finding-15", fingerprints: ["x"], legacyIds: [] },
    ]);
    const triage = join(worktree, ".autobuild", "tickets", "triage");
    await mkdir(triage, { recursive: true });
    await writeFile(
      join(triage, "build.md"),
      `\`\`\`idiom:finding\n${JSON.stringify(finding("finding-12", "x"))}\n\`\`\`\n`,
    );
    const load = () =>
      loadFindingNames({
        projectDirectory: worktree,
        gitTopology: async () => primary,
        isolatedRegistry: true,
      });
    await expect(load()).rejects.toBeInstanceOf(FindingNameConflict);
    await writeLedger(primary, renamed);
    const state = await load();
    expect(state.registry.entries.map((entry) => entry.name)).toEqual([
      "finding-12",
      "finding-15",
    ]);
    // A linked worktree never rewrites its tickets.
    expect(state.ticketRenames).toBeUndefined();
  });
  test("a record that matches another finding by name alone refuses, naming both", async () => {
    const directory = await project();
    await writeRegistry(directory, [
      { name: "finding-12", fingerprints: ["y"], legacyIds: [] },
    ]);
    await decide(directory, "finding-12", "x");
    const refusal = await loadFindingNames({ projectDirectory: directory })
      .then(() => undefined)
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(FindingNameConflict);
    expect((refusal as Error).message).toMatch(
      /records finding-12 for fingerprint x, but finding-12 here is another finding \(fingerprint y\)/,
    );
    await loadFindingNames({ projectDirectory: directory, renameKept: true });

    await rm(join(directory, ".idiom", "decisions.jsonl"));
    const triage = join(directory, ".autobuild", "tickets", "triage");
    await mkdir(triage, { recursive: true });
    await writeFile(
      join(triage, "build.md"),
      `\`\`\`idiom:finding\n${JSON.stringify(finding("finding-12", "x"))}\n\`\`\`\n`,
    );
    await expect(
      loadFindingNames({ projectDirectory: directory }),
    ).rejects.toThrow(/finding-12 here is another finding \(fingerprint y\)/);
  });

  test("without a registry, a finding whose fingerprint drifted still folds by name", async () => {
    const directory = await project();
    const line = (fingerprint: string) =>
      `${JSON.stringify({
        at: "2026-12-01T10:00:00.000Z",
        commit: "c",
        findingId: "finding-3",
        fingerprint,
        decision: "accept",
        scope: "instance",
        actor: "human",
      })}\n`;
    await writeFile(
      join(directory, ".idiom", "decisions.jsonl"),
      line("a") + line("b"),
    );
    expect(
      (await loadFindingNames({ projectDirectory: directory })).registry
        .entries,
    ).toEqual([{ name: "finding-3", fingerprints: ["a", "b"], legacyIds: [] }]);
  });

  test("an unreadable own ledger warns once and never refuses a load", async () => {
    const directory = await project();
    await mkdir(join(directory, ".idiom", "finding-renames.jsonl"));
    const written: string[] = [];
    const spy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        written.push(String(chunk));
        return true;
      });
    try {
      await loadFindingNames({ projectDirectory: directory });
      await loadFindingNames({ projectDirectory: directory });
    } finally {
      spy.mockRestore();
    }
    const warnings = written.filter((line) =>
      line.includes("finding-renames.jsonl"),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /^idiom: warning: cannot read finding-rename ledger .*; finding names read without it\n$/,
    );
  });
});
