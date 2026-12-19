// `idiom init --from-playwright`: propose flows from the project's Playwright
// tests, show the diff, and write only with confirmation or --yes.
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Confirmation } from "../confirmation.js";
import { IdiomError, setupRefusal } from "../errors.js";
import {
  type PlaywrightFlowProposal,
  proposePlaywrightFlows,
  runDiscovery,
} from "../playwright/discover.js";
import type { Discovery } from "../playwright/reporter.js";
import { loadProjectContext } from "../validation.js";

export type InitFromPlaywrightResult = {
  proposal: PlaywrightFlowProposal;
  written: string[];
};

async function readExisting(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function existingFlows(directory: string): Promise<Map<string, string>> {
  const flows = new Map<string, string>();
  const names = await readdir(directory).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const text = await readExisting(join(directory, name));
    if (text !== undefined) flows.set(name.slice(0, -".json".length), text);
  }
  return flows;
}

export async function initFromPlaywright(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  yes?: boolean | undefined;
  surface?: string | undefined;
  confirm?: Confirmation | undefined;
  write: (line: string) => void;
  discover?:
    | ((options: {
        projectDirectory: string;
        write: (text: string) => void;
      }) => Promise<Discovery>)
    | undefined;
}): Promise<InitFromPlaywrightResult> {
  const { write } = options;
  let context: Awaited<ReturnType<typeof loadProjectContext>>;
  try {
    context = await loadProjectContext({
      project: options.project,
      cwd: options.cwd,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new IdiomError(`${message}\nrun idiom init first`);
  }
  const { projectDirectory } = context;
  const flowsDirectory = join(projectDirectory, ".idiom", "flows");
  const discovery = await (options.discover ?? runDiscovery)({
    projectDirectory,
    write: (text) => process.stderr.write(text),
  });
  const proposal = proposePlaywrightFlows({
    context,
    discovery,
    surface: options.surface,
    existing: await existingFlows(flowsDirectory),
  });
  for (const failure of proposal.failures)
    write(`Failed: ${failure.test} — ${failure.error}`);
  for (const skipped of proposal.skipped)
    write(
      skipped.reason === "no-page"
        ? `Skipped ${skipped.file}:${skipped.line} (${skipped.title}): the test has no page`
        : `Skipped ${skipped.file}:${skipped.line} (${skipped.title}): import { test, expect } from "@mattskilly/idiom/playwright" to include these`,
    );
  for (const note of proposal.notes) write(note);
  const result: InitFromPlaywrightResult = { proposal, written: [] };
  if (proposal.files.length === 0) {
    write(
      discovery.checkpoints.length === 0
        ? "No checkpoints found: add test.step, toHaveScreenshot or toPassIdiom to tests that import from @mattskilly/idiom/playwright."
        : "Flows are up to date with your Playwright tests.",
    );
    return result;
  }
  for (const file of proposal.files) {
    write(file.diff);
    write(file.validation.message);
  }
  const invalid = proposal.files.filter((file) => !file.validation.ok);
  if (invalid.length > 0)
    throw new IdiomError(
      `Nothing written: ${invalid.map((file) => file.displayPath).join(", ")} ${invalid.length === 1 ? "does" : "do"} not validate.`,
    );
  const count = proposal.files.length;
  let apply = options.yes === true;
  if (!apply) {
    // No confirmation means no terminal to ask on.
    if (options.confirm === undefined) {
      write("Nothing written; rerun with --yes to apply.");
      return result;
    }
    apply = await options.confirm({
      kind: "apply-playwright-flows",
      prompt: `Write ${count} flow file${count === 1 ? "" : "s"}? [y/N] `,
      path: ".idiom/flows",
      diff: proposal.files.map((file) => file.diff).join("\n"),
    });
    if (!apply) {
      write("Nothing written.");
      return result;
    }
  }
  await mkdir(flowsDirectory, { recursive: true });
  for (const directory of [".idiom", ".idiom/flows"]) {
    const entry = await lstat(join(projectDirectory, directory));
    if (!entry.isDirectory() || entry.isSymbolicLink())
      throw setupRefusal(
        "protected-path",
        `${directory} must be a regular directory for flow generation`,
        "replace it with a regular directory (not a symlink), then rerun idiom init --from-playwright",
      );
  }
  for (const file of proposal.files)
    if ((await readExisting(file.file)) !== file.before)
      throw setupRefusal(
        "changed-after-confirmation",
        `${file.displayPath} changed after confirmation`,
        "rerun idiom init --from-playwright to review the current file",
      );
  for (const file of proposal.files) {
    await writeFile(file.file, file.after, "utf8");
    result.written.push(file.displayPath);
  }
  const first = proposal.files[0]?.displayPath.replace(
    /^\.idiom\/flows\/(.*)\.json$/,
    "$1",
  );
  write(`Wrote ${result.written.join(", ")} — next: idiom check ${first}`);
  return result;
}
