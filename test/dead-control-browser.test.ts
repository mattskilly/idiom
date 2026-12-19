import type { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { probeControls, recordClickRequests } from "../src/capture/probe.js";
import { observationArtifactSchema } from "../src/checks/artifact-schema.js";
import { deadControlCheck } from "../src/checks/dead-control.js";
import { observePage } from "../src/checks/observe.js";
import type { ObservationArtifact, ProbeResult } from "../src/checks/types.js";
import { type ReviewedFixture, reviewFixture } from "./benchmark-support.js";

let browser: Browser;
let results: ProbeResult[] = [];
let observations: ObservationArtifact;
let findings: ReviewedFixture;
const html = await readFile(
  join(import.meta.dirname, "fixtures/dead-control/intent.html"),
  "utf8",
);
const selected = [
  "desktop",
  "light",
  "default",
  "colors",
  "home",
  "radio",
  "live-radio",
  "role-tab",
  "role-radio",
];
const handles = [
  "draggable",
  "description",
  "move",
  "drag",
  "reorder",
  "menu-move",
];
const dead = [
  "color-cancel",
  "color-ancestor",
  "color-disabled",
  "color-fieldset",
  "color-inert",
  "date-disabled",
  "text-picker",
  "dead",
  "false-current",
  "empty-current",
  "false-drag",
  "whole-word",
];
const listenerCount = (page: Page, event: string) =>
  (page as unknown as EventEmitter).listenerCount(event);
const result = (id: string) =>
  results.find((entry) => entry.selector === `#${id}`);
const deadFindings = () =>
  findings
    .map(({ candidate }) => candidate)
    .filter((candidate) => candidate.category === "dead-control");

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  findings = await reviewFixture(browser, html, {
    probe: true,
    checks: { probe: { respectControlIntent: true } },
    onObservations: (captured) => {
      observations = captured;
      if (captured.version === 2) results = captured.probe?.results ?? [];
    },
  });
}, 60_000);
afterAll(async () => {
  await browser.close();
});

test("records selected controls and drag handles as explicit skips (#54)", () => {
  for (const id of selected) {
    expect(result(id)?.skipped, id).toMatch(/already selected/);
    expect(result(id)).toMatchObject({
      effects: [],
      persistent: true,
      region: 'main "Editor"',
    });
  }
  for (const id of handles) {
    expect(result(id)?.skipped, id).toMatch(/drag handle/);
    expect(result(id)?.effects).toEqual([]);
  }
  expect(result("menu-light")).toMatchObject({
    name: "Account › Light",
    persistent: false,
    region: 'menu "Account"',
    skipped: "already selected: aria-checked",
    effects: [],
  });
  expect(result("menu-move")).toMatchObject({
    name: "Account › Move item",
    persistent: false,
    region: 'menu "Account"',
  });
  expect(result("desktop")?.repeated).toBe(true);
  for (const id of [...selected, ...handles, "menu-light"])
    expect(
      deadFindings().some((candidate) => candidate.selectorHint === `#${id}`),
      id,
    ).toBe(false);
  for (const id of ["unselected-radio", "unselected-tab", "current-link"])
    expect(result(id), id).toBeUndefined();
  expect(new Set(results.map((entry) => entry.selector)).size).toBe(
    results.length,
  );
});

test("records real file choosers and native pickers while inert openers remain dead (#54)", () => {
  expect(result("upload")).toMatchObject({
    effects: expect.arrayContaining(["filechooser"]),
    primary: true,
  });
  for (const id of ["date-open", "select-open", "color-open", "color-second"])
    expect(result(id), id).toMatchObject({
      effects: expect.arrayContaining(["picker"]),
      primary: true,
    });
  for (const id of [
    "upload",
    "date-open",
    "select-open",
    "color-open",
    "color-second",
  ]) {
    expect(result(id)?.skipped, id).toBeUndefined();
    expect(result(id)?.signature, id).toBeUndefined();
    expect(
      deadFindings().some((candidate) => candidate.selectorHint === `#${id}`),
      id,
    ).toBe(false);
  }
  for (const id of dead) {
    expect(result(id), id).toMatchObject({ effects: [], primary: false });
    expect(result(id)?.skipped, id).toBeUndefined();
    expect(
      deadFindings().some((candidate) => candidate.selectorHint === `#${id}`),
      id,
    ).toBe(true);
  }
  expect(
    deadFindings().find(
      (candidate) => candidate.selectorHint === "#false-toggle",
    )?.rule,
  ).toBe("idiom:toggle-without-state");
});

test("stored skip and picker evidence round-trips and suppresses findings without capture settings", () => {
  const stored = observationArtifactSchema.parse(
    JSON.parse(JSON.stringify(observations)),
  );
  const replay = deadControlCheck.run({
    tuple: { observations: stored },
  } as Parameters<typeof deadControlCheck.run>[0]);
  expect(
    replay.candidates.map((candidate) => [
      candidate.selectorHint,
      candidate.rule,
    ]),
  ).toEqual(
    deadFindings().map((candidate) => [candidate.selectorHint, candidate.rule]),
  );
  expect(
    replay.candidates.find((candidate) => candidate.selectorHint === "#dead")
      ?.rule,
  ).toBe("idiom:control-does-nothing");
});

test("skips never hover or click, including live radio state and reopened menu items", async () => {
  const page = await browser.newPage();
  const actions: Array<{ kind: string; id: string }> = [];
  await page.exposeFunction("recordIntent", (kind: string, id: string) =>
    actions.push({ kind, id }),
  );
  const tracked = html
    .replace(
      "window.intentActions.push(event.target.id)",
      "window.recordIntent('click', event.target.id)",
    )
    .replace(
      "(window.intentHovers ??= []).push(event.target.id)",
      "window.recordIntent('hover', event.target.id)",
    );
  await page.setContent(tracked);
  try {
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 20,
      respectControlIntent: true,
      restore: async () => {
        await page.setContent(tracked);
      },
    });
    expect(artifact.status).toBe("ran");
    for (const id of [...selected, ...handles, "menu-light"])
      expect(
        actions.filter((action) => action.id === id),
        id,
      ).toEqual([]);
    expect(actions).toContainEqual({ kind: "click", id: "dead" });
  } finally {
    await page.close();
  }
}, 60_000);

test.each([undefined, false])(
  "omitted/false intent retains classification with unconditional chooser protection (%s)",
  async (respectControlIntent) => {
    const page = await browser.newPage();
    await page.setContent(html);
    try {
      const artifact = await probeControls({
        page,
        skip: [],
        maxControls: 80,
        waitMs: 20,
        ...(respectControlIntent === undefined ? {} : { respectControlIntent }),
        restore: async () => {
          await page.setContent(html);
        },
      });
      expect(artifact.status).toBe("ran");
      for (const id of [
        "desktop",
        "light",
        "default",
        "move",
        "date-open",
        "color-open",
      ])
        expect(
          artifact.results.find((entry) => entry.selector === `#${id}`),
          id,
        ).toMatchObject({ effects: [] });
      expect(
        artifact.results.find((entry) => entry.selector === "#upload")?.effects,
      ).toContain("filechooser");
      // Selection skips always apply: a selected tab, current item or
      // checked menu radio is a no-op by design. Pressed toggles, a
      // role-less aria-checked and drag handles stay opt-in.
      const skipped = Object.fromEntries(
        artifact.results
          .filter((entry) => entry.skipped !== undefined)
          .map((entry) => [entry.selector, entry.skipped]),
      );
      expect(skipped).toEqual({
        "#colors": "already selected: aria-selected",
        "#home": "already selected: aria-current",
        "#menu-light": "already selected: aria-checked",
      });
      for (const id of ["radio", "live-radio", "role-tab", "role-radio"])
        expect(
          artifact.results.find((entry) => entry.selector === `#${id}`),
          id,
        ).toBeUndefined();
    } finally {
      await page.close();
    }
  },
  60_000,
);

test("native color activation bypasses showPicker and repeated probes restore wrappers and listeners", async () => {
  const page = await browser.newPage();
  await page.setContent(html);
  await page.evaluate(() => {
    const originalInput = HTMLInputElement.prototype.showPicker;
    const originalSelect = HTMLSelectElement.prototype.showPicker;
    let calls = 0;
    const forwarding = function (this: HTMLInputElement) {
      calls += 1;
      return originalInput.call(this);
    };
    HTMLInputElement.prototype.showPicker = forwarding;
    const active = new Set<EventListenerOrEventListenerObject>();
    const add = document.addEventListener;
    const remove = document.removeEventListener;
    document.addEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === "click" && options === true && listener)
        active.add(listener);
      return add.call(this, type, listener, options);
    };
    document.removeEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === "click" && options === true && listener)
        active.delete(listener);
      return remove.call(this, type, listener, options);
    };
    Object.assign(window, {
      intentCleanup: () => ({
        calls,
        active: active.size,
        inputRestored: HTMLInputElement.prototype.showPicker === forwarding,
        selectRestored:
          HTMLSelectElement.prototype.showPicker === originalSelect,
        value: (document.getElementById("color") as HTMLInputElement).value,
      }),
    });
  });
  const baseline = ["request", "dialog", "popup", "filechooser"].map((event) =>
    listenerCount(page, event),
  );
  const skip = [
    "button:not(#color-open):not(#color-second):not(#dead)",
    "[role=tab]",
    "[role=radio]",
    "input[type=radio]",
  ];
  const before = await page.content();
  try {
    for (let run = 0; run < 2; run++) {
      const artifact = await probeControls({
        page,
        skip,
        maxControls: 80,
        waitMs: 20,
        respectControlIntent: true,
        restore: async () => {},
      });
      expect(artifact.status).toBe("ran");
      expect(artifact.results.map((entry) => entry.selector)).toEqual([
        "#color-open",
        "#color-second",
        "#dead",
      ]);
      expect(
        artifact.results
          .slice(0, 2)
          .every((entry) => entry.effects.includes("picker") && entry.primary),
      ).toBe(true);
      expect(artifact.results[2]).toMatchObject({
        effects: [],
        primary: false,
      });
      expect(
        await page.evaluate(() =>
          (window as unknown as { intentCleanup(): unknown }).intentCleanup(),
        ),
      ).toEqual({
        calls: 0,
        active: 0,
        inputRestored: true,
        selectRestored: true,
        value: "#123456",
      });
      expect(await page.content()).toBe(before);
      expect(
        ["request", "dialog", "popup", "filechooser"].map((event) =>
          listenerCount(page, event),
        ),
      ).toEqual(baseline);
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("failed clicks remove the chooser listener and picker wrappers", async () => {
  const page = await browser.newPage();
  await page.setContent(
    '<button id="failed" style="pointer-events:none">Unavailable</button><button id="dead">Inert</button>',
  );
  const before = await page.evaluate(() => {
    Object.assign(window, {
      originalPicker: HTMLInputElement.prototype.showPicker,
    });
    return Object.keys(window).filter((key) => key.startsWith("__idiom"));
  });
  const baseline = listenerCount(page, "filechooser");
  try {
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 20,
      respectControlIntent: true,
      restore: async () => {},
    });
    expect(artifact.results[0]?.skipped).toMatch(/not clickable/);
    expect(artifact.results[1]).toMatchObject({ effects: [] });
    expect(listenerCount(page, "filechooser")).toBe(baseline);
    expect(
      await page.evaluate(
        () =>
          HTMLInputElement.prototype.showPicker ===
          (window as unknown as { originalPicker: unknown }).originalPicker,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(() =>
        Object.keys(window).filter((key) =>
          /__idiom(?:Cleanup|PickerCount|Motion)$/.test(key),
        ),
      ),
    ).toEqual(before);
  } finally {
    await page.close();
  }
}, 30_000);

test("observation exceptions still dismiss native pickers and clean up instrumentation", async () => {
  const page = await browser.newPage();
  await page.setContent(
    '<input id="color" type="color" hidden><button onclick="window.pickerClicked=true;document.getElementById(\'color\').click()">Choose color</button>',
  );
  await page.evaluate(() => {
    Object.assign(window, {
      originalPicker: HTMLInputElement.prototype.showPicker,
    });
  });
  const baseline = listenerCount(page, "filechooser");
  const wait = page.waitForTimeout.bind(page);
  const spy = vi
    .spyOn(page, "waitForTimeout")
    .mockImplementation(async (ms) => {
      // Fail inside the active observation window: its quiescence polls wait
      // at most 25ms (settle waits are 30ms or more). The 400ms window leaves
      // room for a poll even when the page's evaluates are slow under load.
      if (
        ms <= 25 &&
        (await page.evaluate(
          () =>
            (window as unknown as { pickerClicked?: boolean }).pickerClicked,
        ))
      )
        throw new Error("observation interrupted");
      await wait(ms);
    });
  const press = vi.spyOn(page.keyboard, "press");
  try {
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 400,
      respectControlIntent: true,
      restore: async () => {},
    });
    expect(artifact).toMatchObject({
      status: "partial",
      reason: "probe stopped early: observation interrupted",
    });
    expect(listenerCount(page, "filechooser")).toBe(baseline);
    expect(
      await page.evaluate(
        () =>
          HTMLInputElement.prototype.showPicker ===
          (window as unknown as { originalPicker: unknown }).originalPicker,
      ),
    ).toBe(true);
    expect(press).toHaveBeenCalledWith("Escape");
  } finally {
    spy.mockRestore();
    press.mockRestore();
    await page.close();
  }
}, 30_000);

test("classification reads restored state and skipped candidates retain coverage limits", async () => {
  const page = await browser.newPage();
  const content =
    '<button id="first" onclick="document.body.dataset.changed=\'yes\'">First action</button><button id="choice" aria-pressed="false">Current choice</button><button id="last">Last</button>';
  await page.setContent(content);
  try {
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 2,
      waitMs: 20,
      respectControlIntent: true,
      restore: async () => {
        await page.setContent(
          content.replace('aria-pressed="false"', 'aria-pressed="true"'),
        );
      },
    });
    expect(artifact).toMatchObject({
      status: "partial",
      reason: "probed 2 of 3 controls (checks.probe.maxControls)",
    });
    expect(artifact.results).toHaveLength(3);
    expect(artifact.results[1]).toMatchObject({
      selector: "#choice",
      effects: [],
      skipped: "already selected: aria-pressed",
    });
    expect(artifact.results[2]).toMatchObject({
      selector: "#last",
      status: "not-reached",
      skipped: "not reached: checks.probe.maxControls",
    });
  } finally {
    await page.close();
  }
});

test("picker methods are feature-detected and supported datalist calls use the native API", async () => {
  const page = await browser.newPage();
  await page.setContent(`<input id="suggestions" list="choices" aria-label="Suggestion"><datalist id="choices"><option value="Example"></datalist>
    <button id="datalist-open" onclick="document.getElementById('suggestions').showPicker()">Choose suggestion</button>
    <button id="dead">Inert</button>`);
  try {
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 20,
      respectControlIntent: true,
      restore: async () => {},
    });
    expect(artifact.results[0]).toMatchObject({
      selector: "#datalist-open",
      effects: expect.arrayContaining(["picker"]),
      primary: true,
    });
    expect(artifact.results[1]).toMatchObject({
      selector: "#dead",
      effects: [],
    });
    await page.evaluate(() => {
      Reflect.deleteProperty(HTMLInputElement.prototype, "showPicker");
      Reflect.deleteProperty(HTMLSelectElement.prototype, "showPicker");
    });
    await page.setContent(`<input id="date" type="date" hidden>
      <button id="missing" onclick="try { document.getElementById('date').showPicker() } catch {}">Unavailable picker</button>`);
    const unavailable = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 20,
      respectControlIntent: true,
      restore: async () => {},
    });
    expect(unavailable.results[0]).toMatchObject({
      selector: "#missing",
      effects: [],
      primary: false,
    });
    expect(
      await page.evaluate(() => [
        typeof HTMLInputElement.prototype.showPicker,
        typeof HTMLSelectElement.prototype.showPicker,
      ]),
    ).toEqual(["undefined", "undefined"]);
  } finally {
    await page.close();
  }
}, 30_000);

test("non-opening range and listbox showPicker calls remain dead controls", async () => {
  const content = await readFile(
    join(import.meta.dirname, "fixtures/dead-control/non-opening-pickers.html"),
    "utf8",
  );
  const page = await browser.newPage();
  const attempts: Array<{ id: string; open: boolean; focusOnOpener: boolean }> =
    [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction(
    "recordPickerAttempt",
    (attempt: (typeof attempts)[number]) => attempts.push(attempt),
  );
  await page.setContent(content);
  try {
    const captured = await observePage(page, { status: "not-configured" });
    const probe = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 20,
      respectControlIntent: true,
      restore: async () => {
        await page.setContent(content);
      },
    });
    expect(probe.status).toBe("ran");
    expect(errors).toEqual([]);
    expect(attempts).toEqual(
      ["range", "multiple", "listbox", "dropdown"].map((id) => ({
        id,
        open: id === "dropdown",
        focusOnOpener: true,
      })),
    );
    const stored = observationArtifactSchema.parse(
      JSON.parse(JSON.stringify({ ...captured, probe })),
    );
    const replay = deadControlCheck.run({
      tuple: { observations: stored },
    } as Parameters<typeof deadControlCheck.run>[0]);
    expect(
      probe.results.find((entry) => entry.selector === "#dropdown-open"),
    ).toMatchObject({ effects: ["picker"], primary: true });
    expect(
      replay.candidates.some(
        (candidate) => candidate.selectorHint === "#dropdown-open",
      ),
    ).toBe(false);
    for (const id of ["range", "multiple", "listbox"]) {
      const selector = `#${id}-open`;
      const result = probe.results.find((entry) => entry.selector === selector);
      expect.soft(result, id).toMatchObject({ effects: [], primary: false });
      expect.soft(result?.skipped, id).toBeUndefined();
      expect
        .soft(
          replay.candidates.find(
            (candidate) => candidate.selectorHint === selector,
          )?.rule,
          id,
        )
        .toBe("idiom:control-does-nothing");
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("intent lookup on a control missing after restore does not stop the probe", async () => {
  const page = await browser.newPage();
  await page.setContent(`<main>
    <button id="hide" onclick="document.getElementById('gone').remove()">Hide B</button>
    <button id="gone">Bravo</button>
    <button id="after">Charlie</button>
  </main>`);
  try {
    const started = Date.now();
    const probe = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 20,
      respectControlIntent: true,
      // The missing control spends ~1.5s in the intent lookup's attach wait
      // even on an idle host; give it headroom so a busy host's control
      // deadline doesn't read as the probe stopping.
      controlTimeoutMs: 10_000,
      restore: async () => {},
    });
    expect(probe.status).toBe("ran");
    expect(Date.now() - started).toBeLessThan(15_000);
    // Positional paths shift once B is removed, so the last path is missing.
    expect(probe.results.map((entry) => entry.selector)).toEqual([
      "#hide",
      "#gone",
      "#after",
    ]);
    expect(probe.results[2]?.skipped).toMatch(/^not clickable/);
  } finally {
    await page.close();
  }
}, 30_000);

test.each([true, false])(
  "a control missing after the lookup is not clickable at once (intent %s)",
  async (respectControlIntent) => {
    const page = await browser.newPage();
    await page.setContent(`<main>
    <button id="hide" onclick="document.getElementById('gone').remove()">Hide B</button>
    <button id="gone">Bravo</button>
    <button id="after">Charlie</button>
  </main>`);
    try {
      const probe = await probeControls({
        page,
        skip: [],
        maxControls: 80,
        waitMs: 20,
        respectControlIntent,
        restore: async () => {},
      });
      const missing = probe.results[2];
      expect(missing?.skipped).toBe("not clickable: control not found");
      // Well under the 5 s control timeout, and no click was tried.
      expect(missing?.elapsedMs ?? Number.POSITIVE_INFINITY).toBeLessThan(2500);
      expect(missing?.timings?.clickMs ?? 0).toBe(0);
    } finally {
      await page.close();
    }
  },
  30_000,
);

test("probe clicks never send mutating requests; declared restore steps still may", async () => {
  const { createServer } = await import("node:http");
  const methods: string[] = [];
  const server = createServer((request, response) => {
    if (request.url !== "/") methods.push(`${request.method} ${request.url}`);
    response.setHeader("content-type", "text/html");
    response.end(
      request.url === "/"
        ? `<form method="post" action="/book"><button id="book">Book this time</button></form>
           <button id="cancel" onclick="fetch('/booking',{method:'DELETE'})">Cancel this booking</button>
           <button id="refresh" onclick="fetch('/slots')">Refresh times</button>`
        : "ok",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/`);
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 100,
      respectControlIntent: true,
      restore: async (target) => {
        await target.goto(`${origin}/`);
        await target.evaluate(() => fetch("/setup", { method: "POST" }));
      },
    });
    const effects = (id: string) =>
      artifact.results.find((entry) => entry.selector === `#${id}`)?.effects;
    expect(methods.filter((entry) => !entry.startsWith("POST /setup"))).toEqual(
      expect.not.arrayContaining([
        expect.stringMatching(/^(?:POST|PUT|PATCH|DELETE) /),
      ]),
    );
    expect(methods).toContain("GET /slots");
    expect(methods).toContain("POST /setup");
    expect(effects("book")).toContain("network");
    expect(effects("cancel")).toContain("network");
    // The capture page is reused by the next tuple, whose steps may submit.
    await page.evaluate(() => fetch("/after", { method: "POST" }));
    expect(methods).toContain("POST /after");
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
}, 30_000);

test("background requests never excuse a dead control; requests the click starts do", async () => {
  const { createServer } = await import("node:http");
  const methods: string[] = [];
  const server = createServer((request, response) => {
    if (request.url !== "/") methods.push(`${request.method} ${request.url}`);
    response.setHeader("content-type", "text/html");
    response.end(
      request.url === "/"
        ? `<p id="out"></p>
           <button id="name-version" onclick="window.draft = ''">Name this version</button>
           <button id="load" onclick="fetch('/api/item').then((r) => r.text()).then((t) => { document.getElementById('out').textContent = t; })">Load item</button>
           <button id="save" onclick="fetch('/api/save',{method:'POST'}).catch(() => {})">Save</button>
           <button id="save-async" onclick="(async () => { await Promise.resolve(); fetch('/api/save',{method:'POST'}).catch(() => {}); })()">Save later</button>
           <button id="track" onclick="navigator.sendBeacon('/api/track')">Track</button>
           <script>
             setInterval(() => fetch('/api/poll?t=' + Date.now()).catch(() => {}), 40);
             setInterval(() => fetch('/api/autosave', { method: 'POST' }).catch(() => {}), 60);
           </script>`
        : request.url === "/api/item"
          ? "Item loaded"
          : "ok",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  // As capture arms a probe context, so the page's own timers are wrapped.
  const context = await browser.newContext();
  await context.addInitScript(recordClickRequests);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/`);
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 100,
      respectControlIntent: true,
      restore: async (target) => {
        await target.goto(`${origin}/`);
      },
    });
    const result = (id: string) =>
      artifact.results.find((entry) => entry.selector === `#${id}`);
    expect(result("name-version")).toMatchObject({ effects: [] });
    expect(result("name-version")?.backgroundRequests).toContain(
      "GET /api/poll",
    );
    expect(
      result("name-version")?.backgroundRequests?.some((label) =>
        label.includes("?"),
      ),
    ).toBe(false);
    expect(result("load")?.effects).toEqual(
      expect.arrayContaining(["dom", "network"]),
    );
    expect(result("save")?.effects).toContain("network");
    expect(result("save-async")?.effects).toContain("network");
    expect(result("track")?.effects).toEqual([]);
    const observation = observationArtifactSchema.parse({
      ...observations,
      elements: [],
      probe: artifact,
    });
    const candidates = deadControlCheck.run({
      tuple: { observations: observation },
    } as Parameters<typeof deadControlCheck.run>[0]).candidates;
    const dead = (id: string) =>
      candidates.find((candidate) => candidate.selectorHint === `#${id}`);
    expect(dead("name-version")?.rule).toBe("idiom:control-does-nothing");
    expect(dead("name-version")?.explanation).toContain(
      "only background requests observed",
    );
    expect(dead("track")?.rule).toBe("idiom:control-does-nothing");
    for (const id of ["load", "save", "save-async"])
      expect(dead(id), id).toBeUndefined();
    expect(
      methods.filter((entry) => entry.startsWith("POST /api/save")),
    ).toEqual([]);
  } finally {
    await context.close();
    await new Promise((resolve) => server.close(resolve));
  }
}, 60_000);

test("a request sent from an overdue page timer is never attributed to the click", async () => {
  const context = await browser.newContext();
  await context.addInitScript(recordClickRequests);
  const page = await context.newPage();
  try {
    await page.route("http://app.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          new URL(route.request().url()).pathname === "/"
            ? `<button id="save">Save</button>
               <script>
                 document.getElementById("save").addEventListener("click", async () => {
                   fetch("/api/save", { method: "POST" }).catch(() => {});
                   await Promise.resolve();
                   fetch("/api/save-later", { method: "POST" }).catch(() => {});
                 });
               </script>`
            : "ok",
      }),
    );
    await page.goto("http://app.test/");
    const seen = await page.evaluate(async () => {
      const recorder = (
        window as unknown as {
          __idiomRequests: { armed: boolean; initiated: { url: string }[] };
        }
      ).__idiomRequests;
      recorder.armed = true;
      const post = () =>
        fetch("/api/autosave", { method: "POST" }).catch(() => {});
      const click = () =>
        document
          .getElementById("save")
          ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
      const take = () =>
        recorder.initiated.splice(0).map(({ url }) => new URL(url).pathname);
      // Spin until every pending timer is overdue, as on a busy host.
      const busy = () => {
        const until = performance.now() + 30;
        while (performance.now() < until);
      };

      // An overdue timeout, the click dispatched in the same task.
      const args: unknown[] = [];
      let cancelledRan = false;
      setTimeout(
        (...given: unknown[]) => {
          args.push(...given);
          post();
        },
        0,
        "a",
        2,
      );
      clearTimeout(
        setTimeout(() => {
          cancelledRan = true;
        }, 0),
      );
      busy();
      click();
      await settle();
      const afterTimeout = take();

      // An overdue interval tick alone. The click comes from a message task
      // posted after the spin, so the tick, already queued when that task
      // runs, fires between the click and the window's reset.
      let ticks = 0;
      const interval = setInterval(() => {
        ticks += 1;
        clearInterval(interval);
        post();
      }, 1);
      const channel = new MessageChannel();
      channel.port1.onmessage = click;
      busy();
      channel.port2.postMessage(null);
      await settle();
      const afterInterval = take();
      recorder.armed = false;
      return { afterTimeout, afterInterval, args, cancelledRan, ticks };
    });
    expect(seen).toEqual({
      afterTimeout: ["/api/save", "/api/save-later"],
      afterInterval: ["/api/save", "/api/save-later"],
      args: ["a", 2],
      cancelledRan: false,
      ticks: 1,
    });
  } finally {
    await context.close();
  }
});

/** The save page of the overdue-timer test, with extra markup and script. */
const savePage = (
  extra = "",
  stop = false,
) => `<button id="save">Save</button>${extra}
  <script>
    document.getElementById("save").addEventListener("click", async (event) => {
      ${stop ? "event.stopPropagation();" : ""}
      fetch("/api/save", { method: "POST" }).catch(() => {});
      await Promise.resolve();
      fetch("/api/save-later", { method: "POST" }).catch(() => {});
    });
  </script>`;

test("a request sent from a resolved fetch, an animation frame or a message is never attributed to the click", async () => {
  const context = await browser.newContext();
  await context.addInitScript(recordClickRequests);
  const page = await context.newPage();
  try {
    await page.route("http://app.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/slow")
        await new Promise((resolve) => setTimeout(resolve, 20));
      await route.fulfill({
        contentType: "text/html",
        body:
          path === "/"
            ? savePage(`<button id="ping">Ping</button>
                <button id="schedule">Schedule</button>
                <script>
                  document.getElementById("ping").addEventListener("click", () => {
                    // Posted to a port nothing listens on: never received.
                    new MessageChannel().port2.postMessage(null);
                    fetch("/api/ping", { method: "POST" }).catch(() => {});
                  });
                  const scheduler = new MessageChannel();
                  scheduler.port1.onmessage = () =>
                    fetch("/api/effect", { method: "POST" }).catch(() => {});
                  document.getElementById("schedule").addEventListener("click", () =>
                    scheduler.port2.postMessage(null));
                  window.addEventListener("message", (event) => {
                    if (event.data === "background")
                      fetch("/api/message", { method: "POST" }).catch(() => {});
                  });
                </script>`)
            : "ok",
      });
    });
    await page.goto("http://app.test/");
    const seen = await page.evaluate(async () => {
      const recorder = (
        window as unknown as {
          __idiomRequests: { armed: boolean; initiated: { url: string }[] };
        }
      ).__idiomRequests;
      recorder.armed = true;
      const post = (path: string) =>
        fetch(path, { method: "POST" }).catch(() => {});
      const click = (id = "save") =>
        document
          .getElementById(id)
          ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
      const take = () =>
        recorder.initiated.splice(0).map(({ url }) => new URL(url).pathname);
      const busy = (ms: number) => {
        const until = performance.now() + ms;
        while (performance.now() < until);
      };
      // The click comes from a message task posted after the spin, so a
      // task already queued may run between the click and the window's reset.
      const clickAfterSpin = (ms: number) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => click();
        busy(ms);
        channel.port2.postMessage(null);
      };

      void fetch("/api/slow").then(() => post("/api/after-fetch"));
      clickAfterSpin(150);
      await settle();
      await settle();
      const afterFetch = take();

      requestAnimationFrame(() => post("/api/frame"));
      clickAfterSpin(40);
      await settle();
      const afterFrame = take();

      window.postMessage("background", "*");
      click();
      await settle();
      const afterMessage = take();

      // A post nothing receives leaves no credit for the next click.
      click("ping");
      await settle();
      const afterPing = take();
      window.postMessage("background", "*");
      click();
      await settle();
      const afterStale = take();

      click("schedule");
      await settle();
      const afterSchedule = take();
      recorder.armed = false;
      return {
        afterFetch,
        afterFrame,
        afterMessage,
        afterPing,
        afterStale,
        afterSchedule,
      };
    });
    const own = ["/api/save", "/api/save-later"];
    expect(seen).toEqual({
      afterFetch: own,
      afterFrame: own,
      afterMessage: own,
      afterPing: ["/api/ping"],
      afterStale: own,
      afterSchedule: ["/api/effect"],
    });
  } finally {
    await context.close();
  }
});

test("a document loaded before the init script never credits an overdue native timer", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.route("http://app.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          new URL(route.request().url()).pathname === "/"
            ? savePage(
                `<script>setInterval(() => fetch("/api/autosave", { method: "POST" }).catch(() => {}), 1);</script>`,
                true,
              )
            : "ok",
      }),
    );
    await page.goto("http://app.test/");
    await page.evaluate(recordClickRequests, true);
    const take = () =>
      page.evaluate(() =>
        (
          window as unknown as {
            __idiomRequests: { initiated: { url: string }[] };
          }
        ).__idiomRequests.initiated
          .splice(0)
          .map(({ url }) => new URL(url).pathname),
      );
    await page.evaluate(() => {
      (
        window as unknown as { __idiomRequests: { armed: boolean } }
      ).__idiomRequests.armed = true;
    });
    // Real input while the interval is overdue; the handler stops
    // propagation, so the click never bubbles to window.
    const spin = page.evaluate(() => {
      const until = performance.now() + 150;
      while (performance.now() < until);
    });
    await page.click("#save");
    await spin;
    await page.waitForTimeout(80);
    const real = await take();
    const synthetic = await page.evaluate(async () => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () =>
        document
          .getElementById("save")
          ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const until = performance.now() + 30;
      while (performance.now() < until);
      channel.port2.postMessage(null);
      await new Promise((resolve) => setTimeout(resolve, 80));
      const recorder = (
        window as unknown as {
          __idiomRequests: { armed: boolean; initiated: { url: string }[] };
        }
      ).__idiomRequests;
      recorder.armed = false;
      return recorder.initiated
        .splice(0)
        .map(({ url }) => new URL(url).pathname);
    });
    expect({ real, synthetic }).toEqual({
      real: ["/api/save", "/api/save-later"],
      // Its continuation runs after a message task's dispatch, outside it.
      synthetic: ["/api/save"],
    });
  } finally {
    await context.close();
  }
});

test("a click is attributed through a fetch reference the app captured at load", async () => {
  const { createServer } = await import("node:http");
  const methods: string[] = [];
  const server = createServer((request, response) => {
    if (request.url !== "/") methods.push(`${request.method} ${request.url}`);
    response.setHeader("content-type", "text/html");
    response.end(
      request.url === "/"
        ? `<button id="save" onclick="client.insert()">Save</button>
           <button id="rename" onclick="window.draft = ''">Name this version</button>
           <script>
             // A client that resolves fetch once, as supabase-js does.
             const client = {
               fetch: window.fetch.bind(window),
               insert() {
                 return this.fetch('/rest/items', { method: 'POST' })
                   .then(() => ({ error: null }), (error) => ({ error }))
                   .then(({ error }) => { if (error) console.warn(error); });
               },
             };
             const poll = window.fetch;
             setInterval(() => poll('/api/poll').catch(() => {}), 40);
           </script>`
        : "ok",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  // As capture arms a probe context, before the first document loads.
  const context = await browser.newContext();
  await context.addInitScript(recordClickRequests);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/`);
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 80,
      waitMs: 100,
      respectControlIntent: true,
      restore: async (target) => {
        await target.goto(`${origin}/`);
      },
    });
    const result = (id: string) =>
      artifact.results.find((entry) => entry.selector === `#${id}`);
    expect(result("save")?.effects).toContain("network");
    expect(result("save")?.primary).toBe(true);
    expect(result("rename")).toMatchObject({ effects: [] });
    expect(result("rename")?.backgroundRequests).toContain("GET /api/poll");
    expect(
      methods.filter((entry) => entry.startsWith("POST /rest/items")),
    ).toEqual([]);
  } finally {
    await context.close();
    await new Promise((resolve) => server.close(resolve));
  }
}, 60_000);

test("a background POST heartbeat inside the click's window never excuses a dead control; a click's does count", async () => {
  const context = await browser.newContext();
  await context.addInitScript(recordClickRequests);
  const page = await context.newPage();
  await page.route("http://poll.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body:
        new URL(route.request().url()).pathname === "/"
          ? `<button id="dead">Show details</button>
             <button id="save">Save</button>
             <script>
               const post = (url) => fetch(url, { method: 'POST' });
               // One scheduler channel, as a framework keeps. A busy
               // background tick posts a heartbeat job to it; the dead
               // control's click posts a job that changes nothing. The
               // input runs ahead of the queued heartbeat job, which then
               // runs inside the window the click's own post keeps open.
               const scheduler = new MessageChannel();
               scheduler.port1.onmessage = (event) => {
                 if (event.data === 'heartbeat') post('/api/heartbeat');
               };
               setInterval(() => {
                 scheduler.port2.postMessage('heartbeat');
                 const until = performance.now() + 20;
                 while (performance.now() < until);
               }, 5);
               document.getElementById('dead').addEventListener('click', () =>
                 scheduler.port2.postMessage('noop'));
               const xhr = (done) => {
                 const request = new XMLHttpRequest();
                 request.open('GET', '/api/state');
                 request.onload = done;
                 request.send();
               };
               document.getElementById('save').addEventListener('click', () =>
                 xhr(() => post('/api/save')));
             </script>`
          : "ok",
    }),
  );
  try {
    await page.goto("http://poll.test/");
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 10,
      waitMs: 150,
      respectControlIntent: true,
      restore: async (target) => {
        await target.goto("http://poll.test/");
      },
    });
    const result = (id: string) =>
      artifact.results.find((entry) => entry.selector === `#${id}`);
    expect(result("dead")?.effects).toEqual([]);
    expect(result("dead")?.backgroundRequests).toContain("POST /api/heartbeat");
    expect(result("save")?.effects).toContain("network");
    expect(artifact.attribution?.byInitiator).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
}, 60_000);

test("a control whose request follows a promise its click resolves is not dead", async () => {
  const context = await browser.newContext();
  await context.addInitScript(recordClickRequests);
  const page = await context.newPage();
  await page.route("http://wait.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body:
        new URL(route.request().url()).pathname === "/"
          ? `<button id="wait">Save draft</button>
             <button id="ok">Confirm</button>
             <button id="frame">Embed</button>
             <script>
               const post = (url) => fetch(url, { method: 'POST' });
               // Promises set up at load that the click resolves.
               let clicked;
               const waited = new Promise((resolve) => { clicked = resolve; });
               (async () => { await waited; post('/api/save'); })();
               document.getElementById('wait').addEventListener('click', () => clicked());
               let confirmed;
               new Promise((resolve) => { confirmed = resolve; })
                 .then(() => post('/api/confirm'));
               document.getElementById('ok').onclick = () => confirmed();
               // An inserted frame whose load reports.
               document.getElementById('frame').addEventListener('click', () => {
                 const frame = document.createElement('iframe');
                 frame.onload = () => post('/api/embedded');
                 frame.src = '/blank';
                 document.body.append(frame);
               });
             </script>`
          : "ok",
    }),
  );
  try {
    await page.goto("http://wait.test/");
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 10,
      waitMs: 150,
      respectControlIntent: true,
      restore: async (target) => {
        await target.goto("http://wait.test/");
      },
    });
    const result = (id: string) =>
      artifact.results.find((entry) => entry.selector === `#${id}`);
    expect(result("wait")?.effects).toContain("network");
    expect(result("ok")?.effects).toContain("network");
    expect(result("frame")?.effects).not.toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
