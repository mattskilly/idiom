import { expect, test } from "vitest";
import { projectChecksConfig } from "../src/checks/project-config.js";
import type { ObservedElementV2 } from "../src/checks/types.js";
import { appSignature, compareComponent } from "../src/design/components.js";
import {
  type BoardComponent,
  boardComponent,
  findComponentMarkers,
  untiedMarkerNotes,
} from "../src/design/markers.js";
import { capturePredicateIdentity } from "../src/findings/settings.js";
import { createQuickConfiguration } from "../src/quick/config.js";
import {
  type AppComponents,
  appComponentsSchema,
  type ComponentMarkersConfig,
  componentMarkersSchema,
} from "../src/schemas/design.js";
import { projectSchema } from "../src/schemas/project.js";

const read = (html: string, config?: ComponentMarkersConfig) =>
  findComponentMarkers(html, config).markers.map(
    ({ i: _i, line: _line, ...component }) => component,
  );

test("markers are read from start tags only, however the attribute is written", () => {
  const from = "component-from-global-scope";
  expect(
    read(`<!doctype html><!-- <x ${from}="Kit.Comment"> -->
      <script>const a = '<x ${from}="Kit.Script">';</script>
      <style>/* <x ${from}="Kit.Style"> */</style>
      <p>1 < 2</p>
      <x-import title="a > b" ${from}="Kit.Button" variant="neutral" size="icon-sm"/>
      <x-import ${from}='<System>.Card'></x-import>
      <X-IMPORT ${from.toUpperCase()}=Badge size=sm>New</X-IMPORT>
      <x-import ${from}="&lt;Kit&gt;.Tab"></x-import>
      <x-import ${from}=""></x-import><x-import ${from}="Kit.Cut`),
  ).toEqual([
    { name: "Button", scope: "Kit", variant: "neutral", size: "icon-sm" },
    { name: "Card", scope: "<System>" },
    { name: "Badge", size: "sm" },
    { name: "Tab", scope: "<Kit>" },
  ]);
});

test("design.componentMarkers chooses the tags and the attributes to keep", () => {
  const html =
    '<ds-button kind="ghost" scale="s">Go</ds-button><x-import component-from-global-scope="Kit.Button"></x-import>';
  expect(
    read(html, {
      attributes: [],
      tags: ["ds-*"],
      variant: "kind",
      size: "scale",
    }),
  ).toEqual([{ name: "button", variant: "ghost", size: "s" }]);
  const untouched = findComponentMarkers(html, { attributes: [], tags: [] });
  expect(untouched).toEqual({ html, markers: [] });
});

test("the injected tag reads back as the marker, and an unread one is noted", () => {
  const { html, markers } = findComponentMarkers(
    `<p>\n</p><x-import component-from-global-scope="Kit.Button" variant="it's &amp; &quot;so&quot;"></x-import>`,
  );
  const value = /data-idiom-component='([^']*)'/.exec(html)?.[1] ?? "";
  const element = {
    attributes: {
      "data-idiom-component": value
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&"),
    },
  } as unknown as ObservedElementV2;
  expect(boardComponent(element)).toEqual({
    i: 0,
    name: "Button",
    scope: "Kit",
    variant: `it's & "so"`,
  });
  expect(untiedMarkerNotes(markers, { elements: [element] })).toEqual([]);
  expect(untiedMarkerNotes(markers, { elements: [] })).toEqual([
    `component marker Button it's & "so" (line 2) was not found on a rendered element`,
  ]);
});

test("an app element is compared on component, then variant and size", () => {
  const board: BoardComponent = {
    i: 0,
    name: "Button",
    scope: "Kit",
    variant: "neutral",
    size: "icon-sm",
  };
  const components: AppComponents = {
    Button: {
      attribute: "data-slot=button",
      variant: "data-v",
      size: "data-s",
    },
    "Other.Button": { classPrefix: "other-" },
  };
  const compare = (
    mark: { variant?: string; size?: string } | undefined,
    mapped = appSignature(components, board),
  ) => {
    if (!mapped) throw new Error("no signature");
    return compareComponent(
      board,
      mark ? { components: [{ name: mapped.key, ...mark }] } : {},
      mapped,
    );
  };
  expect(compare(undefined)).toEqual({
    designValue: "Button neutral icon-sm",
    appValue: "no Button",
    within: false,
    major: true,
  });
  expect(compare({ variant: "Neutral", size: "icon-sm" }).within).toBe(true);
  expect(compare({ variant: "primary", size: "icon-sm" })).toMatchObject({
    appValue: "Button primary icon-sm",
    within: false,
    major: false,
  });
  expect(compare({ variant: "neutral" })).toMatchObject({
    appValue: "Button neutral no size",
    within: false,
    major: false,
  });
  // The scoped entry wins, and without variant attributes only the component counts.
  const scoped = appSignature(components, { ...board, scope: "Other" });
  expect(scoped?.key).toBe("Other.Button");
  expect(compare({}, scoped).within).toBe(true);
  expect(appSignature(components, { name: "Card" })).toBeUndefined();
});

test("both config keys are validated and change the capture identity only when set", async () => {
  for (const [value, valid] of [
    [{ attribute: "data-slot=button", variant: "data-variant" }, true],
    [{ attribute: "class=button" }, false],
    [{ classPrefix: "btn-" }, true],
    [{ selector: "button.kit" }, true],
    [{ classPrefix: "btn-", selector: "button.kit" }, false],
    [{ variant: "data-variant" }, false],
  ] as const)
    expect(appComponentsSchema.safeParse({ Button: value }).success).toBe(
      valid,
    );
  for (const [tag, valid] of [
    ["ds-*", true],
    ["*-kit", true],
    ["ds-button", false],
    ["*", false],
  ] as const)
    expect(componentMarkersSchema.safeParse({ tags: [tag] }).success).toBe(
      valid,
    );

  const { project, flow } = createQuickConfiguration(["http://localhost/"]);
  const parsed = projectSchema.parse(project);
  // No defaults: a project that sets neither key keeps its stored baselines.
  expect(parsed.design).not.toHaveProperty("componentMarkers");
  expect(parsed.design).not.toHaveProperty("appComponents");
  const appComponents = { Button: { classPrefix: "btn-" } };
  const mapped = { ...parsed, design: { ...parsed.design, appComponents } };
  expect(capturePredicateIdentity(mapped, flow)).not.toBe(
    capturePredicateIdentity(parsed, flow),
  );
  expect(
    (
      await projectChecksConfig({
        projectDirectory: "/nowhere",
        project: mapped,
      })
    ).appComponents,
  ).toEqual(appComponents);
});
