import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  readReviewShortcuts,
  userPreferencesFile,
  writeReviewShortcuts,
} from "../src/report/review-preferences.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

test("the preference file is per user: XDG, then APPDATA on Windows, then ~/.config", () => {
  expect(userPreferencesFile({ XDG_CONFIG_HOME: "/x" }, "linux", "/h")).toBe(
    join("/x", "idiom", "preferences.json"),
  );
  expect(userPreferencesFile({ APPDATA: "/a" }, "win32", "/h")).toBe(
    join("/a", "idiom", "preferences.json"),
  );
  expect(userPreferencesFile({ APPDATA: "/a" }, "darwin", "/h")).toBe(
    join("/h", ".config", "idiom", "preferences.json"),
  );
});

test("shortcuts read as on unless the file says off, and a broken file never fails", async () => {
  const directory = await mkdtemp(join(tmpdir(), "idiom-preferences-"));
  directories.push(directory);
  const file = join(directory, "nested", "preferences.json");
  expect(await readReviewShortcuts(file)).toBe(true);
  for (const text of ["not json", "[]", '{"review":"off"}', '{"review":{}}']) {
    await writeReviewShortcuts(file, true);
    await writeFile(file, text);
    expect(await readReviewShortcuts(file)).toBe(true);
  }
  await writeReviewShortcuts(file, false);
  expect(await readReviewShortcuts(file)).toBe(false);
  await writeReviewShortcuts(file, true);
  expect(await readReviewShortcuts(file)).toBe(true);
});
