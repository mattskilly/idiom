// What `idiom init --from-playwright` proposes from a discovery, with no browser.
import { expect, test } from "vitest";
import { proposePlaywrightFlows } from "../src/playwright/discover.js";
import { checkpointNeedsActions } from "../src/playwright/discovery-steps.js";
import type {
  DiscoveredCheckpoint,
  Discovery,
} from "../src/playwright/reporter.js";
import { flowSchema } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";
import type { ProjectContext } from "../src/validation.js";

const context = (): ProjectContext => ({
  projectDirectory: "/project",
  project: projectSchema.parse({
    version: 1,
    app: { name: "Fixture", framework: "other" },
    server: {
      build: "true",
      start: "true",
      readyUrl: "http://127.0.0.1:3000/",
      port: 3000,
      env: {},
    },
    viewports: [{ name: "desktop", width: 800, height: 600 }],
    capture: {},
    surfaces: [],
    design: {},
    model: { provider: "anthropic", model: "unused" },
  }),
  rules: {} as ProjectContext["rules"],
});

const checkpoint = (
  overrides: Partial<DiscoveredCheckpoint>,
): DiscoveredCheckpoint => ({
  kind: "step",
  title: "step",
  site: { file: "/app/tests/x.spec.ts", line: 1 },
  occurrence: 0,
  url: "http://127.0.0.1:3000/",
  viewport: { width: 800, height: 600 },
  project: "chromium",
  baseURL: "http://127.0.0.1:3000",
  storageState: false,
  stepPath: [],
  file: "tests/x.spec.ts",
  line: 1,
  testTitle: "test",
  needsActions: false,
  ...overrides,
});

const discovery: Discovery = {
  version: 1,
  configDir: "/app",
  projects: ["chromium", "firefox"],
  checkpoints: [
    checkpoint({
      kind: "toHaveScreenshot",
      name: "settings.png",
      file: "tests/gallery.spec.ts",
      line: 4,
      url: "http://127.0.0.1:3000/settings?tab=a",
      testTitle: "gallery",
    }),
    // The second project's copy of the same checkpoint is dropped.
    checkpoint({
      kind: "toHaveScreenshot",
      name: "settings.png",
      file: "tests/gallery.spec.ts",
      line: 4,
      url: "http://127.0.0.1:3000/elsewhere",
      project: "firefox",
      testTitle: "gallery",
    }),
    checkpoint({
      file: "tests/account.spec.ts",
      line: 14,
      title: "settings",
      stepPath: ["settings"],
      url: "http://127.0.0.1:3000/settings",
      testTitle: "account",
      needsActions: true,
      test: "tests/account.spec.ts:8",
    }),
    checkpoint({
      file: "tests/account.spec.ts",
      line: 10,
      title: "Profile page",
      stepPath: ["Profile page"],
      url: "http://127.0.0.1:3000/home",
      testTitle: "account",
      needsActions: true,
    }),
    // Another test in the file with a step of the same name.
    checkpoint({
      file: "tests/account.spec.ts",
      line: 30,
      title: "settings",
      stepPath: ["settings"],
      url: "https://elsewhere.example/settings",
      viewport: { width: 390, height: 844 },
      testTitle: "admin",
      needsActions: true,
    }),
  ],
  skipped: [
    {
      file: "tests/plain.spec.ts",
      line: 3,
      test: "plain",
      title: "plain step",
      reason: "uninstrumented",
    },
  ],
  failures: [],
};

test("proposes a flow per test file and a state per checkpoint", () => {
  const proposal = proposePlaywrightFlows({ context: context(), discovery });
  expect(proposal.files.map((file) => file.displayPath)).toEqual([
    ".idiom/flows/account.json",
    ".idiom/flows/gallery.json",
  ]);
  for (const file of proposal.files)
    expect(file.validation, file.displayPath).toMatchObject({ ok: true });
  const [account, gallery] = proposal.files.map((file) =>
    flowSchema.parse(JSON.parse(file.after)),
  );
  expect(gallery?.states).toEqual([
    expect.objectContaining({
      id: "settings",
      url: "/settings?tab=a",
      description: "gallery",
      expect: expect.objectContaining({ selectorPresent: ["main"] }),
    }),
  ]);
  expect(gallery?.states[0]).not.toHaveProperty("source");
  expect(
    account?.states.map((state) => [
      state.id,
      state.url,
      "source" in state ? state.source : undefined,
    ]),
  ).toEqual([
    [
      "profile-page",
      "/home",
      { playwright: "tests/account.spec.ts:10", project: "chromium" },
    ],
    [
      "settings",
      "/settings",
      {
        playwright: "tests/account.spec.ts:14",
        project: "chromium",
        test: "tests/account.spec.ts:8",
      },
    ],
    [
      "admin-settings",
      "https://elsewhere.example/settings",
      { playwright: "tests/account.spec.ts:30", project: "chromium" },
    ],
  ]);
  expect(proposal.notes).toEqual([
    expect.stringContaining("tests/account.spec.ts:30 runs at 390x844"),
  ]);
  expect(proposal.skipped).toEqual(discovery.skipped);
});

test("a rerun refreshes url, description and source and keeps hand edits", () => {
  const first = proposePlaywrightFlows({ context: context(), discovery });
  const account = first.files[0];
  if (account === undefined) throw new Error("no account flow");
  const edited = JSON.parse(account.after);
  edited.states[1].mask = [".clock"];
  edited.states.push({
    id: "by-hand",
    description: "Written by hand",
    url: "/hand",
    expect: {},
  });
  const existing = new Map([["account", JSON.stringify(edited, null, 2)]]);
  // Unchanged tests: nothing to propose.
  expect(
    proposePlaywrightFlows({
      context: context(),
      discovery,
      existing: new Map([
        ["account", account.after],
        ["gallery", first.files[1]?.after ?? ""],
      ]),
    }).files,
  ).toEqual([]);
  const moved = {
    ...discovery,
    checkpoints: discovery.checkpoints.map((entry) =>
      entry.line === 14
        ? { ...entry, line: 16, url: "http://127.0.0.1:3000/preferences" }
        : entry,
    ),
  };
  const rerun = proposePlaywrightFlows({
    context: context(),
    discovery: moved,
    existing,
  }).files.find((file) => file.displayPath === ".idiom/flows/account.json");
  expect(rerun?.validation).toMatchObject({ ok: true });
  const states = JSON.parse(rerun?.after ?? "{}").states;
  expect(states[1]).toMatchObject({
    id: "settings",
    url: "/preferences",
    mask: [".clock"],
    source: { playwright: "tests/account.spec.ts:16" },
  });
  expect(states.map((state: { id: string }) => state.id)).toEqual([
    "profile-page",
    "settings",
    "admin-settings",
    "by-hand",
  ]);
});

test("keeps each generated case and helper site while deduplicating projects", () => {
  const entries = ["firefox", "chromium"].flatMap((project) =>
    ["admin", "customer"].flatMap((role) =>
      [6, 8].map((line) =>
        checkpoint({
          kind: "toHaveScreenshot",
          name: `${role}-${line}.png`,
          file: "tests/helpers.ts",
          line,
          project,
          test: "tests/generated.spec.ts:5",
          testTitle: "screen",
          testPath: [role, "screen"],
          testId: `${project}-${role}`,
          needsActions: true,
        }),
      ),
    ),
  );
  const proposal = proposePlaywrightFlows({
    context: context(),
    discovery: { ...discovery, checkpoints: entries },
  });
  expect(proposal.files.map((file) => file.displayPath)).toEqual([
    ".idiom/flows/generated.json",
  ]);
  const flow = flowSchema.parse(JSON.parse(proposal.files[0]?.after ?? "{}"));
  expect(flow.states).toHaveLength(4);
  for (const role of ["admin", "customer"])
    for (const line of [6, 8])
      expect(flow.states).toContainEqual(
        expect.objectContaining({
          id: `${role}-${line}`,
          source: {
            playwright: `tests/helpers.ts:${line}`,
            test: "tests/generated.spec.ts:5",
            project: "chromium",
            testId: `chromium-${role}`,
          },
        }),
      );
});

test("a checkpoint needs the test when the test acted on the page before it", () => {
  type Step = Parameters<typeof checkpointNeedsActions>[0][number];
  const step = (category: string, title: string, steps: Step[] = []): Step =>
    ({ category, title, steps }) as unknown as Step;
  const steps = [
    step("hook", "Before Hooks", [
      step("fixture", 'Fixture "page"', [step("pw:api", "Create page")]),
    ]),
    step("pw:api", 'Navigate to "/gallery"'),
    step("expect", 'Expect "toHaveScreenshot(gallery.png)"'),
    step("pw:api", 'Wait for load state "load"'),
    step("expect", "Expect toPass", [
      step("test.step", "sign in", [
        step("pw:api", "Fill \"a@example.com\" getByLabel('Email')"),
        step("pw:api", "Click getByRole('button')"),
      ]),
      step("expect", 'Expect "toHaveScreenshot(signed-in.png)"'),
    ]),
    step("expect", 'Expect "toPassIdiom"'),
  ];
  const isCheckpoint = (entry: Step) =>
    entry.category === "test.step" ||
    /toHaveScreenshot|toPassIdiom/.test(entry.title);
  expect(
    checkpointNeedsActions(steps, isCheckpoint).map(
      (entry) => `${entry.step.title}: ${entry.acted}`,
    ),
  ).toEqual([
    'Expect "toHaveScreenshot(gallery.png)": false',
    // A step's own actions come before its end, where it is a checkpoint.
    "sign in: true",
    'Expect "toHaveScreenshot(signed-in.png)": true',
    'Expect "toPassIdiom": true',
  ]);
  // Evaluation can mutate DOM or storage even without a click or navigation.
  for (const title of ["Evaluate", "Evaluate locator('main')"]) {
    expect(
      checkpointNeedsActions(
        [
          step("pw:api", title),
          step("expect", 'Expect "toHaveScreenshot(mutated.png)"'),
        ],
        isCheckpoint,
      ).map((entry) => entry.acted),
    ).toEqual([true]);
  }
});
