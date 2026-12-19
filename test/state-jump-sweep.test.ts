import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { expect, test } from "vitest";
import { probeControls } from "../src/capture/probe.js";
import { holdRequests } from "../src/capture/request-hold.js";
import { duplicateEntryCheck } from "../src/checks/duplicate-entry.js";
import { observePage } from "../src/checks/observe.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import { stateJumpCheck } from "../src/checks/state-jump.js";
import type {
  CheckTuple,
  ObservationArtifact,
  ObservationArtifactV2,
} from "../src/checks/types.js";
// @ts-expect-error Fixture server is authored Node ESM.
import * as fieldApp from "./fixtures/field-app/server.mjs";
import { invariantTuple } from "./invariant-support.js";
import {
  type FixtureServer,
  spawnFixtureServer,
} from "./support/fixture-server.js";
import { mapPool } from "./support/pool.js";
import { fileConcurrency } from "./support/suite-groups.js";

const { fieldAppServer, POST_LATENCY_MS, ROUTES } = fieldApp;
const root = join(import.meta.dirname, "fixtures");
const record = join(import.meta.dirname, "../docs/field-test/state-jump.json");
const config = checksConfigFrom();
const MAX_TRIGGERS = 8;
/** The sweep observes the phase an unloaded run sees this long after a click. */
const OBSERVE_MS = 500;
/** A forwarded request that never settles fails the entry instead of hanging. */
const SETTLE_DEADLINE_MS = 30_000;

type Candidate = { rule: string; selector: string; explanation: string };
type Entry = {
  source: string;
  route: string;
  width: number;
  height: number;
  scheme: "light" | "dark";
  /** "rest" for the probe pass, otherwise the trigger clicked. */
  trigger: string;
  capture: string;
  candidates: Candidate[];
  reviewed: string;
};

/**
 * Reviewed candidates the sweep is allowed to produce, by
 * `source route trigger → selector` at every width and scheme. Each is a
 * true positive whose reason is recorded in the committed sweep record.
 */
const BUSY =
  "the clicked button changes width while its request is pending (its label becomes a busy label or gains a spinner), so the control itself jumps; the spec includes the trigger";
const PUSH =
  "content inserted or removed above these sections moves them as one group between the linked states; reported as specified (an element present in both states moved), and a flow declares it in intendedChanges when the push is intended";
const TAB =
  "switching the tab changes how many rows the table shows, so the sections below move as one group; reported as specified, and declared in intendedChanges when intended";
const reviewedTruePositives: Record<string, string> = {
  "field-app /orders Refunds → #detail-title": TAB,
  "field-app /orders Pending → #detail-title": TAB,
  "field-app /orders Show details → button.button.button--orders-details": BUSY,
  "field-app /orders Check carrier updates → #older-title": PUSH,
  "field-app /orders Older orders → body > main > section:nth-of-type(5) > h2":
    PUSH,
  "field-app /customers Show segments → #tickets-title": PUSH,
  "field-app /customers Calculate lifetime value → body > main > section:nth-of-type(5) > h2":
    PUSH,
  "field-app /customers Save tag → button.button.button--customers-tag.button--primary":
    BUSY,
  "field-app /settings Save profile → button.button.button--primary.button--settings-profile":
    BUSY,
  "field-app /settings Update password → button.button.button--primary.button--settings-password":
    BUSY,
  "field-app /settings Save preferences → button.button.button--primary.button--settings-preferences":
    BUSY,
  "field-app /billing Update card → button.button.button--billing-card.button--primary":
    BUSY,
  "field-app /billing Add seat → button.button.button--billing-seat.button--primary":
    BUSY,
  "field-app /team Invite again → button.button.button--primary.button--team-reinvite":
    BUSY,
  "field-app /team Save role → button.button.button--primary.button--team-role":
    BUSY,
  "field-app /activity Load audit events → #sync-title": PUSH,
  "field-app /activity Check sync status → #webhooks-title": PUSH,
  "field-app /activity Load webhook deliveries → #deploys-title": PUSH,
  "field-app /activity Load deploy log → #keys-title": PUSH,
};

/**
 * Reviewed candidates of the responded pass: the same page after its held
 * request is released and the response has rendered, against rest.
 */
const WRAP =
  "once the response renders its done message beside the button at 390 px, the message squeezes the button and its label wraps, so the control just pressed changes size after submit; the pending phase does not show it";
const WRAP_PUSH =
  "the button just pressed wraps to a taller label once its done message renders at 390 px, so the sections below the form move down as one group after submit; reported as specified, and declared in intendedChanges when intended";
const reviewedResponded: Record<string, string> = {
  "field-app /orders Add note → button.button.button--orders-note.button--primary":
    WRAP,
  "field-app /billing Apply coupon → button.button.button--billing-coupon.button--primary":
    WRAP,
  "field-app /settings Save notifications → button.button.button--primary.button--settings-notifications":
    WRAP,
  "field-app /settings Update password → button.button.button--primary.button--settings-password":
    WRAP,
  "field-app /settings Save preferences → button.button.button--primary.button--settings-preferences":
    WRAP,
  "field-app /billing Add seat → button.button.button--billing-seat.button--primary":
    WRAP,
  "field-app /team Invite teammate → button.button.button--primary.button--team-invite":
    WRAP,
  "field-app /billing Apply coupon → #billing-card-title": WRAP_PUSH,
  "field-app /billing Add seat → #invoices-title": WRAP_PUSH,
  "field-app /settings Update password → #settings-notifications-title":
    WRAP_PUSH,
  "field-app /settings Save notifications → #settings-preferences-title":
    WRAP_PUSH,
  "field-app /settings Save preferences → #sessions-title": WRAP_PUSH,
  "field-app /team Invite teammate → #team-reinvite-title": WRAP_PUSH,
  "field-app /orders Refunds → #detail-title": TAB,
  "field-app /orders Pending → #detail-title": TAB,
  "field-app /orders Show details → #carriers-title": PUSH,
  "field-app /orders Check carrier updates → #older-title": PUSH,
  "field-app /customers Show segments → #tickets-title": PUSH,
  "field-app /customers Calculate lifetime value → body > main > section:nth-of-type(5) > h2":
    PUSH,
};

async function freePort() {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("port");
  await new Promise<void>((r) => server.close(() => r()));
  return address.port;
}

const key = (
  entry: Pick<Entry, "source" | "route" | "trigger">,
  selector: string,
) => `${entry.source} ${entry.route} ${entry.trigger} → ${selector}`;

function tupleOf(
  state: string,
  observations: ObservationArtifact,
  width: number,
  height: number,
  scheme: "light" | "dark",
  extra: Partial<CheckTuple> = {},
): CheckTuple {
  return {
    ...invariantTuple(observations as ObservationArtifactV2),
    state,
    width,
    height,
    colorScheme: scheme,
    ...extra,
  };
}

/**
 * Pins the phase a click is observed in, so the result does not depend on
 * host load (obs_483319f2, obs_6b7d89c9). A fixture request answered before
 * OBSERVE_MS is forwarded and the returned `settled` waits until the page has
 * rendered its response; a slower one is held unanswered, so the sweep always
 * sees its pending state. An unloaded run sees the same two phases, so the
 * committed record does not change. `respond` then answers the held requests,
 * and `settled` waits until the page has rendered them: the responded phase,
 * reached the same way on any host. Call before the page loads: the fetch
 * counter is an init script.
 */
async function pinResponses(
  page: Page,
  latency: (method: string, path: string) => number | undefined,
) {
  await page.addInitScript(() => {
    // The counter drops a task after the app's own continuation has run:
    // after `response.json()` settles when the app reads the body, otherwise
    // after the response resolves.
    const w = window as unknown as { __sweepInFlight: number };
    w.__sweepInFlight = 0;
    const settle = () =>
      setTimeout(() => {
        w.__sweepInFlight -= 1;
      }, 0);
    const original = window.fetch.bind(window);
    window.fetch = (...args) => {
      w.__sweepInFlight += 1;
      return original(...args).then(
        (response) => {
          let read = false;
          const json = response.json.bind(response);
          response.json = () => {
            read = true;
            return json().finally(settle);
          };
          setTimeout(() => {
            if (!read) settle();
          }, 0);
          return response;
        },
        (error) => {
          settle();
          throw error;
        },
      );
    };
  });
  const hold = await holdRequests(page, (request) => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return false;
    const ms = latency(request.method(), path);
    // Unanswered until respond(): the pending phase is observed.
    return ms !== undefined && ms >= OBSERVE_MS;
  });
  return {
    /** Every forwarded request has answered and the page has rendered it. */
    async settled() {
      const deadline = Date.now() + SETTLE_DEADLINE_MS;
      for (;;) {
        const inFlight = await page.evaluate(
          () =>
            (window as unknown as { __sweepInFlight?: number })
              .__sweepInFlight ?? 0,
        );
        if (inFlight <= hold.held()) return;
        if (Date.now() > deadline)
          throw Error(
            `${inFlight - hold.held()} forwarded request(s) never settled`,
          );
        await page.waitForTimeout(25);
      }
    },
    /** How many requests are held unanswered. */
    held: () => hold.held(),
    /** Answer every held request; `settled` then waits for their render. */
    respond: () => hold.respond(),
    release: () => hold.dispose(),
  };
}

/**
 * Answer the held requests, wait until the page has run each continuation,
 * then one frame so the rendered response has been laid out.
 */
async function respondAndRender(
  page: Page,
  pinned: Awaited<ReturnType<typeof pinResponses>>,
) {
  await pinned.respond();
  await pinned.settled();
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
}

/** The first button, link, tab, menu item or switch with this exact name. */
const byName = (page: Page, name: string) =>
  (["button", "link", "tab", "menuitem", "switch"] as const)
    .map((role) => page.getByRole(role, { name, exact: true }))
    .reduce((all, next) => all.or(next))
    .first();

/** Visible disclosure triggers, as selectors the page resolves uniquely. */
async function disclosureTriggers(page: Page): Promise<string[]> {
  return page.evaluate((max) => {
    const found: string[] = [];
    let index = 0;
    for (const element of document.querySelectorAll(
      "[aria-expanded], [aria-haspopup]",
    )) {
      if (found.length >= max) break;
      if (!element.checkVisibility({ checkOpacity: true })) continue;
      const box = element.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      index += 1;
      element.setAttribute("data-sweep-trigger", String(index));
      found.push(`[data-sweep-trigger="${index}"]`);
    }
    return found;
  }, MAX_TRIGGERS);
}

// The sweep once failed under host load on three POST forms at 390 px
// (`/orders` Add note, `/billing` Apply coupon, `/settings` Save
// notifications). Those buttons do not change while their request is
// pending, so they are not BUSY true positives and stay out of
// reviewedTruePositives. Their size changes only once the response renders a
// long done message beside them and the label wraps; a loaded host that
// observed after the 600 ms answer saw that responded phase. pinResponses
// holds those requests, so the sweep sees the pending phase on any host, and
// then releases them for a separate responded pass. This test guards both:
// pinned, a wait far past the answer still shows no jump; released, the jump
// on the button appears and equals what an unpinned page shows once its
// response has rendered, so holding a response for any time gives the same
// responded result as the natural one.
test("a click is observed in the same phase however long the host takes", {
  timeout: 180_000,
}, async () => {
  const forms = [
    [
      "/orders",
      "Add note",
      "orders-note",
      "button.button.button--orders-note.button--primary",
    ],
    [
      "/billing",
      "Apply coupon",
      "billing-coupon",
      "button.button.button--billing-coupon.button--primary",
    ],
    [
      "/settings",
      "Save notifications",
      "settings-notifications",
      "button.button.button--primary.button--settings-notifications",
    ],
  ] as const;
  const viewport = { width: 390, height: 844 };
  const browser = await chromium.launch();
  const field = await fieldAppServer();
  const latency = (method: string, path: string) =>
    method === "POST" ? POST_LATENCY_MS : field.latency(path);
  const open = async (route: string, pin: boolean) => {
    const page = await browser.newPage({
      viewport,
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    const pinned = pin ? await pinResponses(page, latency) : undefined;
    await page.goto(`${field.url}${route}`, { waitUntil: "load" });
    await page.waitForTimeout(200);
    return { page, pinned };
  };
  const observe = async (page: Page, state: string) =>
    tupleOf(
      state,
      await observePage(page, { status: "not-configured" }),
      viewport.width,
      viewport.height,
      "light",
      state === "rest" ? {} : { from: "rest" },
    );
  const jumps = (rest: CheckTuple, after: CheckTuple) => {
    const result = stateJumpCheck.run({
      tuple: after,
      tuples: [rest, after],
      narrowViewport: false,
      config,
    });
    expect(result.coverage.status).toBe("ran");
    return result.candidates.map((c) => c.selectorHint);
  };
  try {
    for (const [route, name, id, button] of forms) {
      const { page: restPage } = await open(route, false);
      const rest = await observe(restPage, "rest").finally(() =>
        restPage.close(),
      );
      // Pinned: the request is held, so no wait length reaches the response.
      const { page: held, pinned } = await open(route, true);
      let released: string[];
      try {
        await byName(held, name).click();
        await held.waitForTimeout(POST_LATENCY_MS + 900);
        await pinned?.settled();
        expect(jumps(rest, await observe(held, "opened")), route).toEqual([]);
        // Released on the same page: the responded phase.
        expect(pinned?.held(), route).toBe(1);
        if (pinned) await respondAndRender(held, pinned);
        released = jumps(rest, await observe(held, "responded"));
      } finally {
        await pinned?.release();
        await held.close();
      }
      // Unpinned: wait for the rendered response, not for the clock.
      const { page: live } = await open(route, false);
      try {
        await byName(live, name).click();
        await live
          .locator(`.form-status--${id}.ok`)
          .waitFor({ state: "visible", timeout: 30_000 });
        const natural = jumps(rest, await observe(live, "opened"));
        expect(natural, route).toContain(button);
        expect(released, route).toEqual(natural);
      } finally {
        await live.close();
      }
    }
  } finally {
    await field.close();
    await browser.close();
  }
});

// Opt-in record update (IDIOM_UPDATE_STATE_JUMP_SWEEP=1) keeps ordinary runs
// read-only. Every pair is a real at-rest observation and a real observation
// after clicking a disclosure or field-test trigger on a fresh load. Each
// coordinate (route, viewport, scheme) opens its own pages against stateless
// servers, so coordinates run fileConcurrency at a time; entries keep the
// declaration order, so the record is the same as a serial run's.
test("state-jump and navigation entry-point precision sweep over the gate and field apps", {
  timeout: 900000,
}, async () => {
  let browser: Browser | undefined;
  let gate: FixtureServer | undefined;
  let field:
    | {
        url: string;
        latency(path: string): number | undefined;
        close(): Promise<void>;
      }
    | undefined;
  let entries: Entry[] = [];
  let responded: Entry[] = [];
  const cases = (
    JSON.parse(await readFile(join(root, "field-app/cases.json"), "utf8")) as {
      cases: Array<{ route: string; trigger: string }>;
    }
  ).cases;
  const reviewed = (
    entry: Omit<Entry, "reviewed">,
    list = reviewedTruePositives,
  ): Entry => {
    const reasons = entry.candidates.map((c) => list[key(entry, c.selector)]);
    return {
      ...entry,
      reviewed:
        entry.capture !== "ok"
          ? "capture failure is not a precision pass"
          : entry.candidates.length === 0
            ? "no false positives"
            : reasons.every((r) => r !== undefined)
              ? `true positive: ${[...new Set(reasons)].join("; ")}`
              : "review required",
    };
  };
  // The field app's fixed answer delay for a request; the gate app has no API.
  const latency = (method: string, path: string) =>
    method === "POST" ? POST_LATENCY_MS : field?.latency(path);
  const sweepRoute = async (
    source: string,
    base: string,
    route: string,
    viewport: { width: number; height: number },
    scheme: "light" | "dark",
    found: Entry[],
    respondedFound: Entry[],
  ) => {
    if (!browser) throw Error("browser");
    const push = (entry: Omit<Entry, "reviewed">) => {
      found.push(reviewed(entry));
    };
    const candidatesOf = (after: CheckTuple) => {
      const result = stateJumpCheck.run({
        tuple: after,
        tuples: [restTuple, after],
        narrowViewport: false,
        config,
      });
      return {
        capture:
          result.coverage.status === "ran"
            ? "ok"
            : `${result.coverage.status}: ${result.coverage.reason ?? ""}`,
        candidates: result.candidates.map((c) => ({
          rule: c.rule,
          selector: c.selectorHint,
          explanation: c.explanation,
        })),
      };
    };
    const coordinate = {
      source,
      route,
      width: viewport.width,
      height: viewport.height,
      scheme,
    };
    const open = async (
      latency?: (method: string, path: string) => number | undefined,
    ) => {
      if (!browser) throw Error("browser");
      const page = await browser.newPage({
        viewport,
        colorScheme: scheme,
        reducedMotion: "reduce",
      });
      const pinned = latency ? await pinResponses(page, latency) : undefined;
      await page.goto(`${base}${route}`, { waitUntil: "load" });
      await page.waitForTimeout(200);
      return { page, pinned };
    };
    const { page: rest } = await open();
    let restTuple: CheckTuple;
    let triggers: string[];
    try {
      triggers = await disclosureTriggers(rest);
      restTuple = tupleOf(
        "rest",
        await observePage(rest, { status: "not-configured" }),
        viewport.width,
        viewport.height,
        scheme,
      );
    } finally {
      await rest.close();
    }
    const named = cases
      .filter((item) => source === "field-app" && item.route === route)
      .map((item) => item.trigger);
    const clicks: Array<{ label: string; selector?: string; name?: string }> = [
      ...triggers.map((selector) => ({ label: selector, selector })),
      ...named.map((name) => ({ label: name, name })),
    ].slice(0, MAX_TRIGGERS);
    for (const click of clicks) {
      const { page, pinned } = await open(latency);
      try {
        const before = page.url();
        if (click.selector !== undefined) await disclosureTriggers(page);
        const name = click.name ?? "";
        const target =
          click.selector !== undefined
            ? page.locator(click.selector)
            : byName(page, name);
        await target.click({ timeout: 2000 });
        await page.waitForTimeout(OBSERVE_MS);
        await pinned?.settled();
        if (page.url() !== before) {
          push({
            ...coordinate,
            trigger: click.label,
            capture: "ok",
            candidates: [],
          });
          continue;
        }
        const after = tupleOf(
          "opened",
          await observePage(page, { status: "not-configured" }),
          viewport.width,
          viewport.height,
          scheme,
          { from: "rest" },
        );
        push({ ...coordinate, trigger: click.label, ...candidatesOf(after) });
        // The responded pass: only a click that held a request has a phase
        // the pending pass did not already see.
        if (!pinned || pinned.held() === 0) continue;
        try {
          await respondAndRender(page, pinned);
          const answered = tupleOf(
            "responded",
            await observePage(page, { status: "not-configured" }),
            viewport.width,
            viewport.height,
            scheme,
            { from: "rest" },
          );
          respondedFound.push(
            reviewed(
              {
                ...coordinate,
                trigger: click.label,
                ...candidatesOf(answered),
              },
              reviewedResponded,
            ),
          );
        } catch (error) {
          respondedFound.push(
            reviewed(
              {
                ...coordinate,
                trigger: click.label,
                capture:
                  error instanceof Error
                    ? (error.message.split("\n")[0] ?? "")
                    : String(error),
                candidates: [],
              },
              reviewedResponded,
            ),
          );
        }
      } catch (error) {
        push({
          ...coordinate,
          trigger: click.label,
          capture:
            error instanceof Error
              ? (error.message.split("\n")[0] ?? "")
              : String(error),
          candidates: [],
        });
      } finally {
        await pinned?.release();
        await page.close();
      }
    }
    // The probe pass for navigation entry points: desktop, light, once.
    if (viewport.width < 1000 || scheme !== "light") return;
    const { page } = await open();
    try {
      const url = `${base}${route}`;
      const observations = await observePage(page, {
        status: "not-configured",
      });
      const probe = await probeControls({
        page,
        skip: [],
        maxControls: 30,
        waitMs: 150,
        stateTimeoutMs: 60_000,
        restore: async (active) => {
          await active.goto(url);
        },
      });
      if (observations.version !== 2) throw Error("missing V2");
      const tuple = tupleOf(
        "rest",
        { ...observations, probe },
        viewport.width,
        viewport.height,
        scheme,
        { documentUrl: url },
      );
      const result = duplicateEntryCheck.run({
        tuple,
        tuples: [tuple],
        narrowViewport: false,
        config,
      });
      push({
        ...coordinate,
        trigger: "probe",
        capture: "ok",
        candidates: result.candidates
          .filter((c) => c.fingerprintHint?.includes("|navigate|"))
          .map((c) => ({
            rule: c.rule,
            selector: c.selectorHint,
            explanation: c.explanation,
          })),
      });
    } catch (error) {
      push({
        ...coordinate,
        trigger: "probe",
        capture:
          error instanceof Error
            ? (error.message.split("\n")[0] ?? "")
            : String(error),
        candidates: [],
      });
    } finally {
      await page.close();
    }
  };
  try {
    browser = await chromium.launch();
    const port = await freePort();
    const gateUrl = `http://127.0.0.1:${port}`;
    gate = await spawnFixtureServer(join(root, "gate-app/server.mjs"), {
      env: { PORT: String(port) },
      readyUrl: `${gateUrl}/ready`,
    });
    const gateFlow = JSON.parse(
      await readFile(join(root, "gate-app/.idiom/flows/app.json"), "utf8"),
    );
    const gateProject = JSON.parse(
      await readFile(join(root, "gate-app/.idiom/project.json"), "utf8"),
    );
    field = await fieldAppServer();
    const fieldUrl = field?.url;
    if (!fieldUrl) throw Error("field server");
    type Job = {
      source: string;
      base: string;
      route: string;
      viewport: { width: number; height: number };
      scheme: "light" | "dark";
      found: Entry[];
      responded: Entry[];
    };
    const jobs: Job[] = [];
    const add = (source: string, base: string, route: string) => {
      for (const viewport of gateProject.viewports)
        for (const scheme of gateProject.colorSchemes)
          jobs.push({
            source,
            base,
            route,
            viewport,
            scheme,
            found: [],
            responded: [],
          });
    };
    for (const state of gateFlow.states) add("gate-app", gateUrl, state.url);
    for (const route of ROUTES as string[]) add("field-app", fieldUrl, route);
    try {
      await mapPool(jobs, fileConcurrency, (job) =>
        sweepRoute(
          job.source,
          job.base,
          job.route,
          job.viewport,
          job.scheme,
          job.found,
          job.responded,
        ),
      );
    } finally {
      // Whatever finished, in declaration order, even when a job threw.
      entries = jobs.flatMap((job) => job.found);
      responded = jobs.flatMap((job) => job.responded);
    }
  } finally {
    await field?.close();
    await gate?.stop();
    await browser?.close();
    if (process.env.IDIOM_UPDATE_STATE_JUMP_SWEEP === "1")
      await writeFile(
        record,
        `${JSON.stringify(
          {
            description:
              "Every gate-app state and field-app route at desktop and mobile, light and dark: an at-rest observation paired with an observation after clicking each visible disclosure trigger and each field-test trigger on that route (at most 8, each on a fresh load; a click that navigates is recorded without a comparison), through state-jump; plus one probe per route at desktop light through the navigation pass of duplicate-entry. Severities stay minor regardless of the result.",
            review: {
              pairs: entries.filter((e) => e.trigger !== "probe").length,
              probes: entries.filter((e) => e.trigger === "probe").length,
              captureFailures: entries.filter((e) => e.capture !== "ok").length,
              candidates: entries.reduce(
                (sum, e) => sum + e.candidates.length,
                0,
              ),
              truePositives: entries.filter((e) =>
                e.reviewed.startsWith("true positive:"),
              ).length,
            },
            entries,
            responded: {
              description:
                "The same pages after each click that held a slow request (the pending pass above): the held request is answered, the page renders the response, and that responded state is paired with rest through state-jump. Only clicks that held a request appear; for every other click the pending pass already saw the response.",
              review: {
                pairs: responded.length,
                captureFailures: responded.filter((e) => e.capture !== "ok")
                  .length,
                candidates: responded.reduce(
                  (sum, e) => sum + e.candidates.length,
                  0,
                ),
                truePositives: responded.filter((e) =>
                  e.reviewed.startsWith("true positive:"),
                ).length,
              },
              entries: responded,
            },
          },
          null,
          2,
        )}\n`,
      );
  }
  expect(entries.filter((e) => e.capture !== "ok")).toEqual([]);
  expect(
    entries.flatMap((e) =>
      e.candidates
        .map((c) => key(e, c.selector))
        .filter((k) => reviewedTruePositives[k] === undefined),
    ),
  ).toEqual([]);
  expect(responded.filter((e) => e.capture !== "ok")).toEqual([]);
  const respondedKeys = responded.flatMap((e) =>
    e.candidates.map((c) => key(e, c.selector)),
  );
  expect(
    respondedKeys.filter((k) => reviewedResponded[k] === undefined),
  ).toEqual([]);
  // The pass cannot go vacuous: each reflowed button is seen at 390 px.
  const narrow = new Set(
    responded
      .filter((e) => e.width === 390)
      .flatMap((e) => e.candidates.map((c) => key(e, c.selector))),
  );
  for (const [seeded, reason] of Object.entries(reviewedResponded))
    if (reason === WRAP) expect([...narrow]).toContain(seeded);
});
