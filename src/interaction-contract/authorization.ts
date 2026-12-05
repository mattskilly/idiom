import { access, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { readRawDecisionLog } from "../decisions/log.js";
import { IdiomError } from "../errors.js";
import {
  type ContractAuthorization,
  type InteractionEntry,
  interactionKey,
} from "./schema.js";

export {
  authorizationSections,
  parseContractRemoval,
  specNamesRemoval,
} from "./parse.js";

import { authorizationSections, specNamesRemoval } from "./parse.js";

const present = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const contained = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
};

/** Read only this repository's active context, never a stale phase directory. */
export async function activeContractSpec(
  projectDirectory: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<{ path: string; text: string } | undefined> {
  let directory = resolve(projectDirectory);
  while (true) {
    const context = environment.AB_CONTEXT_DIR?.trim();
    if (context) {
      const contextDirectory = resolve(directory, context);
      if (contained(directory, contextDirectory)) {
        const manifestPath = join(contextDirectory, "context.json");
        let specPath = join(contextDirectory, "spec.md");
        if (await present(manifestPath)) {
          let manifest: { materialized?: Record<string, { kind?: string }> };
          try {
            manifest = JSON.parse(await readFile(manifestPath, "utf8"));
          } catch {
            throw new IdiomError(
              `cannot read active build manifest ${manifestPath}`,
            );
          }
          const materialized = Object.entries(manifest.materialized ?? {}).find(
            ([, value]) => value.kind === "spec",
          );
          if (materialized)
            specPath = resolve(contextDirectory, materialized[0]);
          else if (!(await present(specPath))) return undefined;
        }
        if (await present(contextDirectory)) {
          if (!contained(contextDirectory, specPath))
            throw new IdiomError(
              "active build spec escapes its context directory",
            );
          return readContractSpec(specPath, directory);
        }
      }
    }
    const legacy = join(directory, ".ab", "spec.md");
    if (await present(legacy)) return readContractSpec(legacy, directory);
    if (
      (await present(join(directory, ".ab"))) ||
      (await present(join(directory, ".git")))
    )
      return undefined;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}
async function readContractSpec(
  path: string,
  root?: string,
): Promise<{ path: string; text: string }> {
  try {
    if (root && !contained(await realpath(root), await realpath(path)))
      throw new Error("path escapes repository");
    return { path, text: await readFile(path, "utf8") };
  } catch (error) {
    throw new IdiomError(
      `cannot read selected interaction-contract spec ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
export async function contractAuthorizer(options: {
  projectDirectory: string;
  stateProjectDirectory?: string | undefined;
  spec?: string | undefined;
  environment?: NodeJS.ProcessEnv | undefined;
}): Promise<(entry: InteractionEntry) => ContractAuthorization | undefined> {
  const active = await activeContractSpec(
    options.projectDirectory,
    options.environment,
  );
  const explicit = options.spec
    ? await readContractSpec(options.spec)
    : undefined;
  const specs = [explicit, active].flatMap((spec) =>
    spec ? [{ ...spec, prose: authorizationSections(spec.text) }] : [],
  );
  const decisions = (
    await readRawDecisionLog(
      options.stateProjectDirectory ?? options.projectDirectory,
    )
  ).flatMap(({ record }) =>
    record.decision === "contract-removal" ? [record] : [],
  );
  return (entry) => {
    const spec = specs.find((source) =>
      specNamesRemoval(source.prose, entry.name),
    );
    if (spec) return { kind: "spec", source: spec.path };
    const decision = [...decisions]
      .reverse()
      .find(
        (record) => interactionKey(record.subject) === interactionKey(entry),
      );
    return decision
      ? {
          kind: "decision",
          source: decision.findingId,
          reason: decision.reason,
        }
      : undefined;
  };
}
