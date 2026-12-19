import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Browser, type CDPSession, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { RESPONDED_BODY_IDLE_MS } from "../src/capture/body-watch.js";
import { DeadlineExpired } from "../src/capture/deadline.js";
import {
  beginEffectWindow,
  LATE_CONTENT_WINDOW_MS,
} from "../src/capture/effect-window.js";
import { TimelineCollector } from "../src/capture/timeline.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

test("a quiet effect window ends early, while DOM activity resets it and continuous activity reaches its cap", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent("<!doctype html><p>Ready</p>");
    const quiet = await beginEffectWindow(page, 1000);
    const begun = performance.now();
    try {
      await quiet.wait();
    } finally {
      await quiet.dispose();
    }
    expect(performance.now() - begun).toBeLessThan(700);
    const active = await beginEffectWindow(page, 450);
    await page.evaluate(() => {
      const timer = setInterval(() => {
        const paragraph = document.querySelector("p");
        if (paragraph) paragraph.textContent = String(performance.now());
      }, 50);
      setTimeout(() => clearInterval(timer), 650);
    });
    const started = performance.now();
    try {
      await active.wait();
    } finally {
      await active.dispose();
    }
    expect(performance.now() - started).toBeGreaterThanOrEqual(425);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(await page.evaluate(() => "__idiomQuiet" in window)).toBe(false);
  } finally {
    await page.close();
  }
});

test("pending network activity holds the effect window until it finishes", async () => {
  const page = await browser.newPage();
  try {
    await page.route("https://quiet.test/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><p>Ready</p>",
      }),
    );
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("https://quiet.test/data", async (route) => {
      await held;
      await route.fulfill({ body: "done" });
    });
    await page.goto("https://quiet.test/");
    const window = await beginEffectWindow(page, 1200);
    try {
      await page.evaluate(() => {
        void fetch("/data");
      });
      let completed = false;
      const waiting = window.wait().then(() => {
        completed = true;
      });
      await page.waitForTimeout(250);
      expect(completed).toBe(false);
      release?.();
      await waiting;
      expect(completed).toBe(true);
    } finally {
      release?.();
      await window.dispose();
    }
  } finally {
    await page.close();
  }
});

/**
 * The probe's late-content window (file-198): a click whose own request is
 * still in flight at the bound waits for it, so content that arrives after
 * 500ms lands inside the click's action timeline.
 */
async function lateContentPage(delayMs: number | "never") {
  const page = await browser.newPage();
  await page.route("https://late.test/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><style>body{margin:0;font:16px sans-serif}</style>
        <button id="load">Load</button><div id="slot"></div><p id="after">After</p>
        <button id="noop">Nothing</button>
        <script>
          document.getElementById("load").addEventListener("click", async () => {
            const text = await (await fetch("/data")).text();
            const block = document.createElement("div");
            block.id = "late";
            block.style.height = "80px";
            block.textContent = text;
            document.getElementById("slot").append(block);
          });
        </script>`,
    }),
  );
  await page.route("https://late.test/data", async (route) => {
    if (delayMs === "never") return;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({ body: "Results" }).catch(() => undefined);
  });
  await page.goto("https://late.test/");
  return page;
}

test("a click's own request extends the window until its content arrives", async () => {
  const page = await lateContentPage(700);
  try {
    const collector = new TimelineCollector(page);
    const recording = await collector.start({
      source: "probe-click",
      kind: "click",
      selector: "#load",
      name: "Load",
    });
    const window = await beginEffectWindow(page, 150, {
      pendingMs: LATE_CONTENT_WINDOW_MS,
    });
    const started = performance.now();
    let settled: boolean;
    try {
      await page.locator("#load").click({ noWaitAfter: true });
      settled = await window.wait();
      await recording.finish(undefined, settled);
    } finally {
      await window.dispose();
      await recording.dispose();
    }
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThan(700);
    expect(elapsed).toBeLessThan(1300);
    expect(settled).toBe(true);
    const [action] = collector.evidence().actions;
    const late = action?.mutations.find((entry) => entry.selector === "#late");
    expect(late?.time).toBeGreaterThan(500);
    expect(action?.shifts.length).toBeGreaterThan(0);
  } finally {
    await page.close();
  }
});

test("a click without a request still ends at its bound", async () => {
  const page = await lateContentPage(700);
  try {
    const window = await beginEffectWindow(page, 150, {
      pendingMs: LATE_CONTENT_WINDOW_MS,
    });
    const started = performance.now();
    try {
      await page.locator("#noop").click({ noWaitAfter: true });
      await window.wait();
    } finally {
      await window.dispose();
    }
    expect(performance.now() - started).toBeLessThan(600);
  } finally {
    await page.close();
  }
});

test("a request that never resolves ends the window at the late-content bound, unsettled", async () => {
  const page = await lateContentPage("never");
  try {
    const window = await beginEffectWindow(page, 150, {
      pendingMs: LATE_CONTENT_WINDOW_MS,
    });
    const started = performance.now();
    let settled: boolean;
    try {
      await page.locator("#load").click({ noWaitAfter: true });
      settled = await window.wait();
    } finally {
      await window.dispose();
    }
    const elapsed = performance.now() - started;
    expect(settled).toBe(false);
    expect(elapsed).toBeGreaterThanOrEqual(LATE_CONTENT_WINDOW_MS - 50);
    expect(elapsed).toBeLessThan(LATE_CONTENT_WINDOW_MS + 600);
  } finally {
    await page.close();
  }
});

/**
 * Analytics in the probe window (file-198): beacons, keepalive fetches
 * nothing awaits and requests to well-known analytics endpoints are not
 * content, so they never extend a click's late-content window.
 */
async function beaconPage(handler: string) {
  const page = await browser.newPage();
  await page.route("https://beacon.test/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><button id="go">Go</button><div id="slot"></div>
        <script>document.getElementById("go").addEventListener("click", ${handler});</script>`,
    }),
  );
  const slow = async (route: import("playwright").Route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fulfill({ body: "ok" }).catch(() => undefined);
  };
  await page.route("https://beacon.test/collect", slow);
  await page.route("https://beacon.test/data", slow);
  await page.route("https://www.google-analytics.com/**", slow);
  await page.goto("https://beacon.test/");
  return page;
}
async function clickWindow(handler: string) {
  const page = await beaconPage(handler);
  try {
    const effect = await beginEffectWindow(page, 150, {
      pendingMs: LATE_CONTENT_WINDOW_MS,
    });
    const started = performance.now();
    try {
      await page.locator("#go").click({ noWaitAfter: true });
      await effect.wait();
    } finally {
      await effect.dispose();
    }
    const restored = await page.evaluate(
      () => !window.fetch.toString().includes("keepalive"),
    );
    return { elapsed: performance.now() - started, restored };
  } finally {
    await page.close();
  }
}

test.each([
  ["sendBeacon", `() => navigator.sendBeacon("/collect", "event")`],
  [
    "an unawaited keepalive fetch",
    `() => { fetch("/collect", { method: "POST", body: "e", keepalive: true }).catch(() => {}); }`,
  ],
  [
    "a known analytics endpoint",
    `() => { fetch("https://www.google-analytics.com/g/collect?v=2", { mode: "no-cors" }).catch(() => {}); }`,
  ],
])("%s does not extend the window", async (_name, handler) => {
  const { elapsed, restored } = await clickWindow(handler);
  expect(elapsed).toBeLessThan(900);
  expect(restored).toBe(true);
});

test.each([
  [
    "an awaited keepalive fetch",
    `async () => { const text = await (await fetch("/data", { keepalive: true })).text(); document.getElementById("slot").textContent = text; }`,
  ],
  [
    "a then()-read keepalive fetch",
    `() => { fetch("/data", { keepalive: true }).then((r) => r.text()).then((t) => { document.getElementById("slot").textContent = t; }); }`,
  ],
  [
    "a plain fetch",
    `async () => { const text = await (await fetch("/data")).text(); document.getElementById("slot").textContent = text; }`,
  ],
])("%s still extends the window", async (_name, handler) => {
  const { elapsed } = await clickWindow(handler);
  expect(elapsed).toBeGreaterThan(1400);
  expect(elapsed).toBeLessThan(LATE_CONTENT_WINDOW_MS + 600);
});

test("an unread no-store response settles the window before its late-content bound", async () => {
  // A real server: Chromium never finishes a no-store response whose body the
  // page never reads, which route fulfilment does not reproduce.
  const server = createServer((request, response) => {
    if (request.url === "/save") {
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><button id="save">Save</button><p id="note"></p>
      <script>document.getElementById("save").addEventListener("click", async () => {
        const r = await fetch("/save", { method: "POST" });
        if (r.ok) document.getElementById("note").textContent = "Saved";
      });</script>`);
  });
  await new Promise<void>((accept) => server.listen(0, "127.0.0.1", accept));
  const page = await browser.newPage();
  try {
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/`);
    let finished = false;
    page.on("requestfinished", (request) => {
      if (request.url().endsWith("/save")) finished = true;
    });
    const window = await beginEffectWindow(page, 350, { pendingMs: 4000 });
    const started = performance.now();
    try {
      await page.locator("#save").click({ noWaitAfter: true });
      await window.wait();
    } finally {
      await window.dispose();
    }
    expect(performance.now() - started).toBeLessThan(2500);
    expect(await page.textContent("#note")).toBe("Saved");
    expect(finished).toBe(false);
  } finally {
    await page.close();
    await new Promise((accept) => server.close(accept));
  }
});

test("a deadline expiring as the window registers its listeners detaches its CDP session", async () => {
  const page = await browser.newPage();
  try {
    const sessions: CDPSession[] = [];
    const context = page.context();
    const expiring = new Proxy(page, {
      get(target, property, receiver) {
        if (property === "on")
          return () => {
            throw new DeadlineExpired("control", "effect window");
          };
        if (property === "context")
          return () =>
            new Proxy(context, {
              get(inner, name, innerReceiver) {
                if (name !== "newCDPSession")
                  return Reflect.get(inner, name, innerReceiver);
                return async (target: Page) => {
                  const session = await context.newCDPSession(target);
                  vi.spyOn(session, "detach");
                  sessions.push(session);
                  return session;
                };
              },
            });
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(
      beginEffectWindow(expiring, RESPONDED_BODY_IDLE_MS + 500),
    ).rejects.toBeInstanceOf(DeadlineExpired);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.detach).toHaveBeenCalled();
  } finally {
    await page.close();
  }
});
