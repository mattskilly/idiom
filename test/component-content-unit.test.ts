import { expect, test } from "vitest";
import {
  componentContentCheck,
  contentViolations,
} from "../src/checks/component-content.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type {
  ComponentContentObservation,
  ComponentContentScope,
  ObservationArtifactV2,
} from "../src/checks/types.js";
import { checksConfigSchema } from "../src/schemas/project.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";

const run = (
  fields: Partial<ObservationArtifactV2>,
  scopes: ComponentContentScope[] = [],
) =>
  componentContentCheck.run({
    tuple: invariantTuple({ ...invariantObservations(), ...fields }),
    tuples: [],
    narrowViewport: false,
    config: checksConfigFrom(
      checksConfigSchema.parse(
        scopes.length === 0 ? {} : { componentContent: { scopes } },
      ),
    ),
  });

const rect = { x: 0, y: 0, width: 200, height: 120 };
const part = (
  kind: ComponentContentObservation["kinds"][number],
  tag: string,
) => ({
  selector: `.card ${tag}`,
  tag,
  kind,
  rect: { x: 0, y: 0, width: 120, height: 80 },
});
const record = (
  kinds: ComponentContentObservation["kinds"],
  extra: Partial<ComponentContentObservation> = {},
): ComponentContentObservation => ({
  scope: ".card",
  item: "#a",
  rect,
  atRest: true,
  kinds,
  parts: kinds.map((kind) => part(kind, kind === "control" ? "button" : "img")),
  ...extra,
});
const scope: ComponentContentScope = {
  name: "cards show an icon and name",
  selector: ".card",
  allow: ["icon", "text"],
  hoverOnly: ["image"],
};

test("image covers media in allow and hoverOnly; media alone covers only media", () => {
  expect(contentViolations(scope, record(["text", "media"]))).toMatchObject([
    { kind: "media", configured: "image", hoverOnly: true },
  ]);
  expect(
    contentViolations({ allow: ["text", "image"] }, record(["media"])),
  ).toEqual([]);
  expect(
    contentViolations({ allow: ["text", "media"] }, record(["image"])),
  ).toMatchObject([{ kind: "image", configured: "image", hoverOnly: false }]);
});

test("several offending kinds make one finding, hover-only first, each kind once", () => {
  const result = run(
    {
      componentContents: {
        status: "ran",
        records: [
          record(["text", "image", "control", "media"]),
          record(["image"], { item: "#hovered", atRest: false }),
        ],
      },
    },
    [scope],
  );
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]?.explanation).toBe(
    '#a shows image at rest (img 120×80), which the law keeps to hover or focus and control (button 120×80), which the law does not allow; law: "cards show an icon and name".',
  );
  expect(result.candidates[0]?.acceptance).toEqual([
    "At rest, #a shows only icon and text; image appears only on hover or focus.",
  ]);
});

test("no scopes is skipped; scopes without the scan are unavailable", () => {
  expect(run({}).coverage).toMatchObject({ status: "skipped" });
  expect(run({}, [scope]).coverage).toMatchObject({
    status: "unavailable",
    reason: "observations predate the component-content scan (recapture)",
  });
});
