import { expect, test } from "vitest";
import {
  AUTOBUILD_1_SURFACES,
  type Autobuild1Surface,
  autobuildRefusal,
  classifyAutobuild,
  gateCommand,
} from "../src/autobuild/schema.js";
import { AUTOBUILD_2_CONFIG } from "./support/autobuild-2-config.js";

const v1 = `baseBranch = "main"

[commands]
setup = "bun install"
test = "bun run test"

[verify]
steps = ["test"]

[verify.test]
kind = "check"
command = "test"

[finalize]
steps = []
`;
const neutral = '[commands]\nsetup = "x"\n';

test("a 1.x config is 1.x by its keys", () => {
  expect(classifyAutobuild({ shared: v1, version: "1.11.1" })).toMatchObject({
    kind: "schema",
    schema: "1.x",
    basis: "keys",
    path: "autobuild.toml",
  });
});

test("a 2.x config is 2.x, shared or personal", () => {
  expect(
    classifyAutobuild({ shared: AUTOBUILD_2_CONFIG, version: "2.1.1" }),
  ).toMatchObject({ schema: "2.x", basis: "keys", path: "autobuild.toml" });
  expect(classifyAutobuild({ personal: AUTOBUILD_2_CONFIG })).toMatchObject({
    schema: "2.x",
    basis: "keys",
    path: ".autobuild/autobuild.toml",
  });
  // Only Autobuild 2 reads that location, so an empty file decides too.
  expect(classifyAutobuild({ personal: "" })).toMatchObject({
    schema: "2.x",
    basis: "location",
  });
});

test("keys and an installed version that disagree are a conflict naming both", () => {
  expect(classifyAutobuild({ shared: v1, version: "2.1.1" })).toMatchObject({
    kind: "conflict",
    config: "1.x",
    installed: "2.x",
    reason:
      "autobuild.toml uses the Autobuild 1.x schema (baseBranch, [finalize], [verify].steps) but the installed Autobuild is 2.1.1, which reads the 2.x schema",
  });
  expect(
    classifyAutobuild({ shared: AUTOBUILD_2_CONFIG, version: "1.11.1" }),
  ).toMatchObject({
    kind: "conflict",
    config: "2.x",
    installed: "1.x",
    reason:
      "autobuild.toml uses the Autobuild 2.x schema (base_branch, [director], [runtime]) but the installed Autobuild is 1.11.1, which reads the 1.x schema",
  });
});

test.each([
  ["no deciding keys", neutral, "1.x"],
  ["mixed keys", `${v1}\n[runtime]\nmax_concurrent_turns = 1\n`, "2.x"],
  ["unparseable text", "[verify", "1.x"],
])("%s follow the version, with a safe default", (_, shared, fallback) => {
  const schema = (version?: string) => classifyAutobuild({ shared, version });
  expect(schema("1.11.1")).toMatchObject({ schema: "1.x", basis: "version" });
  expect(schema("2.1.1")).toMatchObject({ schema: "2.x", basis: "version" });
  expect(schema()).toMatchObject({ schema: fallback, basis: "default" });
});

test("names a 1.x project may choose are never 2.x keys", () => {
  const source = `${v1}
[verify.commands]
kind = "check"
command = "test"

[roles.tester]
runtime = "claude"

[roles.planner]
runtime = "codex"
`;
  expect(classifyAutobuild({ shared: source })).toMatchObject({
    schema: "1.x",
    basis: "keys",
  });
});

test("a refusal names the surface on 2.x and the disagreement on a conflict", () => {
  const surfaces = Object.entries(AUTOBUILD_1_SURFACES) as Array<
    [Autobuild1Surface, string]
  >;
  const two = classifyAutobuild({ shared: AUTOBUILD_2_CONFIG });
  const conflict = classifyAutobuild({ shared: v1, version: "2.1.1" });
  const absent = classifyAutobuild({ version: "2.1.1" });
  expect(absent).toEqual({ kind: "absent" });
  // The gate is the one surface with an Autobuild 2 form, in a shared config.
  expect(autobuildRefusal(two, "autobuild-gate")).toBeUndefined();
  const personal = autobuildRefusal(
    classifyAutobuild({ personal: AUTOBUILD_2_CONFIG }),
    "autobuild-gate",
  );
  expect(personal?.blocked).toBe("autobuild-2");
  expect(personal?.reason).toContain(
    `add "${gateCommand}" to [verify].commands`,
  );
  expect(personal?.reason).not.toContain("\n");
  for (const [surface, name] of surfaces) {
    if (surface !== "autobuild-gate")
      expect(autobuildRefusal(two, surface)).toEqual({
        blocked: "autobuild-2",
        reason: `${name} has no Autobuild 2 form (autobuild.toml uses the Autobuild 2 schema); nothing was written.`,
      });
    expect(autobuildRefusal(conflict, surface)).toMatchObject({
      blocked: "autobuild-conflict",
      reason: expect.stringContaining("the installed Autobuild is 2.1.1"),
    });
    for (const allowed of [
      classifyAutobuild({ shared: v1 }),
      absent,
      undefined,
    ])
      expect(autobuildRefusal(allowed, surface)).toBeUndefined();
  }
});
