import { expect, test } from "vitest";
import { Deadline, DeadlineExpired } from "../src/capture/deadline.js";
import {
  createFlowProbeBudget,
  FLOW_PROBE_EXHAUSTED,
} from "../src/capture/probe-budget.js";

/**
 * A deterministic model of how probe.ts drives a flow's leases: per state,
 * shareMs → a real Deadline on a fake clock → start → setup under the live
 * deadline → slow candidates (mayContinue before the second and later,
 * firstSettled after the first) → finish. Lanes interleave by fake time.
 */
type SimState = {
  id: string;
  weight: number;
  setupMs: number;
  /** Cost of each candidate, in queue order. */
  costs: number[];
};
type SimEvent = {
  kind: "start" | "settle" | "yield" | "expired";
  state: string;
  index: number;
  at: number;
};

function simulate(options: {
  states: SimState[];
  totalMs: number;
  wallMs: number;
  lanes: number;
  floorMs?: number | undefined;
}) {
  let now = 0;
  const leases = createFlowProbeBudget(
    options.totalMs,
    options.states.map((state) => ({
      id: state.id,
      count: state.weight,
      controls: state.costs.length,
    })),
    { deadlineAt: options.wallMs, now: () => now },
    options.floorMs === undefined
      ? {}
      : { floorMs: options.floorMs, lanes: options.lanes },
  );
  const events: SimEvent[] = [];
  const reached = new Map<string, number>();
  const log = (kind: SimEvent["kind"], state: string, index: number) =>
    events.push({ kind, state, index, at: now });

  function* run(state: SimState): Generator<number, void, void> {
    const lease = leases.get(state.id);
    if (!lease) throw new Error(`no lease for ${state.id}`);
    const share = lease.shareMs();
    const started = now;
    if (!(share > 0)) {
      lease.finish(0);
      return;
    }
    const deadline = new Deadline("state", share, () => state.id, {
      now: () => now,
    });
    lease.start(deadline);
    // Wait under the live deadline: an expiry throws as the probe's would.
    function* spend(ms: number): Generator<number, void, void> {
      const left = deadline.remaining();
      yield Math.min(ms, left);
      deadline.check();
    }
    try {
      yield* spend(state.setupMs);
      for (const [index, cost] of state.costs.entries()) {
        if (
          index > 0 &&
          !lease.mayContinue(state.costs.length - index, now - started)
        ) {
          log("yield", state.id, index);
          break;
        }
        log("start", state.id, index);
        const begun = now;
        yield* spend(cost);
        log("settle", state.id, index);
        reached.set(state.id, (reached.get(state.id) ?? 0) + 1);
        if (index === 0) lease.firstSettled(now - started, now - begun);
      }
    } catch (error) {
      if (!(error instanceof DeadlineExpired)) throw error;
      log("expired", state.id, -1);
    } finally {
      deadline.dispose();
      lease.finish(now - started);
    }
  }

  const waiting = [...options.states];
  const lanes: Array<{ gen: Generator<number, void, void>; wake: number }> = [];
  const fill = () => {
    while (lanes.length < options.lanes && waiting.length > 0) {
      const state = waiting.shift() as SimState;
      const gen = run(state);
      const first = gen.next();
      if (!first.done) lanes.push({ gen, wake: now + first.value });
    }
  };
  fill();
  while (lanes.length > 0) {
    lanes.sort((a, b) => a.wake - b.wake);
    const lane = lanes.shift() as (typeof lanes)[number];
    now = Math.max(now, lane.wake);
    const next = lane.gen.next();
    if (!next.done) lanes.push({ gen: lane.gen, wake: now + next.value });
    fill();
  }
  return { events, reached, end: now };
}

/** Every state's first candidate settles before any state starts a second. */
function firstBeforeSecond(events: SimEvent[], states: SimState[]) {
  const secondStarts = events.filter(
    (event) => event.kind === "start" && event.index === 1,
  );
  const earliestSecond = Math.min(
    ...secondStarts.map((event) => events.indexOf(event)),
  );
  for (const state of states) {
    const first = events.findIndex(
      (event) =>
        event.kind === "settle" &&
        event.state === state.id &&
        event.index === 0,
    );
    expect(first, `${state.id} reached a first candidate`).toBeGreaterThan(-1);
    if (secondStarts.length > 0) expect(first).toBeLessThan(earliestSecond);
  }
}

const slow = (count: number, ms = 4000) =>
  Array.from({ length: count }, () => ms);

// `strict`: the budget stays tight throughout, so strict time order holds.
// At 2 lanes × 30s, once the heavy state yields the rest fits, and a light
// state may take a second while the other is still in setup.
for (const [lanes, wallMs, strict] of [
  [1, 20_000, true],
  [1, 24_000, true],
  [1, 30_000, true],
  [2, 16_000, true],
  [2, 24_000, true],
  [2, 30_000, false],
] as const) {
  test(`a tight budget reaches every state once before any state's second (lanes ${lanes}, wall ${wallMs / 1000}s)`, () => {
    const states: SimState[] = [
      { id: "heavy", weight: 10, setupMs: 2000, costs: slow(10) },
      { id: "light-a", weight: 1, setupMs: 2000, costs: slow(5) },
      { id: "light-b", weight: 1, setupMs: 2000, costs: slow(5) },
    ];
    const floored = simulate({
      states,
      totalMs: wallMs * lanes,
      wallMs,
      lanes,
      floorMs: 5000,
    });
    if (strict) firstBeforeSecond(floored.events, states);
    for (const state of states)
      expect(floored.reached.get(state.id) ?? 0).toBeGreaterThan(0);
    // The heavy state never takes a second before every state has a first.
    const heavySecond = floored.events.findIndex(
      (event) =>
        event.kind === "start" && event.state === "heavy" && event.index === 1,
    );
    if (heavySecond > -1)
      for (const state of states)
        expect(
          floored.events.findIndex(
            (event) => event.kind === "settle" && event.state === state.id,
          ),
        ).toBeLessThan(heavySecond);
    expect(floored.end).toBeLessThanOrEqual(wallMs);
    // Without the floor the heavy state takes the light states' time.
    const plain = simulate({ states, totalMs: wallMs * lanes, wallMs, lanes });
    expect(
      states.filter((state) => (plain.reached.get(state.id) ?? 0) === 0).length,
    ).toBeGreaterThan(0);
  });
}

test("the floor covers setup longer than a state's share", () => {
  const states: SimState[] = ["a", "b", "c"].map((id) => ({
    id,
    weight: 1,
    setupMs: 15_000,
    costs: slow(3),
  }));
  const floored = simulate({
    states,
    totalMs: 15_000,
    wallMs: 60_000,
    lanes: 1,
    floorMs: 5000,
  });
  expect(floored.events.filter((event) => event.kind === "expired")).toEqual(
    [],
  );
  for (const state of states) expect(floored.reached.get(state.id)).toBe(1);
  firstBeforeSecond(floored.events, states);
  // The control: each 5s share expires during the 15s setup.
  const plain = simulate({
    states,
    totalMs: 15_000,
    wallMs: 60_000,
    lanes: 1,
  });
  expect(plain.events.filter((event) => event.kind === "expired").length).toBe(
    3,
  );
  expect([...plain.reached.values()].reduce((a, b) => a + b, 0)).toBe(0);
});

test("a wall deadline too short for everyone is never overrun", () => {
  const states: SimState[] = ["a", "b", "c"].map((id) => ({
    id,
    weight: 1,
    setupMs: 15_000,
    costs: slow(3),
  }));
  const wallMs = 30_000;
  const run = simulate({
    states,
    totalMs: 15_000,
    wallMs,
    lanes: 1,
    floorMs: 5000,
  });
  for (const event of run.events) expect(event.at).toBeLessThanOrEqual(wallMs);
  expect(run.end).toBeLessThanOrEqual(wallMs);
  // The first state reached its candidate; the rest honestly reached none.
  expect(run.reached.get("a")).toBe(1);
  expect(run.reached.get("b") ?? 0).toBe(0);
  expect(run.reached.get("c") ?? 0).toBe(0);
});

test("an ample budget is unchanged by the floor (lanes 1)", () => {
  const states: SimState[] = [
    { id: "heavy", weight: 10, setupMs: 2000, costs: slow(10, 1000) },
    { id: "light-a", weight: 1, setupMs: 2000, costs: slow(3, 1000) },
    { id: "light-b", weight: 1, setupMs: 2000, costs: slow(3, 1000) },
  ];
  const options = { states, totalMs: 180_000, wallMs: 180_000, lanes: 1 };
  const floored = simulate({ ...options, floorMs: 5000 });
  const plain = simulate(options);
  expect(floored.events.some((event) => event.kind === "yield")).toBe(false);
  expect(floored.events).toEqual(plain.events);
  for (const state of states)
    expect(floored.reached.get(state.id)).toBe(state.costs.length);
});

test("refunds go first to states that have not reached a candidate", () => {
  let now = 0;
  const leases = createFlowProbeBudget(
    30_000,
    [
      { id: "a", count: 1 },
      { id: "b", count: 1 },
      { id: "c", count: 1 },
    ],
    { deadlineAt: 100_000, now: () => now },
    { floorMs: 5000, lanes: 2 },
  );
  const [a, b, c] = ["a", "b", "c"].map((id) => leases.get(id));
  if (!a || !b || !c) throw new Error("missing lease");
  let extendedB = 0;
  a.start({ extend() {} });
  b.start({
    extend(ms) {
      extendedB += ms;
    },
    limit() {},
  });
  now = 1000;
  b.firstSettled(1000, 500);
  const before = { b: b.grantMs(), c: c.grantMs() };
  // a yields early: its unspent 9s go to c, which has no candidate yet.
  a.finish(1000);
  expect(b.grantMs()).toBe(before.b);
  expect(extendedB).toBe(0);
  expect(c.grantMs()).toBe(before.c + 9000);
  // With every remaining state past its first, refunds are shared again.
  c.start({ extend() {}, limit() {} });
  c.firstSettled(500, 500);
  c.finish(500);
  expect(b.grantMs()).toBeGreaterThan(before.b);
  expect(extendedB).toBeGreaterThan(0);
});

test("without a floor, mayContinue never stops a state", () => {
  const leases = createFlowProbeBudget(10, [
    { id: "a", count: 1 },
    { id: "b", count: 1 },
  ]);
  expect(leases.get("a")?.mayContinue(100, 1_000_000)).toBe(true);
  expect(FLOW_PROBE_EXHAUSTED).toBe("flow probe time exhausted");
});
