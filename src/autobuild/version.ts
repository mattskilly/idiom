import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { executableOnPath } from "../wiring/detect.js";
import type { DetectionDependencies } from "../wiring/types.js";

/** The newest Autobuild release Idiom's wiring is tested against. */
export const TESTED_AUTOBUILD = "2.1.1";
/** The newest 1.x release it is tested against; 1.x stays supported. */
export const TESTED_AUTOBUILD_1 = "1.11.1";
export const AUTOBUILD_PACKAGE = "@defrex/autobuild";
/** Autobuild 2 has no `ab upgrade`; this is upstream's documented form. */
export const AUTOBUILD_2_UPGRADE = `update the ${AUTOBUILD_PACKAGE} package to ${TESTED_AUTOBUILD} with your package manager, then ab skills upgrade`;

export type AutobuildVersionSource = "node_modules" | "package.json" | "ab";
export type AutobuildVersion = {
  version: string;
  source: AutobuildVersionSource;
};
export type AutobuildFeatures = {
  /** A version was detected; otherwise every flag is false (legacy output). */
  known: boolean;
  /** `[[merge]]` rules (1.1.0); `[[landing]]` is a deprecated alias after. */
  mergeRules: boolean;
  /** Verify stages: `[verify].steps` items may be arrays (1.1.0). */
  stages: boolean;
  /** `[[merge]] paths` predicates (1.8.0). */
  mergePaths: boolean;
  /** Per-session hydrated inputs under `$AB_CONTEXT_DIR` (1.1.0). */
  contextDir: boolean;
  /** The 2.x config schema: snake_case keys, flat `[verify].commands` (2.0.0). */
  schema2: boolean;
};
export type AutobuildVersionDependencies = {
  read?: (path: string) => Promise<string>;
  /** Runs `ab --version`; resolves with stdout. */
  run?: () => Promise<string>;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  executable?: DetectionDependencies["executable"];
};

const semver = /(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?/;

function parseVersion(value: string): [number, number, number] | undefined {
  const match = semver.exec(value);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Numeric major.minor.patch compare; a prerelease compares as its base. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return Number.NaN;
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

const atLeast = (version: string, floor: string) =>
  compareVersions(version, floor) >= 0;

export function autobuildFeatures(version?: string): AutobuildFeatures {
  if (!version || !parseVersion(version))
    return {
      known: false,
      mergeRules: false,
      stages: false,
      mergePaths: false,
      contextDir: false,
      schema2: false,
    };
  return {
    known: true,
    mergeRules: atLeast(version, "1.1.0"),
    stages: atLeast(version, "1.1.0"),
    mergePaths: atLeast(version, "1.8.0"),
    contextDir: atLeast(version, "1.1.0"),
    schema2: atLeast(version, "2.0.0"),
  };
}

/**
 * The newest tested release of an install's own major: moving a 1.x project
 * to 2.x is a migration, not an upgrade to advise.
 */
export function testedAutobuild(version?: string): string {
  return autobuildFeatures(version).schema2
    ? TESTED_AUTOBUILD
    : TESTED_AUTOBUILD_1;
}

/** Upstream's documented 1.x upgrade form for where the version was found. */
export function autobuildUpgradeCommand(
  source: AutobuildVersionSource,
  version = TESTED_AUTOBUILD_1,
): string {
  return source === "ab"
    ? `ab upgrade --version ${version}`
    : `bun add -d --exact ${AUTOBUILD_PACKAGE}@${version} && bun ab upgrade --no-self-update`;
}

/** `ab --version` with a bounded wait; the child is ours and awaited. */
function runAbVersion(environment: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "ab",
      ["--version"],
      { env: environment, timeout: 3_000, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    );
    child.stdin?.end();
  });
}

const exactOrCaret = /^[\^~]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/**
 * The project's installed Autobuild version, once per wiring run: its
 * node_modules (here or in an ancestor), then a package.json pin, then
 * `ab --version` when `ab` is on PATH. Undefined when none is found.
 */
export async function detectAutobuildVersion(
  root: string,
  dependencies: AutobuildVersionDependencies = {},
): Promise<AutobuildVersion | undefined> {
  const read = dependencies.read ?? ((path: string) => readFile(path, "utf8"));
  const json = async (path: string): Promise<Record<string, unknown>> => {
    try {
      const value = JSON.parse(await read(path));
      return typeof value === "object" && value !== null ? value : {};
    } catch {
      return {};
    }
  };
  for (let directory = root; ; directory = dirname(directory)) {
    const manifest = await json(
      join(
        directory,
        "node_modules",
        ...AUTOBUILD_PACKAGE.split("/"),
        "package.json",
      ),
    );
    if (typeof manifest.version === "string" && parseVersion(manifest.version))
      return { version: manifest.version, source: "node_modules" };
    if (dirname(directory) === directory) break;
  }
  const project = await json(join(root, "package.json"));
  for (const field of ["devDependencies", "dependencies"]) {
    const table = project[field];
    if (typeof table !== "object" || table === null) continue;
    const range = (table as Record<string, unknown>)[AUTOBUILD_PACKAGE];
    const match =
      typeof range === "string" ? exactOrCaret.exec(range.trim()) : null;
    if (match?.[1]) return { version: match[1], source: "package.json" };
  }
  const environment = dependencies.environment ?? process.env;
  if (
    !(await executableOnPath("ab", {
      environment,
      ...(dependencies.platform ? { platform: dependencies.platform } : {}),
      ...(dependencies.executable
        ? { executable: dependencies.executable }
        : {}),
    }))
  )
    return undefined;
  try {
    const output = await (
      dependencies.run ?? (() => runAbVersion(environment))
    )();
    const match = semver.exec(output);
    return match ? { version: match[0], source: "ab" } : undefined;
  } catch {
    return undefined;
  }
}
