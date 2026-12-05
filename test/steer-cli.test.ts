import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProgram } from "../src/cli.js";
import type { Flow } from "../src/schemas/flow.js";
import type { SteerSnapshot } from "../src/steer/run.js";
import { parseSteerBlock } from "../src/steer/spec.js";
import {
  baseElements,
  box,
  fixtureTokens,
  page,
  scales,
  text,
  tuple,
} from "./steer-support.js";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "idiom-steer-cli-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const flow = {
  id: "site",
  states: [{ id: "home", url: "/", expect: { path: "/" } }],
} as unknown as Flow;

async function run(args: string[], elements = baseElements()) {
  const out: string[] = [];
  const snapshot = async (): Promise<SteerSnapshot> => ({
    projectDirectory: directory,
    runDirectory: join(directory, ".idiom", "reports", "run-1"),
    flow,
    tuples: [tuple(elements)],
    scales,
    tokens: fixtureTokens(),
    designFile: join(directory, "DESIGN.md"),
  });
  const program = createProgram({
    cwd: directory,
    stdout: (message) => out.push(message),
    stderr: () => {},
    steer: { snapshot, now: () => new Date("2026-11-30T12:00:00.000Z") },
  });
  program.exitOverride();
  await program.parseAsync(["steer", ...args], { from: "user" });
  return out.join("\n");
}

const reports = () =>
  readdir(join(directory, ".idiom", "reports")).catch(() => [] as string[]);

describe("idiom steer", () => {
  it("prints and writes a plan whose block verify reads back", async () => {
    const output = await run(["airier"]);
    expect(output).toContain("### Spacing 16px → 24px");
    expect(output).toContain(
      "Use only these values. Do not introduce a colour, size, weight or spacing value that is not listed.",
    );
    const planPath = join(
      directory,
      ".idiom",
      "reports",
      "steer-airier-2026-11-30T12-00-00-000Z",
      "plan.md",
    );
    expect(output).toContain(
      "Next: idiom verify site --spec .idiom/reports/steer-airier-2026-11-30T12-00-00-000Z/plan.md",
    );
    expect(parseSteerBlock(await readFile(planPath, "utf8"))).toEqual({
      version: 1,
      verb: "airier",
      flow: "site",
      run: "run-1",
    });
  });

  it("says there is no further step, exits 0 and writes no plan", async () => {
    const output = await run(
      ["bolder"],
      [
        page(),
        text("h1", { size: 40, weight: 700, color: "#111827", heading: 1 }),
        box("main > section", 16),
      ],
    );
    expect(output).toMatch(/^No further step in your system: heading size/);
    expect(await reports()).toEqual([]);
  });

  it("prints JSON and rejects unknown verbs and unmatched targets", async () => {
    const json = JSON.parse(await run(["denser", ".card", "--json"]));
    expect(json).toMatchObject({
      verb: "denser",
      flow: "site",
      target: ".card",
      run: "run-1",
      changes: [expect.objectContaining({ from: 12, to: 8, count: 4 })],
      next: expect.stringMatching(/^idiom verify site --spec /),
    });
    await expect(run(["louder"])).rejects.toThrow(
      /unknown steer verb "louder"; use one of bolder, quieter, denser, airier, polish/,
    );
    await expect(run(["airier", ".missing"])).rejects.toThrow(
      /matches no captured element/,
    );
  });
});
