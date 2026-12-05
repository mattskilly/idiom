import { readdir, readFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { initProject } from "../src/commands/init.js";
import { readHistory } from "../src/skills/distribution.js";
import { digest, manifestPath } from "../src/skills/pristine.js";
import { idiomSkillFileNames, templatesDirectory } from "../src/templates.js";
import { IDIOM_VERSION } from "../src/version.js";
import { base, metadata, put, read, temporary, tree } from "./skill-support.js";

test("init records all installed bytes and version without inflating the original counts", async () => {
  const root = await temporary();
  const first = await initProject({ project: root, yes: true });
  expect(first.created).toHaveLength(9 + idiomSkillFileNames.length);
  const record = await metadata(root);
  expect(Object.keys(record.files).sort()).toEqual(
    idiomSkillFileNames.map((name) => `idiom/${name}`).sort(),
  );
  for (const name of idiomSkillFileNames) {
    const bytes = await read(root, `.agents/skills/idiom/${name}`);
    expect(await base(root, `idiom/${name}`)).toBe(bytes);
    expect(record.files[`idiom/${name}`]).toEqual({
      version: IDIOM_VERSION,
      digest: digest(bytes),
    });
  }
  const before = await tree(root);
  expect(
    (await initProject({ project: root, yes: true })).unchanged,
  ).toHaveLength(9 + idiomSkillFileNames.length);
  expect(await tree(root)).toEqual(before);
});
test("init never fabricates a baseline from customized bytes or refreshes older provenance", async () => {
  const root = await temporary();
  await initProject({ project: root, yes: true });
  const record = await metadata(root);
  record.files["idiom/SKILL.md"].version = "0.0.1";
  await put(root, manifestPath, JSON.stringify(record));
  const original = await read(root, manifestPath);
  await put(root, ".agents/skills/idiom/SKILL.md", "custom skill");
  await initProject({ project: root, yes: true });
  expect(await read(root, manifestPath)).toBe(original);
  const legacy = await temporary();
  await put(legacy, ".agents/skills/idiom/SKILL.md", "custom");
  await initProject({ project: legacy, yes: true });
  expect((await tree(legacy))[manifestPath]).toBeUndefined();
});
test("gate wiring records pristine provenance only for the verifier skill it installs", async () => {
  const root = await temporary();
  await put(root, "autobuild.toml", "[verify]\nsteps=[]\n");
  await initProject({
    project: root,
    confirm: async (request) => request.kind === "apply-wiring",
    write: () => {},
  });
  // The agent gate recipe runs the shared idiom-verify skill, so consenting to
  // gate wiring installs it; its record describes the bytes actually written.
  const files = (await metadata(root)).files;
  expect(Object.keys(files).sort()).toEqual(
    [
      "idiom-verify/SKILL.md",
      ...idiomSkillFileNames.map((name) => `idiom/${name}`),
    ].sort(),
  );
  const skill = (await tree(root))[".agents/skills/idiom-verify/SKILL.md"];
  expect(skill).toContain("name: idiom-verify");
  expect(files["idiom-verify/SKILL.md"]?.digest).toBe(
    digest(skill?.replace(/^file:/, "") ?? ""),
  );
});
test.each([".agents", ".agents/skills/.idiom-pristine"])(
  "init does not follow %s symlinks",
  async (path) => {
    const root = await temporary();
    const outside = await temporary();
    await put(outside, "sentinel", "unchanged");
    if (path.includes(".idiom-pristine")) {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(join(root, ".agents/skills"), { recursive: true });
    }
    await symlink(outside, join(root, path));
    const before = await tree(outside);
    await initProject({ project: root, yes: true });
    expect(await tree(outside)).toEqual(before);
  },
);
test("offline catalog blobs have exact digests, tag provenance and absence-aware file maps", async () => {
  const history = await readHistory();
  expect(history.schema).toBe(1);
  expect(history.releases).toHaveLength(34);
  expect(history.releases[0]).toMatchObject({
    version: "0.0.1",
    tag: "v0.0.1",
  });
  expect(history.releases.at(-1)?.version).toBe("0.27.0");
  const blobs = new Set<string>();
  for (const release of history.releases) {
    expect(release.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(release.tagObject).toMatch(/^[a-f0-9]{40}$/);
    for (const hash of Object.values(release.files)) {
      const content = await readFile(
        join(templatesDirectory(), "skill-history/blobs", `${hash}.md`),
        "utf8",
      );
      expect(digest(content)).toBe(hash);
      blobs.add(`${hash}.md`);
    }
  }
  expect(
    new Set(await readdir(join(templatesDirectory(), "skill-history/blobs"))),
  ).toEqual(blobs);
  expect(
    history.releases[0]?.files["ab-verify-idiom/SKILL.md"],
  ).toBeUndefined();
  // 0.21.0 renamed the verifier skill; the catalog keeps each release's own path.
  expect(
    history.releases.find((release) => release.version === "0.20.0")?.files[
      "ab-verify-idiom/SKILL.md"
    ],
  ).toBeDefined();
  expect(
    history.releases.at(-1)?.files["ab-verify-idiom/SKILL.md"],
  ).toBeUndefined();
  expect(history.releases.at(-1)?.files["idiom-verify/SKILL.md"]).toBeDefined();
  // Releases before the split list only the files they shipped.
  const idiomFiles = (version: string) =>
    Object.keys(
      history.releases.find((release) => release.version === version)?.files ??
        {},
    ).filter((path) => path.startsWith("idiom/"));
  expect(idiomFiles("0.25.1")).toEqual(["idiom/SKILL.md", "idiom/init.md"]);
  // 0.26.0 split the skill into a floor and per-task references.
  expect(idiomFiles("0.26.0")).toEqual([
    "idiom/SKILL.md",
    "idiom/init.md",
    "idiom/floor.md",
    "idiom/references/common.md",
    "idiom/references/brief.md",
    "idiom/references/start.md",
    "idiom/references/build.md",
    "idiom/references/check.md",
    "idiom/references/fix.md",
    "idiom/references/verify.md",
    "idiom/references/steer.md",
    "idiom/references/explore.md",
    "idiom/references/autobuild.md",
    "idiom/references/decisions.md",
  ]);
  // Pinned fixture from v0.0.1; protects against cataloguing today's bytes as history.
  expect(history.releases[0]?.files["idiom/SKILL.md"]).toBe(
    "e0de111da6a429fb795b56e52d768b022bea2983983e9283f4879b2cf4469f82",
  );
});

test("init preserves foreign verifier identity and symlinked discovery ancestors", async () => {
  const root = await temporary();
  const outside = await temporary();
  await put(
    root,
    "autobuild.toml",
    '[commands]\ntest="true"\n[verify]\nsteps=["test"]\n[verify.test]\nkind="check"\ncommand="test"\n',
  );
  const { skill } = await import("./skill-support.js");
  await put(
    root,
    ".agents/skills/ab-verify-idiom/SKILL.md",
    skill("foreign\n", "someone-else"),
  );
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(root, ".claude"));
  await symlink(outside, join(root, ".claude/skills"));
  await put(outside, "sentinel", "private");
  const before = await tree(outside);
  const result = await initProject({
    project: root,
    confirm: async (request) => request.kind === "offer-autobuild-wiring",
    write: () => {},
  });
  expect(result.autobuild.kind).toBe("manual");
  expect(await tree(outside)).toEqual(before);
  expect(await read(root, ".agents/skills/ab-verify-idiom/SKILL.md")).toContain(
    "someone-else",
  );
});

test("a protected Idiom canonical directory cannot block the gate", async () => {
  const root = await temporary();
  const outside = await temporary();
  await put(outside, "SKILL.md", "foreign sentinel");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(root, ".agents/skills"), { recursive: true });
  await symlink(outside, join(root, ".agents/skills/idiom"));
  await put(
    root,
    "autobuild.toml",
    '[commands]\ntest="true"\n[verify]\nsteps=["test"]\n[verify.test]\nkind="check"\ncommand="test"\n',
  );
  const result = await initProject({
    project: root,
    confirm: async (request) => request.kind === "apply-wiring",
    write: () => {},
  });
  expect(result.autobuild.kind).toBe("applied");
  expect(await read(root, "autobuild.toml")).toContain("idiom-check");
  expect(await read(outside, "SKILL.md")).toBe("foreign sentinel");
});

test("protected pristine bookkeeping reports separately without inflating init result counts", async () => {
  const root = await temporary();
  const outside = await temporary();
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(root, ".agents/skills"), { recursive: true });
  await symlink(outside, join(root, ".agents/skills/.idiom-pristine"));
  const result = await initProject({ project: root, yes: true });
  expect(result.created).toHaveLength(9 + idiomSkillFileNames.length);
  expect(result.skipped).toEqual([]);
  expect(result.skillWarnings).toHaveLength(1);
  const { initSummaryLines } = await import("../src/commands/init.js");
  expect(initSummaryLines(result).join("\n")).toContain(
    "Pristine records for idiom could not be seeded",
  );
});
