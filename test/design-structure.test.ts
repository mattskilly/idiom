import { readFile } from "node:fs/promises";
import { join } from "node:path";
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

const fixtures = join(import.meta.dirname, "fixtures/design-drift/structure");
let browser: Browser, page: Page;
const html: Record<string, string> = {};
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 500, height: 700 } });
  for (const name of ["header", "switcher"])
    for (const side of ["design", "app"])
      html[`${name}-${side}`] = await readFile(
        join(fixtures, `${name}-${side}.html`),
        "utf8",
      );
});
afterAll(async () => {
  await browser?.close();
});

const observe = async (content: string) => {
  await page.setContent(content);
  return (await observePage(page, { status: "not-configured" }, undefined, [], {
    designComparison: true,
  })) as ObservationArtifactV2;
};
const fixture = (name: string) => html[name] ?? "";
const drift = (d: ObservationArtifactV2, a: ObservationArtifactV2) =>
  measureDrift(d, a, checksConfigFrom());
const property = (list: FindingCandidate[], name: string) =>
  list.filter((c) => c.designDrift?.property === name);
const page_ = (style: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font:14px/20px Arial;background:white}${style}</style></head><body>${body}</body></html>`;

test("a swapped header reports one major order finding, not position drift", async () => {
  const design = await observe(fixture("header-design")),
    app = await observe(fixture("header-app"));
  const matches = matchElements(design, app);
  expect(matches.unmatchedDesign).toEqual([]);
  expect(matches.unmatchedApp).toEqual([]);
  expect(matches.pairs.find((p) => p.design.endsWith("img"))?.method).toBe(
    "parent-position",
  );
  expect(drift(design, design)).toEqual([]);
  const candidates = drift(design, app);
  const [order, ...others] = property(candidates, "order");
  expect(others).toEqual([]);
  expect(order).toMatchObject({
    severity: "major",
    selectorHint: "body > header",
    designDrift: {
      designValue: "Logo, Exit, Bookings",
      appValue: "Exit, Logo, Bookings",
    },
  });
  expect(order?.explanation).toContain(
    "header: design Logo, Exit, Bookings; app Exit, Logo, Bookings",
  );
  expect(property(candidates, "position.x")).toEqual([]);
  expect(property(candidates, "gap.x")).toEqual([]);

  // A bare svg logo pairs the same way; a wrapper div still reads as the header.
  const svg =
    '<svg width="24" height="24"><rect width="24" height="24"/></svg>';
  const wrapped = (content: string) =>
    content
      .replace(/<img[^>]*>/, svg)
      .replace("<header>", '<header><div class="row">')
      .replace("</header>", "</div></header>")
      .replace(
        "</style>",
        ".row{display:flex;gap:12px;align-items:center}</style>",
      );
  const wd = await observe(wrapped(fixture("header-design"))),
    wa = await observe(wrapped(fixture("header-app")));
  expect(matchElements(wd, wa).unmatchedApp).toEqual([]);
  const wrappedOrder = property(drift(wd, wa), "order");
  expect(wrappedOrder).toHaveLength(1);
  expect(wrappedOrder[0]?.explanation).toMatch(
    /^order: header: design svg, Exit, Bookings; app Exit, svg, Bookings/,
  );

  // Two unmatched graphics on one side pair nothing through the lone-graphic path.
  const two = await observe(
    fixture("header-design").replace(
      /(<img[^>]*>)/,
      '$1<img alt="Mark" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="24" height="24">',
    ),
  );
  expect(matchElements(two, app).unmatchedApp).toEqual(["body > header > img"]);
  // A lone image with another name is a different image: missing and extra, no order.
  const avatar = drift(
    design,
    await observe(
      fixture("header-design")
        .replace(/(<img[^>]*>)/, "")
        .replace(
          "</span>",
          '</span><img alt="Your avatar" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="24" height="24">',
        ),
    ),
  );
  expect(property(avatar, "order")).toEqual([]);
  expect(property(avatar, "missing")).toHaveLength(1);
  expect(property(avatar, "extra")).toHaveLength(1);
});

test("order is judged on columns, not on wrapped groups or unkeyed swaps", async () => {
  const column = (content: string) =>
    content.replace(
      "</style>",
      "header{flex-direction:column;height:auto}</style>",
    );
  const cd = await observe(column(fixture("header-design"))),
    ca = await observe(column(fixture("header-app")));
  const columnDrift = drift(cd, ca);
  expect(property(columnDrift, "order")).toHaveLength(1);
  expect(property(columnDrift, "position.y")).toEqual([]);

  // Four buttons wrapping two per row are not a line: position drift stays.
  const grid = (labels: string[]) =>
    page_(
      ".g{display:flex;flex-wrap:wrap;width:120px}.g button{width:60px;height:32px;border:0}",
      `<div class="g">${labels.map((l) => `<button>${l}</button>`).join("")}</div>`,
    );
  const gridDrift = drift(
    await observe(grid(["A", "B", "C", "D"])),
    await observe(grid(["B", "A", "C", "D"])),
  );
  expect(property(gridDrift, "order")).toEqual([]);
  expect(property(gridDrift, "position.x").length).toBeGreaterThan(0);

  // Unkeyed, textless items pair by position: what differs is each slot's look.
  const boxes = (first: string, second: string) =>
    page_(
      ".r{display:flex;gap:8px}.r div{width:20px;height:20px}",
      `<div class="r"><div style="background:${first}"></div><div style="background:${second}"></div></div>`,
    );
  const unkeyed = drift(
    await observe(boxes("red", "blue")),
    await observe(boxes("blue", "red")),
  );
  expect(property(unkeyed, "order")).toEqual([]);
  expect(property(unkeyed, "backgroundColor")).toHaveLength(2);
});

test("a switcher built as ghost buttons in a track is one major variant", async () => {
  const design = await observe(fixture("switcher-design")),
    app = await observe(fixture("switcher-app"));
  const matches = matchElements(design, app);
  const items = matches.pairs.filter((p) => /div:nth-of-type/.test(p.design));
  expect(items.map((p) => p.method)).toEqual(["text", "text", "text"]);
  expect(matches.unmatchedDesign).toEqual([]);
  expect(matches.unmatchedApp).toEqual([]);

  const candidates = drift(design, app);
  const variants = property(candidates, "variant");
  expect(variants).toHaveLength(1);
  expect(variants[0]).toMatchObject({
    severity: "major",
    selectorHint: "div.group",
    designDrift: {
      designValue:
        "role radiogroup; items role radio; state aria-checked; no track",
      appValue:
        "role none; items role button; state aria-pressed; track fill rgb(229, 231, 235)",
    },
  });
  expect(property(candidates, "missing")).toEqual([]);
  expect(property(candidates, "extra")).toEqual([]);
  expect(
    property(candidates, "backgroundColor").map((c) => c.selectorHint),
  ).not.toContain("div.group");

  // Gap between items and the selected item's colours, with numbers.
  expect(property(candidates, "gap.x")[0]?.designDrift).toMatchObject({
    designValue: 4,
    appValue: 0,
  });
  const selected = "body > aside > div > button:nth-of-type(1)";
  for (const [name, dv, av] of [
    ["backgroundColor", "rgb(232, 240, 254)", "rgb(255, 255, 255)"],
    ["color", "rgb(26, 86, 219)", "rgb(20, 20, 20)"],
  ] as const)
    expect(
      property(candidates, name).find((c) => c.selectorHint === selected)
        ?.designDrift,
    ).toMatchObject({ designValue: dv, appValue: av });

  // A different item selected on each side compares the two selected items.
  const moved = (fill: string) =>
    fixture("switcher-app")
      .replace('aria-pressed="true">Details', 'aria-pressed="false">Details')
      .replace('aria-pressed="false">Notes', 'aria-pressed="true">Notes')
      .replace("background:rgb(255,255,255);color:rgb(20,20,20)", fill);
  const other = drift(
    design,
    await observe(moved("background:white;color:black")),
  );
  expect(
    property(other, "selected.backgroundColor")[0]?.designDrift,
  ).toMatchObject({
    designValue: "rgb(232, 240, 254)",
    appValue: "rgb(255, 255, 255)",
  });
  expect(property(other, "selected.color")[0]?.designDrift).toMatchObject({
    designValue: "rgb(26, 86, 219)",
    appValue: "rgb(0, 0, 0)",
  });
  expect(
    property(other, "backgroundColor").filter((c) =>
      c.selectorHint?.includes("button"),
    ),
  ).toEqual([]);
  const same = drift(
    design,
    await observe(moved("background:rgb(232,240,254);color:rgb(26,86,219)")),
  );
  expect(property(same, "selected.backgroundColor")).toEqual([]);
  expect(property(same, "selected.color")).toEqual([]);
});

test("which item is selected is state, also with sparse state attributes", async () => {
  // Only the active item carries the attribute: a different active item is no variant.
  for (const attribute of ["aria-selected", "aria-pressed"]) {
    const tabs = (active: string) =>
      page_(
        ".t{display:flex;gap:4px}",
        `<div class="t">${["One", "Two", "Three"].map((l) => `<button role="tab"${l === active ? ` ${attribute}="true"` : ""}>${l}</button>`).join("")}</div>`,
      );
    expect(
      property(
        drift(await observe(tabs("One")), await observe(tabs("Two"))),
        "variant",
      ),
    ).toEqual([]);
  }

  const nav = (current: string | undefined) =>
    page_(
      "nav{display:flex;gap:8px}",
      `<nav>${["Home", "About"].map((l) => `<a href="#"${l === current ? ' aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`,
    );
  const design = await observe(nav("Home"));
  expect(
    property(drift(design, await observe(nav("About"))), "variant"),
  ).toEqual([]);
  const none = property(
    drift(design, await observe(nav(undefined))),
    "variant",
  );
  expect(none).toHaveLength(1);
  expect(none[0]?.designDrift).toMatchObject({
    designValue: "state aria-current",
    appValue: "state none",
  });
});

test("a track as an unmatched wrapper is named once, in either direction", async () => {
  const group = (wrapper: string | undefined) => {
    const items = ["Day", "Week"]
      .map(
        (l, i) =>
          `<div role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${l}</div>`,
      )
      .join("");
    return page_(
      "[role=radio]{height:32px;padding:6px 12px}.w{display:flex}",
      `<div role="radiogroup" aria-label="Range" style="display:flex;width:max-content">${wrapper ? `<div class="w" style="${wrapper}">${items}</div>` : items}</div>`,
    );
  };
  const bare = await observe(group(undefined)),
    tracked = await observe(group("background:rgb(229,231,235)"));
  for (const [d, a, missing] of [
    [bare, tracked, "extra"],
    [tracked, bare, "missing"],
  ] as const) {
    const candidates = drift(d, a);
    const variants = property(candidates, "variant");
    expect(variants).toHaveLength(1);
    expect(variants[0]?.severity).toBe("major");
    expect(
      `${variants[0]?.designDrift?.designValue} ${variants[0]?.designDrift?.appValue}`,
    ).toContain("track fill rgb(229, 231, 235)");
    expect(property(candidates, missing)).toEqual([]);
  }
  // A wrapper that draws nothing, or a large region the items do not fill, is no track.
  for (const wrapper of [
    "background:transparent",
    "background:rgb(229,231,235);height:400px;width:400px",
  ])
    expect(
      property(drift(bare, await observe(group(wrapper))), "variant"),
    ).toEqual([]);
});

test("a lone control of another kind is a variant; a non-control does not pair", async () => {
  const lone = (control: string) => page_("", `<main>${control}</main>`);
  const variants = property(
    drift(
      await observe(lone('<a href="#">Cancel</a>')),
      await observe(lone("<button>Cancel</button>")),
    ),
    "variant",
  );
  expect(variants).toHaveLength(1);
  expect(variants[0]).toMatchObject({
    severity: "major",
    designDrift: { designValue: "role link", appValue: "role button" },
  });
  const matches = matchElements(
    await observe(lone("<p>Cancel</p>")),
    await observe(lone("<button>Cancel</button>")),
  );
  expect(matches.unmatchedDesign).toContain("body > main > p");
});

test("a native checkbox in the same state as the design's ARIA checkbox is no variant", async () => {
  const lone = (control: string) => page_("", `<main>${control}</main>`);
  const aria = (checked: string) =>
    lone(
      `<div role="checkbox" aria-checked="${checked}" tabindex="0" aria-label="Remember me">Remember me</div>`,
    );
  const native = (checked: boolean) =>
    lone(
      `<input type="checkbox" ${checked ? "checked" : ""} aria-label="Remember me">`,
    );
  const variants = async (design: string, app: string) =>
    property(drift(await observe(design), await observe(app)), "variant");

  const app = await observe(native(true));
  expect(observationArtifactSchema.parse(app)).toBeTruthy();
  expect(
    app.elements.find((e) => e.tag === "input")?.signals?.nativeState,
  ).toEqual({ name: "aria-checked", value: "true" });
  expect(property(drift(await observe(aria("true")), app), "variant")).toEqual(
    [],
  );
  expect(await variants(aria("false"), native(false))).toEqual([]);
  const mismatch = await variants(aria("true"), native(false));
  expect(mismatch).toHaveLength(1);
  expect(mismatch[0]).toMatchObject({
    severity: "major",
    designDrift: {
      designValue: "state aria-checked=true",
      appValue: "state aria-checked=false",
    },
  });
  // The live property counts, not the default attribute.
  expect(
    await variants(
      aria("true"),
      lone(
        '<input type="checkbox" id="live" aria-label="Remember me"><script>document.getElementById("live").checked = true</script>',
      ),
    ),
  ).toEqual([]);
  // Values are compared evenly: two ARIA checkboxes in different states differ.
  expect(await variants(aria("true"), aria("false"))).toHaveLength(1);

  // In a group, which box is ticked is selection, not design.
  const group = (items: string) =>
    page_(
      "",
      `<main><div role="group" aria-label="Alerts">${items}</div></main>`,
    );
  const design = group(
    '<div role="checkbox" aria-checked="true" tabindex="0" aria-label="Email">Email</div><div role="checkbox" aria-checked="false" tabindex="0" aria-label="SMS">SMS</div>',
  );
  for (const [email, sms] of [
    ["checked", ""],
    ["", "checked"],
  ])
    expect(
      await variants(
        design,
        group(
          `<input type="checkbox" ${email} aria-label="Email"><input type="checkbox" ${sms} aria-label="SMS">`,
        ),
      ),
    ).toEqual([]);
});

test("a native radio matches the design's ARIA radio by checked state", async () => {
  const lone = (control: string) => page_("", `<main>${control}</main>`);
  const aria = (checked: boolean) =>
    lone(
      `<div role="radio" aria-checked="${checked}" tabindex="0" aria-label="Monthly">Monthly</div>`,
    );
  const native = (checked: boolean) =>
    lone(
      `<input type="radio" name="plan" ${checked ? "checked" : ""} aria-label="Monthly">`,
    );
  for (const [d, a, count] of [
    [true, true, 0],
    [true, false, 1],
    [false, false, 0],
  ] as const)
    expect(
      property(
        drift(await observe(aria(d)), await observe(native(a))),
        "variant",
      ),
    ).toHaveLength(count);
});

test("a native option matches the design's ARIA option by selected state", async () => {
  const aria = (selected: boolean) =>
    page_(
      "",
      `<main><div role="listbox" aria-label="Color"><div role="option" aria-selected="${selected}">Red</div></div></main>`,
    );
  const native = (selected: boolean) =>
    page_(
      "",
      `<main><select size="2" aria-label="Color"><option ${selected ? "selected" : ""}>Red</option></select></main>`,
    );
  const variants = async (d: boolean, a: boolean) =>
    property(
      drift(await observe(aria(d)), await observe(native(a))),
      "variant",
    );
  expect(await variants(true, true)).toEqual([]);
  expect(await variants(false, false)).toEqual([]);
  const mismatch = await variants(true, false);
  expect(mismatch).toHaveLength(1);
  expect(mismatch[0]?.designDrift).toMatchObject({
    designValue: "state aria-selected=true",
    appValue: "state aria-selected=false",
  });
});

test("which item of a wrapped group is on is selection, not a variant", async () => {
  const variants = async (design: string, app: string) =>
    property(
      drift(
        await observe(page_("", `<main>${design}</main>`)),
        await observe(page_("", `<main>${app}</main>`)),
      ),
      "variant",
    );
  const labels = (type: string, on: string) =>
    ["Monthly", "Yearly"]
      .map(
        (name) =>
          `<label><input type="${type}" name="plan" ${name === on ? "checked" : ""}> ${name}</label>`,
      )
      .join("");
  const tabs = (on: string) =>
    `<div role="tablist">${["Day", "Week"]
      .map(
        (name) =>
          `<div><button role="tab" aria-selected="${name === on}">${name}</button></div>`,
      )
      .join("")}</div>`;
  expect(
    await variants(
      `<fieldset>${labels("radio", "Monthly")}</fieldset>`,
      `<fieldset>${labels("radio", "Yearly")}</fieldset>`,
    ),
  ).toEqual([]);
  // No grouping container: the repeated wrappers alone make the group.
  expect(
    await variants(labels("checkbox", "Monthly"), labels("checkbox", "Yearly")),
  ).toEqual([]);
  expect(await variants(tabs("Day"), tabs("Week"))).toEqual([]);

  // An unrelated checkbox elsewhere on the page does not make a group.
  const apart = (checked: string) =>
    `<label><input type="checkbox" ${checked}> Remember me</label><section><div><p><input type="checkbox" aria-label="News"></p></div></section>`;
  expect(await variants(apart("checked"), apart(""))).toHaveLength(1);
});

test("references that disagree on order or variant become one design decision", async () => {
  const config = checksConfigFrom();
  for (const [name, prop] of [
    ["header", "order"],
    ["switcher", "variant"],
  ] as const) {
    const design = await observe(fixture(`${name}-design`)),
      app = await observe(fixture(`${name}-app`));
    // The board agrees with the build; the prototype does not.
    const references = [
      ["prototype", design],
      ["board", app],
    ].map(([ref, observation]) => {
      const measured = measureComparisons(
        observation as ObservationArtifactV2,
        app,
        config,
      );
      expect(measured.comparisons.some((c) => c.property === prop)).toBe(true);
      return { name: ref as string, source: `${ref}.html`, ...measured };
    });
    const output = reconcileReferences(
      references,
      { flow: "f", state: "s", colorScheme: "light", colorSchemeAxis: false },
      config,
    );
    const decisions = output.filter(
      (c) =>
        c.rule === "idiom:design-decision" && c.designDrift?.property === prop,
    );
    expect(decisions).toHaveLength(1);
    expect(
      property(output, prop).filter((c) => c.rule === "idiom:design-drift"),
    ).toEqual([]);
  }
});

const row = (items: string) =>
  page_(
    ".r{display:flex;gap:8px;padding:8px}.r>*{height:32px;padding:0 12px;border:0;background:transparent;font:inherit;line-height:32px;margin:0}",
    `<main><div class="r">${items}</div></main>`,
  );

test("roleless design boxes pair with same-text app buttons, so a swap is one order finding", async () => {
  const design = await observe(row("<div>Save</div><div>Cancel</div>"));
  for (const items of [
    "<button>Cancel</button><button>Save</button>",
    "<button><span>Cancel</span></button><button><span>Save</span></button>",
  ]) {
    const app = await observe(row(items));
    expect(matchElements(design, app).unmatchedDesign).toEqual([]);
    const candidates = drift(design, app);
    expect(property(candidates, "missing")).toEqual([]);
    expect(property(candidates, "variant")).toEqual([]);
    const order = property(candidates, "order");
    expect(order).toHaveLength(1);
    expect(order[0]).toMatchObject({
      severity: "major",
      designDrift: { designValue: "Save, Cancel", appValue: "Cancel, Save" },
    });
    expect(property(candidates, "extra")).toEqual([]);
    expect(property(candidates, "text")).toEqual([]);
  }
});

/** Pairs and left-overs by text or tag#id, so a case reads as its markup. */
const flatMatch = async (design: string, app: string) => {
  const style = "main{display:flex;gap:8px}";
  const d = await observe(page_(style, `<main>${design}</main>`)),
    a = await observe(page_(style, `<main>${app}</main>`));
  const matches = matchElements(d, a);
  const name = (side: ObservationArtifactV2, selector: string) =>
    (side.elements.find((e) => e.selector === selector)?.tag ?? "") +
    (/#[\w-]+$/.exec(selector)?.[0] ?? "");
  return {
    pairs: matches.pairs.map((p) => `${name(d, p.design)}=${name(a, p.app)}`),
    design: matches.unmatchedDesign.map((s) => name(d, s)),
    app: matches.unmatchedApp.map((s) => name(a, s)),
    findings: drift(d, a),
  };
};

test("a design box and the label inside it are one control", async () => {
  const save = '<div id="btn"><span>Save</span></div>',
    cancel = '<div id="no"><span>Cancel</span></div>';
  const one = await flatMatch(save, "<button>Save</button>");
  expect(one).toMatchObject({ design: [], app: [] });
  expect(one.pairs).toContain("div#btn=button");
  expect(property(one.findings, "missing")).toEqual([]);
  expect(property(one.findings, "extra")).toEqual([]);
  expect(property(one.findings, "text")).toEqual([]);

  // The label's own box is the control, not a wrapper around that box.
  const nested = await flatMatch(
    `<div id="bar">${save}</div>`,
    "<button>Save</button>",
  );
  expect(nested).toMatchObject({ design: ["div#bar"], app: [] });

  // A div with its own text is the control, and is what gets measured.
  const styled =
    "padding:4px 12px;background:rgb(0,0,255);color:rgb(255,255,255)";
  const footer = await flatMatch(
    `<section><div id="foot" style="padding:16px"><div id="btn" style="${styled}">Upgrade</div></div></section>`,
    `<section><footer style="padding:16px"><button style="font:inherit;border:0;${styled}">Upgrade</button></footer></section>`,
  );
  expect(footer.pairs).toContain("div#btn=button");
  expect(footer.design).toEqual(["div#foot"]);
  for (const name of ["width", "height", "backgroundColor"])
    expect(property(footer.findings, name)).toEqual([]);

  const swapped = await flatMatch(
    save + cancel,
    "<button>Cancel</button><button>Save</button>",
  );
  expect(property(swapped.findings, "order")).toHaveLength(1);
  expect(property(swapped.findings, "missing")).toEqual([]);
  expect(property(swapped.findings, "extra")).toEqual([]);

  // Several labels in one box name one control too.
  const split = await flatMatch(
    '<div id="w"><div id="s"><span>Save</span> <span>changes</span></div></div><div id="d"><span>Discard</span> <span>draft</span></div>',
    "<button>Discard draft</button><button>Save changes</button>",
  );
  expect(split.pairs).toEqual(
    expect.arrayContaining(["div#s=button", "div#d=button"]),
  );
  expect(property(split.findings, "order")).toHaveLength(1);
  expect(property(split.findings, "text")).toEqual([]);

  // Labels on both sides still pair with each other.
  const both = await flatMatch(save, "<button><span>Save</span></button>");
  expect(both).toMatchObject({ design: [], app: [] });
  expect(both.pairs).toEqual(
    expect.arrayContaining(["div#btn=button", "span=span"]),
  );

  // Text that isn't the control's name is content, not its label.
  const icon = await flatMatch(
    "<div>Close</div>",
    '<button aria-label="Close"><span>×</span></button>',
  );
  expect(icon).toMatchObject({ design: [], app: ["span"] });
  expect(property(icon.findings, "text")).toHaveLength(1);
  // A box can be named without text, by its graphic.
  const graphic = await flatMatch(
    '<div id="x"><svg width="16" height="16" aria-label="Close"></svg></div>',
    '<button aria-label="Close">×</button>',
  );
  expect(graphic.pairs).toContain("div#x=button");
});

test("a box around a paragraph or heading is not a control", async () => {
  for (const tag of ["p", "h3"]) {
    const note = `<div id="note"><${tag}>Cancel</${tag}></div>`;
    const lone = await flatMatch(note, "<button>Cancel</button>");
    expect(lone).toMatchObject({ design: ["div#note", tag], app: ["button"] });

    const both = await flatMatch(
      note,
      `<${tag}>Cancel</${tag}><button>Cancel</button>`,
    );
    expect(both.pairs).toContain(`${tag}=${tag}`);
    expect(both.app).toEqual(["button"]);
    expect(
      property(both.findings, "missing").filter((c) => c.severity === "major"),
    ).toEqual([]);
  }
});

test("a box pairs only inside its matched parent, or with the sole candidate there", async () => {
  const section = (title: string, inner = "") =>
    `<section><h2>${title}</h2><p>About ${title}</p>${inner}</section>`;
  const box = "<div>Delete</div>",
    button = "<button>Delete</button>";

  const elsewhere = await flatMatch(
    section("One") + section("Two", box),
    section("One", button) + section("Two"),
  );
  expect(elsewhere).toMatchObject({ design: ["div"], app: ["button"] });

  const wrapped = await flatMatch(box, `<section>${button}</section>`);
  expect(wrapped).toMatchObject({ design: [], app: ["section"] });

  // The control sits under a nearer matched parent than the box does.
  const sole = await flatMatch(section("One") + box, section("One", button));
  expect(sole).toMatchObject({ design: [], app: [] });
  const twoControls = await flatMatch(
    section("One") + box,
    section("One", button + button),
  );
  expect(twoControls).toMatchObject({
    design: ["div"],
    app: ["button", "button"],
  });
  const twoBoxes = await flatMatch(
    section("One") + box + box,
    section("One", button),
  );
  expect(twoBoxes).toMatchObject({ design: ["div", "div"], app: ["button"] });
});

test("of same-named boxes, the one in the control's position pairs", async () => {
  const boxes = '<div id="a">Edit</div><p>mid</p><div id="b">Edit</div>';
  const after = await flatMatch(boxes, "<p>mid</p><button>Edit</button>");
  expect(after.pairs).toContain("div#b=button");
  expect(after.design).toEqual(["div#a"]);
  expect(property(after.findings, "order")).toEqual([]);

  // Equally far controls keep the boxes' order instead of crossing.
  const both = await flatMatch(
    boxes,
    '<p>mid</p><button id="x">Edit</button><button id="y">Edit</button>',
  );
  expect(both.pairs).toEqual(
    expect.arrayContaining(["div#a=button#x", "div#b=button#y"]),
  );
});

test("a roleless box takes at most one control, and only one nothing better claims", async () => {
  const match = async (design: string, app: string) =>
    matchElements(await observe(row(design)), await observe(row(app)));
  const save = "<button>Save</button>";
  const box = "body > main > div > div";

  const ranked = await match(`<div>Save</div>${save}`, save);
  expect(ranked.unmatchedDesign).toEqual([box]);
  expect(ranked.unmatchedApp).toEqual([]);

  const twice = await match("<div>Save</div>", save + save);
  expect(twice.unmatchedDesign).toEqual([]);
  expect(twice.unmatchedApp).toHaveLength(1);

  // A design control's own label is not a second control.
  const label = await match("<button><span>Save</span></button>", save + save);
  expect(label.unmatchedApp).toHaveLength(1);

  // A field is named by its label; the box draws the label, not the field.
  const field = await match("<div>Email</div>", '<input aria-label="Email">');
  expect(field.unmatchedDesign).toEqual([box]);

  const other = await observe(row("<div>Delete</div>")),
    app = await observe(row(`${save}<button>Cancel</button>`));
  expect(matchElements(other, app).unmatchedDesign).toEqual([box]);
  const [inventory] = property(drift(other, app), "text-inventory");
  expect(inventory?.designDrift?.designValue).toBe('"Delete"');
});

test("a roleless box is not compared for role, but is for a state it carries", async () => {
  const lone = (control: string) =>
    observe(page_("", `<main>${control}</main>`));
  const variant = async (design: string, app: string) => {
    const [d, a] = [await lone(design), await lone(app)];
    return {
      findings: property(drift(d, a), "variant"),
      compared: measureComparisons(d, a, checksConfigFrom()).comparisons.filter(
        (c) => c.property === "variant",
      ),
    };
  };
  const plain = await variant("<div>Bold</div>", "<button>Bold</button>");
  expect(plain.findings).toEqual([]);
  // Equal recorded values keep a flat board from disagreeing with a prototype.
  expect(plain.compared).toHaveLength(1);
  expect(plain.compared[0]?.designValue).toBe(plain.compared[0]?.appValue);

  const stated = await variant(
    '<div aria-selected="true">Bold</div>',
    '<button aria-pressed="true">Bold</button>',
  );
  expect(stated.findings).toHaveLength(1);
  expect(stated.findings[0]?.designDrift).toMatchObject({
    designValue: "state aria-selected",
    appValue: "state aria-pressed",
  });
});
