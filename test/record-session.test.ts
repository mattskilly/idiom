import { expect, test } from "vitest";
import { IdiomError } from "../src/errors.js";
import type { PickedSelectors } from "../src/record/inject.js";
import { proposeRecordedFlow } from "../src/record/manifest.js";
import { RecordingSession } from "../src/record/session.js";
import { flowSchema } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";
import type { ProjectContext } from "../src/validation.js";

const pick = (selector: string, ...alternates: string[]): PickedSelectors => ({
  selector,
  alternates,
});
const session = (taken: string[] = []) =>
  new RecordingSession({ startPath: "/", takenStateIds: new Set(taken) });
const fill = (selector: string, value: string, at: number, secret = false) =>
  ({
    kind: "fill",
    selectors: pick(selector),
    value,
    secret,
    envHint: selector.replace(/^#/, ""),
    at,
  }) as const;
const click = (selector: string, at: number) =>
  ({ kind: "click", selectors: pick(selector), label: "", at }) as const;
const mark = (
  name: string,
  path = "/",
  landmark = 'role=heading[name="X"]',
) => ({
  name,
  path,
  landmark,
  dialog: false,
});

test("steps: fills coalesce, secrets become deduped env references, navigation splits into waits and new segments", () => {
  const recording = session(["taken"]);
  recording.action(click("#settings", 1_000));
  recording.navigation({ pathname: "/settings", search: "", at: 1_500 });
  recording.action(fill("#name", "A", 2_000));
  recording.action(fill("#name", "Ada", 2_100));
  recording.action(fill("#password", "s3cret-literal", 2_200, true));
  recording.action(fill("#password", "s3cret-literal-2", 2_300, true));
  recording.action(fill("#confirm", "s3cret-literal-2", 2_400, true));
  // Query-only change after an action: no step.
  recording.navigation({ pathname: "/settings", search: "?tab=a", at: 2_500 });
  expect(recording.mark(mark("taken"))).toMatchObject({ ok: false });
  expect(
    recording.mark({ ...mark("Settings", "/settings"), dialog: false }),
  ).toEqual({
    ok: true,
    id: "settings",
    steps: 5,
  });
  expect(recording.mark(mark("settings"))).toMatchObject({ ok: false });

  // A click-caused navigation keeps only the pathname; a late one starts a URL segment.
  recording.action(click("#search", 10_000));
  recording.navigation({ pathname: "/search", search: "?q=x", at: 10_200 });
  recording.mark({
    ...mark("Results", "/search"),
    dialog: true,
    landmark: 'role=dialog[name="Filters"]',
  });
  recording.navigation({ pathname: "/search", search: "?q=y", at: 60_000 });
  recording.mark(mark("Late", "/search"));
  // Undo pops a step, never a marked state.
  recording.action(click("#extra", 70_000));
  expect(recording.undo()).toBe("undid click #extra");
  expect(recording.undo()).toBe("nothing to undo");
  recording.action(click("#trailing", 71_000));

  const result = recording.finish();
  expect(result.secrets).toEqual(["IDIOM_PASSWORD", "IDIOM_CONFIRM"]);
  expect(result.droppedSteps).toBe(1);
  expect(JSON.stringify(result.states)).not.toContain("s3cret-literal");
  expect(recording.secretValues.get("IDIOM_PASSWORD")).toBe("s3cret-literal-2");
  const [settings, results, late] = result.states;
  expect(settings).toMatchObject({ url: "/", expect: { path: "/settings" } });
  expect(settings?.steps).toEqual([
    { action: "click", selector: "#settings" },
    { action: "expectUrl", path: "/settings" },
    { action: "fill", selector: "#name", value: "Ada" },
    { action: "fill", selector: "#password", value: { env: "IDIOM_PASSWORD" } },
    { action: "fill", selector: "#confirm", value: { env: "IDIOM_CONFIRM" } },
  ]);
  expect(results).toMatchObject({
    from: "settings",
    steps: [
      { action: "click", selector: "#search" },
      { action: "expectUrl", path: "/search" },
    ],
    expect: { selectorPresent: ['role=dialog[name="Filters"]'] },
  });
  expect(late).toMatchObject({ url: "/search?q=y", steps: [] });
  expect(result.alternates.get("settings")?.length).toBe(
    settings?.steps.length,
  );

  expect(
    flowSchema.safeParse({
      id: "f",
      title: "F",
      intent: [],
      target: { kind: "web" },
      setup: [],
      states: result.states,
    }).success,
  ).toBe(true);
});

const context = (surfaces: string[] = []): ProjectContext => ({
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
    viewports: [{ name: "desktop", width: 900, height: 700 }],
    capture: {},
    surfaces: surfaces.map((id) => ({ id, name: id })),
    design: {},
    model: { provider: "anthropic", model: "unused" },
  }),
  rules: {} as ProjectContext["rules"],
});
const state = {
  id: "home",
  description: "Home (recorded)",
  url: "/",
  steps: [{ action: "click" as const, selector: "#go" }],
  expect: { path: "/" },
};

test("proposals: a new flow validates, an existing flow gets an append-only diff, non-web flows and unknown surfaces are refused", () => {
  const fresh = proposeRecordedFlow({
    context: context(),
    flowId: "home",
    states: [state],
    secrets: ["IDIOM_PASSWORD"],
  });
  expect(fresh.validation).toMatchObject({ ok: true });
  expect(fresh.diff).toMatch(/^--- \/dev\/null/);
  expect(flowSchema.parse(JSON.parse(fresh.after)).intent).toContain(
    "Set IDIOM_PASSWORD in the environment before capture.",
  );

  const appended = proposeRecordedFlow({
    context: context(),
    flowId: "home",
    existing: { text: fresh.after },
    states: [{ ...state, id: "again" }],
    secrets: ["IDIOM_PASSWORD"],
  });
  expect(appended.validation).toMatchObject({ ok: true });
  expect(appended.diff).not.toMatch(/^-\s/m);
  expect(appended.diff).toMatch(/^\+\s+"id": "again"/m);

  expect(() =>
    proposeRecordedFlow({
      context: context(),
      flowId: "app",
      existing: {
        text: JSON.stringify({
          id: "app",
          target: { kind: "electron" },
          states: [],
        }),
      },
      states: [state],
      secrets: [],
    }),
  ).toThrow(IdiomError);

  expect(
    proposeRecordedFlow({
      context: context(["admin"]),
      flowId: "home",
      surface: "public",
      states: [state],
      secrets: [],
    }).validation.ok,
  ).toBe(false);
});
