import { skillIdentity } from "../skills/merge.js";
import {
  markedBlock,
  markers,
  newlineOf,
  replaceSection,
  sectionSpan,
} from "./sections.js";
import type { Writer } from "./types.js";

/** Live repository customizations. Autobuild alone owns .ab-pristine. */
export const AUTOBUILD_SKILLS = [
  {
    surface: "autobuild-plan",
    path: ".agents/skills/ab-plan/SKILL.md",
    identity: "ab-plan",
    label: "Autobuild plan skill",
    body: `## Idiom

If the ticket changes UI, read \`idiom context\` and any Idiom design export in \`\${AB_CONTEXT_DIR:-.ab}/assets/design/\`.
Name the applicable Idiom checks the implementation is expected to pass.`,
  },
  {
    surface: "autobuild-implement",
    path: ".agents/skills/ab-implement/SKILL.md",
    identity: "ab-implement",
    label: "Autobuild implement skill",
    body: `## Idiom

For UI work, before finishing run \`idiom check --changed --fail-on major\`, inspect its evidence, and fix reported findings within the authorized change.
If the check or repair cannot be completed, record why and what remains; do not claim a skipped check passed or suppress findings.
If an idiom-fix verify report says it committed fixes, keep those commits (apply its patch if they are missing) and finish; do not revert them.`,
  },
  {
    surface: "autobuild-code-review",
    path: ".agents/skills/ab-code-review/SKILL.md",
    identity: "ab-code-review",
    label: "Autobuild code review skill",
    body: `## Idiom

When the ticket has an Idiom design asset in \`\${AB_CONTEXT_DIR:-.ab}/assets/design/\`, compare the change with that asset's criteria.
Cite any mismatch in the normal review.`,
  },
] as const;

export type AutobuildSkill = (typeof AUTOBUILD_SKILLS)[number];

export function autobuildSkillWriter(
  source: string,
  target: AutobuildSkill,
): Writer {
  if (skillIdentity(source) !== target.identity)
    throw new Error(
      `Repair ${target.path} by hand: expected complete frontmatter with name: ${target.identity} and a nonempty body`,
    );
  const pair = markers(target.surface, "html");
  const span = sectionSpan(source, pair);
  if (span)
    for (const marker of pair) {
      const index = source.indexOf(marker);
      const lineStart = source.lastIndexOf("\n", index - 1) + 1;
      if (
        source.slice(lineStart, index).trim() ||
        !/^(?:\r?\n|$)/.test(source.slice(index + marker.length))
      )
        throw new Error(
          `Repair ${target.path} by hand: Idiom markers must occupy their own lines`,
        );
    }
  const bodyStart = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(source)?.[0].length;
  if (span && (bodyStart === undefined || span.start < bodyStart))
    throw new Error(
      `Repair ${target.path} by hand: Idiom markers must be outside frontmatter`,
    );
  return {
    candidate: replaceSection(source, target.surface, target.body, {
      format: "html",
    }),
  };
}

/** Where Autobuild 2 role skills keep repository policy across upgrades. */
export const CUSTOMIZATIONS_HEADING = "## Repository Customizations";

/**
 * Autobuild 2 role skills. A shared setup commits them under .agents/skills;
 * a personal one keeps them in .autobuild/skills, which Idiom only reports.
 */
export const AUTOBUILD_2_SKILLS = [
  {
    surface: "autobuild-planner",
    path: ".agents/skills/ab-planner/SKILL.md",
    personalPath: ".autobuild/skills/ab-planner/SKILL.md",
    identity: "ab-planner",
    label: "Autobuild planner skill",
    body: `### Idiom

If the ticket changes UI, run \`idiom context <flow>\` for each flow it touches and \`idiom design show <state>\` for each state it changes.
In the plan, name those flows and states, the design each state must match, and the gate the change must pass: \`idiom check --gate --fail-on major\`.`,
  },
  {
    surface: "autobuild-coder",
    path: ".agents/skills/ab-coder/SKILL.md",
    personalPath: ".autobuild/skills/ab-coder/SKILL.md",
    identity: "ab-coder",
    label: "Autobuild coder skill",
    body: `### Idiom

For UI work, read \`idiom context <flow>\` and \`idiom design show <state>\` before editing, and build to that design.
Before finishing, run the gate, \`idiom check --gate --fail-on major\`, inspect its evidence, and fix reported findings within the approved plan.
If the gate or a repair cannot be completed, record why and what remains; do not claim a skipped check passed or suppress findings.`,
  },
  {
    surface: "autobuild-tester",
    path: ".agents/skills/ab-tester/SKILL.md",
    personalPath: ".autobuild/skills/ab-tester/SKILL.md",
    identity: "ab-tester",
    label: "Autobuild tester skill",
    body: `### Idiom

When the change touches UI, run the gate, \`idiom check --gate --fail-on major\`, on the built change and compare each changed state with \`idiom design show <state>\`.
Use \`idiom context <flow>\` for the project's design rules.
Report each finding and design mismatch in the Acceptance Report; a gate that did not run is not a pass.`,
  },
  {
    surface: "autobuild-code-reviewer",
    path: ".agents/skills/ab-code-reviewer/SKILL.md",
    personalPath: ".autobuild/skills/ab-code-reviewer/SKILL.md",
    identity: "ab-code-reviewer",
    label: "Autobuild code reviewer skill",
    body: `### Idiom

When the change touches UI, compare it with \`idiom design show <state>\` for each changed state and with the rules in \`idiom context <flow>\`.
Confirm the gate, \`idiom check --gate --fail-on major\`, ran on the current head and passed.
Cite any mismatch or missing gate run in the normal review.`,
  },
] as const;

export type Autobuild2Skill = (typeof AUTOBUILD_2_SKILLS)[number];

/** Writes only Idiom's marked block, under the customizations heading. */
export function autobuildRoleSkillWriter(
  source: string,
  target: Autobuild2Skill,
): Writer {
  if (skillIdentity(source) !== target.identity)
    throw new Error(
      `Repair ${target.path} by hand: expected complete frontmatter with name: ${target.identity} and a nonempty body`,
    );
  const heading = [
    ...source.matchAll(/^## Repository Customizations[ \t]*\r?$/gm),
  ].at(-1);
  if (!heading)
    throw new Error(
      `Repair ${target.path} by hand: no "${CUSTOMIZATIONS_HEADING}" section (run ab init to restore it)`,
    );
  const span = sectionSpan(source, markers(target.surface, "html"));
  if (span && span.start < heading.index + heading[0].length)
    throw new Error(
      `Repair ${target.path} by hand: Idiom markers must be inside ${CUSTOMIZATIONS_HEADING}`,
    );
  if (span)
    return {
      candidate: replaceSection(source, target.surface, target.body, {
        format: "html",
      }),
    };
  const newline = newlineOf(source);
  return {
    candidate:
      source +
      (source.endsWith("\n") ? "" : newline) +
      newline +
      markedBlock(target.surface, target.body, newline, "html") +
      newline,
  };
}

export const AUTOBUILD_SKILL_TARGETS = [
  ...AUTOBUILD_SKILLS,
  ...AUTOBUILD_2_SKILLS,
] as const;
export type AutobuildSkillTarget = (typeof AUTOBUILD_SKILL_TARGETS)[number];

export const skillWriter = (
  source: string,
  target: AutobuildSkillTarget,
): Writer =>
  "personalPath" in target
    ? autobuildRoleSkillWriter(source, target)
    : autobuildSkillWriter(source, target);
