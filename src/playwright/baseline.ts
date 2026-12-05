import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { withFileLock } from "../baseline/lock.js";
import { baselineDirectory } from "../baseline/store.js";
import { IdiomError } from "../errors.js";
import type { Finding } from "../schemas/finding.js";
import type { ColorScheme, Project } from "../schemas/project.js";
import {
  type FindingSeverity,
  findingSeveritySchema,
  severityRank,
} from "../schemas/severity.js";
import { assertLiveStateId } from "./state.js";

/**
 * Live-page baselines are per state and colour scheme, not per commit or
 * flow: a test's page has no flow and its viewport is whatever the test set
 * (viewport is not part of a fingerprint either).
 */
const entrySchema = z
  .object({
    fingerprint: z.string().min(1),
    aliases: z.array(z.string().min(1)),
    rule: z.string().optional(),
    selector: z.string().optional(),
    severity: findingSeveritySchema,
  })
  .strict();

export const liveBaselineSchema = z
  .object({
    version: z.literal(1),
    state: z.string().min(1),
    schemes: z
      .object({
        light: z.array(entrySchema).optional(),
        dark: z.array(entrySchema).optional(),
      })
      .strict(),
  })
  .strict();

export type LiveBaseline = z.infer<typeof liveBaselineSchema>;
export type LiveBaselineEntry = z.infer<typeof entrySchema>;

export function liveBaselinePath(
  projectDirectory: string,
  project: Project,
  state: string,
): string {
  assertLiveStateId(state);
  return join(
    baselineDirectory(projectDirectory, project),
    "live",
    `${state}.json`,
  );
}

export async function readLiveBaseline(
  projectDirectory: string,
  project: Project,
  state: string,
): Promise<LiveBaseline | undefined> {
  const path = liveBaselinePath(projectDirectory, project, state);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new IdiomError(
      `invalid live baseline ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = liveBaselineSchema.safeParse(value);
  if (!parsed.success)
    throw new IdiomError(
      `invalid live baseline ${path}: ${parsed.error.message}`,
    );
  if (parsed.data.state !== state)
    throw new IdiomError(
      `live baseline ${path} names state ${JSON.stringify(parsed.data.state)}`,
    );
  return parsed.data;
}

export function liveBaselineEntry(
  finding: Finding,
  aliases: readonly string[] = [],
): LiveBaselineEntry {
  const selector = finding.verification.params?.selector;
  return {
    fingerprint: finding.fingerprint,
    aliases: [...new Set(aliases)].filter(
      (alias) => alias !== finding.fingerprint,
    ),
    ...(finding.rule === undefined ? {} : { rule: finding.rule }),
    ...(typeof selector === "string" ? { selector } : {}),
    severity: finding.severity,
  };
}

/** Replace one colour scheme's entries; the other scheme's stay. */
export async function recordLiveBaseline(
  projectDirectory: string,
  project: Project,
  state: string,
  colorScheme: ColorScheme,
  entries: LiveBaselineEntry[],
): Promise<string> {
  const path = liveBaselinePath(projectDirectory, project, state);
  await mkdir(dirname(path), { recursive: true });
  await withFileLock(
    `${path}.lock`,
    { waitMs: 30_000, staleMs: 120_000, describe: "live baseline" },
    async () => {
      const prior = await readLiveBaseline(projectDirectory, project, state);
      const next = liveBaselineSchema.parse({
        version: 1,
        state,
        schemes: { ...prior?.schemes, [colorScheme]: entries },
      });
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`);
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    },
  );
  return path;
}

/** Whether the baseline already holds this finding, by fingerprint or alias. */
export function isPreExisting(
  baseline: LiveBaseline | undefined,
  colorScheme: ColorScheme,
  identities: readonly string[],
): boolean {
  const entries = baseline?.schemes[colorScheme] ?? [];
  const wanted = new Set(identities);
  return entries.some(
    (entry) =>
      wanted.has(entry.fingerprint) ||
      entry.aliases.some((alias) => wanted.has(alias)),
  );
}

/** Whether a finding of this severity can fail a judgement at `failOn`. */
export function failsAt(
  severity: FindingSeverity,
  failOn: FindingSeverity,
): boolean {
  return severityRank[severity] <= severityRank[failOn];
}
