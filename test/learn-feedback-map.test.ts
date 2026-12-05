import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { loadFeedbackKnowledge } from "../src/learn/feedback-knowledge.js";
import {
  type FeedbackSources,
  mapFeedback,
} from "../src/learn/feedback-map.js";
import { splitFeedback } from "../src/learn/feedback-split.js";
import type { FlowRecord } from "../src/validation.js";
import {
  FEEDBACK_DECISIONS,
  FEEDBACK_KNOWLEDGE,
} from "./support/feedback-fixture.js";

const flows = [
  {
    file: "booking.json",
    flow: { id: "booking", states: [{ id: "pick-time", description: "pick" }] },
  },
] as unknown as FlowRecord[];

const sources: FeedbackSources = {
  ...FEEDBACK_KNOWLEDGE,
  decisions: FEEDBACK_DECISIONS,
  latestRun: {
    runId: "run-1",
    evidence: [
      {
        flow: "booking",
        state: "pick-time",
        rule: "idiom:overflow-clip",
        category: "overflow-clip",
        at: "2026-11-30T10:00:00Z",
        runId: "run-1",
      },
    ],
  },
  flows,
};

async function weekOne() {
  return splitFeedback(
    await readFile(
      new URL("./fixtures/feedback/week-one.md", import.meta.url),
      "utf8",
    ),
  );
}

test("maps each fixture item to its expected outcome and evidence, with no provider", async () => {
  const mapped = mapFeedback(await weekOne(), sources);
  expect(
    mapped.map(({ outcome, confidence, evidence }) => ({
      outcome,
      confidence,
      evidence,
    })),
  ).toEqual([
    {
      outcome: "covered",
      confidence: "high",
      evidence: {
        kind: "rule",
        rule: "spacing-rhythm",
        reportedInLatestRun: false,
        runId: "run-1",
      },
    },
    {
      outcome: "covered",
      confidence: "high",
      evidence: {
        kind: "rule",
        rule: "overflow-clip",
        reportedInLatestRun: true,
        runId: "run-1",
      },
    },
    { outcome: "miss", confidence: "high", evidence: { kind: "none" } },
    {
      outcome: "covered",
      confidence: "low",
      evidence: {
        kind: "rule",
        rule: "contrast",
        reportedInLatestRun: false,
        runId: "run-1",
      },
    },
    {
      outcome: "decided",
      confidence: "high",
      evidence: {
        kind: "decision",
        findingId: "hero-headline",
        decision: "accept",
        reason:
          "The oversized display headline on the marketing hero is deliberate brand voice",
      },
    },
    {
      outcome: "fixed",
      confidence: "high",
      evidence: {
        kind: "fix",
        version: "v0.20.0",
        title: "`element-overlap` no longer reports a pane resize handle",
      },
    },
    {
      outcome: "decided",
      confidence: "high",
      evidence: {
        kind: "decision",
        findingId: "footer-legal",
        decision: "reject",
        reason: "Footer legal text in brand grey is the accepted brand palette",
      },
    },
    {
      outcome: "not-ui",
      confidence: "high",
      evidence: {
        kind: "not-ui",
        reason: "no UI words, and names no flow, state or rule",
      },
    },
  ]);
  expect(mapped[0]?.refs).toEqual({ flows: [], states: ["pick-time"] });
  expect(mapped.every((item) => item.via === "deterministic")).toBe(true);
});

test("a decision and a released fix take precedence over a rule that also matches", async () => {
  const items = await weekOne();
  const withAll = mapFeedback(items, sources);
  const rulesOnly = mapFeedback(items, {
    ...sources,
    decisions: [],
    fixes: [],
  });
  // footer-legal (item-7) also matches contrast; the pane handle (item-6) element-overlap.
  expect([withAll[5]?.outcome, withAll[6]?.outcome]).toEqual([
    "fixed",
    "decided",
  ]);
  expect(
    [rulesOnly[5], rulesOnly[6]].map((item) =>
      item?.evidence.kind === "rule" ? item.evidence.rule : item?.outcome,
    ),
  ).toEqual(["element-overlap", "contrast"]);
});

test("rule coverage reports null when no reviewed run is stored", () => {
  const [mapped] = mapFeedback(
    [{ id: "item-1", text: "Use idiom:contrast on the caption text." }],
    { ...sources, latestRun: undefined },
  );
  expect(mapped?.evidence).toEqual({
    kind: "rule",
    rule: "contrast",
    reportedInLatestRun: null,
  });
});

test("against the real rule catalog, praise and bare description stay misses, not a wrong rule", () => {
  const knowledge = loadFeedbackKnowledge();
  const notes = [
    "Love the new booking confirmation copy!",
    "The page jumps when the images load.",
    "Buttons on the confirm screen are different heights.",
    "The calendar month switcher animates far too slowly between months.",
    "Low contrast: the placeholder text fails colour contrast against the field background.",
  ];
  const mapped = mapFeedback(
    notes.map((text, index) => ({ id: `item-${index + 1}`, text })),
    { ...knowledge, decisions: [], flows: [] },
  );
  expect(mapped.map((item) => item.outcome)).toEqual([
    "miss",
    "miss",
    "miss",
    "miss",
    "covered",
  ]);
  expect(mapped[4]).toMatchObject({
    confidence: "high",
    evidence: { rule: "contrast" },
  });
});

test("labelled lines do not change the mapping; a label's refs keep an item UI", async () => {
  const [, clipped] = await weekOne();
  const text = clipped?.text ?? "";
  const labelled = `Date: 2026-11-14\nScreenshot: clip.png\n${text}`;
  const [plain, withLabels] = mapFeedback(
    [
      { id: "a", text },
      { id: "b", text: labelled },
    ],
    sources,
  );
  expect(withLabels).toEqual(plain);
  expect(withLabels?.quote.startsWith("Date")).toBe(false);

  const [bare, hinted] = mapFeedback(
    [
      { id: "a", text: "Pricing should be twenty." },
      {
        id: "b",
        text: "Pricing should be twenty.",
        refs: { flows: ["booking"], states: ["pick-time"] },
      },
    ],
    sources,
  );
  expect(bare?.outcome).toBe("not-ui");
  expect(hinted).toMatchObject({
    outcome: "miss",
    refs: { flows: ["booking"], states: ["pick-time"] },
  });
});
