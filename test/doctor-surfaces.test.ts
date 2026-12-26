import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  gateCommand,
  planAutobuildWiring,
  planFixStep,
} from "../src/autobuild/wiring.js";
import {
  CI_PROVIDERS,
  CI_TARGETS,
  type CiProvider,
  ciWriter,
} from "../src/ci/recipes.js";
import {
  inspectSurfaces,
  NOT_INITIALIZED_NOTICE,
  renderSurfaces,
  type SurfaceDependencies,
  type SurfaceEntry,
  type SurfaceId,
  type SurfacesReport,
} from "../src/doctor/surfaces.js";
import { readAutobuildTemplate } from "../src/templates.js";
import { codexMcpAddCommand, updateCommand } from "../src/update/notice.js";
import { IDIOM_VERSION } from "../src/version.js";
import {
  AUTOBUILD_2_SKILLS,
  AUTOBUILD_SKILLS,
  autobuildRoleSkillWriter,
  autobuildSkillWriter,
} from "../src/wiring/autobuild-skills.js";
import { claudeHookWriter } from "../src/wiring/claude-hook.js";
import { githubWriter } from "../src/wiring/github.js";
import { huskyWriter, lefthookWriter } from "../src/wiring/hooks.js";
import { cursorWriter, instructionWriter } from "../src/wiring/instructions.js";
import { markedBlock, markers, sectionSpan } from "../src/wiring/sections.js";
import { AUTOBUILD_2_CONFIG } from "./support/autobuild-2-config.js";

// Every test uses a temporary repository and a fake home, so nothing reads
// the developer's real ~/.claude or ~/.codex.

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporary(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

type Fixture = {
  root: string;
  home: string;
  write(path: string, content: string): Promise<void>;
  inspect(): Promise<SurfacesReport>;
  entry(id: SurfaceId): Promise<SurfaceEntry>;
};

async function fixture(
  options: {
    initialized?: boolean;
    project?: object;
    environment?: NodeJS.ProcessEnv;
    executables?: string[];
    /** The installed Autobuild version; unknown when absent. */
    autobuild?: string;
  } = {},
): Promise<Fixture> {
  const root = await temporary("idiom-surfaces-");
  const home = await temporary("idiom-surfaces-home-");
  await mkdir(join(root, ".git"));
  const write = async (path: string, content: string) => {
    const target = join(
      path.startsWith("~/") ? home : root,
      path.replace(/^~\//, ""),
    );
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  };
  if (options.initialized !== false)
    await write(".idiom/project.json", JSON.stringify(options.project ?? {}));
  const dependencies: SurfaceDependencies = {
    home,
    environment: { PATH: "/bin", ...options.environment },
    platform: "linux",
    executable: async (path) =>
      (options.executables ?? []).some((name) => path === `/bin/${name}`),
    autobuildVersion: async () =>
      options.autobuild === undefined
        ? undefined
        : { version: options.autobuild, source: "node_modules" },
  };
  const inspect = () => inspectSurfaces({ cwd: root, dependencies });
  return {
    root,
    home,
    write,
    inspect,
    entry: async (id) => {
      const found = (await inspect()).entries.find((entry) => entry.id === id);
      if (found === undefined) throw new Error(`no ${id}`);
      return found;
    },
  };
}

const BASE_TOML = `[commands]
test = "bun test"

[verify]
steps = ["test"]

[verify.test]
kind = "check"
command = "test"
`;
const WIRE = "idiom init --wire";

test("a malformed owned merge-rule marker does not hide other doctor surfaces", async () => {
  const f = await fixture({ autobuild: "1.11.1" });
  await f.write(
    "autobuild.toml",
    `${BASE_TOML}\n# idiom:wiring:autobuild-landing:begin\n[[landing]]\nlabel = "design-review"\nmode = "consent"\n`,
  );
  const report = await f.inspect();
  expect(
    report.entries.find((entry) => entry.id === "autobuild-landing"),
  ).toMatchObject({
    status: "stale",
    detail: expect.stringContaining("Malformed or duplicate markers"),
  });
  expect(report.entries.some((entry) => entry.id === "agents")).toBe(true);
});

const installSkill = (
  f: { write: (path: string, content: string) => Promise<unknown> },
  skill: string,
) => f.write(`.agents/skills/${skill}/SKILL.md`, `---\nname: ${skill}\n---\n`);

// ── Autobuild gate ───────────────────────────────────────────────────────

test("autobuild gate: not applicable without autobuild.toml", async () => {
  const f = await fixture();
  expect(await f.entry("autobuild-gate")).toMatchObject({
    status: "not-applicable",
    detail: "no autobuild.toml",
  });
  expect((await f.entry("autobuild-gate")).fix).toBeUndefined();
});

test("autobuild gate: missing, wired from the shipped template, unparseable", async () => {
  const f = await fixture();
  await f.write("autobuild.toml", BASE_TOML);
  expect(await f.entry("autobuild-gate")).toMatchObject({
    status: "missing",
    fix: `${WIRE} (accept the Autobuild gate at the prompt)`,
  });

  const plan = planAutobuildWiring(BASE_TOML, await readAutobuildTemplate());
  await f.write("autobuild.toml", plan.candidate);
  expect(await f.entry("autobuild-gate")).toMatchObject({
    status: "stale",
    path: "autobuild.toml",
    detail:
      "[verify.idiom-check] runs idiom-verify but .agents/skills/idiom-verify/SKILL.md is not installed, so the step fails every build",
    fix: "idiom upgrade",
  });

  await installSkill(f, "idiom-verify");
  expect(await f.entry("autobuild-gate")).toMatchObject({
    status: "wired",
    path: "autobuild.toml",
    detail: `[verify.idiom-check] runs idiom-verify on \`${gateCommand}\``,
  });

  await f.write("autobuild.toml", "[commands\n");
  const broken = await f.entry("autobuild-gate");
  expect(broken.status).toBe("stale");
  expect(broken.detail).toMatch(/^autobuild\.toml does not parse/);
  expect(await f.entry("autobuild-verifier")).toMatchObject({
    status: "not-applicable",
    detail: "autobuild.toml could not be read",
  });
});

test("autobuild gate: names the idiom-fix step and requires its skill", async () => {
  const f = await fixture();
  const gate = planAutobuildWiring(BASE_TOML, await readAutobuildTemplate());
  const fix = planFixStep(gate.candidate, await readAutobuildTemplate());
  expect(fix.kind).toBe("ready");
  await f.write("autobuild.toml", fix.candidate);
  expect(await f.entry("autobuild-gate")).toMatchObject({
    status: "stale",
    path: "autobuild.toml",
    detail:
      "[verify.idiom-check] runs idiom-fix but .agents/skills/idiom-fix/SKILL.md is not installed, so the step fails every build",
    fix: "idiom upgrade",
  });

  await f.write(
    ".agents/skills/idiom-fix/SKILL.md",
    "---\nname: idiom-fix\n---\n",
  );
  expect(await f.entry("autobuild-gate")).toMatchObject({
    status: "wired",
    detail: `[verify.idiom-check] runs idiom-fix on \`${gateCommand}\``,
  });
});

test("autobuild gate: paths on the agent step is a wired opt-in", async () => {
  const f = await fixture();
  const gate = planAutobuildWiring(BASE_TOML, await readAutobuildTemplate());
  await f.write(
    "autobuild.toml",
    gate.candidate.replace(
      'skill = "idiom-verify"',
      'skill = "idiom-verify"\npaths = ["apps/web/**", "DESIGN.md"]',
    ),
  );
  await installSkill(f, "idiom-verify");
  expect(await f.entry("autobuild-gate")).toMatchObject({
    status: "wired",
    detail: `[verify.idiom-check] runs idiom-verify on \`${gateCommand}\`; paths: apps/web/**, DESIGN.md`,
  });
});

test("autobuild gate: stale when not in steps, on the old command, or path-gated check step", async () => {
  const f = await fixture();
  const step = `
[verify.idiom-check]
kind = "check"
command = "idiom-check"
`;
  await f.write(
    "autobuild.toml",
    `${BASE_TOML.replace('test = "bun test"', `test = "bun test"\nidiom-check = "${gateCommand}"`)}${step}`,
  );
  expect(await f.entry("autobuild-gate")).toMatchObject({
    status: "stale",
    detail:
      "[verify.idiom-check] is defined but not in [verify].steps, so it never runs",
    fix: `${WIRE} (accept the Autobuild gate at the prompt)`,
  });

  const listed = BASE_TOML.replace(
    'steps = ["test"]',
    'steps = ["test", "idiom-check"]',
  );
  await f.write(
    "autobuild.toml",
    `${listed.replace('test = "bun test"', 'test = "bun test"\nidiom-check = "idiom check --gate --fail-on major"')}${step}`,
  );
  expect((await f.entry("autobuild-gate")).detail).toMatch(
    /^old template: .* busy hosts fail the build$/,
  );

  await f.write(
    "autobuild.toml",
    `${listed.replace('test = "bun test"', `test = "bun test"\nidiom-check = "${gateCommand}"`)}${step}paths = ["apps/web/**"]\n`,
  );
  expect(await f.entry("autobuild-gate")).toMatchObject({
    status: "stale",
    detail: "old template: [verify.idiom-check].paths can skip UI changes",
  });
});

test("autobuild gate: a foreign idiom-check command needs a hand edit", async () => {
  const f = await fixture();
  await f.write(
    "autobuild.toml",
    `[commands]\nidiom-check = "node scripts/gate.mjs"\n\n[verify]\nsteps = ["idiom-check"]\n\n[verify.idiom-check]\nkind = "check"\ncommand = "idiom-check"\n`,
  );
  const entry = await f.entry("autobuild-gate");
  expect(entry.status).toBe("stale");
  expect(entry.detail).toMatch(/owned by a different or incompatible command/);
  expect(entry.fix).toMatch(/^edit autobuild\.toml by hand/);
});

// ── Autobuild verifier ───────────────────────────────────────────────────

const verifierToml = (options: {
  flow?: string;
  paths?: string[];
  listed?: boolean;
  skill?: string;
}) => `[commands]
idiom-verify = "idiom verify ${options.flow ?? "home"} --spec .ab/spec.md --out .ab/idiom"

[verify]
steps = [${options.listed === false ? "" : '"idiom"'}]

[verify.idiom]
kind = "agent"
skill = "${options.skill ?? "idiom-verify"}"
paths = ${JSON.stringify(options.paths ?? [".idiom/**", "src/**"])}
`;

test("autobuild verifier: not applicable, missing, wired", async () => {
  const f = await fixture();
  expect((await f.entry("autobuild-verifier")).status).toBe("not-applicable");
  await f.write("autobuild.toml", BASE_TOML);
  expect(await f.entry("autobuild-verifier")).toMatchObject({
    status: "missing",
    fix: `${WIRE} (accept the finding verifier at the prompt)`,
  });
  await f.write("autobuild.toml", verifierToml({}));
  await f.write(".idiom/flows/home.json", "{}");
  await f.write("src/app.tsx", "");
  expect(await f.entry("autobuild-verifier")).toMatchObject({
    status: "wired",
    detail: "[verify.idiom] verifies flow home",
  });
});

test("autobuild verifier: stale for the legacy skill, a missing flow, dead paths, or never running", async () => {
  const f = await fixture();
  await f.write(".idiom/flows/home.json", "{}");
  await f.write("src/app.tsx", "");

  // The literal old template.
  await f.write(
    "autobuild.toml",
    verifierToml({
      skill: "ab-verify-idiom",
      paths: ["apps/web/**", "packages/design/**"],
    }),
  );
  expect(await f.entry("autobuild-verifier")).toMatchObject({
    status: "stale",
    detail: "legacy ab-verify-idiom verifier (old template)",
    fix: "idiom upgrade",
  });

  await f.write("autobuild.toml", verifierToml({ flow: "booking" }));
  expect(await f.entry("autobuild-verifier")).toMatchObject({
    status: "stale",
    detail: "flow booking does not exist, so every build skips verification",
    fix: "set [commands].idiom-verify to an existing flow in autobuild.toml",
  });

  await f.write(
    "autobuild.toml",
    verifierToml({ paths: ["src/**", "apps/web/**", "**"] }),
  );
  expect(await f.entry("autobuild-verifier")).toMatchObject({
    status: "stale",
    detail: "paths never match: apps/web/**",
    fix: "edit [verify.idiom].paths in autobuild.toml",
  });

  await f.write("autobuild.toml", verifierToml({ listed: false }));
  expect(await f.entry("autobuild-verifier")).toMatchObject({
    status: "stale",
    detail:
      "[verify.idiom] is defined but not in [verify].steps, so it never runs",
  });
});

// ── GitHub ───────────────────────────────────────────────────────────────

const workflow = () =>
  githubWriter(
    "",
    {
      signals: {},
      agents: { claude: false, codex: false },
      branchReason: "",
      setup: { manager: "npm", command: "npm ci" },
    },
    false,
  ).candidate;

test("github: not applicable, missing, wired from the writer", async () => {
  const f = await fixture();
  expect((await f.entry("github")).status).toBe("not-applicable");
  await f.write(
    ".github/workflows/ci.yml",
    "jobs:\n  test:\n    run: npm test\n",
  );
  expect(await f.entry("github")).toMatchObject({
    status: "missing",
    detail: "no workflow runs Idiom",
    fix: WIRE,
  });
  await f.write(".github/workflows/idiom.yml", workflow());
  expect(await f.entry("github")).toMatchObject({
    status: "wired",
    path: ".github/workflows/idiom.yml",
  });
});

test("github: an old pin is stale; the fix depends on who owns the line", async () => {
  const f = await fixture();
  await f.write(
    ".github/workflows/idiom.yml",
    workflow().replace("mattskilly/idiom@main", "mattskilly/idiom@v0.1.0"),
  );
  expect(await f.entry("github")).toMatchObject({
    status: "stale",
    detail: `.github/workflows/idiom.yml pins Idiom 0.1.0 (current ${IDIOM_VERSION})`,
    fix: WIRE,
  });

  await rm(join(f.root, ".github/workflows/idiom.yml"));
  await f.write(
    ".github/workflows/ci.yml",
    "jobs:\n  ui:\n    steps:\n      - run: npx @mattskilly/idiom@0.1.0 check home\n",
  );
  expect(await f.entry("github")).toMatchObject({
    status: "stale",
    fix: `change 0.1.0 to ${IDIOM_VERSION} in .github/workflows/ci.yml`,
  });
});

test("github: the old hoisted Chromium step is stale", async () => {
  const f = await fixture();
  const current = workflow();
  const old = current.replace(
    /node "\$\(node -p .*" install --with-deps chromium/,
    'node "$RUNNER_TEMP/idiom-cli/node_modules/playwright/cli.js" install --with-deps chromium',
  );
  expect(old).not.toBe(current);
  await f.write(".github/workflows/idiom.yml", old);
  expect(await f.entry("github")).toMatchObject({
    status: "stale",
    path: ".github/workflows/idiom.yml",
    fix: WIRE,
  });
  expect((await f.entry("github")).detail).toContain(
    "no longer uses, so the step fails",
  );
});

// ── Agent instructions ───────────────────────────────────────────────────

const recipe = (
  provider: CiProvider,
  idiomVersion = IDIOM_VERSION,
  projectPath = ".",
) =>
  ciWriter(provider, "", {
    idiomVersion,
    playwrightVersion: "1.50.0",
    defaultBranch: "main",
    projectPath,
  }).candidate;

test("ci recipes: absent, wired, stale with the init fix, and a foreign GitLab file", async () => {
  const f = await fixture();
  for (const provider of CI_PROVIDERS)
    expect((await f.entry(`ci-${provider}`)).status).toBe("not-applicable");
  for (const provider of CI_PROVIDERS) {
    const { path } = CI_TARGETS[provider];
    await f.write(path, recipe(provider));
    expect(await f.entry(`ci-${provider}`)).toMatchObject({
      status: "wired",
      path,
      detail: `runs in ${path}`,
    });
    await f.write(path, recipe(provider, "0.0.1"));
    expect(await f.entry(`ci-${provider}`)).toMatchObject({
      status: "stale",
      path,
      detail: `${path} pins Idiom 0.0.1 (current ${IDIOM_VERSION})`,
      fix: `idiom init --ci ${provider}`,
    });
  }
  await f.write(
    ".circleci/config.yml",
    "jobs:\n  idiom:\n    environment:\n      IDIOM_VERSION: 0.0.1\n    steps: [{run: idiom check --gate}]\n",
  );
  expect(await f.entry("ci-circleci")).toMatchObject({
    status: "stale",
    fix: `change 0.0.1 to ${IDIOM_VERSION} in .circleci/config.yml`,
  });
  await f.write(".gitlab-ci.yml", "build:\n  script: [make]\n");
  expect(await f.entry("ci-gitlab")).toMatchObject({
    status: "missing",
    detail: ".gitlab-ci.yml does not run Idiom",
    fix: "idiom init --ci gitlab",
  });
  await f.write("scripts/idiom-ci.sh", "#!/bin/sh\necho hi\n");
  expect((await f.entry("ci-generic")).status).toBe("not-applicable");
});

test("ci recipes: a nested project sees the Git root's file relative to itself", async () => {
  const f = await fixture({ initialized: false });
  await f.write("apps/web/.idiom/project.json", "{}");
  await f.write(".gitlab-ci.yml", recipe("gitlab", IDIOM_VERSION, "apps/web"));
  const inspect = () =>
    inspectSurfaces({
      cwd: join(f.root, "apps/web"),
      dependencies: { home: f.home, environment: { PATH: "/bin" } },
    });
  const report = await inspect();
  const entry = report.entries.find((row) => row.id === "ci-gitlab");
  expect(entry).toMatchObject({
    status: "wired",
    path: "../../.gitlab-ci.yml",
    detail: "runs in ../../.gitlab-ci.yml",
  });
  await expect(
    stat(join(report.root, entry?.path ?? "")),
  ).resolves.toBeTruthy();
  expect(renderSurfaces(report).join("\n")).toContain("../../.gitlab-ci.yml");
  await f.write(".gitlab-ci.yml", recipe("gitlab", "0.0.1", "apps/web"));
  expect(
    (await inspect()).entries.find((row) => row.id === "ci-gitlab"),
  ).toMatchObject({
    status: "stale",
    path: "../../.gitlab-ci.yml",
    detail: `../../.gitlab-ci.yml pins Idiom 0.0.1 (current ${IDIOM_VERSION})`,
    fix: "idiom init --ci gitlab",
  });
});

test("ci recipes: in a repository with two projects, a recipe is wired only for the project it names", async () => {
  const f = await fixture({ initialized: false });
  await f.write("apps/web/.idiom/project.json", "{}");
  await f.write("apps/admin/.idiom/project.json", "{}");
  const row = async (project: string, provider: CiProvider) =>
    (
      await inspectSurfaces({
        cwd: join(f.root, project),
        dependencies: { home: f.home, environment: { PATH: "/bin" } },
      })
    ).entries.find((entry) => entry.id === `ci-${provider}`);
  for (const provider of CI_PROVIDERS) {
    const { path } = CI_TARGETS[provider];
    const shown = `../../${path}`;
    await f.write(path, recipe(provider, IDIOM_VERSION, "apps/web"));
    expect(await row("apps/web", provider), provider).toMatchObject({
      status: "wired",
    });
    expect(await row("apps/admin", provider), provider).toMatchObject({
      status: "missing",
      path: shown,
      detail: `${shown} runs Idiom for apps/web, not this project (apps/admin)`,
      fix: `add a job that runs \`idiom --project apps/admin check --gate\` to ${shown} by hand; idiom init --ci ${provider} would replace the one for apps/web`,
    });
    await f.write(path, recipe(provider));
    expect(await row("apps/web", provider), provider).toMatchObject({
      status: "missing",
      detail: `${shown} runs Idiom for the repository root, not this project (apps/web)`,
    });
  }
  await f.write(
    ".gitlab-ci.yml",
    `${recipe("gitlab", IDIOM_VERSION, "apps/web")}admin:\n  script: [idiom --project apps/admin check --gate]\n`,
  );
  expect((await row("apps/admin", "gitlab"))?.status).toBe("wired");
  // A nested job pasted by hand into an unmarked file.
  await f.write(
    ".circleci/config.yml",
    "jobs:\n  idiom:\n    steps: [{run: idiom --project apps/admin check --gate}]\n",
  );
  expect((await row("apps/admin", "circleci"))?.status).toBe("wired");
  expect(await row("apps/web", "circleci")).toMatchObject({
    status: "missing",
    fix: "idiom init --ci circleci",
  });
});

test("ci recipes: a project path with a space is wired from itself and quoted in the by-hand fix", async () => {
  const f = await fixture({ initialized: false });
  await f.write("apps/my web/.idiom/project.json", "{}");
  await f.write("apps/web/.idiom/project.json", "{}");
  const row = async (project: string, provider: CiProvider) =>
    (
      await inspectSurfaces({
        cwd: join(f.root, project),
        dependencies: { home: f.home, environment: { PATH: "/bin" } },
      })
    ).entries.find((entry) => entry.id === `ci-${provider}`);
  for (const provider of CI_PROVIDERS) {
    const { path } = CI_TARGETS[provider];
    await f.write(path, recipe(provider, IDIOM_VERSION, "apps/my web"));
    expect((await row("apps/my web", provider))?.status, provider).toBe(
      "wired",
    );
    await f.write(path, recipe(provider, IDIOM_VERSION, "apps/web"));
    expect((await row("apps/my web", provider))?.fix, provider).toContain(
      "`idiom --project 'apps/my web' check --gate`",
    );
  }
  await f.write(".gitlab-ci.yml", "build:\n  name: run idiom design check\n");
  expect(await row("apps/web", "gitlab")).toMatchObject({
    status: "missing",
    detail: "../../.gitlab-ci.yml does not run Idiom",
  });
});

test("ci recipes: a stale pin's fix names the project whose section holds it", async () => {
  const f = await fixture({ initialized: false });
  await f.write("apps/web/.idiom/project.json", "{}");
  await f.write("apps/admin/.idiom/project.json", "{}");
  const row = async (project: string) =>
    (
      await inspectSurfaces({
        cwd: join(f.root, project),
        dependencies: { home: f.home, environment: { PATH: "/bin" } },
      })
    ).entries.find((entry) => entry.id === "ci-gitlab");
  const admin = "admin:\n  script: [idiom --project apps/admin check --gate]\n";
  await f.write(
    ".gitlab-ci.yml",
    `${recipe("gitlab", "0.0.1", "apps/web")}${admin}`,
  );
  const fromAdmin = await row("apps/admin");
  expect(fromAdmin).toMatchObject({
    status: "stale",
    fix: "run `idiom init --ci gitlab` from ../web; the old pin is in that project's section of ../../.gitlab-ci.yml",
  });
  expect(fromAdmin?.fix).not.toContain("change 0.0.1");
  expect((await row("apps/web"))?.fix).toBe("idiom init --ci gitlab");
  await f.write(
    ".gitlab-ci.yml",
    `old:\n  variables:\n    IDIOM_VERSION: 0.0.2\n${recipe("gitlab", IDIOM_VERSION, "apps/web")}${admin}`,
  );
  expect((await row("apps/admin"))?.fix).toBe(
    `change 0.0.2 to ${IDIOM_VERSION} in ../../.gitlab-ci.yml`,
  );
});

test("ci recipes: a directory or an oversized file at the recipe path", async () => {
  const f = await fixture();
  await mkdir(join(f.root, ".gitlab-ci.yml"));
  expect(await f.entry("ci-gitlab")).toMatchObject({
    status: "stale",
    detail: ".gitlab-ci.yml is not a regular file",
    fix: "check .gitlab-ci.yml by hand",
  });
  await f.write(
    ".circleci/config.yml",
    `# idiom check --gate\n${"#".repeat(256 * 1024)}\n`,
  );
  expect(await f.entry("ci-circleci")).toMatchObject({
    status: "not-applicable",
    detail: ".circleci/config.yml is too large to read",
  });
});

test("agent instructions: missing, wired, older section, unmanaged text", async () => {
  const f = await fixture();
  expect(await f.entry("agents")).toMatchObject({
    status: "missing",
    detail: "no AGENTS.md",
    fix: WIRE,
  });
  await f.write("AGENTS.md", "# Repo\n\nUse tabs.\n");
  expect((await f.entry("agents")).detail).toBe("no Design QA section");

  const wired = instructionWriter("# Repo\n").candidate;
  await f.write("AGENTS.md", wired);
  expect(await f.entry("agents")).toMatchObject({
    status: "wired",
    detail: "current Design QA section",
  });

  await f.write(
    "AGENTS.md",
    wired.replace(
      "After changing UI, run `idiom check --changed`.",
      "After changing UI, run `idiom check`.",
    ),
  );
  expect(await f.entry("agents")).toMatchObject({
    status: "stale",
    detail: "older Design QA section",
    fix: WIRE,
  });

  await f.write("AGENTS.md", "# Repo\n\nRun idiom check after UI work.\n");
  expect(await f.entry("agents")).toMatchObject({
    status: "stale",
    detail: `unmanaged Idiom text; ${WIRE} adds the current section`,
  });
});

test("CLAUDE.md: not applicable when absent, its own status, or mirrors an AGENTS.md alias", async () => {
  const f = await fixture();
  expect((await f.entry("claude")).status).toBe("not-applicable");
  await f.write("CLAUDE.md", instructionWriter("").candidate);
  expect((await f.entry("claude")).status).toBe("wired");

  await rm(join(f.root, "CLAUDE.md"));
  await f.write("AGENTS.md", "# Repo\n");
  await symlink("AGENTS.md", join(f.root, "CLAUDE.md"));
  expect(await f.entry("claude")).toMatchObject({
    status: "missing",
    path: "CLAUDE.md",
    detail: "alias of AGENTS.md: no Design QA section",
    fix: WIRE,
  });
});

test("cursor rule: not applicable, missing, wired, unmanaged", async () => {
  const f = await fixture();
  expect((await f.entry("cursor")).status).toBe("not-applicable");
  await mkdir(join(f.root, ".cursor"));
  expect(await f.entry("cursor")).toMatchObject({
    status: "missing",
    fix: WIRE,
  });
  await f.write(".cursor/rules/idiom.mdc", cursorWriter("").candidate);
  expect((await f.entry("cursor")).status).toBe("wired");
  await f.write(".cursor/rules/idiom.mdc", "Run idiom check after UI work.\n");
  expect(await f.entry("cursor")).toMatchObject({
    status: "stale",
    fix: `move .cursor/rules/idiom.mdc aside, then ${WIRE}`,
  });
});

// ── Claude Code plugin ───────────────────────────────────────────────────

const installed = (installs: object[]) =>
  JSON.stringify({ version: 2, plugins: { "idiom@idiom": installs } });
const userInstall = (version = IDIOM_VERSION) => ({
  scope: "user",
  version,
  installPath: "/cache/idiom",
});

test("claude plugin: not applicable without Claude Code, missing when not installed", async () => {
  const f = await fixture();
  expect(await f.entry("claude-plugin")).toMatchObject({
    status: "not-applicable",
  });
  const onPath = await fixture({ executables: ["claude"] });
  expect(await onPath.entry("claude-plugin")).toMatchObject({
    status: "missing",
    fix: "claude plugin marketplace add mattskilly/idiom && claude plugin install idiom@idiom",
  });
});

test("claude plugin: wired for a user install, and for a project install of this root only", async () => {
  const f = await fixture();
  await f.write(
    "~/.claude/plugins/installed_plugins.json",
    installed([userInstall()]),
  );
  expect(await f.entry("claude-plugin")).toMatchObject({
    status: "wired",
    detail: `installed ${IDIOM_VERSION} (user), enabled, agent.hooks on`,
  });

  await f.write(
    "~/.claude/plugins/installed_plugins.json",
    installed([
      { scope: "project", projectPath: "/elsewhere", version: IDIOM_VERSION },
    ]),
  );
  expect((await f.entry("claude-plugin")).status).toBe("missing");

  await f.write(
    "~/.claude/plugins/installed_plugins.json",
    installed([
      { scope: "project", projectPath: f.root, version: IDIOM_VERSION },
    ]),
  );
  expect((await f.entry("claude-plugin")).detail).toMatch(/\(project\)/);
});

test("claude plugin: CLAUDE_CONFIG_DIR is where the install is read", async () => {
  const config = await temporary("idiom-claude-config-");
  const f = await fixture({ environment: { CLAUDE_CONFIG_DIR: config } });
  await mkdir(join(config, "plugins"));
  await writeFile(
    join(config, "plugins", "installed_plugins.json"),
    installed([userInstall()]),
  );
  expect((await f.entry("claude-plugin")).status).toBe("wired");
});

test("claude plugin: missing when disabled, hooks off, or not initialized; stale when old", async () => {
  const f = await fixture();
  await f.write(
    "~/.claude/plugins/installed_plugins.json",
    installed([userInstall()]),
  );
  await f.write(
    "~/.claude/settings.json",
    JSON.stringify({ enabledPlugins: { "idiom@idiom": true } }),
  );
  await f.write(
    ".claude/settings.local.json",
    JSON.stringify({ enabledPlugins: { "idiom@idiom": false } }),
  );
  expect(await f.entry("claude-plugin")).toMatchObject({
    status: "missing",
    detail: "idiom@idiom is installed but disabled",
    fix: "claude plugin enable idiom@idiom",
  });
  await rm(join(f.root, ".claude/settings.local.json"));

  await f.write(
    ".idiom/project.json",
    JSON.stringify({ agent: { hooks: false } }),
  );
  expect(await f.entry("claude-plugin")).toMatchObject({
    status: "missing",
    detail: "hooks turned off by agent.hooks: false",
    fix: "set agent.hooks to true in .idiom/project.json",
  });

  await f.write(".idiom/project.json", "{}");
  await f.write(
    "~/.claude/plugins/installed_plugins.json",
    installed([userInstall("0.1.0")]),
  );
  expect(await f.entry("claude-plugin")).toMatchObject({
    status: "stale",
    fix: updateCommand("claude-plugin", IDIOM_VERSION),
  });

  const fresh = await fixture({ initialized: false });
  await fresh.write(
    "~/.claude/plugins/installed_plugins.json",
    installed([userInstall()]),
  );
  expect(await fresh.entry("claude-plugin")).toMatchObject({
    status: "missing",
    detail: "installed, but inactive: no .idiom/project.json",
    fix: "idiom init",
  });
});

// ── Codex MCP ────────────────────────────────────────────────────────────

test("claude hook: not applicable uninitialised; missing, wired, stale, and switched off", async () => {
  expect(
    await (await fixture({ initialized: false })).entry("claude-hook"),
  ).toMatchObject({ status: "not-applicable" });
  const f = await fixture();
  expect(await f.entry("claude-hook")).toMatchObject({
    status: "missing",
    path: ".claude/settings.json",
    fix: WIRE,
  });
  const wired = claudeHookWriter('{\n  "model": "x"\n}\n').candidate;
  await f.write(".claude/settings.json", wired);
  expect(await f.entry("claude-hook")).toMatchObject({
    status: "wired",
    detail: "runs idiom hook post-tool-use on Edit, Write and MultiEdit",
  });
  await f.write(
    ".claude/settings.json",
    wired.replace('"timeout": 10', '"timeout": 4'),
  );
  expect(await f.entry("claude-hook")).toMatchObject({
    status: "stale",
    fix: WIRE,
  });
  await f.write(
    ".idiom/project.json",
    JSON.stringify({ version: 1, agent: { hooks: false } }),
  );
  expect(await f.entry("claude-hook")).toMatchObject({
    status: "stale",
    fix: `${WIRE} (removes it)`,
  });
  await f.write(".claude/settings.json", '{\n  "model": "x"\n}\n');
  expect(await f.entry("claude-hook")).toMatchObject({
    status: "missing",
    path: ".idiom/project.json",
  });
});

test("codex mcp: not applicable, missing, stale, wired", async () => {
  const f = await fixture();
  expect((await f.entry("codex-mcp")).status).toBe("not-applicable");
  await mkdir(join(f.home, ".codex"));
  expect(await f.entry("codex-mcp")).toMatchObject({
    status: "missing",
    fix: codexMcpAddCommand(IDIOM_VERSION),
  });

  await f.write(
    "~/.codex/config.toml",
    `[mcp_servers.idiom]\ncommand = "npx"\nargs = ["-y", "--package=https://github.com/mattskilly/idiom/releases/download/v0.1.0/mattskilly-idiom-0.1.0.tgz", "idiom", "mcp"]\n`,
  );
  expect(await f.entry("codex-mcp")).toMatchObject({
    status: "stale",
    detail: `~/.codex/config.toml runs Idiom 0.1.0 (current ${IDIOM_VERSION})`,
    fix: codexMcpAddCommand(IDIOM_VERSION),
  });

  await f.write(
    "~/.codex/config.toml",
    `[mcp_servers.idiom]\ncommand = "idiom"\nargs = ["mcp"]\n`,
  );
  expect(await f.entry("codex-mcp")).toMatchObject({
    status: "wired",
    detail: "mcp_servers.idiom in ~/.codex/config.toml",
  });

  const project = await fixture();
  await project.write(
    ".codex/config.toml",
    `[mcp_servers.idiom]\ncommand = "idiom"\nargs = ["mcp"]\n`,
  );
  expect(await project.entry("codex-mcp")).toMatchObject({
    status: "wired",
    path: ".codex/config.toml",
  });
});

test("codex-plugin update command still composes the MCP line", () => {
  expect(updateCommand("codex-plugin", "1.2.3")).toBe(
    `codex plugin marketplace upgrade idiom && codex plugin add idiom@idiom && ${codexMcpAddCommand("1.2.3")}`,
  );
  expect(codexMcpAddCommand("1.2.3")).toBe(
    "codex mcp add idiom -- npx -y --package=https://github.com/mattskilly/idiom/releases/download/v1.2.3/mattskilly-idiom-1.2.3.tgz idiom mcp",
  );
});

// ── Git hook ─────────────────────────────────────────────────────────────

test("git hook: not applicable, missing, wired for husky and lefthook, stale block", async () => {
  const f = await fixture();
  expect((await f.entry("git-hook")).status).toBe("not-applicable");
  await mkdir(join(f.root, ".husky"));
  expect(await f.entry("git-hook")).toMatchObject({
    status: "missing",
    fix: `${WIRE} --git-hook`,
  });
  await f.write(".husky/pre-push", huskyWriter("").candidate);
  expect(await f.entry("git-hook")).toMatchObject({
    status: "wired",
    path: ".husky/pre-push",
  });
  await f.write(
    ".husky/pre-push",
    `${markedBlock("husky", "idiom check --gate --fail-on major || exit $?")}\n`,
  );
  expect(await f.entry("git-hook")).toMatchObject({
    status: "stale",
    detail: "older Idiom pre-push block",
    fix: WIRE,
  });

  const lefthook = await fixture();
  await lefthook.write("lefthook.yml", lefthookWriter("").candidate);
  expect(await lefthook.entry("git-hook")).toMatchObject({
    status: "wired",
    path: "lefthook.yml",
  });
});

test("git hook: with both managers the fix picks husky", async () => {
  const f = await fixture();
  await mkdir(join(f.root, ".husky"));
  await f.write("lefthook.yml", "pre-commit:\n  commands: {}\n");
  expect((await f.entry("git-hook")).fix).toBe(
    `${WIRE} --git-hook --skip-wiring lefthook`,
  );
});

// ── Report ───────────────────────────────────────────────────────────────

test("not initialized: the notice says hooks and gates are inactive", async () => {
  const f = await fixture({ initialized: false });
  const report = await f.inspect();
  expect(report.initialized).toBe(false);
  expect(report.root).toBe(f.root);
  expect(report.notice).toBe(NOT_INITIALIZED_NOTICE);
  expect(renderSurfaces(report).slice(0, 2)).toEqual([
    "Where Idiom runs:",
    `  ! ${NOT_INITIALIZED_NOTICE}`,
  ]);
  const initialized = await (await fixture()).inspect();
  expect(initialized.notice).toBeUndefined();
});

test("one unreadable surface does not hide the others", async () => {
  const f = await fixture();
  await mkdir(join(f.root, "AGENTS.md"));
  const report = await f.inspect();
  expect(report.entries.map((entry) => entry.id)).toEqual([
    "autobuild-gate",
    "autobuild-verifier",
    "autobuild-landing",
    "autobuild-plan",
    "autobuild-implement",
    "autobuild-code-review",
    "autobuild-planner",
    "autobuild-coder",
    "autobuild-tester",
    "autobuild-code-reviewer",
    "github",
    "ci-gitlab",
    "ci-circleci",
    "ci-bitbucket",
    "ci-generic",
    "agents",
    "claude",
    "cursor",
    "claude-plugin",
    "claude-hook",
    "codex-mcp",
    "git-hook",
  ]);
  expect(report.entries.find((entry) => entry.id === "agents")).toMatchObject({
    status: "stale",
    detail: "AGENTS.md is protected (directory); init leaves it alone",
  });
  expect(report.entries.find((entry) => entry.id === "github")?.status).toBe(
    "not-applicable",
  );
});

async function snapshot(root: string): Promise<string[]> {
  const rows: string[] = [];
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    const path = join(root, name);
    const info = await stat(path);
    rows.push(
      `${name} ${info.mtimeMs} ${info.isFile() ? (await readFile(path)).toString("base64") : "dir"}`,
    );
  }
  return rows;
}

test("read-only, offline and under a second with every surface wired", async () => {
  const f = await fixture({ executables: ["claude", "codex"] });
  const plan = planAutobuildWiring(BASE_TOML, await readAutobuildTemplate());
  await f.write("autobuild.toml", plan.candidate);
  await installSkill(f, "idiom-verify");
  await f.write(".github/workflows/idiom.yml", workflow());
  for (const provider of CI_PROVIDERS)
    await f.write(CI_TARGETS[provider].path, recipe(provider));
  await f.write("AGENTS.md", instructionWriter("").candidate);
  await f.write("CLAUDE.md", instructionWriter("").candidate);
  await f.write(".cursor/rules/idiom.mdc", cursorWriter("").candidate);
  await f.write(".husky/pre-push", huskyWriter("").candidate);
  await f.write(".claude/settings.json", claudeHookWriter("").candidate);
  await f.write(
    "~/.claude/plugins/installed_plugins.json",
    installed([userInstall()]),
  );
  await f.write(
    "~/.codex/config.toml",
    `[mcp_servers.idiom]\ncommand = "idiom"\nargs = ["mcp"]\n`,
  );
  const fetch = vi.fn(() => {
    throw new Error("no network");
  });
  vi.stubGlobal("fetch", fetch);
  const before = [await snapshot(f.root), await snapshot(f.home)];
  const started = performance.now();
  const report = await f.inspect();
  const wall = performance.now() - started;
  expect(
    Object.fromEntries(report.entries.map((e) => [e.id, e.status])),
  ).toEqual({
    "autobuild-gate": "wired",
    "autobuild-verifier": "missing",
    "autobuild-landing": "missing",
    "autobuild-plan": "not-applicable",
    "autobuild-implement": "not-applicable",
    "autobuild-code-review": "not-applicable",
    "autobuild-planner": "not-applicable",
    "autobuild-coder": "not-applicable",
    "autobuild-tester": "not-applicable",
    "autobuild-code-reviewer": "not-applicable",
    github: "wired",
    "ci-gitlab": "wired",
    "ci-circleci": "wired",
    "ci-bitbucket": "wired",
    "ci-generic": "wired",
    agents: "wired",
    claude: "wired",
    cursor: "wired",
    "claude-plugin": "wired",
    "claude-hook": "wired",
    "codex-mcp": "wired",
    "git-hook": "wired",
  });
  expect(report.ms).toBeLessThan(1000);
  expect(wall).toBeLessThan(1000);
  expect(fetch).not.toHaveBeenCalled();
  expect([await snapshot(f.root), await snapshot(f.home)]).toEqual(before);
});

test("rendering: marks, padded columns, fix lines only on missing and stale", () => {
  const report: SurfacesReport = {
    root: "/app",
    initialized: true,
    ms: 3,
    entries: [
      {
        id: "autobuild-gate",
        label: "Autobuild gate step",
        status: "wired",
        path: "autobuild.toml",
        detail: "runs",
      },
      {
        id: "github",
        label: "GitHub workflow",
        status: "missing",
        detail: "no workflow runs Idiom",
        fix: WIRE,
      },
      {
        id: "git-hook",
        label: "Git hook",
        status: "stale",
        detail: "older Idiom pre-push block",
        fix: WIRE,
      },
      {
        id: "codex-mcp",
        label: "Codex MCP",
        status: "not-applicable",
        detail: "Codex not found",
      },
    ],
  };
  expect(renderSurfaces(report)).toEqual([
    "Where Idiom runs:",
    "  ✓ wired           Autobuild gate step  runs",
    "  ✗ missing         GitHub workflow      no workflow runs Idiom",
    "                    fix: idiom init --wire",
    "  ! stale           Git hook             older Idiom pre-push block",
    "                    fix: idiom init --wire",
    "  – not applicable  Codex MCP            Codex not found",
  ]);
});

for (const target of AUTOBUILD_SKILLS) {
  test(`${target.surface}: absent, missing, current, old, removed, malformed and invalid`, async () => {
    const f = await fixture();
    expect((await f.entry(target.surface)).status).toBe("not-applicable");
    const source = await readFile(
      new URL(
        `./fixtures/autobuild-skills/${target.identity}.md`,
        import.meta.url,
      ),
      "utf8",
    );
    await f.write(target.path, source);
    expect(await f.entry(target.surface)).toMatchObject({
      status: "missing",
      fix: `${WIRE} (select and accept ${target.surface})`,
    });
    const current = autobuildSkillWriter(source, target).candidate;
    await f.write(
      target.path,
      `${current}\nUnrelated local edits mention idiom.\n`,
    );
    expect((await f.entry(target.surface)).status).toBe("wired");
    await f.write("autobuild.toml", "[broken");
    expect((await f.entry(target.surface)).status).toBe("wired");
    expect(renderSurfaces(await f.inspect()).join("\n")).toContain(
      target.label,
    );
    await f.write(target.path, current.replace("## Idiom", "## Old Idiom"));
    expect(await f.entry(target.surface)).toMatchObject({
      status: "stale",
      fix: `${WIRE} (select and accept ${target.surface})`,
    });
    const span = sectionSpan(current, markers(target.surface, "html"));
    if (!span) throw new Error("Expected managed section");
    await f.write(
      target.path,
      current.slice(0, span.start) + current.slice(span.end + 1),
    );
    expect((await f.entry(target.surface)).status).toBe("missing");
    for (const broken of [
      source + markers(target.surface, "html")[0],
      source.replace(target.identity, "wrong"),
    ]) {
      await f.write(target.path, broken);
      expect(await f.entry(target.surface)).toMatchObject({
        status: "stale",
        fix: expect.stringContaining("by hand"),
      });
    }
    await rm(join(f.root, target.path));
    await symlink(join(f.home, "foreign"), join(f.root, target.path));
    expect(await f.entry(target.surface)).toMatchObject({
      status: "stale",
      detail: expect.stringContaining("Protected"),
    });
    await rm(join(f.root, dirname(target.path)), { recursive: true });
    await symlink(f.home, join(f.root, dirname(target.path)));
    expect(await f.entry(target.surface)).toMatchObject({
      status: "stale",
      detail: expect.stringContaining("Protected ancestor"),
    });
  });
}

test.each(AUTOBUILD_2_SKILLS)(
  "$surface: absent, personal, missing, wired and stale, read-only",
  async (target) => {
    const f = await fixture({ autobuild: "2.1.1" });
    const source = await readFile(
      new URL(
        `./fixtures/autobuild-2-skills/${target.identity}.md`,
        import.meta.url,
      ),
      "utf8",
    );
    expect(await f.entry(target.surface)).toMatchObject({
      status: "not-applicable",
      detail: `${target.identity} not installed`,
    });
    await f.write(target.personalPath, source);
    expect(await f.entry(target.surface)).toMatchObject({
      status: "not-applicable",
      path: target.personalPath,
      detail: expect.stringContaining("not supported yet"),
    });
    await f.write(
      `.agents/skills/.ab-pristine/${target.identity}/SKILL.md`,
      source,
    );
    const current = autobuildRoleSkillWriter(source, target).candidate;
    const select = `${WIRE} (select and accept ${target.surface})`;
    for (const [content, status, fix] of [
      [source, "missing", select],
      [`${current}\nUnrelated local policy.\n`, "wired", undefined],
      [current.replace("### Idiom", "### Old Idiom"), "stale", select],
      [
        source.replace("\n## Repository Customizations\n", "\n"),
        "stale",
        expect.stringContaining("by hand"),
      ],
      [
        source.replace(`name: ${target.identity}`, "name: wrong"),
        "stale",
        expect.stringContaining("by hand"),
      ],
    ] as const) {
      await f.write(target.path, content);
      const before = await snapshot(f.root);
      const entry = await f.entry(target.surface);
      expect([entry.path, entry.status]).toEqual([target.path, status]);
      expect(entry.fix).toEqual(fix);
      expect(await snapshot(f.root)).toEqual(before);
    }
  },
);

test("mixed phase skill states remain independent", async () => {
  const f = await fixture();
  for (const [index, target] of AUTOBUILD_SKILLS.entries()) {
    const source = await readFile(
      new URL(
        `./fixtures/autobuild-skills/${target.identity}.md`,
        import.meta.url,
      ),
      "utf8",
    );
    await f.write(
      target.path,
      index === 0
        ? source
        : autobuildSkillWriter(source, target).candidate.replace(
            "## Idiom",
            index === 1 ? "## Idiom" : "## Old Idiom",
          ),
    );
  }
  const report = await f.inspect();
  expect(
    AUTOBUILD_SKILLS.map(
      (target) => report.entries.find((e) => e.id === target.surface)?.status,
    ),
  ).toEqual(["missing", "wired", "stale"]);
});

// ── Autobuild versions ──────────────────────────────────────────────────

const LEGACY_VERIFY =
  "idiom verify checkout --spec .ab/spec.md --out .ab/idiom";
const CONTEXT_VERIFY =
  "idiom verify checkout --spec ${AB_CONTEXT_DIR:-.ab}/spec.md --out .ab/idiom";
const versionedVerifierToml = (command: string, steps = '["test", "idiom"]') =>
  `[commands]\nidiom-verify = ${JSON.stringify(command)}\n\n[verify]\nsteps = ${steps}\n\n[verify.idiom]\nkind = "agent"\nskill = "idiom-verify"\n`;

test.each([
  ["1.0.1", LEGACY_VERIFY, "wired"],
  ["1.0.1", CONTEXT_VERIFY, "wired"],
  ["1.11.1", CONTEXT_VERIFY, "wired"],
  ["1.11.1", LEGACY_VERIFY, "stale"],
  [undefined, LEGACY_VERIFY, "wired"],
  [undefined, CONTEXT_VERIFY, "wired"],
] as const)(
  "verifier on Autobuild %s with %s is %s",
  async (version, command, status) => {
    const f = await fixture(
      version === undefined ? {} : { autobuild: version },
    );
    await f.write("autobuild.toml", versionedVerifierToml(command));
    await f.write(".idiom/flows/checkout.json", "{}");
    const entry = await f.entry("autobuild-verifier");
    expect(entry.status, entry.detail).toBe(status);
    if (status === "stale") {
      expect(entry.detail).toContain("Autobuild 1.1+ no longer writes");
      expect(entry.fix).toBe("idiom upgrade");
    }
  },
);

test("staged verify steps count as listed", async () => {
  const f = await fixture({ autobuild: "1.11.1" });
  await f.write(
    "autobuild.toml",
    versionedVerifierToml(CONTEXT_VERIFY, '["lint", ["test", "idiom"]]'),
  );
  await f.write(".idiom/flows/checkout.json", "{}");
  expect((await f.entry("autobuild-verifier")).status).toBe("wired");
  const plan = planAutobuildWiring(
    BASE_TOML.replace('steps = ["test"]', 'steps = [["test", "lint"]]'),
    await readAutobuildTemplate(),
  );
  await f.write("autobuild.toml", plan.candidate);
  await installSkill(f, "idiom-verify");
  const gate = await f.entry("autobuild-gate");
  expect(gate.status, gate.detail).toBe("wired");
});

const ownedRule = (key: "landing" | "merge", paths = "") =>
  markedBlock(
    "autobuild-landing",
    `[[${key}]]\nlabel = "design-review"\nmode = "consent"${paths}`,
    "\n",
  );

test.each([
  ["1.0.1", "landing", "wired", undefined],
  ["1.0.1", "merge", "stale", "bun add -d --exact @defrex/autobuild@1.11.1"],
  ["1.11.1", "merge", "wired", undefined],
  ["1.11.1", "landing", "stale", "idiom upgrade"],
  [undefined, "landing", "wired", undefined],
  [undefined, "merge", "wired", undefined],
] as const)(
  "design-review rule on Autobuild %s as [[%s]] is %s",
  async (version, key, status, fix) => {
    const f = await fixture(
      version === undefined ? {} : { autobuild: version },
    );
    await f.write("autobuild.toml", `${BASE_TOML}\n${ownedRule(key)}\n`);
    const entry = await f.entry("autobuild-landing");
    expect(entry.status, entry.detail).toBe(status);
    if (fix) expect(entry.fix).toContain(fix);
    else expect(entry.fix).toBeUndefined();
  },
);

test("a deprecated rule with hand-written [[landing]] rules points at ab upgrade", async () => {
  const f = await fixture({ autobuild: "1.11.1" });
  await f.write(
    "autobuild.toml",
    `${BASE_TOML}\n${ownedRule("landing")}\n[[landing]]\nfrom = "leaf"\nmode = "auto"\n`,
  );
  const entry = await f.entry("autobuild-landing");
  expect(entry.status).toBe("stale");
  expect(entry.detail).toContain("deprecated [[landing]] spelling");
  expect(entry.fix).toBe("ab upgrade");
});

test("a scoped rule names its paths; no rule is an optional missing row", async () => {
  const f = await fixture({ autobuild: "1.11.1" });
  await f.write(
    "autobuild.toml",
    `${BASE_TOML}\n${ownedRule("merge", '\npaths = ["src/ui/**"]')}\n`,
  );
  expect((await f.entry("autobuild-landing")).detail).toBe(
    "[[merge]] design-review waits for consent on 1 UI path",
  );
  await f.write("autobuild.toml", BASE_TOML);
  expect(await f.entry("autobuild-landing")).toMatchObject({
    status: "missing",
    fix: "idiom init --wire --design-review",
  });
});

test("doctor prints one advisory line on an Autobuild older than the tested release", async () => {
  for (const [version, advised] of [
    ["1.0.1", true],
    ["1.11.1", false],
    ["1.12.0", false],
    ["2.1.1", false],
    [undefined, false],
  ] as const) {
    const f = await fixture(
      version === undefined ? {} : { autobuild: version },
    );
    await f.write("autobuild.toml", BASE_TOML);
    const report = await f.inspect();
    const lines = renderSurfaces(report).filter((line) =>
      line.includes("release Idiom is tested with"),
    );
    if (advised) {
      expect(lines).toEqual([
        "  ! Autobuild 1.0.1 is older than 1.11.1, the newest 1.x release Idiom is tested with. Upgrade: bun add -d --exact @defrex/autobuild@1.11.1 && bun ab upgrade --no-self-update, then idiom upgrade",
      ]);
      expect(report.autobuild).toMatchObject({
        version: "1.0.1",
        source: "node_modules",
        tested: "1.11.1",
      });
    } else expect(lines).toEqual([]);
    if (version === undefined) expect(report.autobuild).toBeUndefined();
  }
});

test("no autobuild.toml: the version is never looked up", async () => {
  const f = await fixture({ autobuild: "1.0.1" });
  const report = await f.inspect();
  expect(report.autobuild).toBeUndefined();
  expect(
    report.entries.find((entry) => entry.id === "autobuild-landing")?.status,
  ).toBe("not-applicable");
});

// ── Autobuild 2 ──────────────────────────────────────────────────────────

const add = (path: string) =>
  `add "${gateCommand}" to [verify].commands in ${path}`;

test.each([
  ["autobuild.toml", `${WIRE}, or ${add("autobuild.toml")}`],
  [
    ".autobuild/autobuild.toml",
    `${add(".autobuild/autobuild.toml")} (${WIRE} does not write a personal setup yet)`,
  ],
])(
  "Autobuild 2 at %s: the gate is judged from [verify].commands",
  async (path, fix) => {
    const f = await fixture({ autobuild: "2.1.1" });
    await f.write(path, AUTOBUILD_2_CONFIG);
    expect(await f.entry("autobuild-gate")).toMatchObject({
      status: "missing",
      path,
      detail: "no Idiom gate in [verify].commands",
      fix,
    });
    await f.write(
      path,
      AUTOBUILD_2_CONFIG.replace(
        "commands = []",
        `commands = ["${gateCommand}"]`,
      ),
    );
    expect(await f.entry("autobuild-gate")).toMatchObject({
      status: "wired",
      detail: `[verify].commands runs \`${gateCommand}\``,
    });
    await f.write(path, "[verify]\ncommands = [1]\n");
    expect(await f.entry("autobuild-gate")).toMatchObject({
      status: "stale",
      detail: "[verify].commands is not a list of shell commands",
      fix: `edit ${path} by hand`,
    });
  },
);

test("Autobuild 2: the 1.x-only surfaces are listed as unavailable, with no fix", async () => {
  const f = await fixture({ autobuild: "2.1.1" });
  await f.write("autobuild.toml", AUTOBUILD_2_CONFIG);
  await f.write(
    ".agents/skills/ab-plan/SKILL.md",
    "---\nname: ab-plan\ndescription: plan\n---\n# Plan\n",
  );
  await f.write(
    ".agents/skills/ab-planner/SKILL.md",
    "---\nname: ab-planner\ndescription: plan\n---\n# Plan\n\n## Repository Customizations\n",
  );
  const report = await f.inspect();
  expect(report.autobuildSchema).toBe("2.x");
  expect(report.unavailable?.map(({ id }) => id)).toEqual([
    "autobuild-fix",
    "autobuild-baseline",
    "autobuild-verifier",
    "autobuild-landing",
    "autobuild-plan",
    "autobuild-implement",
    "autobuild-code-review",
  ]);
  for (const entry of report.entries.filter(
    ({ id }) =>
      id.startsWith("autobuild-") &&
      id !== "autobuild-gate" &&
      !AUTOBUILD_2_SKILLS.some(({ surface }) => surface === id),
  )) {
    expect(entry.status).toBe("not-applicable");
    expect(entry.detail).toContain("has no Autobuild 2 form");
  }
  // The 2.x role skills keep their own rows, and wiring can fix them.
  expect(
    report.entries.find(({ id }) => id === "autobuild-planner"),
  ).toMatchObject({
    status: "missing",
    fix: `${WIRE} (select and accept autobuild-planner)`,
  });
  expect(renderSurfaces(report).join("\n")).toContain(
    "– Autobuild 2: not available: the Idiom fix step, the baseline finalize step,",
  );
});

test("an older Autobuild 2 is advised with the 2.x upgrade", async () => {
  const f = await fixture({ autobuild: "2.0.0" });
  await f.write("autobuild.toml", AUTOBUILD_2_CONFIG);
  expect((await f.inspect()).autobuild).toMatchObject({
    tested: "2.1.1",
    advisory:
      "Autobuild 2.0.0 is older than 2.1.1, the newest release Idiom is tested with. Upgrade: update the @defrex/autobuild package to 2.1.1 with your package manager, then ab skills upgrade, then idiom upgrade",
  });
});
