import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  CLICK_TASK_PREFIX,
  ClickInitiators,
} from "../src/capture/click-initiator.js";
import { recordClickRequests } from "../src/capture/probe.js";
import {
  attributeClickRequests,
  type InitiatedRequest,
} from "../src/capture/probe-network.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

// Each source runs twice: from the click's handler (`click-*`) and from a
// background chain released while the click's window is open (`bg-*`). The
// background chain starts from an XHR load, so its chain is decisive except
// where the source itself crosses a promise (`PROMISE_SOURCES`): there the
// click may have resolved the promise, the chain reads unknown and the
// window keeps the request uncredited.
const SOURCES = [
  "xhr",
  "image",
  "script",
  "stream",
  "mutation",
  "intersection",
  "timer",
  "frame",
  "promise",
  "message",
];
const PROMISE_SOURCES = new Set(["stream", "promise"]);

const html = `<!doctype html><body>
<button id="go">Go</button>
<a id="link" href="/elsewhere">Link</a>
<button id="pause">Pause</button>
<div id="target"></div>
<script>
const go = (name) => fetch('/r/' + name);
const start = (p) => {
  const x = new XMLHttpRequest(); x.open('GET', '/data'); x.onload = () => go(p + '-xhr'); x.send();
  const img = new Image(); img.addEventListener('load', () => go(p + '-image')); img.src = '/img?' + p;
  const s = document.createElement('script'); s.onload = () => go(p + '-script'); s.src = '/s.js?' + p; document.body.append(s);
  fetch('/stream?' + p).then((r) => r.body.getReader().read()).then(() => go(p + '-stream'));
  const node = document.createElement('i'); document.body.append(node);
  const m = new MutationObserver(() => { m.disconnect(); go(p + '-mutation'); });
  m.observe(node, { attributes: true }); node.setAttribute('data-x', p);
  const io = new IntersectionObserver(() => { io.disconnect(); go(p + '-intersection'); });
  io.observe(document.getElementById('target'));
  setTimeout(() => go(p + '-timer'), 0);
  requestAnimationFrame(() => go(p + '-frame'));
  fetch('/data?' + p).then(() => go(p + '-promise'));
  const ch = new MessageChannel(); ch.port1.onmessage = () => go(p + '-message'); ch.port2.postMessage(1);
};
window.background = () => { const x = new XMLHttpRequest(); x.open('GET', '/gate'); x.onload = () => start('bg'); x.send(); };
document.getElementById('go').addEventListener('click', () => start('click'));
document.getElementById('link').onclick = () => { go('click-link'); return false; };
document.getElementById('pause').addEventListener('click', () => { debugger; go('click-pause'); });
</script>`;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

async function open(gate: Promise<void>, body = html): Promise<Page> {
  const context = await browser.newContext();
  await context.addInitScript(recordClickRequests);
  const page = await context.newPage();
  await page.route("http://app.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body });
    if (path === "/gate") await gate;
    if (path === "/img")
      return route.fulfill({ contentType: "image/png", body: PNG });
    if (path === "/s.js")
      return route.fulfill({ contentType: "text/javascript", body: "0" });
    if (path === "/c.css")
      return route.fulfill({ contentType: "text/css", body: "b{}" });
    if (path === "/bad.mp4") return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ body: "ok" });
  });
  await page.goto("http://app.test/");
  return page;
}

async function clickTraced(
  page: Page,
  selector: string,
  during: () => void = () => undefined,
  // One session per page, as the probe keeps; a fresh one by default.
  session?: ClickInitiators,
) {
  const initiators = session ?? (await ClickInitiators.attach(page));
  if (initiators === undefined) throw new Error("no CDP session");
  const tag = `${CLICK_TASK_PREFIX}${Math.random()}`;
  initiators.begin(tag);
  await page.evaluate((tag) => {
    const recorder = (
      window as unknown as {
        __idiomRequests: { armed: boolean; tag?: string };
      }
    ).__idiomRequests;
    recorder.tag = tag;
    recorder.armed = true;
  }, tag);
  await page.click(selector, { noWaitAfter: true });
  during();
  await page.waitForTimeout(600);
  const recorded = await page.evaluate(() => {
    const recorder = (
      window as unknown as {
        __idiomRequests: { armed: boolean; initiated: InitiatedRequest[] };
      }
    ).__idiomRequests;
    recorder.armed = false;
    return recorder.initiated;
  });
  const observed = await initiators.end();
  if (session === undefined) await initiators.detach();
  return { observed, ...attributeClickRequests(recorded, observed, false) };
}

test("each source credits the click's own request and none the background started", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const page = await open(gate);
  try {
    await page.evaluate(() => {
      (window as unknown as { background(): void }).background();
    });
    const { observed, initiated, byInitiator } = await clickTraced(
      page,
      "#go",
      release,
    );
    const urls = initiated.map((request) => request.url);
    for (const source of SOURCES) {
      expect(urls, source).toContain(`http://app.test/r/click-${source}`);
      expect(urls, source).not.toContain(`http://app.test/r/bg-${source}`);
      // The background request really landed inside the click's window.
      expect(
        observed.find(
          (request) => request.url === `http://app.test/r/bg-${source}`,
        )?.verdict,
        source,
      ).toBe(PROMISE_SOURCES.has(source) ? "unknown" : "background");
    }
    expect(byInitiator).toBeGreaterThanOrEqual(
      SOURCES.length * 2 - PROMISE_SOURCES.size,
    );
  } finally {
    await page.context().close();
  }
}, 30_000);

test("a debugger statement does not hold the click, and an onclick property's return false still cancels", async () => {
  const page = await open(Promise.resolve());
  try {
    const paused = await clickTraced(page, "#pause");
    expect(paused.initiated.map((request) => request.url)).toContain(
      "http://app.test/r/click-pause",
    );
    const link = await clickTraced(page, "#link");
    expect(link.initiated.map((request) => request.url)).toContain(
      "http://app.test/r/click-link",
    );
    expect(page.url()).toBe("http://app.test/");
  } finally {
    await page.context().close();
  }
}, 30_000);

const verdicts = (observed: Array<{ url: string; verdict: string }>) =>
  Object.fromEntries(
    observed.map((request) => [
      request.url.replace("http://app.test/r/", ""),
      request.verdict,
    ]),
  );

const ambiguous = `<!doctype html><body>
<button id="wait">Wait</button>
<button id="ok">OK</button>
<button id="insert">Insert</button>
<button id="resize">Resize</button>
<math><mi id="math">x</mi></math>
<div id="a" style="width:10px;height:10px"></div>
<div id="b" style="width:10px;height:10px"></div>
<div id="c" style="width:10px;height:10px"></div>
<script>
const go = (name) => fetch('/r/' + name);
let resolveWait; const waited = new Promise((r) => { resolveWait = r; });
(async () => { await waited; go('click-await'); })();
document.getElementById('wait').addEventListener('click', () => resolveWait());
let resolveOk; new Promise((r) => { resolveOk = r; }).then(() => go('click-confirm'));
document.getElementById('ok').onclick = () => resolveOk();
document.getElementById('insert').addEventListener('click', () => {
  const f = document.createElement('iframe'); f.onload = () => go('click-iframe'); f.src = '/x'; document.body.append(f);
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.addEventListener('load', () => go('click-link')); l.href = '/c.css'; document.head.append(l);
  const v = document.createElement('video'); v.addEventListener('error', () => go('click-video')); v.src = '/bad.mp4'; document.body.append(v);
});
document.getElementById('math').onclick = () => go('click-math');
const [a, b, c] = ['a', 'b', 'c'].map((id) => document.getElementById(id));
let sized = false;
new ResizeObserver(() => { if (sized) go('click-resize'); sized = true; }).observe(a);
const io = new IntersectionObserver((entries) => { for (const e of entries) go('io-' + e.target.id + '-' + e.isIntersecting); });
io.observe(c);
document.getElementById('resize').addEventListener('click', () => { a.style.width = '50px'; io.observe(b); });
window.background = () => { const x = new XMLHttpRequest(); x.open('GET', '/gate'); x.onload = () => { c.style.display = 'none'; }; x.send(); };
</script>`;

test("a promise the click resolves, an element it inserts and an observer's repeat delivery never read background", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const page = await open(gate, ambiguous);
  const session = await ClickInitiators.attach(page);
  const click = (selector: string, during?: () => void) =>
    clickTraced(page, selector, during, session);
  try {
    // Promise continuations registered at load, before the session
    // attached, so their chains have no parent: sent inside the input task,
    // they are the click's.
    for (const [selector, name] of [
      ["#wait", "click-await"],
      ["#ok", "click-confirm"],
    ]) {
      const result = await click(selector as string);
      expect(verdicts(result.observed)[name as string], name).toBe("click");
      expect(
        result.initiated.map((request) => request.url),
        name,
      ).toContain(`http://app.test/r/${name}`);
    }
    const inserted = verdicts((await click("#insert")).observed);
    for (const name of ["click-iframe", "click-link", "click-video"])
      expect(inserted[name], name).toBe("unknown");
    // A MathML handler property is tagged like any other.
    expect(verdicts((await click("#math")).observed)).toEqual({
      "click-math": "click",
    });
    // The resize is a repeat delivery; `#b`'s first notification is the one
    // the click's observe() scheduled; `#c` hidden by the background is a
    // repeat delivery, no longer credited to the latest observe().
    await page.evaluate(() => {
      (window as unknown as { background(): void }).background();
    });
    const observers = verdicts((await click("#resize", release)).observed);
    expect(observers).toMatchObject({
      "click-resize": "unknown",
      "io-b-true": "click",
      "io-c-false": "unknown",
    });
    // Body and frameset handler properties forward to window but are
    // patched, and still read back what the page set.
    const patched = await page.evaluate(() => {
      const native = (owner: { prototype: object }, name: string) =>
        /\[native code\]/.test(
          String(Object.getOwnPropertyDescriptor(owner.prototype, name)?.set),
        );
      const handler = () => undefined;
      document.body.onblur = handler;
      return {
        native: [HTMLBodyElement, HTMLFrameSetElement].flatMap((owner) =>
          ["onfocus", "onblur", "onload"].filter((name) => native(owner, name)),
        ),
        readBack: document.body.onblur === handler,
      };
    });
    expect(patched).toEqual({ native: [], readBack: true });
  } finally {
    await session?.detach();
    await page.context().close();
  }
}, 30_000);
