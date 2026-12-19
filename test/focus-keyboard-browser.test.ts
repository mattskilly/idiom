import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { sweepFocusVisible } from "../src/capture/focus.js";

/**
 * The focus sweep's keyboard-trap (WCAG 2.1.2) and focus-obscured (WCAG
 * 2.4.11) measurements against real Chromium: each acceptance case is a small
 * page, swept with both rules on.
 */
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const shell = (body: string, style = "", script = "") =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Focus</title><style>body{margin:0;font:16px/1.5 system-ui,sans-serif}button{font:inherit;padding:8px 16px}${style}</style></head><body>${body}<script>${script}</script></body></html>`;

// A keydown handler that wraps Tab and Shift+Tab among a container's buttons.
const wrap = (container: string, onEscape = "") => `
  const box = document.querySelector(${JSON.stringify(container)});
  box.addEventListener("keydown", (event) => {
    ${onEscape}
    if (event.key !== "Tab") return;
    const items = [...box.querySelectorAll("button")];
    const at = items.indexOf(document.activeElement);
    event.preventDefault();
    items[(at + (event.shiftKey ? items.length - 1 : 1)) % items.length].focus();
  });`;

// A fresh page per case: a reused window keeps the last fixture's globals.
async function sweep(html: string, rules = true) {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 600 },
  });
  try {
    await page.setContent(html);
    return await sweepFocusVisible(page, {
      maxStops: 60,
      ignore: [],
      ...(rules
        ? {
            keyboardTrap: { enabled: true, ignore: [] },
            focusObscured: { enabled: true, ignore: [] },
          }
        : {}),
    });
  } finally {
    await page.close();
  }
}

const trapWidget = shell(
  '<button>Before</button><div id="picker" aria-label="Colour picker"><button>Red</button><button>Green</button><button>Blue</button></div><button>After</button>',
  "",
  wrap("#picker"),
);

describe("keyboard-trap", () => {
  test("a custom widget that wraps Tab with no way out is reported", async () => {
    const result = await sweep(trapWidget);
    expect(result.keyboardTrap?.records).toHaveLength(1);
    const [trap] = result.keyboardTrap?.records ?? [];
    expect(trap).toMatchObject({
      container: "#picker",
      name: "Colour picker",
      size: 3,
      outside: 2,
      entryTabs: 2,
      escape: "no-effect",
    });
    expect(result.focusVisible).toMatchObject({
      status: "partial",
      reason: expect.stringMatching(
        /^focus sweep reached \d+ of 5 focusable controls: keyboard trap at #picker/,
      ),
    });
    expect(result.pageChanged).toBe(false);
  });

  test("a dialog that Escape closes is not reported, and the page changed", async () => {
    const result = await sweep(
      shell(
        '<button>Page</button><div id="dialog" role="dialog" aria-modal="true"><button>Save</button><button>Delete</button></div><button>Footer</button>',
        "",
        wrap(
          "#dialog",
          'if (event.key === "Escape") { box.remove(); return; }',
        ),
      ),
    );
    expect(result.keyboardTrap).toEqual({ status: "ran", records: [] });
    expect(result.focusVisible.status).toBe("ran");
    expect(result.focusVisible.records.map((r) => r.name)).toContain("Footer");
    expect(result.pageChanged).toBe(true);
  });

  for (const [name, body, reason] of [
    [
      "a trapping dialog with a visible Close button",
      '<button>Page</button><div id="dialog" role="dialog"><button>Save</button><button>Close</button></div><button>Footer</button>',
      /^focus sweep reached 3 of 4 focusable controls: .*close control/,
    ],
    [
      "a trapping dialog over an inert background",
      '<div inert><button>Page</button><button>Footer</button></div><div id="dialog" role="dialog"><button>Save</button><button>Delete</button></div>',
      undefined,
    ],
  ] as const)
    test(`${name} is not reported`, async () => {
      const result = await sweep(shell(body, "", wrap("#dialog")));
      expect(result.keyboardTrap).toEqual({ status: "ran", records: [] });
      expect(result.pageChanged).toBe(false);
      // Focus stays in the dialog: unreached controls make the sweep partial.
      if (reason === undefined) expect(result.focusVisible.status).toBe("ran");
      else
        expect(result.focusVisible).toMatchObject({
          status: "partial",
          reason: expect.stringMatching(reason),
        });
    });

  test("a page with one focusable element is not reported", async () => {
    const result = await sweep(shell("<button>Only</button>"));
    expect(result.keyboardTrap).toEqual({ status: "ran", records: [] });
    expect(result.focusVisible.records.map((r) => r.name)).toEqual(["Only"]);
  });

  test("disabled, the sweep records the same focus-visible stops as before", async () => {
    const html = await readFile(
      join(
        import.meta.dirname,
        "fixtures/craft-rules/focus-visible-before.html",
      ),
      "utf8",
    );
    const on = await sweep(html);
    const off = await sweep(html, false);
    expect(off.keyboardTrap).toBeUndefined();
    expect(off.focusObscured).toBeUndefined();
    const stops = (r: typeof on) =>
      r.focusVisible.records.map(({ selector, changed }) => ({
        selector,
        changed,
      }));
    expect(stops(on)).toEqual(stops(off));
    expect(on.focusVisible.status).toBe(off.focusVisible.status);
  });
});

const header =
  "header{position:fixed;top:0;left:0;right:0;height:80px;background:#123}";

describe("focus-obscured", () => {
  test("a control scrolled under a fixed header is reported, naming it", async () => {
    // Focus does not scroll a control that is already inside the viewport.
    const result = await sweep(
      shell(
        '<header aria-label="Site"><span>Menu</span></header><div style="height:400px"></div><button id="target">Hidden</button><div style="height:2000px"></div>',
        header,
        "scrollTo(0, 400 - 20);",
      ),
    );
    expect(result.focusObscured?.records).toMatchObject([
      {
        selector: "#target",
        coveredBy: {
          selector: "html > body:nth-of-type(1) > header:nth-of-type(1)",
          name: "Site",
          position: "fixed",
        },
        tabs: 1,
      },
    ]);
  });

  test("a cookie banner over a control is reported; its own buttons are not", async () => {
    const result = await sweep(
      shell(
        '<div style="height:540px"></div><button id="target">Under</button><div id="cookies" style="position:fixed;bottom:0;left:0;right:0;height:100px;background:#fff;border-top:1px solid #ccc"><button>Accept</button></div>',
      ),
    );
    expect(result.focusObscured?.records.map((r) => r.selector)).toEqual([
      "#target",
    ]);
    expect(result.focusObscured?.records[0]?.coveredBy.selector).toBe(
      "#cookies",
    );
  });

  for (const [name, html] of [
    [
      "a control half under the header",
      shell(
        '<header></header><div style="height:400px"></div><button id="target" style="height:60px">Half</button><div style="height:2000px"></div>',
        header,
        "scrollTo(0, 400 - 50);",
      ),
    ],
    [
      "an opacity-0 input under a painted custom checkbox",
      shell(
        '<label style="position:relative;display:inline-block;width:24px;height:24px"><input type="checkbox" style="position:absolute;inset:0;margin:0;opacity:0"><span style="position:absolute;inset:0;background:#123"></span></label>',
      ),
    ],
  ] as const)
    test(`${name} is not reported`, async () => {
      const result = await sweep(html);
      expect(result.focusObscured).toEqual({ status: "ran", records: [] });
    });

  // Focus centres a control it scrolls into view. In a short list the
  // centre sits under the list's sticky header, unless scroll-padding keeps
  // the control clear of it.
  const scrolledUp = (guard: string) =>
    shell(
      '<div id="list"><header aria-label="List"></header><div style="height:400px"></div><button id="target">Above</button><div style="height:1000px"></div></div>',
      `#list{height:120px;overflow:auto}#target{height:30px}header{position:sticky;top:0;height:80px;background:#123}${guard}`,
      'document.querySelector("#list").scrollTop = 1000;',
    );
  test("a control focus scrolls under a sticky header is reported", async () => {
    const result = await sweep(scrolledUp(""));
    expect(result.focusObscured?.records).toMatchObject([
      { selector: "#target", coveredBy: { name: "List", position: "sticky" } },
    ]);
  });
  test("scroll-padding keeps the same control clear of the header", async () => {
    const result = await sweep(scrolledUp("#list{scroll-padding-top:88px}"));
    expect(result.focusObscured).toEqual({ status: "ran", records: [] });
  });
});

const srcdoc = (html: string) =>
  html.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const names = (result: Awaited<ReturnType<typeof sweep>>) =>
  result.focusVisible.records.map((record) => record.name);

describe("sweep coverage", () => {
  test("a cycle that Escape then Tab releases is not reported, and the sweep carries on", async () => {
    const result = await sweep(
      shell(
        '<button>Before</button><div id="editor"><button>Bold</button><button>Italic</button></div><div style="height:540px"></div><button id="one">One</button><button>Two</button><button>Three</button><div id="cookies" style="position:fixed;bottom:0;left:0;right:0;height:100px;background:#fff;border-top:1px solid #ccc"></div>',
        "",
        `let released = false;
        document.querySelector("#editor").addEventListener("keydown", (event) => {
          if (event.key === "Escape") { released = true; return; }
          if (event.key !== "Tab" || released) return;
          const items = [...document.querySelectorAll("#editor button")];
          event.preventDefault();
          items[(items.indexOf(document.activeElement) + 1) % items.length].focus();
        });`,
      ),
    );
    expect(result.keyboardTrap?.records).toEqual([]);
    expect(names(result)).toEqual([
      "Before",
      "Bold",
      "Italic",
      "One",
      "Two",
      "Three",
    ]);
    expect(result.focusVisible.status).toBe("ran");
    // Reaching One took Escape: the reproduction names every key, not a
    // Tab count that lands somewhere else.
    expect(result.focusObscured?.records[0]).toMatchObject({
      selector: "#one",
      keys: expect.stringMatching(/Shift\+Tab ×10, Escape, Tab/),
    });
  });

  test("a cycle that focus visits once and leaves does not end the sweep", async () => {
    const result = await sweep(
      shell(
        '<button>A</button><div id="w"><button>B</button><button>C</button></div><div style="height:540px"></div><button id="d">D</button><button>E</button><button>F</button><div id="cookies" style="position:fixed;bottom:0;left:0;right:0;height:100px;background:#fff;border-top:1px solid #ccc"></div>',
        "",
        `let bounced = false;
        document.querySelector("#w").addEventListener("keydown", (event) => {
          if (event.key !== "Tab" || bounced || document.activeElement.textContent !== "C") return;
          bounced = true;
          event.preventDefault();
          document.querySelector("#w button").focus();
        });`,
      ),
    );
    expect(result.keyboardTrap?.records).toEqual([]);
    expect(names(result)).toEqual(["A", "B", "C", "D", "E", "F"]);
    expect(result.focusVisible.status).toBe("ran");
    // Four Tabs to the bounce, then two more in the trap test reach D.
    const [d] = result.focusObscured?.records ?? [];
    expect(d).toMatchObject({ selector: "#d", tabs: 6 });
    expect(d?.keys).toBeUndefined();
  });

  test("a trap inside a same-origin iframe is reported", async () => {
    const result = await sweep(
      shell(
        `<button>Before</button><iframe id="frame" srcdoc="${srcdoc(trapWidget)}"></iframe><button>After</button>`,
      ),
    );
    expect(result.keyboardTrap?.records).toHaveLength(1);
    const [trap] = result.keyboardTrap?.records ?? [];
    expect(trap?.container).toBe("#frame >> #picker");
    expect(trap?.outside).toBeGreaterThanOrEqual(2);
  });

  test("controls in a same-origin iframe are judged in page coordinates", async () => {
    const inner = shell(
      '<header aria-label="Inner"></header><div style="height:400px"></div><button id="target">Hidden</button><div style="height:2000px"></div>',
      header,
      "scrollTo(0, 400 - 20);",
    );
    const result = await sweep(
      shell(
        `<div style="height:120px"></div><button>Before</button><iframe id="frame" style="display:block;width:600px;height:300px;border:0" srcdoc="${srcdoc(inner)}"></iframe><button>After</button>`,
      ),
    );
    expect(names(result)).toEqual(["Before", "Hidden", "After"]);
    const target = result.focusVisible.records[1];
    expect(target?.selector).toBe("#frame >> #target");
    expect(target?.rect.y).toBeGreaterThanOrEqual(120);
    expect(result.focusObscured?.records).toMatchObject([
      {
        selector: "#frame >> #target",
        coveredBy: { name: "Inner", position: "fixed" },
      },
    ]);
  });

  test("a cross-origin iframe is listed as not judged", async () => {
    const result = await sweep(
      shell(
        `<button>Before</button><iframe id="x" title="Map" sandbox="allow-scripts" srcdoc="<button>In</button>"></iframe><button>After</button>`,
      ),
    );
    expect(result.focusFramesNotJudged).toEqual([
      { selector: "#x", name: "Map", origin: "opaque" },
    ]);
    expect(names(result)).toEqual(["Before", "After"]);
    expect(result.focusVisible.status).toBe("ran");
  });
});

const background = Array.from(
  { length: 10 },
  (_, i) => `<button>Page ${i + 1}</button>`,
).join("");
const modalButtons =
  "<button>Save</button><button>Delete</button><button>Close</button>";

describe("modal dialogs", () => {
  test("an aria-modal dialog whose controls are all reached reads ran", async () => {
    const result = await sweep(
      shell(
        `<div id="dialog" role="dialog" aria-modal="true">${modalButtons}</div>${background}`,
        "",
        wrap("#dialog"),
      ),
    );
    expect(result.focusVisible.status).toBe("ran");
    expect(result.keyboardTrap).toEqual({ status: "ran", records: [] });
    expect(names(result)).toEqual(["Save", "Delete", "Close"]);
  });

  test("a <dialog> opened with showModal() reads ran", async () => {
    const result = await sweep(
      shell(
        `${background}<dialog id="dialog">${modalButtons}</dialog>`,
        "",
        'document.querySelector("#dialog").showModal(); document.activeElement?.blur();',
      ),
    );
    // Chromium may start past the first control; the background stays inert.
    expect(result.focusVisible.status).toBe("ran");
    expect(names(result).every((name) => !name.startsWith("Page"))).toBe(true);
  });

  test("a non-modal dialog still counts the controls behind it", async () => {
    const result = await sweep(
      shell(
        `<div id="dialog" role="dialog" aria-modal="false">${modalButtons}</div>${background}`,
        "",
        wrap("#dialog"),
      ),
    );
    expect(result.focusVisible).toMatchObject({
      status: "partial",
      reason: expect.stringMatching(
        /^focus sweep reached 3 of 13 focusable controls: .*close control/,
      ),
    });
  });

  test("a modal that holds focus on some of its controls reports as before", async () => {
    const result = await sweep(
      shell(
        `<div id="dialog" role="dialog" aria-modal="true">${modalButtons}<button>Help</button></div>${background}`,
        "",
        `const box = document.querySelector("#dialog");
        box.addEventListener("keydown", (event) => {
          if (event.key !== "Tab") return;
          const items = [...box.querySelectorAll("button")].slice(0, 3);
          const at = items.indexOf(document.activeElement);
          event.preventDefault();
          items[(at + 1) % items.length].focus();
        });`,
      ),
    );
    expect(result.focusVisible).toMatchObject({
      status: "partial",
      reason: expect.stringMatching(
        /^focus sweep reached 3 of 14 focusable controls: .*close control/,
      ),
    });
  });
});

test("a cycle through a same-origin iframe with nothing focusable is labelled so", async () => {
  const inner = shell(
    "<p>Empty</p>",
    "",
    'addEventListener("keydown", (event) => { if (event.key !== "Tab") return; event.preventDefault(); parent.document.querySelector("#a").focus(); });',
  );
  const result = await sweep(
    shell(
      `<button id="a">A</button><iframe id="frame" srcdoc="${srcdoc(inner)}"></iframe><button>After</button>`,
      "",
      'document.querySelector("#a").addEventListener("keydown", (event) => { if (event.key !== "Tab") return; event.preventDefault(); document.querySelector("#frame").focus(); });',
    ),
  );
  const scan = result.focusVisible;
  const reason = scan.status === "partial" ? scan.reason : "";
  expect(reason).toContain("a same-origin iframe with nothing focusable");
  expect(reason).not.toContain("cross-origin");
});
