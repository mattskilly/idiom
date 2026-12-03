import { expect, test } from "vitest";
import {
  resolveFeedbackLabels,
  resolveFeedbackWords,
} from "../src/learn/feedback-labels.js";
import type {
  FeedbackLabel,
  FeedbackLabelName,
} from "../src/learn/feedback-split.js";
import type { FlowRecord } from "../src/validation.js";

const flows = [
  {
    file: "booking.json",
    flow: {
      id: "booking",
      title: "Recipient booking page",
      viewports: ["desktop", "mobile"],
      states: [{ id: "pick-time" }, { id: "confirm" }, { id: "editor" }],
    },
  },
  {
    file: "studio-lab.json",
    flow: { id: "studio-lab", title: "Studio", states: [{ id: "editor" }] },
  },
] as unknown as FlowRecord[];

const labels = (
  ...pairs: Array<[FeedbackLabelName, string]>
): FeedbackLabel[] =>
  pairs.map(([name, value], index) => ({ name, value, line: index + 1 }));

test("Surface, Flow and State lines resolve to one flow state", () => {
  expect(
    resolveFeedbackLabels(
      labels(["surface", "booking / pick-time"], ["viewport", "Mobile"]),
      flows,
    ),
  ).toEqual({
    flowId: "booking",
    stateId: "pick-time",
    viewport: "mobile",
    source: "surface",
    evidence: {
      label: "surface",
      text: "booking / pick-time",
      target: "booking/pick-time",
    },
    tried: [{ label: "surface", text: "booking / pick-time" }],
    refs: { flows: ["booking"], states: ["pick-time"] },
  });
  expect(
    resolveFeedbackLabels(labels(["state", "pick-time"]), flows),
  ).toMatchObject({ flowId: "booking", stateId: "pick-time", source: "state" });
  const titled = resolveFeedbackLabels(
    labels(["surface", "Recipient booking page"]),
    flows,
  );
  expect(titled).toMatchObject({ flowId: "booking", source: "surface" });
  expect(titled.stateId).toBeUndefined();
});

test("an ambiguous state, or one outside --flow, is not placed", () => {
  // `editor` is in both flows and no flow is named.
  expect(resolveFeedbackLabels(labels(["state", "editor"]), flows)).toEqual({
    tried: [{ label: "state", text: "editor" }],
    closest: [
      { target: "booking/editor", score: 1 },
      { target: "studio-lab/editor", score: 1 },
    ],
    refs: { flows: [], states: ["editor"] },
  });
  expect(
    resolveFeedbackLabels(
      labels(["surface", "booking / pick-time"]),
      flows,
      "studio-lab",
    ),
  ).toEqual({
    tried: [{ label: "surface", text: "booking / pick-time" }],
    closest: [],
    refs: { flows: [], states: [] },
  });
});

const booking = [
  {
    file: "booking.json",
    flow: {
      id: "booking",
      title: "Recipient booking page",
      states: [
        { id: "pick-time", description: "Pick a time slot from the week" },
        { id: "confirm", description: "Confirm a one-off booking" },
        {
          id: "standing-confirm",
          description: "Confirm a standing weekly booking series",
        },
      ],
    },
  },
] as unknown as FlowRecord[];

test("a line naming nothing here resolves nothing and lists the closest", () => {
  const unresolved = resolveFeedbackLabels(
    labels(["surface", "editor selection toolbar, offset chip"]),
    booking,
  );
  expect(unresolved).toMatchObject({
    tried: [
      { label: "surface", text: "editor selection toolbar, offset chip" },
    ],
  });
  expect(unresolved.flowId).toBeUndefined();
  expect(unresolved.evidence).toBeUndefined();
  expect((unresolved.closest ?? []).every(({ score }) => score < 0.5)).toBe(
    true,
  );
  // A flow title alone stays flow-only: its words don't pick a state.
  const titled = resolveFeedbackLabels(
    labels(["surface", "Recipient booking page"]),
    booking,
  );
  expect(titled).toMatchObject({ flowId: "booking" });
  expect(titled.stateId).toBeUndefined();
});

test("a state named by id, by its words, or by its description resolves", () => {
  const named = {
    flowId: "booking",
    stateId: "standing-confirm",
    evidence: { target: "booking/standing-confirm" },
  };
  // The named tier beats `confirm` appearing as a whole word.
  expect(
    resolveFeedbackLabels(labels(["surface", "standing confirm"]), booking),
  ).toMatchObject({
    ...named,
    evidence: { label: "surface", text: "standing confirm" },
  });
  expect(
    resolveFeedbackLabels(labels(["state", "standing-confirm"]), booking),
  ).toMatchObject({ ...named, source: "state" });
  // Half or more of its words in one state's description resolves.
  expect(
    resolveFeedbackLabels(labels(["surface", "weekly series sheet"]), booking),
  ).toMatchObject(named);
  // Under half does not, and lists that state.
  const under = resolveFeedbackLabels(
    labels(["surface", "weekly carousel toolbar chip"]),
    booking,
  );
  expect(under.stateId).toBeUndefined();
  expect(under.closest).toEqual([
    { target: "booking/standing-confirm", score: 0.25 },
  ]);
  // A tie at the top share does not resolve.
  expect(
    resolveFeedbackLabels(labels(["surface", "time series"]), booking).stateId,
  ).toBeUndefined();
});

const generic = [
  {
    file: "booking.json",
    flow: {
      id: "booking",
      title: "Recipient booking page",
      states: [
        { id: "pick-time", description: "Pick a time slot from the week" },
        { id: "confirm", description: "Confirm a one-off booking" },
        {
          id: "standing-confirm",
          description:
            "Confirm a standing weekly booking series with the selection control",
        },
      ],
    },
  },
] as unknown as FlowRecord[];

test("generic UI words alone place nothing, by label or by words", () => {
  // 100% of the label's words, but only generic ones.
  expect(
    resolveFeedbackLabels(labels(["surface", "selection control"]), generic)
      .stateId,
  ).toBeUndefined();
  const offset = resolveFeedbackWords(
    "The weekly offset chips in the selection control jump back to the top.",
    generic,
  );
  expect(offset.stateId).toBeUndefined();
  expect(offset.flowId).toBeUndefined();
  expect(offset.closest).toEqual([
    { target: "booking/standing-confirm", score: 0.25 },
  ]);
});

test("the words place a note on a named state or half a state's own words", () => {
  // The longest named id wins over `confirm`.
  expect(
    resolveFeedbackWords("The standing confirm screen jumps.", generic),
  ).toEqual({
    flowId: "booking",
    stateId: "standing-confirm",
    tokens: ["standing", "confirm"],
  });
  // Two states named equally: nothing.
  expect(
    resolveFeedbackWords("Pick time and standing confirm both jump.", generic)
      .stateId,
  ).toBeUndefined();
  // Half of pick-time's own words (pick, time, slot, week): placed.
  expect(
    resolveFeedbackWords("The slot for each week is cramped.", generic),
  ).toMatchObject({ stateId: "pick-time", tokens: ["slot", "week"] });
  // Under half: not.
  expect(
    resolveFeedbackWords("The slot is cramped.", generic).stateId,
  ).toBeUndefined();
  // A named flow alone resolves to the flow.
  expect(
    resolveFeedbackWords("The recipient booking page is slow.", generic),
  ).toEqual({ flowId: "booking", tokens: [] });
});
