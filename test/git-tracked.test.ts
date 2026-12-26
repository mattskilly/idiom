import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { gitTracked } from "../src/changed/tracked.js";
import { commit, git } from "./baseline-support.js";

test("tracked files and the directories holding them, each path on its own", async () => {
  const root = await mkdtemp(join(tmpdir(), "idiom-git-tracked-"));
  try {
    const [file, held, untracked, outside] = [
      join(root, "[a].json"),
      join(root, "studio.pixels"),
      join(root, "a.json"),
      join(tmpdir(), "idiom-elsewhere.json"),
    ];
    const paths = [file, held, untracked, outside];
    await mkdir(held);
    await writeFile(file, "");
    await writeFile(join(held, "one.png"), "");
    expect(await gitTracked(root, paths)).toEqual(new Set());
    await git(root, "init", "-q", "-b", "main");
    await commit(root, "tracked");
    await writeFile(untracked, "");
    expect(await gitTracked(root, paths)).toEqual(new Set([file, held]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
