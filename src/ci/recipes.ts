/**
 * `idiom init --ci <provider>`: one CI job (or a shell script) that installs
 * Idiom and its browser, runs the build gate against the change's merge base,
 * and keeps `.idiom/reports/` as the job's artifact. Every provider's file is
 * built from the same shell lines, so the recipes cannot drift apart. Pure.
 */
import {
  type Document,
  isMap,
  isScalar,
  parseAllDocuments,
  stringify,
  visit,
} from "yaml";
import { shellQuote } from "../decisions/question.js";
import { PACKAGE_NAME } from "../update/notice.js";
import {
  markedBlock,
  markers,
  newlineOf,
  replaceSection,
  sectionSpan,
} from "../wiring/sections.js";
import type { WiringDetection, Writer } from "../wiring/types.js";

export const CI_PROVIDERS = [
  "gitlab",
  "circleci",
  "bitbucket",
  "generic",
] as const;
export type CiProvider = (typeof CI_PROVIDERS)[number];

export const CI_TARGETS: Record<CiProvider, { path: string; mode?: number }> = {
  gitlab: { path: ".gitlab-ci.yml" },
  circleci: { path: ".circleci/config.yml" },
  bitbucket: { path: "bitbucket-pipelines.yml" },
  generic: { path: "scripts/idiom-ci.sh", mode: 0o755 },
};

export const CI_GUIDE_URL = "https://idiom.build/docs/run-idiom-in-any-ci";

export type CiRecipeInput = {
  idiomVersion: string;
  playwrightVersion: string;
  /** The branch a change is compared with when the CI names none. */
  defaultBranch: string;
  setup?: WiringDetection["setup"];
  /** `"."` or the POSIX path of the Idiom project inside the repository. */
  projectPath: string;
};

/** The spec's gate line; `--changed`, `--summary-md` (and `--artifact-url`) follow. */
export const GATE_COMMAND =
  "idiom check --gate --fail-on major --deferred warn";

/** An existing file holds something Idiom must not rewrite; paste the body by hand. */
export class CiRecipeManual extends Error {
  constructor(
    readonly path: string,
    readonly body: string,
    readonly reason = "exists and Idiom does not manage it",
  ) {
    super(`${path} ${reason}`);
    this.name = "CiRecipeManual";
  }
}

const within = (input: CiRecipeInput, path: string) =>
  input.projectPath === "." ? path : `${input.projectPath}/${path}`;

/**
 * A path as one shell word: plain paths stay as written (so plain recipes do
 * not change by a byte), anything else is single-quoted; a leading `-` gets
 * `./` so `cat` or `[` cannot read it as an option.
 */
const arg = (path: string) =>
  shellQuote(path.startsWith("-") ? `./${path}` : path);

/**
 * `IDIOM_CI_HOME` defaults inside the project. A plain path fits in the
 * `${IDIOM_CI_HOME:-…}` default; any other one is assigned in an `if`, where
 * it can be single-quoted (shells disagree on `}` and `'` inside the default).
 */
function ciHomeLine(input: CiRecipeInput): string {
  const home = within(input, ".idiom/cache/ci");
  const quoted = shellQuote(home);
  return quoted === home
    ? `IDIOM_CI_HOME="\${IDIOM_CI_HOME:-$PWD/${home}}"`
    : `if [ -z "\${IDIOM_CI_HOME:-}" ]; then IDIOM_CI_HOME="$PWD"/${quoted}; fi`;
}

/**
 * Where the base comes from: `IDIOM_BASE` (the user's override, which must
 * name a commit in the clone), else a provider commit variable, else a branch
 * to merge-base with. Provider variables fall back quietly; the user did not
 * type them.
 */
const BASE_INPUTS: Record<CiProvider, { sha?: string; branch: string }> = {
  gitlab: {
    sha: "CI_MERGE_REQUEST_DIFF_BASE_SHA",
    branch: "CI_DEFAULT_BRANCH",
  },
  bitbucket: { branch: "BITBUCKET_PR_DESTINATION_BRANCH" },
  circleci: { branch: "IDIOM_BASE_BRANCH" },
  generic: { branch: "IDIOM_BASE_BRANCH" },
};

// biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, run by sh.
const UNLESS_SKIPPED = 'if [ -z "${IDIOM_CI_SKIP_INSTALL:-}" ]; then';
const BROWSERS_PATH =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, run by sh.
  '  PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$IDIOM_CI_HOME/ms-playwright}"';

/** POSIX `sh` lines; each block starts its own environment (CircleCI steps are new shells). */
export function ciShell(
  provider: CiProvider,
  input: CiRecipeInput,
): { install: string[]; setup: string[]; gate: string[] } {
  const preamble = [
    ciHomeLine(input),
    "export IDIOM_CI_HOME",
    UNLESS_SKIPPED,
    BROWSERS_PATH,
    '  PATH="$IDIOM_CI_HOME/node_modules/.bin:$PATH"',
    "  export PLAYWRIGHT_BROWSERS_PATH PATH",
    "fi",
  ];
  const install = [
    ...preamble,
    "# Idiom and its browser, pinned; set IDIOM_CI_SKIP_INSTALL=1 on an image that has both.",
    UNLESS_SKIPPED,
    '  mkdir -p "$IDIOM_CI_HOME"',
    `  printf '*\\n' > "$IDIOM_CI_HOME/.gitignore"`,
    `  npm install --prefix "$IDIOM_CI_HOME" --no-package-lock --no-audit --no-fund "${PACKAGE_NAME}@$IDIOM_VERSION"`,
    '  deps=""',
    '  if [ "$(uname -s)" = Linux ] && { [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; }; then deps="--with-deps"; fi',
    '  npx --yes "playwright@$IDIOM_PLAYWRIGHT_VERSION" install $deps chromium',
    "fi",
  ];
  const setup = input.setup;
  const setupLines =
    setup === undefined
      ? ["# Install your app's dependencies here."]
      : [
          ...(setup.manager === "bun"
            ? [`npm install --global bun@${setup.version ?? "latest"}`]
            : setup.manager === "pnpm" || setup.manager === "yarn"
              ? [
                  "npm install --global corepack",
                  "corepack enable",
                  `corepack prepare ${setup.manager}@${setup.version ?? (setup.manager === "yarn" ? "1.22.22" : "latest")} --activate`,
                ]
              : []),
          setup.command,
        ];
  const { sha, branch } = BASE_INPUTS[provider];
  const summary = within(input, ".idiom/reports/summary.md");
  const project =
    input.projectPath === "." ? "" : `--project ${arg(input.projectPath)} `;
  const gate = [
    ...preamble,
    "# Compare with the change's merge base.",
    'if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then git fetch --quiet --unshallow || true; fi',
    'base=""',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, run by sh.
    'if [ -n "${IDIOM_BASE:-}" ]; then',
    '  if ! git cat-file -e "$IDIOM_BASE^{commit}" 2>/dev/null; then echo "idiom-ci: IDIOM_BASE ($IDIOM_BASE) is not a commit in this clone. Fetch it, set IDIOM_BASE to a commit that is in the clone, or unset it to compare with the merge base of the default branch." >&2; exit 2; fi',
    '  base="$IDIOM_BASE"',
    "fi",
    ...(sha === undefined
      ? []
      : [
          `if [ -z "$base" ] && [ -n "\${${sha}:-}" ] && git cat-file -e "$${sha}^{commit}" 2>/dev/null; then base="$${sha}"; fi`,
        ]),
    'if [ -z "$base" ]; then',
    `  base_branch="\${${branch}:-${input.defaultBranch}}"`,
    '  if git remote get-url origin >/dev/null 2>&1; then git fetch --quiet origin "+refs/heads/$base_branch:refs/remotes/origin/$base_branch" || true; fi',
    '  base="$(git merge-base HEAD "origin/$base_branch" 2>/dev/null || git merge-base HEAD "$base_branch" 2>/dev/null || true)"',
    '  if [ -z "$base" ]; then echo "idiom-ci: no merge base with $base_branch; set IDIOM_BASE to the commit to compare with" >&2; exit 2; fi',
    "fi",
    "status=0",
    `idiom ${project}${GATE_COMMAND.slice("idiom ".length)} --changed "$base" --summary-md ${arg(summary)}${provider === "gitlab" ? ' --artifact-url "$CI_JOB_URL/artifacts/file"' : ""} || status=$?`,
    `if [ -f ${arg(summary)} ]; then cat ${arg(summary)}; fi`,
    'exit "$status"',
  ];
  return { install, setup: setupLines, gate };
}

const header = (provider: CiProvider, what: string) =>
  `# ${what}\n# Rerun \`idiom init --ci ${provider}\` after updating Idiom to move the version pins (${CI_GUIDE_URL}).\n`;
const block = (lines: string[]) => lines.join("\n");

/** The recipe's body, without the managed-section markers. */
export function ciRecipe(
  provider: CiProvider,
  input: CiRecipeInput,
  existing: { stages?: string[] | undefined } = {},
): string {
  const shell = ciShell(provider, input);
  const reports = within(input, ".idiom/reports");
  const cacheDirectory = within(input, ".idiom/cache/ci");
  if (provider === "gitlab") {
    const declared = existing.stages;
    const stage =
      declared === undefined || declared.includes("test")
        ? "test"
        : (declared.find((name) => !name.startsWith(".")) ?? "test");
    const job = {
      idiom: {
        stage,
        image: "node:24",
        variables: {
          GIT_DEPTH: "0",
          IDIOM_VERSION: input.idiomVersion,
          IDIOM_PLAYWRIGHT_VERSION: input.playwrightVersion,
        },
        cache: {
          key: `idiom-ci-${input.idiomVersion}-${input.playwrightVersion}`,
          paths: [`${cacheDirectory}/`],
        },
        script: [block(shell.install), block(shell.setup), block(shell.gate)],
        artifacts: {
          when: "always",
          expose_as: "Idiom design check",
          paths: [`${reports}/`],
          expire_in: "14 days",
        },
      },
    };
    return `${header(provider, "Idiom design check: gates UI changes against the merge base; the report is this job's artifact.")}${stringify(job, { lineWidth: 0 })}`;
  }
  if (provider === "circleci") {
    const key = `idiom-ci-{{ arch }}-${input.idiomVersion}-${input.playwrightVersion}`;
    const config = {
      version: 2.1,
      jobs: {
        idiom: {
          docker: [{ image: "cimg/node:lts" }],
          environment: {
            IDIOM_VERSION: input.idiomVersion,
            IDIOM_PLAYWRIGHT_VERSION: input.playwrightVersion,
            IDIOM_BASE_BRANCH: input.defaultBranch,
          },
          steps: [
            "checkout",
            { restore_cache: { keys: [key] } },
            {
              run: {
                name: "Install Idiom and its browser",
                command: block(shell.install),
              },
            },
            { save_cache: { key, paths: [cacheDirectory] } },
            {
              run: {
                name: "Install app dependencies",
                command: block(shell.setup),
              },
            },
            {
              run: {
                name: "Idiom design check",
                command: block(shell.gate),
              },
            },
            {
              store_artifacts: {
                path: reports,
                destination: "idiom-reports",
              },
            },
          ],
        },
      },
      workflows: { idiom: { jobs: ["idiom"] } },
    };
    return `${header(provider, "Idiom design check: gates UI changes against the merge base with IDIOM_BASE_BRANCH; the report is stored as artifacts.")}${stringify(config, { lineWidth: 0 })}`;
  }
  const pins = [
    `IDIOM_VERSION="\${IDIOM_VERSION:-${input.idiomVersion}}"`,
    `IDIOM_PLAYWRIGHT_VERSION="\${IDIOM_PLAYWRIGHT_VERSION:-${input.playwrightVersion}}"`,
    "export IDIOM_VERSION IDIOM_PLAYWRIGHT_VERSION",
  ];
  if (provider === "bitbucket") {
    const config = {
      image: "node:24",
      definitions: { caches: { idiom: cacheDirectory } },
      pipelines: {
        "pull-requests": {
          "**": [
            {
              step: {
                name: "Idiom design check",
                clone: { depth: "full" },
                caches: ["idiom"],
                script: [
                  block(pins),
                  block(shell.install),
                  block(shell.setup),
                  block(shell.gate),
                ],
                artifacts: [`${reports}/**`],
              },
            },
          ],
        },
      },
    };
    return `${header(provider, "Idiom design check: gates each pull request against its destination branch; the report is kept as the step's artifacts.")}${stringify(config, { lineWidth: 0 })}`;
  }
  return [
    "# Idiom design check for any CI: installs Idiom and its browser, gates the",
    "# change against its merge base, and prints a Markdown summary.",
    "#   IDIOM_BASE              the commit to compare with (default: merge base with IDIOM_BASE_BRANCH)",
    `#   IDIOM_BASE_BRANCH       the branch to compare with (default: ${input.defaultBranch})`,
    "#   IDIOM_CI_SKIP_INSTALL   set when Idiom and its browser are already installed",
    "# Exit codes: 0 pass, 1 blocking findings, 2 operational error, 3 unjudged, 4 decision needed.",
    `# Upload ${reports}/ as your CI's artifact; the summary is ${reports}/summary.md.`,
    `# Rerun \`idiom init --ci generic\` after updating Idiom to move the version pins (${CI_GUIDE_URL}).`,
    "set -eu",
    ...pins,
    ...shell.install,
    ...shell.setup,
    ...shell.gate,
    "",
  ].join("\n");
}

const sectionName = (provider: CiProvider) => `ci-${provider}`;

/**
 * Why Idiom will not edit a GitLab file, in plain words (never parser text),
 * and where: an offset into the text that was parsed.
 */
class GitlabRefusal extends Error {
  constructor(
    reason: string,
    readonly offset?: number,
  ) {
    super(reason);
  }
}

const INVALID_YAML = "is not valid YAML";

type GitlabPipeline = {
  /** How many YAML documents the file has (0 for an empty file). */
  documents: number;
  stages: string[] | undefined;
  hasIdiomJob: boolean;
  /** Where the pipeline document starts (its `---` line, if any). */
  start: number;
  /** Where a new section goes: end of file, or before the pipeline's `...`. */
  insertAt: number;
};

/**
 * The document holding the jobs: the only one, or the one after a `spec:`
 * header (GitLab's documented two-document form). Anything else is refused.
 */
function gitlabPipeline(source: string): GitlabPipeline {
  const documents: Document.Parsed[] = [
    ...parseAllDocuments(source, { uniqueKeys: true }),
  ];
  for (const document of documents) {
    const [error] = document.errors;
    if (error === undefined) continue;
    throw new GitlabRefusal(INVALID_YAML, error.pos?.[0]);
  }
  for (const document of documents) {
    // An alias with no anchor before it parses cleanly; toJS() would throw.
    let unresolved: number | undefined;
    visit(document, {
      Alias(_, node) {
        if (node.resolve(document) !== undefined) return;
        unresolved = node.range?.[0] ?? 0;
        return visit.BREAK;
      },
    });
    if (unresolved !== undefined)
      throw new GitlabRefusal(INVALID_YAML, unresolved);
  }
  const [first] = documents;
  if (first === undefined)
    return {
      documents: 0,
      stages: undefined,
      hasIdiomJob: false,
      start: 0,
      insertAt: source.length,
    };
  let pipeline = first;
  if (documents.length === 2) {
    if (!isMap(first.contents) || !first.contents.has("spec"))
      throw new GitlabRefusal(
        "has more than one YAML document and the first is not a `spec:` header",
      );
    pipeline = documents[1] as Document.Parsed;
  } else if (documents.length > 2)
    throw new GitlabRefusal(
      `has ${documents.length} YAML documents; Idiom edits a pipeline with at most a \`spec:\` header before it`,
    );
  const contents = pipeline.contents;
  if (
    isScalar(contents) &&
    contents.value === null &&
    contents.range !== undefined &&
    contents.range !== null &&
    contents.range[1] > contents.range[0]
  )
    throw new GitlabRefusal(
      "has only a null document (`~` or `null`) where the jobs go; delete it and rerun",
      contents.range[0],
    );
  const empty =
    contents === null || (isScalar(contents) && contents.value === null);
  if (!empty && !isMap(contents))
    throw new GitlabRefusal("does not have a mapping of jobs at the top level");
  const [start, valueEnd, end] = pipeline.range;
  let insertAt = source.length;
  if (pipeline.directives.docEnd) {
    const terminator = /^\.\.\.(?=\s|$)/m.exec(source.slice(valueEnd, end));
    if (terminator === null)
      throw new GitlabRefusal(
        "could not take Idiom's job without breaking the file's YAML",
      );
    insertAt = valueEnd + terminator.index;
  }
  let stages: unknown;
  try {
    stages = isMap(contents)
      ? (pipeline.toJS() as { stages?: unknown }).stages
      : undefined;
  } catch {
    throw new GitlabRefusal(INVALID_YAML);
  }
  return {
    documents: documents.length,
    stages: Array.isArray(stages)
      ? stages.filter((stage): stage is string => typeof stage === "string")
      : undefined,
    hasIdiomJob: isMap(contents) && contents.has("idiom"),
    start,
    insertAt,
  };
}

/**
 * GitLab merges into the user's pipeline: the job is a marked section at the
 * end of the pipeline document, every other byte is kept, and any file it
 * cannot edit safely is a {@link CiRecipeManual} that says why.
 */
function gitlabWriter(source: string, input: CiRecipeInput): Writer {
  const path = CI_TARGETS.gitlab.path;
  const name = sectionName("gitlab");
  const refuse = (reason: string, stages?: string[]) =>
    new CiRecipeManual(path, ciRecipe("gitlab", input, { stages }), reason);
  let span: ReturnType<typeof sectionSpan>;
  try {
    span = sectionSpan(source, markers(name));
  } catch {
    throw refuse(
      `has damaged Idiom marker lines (# idiom:wiring:${name}:begin / :end)`,
    );
  }
  const rest = span
    ? source.slice(0, span.start) + source.slice(span.end)
    : source;
  let pipeline: GitlabPipeline;
  try {
    pipeline = gitlabPipeline(rest);
  } catch (error) {
    if (!(error instanceof GitlabRefusal)) throw error;
    if (error.offset === undefined) throw refuse(error.message);
    // The offset is into `rest`; map it past Idiom's section to the file on disk.
    const at =
      span && error.offset >= span.start
        ? error.offset + (span.end - span.start)
        : error.offset;
    const line = ` (line ${source.slice(0, at).split("\n").length})`;
    const clause = error.message.indexOf(";");
    throw refuse(
      clause < 0
        ? error.message + line
        : error.message.slice(0, clause) + line + error.message.slice(clause),
    );
  }
  const { stages } = pipeline;
  if (pipeline.hasIdiomJob)
    throw refuse(
      "already has a job named `idiom` that Idiom did not write; rename or remove that job",
      stages,
    );
  const body = ciRecipe("gitlab", input, { stages });
  let candidate: string;
  if (span) {
    if (pipeline.documents === 2 && span.start <= pipeline.start)
      throw refuse("has Idiom's section inside the `spec:` header", stages);
    candidate = replaceSection(source, name, body);
  } else if (pipeline.insertAt === source.length)
    candidate = replaceSection(source, name, body);
  else {
    const newline = newlineOf(source);
    const before = source.slice(0, pipeline.insertAt);
    candidate =
      before +
      (before.length && !before.endsWith("\n") ? newline : "") +
      markedBlock(name, body, newline) +
      newline +
      source.slice(pipeline.insertAt);
  }
  let written: GitlabPipeline | undefined;
  try {
    written = gitlabPipeline(candidate);
  } catch {
    written = undefined;
  }
  if (
    written === undefined ||
    written.documents !== Math.max(1, pipeline.documents) ||
    !written.hasIdiomJob
  )
    throw refuse(
      "could not take Idiom's job without breaking the file's YAML",
      stages,
    );
  return { candidate };
}

const PIN =
  /\bIDIOM_VERSION(?::\s*|=)["']?(?:\$\{IDIOM_VERSION:-)?v?(\d+\.\d+\.\d+[^"'}\s]*)/g;

/** Every Idiom version a CI file pins (`IDIOM_VERSION: x` or `IDIOM_VERSION="${IDIOM_VERSION:-x}"`), in order. */
export function ciRecipePins(text: string): { pin: string; index: number }[] {
  return [...text.matchAll(PIN)].flatMap((match) =>
    match[1] === undefined ? [] : [{ pin: match[1], index: match.index }],
  );
}

/** The first Idiom version a CI recipe pins. */
export function ciRecipePin(
  text: string,
): { pin: string; index: number } | undefined {
  return ciRecipePins(text)[0];
}

/** The file content after writing this provider's recipe into `source`. */
export function ciWriter(
  provider: CiProvider,
  source: string,
  input: CiRecipeInput,
): Writer {
  const path = CI_TARGETS[provider].path;
  const name = sectionName(provider);
  if (provider === "gitlab") return gitlabWriter(source, input);
  const body = ciRecipe(provider, input);
  if (provider === "generic") {
    if (!source.length)
      return { candidate: `#!/bin/sh\n${markedBlock(name, body)}\n` };
    if (!sectionSpan(source, markers(name)))
      throw new CiRecipeManual(path, body);
    return { candidate: replaceSection(source, name, body) };
  }
  try {
    return {
      candidate: replaceSection(source, name, body, { reserved: true }),
    };
  } catch (error) {
    if (/^Unmarked reserved destination/.test((error as Error).message))
      throw new CiRecipeManual(path, body);
    throw error;
  }
}
