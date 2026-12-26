import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { GitRead } from "../src/changed/git.js";
import {
  loosenedLine,
  loosenedProject,
  loosenedRules,
  ratifyKey,
} from "../src/integrity/config.js";
import { commitByPerson, effectiveBase } from "../src/integrity/git.js";
import { categoryMaxSeverity } from "../src/integrity/severities.js";
import { checkThresholds, notThresholds } from "../src/integrity/thresholds.js";
import { checksConfigSchema, projectSchema } from "../src/schemas/project.js";
import { rulesSchema } from "../src/schemas/rules.js";

const base = {
  version: 1,
  app: { name: "Integrity", framework: "other" },
  server: {
    build: "node -e 0",
    start: "node -e 0",
    readyUrl: "http://127.0.0.1:1/",
    port: 1,
    env: {},
  },
  viewports: [{ name: "desktop", width: 800, height: 600 }],
  capture: {},
  checks: {},
  design: {},
  model: { provider: "anthropic", model: "unused" },
};

const project = (
  checks: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) => projectSchema.parse({ ...base, checks, ...extra });

const lines = (before: ReturnType<typeof project>, after: typeof before) =>
  loosenedProject(before, after).map(loosenedLine);

test("each kind of loosening is reported, and its tightening inverse is not", () => {
  const cases: Array<
    [Record<string, unknown>, Record<string, unknown>, string]
  > = [
    [
      { centeringTolerance: 1.5 },
      { centeringTolerance: 4 },
      "config loosened: checks.centeringTolerance 1.5 → 4",
    ],
    [{ minGap: 3 }, { minGap: 1 }, "config loosened: checks.minGap 3 → 1"],
    [
      {},
      { nativeScrollbar: { enabled: false } },
      "config loosened: checks.nativeScrollbar.enabled true → false",
    ],
    [
      {},
      { turnEnd: { failOn: "blocker" } },
      "config loosened: checks.turnEnd.failOn major → blocker",
    ],
    [
      {},
      { turnEnd: { enabled: false } },
      "config loosened: checks.turnEnd.enabled true → false",
    ],
    [
      { targetSize: { fine: 24 } },
      { targetSize: { fine: 16 } },
      "config loosened: checks.targetSize.fine 24 → 16",
    ],
  ];
  for (const [before, after, line] of cases) {
    expect(lines(project(before), project(after))).toEqual([line]);
    expect(lines(project(after), project(before))).toEqual([]);
  }
  expect(lines(project(), project({}, { agent: { hooks: false } }))).toEqual([
    "config loosened: agent.hooks true → false",
  ]);
  const [entry] = loosenedProject(
    project({ centeringTolerance: 1.5 }),
    project({ centeringTolerance: 4 }),
  );
  expect(entry?.rules).toEqual(["text-centering"]);
});

test("a default and the same value written out never differ", () => {
  const defaults = checksConfigSchema.parse({});
  expect(
    loosenedProject(
      project(),
      project({
        centeringTolerance: defaults.centeringTolerance,
        minGap: defaults.minGap,
        nativeScrollbar: { enabled: true },
        turnEnd: { failOn: "major", enabled: true },
      }),
    ),
  ).toEqual([]);
  // Off-by-default switches: writing them off is no change.
  expect(
    loosenedProject(project(), project({ bandEdges: { enabled: false } })),
  ).toEqual([]);
});

test("array entries: a looser scope, a new scope, a changed tolerance on the same component", () => {
  const scoped = (tolerance: number) => ({
    textCentering: { scopes: [{ name: "card", selector: ".card", tolerance }] },
  });
  const before = project(scoped(2));
  const looser = lines(before, project(scoped(6)));
  expect(looser).toEqual([
    "config loosened: checks.textCentering.scopes[0].tolerance 2 → 6",
  ]);
  expect(lines(project(scoped(6)), before)).toEqual([]);
  expect(lines(project(), before)).toEqual([
    "config loosened: checks.textCentering.scopes[0].tolerance (none) → 2",
  ]);
});

test("a section the base omits compares at the values its check runs with", () => {
  expect(
    lines(project(), project({ targetSize: { fine: 1, coarse: 1 } })),
  ).toEqual([
    "config loosened: checks.targetSize.fine 24 → 1",
    "config loosened: checks.targetSize.coarse 44 → 1",
  ]);
  expect(lines(project(), project({ targetSize: { fine: 30 } }))).toEqual([]);
  expect(
    lines(project(), project({ designDrift: { tolerance: { px: 4 } } })),
  ).toEqual(
    expect.arrayContaining([
      "config loosened: checks.designDrift.tolerance.px 1 → 4",
      "config loosened: checks.designDrift.size.px 1 → 4",
    ]),
  );
  expect(
    lines(project(), project({ designDrift: { gap: { ratio: 0.5 } } })),
  ).toEqual(["config loosened: checks.designDrift.gap.ratio 0.15 → 0.5"]);
  // Absent, these checks do not run: adding one tightens.
  expect(
    lines(
      project(),
      project({
        primaryRegion: { selector: "main", minShare: 0.1 },
        bandEdges: { enabled: true, tolerance: 40 },
      }),
    ),
  ).toEqual([]);
  // One share and a per-viewport record compare viewport by viewport.
  expect(
    lines(
      project({ primaryRegion: { selector: "main", minShare: 0.6 } }),
      project({
        primaryRegion: { selector: "main", minShare: { desktop: 0.3 } },
      }),
    ),
  ).toEqual([
    "config loosened: checks.primaryRegion.minShare.desktop 0.6 → 0.3",
  ]);
});

test("raising every tolerance of one entry at once still matches it", () => {
  const component = (tolerance?: { ratio: number; px: number }) => ({
    components: [{ selector: ".btn", height: 40, tolerance }],
  });
  expect(
    lines(
      project(component({ ratio: 0.1, px: 2 })),
      project(component({ ratio: 0.9, px: 50 })),
    ),
  ).toEqual([
    "config loosened: checks.components[0].tolerance.ratio 0.1 → 0.9",
    "config loosened: checks.components[0].tolerance.px 2 → 50",
  ]);
  // No tolerance runs at the component default.
  expect(
    lines(project(component()), project(component({ ratio: 0.9, px: 50 }))),
  ).toEqual([
    "config loosened: checks.components[0].tolerance.ratio 0.15 → 0.9",
    "config loosened: checks.components[0].tolerance.px 1 → 50",
    // Written ratio and px resolve to looser; the default is tighter.
    "config loosened: checks.components[0].tolerance.mode tighter → looser",
  ]);
  const target = (tolerance: { ratio: number; px: number }) => ({
    spacingTargets: [{ within: ".row", gap: 8, tolerance }],
  });
  expect(
    lines(
      project(target({ ratio: 0.1, px: 1 })),
      project(target({ ratio: 0.5, px: 9 })),
    ),
  ).toHaveLength(2);
});

test("rules.json: new suppressions, lowered severities and widened matches", () => {
  const rules = (overrides: unknown[]) =>
    rulesSchema.parse({ version: 1, overrides });
  const suppress = {
    id: "brand",
    match: { rule: "idiom:contrast" },
    action: "suppress",
    reason: "brand colour",
  };
  const severity = (level: string) => ({
    id: "soft",
    match: { category: "target-size" },
    action: "severity",
    severity: level,
    reason: "dense tool",
  });
  expect(loosenedRules(rules([]), rules([suppress])).map(loosenedLine)).toEqual(
    ["config loosened: rules.json overrides[brand] (none) → suppress"],
  );
  expect(
    loosenedRules(rules([severity("major")]), rules([severity("minor")])).map(
      loosenedLine,
    ),
  ).toEqual([
    "config loosened: rules.json overrides[soft] severity major → severity minor",
  ]);
  expect(
    loosenedRules(rules([severity("minor")]), rules([severity("major")])),
  ).toEqual([]);
  expect(
    loosenedRules(
      rules([suppress]),
      rules([{ ...suppress, match: { category: "contrast" } }]),
    ).map((entry) => entry.path),
  ).toEqual(["overrides[brand].match"]);
  expect(loosenedRules(rules([suppress]), rules([]))).toEqual([]);
});

test("a new severity override counts only when it is below what its category reports", () => {
  const rules = (overrides: unknown[]) =>
    rulesSchema.parse({ version: 1, overrides });
  const override = (match: object, severity: string) => ({
    id: "o",
    match,
    action: "severity",
    severity,
    reason: "a considered call",
  });
  const added = (match: object, level: string) =>
    loosenedRules(rules([]), rules([override(match, level)])).map(loosenedLine);
  // target-size reports minor at most: major raises it.
  expect(added({ category: "target-size" }, "major")).toEqual([]);
  expect(added({ category: "target-size" }, "minor")).toEqual([]);
  expect(added({ category: "target-size" }, "info")).toEqual([
    "config loosened: rules.json overrides[o] (none) → severity info",
  ]);
  expect(added({ category: "contrast" }, "minor")).toEqual([
    "config loosened: rules.json overrides[o] (none) → severity minor",
  ]);
  // Declared surface kinds can promote these categories from minor to major.
  for (const category of ["line-length", "alarm-at-rest"]) {
    expect(added({ category }, "minor")).toEqual([
      "config loosened: rules.json overrides[o] (none) → severity minor",
    ]);
    expect(added({ category }, "major")).toEqual([]);
  }
  // No category: whatever it matches may be a blocker.
  expect(added({ rule: "idiom:minimum-target-size" }, "major")).toHaveLength(1);
  expect(added({ rule: "idiom:minimum-target-size" }, "blocker")).toEqual([]);
});

test("the category severity table matches docs/rules.md", () => {
  const order = ["info", "minor", "major", "blocker"];
  const documented: Record<string, string> = {};
  let id: string | undefined;
  for (const line of readFileSync("docs/rules.md", "utf8").split("\n")) {
    const heading = /^### `([^`]+)`/.exec(line);
    if (heading) {
      id = heading[1];
      continue;
    }
    const stated = /^- \*\*Severity:\*\* (.*)/.exec(line);
    if (stated?.[1] !== undefined && id !== undefined) {
      const text = stated[1];
      documented[id] = order
        .filter((level) => new RegExp(`\\b${level}\\b`).test(text))
        .at(-1) as string;
      id = undefined;
    }
  }
  expect(categoryMaxSeverity).toEqual(documented);
});

test("deleting an opt-in or declared section switches its rule off", () => {
  for (const [checks, line] of [
    [{ bandEdges: { enabled: true } }, "checks.bandEdges.enabled true → false"],
    [{ wordBreak: { enabled: true } }, "checks.wordBreak.enabled true → false"],
    [
      { primaryRegion: { selector: "main", minShare: 0.5 } },
      "checks.primaryRegion declared → (none)",
    ],
    [{ touchReachability: {} }, "checks.touchReachability declared → (none)"],
    [{ liveness: {} }, "checks.liveness declared → (none)"],
  ] as const) {
    expect(lines(project(checks), project())).toEqual([
      `config loosened: ${line}`,
    ]);
    expect(lines(project(), project(checks))).toEqual([]);
  }
});

test("a tolerance mode switched from tighter to looser is a loosening", () => {
  expect(
    lines(
      project(),
      project({ designDrift: { tolerance: { mode: "looser" } } }),
    ),
  ).toEqual(
    expect.arrayContaining([
      "config loosened: checks.designDrift.tolerance.mode tighter → looser",
      "config loosened: checks.designDrift.size.mode tighter → looser",
    ]),
  );
  expect(
    lines(project(), project({ designDrift: { gap: { mode: "looser" } } })),
  ).toEqual(["config loosened: checks.designDrift.gap.mode tighter → looser"]);
  const component = (mode: string) => ({
    components: [
      { selector: ".btn", height: 40, tolerance: { ratio: 0.1, px: 2, mode } },
    ],
  });
  expect(
    lines(project(component("tighter")), project(component("looser"))),
  ).toEqual([
    "config loosened: checks.components[0].tolerance.mode tighter → looser",
  ]);
  expect(
    lines(project(component("looser")), project(component("tighter"))),
  ).toEqual([]);
});

test("ratify keys are stable and specific to the change", () => {
  const entry = {
    file: ".idiom/project.json" as const,
    path: "checks.minGap",
    from: "3",
    to: "1",
    rules: ["adjacent-gap"],
  };
  expect(ratifyKey(entry)).toEqual(ratifyKey({ ...entry }));
  expect(ratifyKey(entry).findingId).toBe(
    "config:.idiom/project.json#checks.minGap",
  );
  expect(ratifyKey({ ...entry, to: "0" }).fingerprint).not.toBe(
    ratifyKey(entry).fingerprint,
  );
});

/** Numeric leaves of a zod schema, as dotted paths with `[]` and `*`. */
function numericLeaves(schema: unknown, path: string, out: Set<string>) {
  let current = schema as { _zod?: { def?: Record<string, unknown> } };
  for (let guard = 0; guard < 12; guard += 1) {
    const def = current?._zod?.def;
    if (
      def &&
      [
        "default",
        "prefault",
        "optional",
        "nullable",
        "readonly",
        "catch",
      ].includes(def.type as string)
    ) {
      current = def.innerType as typeof current;
      continue;
    }
    if (def?.type === "pipe") {
      current = def.in as typeof current;
      continue;
    }
    break;
  }
  const def = current?._zod?.def;
  if (!def) return;
  if (def.type === "object")
    for (const [key, child] of Object.entries(
      def.shape as Record<string, unknown>,
    ))
      numericLeaves(child, `${path}.${key}`, out);
  else if (def.type === "array") numericLeaves(def.element, `${path}[]`, out);
  else if (def.type === "union")
    for (const option of def.options as unknown[])
      numericLeaves(option, path, out);
  else if (def.type === "record")
    numericLeaves(def.valueType, `${path}.*`, out);
  else if (def.type === "number" || def.type === "int") out.add(path);
}

test("every numeric check setting is classified as a threshold or not", () => {
  const leaves = new Set<string>();
  numericLeaves(checksConfigSchema, "checks", leaves);
  expect(leaves.size).toBeGreaterThan(50);
  const classified = new Set([
    ...Object.keys(checkThresholds),
    ...notThresholds,
  ]);
  expect([...leaves].filter((leaf) => !classified.has(leaf))).toEqual([]);
  // No stale entries either.
  expect([...classified].filter((path) => !leaves.has(path))).toEqual([]);
  expect(
    Object.keys(checkThresholds).filter((path) => notThresholds.includes(path)),
  ).toEqual([]);
});

test("a commit reads as a person's unless it carries an agent trailer or a bot identity", () => {
  const person = {
    authorName: "Ada",
    authorEmail: "ada@example.com",
    committerName: "Ada",
    committerEmail: "ada@example.com",
    body: "Loosen the centring tolerance for the hero\n",
  };
  expect(commitByPerson(person)).toBe(true);
  for (const body of [
    "x\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n",
    "x\n\nco-authored-by: Codex <codex@openai.com>\n",
    "x\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n",
  ])
    expect(commitByPerson({ ...person, body })).toBe(false);
  expect(
    commitByPerson({
      ...person,
      authorName: "dependabot[bot]",
      authorEmail: "dependabot[bot]@users.noreply.github.com",
    }),
  ).toBe(false);
  expect(
    commitByPerson({ ...person, body: "Mention Claude in prose only\n" }),
  ).toBe(true);
});

test("the effective base is the newest person commit touching the file, else the base", async () => {
  const record = (sha: string, body: string) =>
    [sha, "A", "a@example.com", "A", "a@example.com", body].join("\0");
  const log = (records: string[]): GitRead =>
    (async (_cwd: string, args: string[]) =>
      args[0] === "log"
        ? records.map((entry) => `${entry}\x1e`).join("\n")
        : "") as GitRead;
  const agent = "x\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n";
  const options = {
    repository: "/r",
    base: "base",
    path: ".idiom/project.json",
  };
  expect(
    await effectiveBase({
      ...options,
      presumeAgent: false,
      git: log([record("newest", agent), record("person", "tune it\n")]),
    }),
  ).toBe("person");
  expect(
    await effectiveBase({
      ...options,
      presumeAgent: false,
      git: log([record("newest", agent)]),
    }),
  ).toBe("base");
  expect(
    await effectiveBase({
      ...options,
      presumeAgent: true,
      git: log([record("person", "tune it\n")]),
    }),
  ).toBe("base");
});

test("an added designDrift.allowConsole entry loosens; removing or narrowing one does not", () => {
  const allow = (...allowConsole: string[]) =>
    project({ designDrift: { allowConsole } });
  expect(lines(project(), allow("support.js"))).toEqual([
    "config loosened: checks.designDrift.allowConsole[0] (none) → support.js",
  ]);
  expect(lines(allow("support.js"), project())).toEqual([]);
  expect(lines(allow("support"), allow("support.js"))).toEqual([]);
});

test("removing stress from the gate is reported as configuration loosening", () => {
  const enabled = project({ stress: { gate: true, profiles: ["long-text"] } });
  for (const checks of [{}, { stress: { gate: false } }, { stress: {} }]) {
    expect(loosenedProject(enabled, project(checks))).toContainEqual(
      expect.objectContaining({ rules: ["stress"] }),
    );
  }
  expect(loosenedProject(project(), enabled)).toEqual([]);
});
