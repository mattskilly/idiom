import { join } from "node:path";
import { readApprovedLooks } from "../approved/store.js";
import { loadBriefChecks } from "../brief/store.js";
import { readNamedDecisionLog } from "../decisions/named.js";
import { designChoicesFrom } from "../design/decide.js";
import { readEffectiveLaw } from "../rulings/effective.js";
import type { Project } from "../schemas/project.js";
import { checksConfigFrom } from "./registry.js";
import type { ChecksConfig, ScaleRulingRecord } from "./types.js";

/**
 * Recorded design-system answers in the project's design law. A missing
 * design file has none; a malformed ruling block fails as `idiom ruling`
 * does.
 */
async function scaleRulings(
  projectDirectory: string,
  designFile: string,
  stateProjectDirectory: string,
): Promise<ScaleRulingRecord[]> {
  return (
    await readEffectiveLaw(
      join(projectDirectory, designFile),
      stateProjectDirectory,
    )
  ).resolutions.flatMap((resolution) =>
    resolution.scale === undefined
      ? []
      : [
          {
            id: resolution.id,
            fingerprint: resolution.fingerprint,
            answer: resolution.scale.answer,
            property: resolution.scale.property,
            value: resolution.scale.value,
            context: resolution.scale.context,
            ...(resolution.scale.token === undefined
              ? {}
              : { token: resolution.scale.token }),
          },
        ],
  );
}

/**
 * Checks configuration for a validated project, including recorded design
 * reference choices and design-system answers, so review, check, fix,
 * baseline and verify all emit the same candidates for the same decisions.
 * A recorded add-step extends the effective scale for its context only.
 * Decided design briefs feed brief-mismatch; approved looks feed approved-look.
 */
export async function projectChecksConfig(validated: {
  projectDirectory: string;
  stateProjectDirectory?: string | undefined;
  project: Pick<Project, "checks"> & {
    design?:
      | Pick<Project["design"], "designFile" | "appComponents">
      | undefined;
  };
}): Promise<ChecksConfig> {
  const designChoices = designChoicesFrom(
    await readNamedDecisionLog(
      validated.stateProjectDirectory ?? validated.projectDirectory,
    ),
  );
  const briefs = await loadBriefChecks(
    validated.stateProjectDirectory ?? validated.projectDirectory,
  );
  const approvedLooks = await readApprovedLooks(
    validated.stateProjectDirectory ?? validated.projectDirectory,
  );
  const appComponents = validated.project.design?.appComponents;
  return {
    ...checksConfigFrom(validated.project.checks),
    ...(Object.keys(appComponents ?? {}).length ? { appComponents } : {}),
    ...(designChoices.length ? { designChoices } : {}),
    ...(briefs.length ? { briefs } : {}),
    ...(approvedLooks.length ? { approvedLooks } : {}),
    scaleQuestions: {
      rulings:
        validated.project.design === undefined
          ? []
          : await scaleRulings(
              validated.projectDirectory,
              validated.project.design.designFile,
              validated.stateProjectDirectory ?? validated.projectDirectory,
            ),
    },
  };
}
