import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { lineLengthCheck } from "../src/checks/line-length.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import { type CheckTuple, deterministicCheckIds } from "../src/checks/types.js";
import { initProject } from "../src/commands/init.js";
import { proposeSurfaceKind } from "../src/flows/surface-kind.js";
import {
  applyRulesToDrafts,
  applySurfaceKindToDrafts,
  buildDeterministicDrafts,
  suppressFindingDrafts,
} from "../src/review/findings.js";
import { flowSchema } from "../src/schemas/flow.js";
import { checksConfigSchema } from "../src/schemas/project.js";
import { rulesSchema } from "../src/schemas/rules.js";
import {
  defaultSurfaceKind,
  resolveSurfaceKind,
  surfaceKindCountsLine,
  surfaceKindSeverities,
  surfaceKindSeverity,
} from "../src/surface-kind.js";
import { validateProject } from "../src/validation.js";
import { kindFlow } from "./surface-kind-support.js";

const webFlow = (extra: Record<string, unknown> = {}) => ({
  id: "f",
  title: "F",
  intent: [],
  setup: [],
  states: [
    { id: "home", description: "Home", url: "/", expect: {} },
    { id: "docs", description: "Docs", url: "/docs", expect: {} },
  ],
  ...extra,
});

const electronFlow = (extra: Record<string, unknown> = {}) => ({
  id: "desk",
  title: "Desk",
  intent: [],
  setup: [],
  target: {
    kind: "electron",
    launch: { executablePath: "/bin/app" },
    window: { title: "App" },
  },
  states: [{ id: "main", description: "Main", expect: {} }],
  ...extra,
});

describe("schema", () => {
  test("flow-level and state-level surfaceKind parse on web and Electron flows", () => {
    const web = flowSchema.parse(
      webFlow({
        surfaceKind: "operate",
        states: [
          {
            id: "home",
            description: "Home",
            url: "/",
            expect: {},
            surfaceKind: "persuade",
          },
        ],
      }),
    );
    expect(web.surfaceKind).toBe("operate");
    expect(web.states[0]?.surfaceKind).toBe("persuade");
    const desk = flowSchema.parse(
      electronFlow({
        surfaceKind: "read",
        states: [
          {
            id: "main",
            description: "Main",
            expect: {},
            surfaceKind: "operate",
          },
        ],
      }),
    );
    expect(desk.surfaceKind).toBe("read");
    expect(desk.states[0]?.surfaceKind).toBe("operate");
  });

  test("a manifest without the key parses exactly as before", () => {
    const parsed = flowSchema.parse(webFlow());
    expect("surfaceKind" in parsed).toBe(false);
    for (const state of parsed.states)
      expect("surfaceKind" in state).toBe(false);
  });
});

describe("idiom validate", () => {
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(
      directories
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  test("a bad kind names the file, the path and the allowed values", async () => {
    const directory = await mkdtemp(join(tmpdir(), "idiom-surface-kind-"));
    directories.push(directory);
    await initProject({ project: directory, yes: true });
    await writeFile(
      join(directory, ".idiom", "flows", "f.json"),
      JSON.stringify(webFlow({ surfaceKind: "marketing" })),
    );
    await expect(
      validateProject({ project: directory, flow: "f" }),
    ).rejects.toThrow(
      /\.idiom\/flows\/f\.json: surfaceKind: must be one of "persuade", "operate" or "read" \(got "marketing"\)/,
    );
    await writeFile(
      join(directory, ".idiom", "flows", "f.json"),
      JSON.stringify(
        webFlow({
          states: [
            {
              id: "home",
              description: "Home",
              url: "/",
              expect: {},
              surfaceKind: "marketing",
            },
          ],
        }),
      ),
    );
    await expect(
      validateProject({ project: directory, flow: "f" }),
    ).rejects.toThrow(
      /\.idiom\/flows\/f\.json: states\[0\]\.surfaceKind: must be one of "persuade", "operate" or "read"/,
    );
  });
});

describe("resolution", () => {
  test("state beats flow beats default", () => {
    const flow = flowSchema.parse(
      webFlow({
        surfaceKind: "persuade",
        states: [
          {
            id: "home",
            description: "Home",
            url: "/",
            expect: {},
          },
          {
            id: "docs",
            description: "Docs",
            url: "/docs",
            expect: {},
            surfaceKind: "read",
          },
        ],
      }),
    );
    expect(resolveSurfaceKind(flow, "docs")).toEqual({
      kind: "read",
      source: "state",
    });
    expect(resolveSurfaceKind(flow, "home")).toEqual({
      kind: "persuade",
      source: "flow",
    });
    const plain = flowSchema.parse(webFlow());
    expect(resolveSurfaceKind(plain, "home")).toEqual({
      kind: "operate",
      source: "default",
    });
  });

  test("a published flow defaults to persuade; Electron to operate", () => {
    const published = flowSchema.parse(
      webFlow({ kind: "published", pages: ["/"], states: [] }),
    );
    expect(defaultSurfaceKind(published)).toBe("persuade");
    expect(
      resolveSurfaceKind(published, published.states[0]?.id ?? ""),
    ).toEqual({ kind: "persuade", source: "default" });
    expect(defaultSurfaceKind(flowSchema.parse(electronFlow()))).toBe(
      "operate",
    );
  });

  test("a toggle combination inherits its base; from states keep their own", () => {
    const flow = flowSchema.parse(
      webFlow({
        states: [
          {
            id: "home",
            description: "Home",
            url: "/",
            expect: {},
            surfaceKind: "persuade",
          },
          {
            id: "menu",
            description: "Menu",
            from: "home",
            expect: {},
            surfaceKind: "operate",
          },
        ],
        toggles: { theme: { light: [], dark: [] } },
        toggleStates: ["home"],
      }),
    );
    const combination = flow.states.find((state) =>
      state.id.startsWith("home."),
    );
    expect(combination).toBeDefined();
    expect(resolveSurfaceKind(flow, combination?.id ?? "")).toEqual({
      kind: "persuade",
      source: "state",
    });
    expect(resolveSurfaceKind(flow, "menu").kind).toBe("operate");
  });

  test("an unknown state falls back to the flow", () => {
    const flow = kindFlow("home", "read");
    expect(resolveSurfaceKind(flow, "nowhere")).toEqual({
      kind: "read",
      source: "flow",
    });
  });
});

describe("severity table", () => {
  test("every row is a deterministic check and no cell is info", () => {
    for (const [rule, row] of Object.entries(surfaceKindSeverities)) {
      expect(deterministicCheckIds).toContain(rule);
      for (const severity of Object.values(row ?? {}))
        expect(severity).not.toBe("info");
    }
  });

  test("the table applies only to a declared kind", () => {
    expect(
      surfaceKindSeverity("alarm-at-rest", "minor", {
        kind: "operate",
        source: "flow",
      }),
    ).toBe("major");
    expect(
      surfaceKindSeverity("alarm-at-rest", "minor", {
        kind: "operate",
        source: "default",
      }),
    ).toBe("minor");
    expect(
      surfaceKindSeverity("contrast", "major", {
        kind: "read",
        source: "state",
      }),
    ).toBe("major");
  });
});

function lineTuple(): CheckTuple {
  return {
    flow: "f",
    state: "s",
    viewport: "desktop",
    width: 1440,
    height: 900,
    metadataPath: "m.json",
    artifactPaths: [],
    commit: "c",
    createdAt: "2026-10-25T00:00:00.000Z",
    observations: {
      version: 2,
      viewport: { width: 1440, height: 900 },
      document: {
        scrollWidth: 1440,
        scrollHeight: 900,
        clientWidth: 1440,
        clientHeight: 900,
      },
      elements: [],
      maskMembership: [],
      headings: [],
      tokens: { status: "not-configured" },
      lineLengths: {
        status: "ran",
        records: [
          {
            selector: "p.body",
            chars: 120,
            width: 840,
            charWidth: 7,
            lines: 3,
            text: "x",
          },
        ],
      },
    } as CheckTuple["observations"],
    axe: { violations: [] },
    console: [],
    mismatches: [],
  };
}

function lineDrafts() {
  const tuple = lineTuple();
  const { candidates } = lineLengthCheck.run({
    tuple,
    narrowViewport: false,
    config: checksConfigFrom(checksConfigSchema.parse({})),
  });
  return buildDeterministicDrafts({
    runId: "run",
    tuples: [tuple],
    entries: candidates.map((candidate) => ({
      tuple,
      candidate,
      checkOrder: 0,
    })),
  });
}

describe("precedence", () => {
  test("a rules.json severity override applied after the pass wins", () => {
    const flow = kindFlow("s", "read");
    const drafts = applySurfaceKindToDrafts(lineDrafts(), (state) =>
      resolveSurfaceKind(flow, state),
    );
    expect(drafts[0]?.finding.severity).toBe("major");
    expect(drafts[0]?.kindSeverity).toEqual({
      kind: "read",
      original: "minor",
      effective: "major",
    });
    const rules = rulesSchema.parse({
      version: 1,
      overrides: [
        {
          id: "quiet-lines",
          match: { category: "line-length" },
          action: "severity",
          severity: "info",
          reason: "Docs measure is decided elsewhere.",
        },
      ],
    });
    const { kept } = applyRulesToDrafts(drafts, rules);
    expect(kept[0]?.finding.severity).toBe("info");
  });

  test("the pass leaves fingerprints alone, so a rule-scope rejection still suppresses", () => {
    const before = lineDrafts();
    const flow = kindFlow("s", "read");
    const after = applySurfaceKindToDrafts(before, (state) =>
      resolveSurfaceKind(flow, state),
    );
    expect(after[0]?.finding.fingerprint).toBe(before[0]?.finding.fingerprint);
    const { kept, suppressed } = suppressFindingDrafts(after, [
      {
        at: "2026-11-30T00:00:00.000Z",
        commit: "c",
        findingId: before[0]?.finding.id ?? "",
        fingerprint: before[0]?.finding.fingerprint ?? "",
        decision: "reject",
        scope: "rule",
        actor: "human",
      },
    ]);
    expect(kept).toEqual([]);
    expect(suppressed).toHaveLength(1);
  });

  test("an undeclared kind changes nothing", () => {
    const before = lineDrafts();
    const flow = kindFlow("s");
    const after = applySurfaceKindToDrafts(before, (state) =>
      resolveSurfaceKind(flow, state),
    );
    expect(after).toEqual(before);
  });
});

describe("route proposals", () => {
  test("first matching rule wins", () => {
    expect(proposeSurfaceKind({ path: "/" }).kind).toBe("persuade");
    expect(proposeSurfaceKind({ path: "/pricing" }).kind).toBe("persuade");
    expect(proposeSurfaceKind({ path: "/docs/start" }).kind).toBe("read");
    expect(proposeSurfaceKind({ path: "/app/settings" }).kind).toBe("operate");
    expect(proposeSurfaceKind({ path: "/pricing", setup: "/login" })).toEqual({
      kind: "operate",
      reason: "behind sign-in",
    });
    expect(proposeSurfaceKind({ path: "/whatever" })).toEqual({
      kind: "operate",
      reason: "default",
    });
  });
});

describe("summary line", () => {
  test("prints counts only when a kind is declared", () => {
    expect(
      surfaceKindCountsLine([
        { state: "a", kind: "operate", source: "default" },
      ]),
    ).toBeUndefined();
    expect(
      surfaceKindCountsLine([
        { state: "a", kind: "operate", source: "flow" },
        { state: "b", kind: "read", source: "state" },
        { state: "c", kind: "operate", source: "flow" },
      ]),
    ).toBe("Surface kinds: operate ×2, read ×1");
  });
});
