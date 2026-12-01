import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { idiomSkillTemplateFiles } from "./check-plugins.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// The template keeps init.md and floor.md beside the router and task manuals
// under references/; the portable layout puts every support file under
// references/. Only those locations differ, so each rewrite is explicit and
// must apply, keeping the finite output map reviewable and stable.
// Each plugin root carries an identical copy: skills/idiom for the portable
// and Codex plugin, plugins/claude/skills/idiom for the Claude plugin.
const rewrite = (text, path, from, to) => {
  if (!text.includes(from))
    throw new Error(`Canonical skill ${path} lacks ${from}`);
  return text.replaceAll(from, to);
};

const relocated = {
  "references/start.md": [["[init](../init.md)", "[init](init.md)"]],
  "references/common.md": [
    ["`../init.md` relative to this file", "`init.md` beside this file"],
  ],
  "references/build.md": [
    ["`../floor.md` relative to this file", "`floor.md` beside this file"],
  ],
};

export async function renderSkill() {
  const read = (path) => readFile(join(root, "templates/idiom", path), "utf8");
  const source = await read("SKILL.md");
  const boundary = source.indexOf("\n---\n", 4);
  if (!source.startsWith("---\n") || boundary < 0)
    throw new Error("Canonical skill has no frontmatter");
  const router = rewrite(
    source,
    "SKILL.md",
    "[init.md](init.md)",
    "[references/init.md](references/init.md)",
  );
  const support = {
    "references/init.md": await read("init.md"),
    "references/floor.md": await read("floor.md"),
  };
  for (const path of idiomSkillTemplateFiles) {
    if (!path.startsWith("references/")) continue;
    let text = await read(path);
    for (const [from, to] of relocated[path] ?? [])
      text = rewrite(text, path, from, to);
    support[path] = text;
  }
  const files = {};
  for (const base of ["skills/idiom", "plugins/claude/skills/idiom"]) {
    files[`${base}/SKILL.md`] = router;
    for (const [path, text] of Object.entries(support))
      files[`${base}/${path}`] = text;
  }
  return files;
}

async function main() {
  if (process.argv.slice(2).some((arg) => arg !== "--check"))
    throw new Error("usage: generate-skill.mjs [--check]");
  const check = process.argv.includes("--check");
  for (const [path, content] of Object.entries(await renderSkill())) {
    if (check) {
      const actual = await readFile(join(root, path), "utf8").catch((error) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (actual !== content) {
        console.error(
          `Portable skill drift: ${path}; run bun run generate:skill`,
        );
        process.exitCode = 1;
      }
    } else {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
  }
}

if (
  process.argv[1] &&
  (await realpath(resolve(process.argv[1]))) === fileURLToPath(import.meta.url)
)
  await main();
