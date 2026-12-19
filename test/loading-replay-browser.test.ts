import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  createProbeSafetyLedger,
  type ProbeOptions,
  probeControls,
} from "../src/capture/probe.js";
import { createFlowProbeBudget } from "../src/capture/probe-budget.js";
import { createReplayLedger } from "../src/capture/replay-ledger.js";
import { actionTimelineArtifactSchema } from "../src/checks/artifact-schema.js";
import { loadingStateMissingCheck } from "../src/checks/loading-state.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type {
  ActionTimeline,
  ActionTimelineArtifact,
  HeldReplay,
} from "../src/checks/types.js";
import { checksConfigSchema } from "../src/schemas/project.js";
import { type LoadingServer, startLoadingServer } from "./loading-support.js";
import { emptyObservation, tupleFor } from "./motion-support.js";

let browser: Browser;
let server: LoadingServer;
beforeAll(async () => {
  browser = await chromium.launch();
  server = await startLoadingServer();
});
afterAll(async () => {
  await server.close();
  await browser.close();
});

/** Probe one fixture with the held replay on; returns the artifact and timelines. */
async function probe(path: string, options: Partial<ProbeOptions> = {}) {
  const page = await browser.newPage();
  const url = `${server.origin}/${path}`;
  let timelines: ActionTimelineArtifact | undefined;
  try {
    await page.goto(url);
    const artifact = await probeControls({
      page,
      skip: [],
      maxControls: 10,
      waitMs: 150,
      restore: async (active: Page) => {
        await active.goto(url);
      },
      heldReplay: { delayMs: 1500, withinMs: 1000, steps: [] },
      onTimelines: (recorded) => {
        timelines = recorded;
      },
      ...options,
    });
    if (timelines)
      actionTimelineArtifactSchema.parse(JSON.parse(JSON.stringify(timelines)));
    const slow = (timelines?.actions ?? []).filter(
      (action) => action.source === "slow-replay",
    );
    return { artifact, timelines, slow };
  } finally {
    await page.close();
  }
}
const heldOf = (actions: Array<{ held?: HeldReplay | undefined }>) => {
  const held = actions[0]?.held;
  if (!held) throw new Error("no held replay");
  return held;
};

test.each([
  ["display:none", "class", false],
  ["visibility:hidden", "data", false],
  ["opacity:0", "style", false],
  ["ancestor", "class", false],
  ["display:none", "remove", false],
  ["visible", "remove", true],
  ["visible", "hide", true],
  ["display:none", "reveal", true],
] as const)(
  "pending feedback: %s with %s",
  async (hidden, mutation, visibleChange) => {
    const page = await browser.newPage();
    let timelines: ActionTimelineArtifact | undefined;
    const setup = async (active: Page) => {
      await active.goto(`${server.origin}/loading-state/before.html`);
      await active.evaluate(
        ({ hidden, mutation }) => {
          document.body.innerHTML = `<main><h1>Items</h1><button id="load">Load items</button>
        <div id="wrapper"><p id="pending">Pending</p></div><ul id="list"><li>Existing item</li></ul></main>`;
          const pending = document.querySelector("#pending") as HTMLElement;
          const wrapper = document.querySelector("#wrapper") as HTMLElement;
          const load = document.querySelector("#load");
          const list = document.querySelector("#list");
          if (!load || !list) throw new Error("missing fixture controls");
          if (hidden === "ancestor") wrapper.style.display = "none";
          else if (hidden !== "visible") pending.style.cssText = hidden;
          load.addEventListener("click", async () => {
            if (mutation === "class") pending.classList.add("active");
            if (mutation === "data") pending.dataset.pending = "true";
            if (mutation === "style") pending.style.color = "red";
            if (mutation === "remove") pending.remove();
            if (mutation === "hide") pending.style.display = "none";
            if (mutation === "reveal") pending.style.display = "block";
            const response = await fetch("/api/items");
            const items = (await response.json()) as string[];
            list.replaceChildren(
              ...items.map((text) => {
                const li = document.createElement("li");
                li.textContent = text;
                return li;
              }),
            );
          });
        },
        { hidden, mutation },
      );
    };
    try {
      await setup(page);
      await probeControls({
        page,
        skip: [],
        maxControls: 1,
        waitMs: 150,
        restore: setup,
        heldReplay: { delayMs: 1500, withinMs: 1000, steps: [] },
        onTimelines: (recorded) => {
          timelines = recorded;
        },
      });
      if (!timelines) throw new Error("missing timelines");
      const slow = timelines.actions.filter((a) => a.source === "slow-replay");
      const held = heldOf(slow);
      if (!held.firstChange || held.releasedAt === null)
        throw new Error("missing release/change evidence");
      expect(held.indicators).toEqual([]);
      expect(held.changedAfterRelease).toBe(true);
      if (visibleChange)
        expect(held.firstChange.time).toBeLessThan(held.releasedAt);
      else
        expect(held.firstChange.time).toBeGreaterThanOrEqual(held.releasedAt);
      const tuple = {
        ...tupleFor(emptyObservation),
        timelines,
        observations: {
          ...emptyObservation,
          probe: {
            status: "ran" as const,
            results: [],
            heldReplay: { delayMs: 1500, queued: 1, ran: 1, notes: [] },
          },
        },
      };
      const result = loadingStateMissingCheck.run({
        tuple,
        tuples: [tuple],
        narrowViewport: false,
        config: checksConfigFrom(checksConfigSchema.parse({})),
      });
      if (visibleChange) expect(result.candidates).toEqual([]);
      else
        expect(result.candidates).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              rule: "idiom:loading-state-missing",
              selectorHint: "#load",
              verification: expect.objectContaining({
                params: expect.objectContaining({
                  selector: "#load",
                  requests: ["GET /api/items"],
                }),
              }),
            }),
          ]),
        );
    } finally {
      await page.close();
    }
  },
);

test("a held GET is released after delayMs and its result follows the release", async () => {
  const { artifact, slow } = await probe("loading-state/before.html");
  expect(artifact.heldReplay).toMatchObject({ queued: 1, ran: 1, notes: [] });
  expect(slow).toHaveLength(1);
  const held = heldOf(slow);
  expect(held.requests).toEqual([
    expect.objectContaining({
      method: "GET",
      path: "/api/items",
      forwarded: true,
    }),
  ]);
  expect(held.releasedAt).toBeGreaterThan(1400);
  expect(held.releasedAt).toBeLessThan(2200);
  expect(held.dispatched).toBe(true);
  expect(held.indicators).toEqual([]);
  expect(held.changedAfterRelease).toBe(true);
  expect(held.firstChange?.time).toBeGreaterThanOrEqual(held.releasedAt ?? 0);
  // The replay never publishes probe results of its own.
  expect(artifact.results).toHaveLength(1);
});

test("feedback within the window is recorded as indicators", async () => {
  const held = heldOf((await probe("loading-state/after.html")).slow);
  expect(held.indicators.map((indicator) => indicator.kind)).toEqual(
    expect.arrayContaining([
      "trigger-disabled",
      "trigger-busy",
      "control-text",
    ]),
  );
  expect(held.indicator?.time).toBeLessThan(200);
});

test("a route change: nav highlight is outside main, main changes only after release", async () => {
  const { slow } = await probe("route-change/before.html");
  const orders = slow.find((action) => action.held?.routeChange !== null);
  const held = heldOf(orders ? [orders] : []);
  expect(held.routeChange).toMatchObject({ to: "/orders" });
  expect(held.mainSelector).toBe("main");
  expect(held.indicators.filter((indicator) => indicator.inMain)).toEqual([]);
  expect(held.firstMainChange?.time).toBeGreaterThanOrEqual(
    held.releasedAt ?? 0,
  );
  expect(held.mainEmpty?.from).toBeLessThan(100);
});

test("a held POST never reaches the server; the second activation's duplicate is aborted too", async () => {
  const before = server.nonGet.length;
  const { slow } = await probe("double-submit/before.html");
  const held = heldOf(slow);
  expect(held.requests).toEqual([
    expect.objectContaining({
      method: "POST",
      path: "/api/save",
      forwarded: false,
    }),
  ]);
  expect(held.secondActivation.attempted).toBe(true);
  expect(held.secondActivation.duplicates).toEqual([
    expect.objectContaining({ method: "POST", path: "/api/save" }),
  ]);
  expect(
    slow[0]?.requests.find((request) => request.method === "POST")?.outcome,
  ).toBe("blocked");
  expect(server.nonGet.length).toBe(before);
});

test("a disabled trigger is not activated twice", async () => {
  const held = heldOf(
    (await probe("loading-exclusions/disabled-trigger.html")).slow,
  );
  expect(held.trigger.enabled).toBe(false);
  expect(held.secondActivation).toMatchObject({
    attempted: false,
    duplicates: [],
  });
});

test("third-party policy: the held POST is counted blocked and nothing non-safe is sent", async () => {
  const before = server.nonGet.length;
  const ledger = createProbeSafetyLedger([server.origin]);
  await probe("double-submit/before.html", {
    safety: { policy: "third-party", ledger },
  });
  expect(ledger.requests.sent.POST).toBeUndefined();
  expect(ledger.requests.blocked.POST).toBeGreaterThanOrEqual(2);
  expect(server.nonGet.length).toBe(before);
});

test("a small budget leaves a not-reached note and adds no timed-out results", async () => {
  const { artifact, slow } = await probe("loading-state/before.html", {
    stateTimeoutMs: 6000,
    controlTimeoutMs: 5000,
  });
  expect(slow).toEqual([]);
  expect(artifact.heldReplay?.notes).toEqual([
    "not reached: probe budget (1 held replays)",
  ]);
  expect(artifact.status).toBe("ran");
  expect(artifact.results).toHaveLength(1);
  expect(
    artifact.results.every((result) => result.status === "completed"),
  ).toBe(true);
});

test("images, scripts and cross-site requests are never held", async () => {
  const page = await browser.newPage();
  try {
    const url = `${server.origin}/loading-state/before.html`;
    const cross = server.origin.replace("127.0.0.1", "localhost");
    await page.goto(url);
    await page.evaluate((cross) => {
      const button = document.querySelector("#load") as HTMLButtonElement;
      button.addEventListener("click", () => {
        const image = new Image();
        image.src = "/pixel.png";
        document.body.append(image);
        const script = document.createElement("script");
        script.src = "/script.js";
        document.body.append(script);
        fetch(`${cross}/api/items`).catch(() => undefined);
      });
    }, cross);
    let timelines: ActionTimelineArtifact | undefined;
    await probeControls({
      page,
      skip: [],
      maxControls: 10,
      waitMs: 150,
      // Restoring keeps the extra listener so the replay sends the same mix.
      restore: async (active) => {
        await active.goto(url);
        await active.evaluate((cross) => {
          document.querySelector("#load")?.addEventListener("click", () => {
            const image = new Image();
            image.src = "/pixel.png";
            document.body.append(image);
            const script = document.createElement("script");
            script.src = "/script.js";
            document.body.append(script);
            fetch(`${cross}/api/items`).catch(() => undefined);
          });
        }, cross);
      },
      heldReplay: { delayMs: 1500, withinMs: 1000, steps: [] },
      onTimelines: (recorded) => {
        timelines = recorded;
      },
    });
    const held = heldOf(
      (timelines?.actions ?? []).filter((a) => a.source === "slow-replay"),
    );
    expect(held.requests.map((request) => request.path)).toEqual([
      "/api/items",
    ]);
    expect(held.requests[0]?.resourceType).toBe("fetch");
  } finally {
    await page.close();
  }
});

test("on a page with more controls than time, the clicks leave the held replay its reserve", async () => {
  const { artifact, slow } = await probe("loading-state/crowded.html", {
    stateTimeoutMs: 40_000,
    waitMs: 1500,
  });
  expect(artifact.status).not.toBe("timed-out");
  expect(artifact.heldReplay).toMatchObject({ queued: 1, ran: 1 });
  expect(slow).toHaveLength(1);
  expect(
    artifact.results.some(
      (result) => result.skipped === "not reached: held replay reserve",
    ),
  ).toBe(true);
}, 90_000);

test("with a state budget too small to start a held replay, the clicks keep no reserve", async () => {
  // 8 s is below the replay's 9500 ms start minimum: a reserve there would
  // only stop clicks for a replay that cannot start.
  const { artifact, slow } = await probe("loading-state/crowded.html", {
    stateTimeoutMs: 8000,
    waitMs: 350,
  });
  expect(
    artifact.results.some((result) =>
      /held replay reserve/.test(result.skipped ?? ""),
    ),
  ).toBe(false);
  // The state budget ends during the clicks, so the replay never runs.
  expect(artifact.heldReplay?.ran ?? 0).toBe(0);
  expect(slow).toEqual([]);
}, 30_000);

/** One held web step clicking `#load`, restored by a fresh `goto`. */
const heldLoadStep = (url: string) => ({
  delayMs: 1500,
  withinMs: 1000,
  steps: [
    {
      stepIndex: 1,
      replayKey: "k",
      action: "click" as const,
      selector: "#load",
      reach: async (page: Page) => {
        await page.goto(url);
      },
      perform: (page: Page) => page.locator("#load").click(),
    },
  ],
});

test.each([
  [200, false],
  [8000, true],
] as const)(
  "before a restore is measured, a reach of %i ms holds the clicks for the held reserve: %s",
  async (reachMs, held) => {
    // The first click leaves the page changed, so a restore is pending before
    // the second; none is measured yet, so the reach seeds its cost. Start
    // minimum 3×1500 + 5000 + reach, floor reserve that + 5350, threshold that
    // + reach. 200 ms: ~15.3 s against ~23.5 s left, so the clicks go on (the
    // old 15 s seed stopped them). 8000 ms: ~30.9 s, so they stop (before the
    // pending restore counted, they went on).
    const url = `${server.origin}/loading-state/persistent.html`;
    const { artifact } = await probe("loading-state/persistent.html", {
      stateTimeoutMs: 25_000,
      waitMs: 350,
      reachMs,
      heldReplay: heldLoadStep(url),
    });
    expect(artifact.results[0]).toMatchObject({
      selector: "#load",
      status: "completed",
      replayRequired: true,
    });
    expect(
      artifact.results[1]?.skipped === "not reached: held replay reserve",
    ).toBe(held);
  },
  60_000,
);

test("a held replay whose restore won't fit is not started", async () => {
  // Start minimum 3×1500 + 5000 + 8000 = 17500 > 15 s: the replay would
  // spend its restore and then time out.
  const url = `${server.origin}/loading-state/before.html`;
  const { artifact, slow } = await probe("loading-state/before.html", {
    stateTimeoutMs: 15_000,
    maxControls: 0,
    reachMs: 8000,
    heldReplay: heldLoadStep(url),
  });
  expect(slow).toEqual([]);
  expect(artifact.heldReplay?.ran ?? 0).toBe(0);
  expect(artifact.heldReplay?.notes).toContain(
    "not reached: probe budget (1 held replays)",
  );
  expect(
    (artifact.heldReplay?.notes ?? []).some((note) =>
      /held replay timed out/.test(note),
    ),
  ).toBe(false);
}, 30_000);

test("in a follow-up round whose web-step replay the flow already holds, the clicks start", async () => {
  const ledger = createReplayLedger();
  ledger.plan("p", [
    { state: "first", keys: ["k"] },
    { state: "second", keys: ["k"] },
  ]);
  // Any recorded replay marks the step held; its content is never read here.
  ledger.record("p", "k", "first", [{} as ActionTimeline], []);
  const url = `${server.origin}/loading-state/crowded.html`;
  // 12 s is between the replay's start minimum (9500) and the floor
  // reserve (14850): a reserve for the held step would stop every click.
  const { artifact } = await probe("loading-state/crowded.html", {
    flowBudget: createFlowProbeBudget(12000, [{ id: "second", count: 1 }]).get(
      "second",
    ),
    waitMs: 350,
    stateId: "second",
    ledgerPartition: "p",
    replayLedger: ledger,
    heldReplay: {
      delayMs: 1500,
      withinMs: 1000,
      steps: [
        {
          stepIndex: 0,
          replayKey: "k",
          action: "click",
          selector: "#load",
          reach: async (page) => {
            await page.goto(url);
          },
          perform: (page) => page.locator("#load").click(),
        },
      ],
    },
  });
  expect(artifact.results[0]?.skipped ?? "").not.toMatch(/^not reached/);
}, 30_000);

test("with no flow target, the clicks keep no held reserve and the held replay still runs", async () => {
  // A no-target run leases each state the capture's remaining lifetime; a
  // long state timeout stands in for it.
  const { artifact, slow } = await probe("loading-state/crowded.html", {
    stateTimeoutMs: 120_000,
    waitMs: 1500,
    unbounded: true,
  });
  expect(artifact.status).not.toBe("timed-out");
  expect(
    artifact.results.some((result) =>
      /held replay reserve/.test(result.skipped ?? ""),
    ),
  ).toBe(false);
  expect(artifact.heldReplay).toMatchObject({ queued: 1, ran: 1 });
  expect(slow).toHaveLength(1);
}, 150_000);

test("with no flow target, an unreached held replay names capture.maxMinutes", async () => {
  const { artifact } = await probe("loading-state/before.html", {
    stateTimeoutMs: 6000,
    controlTimeoutMs: 5000,
    unbounded: true,
  });
  expect(artifact.heldReplay?.notes).toEqual([
    "not reached: capture.maxMinutes (1 held replays)",
  ]);
});

test("a held web step that submits by document navigation notes it once, briefly", async () => {
  const url = `${server.origin}/loading-exclusions/form-nav.html`;
  const { artifact, slow } = await probe("loading-exclusions/form-nav.html", {
    maxControls: 0,
    heldReplay: {
      delayMs: 1500,
      withinMs: 1000,
      steps: [
        {
          stepIndex: 1,
          action: "click",
          selector: "#submit",
          requests: [],
          reach: async (active: Page) => {
            await active.goto(url);
          },
          perform: async (active: Page) => {
            await active.locator("#submit").click();
          },
        },
      ],
    },
  });
  expect(artifact.heldReplay?.notes.join("; ") ?? "").not.toMatch(
    /held replay failed/,
  );
  const step = slow.find((action) => action.stepIndex === 1);
  expect(step?.held?.notes).toEqual(["main-frame document navigation"]);
}, 60_000);

/** Fresh held replay: the mandatory noise sample is its only pre-click wait. */
async function directHeld(options: {
  path: string;
  setup?: (page: Page) => Promise<void>;
  repeat?: boolean;
  deadlineMs?: number;
}) {
  const { installNoiseRecorder, replayHeld } = await import(
    "../src/capture/loading.js"
  );
  const { TimelineCollector } = await import("../src/capture/timeline.js");
  const { Deadline, deadlinePage } = await import("../src/capture/deadline.js");
  const page = await browser.newPage();
  const deadline = new Deadline(
    "control",
    options.deadlineMs ?? 15000,
    () => "held classification",
  );
  const bound = deadlinePage(page, deadline);
  try {
    await page.clock.install({ time: new Date(0) });
    await page.clock.pauseAt(new Date(100));
    await page.addInitScript(installNoiseRecorder);
    await page.route("**/*", (route) =>
      ["GET", "HEAD", "OPTIONS"].includes(route.request().method())
        ? route.fallback()
        : route.abort(),
    );
    await page.goto(`${server.origin}/${options.path}`);
    await options.setup?.(page);
    const loadedAt = await page.evaluate(() => performance.now());
    const timeline = new TimelineCollector(page);
    let dispatch: number | undefined;
    let dispatchNode = 0;
    let done = false;
    let failure: unknown;
    const replay = replayHeld({
      page: bound.page,
      routePage: page,
      timeline,
      item: {
        of: "probe-click",
        kind: "click",
        selector: "#load",
        name: "Load items",
        ...(options.repeat
          ? {
              repeat: async (active: Page) => {
                await active.locator("#load").click();
              },
            }
          : {}),
        perform: async (active) => {
          // Advance the sampled idle time explicitly; machine load cannot
          // rotate the paused fixture before this first activation.
          await active.clock.runFor(250);
          await active.evaluate(() =>
            document.querySelector("#load")?.addEventListener(
              "click",
              () => {
                (window as Window & { dispatchTime?: number }).dispatchTime =
                  performance.now();
              },
              { capture: true, once: true },
            ),
          );
          await active.locator("#load").click();
          dispatch = await active.evaluate(
            () => (window as Window & { dispatchTime?: number }).dispatchTime,
          );
          dispatchNode = performance.now();
        },
      },
      delayMs: 1500,
      withinMs: 1000,
      waitMs: 150,
      policy: "third-party",
      clock: () => performance.now(),
    }).then(
      () => {
        done = true;
      },
      (error) => {
        failure = error;
        done = true;
      },
    );
    try {
      // The HTTP hold uses Node time. Advance page time in awaited turns
      // alongside it, allowing real requests and MutationObservers to run.
      while (!done) {
        if (dispatch !== undefined) {
          const target = dispatch + performance.now() - dispatchNode;
          const now = await page.evaluate(() => performance.now());
          await page.clock.runFor(Math.max(0, Math.floor(target - now)));
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await replay;
    } finally {
      await replay;
    }
    expect(
      dispatch,
      "held click must dispatch before the first 700ms rotation",
    ).toBeDefined();
    expect((dispatch ?? Infinity) - loadedAt).toBeLessThan(700);
    const action = timeline.lastAction();
    if (!action) throw new Error("missing held action");
    const timelines = actionTimelineArtifactSchema.parse(
      JSON.parse(JSON.stringify(timeline.evidence())),
    );
    const held = heldOf(timelines.actions);
    const recorder = await page.evaluate(() => {
      const scope = window as Window & {
        __idiomPending?: unknown;
        __idiomQuiet?: unknown;
        __idiomNoiseLog?: {
          provisional(): Array<{ root: Element; deadline: number }>;
        };
      };
      return {
        pending: !!scope.__idiomPending,
        quiet: !!scope.__idiomQuiet,
        now: performance.now(),
        provisional:
          scope.__idiomNoiseLog
            ?.provisional()
            .map(({ root, deadline }) => ({ selector: root.id, deadline })) ??
          [],
      };
    });

    return { held, timelines, dispatch, failure, recorder };
  } finally {
    bound.dispose();
    deadline.dispose();
    await page.close();
  }
}

async function earlyTicker(twin: "before" | "after") {
  const { held, timelines, dispatch, failure } = await directHeld({
    path: `loading-ticker/${twin}.html`,
  });
  expect(failure).toBeUndefined();
  expect(timelines.actions[0]?.status).toBe("ran");
  expect(held.dispatched).toBe(true);
  expect(held.requests).toEqual([
    expect.objectContaining({
      method: "GET",
      path: "/api/items",
      forwarded: true,
    }),
  ]);
  expect(held.releasedAt).not.toBeNull();
  expect(held.firstMainChange?.time).toBeGreaterThanOrEqual(
    held.releasedAt ?? Infinity,
  );
  expect(held.mainChangeAfterReleaseAt).toBe(held.firstMainChange?.time);
  expect(
    (held.mainChangeAfterReleaseAt ?? Infinity) - (held.releasedAt ?? 0),
  ).toBeLessThan(200);
  const tuple = {
    ...tupleFor(emptyObservation),
    timelines,
    observations: {
      ...emptyObservation,
      probe: {
        status: "ran" as const,
        results: [],
        heldReplay: { delayMs: 1500, queued: 1, ran: 1, notes: [] },
      },
    },
  };
  const result = loadingStateMissingCheck.run({
    tuple,
    tuples: [tuple],
    narrowViewport: false,
    config: checksConfigFrom(checksConfigSchema.parse({})),
  });
  return { held, result, dispatch };
}

test("an immediate first ticker click still finds missing loading feedback", async () => {
  const { held, result } = await earlyTicker("before");
  expect(held.indicators).toEqual([]);
  expect(held.firstChange?.time).toBeGreaterThanOrEqual(
    held.releasedAt ?? Infinity,
  );
  expect(result.candidates).toEqual([
    expect.objectContaining({
      rule: "idiom:loading-state-missing",
      selectorHint: "#load",
    }),
  ]);
});
test("an immediate first ticker click keeps genuine busy/text feedback clean", async () => {
  const { held, result } = await earlyTicker("after");
  expect(held.indicators.map((i) => i.kind)).toEqual(
    expect.arrayContaining(["trigger-busy", "control-text"]),
  );
  expect(held.indicator?.time).toBeLessThan(200);
  expect(result.candidates).toEqual([]);
});

async function customTicker(
  page: Page,
  kind: "optimistic" | "nested" | "second" | "cap" | "unrelated",
) {
  await page.evaluate((kind) => {
    document.body.innerHTML =
      '<main><button id="load">Load items</button><div id="news"><span id="headline">Initial</span><div id="result"></div></div><p id="other">Ready</p></main>';
    if (kind === "unrelated")
      document.querySelector("#headline")?.setAttribute("hidden", "");
    for (const at of kind === "cap" || kind === "unrelated"
      ? [550, 1950]
      : [600, 1300, 2000])
      setTimeout(() => {
        const element = document.querySelector("#headline");
        if (element) element.textContent = String(at);
      }, at);
    let clicks = 0;
    document.querySelector("#load")?.addEventListener("click", async () => {
      clicks++;
      if (kind === "optimistic") {
        const other = document.querySelector("#other");
        if (other) other.textContent = "Optimistic content";
      }
      if (kind === "second" && clicks === 2) {
        const other = document.querySelector("#other");
        if (other) {
          other.setAttribute("role", "status");
          other.textContent = "Loading second activation";
        }
      }
      const response = await fetch(
        kind === "second" ? "/api/save" : "/api/items",
        { method: kind === "second" ? "POST" : "GET" },
      ).catch(() => null);
      if (!response || kind === "cap" || kind === "unrelated") return;
      await response.json();
      const result = document.querySelector("#result");
      if (result) result.textContent = "Nested independent result";
    });
  }, kind);
}

test.each(["optimistic", "nested"] as const)(
  "%s feedback survives a nearby independent ticker",
  async (kind) => {
    const { held, failure } = await directHeld({
      path: "loading-state/before.html",
      setup: (page) => customTicker(page, kind),
    });
    expect(failure).toBeUndefined();
    expect(held.firstChange?.selector).toBe(
      kind === "optimistic" ? "#other" : "#result",
    );
    if (kind === "optimistic")
      expect(held.firstChange?.time).toBeLessThan(held.releasedAt ?? 0);
    else
      expect(held.firstChange?.time).toBeGreaterThanOrEqual(
        held.releasedAt ?? Infinity,
      );
    expect(held.mainChangedAfterRelease).toBe(true);
  },
);

test("late classification re-filters first-activation candidates without importing second-activation feedback", async () => {
  const { held, failure } = await directHeld({
    path: "loading-state/before.html",
    setup: (page) => customTicker(page, "second"),
    repeat: true,
  });
  expect(failure).toBeUndefined();
  expect(held.secondActivation.attempted).toBe(true);
  expect(held.secondActivation.duplicates).toHaveLength(1);
  expect(held.indicators).toEqual([]);
  expect(held.firstChange).toBeNull();
  expect(held.firstMainChange).toBeNull();
});

test("unresolved classification stops at the original post-release observation cap", async () => {
  const { held, failure, recorder } = await directHeld({
    path: "loading-state/before.html",
    setup: (page) => customTicker(page, "cap"),
  });
  expect(failure).toBeUndefined();
  // The two long-gap samples still have a future classification opportunity.
  // Finishing here proves that this opportunity did not extend the effect cap.
  expect(recorder.provisional).toEqual([
    { selector: "headline", deadline: expect.any(Number) },
  ]);
  expect(recorder.provisional[0]?.deadline).toBeGreaterThan(recorder.now);
  expect(held.firstChange?.selector).toBe("#headline");
  expect(recorder.pending).toBe(false);
  expect(recorder.quiet).toBe(false);
});

test("an enclosing deadline interrupts classification and cleans up the page observers", async () => {
  const { DeadlineExpired } = await import("../src/capture/deadline.js");
  const { failure, recorder } = await directHeld({
    path: "loading-state/before.html",
    setup: (page) => customTicker(page, "cap"),
    deadlineMs: 2400,
  });
  expect(failure).toBeInstanceOf(DeadlineExpired);
  expect(recorder.pending).toBe(false);
  expect(recorder.quiet).toBe(false);
});

test("unrelated hidden activity does not add a classification wait", async () => {
  const { held, failure, recorder } = await directHeld({
    path: "loading-state/before.html",
    setup: (page) => customTicker(page, "unrelated"),
  });
  expect(failure).toBeUndefined();
  expect(held.firstChange).toBeNull();
  expect(held.indicators).toEqual([]);
  expect(recorder.provisional).toEqual([
    { selector: "headline", deadline: expect.any(Number) },
  ]);
  expect(recorder.provisional[0]?.deadline).toBeGreaterThan(recorder.now);
});
