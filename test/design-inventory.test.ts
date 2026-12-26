import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { observationArtifactSchema } from "../src/checks/artifact-schema.js";
import { observePage } from "../src/checks/observe.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type {
  FindingCandidate,
  ObservationArtifactV2,
} from "../src/checks/types.js";
import { reconcileReferences } from "../src/design/decide.js";
import { matchElements } from "../src/design/match.js";
import { measureComparisons, measureDrift } from "../src/design/measure.js";

let browser: Browser, page: Page;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 500, height: 900 } });
});
afterAll(async () => {
  await browser?.close();
});

const observe = async (body: string) => {
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font:14px/20px Arial;background:white}.card{border:1px solid gray;padding:8px}label,input,textarea{display:block}</style></head><body>${body}</body></html>`,
  );
  const observed = await observePage(
    page,
    { status: "not-configured" },
    undefined,
    [],
    { designComparison: true },
  );
  // What a saved capture must load as.
  observationArtifactSchema.parse(observed);
  return observed as ObservationArtifactV2;
};
const wordKinds = [
  "label-case",
  "label-text",
  "text",
  "text-inventory",
  "missing",
  "extra",
];
/** The findings about words and parts, without the measured drift around them. */
const words = async (design: string, app: string) =>
  measureDrift(
    await observe(design),
    await observe(app),
    checksConfigFrom(),
  ).filter((c) => wordKinds.includes(c.designDrift?.property ?? ""));
const brief = (list: FindingCandidate[]) =>
  list.map((c) => [
    c.designDrift?.property,
    c.severity,
    c.designDrift?.designValue,
    c.designDrift?.appValue,
  ]);
const main = (content: string) => `<main>${content}</main>`;

test("names that differ only in capitals pair, after exact names and only when unique", async () => {
  const match = async (design: string, app: string) => {
    const d = await observe(main(design)),
      a = await observe(main(app));
    const text = (o: ObservationArtifactV2, s: string) =>
      o.elements.find((e) => e.selector === s)?.directText;
    const matches = matchElements(d, a);
    return {
      ...matches,
      named: matches.pairs
        .filter((p) => ["role-name", "text"].includes(p.method))
        .map((p) => [text(d, p.design), text(a, p.app)]),
    };
  };
  // The inserted heading would take the pair if position decided it.
  const heading = await match(
    "<h1>Create new page</h1>",
    "<h1>Welcome</h1><h1>Create  New Page</h1>",
  );
  expect(heading.named).toEqual([["Create new page", "Create New Page"]]);
  expect(heading.unmatchedDesign).toEqual([]);

  const exact = await match(
    "<button>Save</button><button>SAVE</button>",
    "<button>SAVE</button><button>Save</button>",
  );
  expect(exact.named.sort()).toEqual([
    ["SAVE", "SAVE"],
    ["Save", "Save"],
  ]);

  const ambiguous = await match(
    "<button>Save</button><button>SAVE</button>",
    "<button>save</button>",
  );
  expect(ambiguous.named).toEqual([]);
});

test("a capitals-only change is one minor label-case finding, judged as rendered", async () => {
  const found = await words(
    main("<h1>Create new page</h1>"),
    main("<h1>Create New Page</h1>"),
  );
  expect(brief(found)).toEqual([
    ["label-case", "minor", "Create new page", "Create New Page"],
  ]);
  expect(found[0]?.explanation).toContain(
    'design "Create new page"; app "Create New Page"',
  );
  // Decisions made on the pair's text finding still apply.
  expect(found[0]?.fingerprintHint).toMatch(/:text$/);

  for (const tag of ["h1", "p"])
    expect(
      await words(
        main(`<${tag} style="text-transform:uppercase">Plans</${tag}>`),
        main(`<${tag}>PLANS</${tag}>`),
      ),
    ).toEqual([]);
});

test("a wording change is one label-text finding, major for a primary action or heading", async () => {
  const cases: Array<[string, string, unknown[]]> = [
    [
      '<form><button type="submit">Build with AI</button></form>',
      '<form><button type="submit">Generate page</button></form>',
      ["major", "Build with AI", "Generate page"],
    ],
    // The build wraps the text: still one finding, and nothing in an inventory.
    [
      '<form><button type="submit">Build with AI</button></form>',
      '<form><button type="submit"><span>Generate page</span></button></form>',
      ["major", "Build with AI", "Generate page"],
    ],
    ["<h1>Pages</h1>", "<h1>Sites</h1>", ["major", "Pages", "Sites"]],
    [
      '<textarea placeholder="Describe your page"></textarea>',
      '<textarea placeholder="What should we make?"></textarea>',
      ["minor", "Describe your page", "What should we make?"],
    ],
    [
      "<p>Start from a prompt.</p>",
      "<p>Tell us what you need.</p>",
      ["minor", "Start from a prompt.", "Tell us what you need."],
    ],
    // A renamed label names its field too.
    [
      '<label for="n">Page name</label><input id="n">',
      '<label for="n">Title</label><input id="n">',
      ["minor", "Page name", "Title"],
    ],
    // A name made of several texts: only the part that changed is reported.
    [
      '<a href="#"><h3>Starter</h3><p>For small teams</p></a>',
      '<a href="#"><h3>Basic</h3><p>For small teams</p></a>',
      ["major", "Starter", "Basic"],
    ],
    [
      '<form><button type="submit"><span>Build</span> <b>now</b></button></form>',
      '<form><button type="submit"><span>Make</span> <b>now</b></button></form>',
      ["major", "Build", "Make"],
    ],
  ];
  for (const [design, app, expected] of cases)
    expect(brief(await words(main(design), main(app))), app).toEqual([
      ["label-text", ...expected],
    ]);

  // The same visible words under a fuller accessible name are the same label.
  expect(
    await words(
      main("<button>Edit</button>"),
      main('<button aria-label="Edit booking 3">Edit</button>'),
    ),
  ).toEqual([]);
});

test("controls inserted before a renamed primary button don't take its place", async () => {
  const prompt = '<textarea placeholder="Describe your page"></textarea>';
  const submit = (text: string, state = "") =>
    `<button type="submit" ${state}>${text}</button>`;
  const extras = ["Tone", "Length", "Style", "Brand", "Goal"]
    .map((name) => `<button type="button">${name}</button>`)
    .join("");
  const box = (content: string) => `<div>${content}</div>`;
  for (const [design, app] of [
    [submit("Build with AI"), extras + submit("Generate page")],
    [submit("Build with AI"), box(extras) + submit("Generate page")],
    [box(submit("Build with AI")), box(extras) + box(submit("Generate page"))],
    // An empty form usually has its submit disabled.
    [submit("Build with AI"), extras + submit("Generate page", "disabled")],
    [
      submit("Build with AI", "disabled"),
      box(extras) + submit("Generate page", 'aria-disabled="true"'),
    ],
  ] as const)
    expect(
      brief(
        await words(
          main(`<form>${prompt}${design}</form>`),
          main(`<form>${prompt}${app}</form>`),
        ),
      ),
      app,
    ).toEqual([
      ["label-text", "major", "Build with AI", "Generate page"],
      [
        "text-inventory",
        "minor",
        null,
        'button "Tone", button "Length", button "Style", button "Brand", button "Goal"',
      ],
    ]);
});

const nameCard = (field: string) =>
  `<div class="card"><h2>New Page</h2>${field}<span>8/60</span></div>`;

test("a part the app lacks is one text inventory on the region that should hold it", async () => {
  const intro = "<p>Intro</p>";
  const [found, ...others] = await words(
    main(intro + nameCard('<label for="n">Page name</label><input id="n">')),
    main(intro),
  );
  expect(others).toEqual([]);
  expect(found).toMatchObject({
    severity: "major",
    selectorHint: "body > main",
    designDrift: {
      property: "text-inventory",
      designValue: 'heading "New Page", label "Page name", "8/60"',
      appValue: null,
    },
  });
  expect(found?.explanation).toContain(
    "text-inventory: main: design shows, app doesn't: heading",
  );

  // Plain text only is minor.
  expect(
    brief(
      await words(
        main(`${intro}<div class="card"><span>8/60</span></div>`),
        main(intro),
      ),
    ),
  ).toEqual([["text-inventory", "minor", '"8/60"', null]]);

  // A field nothing names isn't in the list, so the missing card stays.
  const unnamed = await words(main(intro + nameCard("<input>")), main(intro));
  expect(unnamed.map((c) => c.designDrift?.property)).toEqual([
    "text-inventory",
    "missing",
  ]);
});

test("extra controls in a card are listed once, per card", async () => {
  const icon = '<svg width="8" height="8"><path d="M0 0h8v8z"/></svg>';
  const extra = ["Tone", "Length", "Style", "Brand", "Goal"]
    .map((name) => `<button>${icon}<span>${name}</span></button>`)
    .join("");
  const card = (id: string, title: string, more = "") =>
    `<div class="card" id="${id}"><h2>${title}</h2><p>About ${title}</p>${more}</div>`;
  const found = await words(
    main(card("a", "Prompt") + card("b", "Media")),
    main(
      card("a", "Prompt", extra) + card("b", "Media", "<button>Crop</button>"),
    ),
  );
  expect(brief(found)).toEqual([
    [
      "text-inventory",
      "minor",
      null,
      'button "Tone", button "Length", button "Style", button "Brand", button "Goal"',
    ],
    ["text-inventory", "minor", null, 'button "Crop"'],
  ]);
  expect(found.map((c) => c.selectorHint)).toEqual(["#a", "#b"]);
  expect(found[0]?.explanation).toContain('card "Prompt"');
});

test("what an inventory can't name keeps its own finding, and nothing real is hidden", async () => {
  const image =
    '<img alt="" width="40" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
  expect(
    (await words(main(`<p>Intro</p>${image}`), main("<p>Intro</p>"))).map(
      (c) => c.designDrift?.property,
    ),
  ).toEqual(["missing"]);

  // The same words built as another kind of element are on both sides.
  const rebuilt = await words(main("<div>Plans</div>"), main("<h1>Plans</h1>"));
  expect(rebuilt.map((c) => c.designDrift?.property).sort()).toEqual([
    "extra",
    "missing",
  ]);

  // One "Edit" renamed doesn't account for another that is gone.
  const row = (name: string, action: string) =>
    `<div data-idiom-name="${name}"><p>${name}</p>${action}</div>`;
  const edit = "<button>Edit</button>";
  expect(
    brief(
      await words(
        main(row("One", edit) + row("Two", edit)),
        main(row("One", "<button>Change</button>") + row("Two", "")),
      ),
    ),
  ).toEqual([
    ["label-text", "minor", "Edit", "Change"],
    ["text-inventory", "major", 'button "Edit"', null],
  ]);
});

test("references meet on labels and on a region's inventory", async () => {
  const config = checksConfigFrom();
  const reconcile = async (boards: string[], build: string) => {
    const app = await observe(build);
    const references = [];
    for (const [i, board] of boards.entries())
      references.push({
        name: `board-${i + 1}`,
        source: `${i + 1}.html`,
        ...measureComparisons(await observe(board), app, config),
      });
    return reconcileReferences(
      references,
      { flow: "f", state: "s", colorScheme: "light", colorSchemeAxis: false },
      config,
    ).filter((c) => wordKinds.includes(c.designDrift?.property ?? ""));
  };
  const button = (text: string) => main(`<button>${text}</button>`);
  const wrapped = (text: string) => button(`<span>${text}</span>`);
  for (const boards of [
    [button("Build"), button("Generate")],
    [wrapped("Build"), wrapped("Generate")],
  ]) {
    const labels = await reconcile(boards, wrapped("Generate"));
    const decisions = labels.filter((c) => c.rule === "idiom:design-decision");
    expect(decisions).toHaveLength(1);
    expect(
      labels.filter((c) => c.designDrift?.property === "label-text"),
    ).toEqual([]);
  }

  const board = (title: string) =>
    main(`<p>Intro</p>${title ? `<h2>${title}</h2>` : ""}`);
  const same = await reconcile(
    [board("New Page"), board("New Page")],
    board(""),
  );
  expect(same).toHaveLength(1);
  expect(same[0]?.designDrift).toMatchObject({
    property: "text-inventory",
    alsoReferences: ["board-2"],
  });
  for (const second of ["Untitled", ""]) {
    const split = await reconcile(
      [board("New Page"), board(second)],
      board(""),
    );
    expect(split).toHaveLength(1);
    expect(split[0]?.rule).toBe("idiom:design-decision");
    expect(
      split[0]?.designDrift?.designDecision?.references.map((r) => r.value),
    ).toEqual(['heading "New Page"', second ? `heading "${second}"` : ""]);
  }
});
