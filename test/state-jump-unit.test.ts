import { describe, expect, test } from "vitest";
import { observationArtifactSchema } from "../src/checks/artifact-schema.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import {
  linkedCounterparts,
  stateJumpCheck,
  stateJumps,
} from "../src/checks/state-jump.js";
import type {
  CheckTuple,
  ObservedElementV2,
  PendingPhase,
  Rect,
  SelectorMark,
} from "../src/checks/types.js";
import { buildDeterministicDrafts } from "../src/review/findings.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";
import { signalElement } from "./signal-element-support.js";

function control(
  selector: string,
  name: string,
  rect: Partial<Rect> = {},
  extra: Partial<Omit<ObservedElementV2, "signals" | "styles">> = {},
  role = "button",
): ObservedElementV2 {
  return signalElement(selector, {
    tag: role === "link" ? "a" : "button",
    interactive: true,
    rect: { x: 0, y: 0, width: 28, height: 28, ...rect },
    ancestorSelectors: ["header", "body"],
    signals: { role, name },
    ...extra,
  });
}

function state(
  id: string,
  elements: ObservedElementV2[],
  extra: Partial<CheckTuple> = {},
  marks?: SelectorMark[],
): CheckTuple {
  return {
    ...invariantTuple({
      ...invariantObservations(),
      elements,
      ...(marks === undefined ? {} : { selectorMarks: marks }),
    }),
    state: id,
    ...extra,
  };
}

const run = (tuple: CheckTuple, tuples: CheckTuple[]) =>
  stateJumpCheck.run({
    tuple,
    tuples,
    narrowViewport: false,
    config: checksConfigFrom(),
  });

const nav = [
  control("#projects", "Projects", { x: 100, y: 12, width: 80, height: 28 }),
  control("#reports", "Reports", { x: 190, y: 12, width: 80, height: 28 }),
];

describe("pairing", () => {
  const editor = state("editor", nav);
  const drawer = state("drawer", nav, { from: "editor" });
  test("a from state pairs with its source", () => {
    expect(linkedCounterparts(drawer, [editor, drawer])).toEqual({
      linked: true,
      before: [editor],
      missing: [],
    });
  });

  test("an unlinked state is not applicable", () => {
    expect(run(editor, [editor, drawer]).coverage).toMatchObject({
      status: "not-applicable",
      reason: "state is not linked to another captured state (from or toggles)",
    });
  });

  test("an unhealthy or absent counterpart is skipped with its name", () => {
    const failed = { ...editor, failure: { stage: "load", message: "x" } };
    expect(run(drawer, [failed, drawer]).coverage).toMatchObject({
      status: "skipped",
      reason: expect.stringContaining('"editor"'),
    });
    expect(run(drawer, [drawer]).coverage.status).toBe("skipped");
    const mismatched = {
      ...editor,
      mismatches: [{ kind: "status", expected: "200", actual: "500" }],
    } as unknown as CheckTuple;
    expect(run(drawer, [mismatched, drawer]).coverage.status).toBe("skipped");
  });

  test("other viewports and schemes are not paired", () => {
    const phone = state("editor", nav, { viewport: "phone" });
    const light = state("editor", nav, { colorScheme: "light" });
    expect(linkedCounterparts(drawer, [phone, light, drawer])).toEqual({
      linked: true,
      before: [],
      missing: ["editor"],
    });
  });

  const combo = (
    label: string,
    options: Record<string, string>,
    extra: Partial<CheckTuple> = {},
  ) =>
    state(`editor.${label}`, nav, {
      combination: label,
      combinationBase: "editor",
      combinationOptions: options,
      ...extra,
    });

  test("a combination pairs with its base, ignoring its inherited from", () => {
    const source = state("home", nav);
    const narrow = combo(
      "panel=narrow,theme=a",
      { panel: "narrow", theme: "a" },
      {
        from: "home",
      },
    );
    expect(linkedCounterparts(narrow, [source, editor, narrow])).toEqual({
      linked: true,
      before: [editor],
      missing: [],
    });
  });

  test("combinations differing in exactly one toggle pair once", () => {
    const a = combo("panel=narrow,theme=a", { panel: "narrow", theme: "a" });
    const b = combo("panel=wide,theme=a", { panel: "wide", theme: "a" });
    const c = combo("panel=wide,theme=b", { panel: "wide", theme: "b" });
    const all = [editor, a, b, c];
    const sources = (tuple: CheckTuple) => {
      const linked = linkedCounterparts(tuple, all);
      return linked.linked ? linked.before.map((other) => other.state) : [];
    };
    expect(sources(a)).toEqual(["editor"]);
    // b is later than a and differs in one toggle.
    expect(sources(b)).toEqual(["editor", a.state]);
    // c differs from a in two toggles: not paired.
    expect(sources(c)).toEqual(["editor", b.state]);
  });
});

describe("matching and thresholds", () => {
  test("a resized trigger fires once, with both boxes and both tuples", () => {
    const before = state("editor", [
      control("#logo", "Home", { x: 16, y: 12, width: 28, height: 28 }),
      control(
        "#logo-img",
        "Home logo",
        { x: 16, y: 12, width: 28, height: 28 },
        {
          tag: "img",
          interactive: false,
          ancestorSelectors: ["#logo", "header", "body"],
        },
        "img",
      ),
      ...nav,
    ]);
    const after = state(
      "editor.drawer",
      [
        control("button.logo.compact", "Home", {
          x: 24,
          y: 14,
          width: 24,
          height: 24,
        }),
        control(
          "#logo-img",
          "Home logo",
          { x: 24, y: 14, width: 24, height: 24 },
          {
            tag: "img",
            interactive: false,
            ancestorSelectors: ["button.logo.compact", "header", "body"],
          },
          "img",
        ),
        ...nav,
      ],
      { from: "editor" },
    );
    const result = run(after, [before, after]);
    expect(result.coverage.status).toBe("ran");
    expect(result.candidates).toHaveLength(1);
    const [finding] = result.candidates;
    expect(finding).toMatchObject({
      rule: "idiom:state-jump",
      severity: "minor",
      selectorHint: "button.logo.compact",
      evidenceTuples: [before, after],
    });
    expect(finding?.explanation).toContain(
      'The button "Home" moves 8px right and 2px down and shrinks from 28×28 to 24×24 between "editor" and "editor.drawer"',
    );
    expect(finding?.explanation).toContain("before x 16, y 12, 28×28");
    expect(finding?.explanation).toContain("after x 24, y 14, 24×24");
    expect(finding?.verification).toMatchObject({
      check: "state-jump",
      params: {
        before: { state: "editor", rect: { x: 16, width: 28 } },
        after: { state: "editor.drawer", rect: { x: 24, width: 24 } },
        delta: { dx: 8, dy: 2, dw: -4, dh: -4 },
        toleranceCssPx: 1,
      },
    });
  });

  test("1px is tolerated and 1.5px is reported", () => {
    const at = (x: number) => state("s", [control("#a", "A", { x }), ...nav]);
    const before = at(10);
    expect(stateJumps(before, at(11))).toEqual([]);
    expect(stateJumps(before, at(11.5))).toHaveLength(1);
  });

  test("an ambiguous name falls back to a stable selector, never an nth- path", () => {
    const before = state("a", [
      control("#first", "Edit", { x: 0 }),
      control("#second", "Edit", { x: 50 }),
      control("div > button:nth-of-type(3)", "", { x: 100 }),
    ]);
    const after = state("b", [
      control("#first", "Edit", { x: 0 }),
      control("#second", "Edit", { x: 70 }),
      control("div > button:nth-of-type(3)", "", { x: 140 }),
    ]);
    const jumps = stateJumps(before, after);
    if ("reason" in jumps) throw new Error(jumps.reason);
    expect(jumps.map((jump) => jump.after.element.selector)).toEqual([
      "#second",
    ]);
  });

  test("a renamed trigger matches by its stable selector", () => {
    const before = state("a", [control("#menu", "Open menu", { x: 10 })]);
    const after = state("b", [control("#menu", "Close menu", { x: 10.5 })]);
    expect(stateJumps(before, after)).toEqual([]);
    const moved = state("b", [control("#menu", "Close menu", { x: 20 })]);
    expect(stateJumps(before, moved)).toHaveLength(1);
  });

  test("a role change leaves the element unmatched", () => {
    const before = state("a", [control("#go", "Go", { x: 0 })]);
    const after = state("b", [
      control("#go-link", "Go", { x: 40 }, {}, "link"),
    ]);
    expect(stateJumps(before, after)).toEqual([]);
  });
});

describe("frame offset", () => {
  const page = (dy: number, fixed = false) =>
    state("s", [
      control("#menu", "Menu", { x: 8, y: fixed ? 8 : 8 + dy }),
      control("#a", "A", { y: 100 + dy }),
      control("#b", "B", { y: 140 + dy }),
      control("#c", "C", { y: 180 + dy }),
      control("#d", "D", { y: 220 + dy }),
    ]);

  test("a uniformly scrolled page reports nothing", () => {
    expect(stateJumps(page(0), page(-300))).toEqual([]);
  });

  test("fixed chrome over scrolled content reports nothing", () => {
    expect(stateJumps(page(0, true), page(-300, true))).toEqual([]);
  });

  const scrolled = (tuple: CheckTuple, scrollY: number): CheckTuple => {
    const observations = tuple.observations;
    if (observations?.version !== 2) throw new Error("v2");
    return {
      ...tuple,
      observations: {
        ...observations,
        document: { ...observations.document, scrollX: 0, scrollY },
      },
    };
  };

  test("a recorded scroll separates scrolled content from a real jump", () => {
    // Fixed menu, content scrolled 300px; #b also moved 20px in the page.
    const before = scrolled(page(0, true), 0);
    const elements =
      page(-300, true).observations?.version === 2
        ? (page(-300, true).observations as { elements: ObservedElementV2[] })
            .elements
        : [];
    const after = scrolled(
      state(
        "s",
        elements.map((element) =>
          element.selector === "#b"
            ? { ...element, rect: { ...element.rect, y: element.rect.y + 20 } }
            : element,
        ),
      ),
      300,
    );
    const jumps = stateJumps(before, after);
    if ("reason" in jumps) throw new Error(jumps.reason);
    expect(jumps.map((jump) => [jump.after.element.selector, jump.dy])).toEqual(
      [["#b", 20]],
    );
  });

  test("a recorded zero scroll keeps a push that the estimate would absorb", () => {
    const before = scrolled(page(0, true), 0);
    const after = scrolled(page(120, true), 0);
    const jumps = stateJumps(before, after);
    if ("reason" in jumps) throw new Error(jumps.reason);
    expect(jumps).toHaveLength(4);
  });
});

describe("grouping and intended changes", () => {
  test("elements pushed together are one finding", () => {
    const list = (dy: number) => [
      control("#a", "A", { y: 100 + dy }),
      control("#b", "B", { y: 140 + dy }),
      control("#c", "C", { y: 180 + dy }),
      control("#d", "D", { y: 220 + dy }),
    ];
    const header = [
      control("#h1", "H1", { y: 0 }),
      control("#h2", "H2", { y: 0, x: 40 }),
      control("#h3", "H3", { y: 0, x: 80 }),
      control("#h4", "H4", { y: 0, x: 120 }),
      control("#h5", "H5", { y: 0, x: 160 }),
    ];
    const before = state("closed", [...header, ...list(0)]);
    const after = state("open", [...header, ...list(120)], { from: "closed" });
    const result = run(after, [before, after]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.explanation).toMatch(
      /^4 elements \("A", "B", "C", …\) move together 120px down between "closed" and "open"/,
    );
  });

  test("jump-ok marks on either side, or on an ancestor, suppress", () => {
    const before = state("a", [control("#side", "Side", { width: 200 })]);
    const after = state("b", [
      control(
        "#side",
        "Side",
        { width: 64 },
        {
          ancestorSelectors: ["#rail", "body"],
        },
      ),
    ]);
    expect(stateJumps(before, after)).toHaveLength(1);
    const mark = (selector: string, matches: string[]): SelectorMark[] => [
      { purpose: "jump-ok", selector, matches },
    ];
    const ownMarked = state(
      "b",
      after.observations?.version === 2 ? after.observations.elements : [],
      {},
      mark("#side", ["#side"]),
    );
    expect(stateJumps(before, ownMarked)).toEqual([]);
    const ancestorMarked = state(
      "b",
      after.observations?.version === 2 ? after.observations.elements : [],
      {},
      mark("#rail", ["#rail"]),
    );
    expect(stateJumps(before, ancestorMarked)).toEqual([]);
    const beforeMarked = state(
      "a",
      before.observations?.version === 2 ? before.observations.elements : [],
      {},
      mark("#side", ["#side"]),
    );
    expect(stateJumps(beforeMarked, after)).toEqual([]);
  });

  test("jump-ok selector marks parse in the observation schema", () => {
    expect(
      observationArtifactSchema.safeParse({
        ...invariantObservations(),
        selectorMarks: [
          { purpose: "jump-ok", selector: "#side", matches: ["#side"] },
        ],
      }).success,
    ).toBe(true);
  });
});

describe("pending phase", () => {
  const save = (width: number) =>
    control("#save", "Save", { x: 100, y: 300, width, height: 32 });
  const name = (width: number) =>
    control(
      "#name",
      "Name",
      { x: 100, y: 200, width, height: 32 },
      {},
      "textbox",
    );
  const rest = state("form", [save(80), name(200), ...nav]);
  const shots = { "2": "flow/form.saved/desktop/pending-2.png" };
  const restShots = {
    "1": "flow/form.saved/desktop/pending-1-rest.png",
    "2": "flow/form.saved/desktop/pending-2-rest.png",
  };
  /** A `from` state whose own observation and pending phases are given. */
  const submitted = (
    responded: ObservedElementV2[],
    phases: PendingPhase[] | { legacy: PendingPhase },
    extra: Partial<CheckTuple> = {},
  ): CheckTuple => {
    const tuple = state("form.saved", responded, {
      from: "form",
      screenshotPath: "flow/form.saved/desktop/screenshot.png",
      pendingScreenshots: shots,
      pendingRestScreenshots: restShots,
      ...extra,
    });
    if (tuple.observations?.version !== 2) throw Error("fixture");
    return {
      ...tuple,
      observations: {
        ...tuple.observations,
        ...("legacy" in phases
          ? { pendingPhase: phases.legacy }
          : { pendingPhases: phases }),
      },
    };
  };
  const observed = (
    elements: ObservedElementV2[],
    step: Partial<PendingPhase> = {},
  ): PendingPhase => ({
    status: "observed",
    stepIndex: 2,
    requests: [{ method: "POST", path: "/api/save" }],
    action: "click",
    selector: "#save",
    primary: true,
    screenshot: "pending-2.png",
    observation: { ...invariantObservations(), elements },
    // The page just before the step: by default, the source's own page.
    rest: {
      ...invariantObservations(),
      elements: [save(80), name(200), ...nav],
    },
    ...(step as object),
  });

  test("a busy label is reported against rest with the pending screenshot as evidence", () => {
    // Pending-phase fingerprints are unchanged by the wording: an old
    // decision on this finding still applies.
    const transient = submitted(
      [save(80), name(200), ...nav],
      [observed([save(112), name(200), ...nav])],
    );
    const [only] = run(transient, [rest, transient]).candidates;
    if (only === undefined) throw Error("expected a pending finding");
    const [draft] = buildDeterministicDrafts({
      runId: "x",
      entries: [{ tuple: transient, candidate: only, checkOrder: 0 }],
    });
    expect(draft?.finding.fingerprint).toBe(
      "2cb795ef277c0629f5ce2019b4b2b45c4cb3382734646dffccedf3770fdae7b8",
    );
    // Pending: "Saving…" widens the button. Responded: it grows taller.
    const after = submitted(
      [
        control("#save", "Save", { x: 100, y: 300, width: 80, height: 48 }),
        name(200),
      ],
      [observed([save(112), name(200), ...nav])],
    );
    const result = run(after, [rest, after]);
    expect(result.coverage).toEqual({ check: "state-jump", status: "ran" });
    expect(result.candidates.map((c) => c.fingerprintHint)).toEqual([
      // Unchanged for the responded phase.
      "idiom:state-jump|form|form.saved|button|save",
      "idiom:state-jump|form|form.saved#pending|button|save",
    ]);
    const pending = result.candidates[1];
    // The submit's wording is the single-phase wording, byte for byte.
    expect(pending?.explanation).toBe(
      'The button "Save" grows from 80×32 to 112×32 between the page just before step 2 (click on #save) and "form.saved" while its request is pending (before x 100, y 300, 80×32; after x 100, y 300, 112×32). An element present in both states should stay put unless the change is intended.',
    );
    expect(pending?.acceptance?.[0]).toContain(
      'on the page just before step 2 (click on #save) and in "form.saved" while its request is pending',
    );
    expect(pending?.verification?.params).toMatchObject({
      phase: "pending",
      baseline: "step-rest",
      stepIndex: 2,
      delta: { dw: 32, dh: 0 },
    });
    expect(pending?.verification?.params).not.toHaveProperty("step");
    // The before picture is the page the boxes were measured on; the
    // source keeps its name, so the fingerprint holds.
    expect(pending?.evidenceTuples?.[0]?.screenshotPath).toBe(restShots["2"]);
    expect(pending?.evidenceTuples?.[0]?.state).toBe("form");
    expect(pending?.evidenceTuples?.[1]?.screenshotPath).toBe(shots["2"]);
    // Older captures: the source's screenshot stands in, and says so.
    const old = submitted(
      [save(80), name(200), ...nav],
      [observed([save(112), name(200), ...nav])],
      { pendingRestScreenshots: undefined },
    );
    const fallback = run(old, [rest, old]);
    expect(fallback.candidates[0]?.fingerprintHint).toBe(
      "idiom:state-jump|form|form.saved#pending|button|save",
    );
    expect(fallback.candidates[0]?.evidenceTuples?.[0]).toBe(rest);
    expect(fallback.coverage.reason).toBe(
      "pending phase (step 2): rest screenshot unavailable: not captured; recapture the flow; the source's screenshot stands in",
    );
    expect(result.candidates[0]?.verification?.params).not.toHaveProperty(
      "phase",
    );
    expect(result.candidates[0]?.evidenceTuples?.[1]?.screenshotPath).toBe(
      "flow/form.saved/desktop/screenshot.png",
    );
  });

  test("an earlier step's phase has its own fingerprint and wording; shared and lasting jumps are reported once", () => {
    const after = submitted(
      // Responded: the name field stays 240 wide (a lasting change).
      [save(80), name(240), ...nav],
      [
        // The fill widens the name field (lasting) and the button (busy).
        observed([save(112), name(240), ...nav], {
          stepIndex: 1,
          action: "fill",
          selector: "#name",
          primary: false,
          screenshot: undefined,
        }),
        // The submit shows the same busy button again.
        observed([save(112), name(240), ...nav]),
      ],
    );
    const result = run(after, [rest, after]);
    expect(result.candidates.map((c) => c.fingerprintHint)).toEqual([
      "idiom:state-jump|form|form.saved|textbox|name",
      // The busy button: claimed by the primary phase, not the fill's.
      "idiom:state-jump|form|form.saved#pending|button|save",
    ]);
    // Without its screenshot, the fill's phase says so.
    expect(result.coverage.reason).toBe(
      "pending phase (step 1): screenshot unavailable: not captured; recapture the flow; the finished state's screenshot stands in",
    );
    const fillOnly = submitted(
      [save(80), name(200), ...nav],
      [
        observed([save(112), name(200), ...nav], {
          stepIndex: 1,
          action: "fill",
          selector: "#name",
          primary: false,
        }),
      ],
      { pendingScreenshots: { "1": "flow/form.saved/desktop/pending-1.png" } },
    );
    const [fill] = run(fillOnly, [rest, fillOnly]).candidates;
    expect(fill?.fingerprintHint).toBe(
      "idiom:state-jump|form|form.saved#pending:fill:#name|button|save",
    );
    expect(fill?.explanation).toContain(
      'between the page just before step 1 (fill on #name) and "form.saved" while the request its fill on #name sent is pending',
    );
    expect(fill?.verification?.params).toMatchObject({
      stepIndex: 1,
      step: { action: "fill", selector: "#name" },
    });
    expect(fill?.evidenceTuples?.[1]?.screenshotPath).toBe(
      "flow/form.saved/desktop/pending-1.png",
    );
  });

  test("each phase compares with the page just before its own step", () => {
    // Step 1 opens a panel that pushes #save down to y 400; step 2 fills
    // #name (held); step 3 closes the panel. Against the source (#save at
    // y 300) the fill's phase would read a 100px move while pending.
    const pushed = { ...invariantObservations(), elements: [] };
    const low = control("#save", "Save", {
      x: 100,
      y: 400,
      width: 80,
      height: 32,
    });
    const fill = {
      stepIndex: 2,
      action: "fill",
      selector: "#name",
      primary: false,
    } as const;
    const openClose = submitted(
      [save(80), name(200), ...nav],
      [
        observed([low, name(200), ...nav], {
          ...fill,
          rest: { ...pushed, elements: [low, name(200), ...nav] },
        }),
      ],
    );
    expect(run(openClose, [rest, openClose]).candidates).toEqual([]);
    // Older captures carry no rest: a coverage note, not the false jump.
    const { rest: _rest, ...noRest } = observed([low, name(200), ...nav], {
      ...fill,
      restReason: "page did not settle within 1500 ms before the step",
    }) as Extract<PendingPhase, { status: "observed" }>;
    const old = submitted([save(80), name(200), ...nav], [noRest]);
    const result = run(old, [rest, old]);
    expect(result.candidates).toEqual([]);
    expect(result.coverage.reason).toBe(
      "pending phase (step 2): no rest observation before the step: page did not settle within 1500 ms before the step",
    );
  });

  test("a legacy single phase still reads as the submit", () => {
    const {
      action: _a,
      selector: _s,
      primary: _p,
      screenshot: _x,
      ...legacy
    } = observed([save(112), name(200), ...nav]) as Extract<
      PendingPhase,
      { status: "observed" }
    >;
    const after = submitted(
      [save(80), name(200), ...nav],
      { legacy },
      {
        pendingScreenshots: undefined,
      },
    );
    const result = run(after, [rest, after]);
    expect(result.candidates.map((c) => c.fingerprintHint)).toEqual([
      "idiom:state-jump|form|form.saved#pending|button|save",
    ]);
    expect(result.candidates[0]?.evidenceTuples?.[1]?.screenshotPath).toBe(
      "flow/form.saved/desktop/screenshot.png",
    );
    expect(result.candidates[0]?.explanation).toContain(
      'between the page just before step 2 and "form.saved" while',
    );
  });

  test("a change an earlier step started and the response kept is reported once", () => {
    const panel = (x: number, width: number) =>
      control("#panel", "Panel", { x, y: 500, width, height: 40 });
    const source = state("form", [panel(100, 300), save(80), ...nav]);
    // Step 1 moved the panel +100px; step 2's busy change widens it +20px.
    const busy = (finishedWidth: number) =>
      submitted(
        [panel(200, finishedWidth), save(80), ...nav],
        [
          observed([panel(200, 320), save(80), ...nav], {
            rest: {
              ...invariantObservations(),
              elements: [panel(200, 300), save(80), ...nav],
            },
          }),
        ],
      );
    const kept = busy(320);
    expect(
      run(kept, [source, kept]).candidates.map((c) => c.fingerprintHint),
    ).toEqual(["idiom:state-jump|form|form.saved|button|panel"]);
    // The busy width goes away on response: transient, so still reported.
    const reverted = busy(300);
    expect(
      run(reverted, [source, reverted]).candidates.map(
        (c) => c.fingerprintHint,
      ),
    ).toEqual([
      "idiom:state-jump|form|form.saved|button|panel",
      "idiom:state-jump|form|form.saved#pending|button|panel",
    ]);
    // A child whose box held while its parent moved after the response is
    // not lasting: it moved with the parent.
    const card = (x: number) =>
      control("#card", "Card", { x, y: 600, width: 300, height: 100 });
    const child = (x: number, width: number) =>
      control(
        "#child",
        "Child",
        { x, y: 610, width, height: 32 },
        { ancestorSelectors: ["#card", "body"] },
      );
    const nested = submitted(
      [card(150), child(160, 112), save(80), ...nav],
      [
        observed([card(100), child(110, 112), save(80), ...nav], {
          rest: {
            ...invariantObservations(),
            elements: [card(100), child(110, 80), save(80), ...nav],
          },
        }),
      ],
    );
    const source2 = state("form", [
      card(100),
      child(110, 80),
      save(80),
      ...nav,
    ]);
    expect(
      run(nested, [source2, nested]).candidates.map((c) => c.fingerprintHint),
    ).toContain("idiom:state-jump|form|form.saved#pending|button|child");
  });

  test("a state without from is compared in its pending phases, with the rest screenshot as before-evidence", () => {
    const restShot = "flow/form/desktop/pending-2-rest.png";
    const own = (extra: Partial<CheckTuple>, phases: PendingPhase[]) => {
      const tuple = state("form", [save(80), name(200), ...nav], {
        screenshotPath: "flow/form/desktop/screenshot.png",
        pendingScreenshots: { "2": "flow/form/desktop/pending-2.png" },
        ...extra,
      });
      if (tuple.observations?.version !== 2) throw Error("fixture");
      return {
        ...tuple,
        observations: { ...tuple.observations, pendingPhases: phases },
      };
    };
    const busy = observed([save(112), name(200), ...nav], {
      restScreenshot: "pending-2-rest.png",
    });
    const withShot = own({ pendingRestScreenshots: { "2": restShot } }, [busy]);
    const result = run(withShot, [withShot]);
    expect(result.coverage).toEqual({ check: "state-jump", status: "ran" });
    expect(result.candidates.map((c) => c.fingerprintHint)).toEqual([
      "idiom:state-jump|form|form#pending|button|save",
    ]);
    const [finding] = result.candidates;
    expect(finding?.explanation).toContain(
      'between the page just before step 2 (click on #save) and "form" while its request is pending',
    );
    expect(finding?.evidenceTuples?.[0]?.screenshotPath).toBe(restShot);
    expect(finding?.evidenceTuples?.[1]?.screenshotPath).toBe(
      "flow/form/desktop/pending-2.png",
    );
    // A busy change that goes away on response is not marked lasting.
    expect(finding?.verification?.params).not.toHaveProperty("lasting");
    // No rest screenshot: no honest before-evidence, so a note instead.
    const noShot = own({}, [busy]);
    expect(run(noShot, [noShot])).toEqual({
      coverage: {
        check: "state-jump",
        status: "ran",
        reason:
          "pending phase (step 2): rest screenshot unavailable: pending-2-rest.png is missing",
      },
      candidates: [],
    });
    // No pending phases: still not applicable.
    const plain = own({}, []);
    expect(run(plain, [plain]).coverage.status).toBe("not-applicable");
  });

  test("a lasting change in a state without from is reported once, against the page just before the step", () => {
    // Save → Saving… → Saved, still wide: the finished state keeps 112.
    const lastingPhase = (step: Partial<PendingPhase>) =>
      observed([save(112), name(200), ...nav], step);
    const tuple = state("form", [save(112), name(200), ...nav], {
      pendingScreenshots: {
        "1": "flow/form/desktop/pending-1.png",
        "2": "flow/form/desktop/pending-2.png",
      },
      pendingRestScreenshots: {
        "1": "flow/form/desktop/pending-1-rest.png",
        "2": "flow/form/desktop/pending-2-rest.png",
      },
    });
    if (tuple.observations?.version !== 2) throw Error("fixture");
    const withPhases: CheckTuple = {
      ...tuple,
      observations: {
        ...tuple.observations,
        pendingPhases: [
          // An earlier fill shows the same lasting change.
          lastingPhase({
            stepIndex: 1,
            action: "fill",
            selector: "#name",
            primary: false,
          }),
          lastingPhase({}),
        ],
      },
    };
    const { candidates } = run(withPhases, [withPhases]);
    expect(candidates.map((c) => c.fingerprintHint)).toEqual([
      "idiom:state-jump|form|form#pending|button|save",
    ]);
    const [finding] = candidates;
    expect(finding?.verification?.params).toMatchObject({
      phase: "pending",
      baseline: "step-rest",
      lasting: true,
      delta: { dw: 32 },
    });
    expect(finding?.explanation).toContain(
      'between the page just before step 2 (click on #save) and "form" while its request is pending, and it stays that way once the response has rendered (before',
    );
    expect(finding?.evidenceTuples?.[0]?.screenshotPath).toBe(
      "flow/form/desktop/pending-2-rest.png",
    );
  });

  test("an unavailable pending phase is a coverage note; a combination ignores it", () => {
    const reason =
      "pending-phase observation did not finish within 5200 ms (allowance for a page of 200 elements); cancelled before its request was released";
    const unavailable = submitted(
      [save(80), name(200), ...nav],
      [
        {
          status: "unavailable",
          stepIndex: 2,
          requests: [],
          action: "click",
          selector: "#save",
          primary: true,
          reason,
        },
      ],
    );
    expect(run(unavailable, [rest, unavailable])).toEqual({
      coverage: {
        check: "state-jump",
        status: "ran",
        reason: `pending phase (step 2): ${reason}`,
      },
      candidates: [],
    });
    const combination = submitted(
      [save(80), name(200), ...nav],
      [observed([save(112)])],
      {
        combination: "a",
        combinationBase: "form",
        combinationOptions: { panel: "a" },
      },
    );
    expect(run(combination, [rest, combination]).candidates).toEqual([]);
  });

  test("the observation schema accepts phase records and rejects a nested phase", () => {
    const parse = (fields: Record<string, unknown>) =>
      observationArtifactSchema.safeParse({
        ...invariantObservations(),
        ...fields,
      }).success;
    const ok = observed([]);
    const unavailable = {
      status: "unavailable",
      stepIndex: 2,
      requests: [],
      reason: "x",
    };
    expect(parse({ pendingPhases: [ok, unavailable] })).toBe(true);
    expect(
      parse({
        pendingPhases: [
          { ...ok, screenshot: undefined, screenshotReason: "timed out" },
        ],
      }),
    ).toBe(true);
    // Legacy single phase.
    expect(parse({ pendingPhase: unavailable })).toBe(true);
    expect(parse({ pendingPhases: [ok, ok, ok, ok] })).toBe(false);
    if (ok.status !== "observed") throw Error("fixture");
    expect(
      parse({
        pendingPhases: [
          { ...ok, observation: { ...ok.observation, pendingPhases: [ok] } },
        ],
      }),
    ).toBe(false);
    expect(parse({ pendingPhases: [{ ...ok, extra: 1 }] })).toBe(false);
    expect(parse({ pendingPhases: [{ ...ok, stepIndex: 0 }] })).toBe(false);
    expect(parse({ pendingPhases: [{ ...ok, screenshot: "../x.png" }] })).toBe(
      false,
    );
    expect(
      parse({
        pendingPhases: [{ ...ok, restScreenshot: "pending-2-rest.png" }],
      }),
    ).toBe(true);
    expect(
      parse({ pendingPhases: [{ ...ok, restScreenshot: "pending-2.png" }] }),
    ).toBe(false);
  });
});
