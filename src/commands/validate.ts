import { basename } from "node:path";
import { selectColorSchemes } from "../capture/resolve.js";
import { IdiomError } from "../errors.js";
import { unsafeIdFix, unsafeIdLines, unsafeIds } from "../flows/state-ids.js";
import { isWebFlow } from "../schemas/flow.js";
import { validateProject } from "../validation.js";

export async function validateCommand(options: {
  project?: string | undefined;
  flow?: string | undefined;
  cwd?: string | undefined;
}): Promise<string> {
  const result = await validateProject(options);
  const unsafe = await unsafeIds(result.projectDirectory, result.flows);
  if (unsafe.length > 0)
    throw new IdiomError(
      [...unsafeIdLines(unsafe), `Fix: ${unsafeIdFix(unsafe)}`].join("\n"),
    );
  const flowNames = result.flows
    .map(
      ({ flow }) =>
        `${flow.id} (color schemes: ${selectColorSchemes(result.project, flow).join(", ")})`,
    )
    .join(", ");
  return [
    `Validated ${basename(result.projectDirectory)}: ${flowNames}`,
    ...result.flows.flatMap(({ flow }) =>
      isWebFlow(flow) && flow.storybookUnavailable !== undefined
        ? [
            `Warning: ${flow.id} has no states until its Storybook can be read: ${flow.storybookUnavailable}`,
          ]
        : [],
    ),
  ].join("\n");
}
