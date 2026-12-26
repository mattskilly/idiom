import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { approvalId } from "../src/approved/store.js";
import { run } from "../src/cli.js";
import {
  type ApproveAllResult,
  approveAllCommand,
  renderApproveAll,
} from "../src/commands/approve.js";
import { cropToFile } from "../src/review/crops.js";
import {
  approvedLookFindings,
  cli,
  project,
  serve,
} from "./support/approve-project.js";

async function failing(cwd: string, ...args: string[]): Promise<string> {
  let stderr = "";
  const code = await run(["node", "idiom", "--project", cwd, ...args], {
    cwd,
    stdout: () => {},
    stderr: (s) => {
      stderr += s;
    },
  });
  expect(code).not.toBe(0);
  return stderr;
}

test("approve --all: every control once, repeated tiles as one group, check reports a restyled copy, a redesign replaces the --all set, remove --all", async () => {
  const cwd = await project("state-all");
  expect(
    await failing(cwd, "approve", "tiles", "layout", "Tile 1", "--all"),
  ).toContain("--all takes <flow> <state>, not a target");
  expect(await failing(cwd, "approve", "--list", "--all")).toContain(
    "--all and --list cannot be combined",
  );

  const approved = await cli(
    cwd,
    "approve",
    "tiles",
    "layout",
    "--all",
    "--json",
  );
  const targets = approved.approvals.map(
    (entry: { target: string }) => entry.target,
  );
  expect(targets).toEqual(
    expect.arrayContaining(["#email", "#plan", "Sign up", "Bold"]),
  );
  // Form fields and unclassed toolbar buttons are approved one by one: the
  // grid is the only group.
  expect(targets).toEqual(
    expect.arrayContaining(["#password", "Italic", "Underline"]),
  );
  expect(
    approved.approvals.filter((entry: { group?: unknown }) => entry.group),
  ).toHaveLength(1);
  const tiles = approved.approvals.filter(
    (entry: { group?: { selector: string } }) =>
      entry.group?.selector === "a.tile",
  );
  expect(tiles).toMatchObject([{ target: "Tile 1", group: { copies: 12 } }]);
  expect(approved.skipped).toEqual([
    expect.objectContaining({
      reason: "no unique selector or accessible name under 400 characters",
    }),
  ]);
  for (const entry of approved.approvals) expect(entry.looks).toHaveLength(2);
  const store = join(cwd, ".idiom/approved");
  await access(join(store, tiles[0].looks[0].crop));
  expect(
    (await cli(cwd, "approve", "--list", "--json")).approvals,
  ).toHaveLength(approved.approvals.length);

  // Re-approving the grid's representative keeps its group; Bold becomes a
  // single approval.
  expect(
    await cli(cwd, "approve", "tiles", "layout", "Tile 1", "--json"),
  ).toMatchObject({
    replaced: true,
    group: { selector: "a.tile", copies: 12 },
  });
  await cli(cwd, "approve", "tiles", "layout", "Bold", "--json");

  // Approve, then check: nothing to report.
  expect(await approvedLookFindings(cwd)).toEqual([]);

  // A behaviour ticket restyles tile 7 only.
  await serve(cwd, "state-all-after");
  const findings = await approvedLookFindings(cwd);
  expect(findings.length).toBeGreaterThan(0);
  expect(
    findings.every((finding) => finding.explanation.includes("`Tile 1`")),
  ).toBe(true);
  expect(findings[0]?.explanation).toContain("1 of 11 copies");
  expect(findings[0]?.explanation).toContain("border-radius 8px → 0px");

  // A redesign drops the toolbar: --all removes its own stale approvals and
  // keeps the single one.
  await serve(cwd, "state-all-redesign");
  const redesigned = await cli(
    cwd,
    "approve",
    "tiles",
    "layout",
    "--all",
    "--json",
  );
  expect(
    redesigned.removed.map((entry: { target: string }) => entry.target),
  ).toEqual(["Italic", "Underline"]);
  const listed = (await cli(cwd, "approve", "--list", "--json")).approvals;
  expect(listed.map((entry: { target: string }) => entry.target)).toContain(
    "Bold",
  );

  // A capture that fails approves nothing.
  const flowPath = join(cwd, ".idiom/flows/tiles.json");
  const flow = JSON.parse(await readFile(flowPath, "utf8"));
  const kept = await readFile(join(store, "tiles.json"), "utf8");
  flow.states[0].screenshotTimeoutMs = 1;
  await writeFile(flowPath, JSON.stringify(flow));
  expect(await failing(cwd, "approve", "tiles", "layout", "--all")).toContain(
    "nothing was approved",
  );
  expect(await readFile(join(store, "tiles.json"), "utf8")).toBe(kept);

  expect(
    await cli(cwd, "approve", "--remove", "tiles", "layout", "--all", "--json"),
  ).toMatchObject({ removed: listed.length });
  await expect(access(join(store, "tiles.json"))).rejects.toThrow();
  expect(
    await failing(cwd, "approve", "--remove", "tiles", "layout", "--all"),
  ).toContain("no approvals in tiles/layout");
}, 90_000);

test("approve --all on a responsive grid: grouped where the tiles match, one by one where they differ, nothing to report after", async () => {
  const cwd = await project("state-responsive");
  const approved = await cli(
    cwd,
    "approve",
    "tiles",
    "layout",
    "--all",
    "--json",
  );
  const first = approved.approvals.find(
    (entry: { target: string }) => entry.target === "Tile 1",
  );
  expect(first.group).toEqual({ selector: "a.tile", copies: 12 });
  expect(approved.approvals).toHaveLength(13);
  expect(await approvedLookFindings(cwd)).toEqual([]);
});

test("approve --all again: a skipped or ambiguous control keeps its approval, toolbar buttons now grouped are compared through the group, only the deleted select is removed", async () => {
  const cwd = await project("state-all");
  await cli(cwd, "approve", "tiles", "layout", "--all", "--json");
  const store = join(cwd, ".idiom/approved");
  const before = (await cli(cwd, "approve", "--list", "--json")).approvals;
  const stored = JSON.parse(await readFile(join(store, "tiles.json"), "utf8"));
  const crop = (target: string) =>
    stored.controls.find((entry: { target: string }) => entry.target === target)
      .looks[0].crop;

  // The toolbar buttons share a class, a second "Sign up" button appears,
  // the plan select is deleted, and #email cannot be cropped.
  await serve(cwd, "state-all-kept");
  const email = approvalId("layout", "#email");
  const result = await approveAllCommand({
    flow: "tiles",
    state: "layout",
    project: cwd,
    cwd,
    crop: async (options) =>
      options.relativePath.includes(email) ? false : cropToFile(options),
  });
  expect(result.removed.map((entry) => entry.target).sort()).toEqual([
    "#plan",
    "body > main > form > label:nth-of-type(3)",
  ]);
  expect(result.kept).toEqual([
    expect.objectContaining({
      target: "#email",
      reason: expect.stringMatching(/^could not crop at /),
    }),
    expect.objectContaining({
      target: "Sign up",
      reason: expect.stringMatching(/^ambiguous target/),
    }),
  ]);
  expect(result.grouped).toEqual(
    ["Italic", "Underline"].map((target) =>
      expect.objectContaining({
        target,
        group: { selector: "button.tool", target: "Bold" },
      }),
    ),
  );
  expect(result.approvals).toContainEqual(
    expect.objectContaining({
      target: "Bold",
      group: { selector: "button.tool", copies: 3 },
    }),
  );

  const listed = (await cli(cwd, "approve", "--list", "--json")).approvals;
  const targets = listed.map((entry: { target: string }) => entry.target);
  for (const target of ["#email", "Sign up"]) {
    expect(
      listed.find((entry: { target: string }) => entry.target === target),
    ).toEqual(
      before.find((entry: { target: string }) => entry.target === target),
    );
    await access(join(store, crop(target)));
  }
  for (const target of ["Italic", "Underline", "#plan"]) {
    expect(targets).not.toContain(target);
    await expect(access(join(store, crop(target)))).rejects.toThrow();
  }
});

test("renderApproveAll: kept, grouped and retargeted get their own headings; removed is only what is gone", () => {
  const result: ApproveAllResult = {
    file: ".idiom/approved/tiles.json",
    flow: "tiles",
    state: "layout",
    approvals: [],
    skipped: [],
    removed: [{ target: "#plan", selector: "#plan" }],
    kept: [
      {
        target: "#email",
        selector: "#email",
        reason: "could not crop at desktop/light",
      },
    ],
    grouped: [
      {
        target: "Italic",
        selector: "#italic",
        group: { selector: "button.tool", target: "Bold" },
      },
    ],
    retargeted: [{ target: "Save", selector: "#save", approvedAs: "#save" }],
    replaced: 0,
    truncated: false,
  };
  const lines = renderApproveAll(result);
  expect(lines.slice(1)).toEqual([
    "Removed 1 approval(s) no longer in the state:",
    '  "#plan" (#plan)',
    "Kept 1 earlier approval(s):",
    '  "#email" (#email) — kept: not re-approved (could not crop at desktop/light)',
    "Now covered by a group (1):",
    '  "Italic" (#italic) — now part of group button.tool (approved through "Bold")',
    "Approved again under a new target (1):",
    '  "Save" (#save) — now approved as "#save"',
  ]);
  expect(
    renderApproveAll({
      ...result,
      removed: [],
      kept: [],
      grouped: [],
      retargeted: [],
    }),
  ).toHaveLength(1);
});
