import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * The per-user Idiom preference file: `$XDG_CONFIG_HOME/idiom/preferences.json`,
 * `%APPDATA%\idiom\preferences.json` on Windows, else
 * `~/.config/idiom/preferences.json`. It lives outside every project and every
 * browser origin, so a choice made in one review session holds in the next.
 */
export function userPreferencesFile(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const appData = env.APPDATA?.trim();
  const root =
    xdg !== undefined && xdg !== ""
      ? xdg
      : platform === "win32" && appData !== undefined && appData !== ""
        ? appData
        : join(home, ".config");
  return join(root, "idiom", "preferences.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readPreferences(file: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Whether the review page's single-key shortcuts are on: on unless the file says `review.shortcuts: false`. */
export async function readReviewShortcuts(file: string): Promise<boolean> {
  const review = (await readPreferences(file)).review;
  return !(isRecord(review) && review.shortcuts === false);
}

/** Saves the shortcuts choice, keeping every other key in the file. */
export async function writeReviewShortcuts(
  file: string,
  on: boolean,
): Promise<void> {
  const preferences = await readPreferences(file);
  const review = isRecord(preferences.review) ? preferences.review : {};
  preferences.review = { ...review, shortcuts: on };
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(preferences, null, 2)}\n`);
  await rename(temporary, file);
}
