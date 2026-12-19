import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { BaselineRecord } from "../src/baseline/schema.js";
import { run } from "../src/cli.js";
import { learnCommand } from "../src/commands/learn.js";
import { renderLearnList } from "../src/commands/learn-misses.js";
import type { IdentifiedDecision } from "../src/decisions/attribution.js";
import { appendDecision } from "../src/decisions/log.js";
import {
  coveringCheck,
  renderSilence,
  suppressionLayer,
} from "../src/learn/silence.js";
import { findingFingerprintIdentity } from "../src/review/fingerprint.js";
import {
  type LearnedEntry,
  learnedEntrySchema,
} from "../src/schemas/learned.js";
import {
  checksConfigSchema,
  legibilityOptions,
} from "../src/schemas/project.js";
import type { Rules } from "../src/schemas/rules.js";
import { keepInPlace } from "./kept-run-support.js";
import { storedRun, studioProject } from "./stored-run-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const runId = "2026-11-22T12-00-00-000Z";
const noTopology = async () => undefined;
const observation = "the panel button label sits below centre";

const blockButton = () =>
  readFile(
    join(import.meta.dirname, "fixtures/text-centering/block-button.html"),
    "utf8",
  );

/** The reported dogfood geometry: a 32px block button, 8px padding, 20px line. */
async function silenceProject(
  options: {
    content?: string;
    marks?: Array<{ purpose: "centering-scope"; selector: string }>;
    checks?: Record<string, unknown>;
  } = {},
) {
  const { project, commit } = await studioProject(directories);
  if (options.checks !== undefined) {
    const path = join(project, ".idiom", "project.json");
    const value = JSON.parse(await readFile(path, "utf8"));
    value.checks = { ...value.checks, ...options.checks };
    await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
  }
  await storedRun(project, runId, commit, [
    {
      state: "editor",
      html: "before.html",
      content: options.content ?? (await blockButton()),
      // Observed as capture would with these checks: their scans and marks.
      observe: {
        legibility: legibilityOptions(
          checksConfigSchema.parse(options.checks ?? {}),
        ),
        ...(options.marks === undefined ? {} : { marks: options.marks }),
      },
    },
  ]);
  return { project, commit };
}

async function learn(
  project: string,
  extra: Partial<Parameters<typeof learnCommand>[0]> = {},
) {
  const written: string[] = [];
  const result = await learnCommand({
    project,
    state: "editor",
    from: runId,
    selectors: [".panel-button"],
    observation,
    yes: true,
    dependencies: { gitTopology: noTopology },
    write: (message) => written.push(message),
    ...extra,
  });
  if (!result.recorded) throw new Error("not recorded");
  return { result, written };
}

test("the dogfood case: text-centering caught the off-centre panel label", async () => {
  const { project } = await silenceProject();
  const { result, written } = await learn(project);
  expect(result.silence).toEqual({
    rule: "text-centering",
    reason: "reported",
    detail: expect.stringContaining(
      "reported as idiom:label-off-centre on #export: ",
    ),
  });
  expect(result.silence?.detail).toMatch(
    /sits \d+(\.\d+)?px below the vertical centre of its 32px box \(tolerance 1\.5px\)/,
  );
  const offset = Number(
    /sits (\d+(?:\.\d+)?)px below/.exec(result.silence?.detail ?? "")?.[1],
  );
  expect(offset).toBeGreaterThan(1.5);
  expect(
    written.some((line) =>
      line.startsWith("Why Idiom missed it: text-centering caught it — "),
    ),
  ).toBe(true);
  // The confirmed diff and the record carry the explanation.
  const lines = (
    await readFile(join(project, ".idiom", "learned.jsonl"), "utf8")
  )
    .trim()
    .split("\n");
  const recorded = learnedEntrySchema.parse(JSON.parse(lines.at(-1) ?? ""));
  expect(recorded.silence).toEqual(result.silence);
  expect(written.join("\n")).toContain('"silence"');
});

test("learn --from a kept build run places and explains it as a local run", async () => {
  const { project } = await silenceProject();
  await keepInPlace(project, runId);
  const { result } = await learn(project);
  expect(result.silence).toMatchObject({
    rule: "text-centering",
    reason: "reported",
  });
});

test("a learned centring law's looser tolerance keeps the label within tolerance", async () => {
  const { project } = await silenceProject({
    checks: {
      textCentering: {
        scopes: [{ name: "Panel labels", selector: ".panel", tolerance: 4 }],
      },
    },
    marks: [{ purpose: "centering-scope", selector: ".panel" }],
  });
  const { result } = await learn(project);
  expect(result.silence?.reason).toBe("within-tolerance");
  expect(result.silence?.detail).toContain(
    'within the 4px tolerance from learned law "Panel labels" in .panel',
  );
});

test("a rule-scope decision removes the reported label", async () => {
  const { project, commit } = await silenceProject();
  const identity = findingFingerprintIdentity({
    category: "text-centering",
    flow: "studio-lab",
    state: "editor",
    rule: "idiom:label-off-centre",
    selectorHint: "#export",
  });
  await appendDecision({
    projectDirectory: project,
    finding: { id: "finding-panel", fingerprint: identity.fingerprint, commit },
    decision: "reject",
    scope: "rule",
    reason: "panel buttons are fine",
  });
  const { result, written } = await learn(project);
  expect(result.silence?.reason).toBe("removed");
  expect(result.silence?.detail).toMatch(
    /^removed by a rule-scope decision on finding-panel \(.+, line 1 of \.idiom\/decisions\.jsonl\)$/,
  );
  expect(written).toContain(
    `Why Idiom missed it: text-centering reported it, then it was ${result.silence?.detail}`,
  );
});

test("--fail-on major removes a minor label finding at the gate", async () => {
  const { project } = await silenceProject();
  const { result } = await learn(project, { failOn: "major" });
  expect(result.silence).toEqual({
    rule: "text-centering",
    reason: "removed",
    detail:
      "removed by gate filtering: --fail-on major counts major and above; this finding is minor",
  });
});

test("a wrapping label is skipped as multi-line", async () => {
  const content = (await blockButton())
    .replace("height: 32px;", "")
    .replace(">Export<", ">Export these selected layers as images<")
    .replace("width: 280px", "width: 120px");
  const { project } = await silenceProject({ content });
  const { result } = await learn(project);
  expect(result.silence?.reason).toBe("skipped");
  expect(result.silence?.detail).toMatch(/the label wraps to \d+ lines/);
});

test("a selector that matches nothing in the capture could not be looked at", async () => {
  const { project } = await silenceProject();
  const { result } = await learn(project, { selectors: [".nowhere"] });
  expect(result.silence).toEqual({
    rule: "text-centering",
    reason: "not-captured",
    detail: `.nowhere matches nothing in editor @ desktop of run ${runId}`,
  });
});

test("an observation no deterministic check covers says so", async () => {
  const { project } = await silenceProject();
  const { result, written } = await learn(project, {
    observation: "section headers feel heavy",
  });
  expect(result.silence).toEqual({
    reason: "no-covering-check",
    detail:
      "no deterministic check covers this observation; it is recorded for the model reviewer",
  });
  expect(written).toContain(
    "Why Idiom missed it: no deterministic check covers this observation; it is recorded for the model reviewer",
  );
});

test("a covering check without per-element detail does not guess", async () => {
  const { project } = await silenceProject({
    checks: { controlGap: { enabled: true } },
  });
  const { result } = await learn(project, {
    observation: "nothing in a toolbar sits closer than 4px",
  });
  expect(result.silence).toEqual({
    rule: "control-gap",
    reason: "no-skip-detail",
    detail: "not reported by control-gap (no skip detail available)",
  });
});

test("no element named: no explanation", async () => {
  const { project } = await silenceProject();
  const { result, written } = await learn(project, {
    selectors: undefined,
    ruling: true,
  });
  expect(result.silence).toBeUndefined();
  expect(written.some((line) => line.startsWith("Why Idiom"))).toBe(false);
});

test("learn --json --yes prints only JSON carrying silence", async () => {
  const { project } = await silenceProject();
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await run(
    [
      "node",
      "idiom",
      "learn",
      observation,
      "--project",
      project,
      "--from",
      runId,
      "--state",
      "editor",
      "--selector",
      ".panel-button",
      "--json",
      "--yes",
    ],
    {
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
      learn: { gitTopology: noTopology },
    },
  );
  expect(code).toBe(0);
  const payload = JSON.parse(stdout.join(""));
  expect(payload.silence).toMatchObject({
    rule: "text-centering",
    reason: "reported",
  });
  expect(stderr.join("")).toContain("Why Idiom missed it:");
});

test("learn --json without --yes, and --fail-on outside an observation, are refused", async () => {
  const { project } = await silenceProject();
  const attempt = async (args: string[]) => {
    const stderr: string[] = [];
    const code = await run(["node", "idiom", "learn", ...args], {
      stdout: () => undefined,
      stderr: (message) => stderr.push(message),
      learn: { gitTopology: noTopology },
    });
    return { code, stderr: stderr.join("") };
  };
  const json = await attempt([
    observation,
    "--project",
    project,
    "--state",
    "editor",
    "--json",
  ]);
  expect(json.code).not.toBe(0);
  expect(json.stderr).toContain("--json records without prompting; pass --yes");
  const failOn = await attempt([
    "--list",
    "--project",
    project,
    "--fail-on",
    "major",
  ]);
  expect(failOn.code).not.toBe(0);
  expect(failOn.stderr).toContain(
    "--fail-on applies only when recording an observation",
  );
});

test("learn --list shows the silence of open misses only", () => {
  const entry = learnedEntrySchema.parse({
    version: 1,
    id: "learned-1",
    recordedAt: "2026-11-22T12:00:00.000Z",
    flow: "studio-lab",
    state: "editor",
    observation,
    kind: "ruling",
    target: { file: "DESIGN.md", rulingId: "ruling-1" },
    entry: { id: "ruling-1", wording: "x" },
    silence: {
      rule: "text-centering",
      reason: "within-tolerance",
      detail: "2px below",
    },
  });
  const summary = {
    logged: 1,
    covered: 0,
    open: 1,
    rules: 0,
    fixtures: 0,
  };
  const listed = (status: Record<string, unknown>) =>
    renderLearnList(
      {
        statuses: [{ entry, state: "matched", ...status }],
        summary,
      } as unknown as Parameters<typeof renderLearnList>[0],
      new Date("2026-11-23T00:00:00.000Z"),
    );
  expect(listed({ status: "open", coverage: "open" })).toContain(
    "\n    Why Idiom missed it: text-centering measured it within tolerance — 2px below",
  );
  expect(
    listed({
      status: "covered",
      coverage: "rule",
      via: "mark",
      by: "rule",
      at: "2026-11-22",
    }),
  ).not.toContain("Why Idiom missed it");
});

test("the silence schema rejects an unknown reason", () => {
  const base = {
    version: 1,
    id: "learned-1",
    recordedAt: "2026-11-22T12:00:00.000Z",
    flow: "f",
    state: "s",
    observation: "o",
    kind: "ruling",
    target: { file: "DESIGN.md" },
    entry: null,
  };
  expect(
    learnedEntrySchema.safeParse({
      ...base,
      silence: { reason: "skipped", detail: "x" },
    }).success,
  ).toBe(true);
  expect(
    learnedEntrySchema.safeParse({
      ...base,
      silence: { reason: "ignored", detail: "x" },
    }).success,
  ).toBe(false);
});

// Pure layers: no browser.
const finding = {
  category: "text-centering",
  rule: "idiom:label-off-centre",
  severity: "minor",
  flow: "studio-lab",
  state: "editor",
  viewport: "desktop",
};
const decision = (
  fingerprint: string,
  verdict: "accept" | "reject",
  line: number,
): IdentifiedDecision =>
  ({
    source: { line, sha256: "0" },
    record: {
      at: `2026-11-2${line}T00:00:00.000Z`,
      commit: "c",
      findingId: `finding-${line}`,
      fingerprint,
      decision: verdict,
      scope: "rule",
    },
  }) as unknown as IdentifiedDecision;
const rules = (match: Record<string, string>): Rules => ({
  version: 1,
  overrides: [{ id: "quiet", match, action: "suppress", reason: "noise" }],
});
const baseline = (fingerprint: string, aliases: string[] = []) => ({
  record: {
    commit: "a".repeat(40),
    recordedAt: "2026-11-01T00:00:00.000Z",
    idiomVersion: "0.24.1",
    configHash: `sha256:${"0".repeat(64)}`,
    tuples: [
      {
        state: "editor",
        viewport: "desktop",
        findings: [
          {
            fingerprint,
            aliases,
            category: "text-centering",
            rule: "idiom:label-off-centre",
            severity: "minor",
            selector: "#export",
          },
        ],
      },
    ],
  } as BaselineRecord,
  tupleKey: "editor/desktop",
});

test("suppression layers apply in review's order", () => {
  const none: Rules = { version: 1, overrides: [] };
  // Rule override wins over a decision.
  expect(
    suppressionLayer({
      identities: ["aa"],
      finding,
      rules: rules({ rule: "idiom:label-off-centre" }),
      decisions: [decision("aa", "reject", 1)],
    })?.detail,
  ).toBe("removed by rule override quiet in .idiom/rules.json (noise)");
  // A decision wins over the baseline.
  expect(
    suppressionLayer({
      identities: ["aa"],
      finding,
      rules: none,
      decisions: [decision("aa", "reject", 2)],
      baseline: baseline("aa"),
    })?.detail,
  ).toMatch(/^removed by a rule-scope decision on finding-2 /);
  // Accepting after rejecting restores it.
  expect(
    suppressionLayer({
      identities: ["aa"],
      finding,
      rules: none,
      decisions: [decision("aa", "reject", 1), decision("aa", "accept", 2)],
    }),
  ).toBeUndefined();
  // The baseline matches through an alias.
  expect(
    suppressionLayer({
      identities: ["bb", "aa"],
      finding,
      rules: none,
      decisions: [],
      baseline: baseline("cc", ["aa"]),
    })?.detail,
  ).toBe(
    `removed by the recorded baseline at ${"a".repeat(12)}: pre-existing as idiom:label-off-centre on #export; checks against a baseline report new findings only`,
  );
  // The gate only with --fail-on.
  const gate = (failOn?: "major" | "minor") =>
    suppressionLayer({
      identities: ["aa"],
      finding,
      rules: none,
      decisions: [],
      failOn,
    });
  expect(gate("major")?.reason).toBe("removed");
  expect(gate("minor")).toBeUndefined();
  expect(gate()).toBeUndefined();
});

test("the covering check comes from the kind, the law, or centring words", () => {
  const subject = (fields: Partial<LearnedEntry>) =>
    ({
      kind: "ruling",
      target: { file: "DESIGN.md" },
      observation: "",
      ...fields,
    }) as LearnedEntry;
  expect(
    coveringCheck(
      subject({
        kind: "law",
        target: { file: ".idiom/project.json", check: "control-gap" },
      }),
    ),
  ).toBe("control-gap");
  expect(coveringCheck(subject({ kind: "component" }))).toBe("component-size");
  expect(
    coveringCheck(subject({ observation: "the save label is off-centre" })),
  ).toBe("text-centering");
  expect(
    coveringCheck(
      subject({
        observation: "the toolbar buttons are not centred in the toolbar",
      }),
    ),
  ).toBe("toolbar-layout");
  expect(
    coveringCheck(subject({ observation: "section headers feel heavy" })),
  ).toBeUndefined();
});

test("renderSilence phrases each reason", () => {
  expect(
    renderSilence({ rule: "text-centering", reason: "unpainted", detail: "x" }),
  ).toBe("Why Idiom missed it: text-centering skipped it as unpainted — x");
  expect(
    renderSilence({
      rule: "control-gap",
      reason: "no-skip-detail",
      detail: "not reported by control-gap (no skip detail available)",
    }),
  ).toBe(
    "Why Idiom missed it: control-gap — not reported by control-gap (no skip detail available)",
  );
});
