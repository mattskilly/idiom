import { readFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { readGit } from "../changed/git.js";
import { type ActorDependencies, resolveActor } from "../decisions/actor.js";
import { appendDecisionBatch, decisionLogPath } from "../decisions/log.js";
import { readNamedDecisionLogEntries } from "../decisions/named.js";
import { IdiomError } from "../errors.js";
import { readEffectiveLaw, sameAnswer } from "../rulings/effective.js";
import { parseRulingBlocks } from "../rulings/law.js";
import { loadRulingNames } from "../rulings/names.js";
import { rulingDecisionSchema } from "../schemas/decision.js";
import { loadProjectContext } from "../validation.js";

export type RulingImportResult = {
  /** The design file read, as given or configured. */
  file: string;
  imported: string[];
  alreadyLogged: string[];
  path: string;
  dryRun: boolean;
};

/**
 * Copies a design file's marked ruling blocks into the decision log, so they
 * travel with `.idiom/`. A person already confirmed each block, so nothing is
 * asked. Any conflict refuses the whole import before a line is written.
 */
export async function rulingImportCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  /** A design file, relative to `cwd`; default: the project's. */
  from?: string | undefined;
  dryRun?: boolean | undefined;
  dependencies?:
    | {
        clock?: (() => Date) | undefined;
        actor?: ActorDependencies | undefined;
      }
    | undefined;
}): Promise<RulingImportResult> {
  const context = await loadProjectContext(options);
  const { projectDirectory } = context;
  const designPath = join(projectDirectory, context.project.design.designFile);
  const file = options.from ?? context.project.design.designFile;
  const path =
    options.from === undefined
      ? designPath
      : resolve(options.cwd ?? process.cwd(), options.from);
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    throw new IdiomError(
      `cannot read design file ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const { resolutions } = parseRulingBlocks(source);

  // The project's own law, blocks included: importing an answer that differs
  // from either would leave a law no command can read.
  const law = await readEffectiveLaw(designPath, projectDirectory);
  // This checkout's names only; the import never writes the registry.
  const { registry } = await loadRulingNames({
    projectDirectory,
    gitTopology: async () => undefined,
  });
  for (const resolution of resolutions) {
    const { id, fingerprint } = resolution;
    const known = law.resolutions.find(
      (item) => item.fingerprint === fingerprint,
    );
    if (known !== undefined && !sameAnswer(known, resolution))
      throw new IdiomError(`conflicting ruling resolutions for ${fingerprint}`);
    const other = registry.entries.find(
      (entry) => (entry.name === id) !== (entry.fingerprint === fingerprint),
    );
    if (other !== undefined)
      throw new IdiomError(
        `${file} records ${id} for ${fingerprint}, but .idiom/ruling-names.json names ${other.fingerprint} ${other.name}; nothing was imported`,
      );
  }

  const logged = new Set(
    (await readNamedDecisionLogEntries(projectDirectory))
      .filter((entry) => entry.decision === "ruling")
      .map((entry) => entry.fingerprint),
  );
  const fresh = resolutions.filter((item) => !logged.has(item.fingerprint));
  const dryRun = options.dryRun === true;
  if (!dryRun && fresh.length > 0) {
    const at = (
      options.dependencies?.clock ?? (() => new Date())
    )().toISOString();
    let commit = "unknown";
    try {
      commit = (await readGit(projectDirectory, ["rev-parse", "HEAD"])).trim();
    } catch {
      /* A project need not be a Git checkout. */
    }
    const attribution = await resolveActor({
      cwd: options.cwd,
      projectDirectory,
      dependencies: options.dependencies?.actor,
    });
    // The log is committed: record no path outside the project.
    const inside = relative(projectDirectory, path);
    const origin =
      inside.startsWith("..") || isAbsolute(inside) ? basename(path) : inside;
    await appendDecisionBatch(
      projectDirectory,
      fresh.map((resolution) =>
        rulingDecisionSchema.parse({
          at,
          commit,
          findingId: resolution.id,
          fingerprint: resolution.fingerprint,
          decision: "ruling",
          ...attribution,
          reason:
            resolution.reason ??
            `Imported from ${origin} by idiom ruling import`,
          resolution,
        }),
      ),
    );
  }
  return {
    file,
    imported: fresh.map((item) => item.id),
    alreadyLogged: resolutions
      .filter((item) => logged.has(item.fingerprint))
      .map((item) => item.id),
    path: decisionLogPath(projectDirectory),
    dryRun,
  };
}

export function renderRulingImport(result: RulingImportResult): string {
  const { file, imported, alreadyLogged, dryRun } = result;
  if (imported.length + alreadyLogged.length === 0)
    return `No marked ruling blocks in ${file}.`;
  const count = `${imported.length} ruling(s) from ${file} into .idiom/decisions.jsonl; ${alreadyLogged.length} already there`;
  return [
    ...imported.map((id) => `${id}: ${dryRun ? "would import" : "imported"}`),
    ...alreadyLogged.map((id) => `${id}: already in the decision log`),
    dryRun
      ? `Would import ${count}; nothing written.`
      : `Imported ${count}. Commit .idiom/decisions.jsonl so they travel with .idiom/.`,
  ].join("\n");
}
