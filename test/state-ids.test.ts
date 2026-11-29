import { describe, expect, test } from "vitest";
import { selectViewports } from "../src/capture/resolve.js";
import {
  suggestSafeId,
  unsafeIdFix,
  unsafeIds,
} from "../src/flows/state-ids.js";
import {
  findingFingerprint,
  findingFingerprintIdentity,
} from "../src/review/fingerprint.js";
import { type Flow, flowSchema } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";

const state = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  description: id,
  url: `/${id.replace(/[^a-z]/g, "")}`,
  expect: { status: 200 },
  ...extra,
});

const flow = (states: unknown[], extra: Record<string, unknown> = {}) =>
  flowSchema.parse({
    id: "lab",
    title: "Lab",
    intent: [],
    setup: [],
    states,
    ...extra,
  });

describe("suggestSafeId", () => {
  test.each([
    ["a+b", [], "a-b"],
    ["a+b", ["a-b"], "a-b-2"],
    ["a+b", ["a-b", "a-b-2"], "a-b-3"],
    ["a  +  b", [], "a-b"],
    ["+x", [], "x"],
    ["+++", [], "state"],
    ["offset-chip-warning+more", [], "offset-chip-warning-more"],
  ])("%s with %j taken → %s", (id, taken, expected) => {
    expect(suggestSafeId(id, new Set(taken))).toBe(expected);
  });
});

describe("unsafeIds", () => {
  test("two unsafe states that map alike get distinct suggestions", async () => {
    const parsed = flow([state("a+b"), state("a b")]);
    const issues = await unsafeIds("/p", [
      { file: "/p/.idiom/flows/lab.json", flow: parsed },
    ]);
    expect(issues.map((issue) => issue.suggestion)).toEqual(["a-b", "a-b-2"]);
    expect(issues.every((issue) => issue.renamable)).toBe(true);
    expect(issues[0]?.path).toBe("states[0].id");
    expect(issues[0]?.file).toBe(".idiom/flows/lab.json");
  });

  test("an unsafe flow id is reported but not renamable", async () => {
    const parsed = { ...flow([state("ok")]), id: "lab+x" } as Flow;
    const [issue] = await unsafeIds("/p", [
      { file: "/p/.idiom/flows/lab.json", flow: parsed },
    ]);
    expect(issue).toMatchObject({
      kind: "flow",
      id: "lab+x",
      suggestion: "lab-x",
      renamable: false,
    });
  });

  test("combinations of an unsafe base are left to the base's rename", async () => {
    const parsed = flow([state("a+b")], {
      toggles: { drawer: { open: [], closed: [] } },
    });
    const issues = await unsafeIds("/p", [
      { file: "/p/.idiom/flows/lab.json", flow: parsed },
    ]);
    expect(issues.map((issue) => issue.id)).toEqual(["a+b"]);
  });

  test("the fix names each rename", () => {
    expect(
      unsafeIdFix([
        {
          kind: "state",
          flow: "lab",
          file: "f",
          path: "states[0].id",
          id: "a+b",
          suggestion: "a-b",
          renamable: true,
        },
      ]),
    ).toBe("idiom upgrade (renames a+b to a-b)");
  });
});

describe("formerIds", () => {
  test("a former id that is a current id is rejected", () => {
    const result = flowSchema.safeParse({
      id: "lab",
      title: "Lab",
      intent: [],
      setup: [],
      states: [state("a-b", { formerIds: ["c"] }), state("c")],
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain(
      "is a current state id",
    );
  });

  test("two states sharing a former id is rejected", () => {
    const result = flowSchema.safeParse({
      id: "lab",
      title: "Lab",
      intent: [],
      setup: [],
      states: [
        state("a", { formerIds: ["x+y"] }),
        state("b", { formerIds: ["x+y"] }),
      ],
    });
    expect(result.success).toBe(false);
  });

  test("a toggle combination inherits its base's mapped former ids", () => {
    const parsed = flow([state("a-b", { formerIds: ["a+b"] })], {
      toggles: { drawer: { open: [] } },
    });
    const combination = parsed.states.find((item) => item.id !== "a-b");
    expect(combination?.id).toBe("a-b.drawer-open");
    expect(combination?.formerIds).toEqual(["a+b.drawer-open"]);
  });
});

describe("fingerprints under a former id", () => {
  const input = {
    category: "layout",
    flow: "lab",
    state: "a-b",
    rule: "r",
    selectorHint: ".x.y",
  };

  test("include the former id's fingerprint and its aliases", () => {
    const identity = findingFingerprintIdentity({
      ...input,
      colorScheme: "light",
      legacyColorScheme: "light",
      formerStates: ["a+b"],
    });
    const former = findingFingerprintIdentity({
      ...input,
      state: "a+b",
      colorScheme: "light",
      legacyColorScheme: "light",
    });
    expect(identity.fingerprint).toBe(
      findingFingerprint({ ...input, colorScheme: "light" }),
    );
    expect(identity.aliases).toContain(former.fingerprint);
    for (const alias of former.aliases)
      expect(identity.aliases).toContain(alias);
    expect(identity.aliases).not.toContain(identity.fingerprint);
  });
});

test("the capture error names the upgrade fix", () => {
  const project = projectSchema.parse({
    version: 1,
    app: { name: "x", framework: "nextjs" },
    server: {
      build: "node -e 0",
      start: "node -e 0",
      readyUrl: "http://127.0.0.1:3199/ready",
      port: 3199,
      env: {},
    },
    capture: {},
    design: {},
    model: { provider: "anthropic", model: "unused" },
  });
  expect(() => selectViewports(project, flow([state("a+b")]))).toThrow(
    "Fix: idiom upgrade (renames a+b to a-b)",
  );
});
