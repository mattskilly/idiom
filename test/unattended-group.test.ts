import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { InteractionContract } from "../src/interaction-contract/schema.js";
import {
  type ClearedScope,
  type Condition,
  fromInteractionContract,
} from "../src/unattended/condition.js";
import { conditionMarker, reportConditions } from "../src/unattended/file.js";
import {
  conditionGroup,
  isMemberMarkerKey,
  naturalIdCompare,
} from "../src/unattended/group.js";
import { readConditions } from "../src/unattended/store.js";
import { fakeAbBin, memoryTracker } from "./unattended-support.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function temporary() {
  const directory = await mkdtemp(join(tmpdir(), "idiom-group-"));
  directories.push(directory);
  return directory;
}

const STATES = Array.from(
  { length: 11 },
  (_, index) => `s${String(index + 1).padStart(2, "0")}`,
);

/** The production contract path: `failing` unavailable, `passing` ran clean. */
function contract(
  failing: readonly string[],
  passing: readonly string[] = [],
  flow = "site",
): { conditions: Condition[]; cleared: ClearedScope[] } {
  const comparison = (state: string, ran: boolean) => ({
    flow,
    state,
    viewport: "desktop",
    colorScheme: "light",
    status: ran ? ("ran" as const) : ("unavailable" as const),
    ...(ran ? {} : { reason: "before interaction inventory unavailable" }),
    preserved: [],
    removed: [],
    renamed: [],
    added: [],
  });
  const value: InteractionContract = {
    version: 1,
    comparisons: [
      ...failing.map((state) => comparison(state, false)),
      ...passing.map((state) => comparison(state, true)),
    ],
    unjudgedStates: [],
  };
  return fromInteractionContract(value, "gate");
}

const at = (day: number) => new Date(`2026-12-0${day}T03:00:00.000Z`);

test("eleven unavailable states file one ticket; it shrinks, then clears once", async () => {
  const project = await temporary();
  await writeFile(join(project, "autobuild.toml"), "[commands]\n");
  const fake = await fakeAbBin(await temporary());
  const environment = {
    ...fake.environment,
    IDIOM_UNATTENDED_TRACKER: "autobuild",
  };
  const run = (
    day: number,
    input: { conditions: Condition[]; cleared: ClearedScope[] },
  ) =>
    reportConditions({
      mode: "gate",
      projectDirectory: project,
      observed: input.conditions,
      cleared: input.cleared,
      environment,
      now: at(day),
    });

  const first = await run(1, contract(STATES));
  expect(first.outcomes).toEqual([
    { key: "contract:site:unavailable", ticket: "file-1", kind: "created" },
  ]);
  let [ticket] = (await fake.store()).tickets;
  expect((await fake.store()).tickets).toHaveLength(1);
  expect(ticket?.title).toMatch(/^Idiom cannot review site:/);
  expect(ticket?.body).toContain(conditionMarker("contract:site:unavailable"));
  expect(ticket?.body).toContain("- Affected (11 states):");
  for (const state of STATES)
    expect(ticket?.body).toContain(`  - ${state}: desktop/light — first seen`);
  expect(ticket?.body).toContain("- First seen: 2026-12-01");
  expect(ticket?.body).toContain("- Last seen: 2026-12-01");
  const stored = await readConditions(first.storePath);
  expect(stored.filter((entry) => entry.resolvedAt === undefined)).toHaveLength(
    11,
  );
  expect(stored.every((entry) => entry.ticket === "file-1")).toBe(true);

  // s01–s03 still fail; s04–s10 ran clean; s11 was not exercised.
  const second = await run(
    2,
    contract(STATES.slice(0, 3), STATES.slice(3, 10)),
  );
  expect(second.outcomes).toEqual([
    { key: "contract:site:unavailable", ticket: "file-1", kind: "updated" },
  ]);
  [ticket] = (await fake.store()).tickets;
  expect(ticket?.body).toContain("- Affected (4 states):");
  for (const state of ["s01", "s02", "s03", "s11"])
    expect(ticket?.body).toContain(`  - ${state}: `);
  for (const state of STATES.slice(3, 10))
    expect(ticket?.body).not.toContain(`  - ${state}: `);
  expect(ticket?.body).not.toContain("Cleared:");

  const third = await run(3, contract([], STATES));
  expect(third.outcomes).toEqual([
    { key: "contract:site:unavailable", ticket: "file-1", kind: "cleared" },
  ]);
  const fourth = await run(4, contract([], STATES));
  expect(fourth.outcomes).toEqual([]);
  const store = await fake.store();
  expect(store.tickets).toHaveLength(1);
  expect(store.tickets[0]?.body.match(/Cleared: /g)).toHaveLength(1);
  expect(store.tickets[0]?.body.trimEnd()).toMatch(
    /Cleared: 2026-12-03 by idiom gate$/,
  );
  expect(store.verbs).not.toContain("move");
});

test("a three-state run updates the grouped ticket to exactly those three", async () => {
  const project = await temporary();
  const { tracker, tickets } = memoryTracker();
  const run = (day: number, failing: string[], passing: string[]) => {
    const input = contract(failing, passing);
    return reportConditions({
      mode: "gate",
      projectDirectory: project,
      observed: input.conditions,
      cleared: input.cleared,
      tracker,
      now: at(day),
    });
  };
  await run(1, STATES, []);
  const second = await run(2, STATES.slice(0, 3), STATES.slice(3));
  expect(second.outcomes).toEqual([
    { key: "contract:site:unavailable", ticket: "file-1", kind: "updated" },
  ]);
  expect(tickets).toHaveLength(1);
  expect(tickets[0]?.body).toContain("- Affected (3 states):");
  expect(tickets[0]?.body.match(/^ {2}- s\d\d: /gm)).toEqual([
    "  - s01: ",
    "  - s02: ",
    "  - s03: ",
  ]);
});

test("older per-state tickets are adopted: the lowest kept, the rest superseded", async () => {
  const project = await temporary();
  const { tracker, tickets, calls } = memoryTracker();
  for (const [index, state] of ["s01", "s02", "s03"].entries())
    tickets.push({
      ref: { id: `file-${410 + index}` },
      title: `Idiom cannot review site: contract: unjudged site/${state}`,
      state: "triage",
      resolved: false,
      labels: ["idiom", "idiom-condition"],
      body: `old\n\n${conditionMarker(`contract:site/${state}:unavailable`)}\n`,
    });
  // The store remembers one of them for its state.
  await mkdir(join(project, ".idiom", "reports"), { recursive: true });
  await writeFile(
    join(project, ".idiom", "reports", "conditions.json"),
    JSON.stringify({
      version: 1,
      conditions: [
        {
          key: "contract:site/s02:unavailable",
          cause: "contract",
          flows: ["site"],
          state: "s02",
          line: "old",
          mode: "gate",
          firstSeen: "2026-11-30T03:00:00.000Z",
          lastSeen: "2026-11-30T03:00:00.000Z",
          runs: 1,
          ticket: "file-411",
          coordinates: ["desktop/light"],
        },
      ],
    }),
  );
  const { conditions, cleared } = contract(STATES);
  const run = () =>
    reportConditions({
      mode: "gate",
      projectDirectory: project,
      observed: conditions,
      cleared,
      tracker,
      now: at(1),
    });
  const first = await run();
  expect(calls).not.toContain("create");
  expect(tickets).toHaveLength(3);
  expect(first.outcomes).toEqual([
    { key: "contract:site:unavailable", ticket: "file-410", kind: "updated" },
    {
      key: "contract:site/s02:unavailable",
      ticket: "file-411",
      kind: "superseded",
      message: "superseded by file-410",
    },
    {
      key: "contract:site/s03:unavailable",
      ticket: "file-412",
      kind: "superseded",
      message: "superseded by file-410",
    },
  ]);
  const [kept, second, third] = tickets;
  expect(kept?.title).toMatch(/^Idiom cannot review site: interaction/);
  expect(kept?.body).toContain(conditionMarker("contract:site:unavailable"));
  expect(kept?.body).toContain("- Affected (11 states):");
  for (const [ticket, state] of [
    [second, "s02"],
    [third, "s03"],
  ] as const) {
    expect(ticket?.body).toContain(
      conditionMarker(`contract:site/${state}:unavailable`),
    );
    expect(
      ticket?.body.match(/Superseded: 2026-12-01 by file-410/g),
    ).toHaveLength(1);
    expect(ticket?.state).toBe("triage");
    expect(ticket?.resolved).toBe(false);
  }
  const stored = await readConditions(first.storePath);
  expect(stored.every((entry) => entry.ticket === "file-410")).toBe(true);

  const again = await run();
  expect(again.outcomes).toEqual([
    { key: "contract:site:unavailable", ticket: "file-410", kind: "updated" },
  ]);
  expect(calls).not.toContain("create");
  expect(second?.body.match(/Superseded: /g)).toHaveLength(1);
});

test("an all-clear first grouped run notes Cleared on every old per-state ticket", async () => {
  const project = await temporary();
  const { tracker, tickets, calls } = memoryTracker();
  const states = ["s01", "s02", "s03"];
  for (const [index, state] of states.entries())
    tickets.push({
      ref: { id: `file-${410 + index}` },
      state: "triage",
      resolved: false,
      labels: ["idiom", "idiom-condition"],
      body: `old\n\n${conditionMarker(`contract:site/${state}:unavailable`)}\n`,
    });
  await mkdir(join(project, ".idiom", "reports"), { recursive: true });
  await writeFile(
    join(project, ".idiom", "reports", "conditions.json"),
    JSON.stringify({
      version: 1,
      conditions: states.map((state, index) => ({
        key: `contract:site/${state}:unavailable`,
        cause: "contract",
        flows: ["site"],
        state,
        line: "old",
        mode: "gate",
        firstSeen: "2026-11-30T03:00:00.000Z",
        lastSeen: "2026-11-30T03:00:00.000Z",
        runs: 1,
        ticket: `file-${410 + index}`,
        coordinates: ["desktop/light"],
      })),
    }),
  );
  const run = () => {
    const input = contract([], states);
    return reportConditions({
      mode: "gate",
      projectDirectory: project,
      observed: input.conditions,
      cleared: input.cleared,
      tracker,
      now: at(1),
    });
  };
  const result = await run();
  expect(result.outcomes.map((outcome) => outcome.ticket)).toEqual([
    "file-410",
    "file-411",
    "file-412",
  ]);
  expect(result.outcomes.every((outcome) => outcome.kind === "cleared")).toBe(
    true,
  );
  for (const ticket of tickets)
    expect(
      ticket.body.match(/Cleared: 2026-12-01 by idiom gate/g),
    ).toHaveLength(1);
  expect(calls).not.toContain("create");
  expect((await run()).outcomes).toEqual([]);
});

test("different causes and flows stay separate tickets", async () => {
  const project = await temporary();
  const { tracker, tickets } = memoryTracker();
  const home = contract(["home"], [], "home");
  const checkout = contract(["pay"], [], "checkout");
  const removal: Condition = {
    key: "contract:home/home:abc",
    cause: "contract",
    mode: "gate",
    flows: ["home"],
    state: "home",
    subcause: "contract-removed",
    what: 'contract: removed button "Buy" from home/home',
    fix: "restore it",
    coordinates: ["desktop/light"],
    verdict: "unjudged",
  };
  const expectation: Condition = {
    key: "expectation:site/home",
    cause: "expectation",
    mode: "gate",
    flows: ["site"],
    state: "home",
    subcause: "expect-mismatch",
    what: "expect no longer matches",
    fix: "idiom baseline --states home",
    coordinates: ["desktop/light"],
  };
  const result = await reportConditions({
    mode: "gate",
    projectDirectory: project,
    observed: [
      ...home.conditions,
      ...checkout.conditions,
      removal,
      expectation,
    ],
    cleared: [],
    tracker,
  });
  expect(result.outcomes.map((outcome) => [outcome.key, outcome.kind])).toEqual(
    [
      ["contract:home/home:abc", "created"],
      ["expectation:site/home", "created"],
      ["contract:home:unavailable", "created"],
      ["contract:checkout:unavailable", "created"],
    ],
  );
  expect(tickets).toHaveLength(4);
});

test("only state-independent causes group", () => {
  const [unavailable] = contract(["home"]).conditions;
  expect(unavailable && conditionGroup(unavailable)?.key).toBe(
    "contract:site:unavailable",
  );
  for (const key of [
    "contract:site/home:abc123",
    "expectation:site/home",
    "app-start",
    "baseline:site",
  ])
    expect(
      conditionGroup({
        key,
        cause: "contract",
        flows: ["site"],
        state: "home",
      }),
    ).toBeUndefined();
  const group = conditionGroup({
    key: "contract:site/home:unavailable",
    cause: "contract",
    flows: ["site"],
    state: "home",
  });
  if (group === undefined) throw new Error("expected a group");
  expect(isMemberMarkerKey(group, "contract:site/other:unavailable")).toBe(
    true,
  );
  expect(isMemberMarkerKey(group, "contract:site:unavailable")).toBe(false);
  expect(isMemberMarkerKey(group, "contract:home/x:unavailable")).toBe(false);
  expect(naturalIdCompare("file-9", "file-10")).toBeLessThan(0);
});
