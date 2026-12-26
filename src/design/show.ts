/**
 * `idiom design show`: a state's intended designs, rendered for an agent that
 * cannot open the design file. No app server starts and no check runs.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { z } from "zod";
import { createBrowserLauncher } from "../capture/browser.js";
import { selectViewports, stateViewports } from "../capture/resolve.js";
import type {
  BrowserLauncher,
  BrowserSession,
  FlowState,
  SelectedViewport,
} from "../capture/types.js";
import { IdiomError, RunFailure } from "../errors.js";
import { designSourceLabel, designViewSuffix } from "../schemas/design.js";
import type { ColorScheme } from "../schemas/project.js";
import { validateProject } from "../validation.js";
import { IDIOM_VERSION } from "../version.js";
import {
  captureDesign,
  type DesignLoader,
  type FigmaCaptureOptions,
  figmaFrameLoader,
} from "./capture.js";
import {
  type DesignControl,
  type DesignControls,
  designControlSchema,
} from "./controls.js";
import { captureFigmaDesign, frameWidth } from "./figma/capture.js";
import {
  designReferences,
  type ResolvedDesignRef,
  selectDesignViewport,
} from "./references.js";
import { designRenderProblems, unexemptedRenderProblem } from "./render.js";
import { resolveDesignSource } from "./source.js";
import type { DesignDescriptor } from "./types.js";

type DesignKind = NonNullable<DesignDescriptor["resolved"]>["kind"];

export type ShownReference = {
  name: string;
  /** The declared source with its query and hash, as reports print it. */
  source: string;
  kind: DesignKind;
  /** The folder the board is served from; null for a URL or live site. */
  renderRoot: string | null;
  /** The HTML entry or image file. */
  entry?: string | undefined;
  /** How many web steps reach the view. */
  steps?: number | undefined;
  viewport: { name: string; width: number; height: number };
  colorScheme: ColorScheme;
  image: string;
  rendered: "now" | "reused";
  controls: DesignControl[];
  controlsOmitted?: number | undefined;
  /** Why this kind of reference lists no controls. */
  controlsNote?: string | undefined;
};
export type ShownDesign = {
  state: string;
  flow: string;
  references: ShownReference[];
};
export type ShowDesignDependencies = {
  browserLauncher?: BrowserLauncher | undefined;
  figma?: FigmaCaptureOptions["deps"] | undefined;
};

/** Past this many files, an edit to a file other than the entry can be missed. */
const FINGERPRINT_FILES = 2000;

const renderRecordSchema = z
  .object({
    version: z.literal(1),
    key: z.string(),
    controls: z.array(designControlSchema),
    omitted: z.number().int().nonnegative(),
  })
  .strict();

const sha256 = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
/** A failure headline is one line; browser errors append a call log. */
const firstLine = (text: string) => text.split(/\r?\n/)[0]?.trim() ?? "";
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Everything a render depends on; an equal key means an equal board. */
export function designRenderKey(input: {
  idiomVersion: string;
  reference: Pick<ResolvedDesignRef, "source" | "query" | "hash" | "steps">;
  viewport: Pick<SelectedViewport, "name" | "width" | "height">;
  colorScheme: ColorScheme;
  /** Settings that change the page, its image or whether it rendered. */
  capture: unknown;
  allowConsole: readonly string[];
  /** How the board names its components (`design.componentMarkers`). */
  componentMarkers?: unknown;
  fingerprint: string;
}): string {
  const { reference, viewport } = input;
  return sha256(
    JSON.stringify([
      input.idiomVersion,
      [reference.source, reference.query, reference.hash, reference.steps],
      viewport,
      input.colorScheme,
      input.capture,
      input.allowConsole,
      input.componentMarkers,
      input.fingerprint,
    ]),
  );
}

/** Size and mtime of each file the board could load, and the entry's bytes. */
async function folderFingerprint(entry: string): Promise<string> {
  const root = dirname(entry);
  const files: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : 1));
    for (const item of entries) {
      if (files.length >= FINGERPRINT_FILES) return;
      const path = join(directory, item.name);
      if (item.isDirectory()) {
        if (item.name === "node_modules" || item.name.startsWith(".")) continue;
        await walk(path).catch(() => undefined);
        continue;
      }
      // A link's target can be edited without the link changing.
      const info = await stat(path).catch(() => undefined);
      if (info?.isFile())
        files.push(
          `${relative(root, path).split(sep).join("/")}\0${info.size}\0${info.mtimeMs}`,
        );
    }
  };
  await walk(root);
  return sha256([sha256(await readFile(entry)), ...files].join("\n"));
}

type Location = {
  kind: DesignKind;
  renderRoot: string | null;
  entry?: string | undefined;
  /** Absent when the source cannot be known to be unchanged. */
  fingerprint?: string | undefined;
};

async function locate(
  reference: ResolvedDesignRef,
  projectDirectory: string,
  figma: DesignLoader,
): Promise<Location> {
  if (reference.figma) {
    const frame = await figma(designSourceLabel(reference.source));
    return {
      kind: "figma",
      renderRoot: frame.cacheDirectory,
      fingerprint: frame.meta.version,
    };
  }
  // Resolved by the capture path's own rules, then closed: it is not opened here.
  const source = await resolveDesignSource(reference.source, projectDirectory);
  await source.close();
  const { kind, entry, sha256: digest } = source.provenance;
  if (entry === undefined) return { kind, renderRoot: null };
  return {
    kind,
    renderRoot: dirname(entry),
    entry,
    fingerprint: digest ?? (await folderFingerprint(entry)),
  };
}

async function readRender(
  directory: string,
  key: string,
): Promise<DesignControls | undefined> {
  try {
    if (!(await stat(join(directory, "board.png"))).isFile()) return undefined;
    const record = renderRecordSchema.parse(
      JSON.parse(await readFile(join(directory, "show.json"), "utf8")),
    );
    return record.key === key ? record : undefined;
  } catch {
    // Unreadable or absent: not rendered yet.
    return undefined;
  }
}

async function replaceFile(path: string, content: string | Buffer) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Finds an authored state across the project's flows. */
async function findState(options: {
  state: string;
  flow?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
}) {
  const validated = await validateProject(options);
  const matches = validated.flows
    .filter(({ flow }) => !options.flow || flow.id === options.flow)
    .flatMap(({ flow }) =>
      flow.states
        .filter(({ id }) => id === options.state)
        .map((state) => ({ flow, state: state as FlowState })),
    );
  const [match, ...others] = matches;
  if (match === undefined || others.length > 0)
    throw new IdiomError(
      match === undefined
        ? `No state ${options.state}${options.flow === undefined ? "" : ` in flow ${options.flow}`}.`
        : `State ${options.state} is ambiguous; use --flow <id>.`,
    );
  return { ...match, ...validated };
}

export async function showDesign(options: {
  state: string;
  flow?: string | undefined;
  viewport?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  dependencies?: ShowDesignDependencies | undefined;
}): Promise<ShownDesign> {
  const { flow, state, project, projectDirectory } = await findState(options);
  const flowViewports = selectViewports(project, flow);
  const viewports = [...project.viewports, ...flowViewports];
  const viewportNamed = (name: string): SelectedViewport => {
    const found = viewports.find((viewport) => viewport.name === name);
    if (found === undefined)
      throw new IdiomError(`Unknown project viewport ${JSON.stringify(name)}.`);
    return found;
  };
  if (options.viewport !== undefined) viewportNamed(options.viewport);

  const figma = figmaFrameLoader({
    projectDirectory,
    deps: options.dependencies?.figma,
  });
  const renders = join(projectDirectory, ".idiom", "designs", "rendered");
  let browser: BrowserSession | undefined;
  const openBrowser = async () => {
    browser ??= await (
      options.dependencies?.browserLauncher ?? createBrowserLauncher()
    )();
    return browser;
  };

  const show = async (
    reference: ResolvedDesignRef,
  ): Promise<ShownReference> => {
    const failed = (cause: string) =>
      new RunFailure({
        stage: "capture",
        cause: "design-render",
        headline: `design show: ${flow.id}/${state.id} reference ${reference.name} did not render: ${firstLine(cause)}`,
        hint: `Fix the board so it loads, then run idiom design show ${state.id} --flow ${flow.id} again.`,
      });
    let location: Location;
    let viewportName = options.viewport ?? reference.viewport;
    try {
      location = await locate(reference, projectDirectory, figma);
      if (reference.figma)
        viewportName ??= selectDesignViewport(
          reference,
          frameWidth(await figma(designSourceLabel(reference.source))),
          project.viewports,
        );
    } catch (error) {
      throw failed(messageOf(error));
    }
    viewportName ??= (
      stateViewports(flowViewports, state)[0] ?? project.viewports[0]
    )?.name;
    if (viewportName === undefined)
      throw new IdiomError("The project declares no viewport.");
    const viewport = viewportNamed(viewportName);
    const colorScheme = reference.colorScheme ?? project.capture.colorScheme;
    const directory = join(
      renders,
      flow.id,
      state.id,
      reference.name,
      viewport.name,
    );
    const image = join(directory, "board.png");
    const allowConsole = project.checks.designDrift?.allowConsole ?? [];
    const key =
      location.fingerprint === undefined
        ? undefined
        : designRenderKey({
            idiomVersion: IDIOM_VERSION,
            reference,
            viewport,
            colorScheme,
            capture: project.capture,
            allowConsole,
            componentMarkers: project.design.componentMarkers,
            fingerprint: location.fingerprint,
          });
    const describe = (
      kind: DesignKind,
      rendered: ShownReference["rendered"],
      found: DesignControls,
    ): ShownReference => ({
      name: reference.name,
      source: designSourceLabel(reference.source) + designViewSuffix(reference),
      kind,
      renderRoot: location.renderRoot,
      ...(location.entry === undefined ? {} : { entry: location.entry }),
      ...(reference.steps === undefined
        ? {}
        : { steps: reference.steps.length }),
      viewport: {
        name: viewport.name,
        width: viewport.width,
        height: viewport.height,
      },
      colorScheme,
      image,
      rendered,
      controls: found.controls,
      ...(found.omitted === 0 ? {} : { controlsOmitted: found.omitted }),
      ...(kind === "image" || kind === "figma"
        ? { controlsNote: "control facts need an HTML board" }
        : {}),
    });

    const kept =
      key === undefined ? undefined : await readRender(directory, key);
    if (kept !== undefined) return describe(location.kind, "reused", kept);

    const captured = reference.figma
      ? await captureFigmaDesign({
          source: designSourceLabel(reference.source),
          name: reference.name,
          frame: figma(designSourceLabel(reference.source)),
          projectDirectory,
          viewport,
        })
      : await captureDesign({
          source: reference.source,
          view: reference,
          steps: reference.steps,
          controls: location.kind !== "image",
          appState: state,
          directory: projectDirectory,
          project,
          viewport,
          colorScheme,
          browser: await openBrowser(),
        });
    const { result } = captured;
    const kind = captured.resolved?.kind ?? location.kind;
    // A failed step or script explains a failed capture better than its message.
    const problem = unexemptedRenderProblem(
      { renderProblems: designRenderProblems(result?.console ?? [], kind) },
      allowConsole,
    );
    if (problem !== undefined) throw failed(problem.cause);
    if (captured.failure !== undefined || !result?.ok)
      throw failed(captured.failure ?? "the capture returned no page");
    const found = result.designControls ?? { controls: [], omitted: 0 };

    await mkdir(directory, { recursive: true });
    // The directory ignores itself, so no project needs an upgrade for it.
    await writeFile(join(renders, ".gitignore"), "*\n");
    await replaceFile(image, result.screenshot);
    await replaceFile(
      join(directory, "show.json"),
      `${JSON.stringify({ version: 1, key: key ?? "", ...found }, null, 2)}\n`,
    );
    return describe(kind, "now", found);
  };

  try {
    const references: ShownReference[] = [];
    for (const reference of designReferences(state))
      references.push(await show(reference));
    return { state: state.id, flow: flow.id, references };
  } finally {
    await browser?.close();
  }
}
