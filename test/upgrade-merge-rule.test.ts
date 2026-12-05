import { parse } from "smol-toml";
import { expect, test } from "vitest";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { landingWriter } from "../src/wiring/landing.js";
import { put, read, temporary } from "./skill-support.js";

const gated =
  '[commands]\ntest = "bun run test"\nidiom-check = "idiom check --gate --fail-on major --deferred warn"\nidiom-baseline = "idiom baseline advance --fetch"\nidiom-verify = "idiom verify checkout --spec .ab/spec.md --out .ab/idiom"\n\n[verify]\nsteps = ["test", "idiom-check"]\n\n[verify.idiom-check]\nkind = "agent"\nskill = "idiom-verify"\n\n[finalize]\nsteps = ["idiom-baseline"]\n\n[finalize.idiom-baseline]\nkind = "check"\ncommand = "idiom-baseline"\n';

/** A project on Autobuild `version` whose config holds `config`. */
async function fixture(version: string, config: string): Promise<string> {
  const root = await temporary();
  await initProject({ project: root, yes: true, write: () => {} });
  await put(root, "autobuild.toml", config);
  await put(
    root,
    "node_modules/@defrex/autobuild/package.json",
    JSON.stringify({ name: "@defrex/autobuild", version }),
  );
  const project = JSON.parse(await read(root, ".idiom/project.json"));
  project.agent = { uiGlobs: ["src/ui/**"] };
  await put(root, ".idiom/project.json", JSON.stringify(project));
  return root;
}

async function upgrade(root: string, flags: string[]) {
  let stdout = "";
  const code = await run(
    [
      "node",
      "idiom",
      "upgrade",
      "--project",
      root,
      "--no-self-update",
      "--no-agent",
      "--skip-wiring",
      "autobuild-fix",
      ...flags,
    ],
    {
      stdout: (value) => {
        stdout += value;
      },
      stderr: () => {},
    },
  );
  return { code, stdout };
}

/** An Idiom-written [[landing]] block, as wiring on Autobuild 1.0 left it. */
const legacyRule = (config: string) => landingWriter(config).candidate;

test("upgrade on 1.11 shows the [[merge]] diff under --dry-run and applies it with --yes", async () => {
  const config = legacyRule(gated);
  const root = await fixture("1.11.1", config);
  const dry = await upgrade(root, ["--dry-run"]);
  expect(dry.code).toBe(0);
  expect(dry.stdout).toContain(
    "Autobuild merge rule: available-noninteractive",
  );
  expect(dry.stdout).toContain("-[[landing]]");
  expect(dry.stdout).toContain("+[[merge]]");
  expect(dry.stdout).toContain('+paths = ["src/ui/**"]');
  // The legacy verifier command migrates in the same run.
  expect(dry.stdout).toContain(
    '+idiom-verify = "idiom verify checkout --spec ${AB_CONTEXT_DIR:-.ab}/spec.md --out .ab/idiom"',
  );
  expect(await read(root, "autobuild.toml")).toBe(config);

  const applied = await upgrade(root, ["--yes"]);
  expect(applied.code).toBe(0);
  expect(applied.stdout).toContain("Autobuild merge rule: applied");
  const after = parse(await read(root, "autobuild.toml"));
  expect(after.landing).toBeUndefined();
  expect(after.merge).toEqual([
    { label: "design-review", mode: "consent", paths: ["src/ui/**"] },
  ]);
  expect((after.commands as Record<string, string>)["idiom-verify"]).toBe(
    "idiom verify checkout --spec ${AB_CONTEXT_DIR:-.ab}/spec.md --out .ab/idiom",
  );
  const again = await upgrade(root, ["--dry-run"]);
  expect(again.stdout).toContain("Autobuild merge rule: already-wired");
});

test("a hand-written design-review rule is never touched", async () => {
  const config = `${gated}\n[[landing]]\nlabel = "design-review"\nmode = "consent"\n`;
  const root = await fixture("1.11.1", config);
  const { code, stdout } = await upgrade(root, ["--yes"]);
  expect(code).toBe(0);
  expect(stdout).not.toContain("Autobuild merge rule");
  const after = parse(await read(root, "autobuild.toml"));
  expect(after.landing).toEqual([{ label: "design-review", mode: "consent" }]);
  expect(after.merge).toBeUndefined();
});

test("on Autobuild 1.0 the Idiom-written [[landing]] block stays", async () => {
  const config = legacyRule(gated);
  const root = await fixture("1.0.1", config);
  const { stdout } = await upgrade(root, ["--dry-run"]);
  expect(stdout).toContain("Autobuild merge rule: already-wired");
});

test("--skip-wiring autobuild-landing leaves the rule alone", async () => {
  const config = legacyRule(gated);
  const root = await fixture("1.11.1", config);
  const { stdout } = await upgrade(root, [
    "--yes",
    "--skip-wiring",
    "autobuild-landing",
  ]);
  expect(stdout).toContain("Autobuild merge rule: skipped");
  expect(parse(await read(root, "autobuild.toml")).landing).toEqual([
    { label: "design-review", mode: "consent" },
  ]);
});
