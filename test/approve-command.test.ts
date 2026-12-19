import {
  access,
  copyFile,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { approveCommand } from "../src/commands/approve.js";
import { cropToFile } from "../src/review/crops.js";
import {
  approvedLookFindings,
  cli,
  fixtures,
  project,
  serve,
} from "./support/approve-project.js";

test("approve, drift, re-approve, design link and remove", async () => {
  const cwd = await project();
  // A short reason fails before anything is captured or written.
  await expect(
    cli(cwd, "approve", "tiles", "layout", "Two rows", "--reason", "too short"),
  ).rejects.toThrow(/--reason needs the person's words.*12 characters/);
  const reason = "  Matt signed this off today ";
  const approved = await cli(
    cwd,
    "approve",
    "tiles",
    "layout",
    "Two rows",
    "--reason",
    reason,
    "--json",
  );
  expect(approved).toMatchObject({
    reason,
    flow: "tiles",
    state: "layout",
    target: "Two rows",
    match: "name",
    selector: "#two",
    replaced: false,
  });
  expect(approved.looks).toHaveLength(2);
  const store = join(cwd, ".idiom/approved");
  for (const look of approved.looks) await access(join(store, look.crop));
  const storedReason = async () =>
    JSON.parse(await readFile(join(store, "tiles.json"), "utf8")).controls[0]
      .reason;
  expect(await storedReason()).toBe(reason);
  expect(
    (await cli(cwd, "approve", "--list", "--json")).approvals,
  ).toMatchObject([
    { flow: "tiles", state: "layout", target: "Two rows", reason },
  ]);

  // Unchanged page: nothing to report.
  expect(await approvedLookFindings(cwd)).toEqual([]);

  // A behaviour change restyles the tile.
  await serve(cwd, "tiles-after");
  const drifted = await approvedLookFindings(cwd);
  expect(drifted.length).toBeGreaterThan(0);
  const [finding] = drifted;
  expect(finding?.severity).toBe("major");
  expect(finding?.explanation).toContain("font-weight 400 → 700");
  expect(
    finding?.evidence.approvedLook?.crops?.map((crop) => crop.label),
  ).toEqual(["Approved", "Now"]);

  // Re-approving accepts the new look.
  expect(
    await cli(cwd, "approve", "tiles", "layout", "Two rows", "--json"),
  ).toMatchObject({ replaced: true });
  expect(await approvedLookFindings(cwd)).toEqual([]);
  // The reason belongs to the approval that wrote it.
  expect(await storedReason()).toBeUndefined();

  // A re-approve whose second crop fails leaves the approval byte-for-byte.
  const files = async () => {
    const entries = await readdir(store, { recursive: true });
    const bytes = new Map<string, string>();
    for (const entry of entries.sort())
      bytes.set(
        entry,
        await readFile(join(store, entry), "base64").catch(() => "<dir>"),
      );
    return bytes;
  };
  const kept = await files();
  let crops = 0;
  await serve(cwd, "tiles-before");
  await expect(
    approveCommand({
      flow: "tiles",
      state: "layout",
      target: "Two rows",
      project: cwd,
      cwd,
      crop: async (options) => (++crops === 2 ? false : cropToFile(options)),
    }),
  ).rejects.toThrow(/nothing was approved/);
  expect(crops).toBe(2);
  expect(await files()).toEqual(kept);

  // A design linked to the state clears drift too.
  await serve(cwd, "tiles-before");
  const flowPath = join(cwd, ".idiom/flows/tiles.json");
  const flow = JSON.parse(await readFile(flowPath, "utf8"));
  await copyFile(
    join(fixtures, "approved-look/tiles-before.html"),
    join(cwd, "design.html"),
  );
  flow.states[0].design = "design.html";
  await writeFile(flowPath, JSON.stringify(flow));
  expect(await approvedLookFindings(cwd)).toEqual([]);

  expect(
    await cli(
      cwd,
      "approve",
      "--remove",
      "tiles",
      "layout",
      "Two rows",
      "--json",
    ),
  ).toMatchObject({ removed: true });
  await expect(access(join(store, approved.looks[0].crop))).rejects.toThrow();
  expect((await cli(cwd, "approve", "--list", "--json")).approvals).toEqual([]);
});
