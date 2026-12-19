import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { run } from "../src/cli.js";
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
});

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
