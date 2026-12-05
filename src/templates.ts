import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const templateNames = [
  "PRODUCT.md",
  "DESIGN.md",
  "project.json",
  "rules.json",
  "decisions.jsonl",
  "finding-names.json",
  "ruling-names.json",
] as const;

export type TemplateName = (typeof templateNames)[number];

/** The vendored Idiom skill: a short router, the guided init and design-floor
 * guides beside it, and the task references it routes to. */
export const idiomSkillFileNames = [
  "SKILL.md",
  "init.md",
  "floor.md",
  "references/common.md",
  "references/brief.md",
  "references/start.md",
  "references/build.md",
  "references/check.md",
  "references/fix.md",
  "references/verify.md",
  "references/steer.md",
  "references/explore.md",
  "references/autobuild.md",
  "references/decisions.md",
] as const;

export type IdiomSkillFileName = (typeof idiomSkillFileNames)[number];

export function idiomSkillTemplatePath(name: IdiomSkillFileName): string {
  return join("idiom", name);
}

export function templatesDirectory(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "templates");
}

export async function readTemplate(name: TemplateName): Promise<string> {
  return readFile(join(templatesDirectory(), name), "utf8");
}

export async function readIdiomSkillFile(
  name: IdiomSkillFileName,
): Promise<string> {
  return readFile(
    join(templatesDirectory(), idiomSkillTemplatePath(name)),
    "utf8",
  );
}

export async function readIdiomSkillTemplate(): Promise<string> {
  return readIdiomSkillFile("SKILL.md");
}

export function autobuildTemplatePath(): string {
  return join(templatesDirectory(), "autobuild.idiom.toml");
}

export function autobuildVerifierSkillTemplatePath(): string {
  return join(templatesDirectory(), "idiom-verify", "SKILL.md");
}

export function autobuildFixSkillTemplatePath(): string {
  return join(templatesDirectory(), "idiom-fix", "SKILL.md");
}

export async function readAutobuildTemplate(): Promise<string> {
  return readFile(autobuildTemplatePath(), "utf8");
}

export async function readAutobuildVerifierSkillTemplate(): Promise<string> {
  return readFile(autobuildVerifierSkillTemplatePath(), "utf8");
}

export async function readAutobuildFixSkillTemplate(): Promise<string> {
  return readFile(autobuildFixSkillTemplatePath(), "utf8");
}

/** Idiom-owned, not project-owned: never copied into `.idiom/` by init. */
export function briefRubricPath(): string {
  return join(templatesDirectory(), "brief", "rubric.md");
}

/** The Idiom design floor: shipped with the skill, embedded in every brief. */
export function idiomFloorPath(): string {
  return join(templatesDirectory(), "idiom", "floor.md");
}

export async function readIdiomFloor(): Promise<string> {
  return readFile(idiomFloorPath(), "utf8");
}
