import {
  type ApprovedFile,
  approvedFileSchema,
} from "../../src/approved/schema.js";

const look = {
  version: 1,
  box: { width: 96, height: 40 },
  radius: [8, 8, 8, 8],
  border: { width: [0, 0, 0, 0], style: "none", color: "rgb(0, 0, 0)" },
  fill: "rgb(255, 255, 255)",
  padding: [8, 16, 8, 16],
  parts: [],
  gaps: [],
} as const;

/** A schema-valid approved-looks file with one control per `[state, target]`. */
export function approvedLooks(
  flow: string,
  entries: [string, string][],
): ApprovedFile {
  return approvedFileSchema.parse({
    version: 1,
    flow,
    controls: entries.map(([state, target]) => ({
      id: `${state}--${target.toLowerCase().replace(/\W+/g, "-")}-abc123`,
      state,
      target,
      match: "name",
      selector: "button",
      name: target,
      approvedAt: "2026-12-10T00:00:00.000Z",
      commit: "abc",
      runId: "run-1",
      looks: [
        {
          viewport: "wide",
          colorScheme: "light",
          fingerprint: look,
          crop: `${flow}/${state}--x--wide--light.png`,
        },
      ],
    })),
  });
}
