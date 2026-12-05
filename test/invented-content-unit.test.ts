import { expect, test } from "vitest";
import {
  inventedContentCheck,
  isRoundMetric,
} from "../src/checks/invented-content.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type {
  ChecksConfig,
  ElementSignals,
  ObservationArtifactV2,
  ObservedElementV2,
} from "../src/checks/types.js";
import { invariantTuple } from "./invariant-support.js";
import { element, observation } from "./revealed-support.js";

/** A copy element at `path` under body; `text` defaults to its direct text. */
function copy(
  path: string,
  directText: string,
  overrides: Partial<Omit<ObservedElementV2, "signals">> & {
    signals?: Partial<ElementSignals>;
  } = {},
): ObservedElementV2 {
  const tag = /([a-z0-9]+)\[\d+\]$/.exec(path)?.[1] ?? "p";
  return element(path.replaceAll("/", " > "), {
    tag,
    interactive: false,
    structuralPath: `html[0]/body[0]/${path}`,
    directText,
    text: directText,
    ...overrides,
    signals: { role: "", ...(overrides.signals ?? {}) },
  });
}

const run = (
  elements: ObservedElementV2[],
  config: ChecksConfig = checksConfigFrom(),
  extra: Partial<ObservationArtifactV2> = { assumedContent: [] },
) =>
  inventedContentCheck.run({
    tuple: invariantTuple(observation(elements, extra)),
    tuples: [],
    narrowViewport: false,
    config,
  });

const patternsOf = (elements: ObservedElementV2[], config?: ChecksConfig) =>
  run(elements, config).candidates.map(
    (candidate) => candidate.verification.params?.patterns,
  );

test.each([
  ["stock-person", "Signed, Jane Doe", "Jane Doe"],
  ["stock-company", "A case study from Acme Inc.", "Acme Inc."],
  ["stock-address", "Visit us at 123 Main Street", "123 Main Street"],
  ["stock-phone", "Call (415) 555-0134 today", "(415) 555-0134"],
  ["stock-phone", "Call 123-456-7890", "123-456-7890"],
  ["example-email", "Write to hello@example.com", "hello@example.com"],
  ["social-proof", "Trusted by 10,000+ teams", "Trusted by 10,000+"],
  ["social-proof", "Over 50k+ users worldwide", "50k+ users"],
  ["star-rating", "Rated 4.9/5", "4.9/5"],
  ["star-rating", "★★★★★", "★★★★★"],
  ["leftover-marker", "Lorem ipsum dolor sit amet", "Lorem ipsum"],
  ["leftover-marker", "Pricing: TBD", "TBD"],
  ["leftover-marker", "Hello {{name}}", "{{name}}"],
])("%s: %o yields one finding", (kind, text, matched) => {
  const result = run([copy("main[0]/p[0]", text)]);
  expect(result.coverage.status).toBe("ran");
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]).toMatchObject({
    category: "invented-content",
    rule: "idiom:invented-content",
    severity: "minor",
    selectorHint: "main[0] > p[0]",
  });
  expect(result.candidates[0]?.verification?.params).toEqual({
    selector: "main[0] > p[0]",
    patterns: [{ kind, matched }],
  });
});

test("an element matching two kinds yields one finding with both", () => {
  expect(
    patternsOf([
      copy("main[0]/p[0]", "John Smith, Acme Corp, john@example.com"),
    ]),
  ).toEqual([
    [
      { kind: "stock-person", matched: "John Smith" },
      { kind: "stock-company", matched: "Acme Corp" },
      { kind: "example-email", matched: "john@example.com" },
    ],
  ]);
});

test("data-assumed on the element or an ancestor is never reported", () => {
  expect(
    run([
      copy("main[0]/p[0]", "Jane Doe", { attributes: { "data-assumed": "" } }),
      copy("main[0]/div[0]", "", { attributes: { "data-assumed": "quote" } }),
      copy("main[0]/div[0]/p[0]", "Trusted by 10,000+ teams"),
      copy("main[0]/div[0]/span[0]", "Acme Inc"),
    ]).candidates,
  ).toEqual([]);
});

test("an assumed number inside a claim is not reported on the parent", () => {
  expect(
    run([
      copy("main[0]/p[0]", "Trusted by teams", {
        text: "Trusted by 10,000+ teams",
      }),
      copy("main[0]/p[0]/span[0]", "10,000+", {
        attributes: { "data-assumed": "" },
      }),
    ]).candidates,
  ).toEqual([]);
});

test("proper nouns and glossary terms are exempt", () => {
  const config = checksConfigFrom();
  config.copy = {
    ...config.copy,
    properNouns: ["Acme"],
    glossary: [{ term: "Initech", preferred: "Globex" }],
  };
  expect(
    run(
      [
        copy("main[0]/p[0]", "Built by Acme Inc"),
        copy("main[0]/p[1]", "Formerly Initech, now Globex"),
      ],
      config,
    ).candidates,
  ).toEqual([]);
});

test("code and preformatted text is ignored", () => {
  expect(
    run([
      copy("main[0]/code[0]", "user@example.com"),
      copy("main[0]/pre[0]/span[0]", "TODO"),
    ]).candidates,
  ).toEqual([]);
});

test("a phrase split across inline children reports once, innermost", () => {
  const result = run([
    copy("main[0]/div[0]", "Our customers", {
      text: "Our customers Trusted by 10,000+ teams",
    }),
    copy("main[0]/div[0]/p[0]", "Trusted by teams", {
      text: "Trusted by 10,000+ teams",
    }),
    copy("main[0]/div[0]/p[0]/strong[0]", "10,000+"),
  ]);
  expect(result.candidates.map((candidate) => candidate.selectorHint)).toEqual([
    "main[0] > div[0] > p[0]",
  ]);
});

test("sourced social proof and sourced ratings are dropped", () => {
  expect(
    run([
      copy("main[0]/p[0]", "Trusted by 10,000+ teams"),
      copy("main[0]/p[0]/a[0]", "see the list", {
        signals: { href: "https://example.org/customers" },
      }),
      copy("main[0]/div[0]/span[0]", "Rated 4.8/5"),
      copy("main[0]/div[0]/cite[0]", "G2, 2026"),
    ]).candidates,
  ).toEqual([]);
});

const strip = (values: string[], container = "section[0]") =>
  values.map((value, index) =>
    copy(`main[0]/${container}/div[${index}]`, "", { text: value }),
  );
const stripParent = (container = "section[0]") =>
  copy(`main[0]/${container}`, "", { text: "" });

test("a strip of round metrics is one finding at the strip", () => {
  expect(
    run([stripParent(), ...strip(["10k users", "500 teams", "2M tasks"])])
      .candidates,
  ).toMatchObject([
    {
      selectorHint: "main[0] > section[0]",
      verification: {
        params: {
          patterns: [{ kind: "round-metrics", matched: "10k, 500 teams, 2M" }],
        },
      },
    },
  ]);
});

test("a strip that repeats a metric is one finding", () => {
  expect(
    patternsOf([
      stripParent(),
      ...strip(["99% uptime", "99% satisfied", "12 regions"]),
      copy("main[0]/section[0]/div[2]/strong[0]", "12"),
    ]),
  ).toEqual([[{ kind: "repeated-metrics", matched: "99%, 99%, 12" }]]);
});

test("strips of real-looking values, years and tables are not reported", () => {
  expect(
    run([
      stripParent(),
      ...strip(["1,284 users", "37 teams", "99.95% uptime"]),
      stripParent("section[1]"),
      ...strip(["Since 2019", "Since 2020", "Since 2020"], "section[1]"),
      copy("main[0]/table[0]", ""),
      ...strip(["500", "1,000", "2,000"], "table[0]"),
    ]).candidates,
  ).toEqual([]);
});

test("page review hands markers and brief claims to page-content", () => {
  const elements = [
    copy("main[0]/p[0]", "TODO"),
    copy("main[0]/p[1]", "Trusted by 10,000+ teams"),
    copy("main[0]/p[2]", "Jane Doe"),
  ];
  const page = {
    ctaSelectors: [],
    placeholderPatterns: [],
    claimsAllow: [],
  };
  const reviewed = run(elements, { ...checksConfigFrom(), page });
  expect(
    reviewed.candidates.map((candidate) => candidate.selectorHint),
  ).toEqual(["main[0] > p[1]", "main[0] > p[2]"]);
  expect(reviewed.coverage.reason).toContain("page-content");
  const briefed = run(elements, {
    ...checksConfigFrom(),
    page: { ...page, brief: { text: "A brief" } },
  });
  expect(briefed.candidates.map((candidate) => candidate.selectorHint)).toEqual(
    ["main[0] > p[2]"],
  );
});

test("a capture without assumed-content marks is unavailable", () => {
  expect(
    run([copy("main[0]/p[0]", "Jane Doe")], undefined, {}).coverage,
  ).toEqual({
    check: "invented-content",
    status: "unavailable",
    reason: "observations predate assumed-content marks (recapture)",
  });
});

test("disabled is skipped", () => {
  expect(
    run(
      [copy("main[0]/p[0]", "Jane Doe")],
      checksConfigFrom({ inventedContent: { enabled: false } }),
    ).coverage,
  ).toMatchObject({
    status: "skipped",
    reason: "checks.inventedContent is not enabled",
  });
});

test.each([
  "Your todo list is empty",
  "John Smithson joined",
  "Call (415) 734-0134",
  "Step 4 of 5",
  "Step 4/5",
  "Your Name",
  "Contact us at hello@acmetools.dev",
  "Used by our team",
  "3 out of 5 tasks done",
])("near miss %o is not reported", (text) => {
  expect(run([copy("main[0]/p[0]", text)]).candidates).toEqual([]);
});

test.each([
  ["500", true],
  ["10,000+", true],
  ["10k", true],
  ["2.5M", true],
  ["100%", true],
  ["99%", false],
  ["1,284", false],
  ["50", false],
  ["$2,500", true],
  ["12.5k", false],
])("isRoundMetric(%o) is %o", (token, round) => {
  expect(isRoundMetric(token)).toBe(round);
});

test("two runs give identical candidates", () => {
  const elements = [
    copy("main[0]/p[0]", "Jane Doe"),
    stripParent(),
    ...strip(["10k users", "500 teams", "2M tasks"]),
  ];
  expect(run(elements).candidates).toEqual(run(elements).candidates);
});

test("a quoted run is a mention, not a claim", () => {
  expect(
    run([
      copy("main[0]/p[0]", "Names such as “Jane Doe” are flagged", {
        copyTextSegments: [
          { text: "Names such as “", quoted: false },
          { text: "Jane Doe", quoted: true },
          { text: "” are flagged", quoted: false },
        ],
      }),
    ]).candidates,
  ).toEqual([]);
});

test("a wholly quoted element or a blockquote testimonial is judged", () => {
  expect(
    patternsOf([
      copy("main[0]/p[0]", "“Jane Doe, CEO of Initech”", {
        copyTextSegments: [
          { text: "“Jane Doe, CEO of Initech”", quoted: true },
        ],
      }),
      copy("main[0]/blockquote[0]/footer[0]", "Joe Bloggs", {
        copyTextSegments: [{ text: "Joe Bloggs", quoted: true }],
      }),
    ]),
  ).toEqual([
    [
      { kind: "stock-person", matched: "Jane Doe" },
      { kind: "stock-company", matched: "Initech" },
    ],
    [{ kind: "stock-person", matched: "Joe Bloggs" }],
  ]);
});

test("quoted lorem inside a sentence is still a leftover marker", () => {
  expect(
    patternsOf([
      copy("main[0]/p[0]", "Intro: “Lorem ipsum dolor sit amet”", {
        copyTextSegments: [
          { text: "Intro: “", quoted: false },
          { text: "Lorem ipsum dolor sit amet", quoted: true },
          { text: "”", quoted: false },
        ],
      }),
    ]),
  ).toEqual([[{ kind: "leftover-marker", matched: "Lorem ipsum" }]]);
});

test.each(["label[0]", "th[0]", "legend[0]", "dt[0]", "p[0]"])(
  "Company Name in a %s is a label, not a stock company",
  (tag) => {
    expect(run([copy(`main[0]/${tag}`, "Company Name")]).candidates).toEqual(
      [],
    );
  },
);

test("a call to action is not a claim's source", () => {
  expect(
    patternsOf([
      copy("main[0]/p[0]", "Trusted by 10,000+ teams.", {
        text: "Trusted by 10,000+ teams. Start free",
      }),
      copy("main[0]/p[0]/a[0]", "Start free", { signals: { href: "/signup" } }),
    ]),
  ).toEqual([[{ kind: "social-proof", matched: "Trusted by 10,000+" }]]);
});

test("a rating is sourced only by a direct sibling, not any link nearby", () => {
  expect(
    patternsOf([
      copy("main[0]/section[0]/p[0]", "Rated 4.9/5 by our customers"),
      copy("main[0]/section[0]/div[0]/a[0]", "Read the reviews", {
        signals: { href: "/reviews" },
      }),
    ]),
  ).toEqual([[{ kind: "star-rating", matched: "4.9/5" }]]);
  expect(
    patternsOf([
      copy("main[0]/section[0]/p[0]", "Rated 4.9/5 by our customers"),
      copy("main[0]/section[0]/a[0]", "Get started", {
        signals: { href: "/signup" },
      }),
    ]),
  ).toEqual([[{ kind: "star-rating", matched: "4.9/5" }]]);
  expect(
    run([
      copy("main[0]/section[0]/p[0]", "Rated 4.9/5 by our customers"),
      copy("main[0]/section[0]/a[0]", "Read the reviews", {
        signals: { href: "/reviews" },
      }),
    ]).candidates,
  ).toEqual([]);
});

test.each([
  ["font weights", ["Regular 400", "Medium 500", "Bold 700"]],
  ["status codes", ["200 OK", "400 Bad Request", "500 Server Error"]],
  ["prices", ["$100", "$200", "$500"]],
  ["durations", ["100 ms", "200 ms", "300 ms"]],
  ["small bare figures", ["100", "200", "500"]],
])("a strip of %s is not round metrics", (_name, values) => {
  expect(run([stripParent(), ...strip(values)]).candidates).toEqual([]);
});

test("a bare figure over a word label still counts in a stat strip", () => {
  const items = ["10,000", "5,000", "500"].flatMap((value, index) => [
    copy(`main[0]/section[0]/div[${index}]`, " integrations", {
      text: `${value} integrations`,
    }),
    copy(`main[0]/section[0]/div[${index}]/strong[0]`, value),
  ]);
  expect(patternsOf([stripParent(), ...items])).toEqual([
    [{ kind: "round-metrics", matched: "10,000, 5,000, 500" }],
  ]);
});

test("a stat of 2,000 is a figure, not a year", () => {
  expect(
    patternsOf([
      stripParent(),
      ...strip(["10,000 customers", "500 teams", "2,000 users"]),
    ]),
  ).toEqual([
    [
      {
        kind: "round-metrics",
        matched: "10,000 customers, 500 teams, 2,000 users",
      },
    ],
  ]);
});

test("a claim split across an inline child is reported once, at the child", () => {
  expect(
    run([
      copy("main[0]/p[0]", "Trusted by  worldwide", {
        text: "Trusted by 10,000+ teams worldwide",
      }),
      copy("main[0]/p[0]/span[0]", "10,000+ teams"),
    ]).candidates.map((candidate) => candidate.selectorHint),
  ).toEqual(["main[0] > p[0] > span[0]"]);
});

/** KPI tiles: a span label and a strong value in each card. */
const tiles = (pairs: Array<[string, string]>) => [
  stripParent(),
  ...pairs.flatMap(([label, value], index) => [
    copy(`main[0]/section[0]/div[${index}]`, "", { text: `${label} ${value}` }),
    copy(`main[0]/section[0]/div[${index}]/span[0]`, label),
    copy(`main[0]/section[0]/div[${index}]/strong[0]`, value),
  ]),
];

test.each([
  [
    "empty revenue",
    tiles([
      ["Revenue", "$0.00"],
      ["Refunds", "$0.00"],
      ["Payouts", "$0.00"],
    ]),
  ],
  [
    "idle resources",
    tiles([
      ["CPU", "0%"],
      ["Memory", "0%"],
      ["Disk", "41%"],
    ]),
  ],
  [
    "finished phases",
    tiles([
      ["Design", "100%"],
      ["Build", "100%"],
      ["Launch", "35%"],
    ]),
  ],
  [
    "matching money",
    tiles([
      ["Revenue", "$1,204.50"],
      ["Refunds", "$12.00"],
      ["Payouts", "$1,204.50"],
    ]),
  ],
  [
    "empty counts",
    [stripParent(), ...strip(["0 users", "0 teams", "0 members"])],
  ],
  [
    "small counts with different nouns",
    [stripParent(), ...strip(["12 users", "3 teams", "12 members"])],
  ],
])("a dashboard of %s is not repeated metrics", (_name, elements) => {
  expect(run(elements).candidates).toEqual([]);
});

test("a copied headline stat is still a repeat", () => {
  expect(
    patternsOf([
      stripParent(),
      ...strip(["10,000+ users", "10,000+ users", "99.9% uptime"]),
    ]),
  ).toEqual([
    [
      {
        kind: "repeated-metrics",
        matched: expect.stringContaining("10,000+"),
      },
    ],
  ]);
});
