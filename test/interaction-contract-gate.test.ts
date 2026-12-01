import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readBaselineFile } from "../src/baseline/store.js";
import { contractAuthorizer } from "../src/interaction-contract/authorization.js";
import { compareInteractions } from "../src/interaction-contract/compare.js";
import {
  interactionContractHtml,
  interactionContractMarkdown,
} from "../src/interaction-contract/report.js";
import { latestReceiptRecord } from "../src/receipt/record.js";
import { loadCaptureRun } from "../src/review/artifacts.js";
import { baseFixture, cli, page } from "./support/base-gate-fixture.js";

// One real gate supplies the regression; variants reuse its base inventory/cache.
test("deleting a failing named button is unjudged; named specs and reasoned decisions authorize it", async () => {
  const f = await baseFixture();
  try {
    const detail = '<h1>Detail</h1><p id="a">A</p><p id="b">B</p>';
    const button =
      '<button id="draft" style="width:10px;height:10px;font-size:8px;padding:0;color:#eee;background:#fff;border:0">Save <span id="label">draft</span></button>';
    await f.write(
      ".gitignore",
      `${await readFile(join(f.directory, ".gitignore"), "utf8")}\n.ab/\n`,
    );
    await f.write("app/r1/page.tsx", page(detail + button));
    await f.commit("button present at base");
    const recorded = await cli(f.directory, ["baseline", "record", "site"]);
    expect(recorded.status, recorded.err).toBe(0);
    await f.commit("retain base");
    await f.git("checkout", "--quiet", "-b", "feature");
    await f.write("app/r1/page.tsx", page(detail));
    await f.commit("remove failing button");
    const args = [
      "check",
      "--gate",
      "--json",
      "--deferred",
      "warn",
      "--fail-on",
      "never",
    ];
    const removed = await cli(f.directory, args);
    expect(removed.status, removed.err).toBe(3);
    const output = JSON.parse(removed.out);
    expect(output).toMatchObject({
      verdict: "unjudged",
      unjudgedStates: [{ flow: "site", state: "s1" }],
    });
    expect(output.conditions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          cause: "contract",
          verdict: "unjudged",
          line: expect.stringContaining(
            'contract: removed button "Save draft" from site/s1',
          ),
        }),
      ]),
    );
    const summary = output.checks.find(
      (entry: { status: string }) => entry.status === "checked",
    ).summary;
    expect(
      summary.findings.some((finding: { rule: string }) =>
        finding.rule?.includes("contract"),
      ),
    ).toBe(false);
    expect(summary.interactionContract.comparisons[0].removed).toEqual([
      expect.objectContaining({
        entry: expect.objectContaining({ role: "button", name: "Save draft" }),
        authorized: false,
      }),
    ]);
    for (const name of ["report.md", "report.html"])
      expect(
        await readFile(join(summary.runDirectory, name), "utf8"),
      ).toContain("contract: removed button");
    const receipt = await latestReceiptRecord(
      join(f.directory, ".idiom/reports"),
    );
    expect(receipt?.record).toMatchObject({
      outcome: "not-judged",
      gate: { exitCode: 3 },
      fixed: [],
    });
    const retained = await readBaselineFile(
      join(f.directory, ".idiom/baselines/site.json"),
    );
    const before = retained?.records[0]?.tuples;
    if (!before) throw new Error("missing retained baseline");
    expect(before.find((tuple) => tuple.state === "s1")?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ selector: "#draft" }),
        // The label's contrast dies with its button, not by repair: the
        // receipt's empty fixed list above depends on this link.
        expect.objectContaining({
          rule: "axe:color-contrast",
          selector: "#label",
          severity: "major",
          within: ["#draft"],
        }),
      ]),
    );
    expect(summary.findings).toEqual([]);
    const after = (
      await loadCaptureRun({
        runDirectory: summary.runDirectory,
        expectedFlow: "site",
      })
    ).tuples;
    const approvedComparison = async () =>
      compareInteractions({
        flow: "site",
        before,
        after,
        legacyColorScheme: "light",
        authorize: await contractAuthorizer({
          projectDirectory: f.directory,
          environment: {},
        }),
      });
    const original = before.find(
      (tuple) => tuple.state === "s1",
    )?.interactionContract;
    if (original?.status !== "ran")
      throw new Error("missing retained contract");
    const old = original.entries.find((entry) => entry.name === "Save draft");
    if (!old) throw new Error("missing button");
    const variant = (
      entries: import("../src/interaction-contract/schema.js").InteractionEntry[],
    ) =>
      compareInteractions({
        flow: "site",
        before,
        after: [
          {
            state: "s1",
            viewport: "wide",
            colorScheme: "light",
            interactionContract: { version: 1, status: "ran", entries },
          },
        ],
        legacyColorScheme: "light",
      });
    const rename = variant([{ ...old, name: "Store draft" }]);
    expect(rename.unjudgedStates).toEqual([]);
    for (const report of [
      interactionContractMarkdown(rename),
      interactionContractHtml(rename),
    ])
      expect(report).toContain("renamed");
    const addition = variant([
      old,
      {
        ...old,
        name: "New action",
        rect: { ...old.rect, x: old.rect.x + 100 },
      },
    ]);
    expect(addition.unjudgedStates).toEqual([]);
    expect(addition.comparisons[0]?.added[0]?.name).toBe("New action");
    for (const section of ["Acceptance criteria", "Out of scope"]) {
      await f.write(
        ".ab/spec.md",
        `# Change\n## ${section}\nRemove Save draft.\n`,
      );
      const approved = await approvedComparison();
      expect(approved.unjudgedStates).toEqual([]);
      expect(approved.comparisons[0]?.removed[0]).toMatchObject({
        authorized: true,
        authorization: { kind: "spec" },
      });
    }
    const authorizedGate = await cli(f.directory, args);
    expect(authorizedGate.status, authorizedGate.err).toBe(0);
    expect(
      (await latestReceiptRecord(join(f.directory, ".idiom/reports")))?.record,
    ).toMatchObject({ gate: { exitCode: 0 }, fixed: [] });
    await rm(join(f.directory, ".ab/spec.md"));
    expect(
      (
        await cli(f.directory, [
          "decide",
          "--contract-removal",
          "button Save draft",
          "--reason",
          "The draft workflow is retired",
        ])
      ).status,
    ).toBe(0);
    const authorizeDecision = await contractAuthorizer({
      projectDirectory: f.directory,
      environment: {},
    });
    expect(authorizeDecision({ ...old, role: "link" })).toBeUndefined();
    expect(authorizeDecision({ ...old, name: "Save" })).toBeUndefined();
    const decided = await approvedComparison();
    expect(decided.unjudgedStates).toEqual([]);
    expect(decided.comparisons[0]?.removed[0]).toMatchObject({
      authorized: true,
      authorization: {
        kind: "decision",
        reason: "The draft workflow is retired",
      },
    });
    // A state the base never declared holds only additions: it never blocks.
    const flowPath = join(f.directory, ".idiom/flows/site.json");
    const flowFile = JSON.parse(await readFile(flowPath, "utf8"));
    flowFile.states.push({
      id: "s2",
      description: "New",
      url: "/r2",
      expect: {},
    });
    await writeFile(flowPath, JSON.stringify(flowFile));
    await f.write(
      "app/r2/page.tsx",
      page("<h1>New</h1><button>Brand new</button>"),
    );
    await f.commit("decide the removal and add a state");
    const grown = await cli(f.directory, args);
    expect(grown.status, grown.err).toBe(0);
    expect(
      JSON.parse(grown.out).checks[0].summary.interactionContract.comparisons,
    ).toContainEqual(
      expect.objectContaining({
        state: "s2",
        status: "ran",
        added: [expect.objectContaining({ name: "Brand new" })],
      }),
    );
  } finally {
    await f.cleanup();
  }
}, 120_000);

test("active spec resolves only this context's materialized spec and reports unreadable selections", async () => {
  const f = await baseFixture();
  try {
    await f.write(
      ".ab/current/context.json",
      JSON.stringify({
        materialized: { "inputs/spec-1.md": { kind: "spec" } },
      }),
    );
    await f.write(
      ".ab/current/inputs/spec-1.md",
      "## Acceptance criteria\nSave draft can go.\n",
    );
    const authorize = await contractAuthorizer({
      projectDirectory: f.directory,
      environment: { AB_CONTEXT_DIR: ".ab/current" },
    });
    const entry = {
      role: "button" as const,
      name: "Save draft",
      selector: "button",
      position: "0",
      rect: { x: 0, y: 0, width: 1, height: 1 },
    };
    expect(authorize(entry)).toMatchObject({
      kind: "spec",
      source: expect.stringContaining("inputs/spec-1.md"),
    });
    await rm(join(f.directory, ".ab/current/inputs/spec-1.md"));
    await expect(
      contractAuthorizer({
        projectDirectory: f.directory,
        environment: { AB_CONTEXT_DIR: ".ab/current" },
      }),
    ).rejects.toThrow("cannot read selected");
  } finally {
    await f.cleanup();
  }
});
