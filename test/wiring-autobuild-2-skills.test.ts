import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  AUTOBUILD_2_SKILLS,
  AUTOBUILD_SKILLS,
  autobuildRoleSkillWriter,
  CUSTOMIZATIONS_HEADING,
} from "../src/wiring/autobuild-skills.js";
import { planWiring } from "../src/wiring/plan.js";
import {
  renderWiringPlan,
  runWiring,
  wiringSummaryLines,
} from "../src/wiring/run.js";
import { markers, sectionSpan } from "../src/wiring/sections.js";
import type { Proposal, WiringDependencies } from "../src/wiring/types.js";
import { AUTOBUILD_2_CONFIG } from "./support/autobuild-2-config.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});
const seams: WiringDependencies = {
  environment: { PATH: "" },
  git: async () => {
    throw new Error("not git");
  },
  autobuildVersion: async () => ({ version: "2.1.1", source: "ab" }),
};
const fixture = (identity: string) =>
  readFile(
    new URL(`./fixtures/autobuild-2-skills/${identity}.md`, import.meta.url),
    "utf8",
  );
async function put(root: string, path: string, content: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}
async function temporary() {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "idiom-role-skills-")),
  );
  directories.push(root);
  return root;
}
/** What `ab init --shared` leaves: live skills, baselines and links. */
async function shared(config = AUTOBUILD_2_CONFIG) {
  const root = await temporary();
  await put(root, "autobuild.toml", config);
  await mkdir(join(root, ".claude/skills"), { recursive: true });
  for (const { identity, path } of AUTOBUILD_2_SKILLS) {
    const source = await fixture(identity);
    await put(root, path, source);
    await put(root, join(dirname(path), "support.md"), "local support\n");
    await put(root, `.agents/skills/.ab-pristine/${identity}/SKILL.md`, source);
    await symlink(
      `../../.agents/skills/${identity}`,
      join(root, ".claude/skills", identity),
    );
  }
  return root;
}
async function snapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  // With file types, a recursive read lists a link without following it.
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile())
      result[relative(root, path)] = await readFile(path, "utf8");
    else if (entry.isSymbolicLink())
      result[relative(root, path)] = `link:${await readlink(path)}`;
  }
  return result;
}
const rows = (report: { proposals: Proposal[] }) =>
  report.proposals.filter((row) =>
    AUTOBUILD_2_SKILLS.some((target) => target.surface === row.surface),
  );
const four = <T>(value: T) => AUTOBUILD_2_SKILLS.map(() => value);

test.each(AUTOBUILD_2_SKILLS)(
  "$surface: one block under the customizations heading, replaced in place and removable",
  async (target) => {
    const original = await fixture(target.identity);
    const [begin, end] = markers(target.surface, "html");
    for (const newline of ["\n", "\r\n"]) {
      const source = original.replace(/\n/g, newline);
      const { candidate } = autobuildRoleSkillWriter(source, target);
      expect(candidate).toBe(
        [source, begin, target.body.replace(/\n/g, newline), end, ""].join(
          newline,
        ),
      );
      expect(candidate.indexOf(begin)).toBeGreaterThan(
        candidate.lastIndexOf(`${newline}${CUSTOMIZATIONS_HEADING}`),
      );
      // Policy the team wrote around the block survives a refresh.
      const surrounded = `${candidate.replace(begin, `Our policy.${newline}${begin}`)}${newline}## More policy${newline}`;
      const old = surrounded.replace("### Idiom", "### Old Idiom");
      expect(old).not.toBe(surrounded);
      expect(autobuildRoleSkillWriter(old, target).candidate).toBe(surrounded);
      expect(autobuildRoleSkillWriter(surrounded, target).candidate).toBe(
        surrounded,
      );
      const span = sectionSpan(candidate, [begin, end]);
      if (!span) throw new Error("Expected managed section");
      expect(
        candidate.slice(0, span.start - newline.length) +
          candidate.slice(span.end + newline.length),
      ).toBe(source);
    }
  },
);

test("a skill the block cannot be placed in is refused by hand", async () => {
  const [target] = AUTOBUILD_2_SKILLS;
  const source = await fixture(target.identity);
  const [begin, end] = markers(target.surface, "html");
  const cases: [string, RegExp][] = [
    [source.replace("name: ab-planner", "name: other"), /by hand.*frontmatter/],
    [
      source.replace(`\n${CUSTOMIZATIONS_HEADING}\n`, "\n"),
      /by hand: no "## Repository Customizations"/,
    ],
    [
      source.replace("## Instructions", `${begin}\n${end}\n\n## Instructions`),
      /by hand: Idiom markers must be inside/,
    ],
    [`${source}${begin}\n${end}\n${begin}\n${end}\n`, /duplicate markers/],
    [`${source}text ${begin}\n${end}\n`, /own lines/],
  ];
  for (const [bad, message] of cases)
    expect(() => autobuildRoleSkillWriter(bad, target)).toThrow(message);
});

test.each(AUTOBUILD_2_SKILLS)(
  "$surface names the Idiom commands and nothing Autobuild 2 lacks",
  ({ body }) => {
    expect(body.startsWith("### Idiom\n")).toBe(true);
    expect(body).toContain("`idiom context <flow>`");
    expect(body).toContain("`idiom design show <state>`");
    expect(body).toContain("`idiom check --gate --fail-on major`");
    expect(body).not.toMatch(/ab context|AB_CONTEXT_DIR/);
  },
);

test("a shared setup is wired with one confirmation; baselines and other files stay", async () => {
  const root = await shared();
  const before = await snapshot(root);
  const confirm = vi.fn(async () => true);
  const report = await runWiring(root, {}, { ...seams, confirm }, () => {});
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(rows(report).map((row) => row.disposition)).toEqual(four("update"));
  for (const { surface } of AUTOBUILD_SKILLS)
    expect(report.proposals).toContainEqual(
      expect.objectContaining({ surface, blocked: "autobuild-2" }),
    );
  const after = await snapshot(root);
  // Every other file, .ab-pristine baselines included, is byte-identical.
  expect(
    Object.keys(before)
      .filter((path) => after[path] !== before[path])
      .sort(),
  ).toEqual([
    ...AUTOBUILD_2_SKILLS.map((target) => target.path).sort(),
    // The same confirmation adds the gate to [verify].commands.
    "autobuild.toml",
  ]);
  const again = await runWiring(root, { yes: true }, seams, () => {});
  expect(rows(again).map((row) => row.disposition)).toEqual(four("unchanged"));
  expect(await snapshot(root)).toEqual(after);
});

test("new sections need an offer; skipped and missing roles are left alone", async () => {
  const root = await shared();
  for (const options of [
    { yes: true, dryRun: true },
    { application: "report-only" as const },
    { dryRun: true },
  ]) {
    const report = await runWiring(
      root,
      options,
      { ...seams, interactive: false },
      () => {},
    );
    expect(rows(report).map((row) => row.selected)).toEqual(four(false));
  }
  const [planner, coder] = AUTOBUILD_2_SKILLS;
  await rm(join(root, coder.path));
  const report = await runWiring(
    root,
    { yes: true, offerAutobuild: true, skipWiring: [planner.surface] },
    seams,
    () => {},
  );
  expect(rows(report).map((row) => row.disposition)).toEqual([
    "skipped",
    "unavailable",
    "update",
    "update",
  ]);
  expect(await readFile(join(root, planner.path), "utf8")).toBe(
    await fixture(planner.identity),
  );
  await expect(lstat(join(root, coder.path))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("a personal setup is reported as unsupported and never written", async () => {
  const root = await temporary();
  await put(root, ".autobuild/autobuild.toml", AUTOBUILD_2_CONFIG);
  for (const { identity, personalPath } of AUTOBUILD_2_SKILLS)
    await put(root, personalPath, await fixture(identity));
  const plan = await planWiring(root, { offerAutobuildSkills: true }, seams, {
    selected: AUTOBUILD_2_SKILLS.map((target) => target.surface),
    nightly: false,
  });
  expect(rows(plan)).toEqual(
    AUTOBUILD_2_SKILLS.map((target) => ({
      surface: target.surface,
      selected: false,
      disposition: "unavailable",
      path: target.personalPath,
      blocked: "autobuild-personal",
      reason: expect.stringContaining("not supported yet"),
    })),
  );
  expect(plan.writes).toEqual([]);
  const text = renderWiringPlan(plan);
  const summary = wiringSummaryLines({ ...plan, mode: "applied" }).join("\n");
  for (const { surface, personalPath } of AUTOBUILD_2_SKILLS) {
    expect(text).toContain(`[ ] ${surface}: unavailable ${personalPath} — `);
    expect(summary).toContain(`${surface}: unavailable — `);
  }
});

test("a config the installed Autobuild cannot read leaves the role skills alone", async () => {
  const root = await shared('[[merge]]\nfrom = "leaf"\nmode = "auto"\n');
  const plan = await planWiring(root, { offerAutobuildSkills: true }, seams);
  expect(rows(plan).map((row) => [row.selected, row.blocked])).toEqual(
    four([false, "autobuild-conflict"]),
  );
  expect(
    plan.writes.filter((write) => write.path.startsWith(".agents/")),
  ).toEqual([]);
});
