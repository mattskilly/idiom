import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { parse, parseAllDocuments } from "yaml";
import { playwrightVersion } from "../src/capture/browser-install.js";
import { ciRecipeProjects } from "../src/ci/gate-commands.js";
import {
  CI_PROVIDERS,
  type CiRecipeInput,
  CiRecipeManual,
  ciRecipePin,
  ciRecipePins,
  ciShell,
  ciWriter,
} from "../src/ci/recipes.js";
import { IDIOM_VERSION } from "../src/version.js";
import { markedBlock } from "../src/wiring/sections.js";

const input: CiRecipeInput = {
  idiomVersion: IDIOM_VERSION,
  playwrightVersion: playwrightVersion(),
  defaultBranch: "main",
  setup: { manager: "npm", command: "npm ci" },
  projectPath: ".",
};
const GATE =
  'idiom check --gate --fail-on major --deferred warn --changed "$base"';

type GitlabJob = {
  stage: string;
  variables: Record<string, string>;
  cache: { key: string; paths: string[] };
  script: string[];
  artifacts: { when: string; expose_as: string; paths: string[] };
};
const parseStrict = (text: string) => parse(text, { uniqueKeys: true });
const gitlabJob = (text: string) =>
  (parseStrict(text) as { idiom: GitlabJob }).idiom;

function syntaxOk(script: string) {
  const directory = mkdtempSync(join(tmpdir(), "idiom-ci-sh-"));
  try {
    writeFileSync(join(directory, "script.sh"), script);
    execFileSync("sh", ["-n", join(directory, "script.sh")]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("gitlab", () => {
  test("a new file is one job with the pins, full history, cache and the reports artifact", () => {
    const text = ciWriter("gitlab", "", input).candidate;
    const job = gitlabJob(text);
    expect(job.stage).toBe("test");
    expect(job.variables).toEqual({
      GIT_DEPTH: "0",
      IDIOM_VERSION,
      IDIOM_PLAYWRIGHT_VERSION: playwrightVersion(),
    });
    expect(job.cache.paths).toEqual([".idiom/cache/ci/"]);
    expect(job.artifacts).toMatchObject({
      when: "always",
      expose_as: "Idiom design check",
      paths: [".idiom/reports/"],
    });
    const script = job.script.join("\n");
    expect(script).toContain(GATE);
    expect(script).toContain("CI_MERGE_REQUEST_DIFF_BASE_SHA");
    expect(script).toContain("CI_DEFAULT_BRANCH");
    expect(script).toContain('--artifact-url "$CI_JOB_URL/artifacts/file"');
    syntaxOk(script);
  });

  test("merges into an existing file without changing a byte of it", () => {
    const existing = [
      "stages: [build, test, deploy]",
      ".node: &node",
      "  image: node:22",
      "build:",
      "  <<: *node",
      "  stage: build",
      "  script: [npm run build] # build it",
      "deploy:",
      "  stage: deploy",
      "  script: [./deploy.sh]",
      "",
    ].join("\n");
    const first = ciWriter("gitlab", existing, input).candidate;
    expect(first.startsWith(existing)).toBe(true);
    const before = parse(existing, { merge: true });
    const after = parse(first, { merge: true });
    for (const key of Object.keys(before))
      expect(after[key]).toEqual(before[key]);
    expect(Object.keys(after)).toEqual([...Object.keys(before), "idiom"]);
    // Idempotent, and a new pin changes only text inside the markers.
    expect(ciWriter("gitlab", first, input).candidate).toBe(first);
    const moved = ciWriter("gitlab", first, {
      ...input,
      idiomVersion: "99.0.0",
    }).candidate;
    expect(moved.startsWith(existing)).toBe(true);
    expect(moved).toContain("99.0.0");
    // CRLF input keeps CRLF.
    const crlf = ciWriter(
      "gitlab",
      existing.replaceAll("\n", "\r\n"),
      input,
    ).candidate;
    expect(crlf.replaceAll("\r\n", "")).not.toContain("\n");
  });

  test("stages without test select the first declared stage", () => {
    const text = ciWriter(
      "gitlab",
      "stages: [.pre, verify, ship]\n",
      input,
    ).candidate;
    expect(gitlabJob(text).stage).toBe("verify");
  });

  const header = "spec:\n  inputs:\n    target:\n      default: web\n---\n";
  const jobs = "stages: [verify, ship]\nbuild:\n  script: [make]\n";
  const documents = (text: string) =>
    parseAllDocuments(text, { uniqueKeys: true }) as unknown as Array<{
      errors: unknown[];
      toJS(): Record<string, unknown>;
    }>;

  test("a spec: header is kept and the job joins the pipeline document", () => {
    const source = header + jobs;
    const first = ciWriter("gitlab", source, input).candidate;
    expect(first.startsWith(source)).toBe(true);
    const [head, pipeline, ...more] = documents(first);
    expect(more).toEqual([]);
    expect(head?.toJS()).toEqual(documents(source)[0]?.toJS());
    expect(Object.keys(pipeline?.toJS() ?? {})).toEqual([
      "stages",
      "build",
      "idiom",
    ]);
    expect(gitlabJob(first.slice(header.length)).stage).toBe("verify");
    expect(ciWriter("gitlab", first, input).candidate).toBe(first);
    const moved = ciWriter("gitlab", first, {
      ...input,
      idiomVersion: "99.0.0",
    }).candidate;
    expect(moved.startsWith(source)).toBe(true);
    expect(moved).toContain("99.0.0");
  });

  test("a trailing ... terminator stays last, after the job", () => {
    for (const source of [
      `${jobs}...\n`,
      `${jobs}# end of jobs\n...\n`,
      `${header}${jobs}...\n`,
      `${jobs}...\n`.replaceAll("\n", "\r\n"),
    ]) {
      const newline = source.includes("\r\n") ? "\r\n" : "\n";
      const kept = source.slice(0, source.lastIndexOf(`...${newline}`));
      const text = ciWriter("gitlab", source, input).candidate;
      expect(text.startsWith(kept), source).toBe(true);
      expect(text.endsWith(`${newline}...${newline}`), source).toBe(true);
      const parsed = documents(text);
      expect(parsed.at(-1)?.toJS(), source).toHaveProperty("idiom");
      expect(ciWriter("gitlab", text, input).candidate, source).toBe(text);
    }
  });

  test("a file Idiom cannot edit safely is refused in plain words, with the job", () => {
    for (const [source, reason] of [
      ["a: 1\n---\nb: 1\n---\nc: 1\n", /has 3 YAML documents/],
      ["a: 1\n---\nb: 1\n", /first is not a `spec:` header/],
      ["a: [\n", /is not valid YAML \(line \d+\)/],
      ["a: 1\na: 2\n", /is not valid YAML/],
      ["idiom:\n  script: [echo]\n", /already has a job named `idiom`/],
      ["- build\n", /does not have a mapping of jobs/],
      ["build:\n  script: *missing\n", /is not valid YAML \(line 2\)/],
      ["a: *later\nb: &later 1\n", /is not valid YAML \(line 1\)/],
      ["spec:\n  x: &h 1\n---\na: *h\n", /is not valid YAML \(line 4\)/],
      ["~\n", /null document \(`~` or `null`\) where the jobs go \(line 1\);/],
      ["null\n", /null document .*\(line 1\)/],
      ["spec:\n  inputs: {}\n---\n~\n", /null document .*\(line 4\)/],
      [
        `${markedBlock("ci-gitlab", "x: 1")}\nspec:\n  inputs: {}\n---\nbuild:\n  script: [make]\n`,
        /has Idiom's section inside the `spec:` header/,
      ],
    ] as const) {
      try {
        ciWriter("gitlab", source, input);
        expect.unreachable(source);
      } catch (error) {
        expect(error, source).toBeInstanceOf(CiRecipeManual);
        const refusal = error as CiRecipeManual;
        expect(refusal.message, source).toMatch(reason);
        expect(refusal.message).toMatch(/^\.gitlab-ci\.yml /);
        expect(refusal.message).not.toMatch(
          /multiple documents|Map keys must be unique|Flow sequence|parseAllDocuments|Unresolved alias|anchor must be set/,
        );
        expect(refusal.body).toContain("idiom check --gate");
        expect(gitlabJob(refusal.body).stage).toBe("test");
      }
    }
  });

  test("an empty pipeline document still takes the job", () => {
    for (const source of ["---\n", "# only a comment\n"])
      expect(gitlabJob(ciWriter("gitlab", source, input).candidate).stage).toBe(
        "test",
      );
  });

  test("an error after Idiom's section names its line in the file on disk", () => {
    const merged = ciWriter(
      "gitlab",
      "build:\n  script: [make]\n",
      input,
    ).candidate;
    const lineOf = (text: string, needle: string) =>
      text.slice(0, text.indexOf(needle)).split("\n").length;
    // An unclosed flow sequence is blamed on the line after it (end of file).
    for (const [text, needle, after] of [
      [`${merged}broken: [\n`, "broken", 1],
      [`${merged}after: *missing\n`, "*missing", 0],
      [`before: *missing\n${merged}`, "*missing", 0],
    ] as const)
      expect(() => ciWriter("gitlab", text, input), text).toThrow(
        `is not valid YAML (line ${lineOf(text, needle) + after})`,
      );
  });
});

test("ciRecipeProjects names the project each idiom check command runs", () => {
  for (const provider of CI_PROVIDERS) {
    expect(
      ciRecipeProjects(ciWriter(provider, "", input).candidate),
      provider,
    ).toEqual(["."]);
    expect(
      ciRecipeProjects(
        ciWriter(provider, "", { ...input, projectPath: "apps/web" }).candidate,
      ),
      provider,
    ).toEqual(["apps/web"]);
  }
  expect(
    ciRecipeProjects(
      [
        "  - idiom --project=./apps/web/ check --gate",
        `  - idiom check --project "apps/admin" --gate`,
        "  - idiom --project 'apps/web' check",
        "# idiom check --gate in a comment",
        "  - idiom init --ci gitlab",
        "  - echo done; idiom check --gate | tee out",
      ].join("\n"),
    ),
  ).toEqual(["apps/web", "apps/admin", "."]);
  expect(ciRecipeProjects("build:\n  script: [make]\n")).toEqual([]);
  const reads = (text: string) => ciRecipeProjects(text);
  for (const prose of [
    "  - name: run idiom design check",
    "    name: idiom check --gate",
    '  - echo "then idiom check --gate"',
    "  - idiom design check",
  ])
    expect(reads(prose), prose).toEqual([]);
  expect(
    reads("  - idiom \\\n    --project apps/web \\\n    check --gate"),
  ).toEqual(["apps/web"]);
  for (const [text, project] of [
    ["npx @mattskilly/idiom@1.2.3 --project apps/web check", "apps/web"],
    ["npx --yes -p @mattskilly/idiom@1.2.3 idiom check", "."],
    ["./node_modules/.bin/idiom check --gate", "."],
    [
      '"$IDIOM_CI_HOME/node_modules/.bin/idiom" --project apps/web check',
      "apps/web",
    ],
    ["FOO=1 idiom check", "."],
    ["if ! idiom check --gate; then", "."],
    ["steps: [{run: idiom --project apps/admin check --gate}]", "apps/admin"],
    ['  - "idiom check --gate"', "."],
    ["idiom --project 'apps/it'\\''s' check", "apps/it's"],
    ['  script: ["idiom check --gate"]', "."],
    ['  script: ["npm ci", "idiom check --gate"]', "."],
    [
      "  script: ['idiom --project apps/web check --gate', 'echo hi']",
      "apps/web",
    ],
    ['  - "idiom check --gate" # gate', "."],
    ["  - 'idiom check --gate'  # gate", "."],
    ["{name: x, run: idiom check}", "."],
    ["steps: [{name: x, run: idiom --project apps/web check}]", "apps/web"],
    ["  - run: {name: Idiom, command: idiom check --gate}", "."],
    ["yarn run idiom check", "."],
    ["pnpm --filter web exec idiom --project apps/web check", "apps/web"],
    ["timeout 600 idiom check --gate", "."],
    ["xvfb-run -a idiom check --gate", "."],
  ] as const)
    expect(reads(text), text).toEqual([project]);
  for (const prose of [
    "{name: idiom check --gate, run: make}",
    '  script: ["echo idiom check"]',
    "yarn install",
  ])
    expect(reads(prose), prose).toEqual([]);
});

const ODD_PATHS = ["apps/my web", "apps/a&b", `apps/it's "x"`];

test("doctor reads back the project of every recipe init writes, odd paths included", () => {
  for (const provider of CI_PROVIDERS)
    for (const projectPath of [...ODD_PATHS, "-x"])
      expect(
        ciRecipeProjects(
          ciWriter(provider, "", { ...input, projectPath }).candidate,
        ),
        `${provider} ${projectPath}`,
      ).toEqual([projectPath]);
});

test("ciRecipePins finds every pin with its offset", () => {
  const text =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion in a recipe.
    'a:\n  IDIOM_VERSION: 0.0.1\nIDIOM_VERSION="${IDIOM_VERSION:-1.2.3}"\n';
  expect(ciRecipePins(text)).toEqual([
    { pin: "0.0.1", index: text.indexOf("IDIOM_VERSION: 0") },
    { pin: "1.2.3", index: text.indexOf("IDIOM_VERSION=") },
  ]);
});

describe("base", () => {
  let repository: string;
  let marker: string;
  let first: string;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  beforeAll(() => {
    repository = mkdtempSync(join(tmpdir(), "idiom-ci-base-"));
    const bin = join(repository, ".stub");
    mkdirSync(bin);
    marker = join(bin, "called");
    writeFileSync(
      join(bin, "idiom"),
      [
        "#!/bin/sh",
        `printf '%s\\n' "$*" >> "${marker}"`,
        `: > "${bin}/args"`,
        `for a in "$@"; do printf '%s\\n' "$a" >> "${bin}/args"; done`,
        `printf '%s' "$IDIOM_CI_HOME" > "${bin}/home"`,
        'prev=""',
        'for a in "$@"; do if [ "$prev" = --summary-md ]; then mkdir -p "$(dirname "$a")"; echo summary-from-stub > "$a"; fi; prev="$a"; done',
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "idiom"), 0o755);
    git("init", "--quiet", "--initial-branch", "main");
    for (const name of ["one", "two"]) {
      writeFileSync(join(repository, name), name);
      git("add", name);
      git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "--quiet",
        "-m",
        name,
      );
    }
    first = git("rev-list", "--max-parents=0", "HEAD");
  });
  afterAll(() => rmSync(repository, { recursive: true, force: true }));

  const run = (script: string, env: Record<string, string>) => {
    rmSync(marker, { force: true });
    const {
      IDIOM_BASE: _,
      CI_MERGE_REQUEST_DIFF_BASE_SHA: __,
      ...rest
    } = process.env;
    const result = spawnSync("sh", ["-c", script], {
      cwd: repository,
      encoding: "utf8",
      env: {
        ...rest,
        PATH: `${join(repository, ".stub")}:${process.env.PATH}`,
        IDIOM_CI_SKIP_INSTALL: "1",
        ...env,
      },
    });
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      called: existsSync(marker) ? readFileSync(marker, "utf8") : undefined,
    };
  };
  const missing = "0123456789abcdef0123456789abcdef01234567";

  test("an IDIOM_BASE that is not in the clone stops the generic script before the check", () => {
    const { setup: _, ...plain } = input;
    const script = ciWriter("generic", "", plain).candidate;
    const bad = run(script, { IDIOM_BASE: missing });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain(`IDIOM_BASE (${missing})`);
    expect(bad.called).toBeUndefined();
    const good = run(script, { IDIOM_BASE: first });
    expect(good.status, good.stderr).toBe(0);
    expect(good.called).toContain(`--changed ${first}`);
    const merged = run(script, {});
    expect(merged.status, merged.stderr).toBe(0);
    expect(merged.called).toContain(`--changed ${git("rev-parse", "HEAD")}`);
  });

  test("every provider carries the guard; GitLab's own base variable still falls back quietly", () => {
    for (const provider of CI_PROVIDERS) {
      const gate = ciShell(provider, input).gate.join("\n");
      const bad = run(gate, {
        IDIOM_BASE: missing,
        CI_MERGE_REQUEST_DIFF_BASE_SHA: first,
      });
      expect(bad.status, provider).toBe(2);
      expect(bad.called, provider).toBeUndefined();
    }
    const gitlab = ciShell("gitlab", input).gate.join("\n");
    const fallback = run(gitlab, { CI_MERGE_REQUEST_DIFF_BASE_SHA: missing });
    expect(fallback.status, fallback.stderr).toBe(0);
    expect(fallback.called).toContain(`--changed ${git("rev-parse", "HEAD")}`);
  });

  test("every provider's recipe runs the gate with an odd project path exactly", () => {
    const { setup: _, ...plain } = input;
    const shellOf = (provider: (typeof CI_PROVIDERS)[number], text: string) => {
      if (provider === "generic") return text;
      const config = parse(text);
      if (provider === "gitlab") return config.idiom.script.join("\n");
      if (provider === "bitbucket")
        return config.pipelines["pull-requests"]["**"][0].step.script.join(
          "\n",
        );
      return config.jobs.idiom.steps
        .flatMap((step: { run?: { command: string } }) =>
          step.run ? [step.run.command] : [],
        )
        .join("\n");
    };
    const bin = join(repository, ".stub");
    for (const provider of CI_PROVIDERS)
      for (const projectPath of ODD_PATHS) {
        const label = `${provider} ${projectPath}`;
        const text = ciWriter(provider, "", {
          ...plain,
          projectPath,
        }).candidate;
        const result = run(shellOf(provider, text), { IDIOM_BASE: first });
        expect(result.status, `${label}: ${result.stderr}`).toBe(0);
        const args = readFileSync(join(bin, "args"), "utf8").split("\n");
        expect(args[args.indexOf("--project") + 1], label).toBe(projectPath);
        expect(args[args.indexOf("--summary-md") + 1], label).toBe(
          `${projectPath}/.idiom/reports/summary.md`,
        );
        expect(result.stdout, label).toContain("summary-from-stub");
        expect(readFileSync(join(bin, "home"), "utf8"), label).toMatch(
          new RegExp(
            `/${projectPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\.idiom/cache/ci$`,
          ),
        );
      }
  });
});

test("ciRecipePin reads each recipe's Idiom pin, not the Playwright one", () => {
  for (const provider of CI_PROVIDERS) {
    const text = ciWriter(provider, "", {
      ...input,
      idiomVersion: "1.2.3",
    }).candidate;
    expect(ciRecipePin(text)?.pin, provider).toBe("1.2.3");
  }
  expect(ciRecipePin("IDIOM_PLAYWRIGHT_VERSION: 1.50.0\n")).toBeUndefined();
});

test("circleci: one job, steps in order, workflow lists it; an unmarked file is pasted by hand", () => {
  const config = parseStrict(ciWriter("circleci", "", input).candidate);
  expect(config.version).toBe(2.1);
  const steps = config.jobs.idiom.steps as Array<string | object>;
  expect(
    steps.map((step) =>
      typeof step === "string" ? step : Object.keys(step)[0],
    ),
  ).toEqual([
    "checkout",
    "restore_cache",
    "run",
    "save_cache",
    "run",
    "run",
    "store_artifacts",
  ]);
  expect(steps[6]).toEqual({
    store_artifacts: { path: ".idiom/reports", destination: "idiom-reports" },
  });
  expect(config.jobs.idiom.environment.IDIOM_BASE_BRANCH).toBe("main");
  expect((steps[5] as { run: { command: string } }).run.command).toContain(
    GATE,
  );
  expect(config.workflows.idiom.jobs).toEqual(["idiom"]);
  try {
    ciWriter("circleci", "version: 2.1\n", input);
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(CiRecipeManual);
    expect((error as CiRecipeManual).body).toContain("store_artifacts");
  }
});

test("bitbucket: a full-clone pull-request step with cache and artifacts", () => {
  const config = parseStrict(ciWriter("bitbucket", "", input).candidate);
  const step = config.pipelines["pull-requests"]["**"][0].step;
  expect(step.clone.depth).toBe("full");
  expect(step.caches).toEqual(["idiom"]);
  expect(config.definitions.caches.idiom).toBe(".idiom/cache/ci");
  expect(step.artifacts).toEqual([".idiom/reports/**"]);
  const script = step.script.join("\n");
  expect(script).toContain("BITBUCKET_PR_DESTINATION_BRANCH");
  expect(script).toContain(GATE);
  syntaxOk(script);
  expect(() => ciWriter("bitbucket", "image: x\n", input)).toThrow(
    CiRecipeManual,
  );
});

test("generic: a shebang script that passes sh -n; an unmarked file is refused", () => {
  const text = ciWriter("generic", "", input).candidate;
  expect(text.startsWith("#!/bin/sh\n")).toBe(true);
  expect(text).toContain(GATE);
  syntaxOk(text);
  const updated = ciWriter("generic", text, {
    ...input,
    idiomVersion: "99.0.0",
  }).candidate;
  expect(updated.startsWith("#!/bin/sh\n")).toBe(true);
  expect(updated).toContain('IDIOM_VERSION="${IDIOM_VERSION:-99.0.0}"');
  expect(() => ciWriter("generic", "#!/bin/sh\necho hi\n", input)).toThrow(
    CiRecipeManual,
  );
});

test("a nested project and each dependency setup reach every provider", () => {
  const nested = { ...input, projectPath: "apps/web" };
  for (const provider of [
    "gitlab",
    "circleci",
    "bitbucket",
    "generic",
  ] as const) {
    const text = ciWriter(provider, "", nested).candidate;
    expect(text).toContain("idiom --project apps/web check --gate");
    expect(text).toContain("apps/web/.idiom/reports");
    expect(text).toContain("apps/web/.idiom/cache/ci");
  }
  const generic = (setup: CiRecipeInput["setup"]) => {
    const { setup: _, ...rest } = input;
    return ciWriter("generic", "", setup ? { ...rest, setup } : rest).candidate;
  };
  expect(
    generic({ manager: "bun", version: "1.2.3", command: "bun install" }),
  ).toContain("npm install --global bun@1.2.3\nbun install\n");
  expect(
    generic({ manager: "pnpm", command: "pnpm install --frozen-lockfile" }),
  ).toContain(
    "corepack enable\ncorepack prepare pnpm@latest --activate\npnpm install --frozen-lockfile\n",
  );
  expect(generic({ manager: "npm", command: "npm ci" })).toMatch(
    /fi\nnpm ci\n/,
  );
  expect(generic(undefined)).toContain(
    "fi\n# Install your app's dependencies here.\n",
  );
});
