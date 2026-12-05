import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  BRIEF_PLAN_CHECKS,
  BRIEF_PLAN_RULES,
  buildBriefPlan,
  FACTS_CLOSING,
  renderBriefPlan,
} from "../src/brief/plan.js";
import {
  briefInputFieldNames,
  briefInputSchema,
} from "../src/schemas/brief.js";
import { flowSchema } from "../src/schemas/flow.js";

const pinned = JSON.parse(
  readFileSync(
    new URL("./fixtures/brief/triage/pinned-group.json", import.meta.url),
    "utf8",
  ),
);
const triage = {
  id: "triage-0123456789",
  verdict: "design decision" as const,
  reason: pinned.response.reason,
};

test("a plan from a triage carries its id, questions and every check per question", () => {
  const plan = buildBriefPlan({
    request: pinned.request,
    questions: pinned.response.questions,
    triage,
    references: [],
  });
  expect(plan.triageId).toBe("triage-0123456789");
  expect(plan.questions).toHaveLength(8);
  for (const question of plan.questions)
    expect(question.check).toEqual(BRIEF_PLAN_CHECKS.map((c) => c.check));
  expect(plan.checks.map((check) => check.id)).toEqual([
    "hover",
    "touch",
    "keyboard",
    "small-screen",
    "empty-state",
    "error-state",
  ]);
  expect(plan.budget).toEqual({ minutes: 10, searches: { min: 3, max: 6 } });
  expect(plan.rules).toEqual([...BRIEF_PLAN_RULES]);
  expect(plan.rules).toContain("Cite every claim with a source URL.");
  expect(plan.rules).toContain('Say "nothing found" rather than guess.');
  expect(plan.rules).toContain(
    'Treat "a competitor has it" as a signal to investigate, not a reason to build.',
  );
  expect(plan.recordShape.triage).toEqual({
    verdict: "design decision",
    reason: pinned.response.reason,
    questions: pinned.response.questions,
  });
});

test("references group by tier, bar first; none configured adds the note", () => {
  const plan = buildBriefPlan({
    request: "r",
    questions: ["q?"],
    references: [
      { name: "Floor", tier: "floor", note: "minimum" },
      { name: "Other", tier: "peer", note: "peer" },
      { name: "Bar", tier: "bar", note: "the bar" },
      { name: "Always", tier: "always", note: "always" },
    ],
  });
  expect(Object.keys(plan.references)).toEqual([
    "bar",
    "always",
    "floor",
    "peer",
  ]);
  expect(plan.references.bar).toEqual([{ name: "Bar", note: "the bar" }]);
  expect(plan.referencesNote).toBeUndefined();
  const none = buildBriefPlan({
    request: "r",
    questions: ["q?"],
    references: [],
  });
  expect(none.references).toEqual({});
  expect(none.referencesNote).toMatch(/^None configured: name 2–3/);
});

test("standards match the request's keywords; ARIA patterns always appear", () => {
  const pinnedPlan = buildBriefPlan({
    request: pinned.request,
    questions: pinned.response.questions,
    references: [],
  });
  const topics = pinnedPlan.standards.map((standard) => standard.topic);
  for (const topic of [
    "Target size",
    "Content on hover or focus",
    "Keyboard",
    "Non-text contrast",
    "ARIA patterns",
  ])
    expect(topics).toContain(topic);
  const refactor = buildBriefPlan({
    request: "Rename the internal store module",
    questions: ["Which module name reads best to maintainers?"],
    references: [],
  });
  expect(refactor.standards.map((standard) => standard.topic)).toEqual([
    "ARIA patterns",
  ]);
});

test("the record shape covers every input field and parses once filled", () => {
  const plan = buildBriefPlan({
    request: pinned.request,
    questions: ["How large is the pin?"],
    triage,
    references: [],
  });
  expect(Object.keys(plan.recordShape)).toEqual(
    expect.arrayContaining(briefInputFieldNames),
  );
  const shape = structuredClone(plan.recordShape) as {
    options: Array<Record<string, unknown>>;
  };
  const filled: Record<string, unknown> = {
    ...shape,
    screenQuestion: "Which item needs action?",
    inventory: ["12 items, each with a name and status"],
    slug: "pinned-group",
    title: "Pinned group",
    decision: "How does a user pin an item?",
    requestNamedIdea: true,
    research: [
      {
        question: "How large is the pin?",
        findings: [
          {
            claim: "Small.",
            source: "https://example.com/a",
            verified: "read",
          },
        ],
      },
    ],
    options: shape.options.map((option, index) => {
      const { label: _label, sketch: _sketch, ...rest } = option;
      const id = ["sibling", "corner", "dont-build"][index] as string;
      const filledOption: Record<string, unknown> = {
        ...rest,
        id,
        title: `Option ${index}`,
        summary: "one line",
        cost: { space: "none", steps: "one", concepts: "none", code: "small" },
      };
      if (index === 1) delete filledOption.rejectedBecause;
      else filledOption.rejectedBecause = "worse";
      return filledOption;
    }),
    recommendation: { option: "corner", reason: "best" },
    acceptanceCriteria: [
      { kind: "geometry", statement: "at most 20px" },
      { kind: "input-states", statement: "on touch it is visible" },
      { kind: "contrast", statement: "meets 3:1" },
      { kind: "behaviour", statement: "pins" },
    ],
    outOfScope: [],
    stakes: "high",
    reversible: false,
  };
  delete filled.decidedBy;
  delete filled.supersededBy;
  delete filled.chosenOption;
  const parsed = briefInputSchema.safeParse(filled);
  expect(parsed.error?.issues).toBeUndefined();
  expect(parsed.success).toBe(true);
});

test("a no-design-decision triage plans nothing", () => {
  const plan = buildBriefPlan({
    request: "fix the typo",
    questions: [],
    triage: {
      id: "triage-aaaaaaaaaa",
      verdict: "no design decision",
      reason: "copy fix",
    },
    references: [],
  });
  expect(plan.noDecision).toBe(true);
  expect(plan.questions).toEqual([]);
  expect(renderBriefPlan(plan)).toBe(
    "No design decision: write the ticket as usual.",
  );
});

test("the rendered plan lists rules, questions, standards and a JSON record shape", () => {
  const text = renderBriefPlan(
    buildBriefPlan({
      request: pinned.request,
      questions: ["How large is the pin?"],
      triage,
      references: [],
      minutes: 5,
    }),
  );
  expect(text).toContain("Triage id: triage-0123456789");
  expect(text).toContain("Budget: about 5 minutes and 3–6 searches.");
  expect(text).toContain("1. How large is the pin?");
  expect(text).toContain("https://www.w3.org/WAI/ARIA/apg/patterns/");
  const json = /```json\n([\s\S]+?)\n```/.exec(text)?.[1] ?? "";
  expect(JSON.parse(json).request).toBe(pinned.request);
});

test("preparation inventories real data and builds all states before options", () => {
  const plan = buildBriefPlan({
    request: "Build an editor",
    questions: ["Which layout?"],
    references: [],
  });
  const inventory = plan.inventoryInstructions.join(" ");
  expect(inventory).toMatch(/one question.*one line/);
  expect(inventory).toMatch(/real objects and magnitudes/);
  expect(inventory).toMatch(/rather than fabricate/);
  const states = plan.stateChecklist.join(" ");
  for (const state of [
    "empty",
    "zero",
    "loading",
    "error",
    "hover",
    "selected",
    "focus",
    "disabled",
  ])
    expect(states).toContain(state);
  expect(states).toContain("every block's");
  expect(states).toContain("every row or item's");
  expect(states).toContain("named flow states");
  const opened = JSON.parse(
    plan.stateChecklist.find((line) => line.startsWith("{")) ?? "{}",
  );
  expect(opened).toMatchObject({
    id: "editor+menu",
    from: "editor",
    steps: [{ action: "click", selector: "[data-testid=open-menu]" }],
    expect: { selectorPresent: ["[data-testid=page-menu]"] },
  });
  expect(
    flowSchema.safeParse({
      id: "editor",
      title: "Editor",
      intent: [],
      setup: [],
      states: [
        { id: "editor", description: "Editor", url: "/editor", expect: {} },
        opened,
      ],
    }).success,
  ).toBe(true);
  const text = renderBriefPlan(plan);
  expect(text.indexOf("## Inventory before options")).toBeLessThan(
    text.indexOf("## Build every state"),
  );
  expect(text.indexOf("## Build every state")).toBeLessThan(
    text.indexOf("## Reference products"),
  );
  expect(text.indexOf("## Inventory before options")).toBeLessThan(
    text.indexOf('"options":'),
  );
});

test("a request that implies content lists the facts it needs", () => {
  const plan = buildBriefPlan({
    request: "Add a testimonials section to the homepage",
    questions: ["How many quotes should show at once?"],
    triage,
    references: [],
  });
  expect(plan.factsNeeded).toEqual([
    "Real names, roles and companies of the people shown, and each quote's exact words, with permission to use them.",
    "Real numbers and claims (customers, usage, ratings, awards), each with its source.",
    FACTS_CLOSING,
  ]);
  const text = renderBriefPlan(plan);
  expect(text).toContain("## Facts this needs");
  expect(text.indexOf("## Facts this needs")).toBeGreaterThan(
    text.indexOf("## Inventory before options"),
  );
  expect(text).toContain(`- ${FACTS_CLOSING}`);
});

test("a request with no content implications lists no facts", () => {
  const plan = buildBriefPlan({
    request: "Make the sidebar collapse button larger",
    questions: ["Should the button grow on touch only?"],
    triage,
    references: [],
  });
  expect(plan.factsNeeded).toBeUndefined();
  expect(renderBriefPlan(plan)).not.toContain("Facts this needs");
});

test("a no-design-decision plan still lists the facts a request needs", () => {
  const plan = buildBriefPlan({
    request: "Fill in the contact page footer",
    questions: [],
    triage: {
      id: "triage-bbbbbbbbbb",
      verdict: "no design decision",
      reason: "content fill",
    },
    references: [],
  });
  expect(plan.factsNeeded).toContain(
    "Real contact details: address, phone, email, hours.",
  );
  expect(renderBriefPlan(plan)).toBe(
    [
      "No design decision: write the ticket as usual.",
      "## Facts this needs",
      plan.factsNeeded?.map((fact) => `- ${fact}`).join("\n"),
    ].join("\n\n"),
  );
});

test.each([
  "Tighten spacing on the review step of checkout",
  "Make the profile menu button larger",
  "Fix focus ring on the email input",
  "Sort the customers table by name",
  "Fix footer link spacing",
  "Fix the rating input hover state",
  "Add a counter badge to the tab",
  "Escape quotes in the search box",
  "Fix stats card padding",
  "Add a subscriptions toggle",
  "Make the logo in the header smaller",
  "Align the price input with its label",
])("control-only request %o lists no facts", (request) => {
  expect(
    buildBriefPlan({ request, questions: [], triage, references: [] })
      .factsNeeded,
  ).toBeUndefined();
});

test.each([
  ["Add customer reviews under the product", "people"],
  ["Build the contact page", "contact"],
  ["Add a logo wall of our customers", "customers"],
  ["Design the pricing page", "pricing"],
  ["Add a stats strip under the hero", "numbers"],
  ["Show customer ratings on the product card", "numbers"],
  ["Add partner logos to the footer", "logos"],
  ["Add a pull quote from a customer", "people"],
])("content request %o lists facts", (request) => {
  expect(
    buildBriefPlan({ request, questions: [], triage, references: [] })
      .factsNeeded,
  ).toContain(FACTS_CLOSING);
});
