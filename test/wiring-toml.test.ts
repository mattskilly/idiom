import { describe, expect, test, vi } from "vitest";
import { sameToml } from "../src/wiring/toml.js";

// The configuration the build-setup check writes after `idiom upgrade --yes`
// has wired the gate; npm installs of 0.26.0 resolved smol-toml 1.9.1 and
// refused to add the design-review rule to it.
const repro = `baseBranch = "main"

[commands]
test = "true"
idiom-check = "idiom check --gate --fail-on major --deferred warn"
idiom-baseline = "idiom baseline advance --fetch"

[verify]
steps = ["test", "idiom-check"]

[verify.test]

[verify.idiom-check]
kind = "agent"
skill = "idiom-verify"

[finalize]
steps = ["idiom-baseline"]

[finalize.idiom-baseline]
kind = "check"
command = "idiom-baseline"
`;

const features = {
  known: true,
  mergeRules: true,
  stages: true,
  mergePaths: true,
  contextDir: true,
  schema2: false,
};

describe.each([
  ["1.8 (shipped)", "smol-toml", false],
  ["1.9.1", "smol-toml-next", true],
])("landing writer under smol-toml %s", (_name, module, nullPrototype) => {
  async function load() {
    vi.resetModules();
    vi.doMock("smol-toml", () => vi.importActual(module));
    const toml = await import("smol-toml");
    const landing = await import("../src/wiring/landing.js");
    return { ...landing, parse: toml.parse };
  }

  test("the parser under test is the one named", async () => {
    const { parse } = await load();
    const table = (parse("[a]\nb = 1\n") as { a: object }).a;
    expect(Object.getPrototypeOf(table) === null).toBe(nullPrototype);
  });

  test.each([
    ["legacy", {}, "landing", undefined],
    ["Autobuild 1.8+", { features, uiGlobs: ["src/**"] }, "merge", ["src/**"]],
  ])(
    "%s: the rule is wired and every original line kept",
    async (_label, options, key, paths) => {
      const { landingWriter, LANDING_REASON, parse } = await load();
      const result = landingWriter(repro, options);
      expect(result.reason?.startsWith(LANDING_REASON)).toBe(true);
      expect(result.candidate.startsWith(repro)).toBe(true);
      const rules = (parse(result.candidate) as Record<string, unknown>)[key];
      expect(
        sameToml(rules, [
          {
            label: "design-review",
            mode: "consent",
            ...(paths ? { paths } : {}),
          },
        ]),
      ).toBe(true);
      // Idempotent: a second run leaves the wired file alone.
      expect(landingWriter(result.candidate, options).candidate).toBe(
        result.candidate,
      );
    },
  );
});

test("sameToml compares meaning, not table prototypes", () => {
  const bare = (entries: Record<string, unknown>) =>
    Object.assign(Object.create(null), entries);
  const when = new Date("2026-12-01T00:00:00Z");
  const plain = { a: { b: [{ c: 1 }], when }, d: [1, 2] };
  const parsed = bare({ a: bare({ b: [bare({ c: 1 })], when }), d: [1, 2] });
  expect(sameToml(plain, parsed)).toBe(true);
  expect(sameToml(plain, { ...plain, extra: true })).toBe(false);
  expect(sameToml(plain, { ...plain, d: [1, 3] })).toBe(false);
  expect(sameToml({ when }, { when: new Date(0) })).toBe(false);
});
