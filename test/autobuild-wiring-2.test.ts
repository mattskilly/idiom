import { parse } from "smol-toml";
import { describe, expect, test } from "vitest";
import { autobuildKeyMarkers, gateCommand } from "../src/autobuild/schema.js";
import {
  autobuild2GateAddition,
  planAutobuild2Gate,
} from "../src/autobuild/wiring-2.js";
import { AUTOBUILD_2_CONFIG } from "./support/autobuild-2-config.js";

const gate = JSON.stringify(gateCommand);
function ready(source: string, setup?: string) {
  const plan = planAutobuild2Gate(source, { setup });
  if (plan.kind !== "ready") throw new Error(plan.reason);
  return plan;
}
const commands = (source: string) =>
  (parse(source).verify as { commands: string[] }).commands;

describe("the gate entry", () => {
  test.each([
    [
      "the config ab init writes",
      AUTOBUILD_2_CONFIG,
      AUTOBUILD_2_CONFIG.replace("commands = []", `commands = [${gate}]`),
    ],
    [
      "a one-line list",
      '[verify]\ncommands = ["npm test", "npm run lint"] # fast first\n',
      `[verify]\ncommands = ["npm test", "npm run lint", ${gate}] # fast first\n`,
    ],
    [
      "a multi-line list with comments",
      '[verify]\ncommands = [\n  "npm test", # unit\n  # style\n  "npm run lint",\n]\n\n[runtime]\nmax_concurrent_turns = 4\n',
      `[verify]\ncommands = [\n  "npm test", # unit\n  # style\n  "npm run lint",\n  ${gate}\n]\n\n[runtime]\nmax_concurrent_turns = 4\n`,
    ],
    [
      "CRLF line endings",
      '[verify]\r\ncommands = [\r\n  "npm test"\r\n]\r\n',
      `[verify]\r\ncommands = [\r\n  "npm test",\r\n  ${gate}\r\n]\r\n`,
    ],
    [
      "[verify] without commands",
      "[verify]\n",
      `[verify]\ncommands = [${gate}]\n`,
    ],
    [
      "no [verify] table and no final newline",
      'base_branch = "main"',
      `base_branch = "main"\n\n[verify]\ncommands = [${gate}]`,
    ],
  ])("is added last in %s, and a re-run changes nothing", (_, source, want) => {
    const plan = ready(source);
    expect(plan).toMatchObject({ candidate: want, gate: "added" });
    expect(commands(want).at(-1)).toBe(gateCommand);
    expect(autobuildKeyMarkers(want).v1).toEqual([]);
    expect(ready(want)).toMatchObject({ candidate: want, gate: "present" });
  });

  test.each([
    `[verify]\ncommands = ["npx idiom check --gate --fail-on major", "npm test"]\n`,
    `[verify]\ncommand = "npm test && idiom check --gate"\n`,
  ])("an equivalent entry counts as present: %s", (source) => {
    expect(ready(source)).toMatchObject({ candidate: source, gate: "present" });
  });

  test.each([
    [
      '[verify]\ncommand = "npm test"\n',
      `change it to commands = ["npm test", ${gate}]`,
    ],
    ["verify = { commands = [] }\n", "[verify] is not a standard table"],
    ['verify.commands = ["npm test"]\n', "[verify] is not a standard table"],
    [
      "[verify]\ncommands = [1]\n",
      "[verify].commands is not a list of shell commands",
    ],
    [`${autobuild2GateAddition}[commands`, "could not be edited safely"],
  ])("is left to the person when %j cannot be edited", (source, reason) => {
    expect(planAutobuild2Gate(source, { setup: "npm ci" })).toEqual({
      kind: "manual",
      reason: expect.stringContaining(reason),
      addition: autobuild2GateAddition,
    });
  });
});

describe("[commands].setup", () => {
  test.each([
    [autobuild2GateAddition, '\n[commands]\nsetup = "npm ci"\n'],
    [
      `${autobuild2GateAddition}\n[commands]\n# fresh worktrees\n`,
      'setup = "npm ci"\n',
    ],
  ])("is written when absent, even with the gate wired", (source, added) => {
    const plan = ready(source, "npm ci");
    expect(plan).toMatchObject({
      candidate: `${source}${added}`,
      gate: "present",
      setup: "added",
    });
    expect(ready(plan.candidate, "npm ci").candidate).toBe(plan.candidate);
  });

  test.each(['"make deps"', '""'])("%s is never rewritten", (value) => {
    const source = `[commands]\nsetup = ${value}\n`;
    const plan = ready(source, "npm ci");
    expect(plan.setup).toBe("present");
    expect(plan.candidate.startsWith(source)).toBe(true);
  });

  test("is left unset when no install command was detected", () => {
    const plan = ready(AUTOBUILD_2_CONFIG);
    expect(plan.setup).toBe("not-detected");
    expect(parse(plan.candidate).commands).toBeUndefined();
  });
});
