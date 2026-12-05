import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export type StorybookProposal = {
  content: string;
  mode: "staticDir" | "url";
  /** How to have the Storybook ready before checking. */
  note: string;
};

const isDirectory = (path: string) =>
  stat(path).then(
    (entry) => entry.isDirectory(),
    () => false,
  );

/** The port a `storybook dev` script listens on; 6006 when it names none. */
export function storybookScriptPort(script: string | undefined): number {
  const match = script?.match(/(?:^|\s)(?:-p|--port)(?:\s+|=)(\d{2,5})\b/);
  const port = match === undefined || match === null ? 6006 : Number(match[1]);
  return port > 0 && port < 65536 ? port : 6006;
}

/**
 * A `components` flow over the project's Storybook when `.storybook/`
 * exists: the built `storybook-static/` when present, else the URL the
 * `storybook` script serves.
 */
export async function proposeStorybookFlow(
  projectDirectory: string,
  options: { surface?: string | undefined } = {},
): Promise<StorybookProposal | undefined> {
  if (!(await isDirectory(join(projectDirectory, ".storybook"))))
    return undefined;
  let scripts: Record<string, unknown> = {};
  try {
    const manifest = JSON.parse(
      await readFile(join(projectDirectory, "package.json"), "utf8"),
    ) as { scripts?: unknown };
    if (
      typeof manifest.scripts === "object" &&
      manifest.scripts !== null &&
      !Array.isArray(manifest.scripts)
    )
      scripts = manifest.scripts as Record<string, unknown>;
  } catch {
    // No or unreadable package.json: defaults below.
  }
  const script = (name: string) =>
    typeof scripts[name] === "string" ? (scripts[name] as string) : undefined;
  const built = await isDirectory(join(projectDirectory, "storybook-static"));
  const mode = built ? "staticDir" : "url";
  const target = built
    ? { kind: "storybook", staticDir: "storybook-static" }
    : {
        kind: "storybook",
        url: `http://localhost:${storybookScriptPort(script("storybook"))}`,
      };
  const note = built
    ? `Rebuild it with ${script("build-storybook") === undefined ? "storybook build" : "npm run build-storybook"} before checking.`
    : `Start it with ${script("storybook") === undefined ? "storybook dev" : "npm run storybook"} before checking.`;
  const manifest = {
    id: "components",
    title: "Components",
    ...(options.surface === undefined ? {} : { surface: options.surface }),
    intent: ["Every component story meets the design system"],
    setup: [],
    target,
  };
  return { content: `${JSON.stringify(manifest, null, 2)}\n`, mode, note };
}
