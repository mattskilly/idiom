import type { FeedbackKnowledge } from "../../src/learn/feedback-knowledge-parse.js";
import type { DecisionText } from "../../src/learn/feedback-map.js";

/** The controlled catalog `test/fixtures/feedback/week-one.md` maps against. */
export const FEEDBACK_KNOWLEDGE: FeedbackKnowledge = {
  rules: [
    {
      id: "spacing-rhythm",
      catches:
        "Gaps between sibling controls that break the spacing scale rhythm.",
      why: "Uneven gaps make a layout feel careless.",
    },
    {
      id: "overflow-clip",
      catches:
        "Boxes with overflow hidden or clip that cut off part of their readable text or a control.",
      why: "Hidden content is content nobody can read or reach.",
    },
    {
      id: "contrast",
      catches: "Text that fails colour contrast against its background.",
      why: "Low-contrast text is hard or impossible to read for many people.",
    },
    {
      id: "element-overlap",
      catches:
        "Two elements that overlap, such as a resize handle drawn over the panels beside it.",
      why: "Overlapping elements hide each other.",
    },
  ],
  fixes: [
    {
      version: "v0.20.0",
      title: "`element-overlap` no longer reports a pane resize handle",
      text: "A thin resize handle overlaps the pane next to it by design, so it can be grabbed, but it was reported as an overlap.",
    },
  ],
};

export const FEEDBACK_DECISIONS: DecisionText[] = [
  {
    findingId: "hero-headline",
    fingerprint: "0123456789abcdef",
    decision: "accept",
    reason:
      "The oversized display headline on the marketing hero is deliberate brand voice",
    text: "The oversized display headline on the marketing hero is deliberate brand voice idiom:type-scale",
  },
  {
    findingId: "footer-legal",
    fingerprint: "fedcba9876543210",
    decision: "reject",
    reason: "Footer legal text in brand grey is the accepted brand palette",
    text: "Footer legal text in brand grey is the accepted brand palette. Text contrast is 3.1:1 against the dark background. contrast",
  },
];
