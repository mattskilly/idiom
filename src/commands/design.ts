import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { DesignControl, DesignControlOption } from "../design/controls.js";
import {
  type ShowDesignDependencies,
  type ShownDesign,
  type ShownReference,
  showDesign,
} from "../design/show.js";
import { IdiomError, RunFailure } from "../errors.js";
import { designSourceSchema, designStepsSchema } from "../schemas/design.js";
import { flowSchema } from "../schemas/flow.js";
import { issueLines, validateProject } from "../validation.js";

/** A `design add --steps` file: a JSON array of web steps, kept as authored. */
export async function readDesignSteps(
  path: string,
  cwd = process.cwd(),
): Promise<unknown[]> {
  let steps: unknown;
  try {
    steps = JSON.parse(await readFile(resolve(cwd, path), "utf8"));
  } catch (error) {
    throw new IdiomError(
      `Could not read design steps from ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = designStepsSchema.safeParse(steps);
  if (!parsed.success)
    throw new IdiomError(issueLines(path, parsed.error.issues));
  return steps as unknown[];
}

export async function addDesignCommand(options: {
  state: string;
  source: string;
  /** Upsert this named entry into an array of references. */
  name?: string | undefined;
  viewport?: string | undefined;
  /** The board's URL query and hash, without the leading `?` and `#`. */
  query?: string | undefined;
  hash?: string | undefined;
  /** Web steps as authored; see `readDesignSteps`. */
  steps?: unknown[] | undefined;
  flow?: string | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
}): Promise<{ file: string; changed: boolean; source: string }> {
  const source = designSourceSchema.parse(options.source),
    cwd = resolve(options.cwd ?? process.cwd());
  const validated = await validateProject(options);
  const records = validated.flows
    .filter(({ flow }) => !options.flow || flow.id === options.flow)
    .filter(({ flow }) =>
      flow.states.some((state) => state.id === options.state),
    );
  const candidates: Array<{
    file: string;
    raw: Record<string, unknown>;
    state: Record<string, unknown>;
  }> = [];
  for (const { file } of records) {
    const raw = JSON.parse(await readFile(file, "utf8")) as Record<
      string,
      unknown
    >;
    const states = Array.isArray(raw.states)
      ? (raw.states as Record<string, unknown>[])
      : [];
    for (const state of states)
      if (state.id === options.state) candidates.push({ file, raw, state });
  }
  if (candidates.length !== 1)
    throw new IdiomError(
      candidates.length
        ? `State ${options.state} is ambiguous; use --flow <id>.`
        : `No authored state ${options.state}; declare an explicit state for generated pages/routes/combinations.`,
    );
  const entry = candidates[0];
  if (!entry) throw new IdiomError("State not found");
  let stored = source;
  if (!/^https?:/i.test(source)) {
    const absolute = resolve(cwd, source),
      local = relative(validated.projectDirectory, absolute);
    stored =
      !isAbsolute(local) && local !== ".." && !local.startsWith(`..${sep}`)
        ? local.split(sep).join("/") || "."
        : absolute;
  }
  if (
    options.viewport !== undefined &&
    !validated.project.viewports.some((v) => v.name === options.viewport)
  )
    throw new IdiomError(
      `Unknown project viewport ${JSON.stringify(options.viewport)}.`,
    );
  const { name, viewport, query, hash, steps } = options;
  // JSON drops the options that were not given.
  const reference = JSON.parse(
    JSON.stringify({ source: stored, name, viewport, query, hash, steps }),
  ) as Record<string, unknown>;
  const declaration =
    name !== undefined
      ? upsert(entry.state.design, reference)
      : Object.keys(reference).length === 1
        ? stored
        : reference;
  if (JSON.stringify(entry.state.design) === JSON.stringify(declaration))
    return { file: entry.file, changed: false, source: stored };
  entry.state.design = declaration;
  const parsed = flowSchema.safeParse(entry.raw);
  if (!parsed.success)
    throw new IdiomError(
      issueLines(
        relative(validated.projectDirectory, entry.file),
        parsed.error.issues,
      ),
    );
  const temporary = `${entry.file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(entry.raw, null, 2)}\n`, {
      flag: "wx",
    });
    await rename(temporary, entry.file);
  } finally {
    await rm(temporary, { force: true });
  }
  return { file: entry.file, changed: true, source: stored };
}

/** Replace the same-named entry or append; a bare string becomes `{ source }`. */
function upsert(current: unknown, entry: Record<string, unknown>): unknown[] {
  const entries = (
    Array.isArray(current) ? current : current === undefined ? [] : [current]
  ).map((item) => (typeof item === "string" ? { source: item } : item));
  const index = entries.findIndex(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { name?: unknown }).name === entry.name,
  );
  if (index >= 0) entries[index] = entry;
  else entries.push(entry);
  return entries;
}

function controlFacts(control: DesignControl | DesignControlOption): string {
  const { name, text, tooltip, icon, iconSize, component, variant, size } =
    control;
  return [
    `${control.role}${name === "" ? "" : ` ${JSON.stringify(name)}`}`,
    ...(text === undefined || text === name
      ? []
      : [`text ${JSON.stringify(text)}`]),
    ...(tooltip === undefined ? [] : [`tooltip ${JSON.stringify(tooltip)}`]),
    ...(icon === undefined && iconSize === undefined
      ? []
      : [
          `icon${icon === undefined ? "" : ` ${icon}`}${iconSize === undefined ? "" : ` ${iconSize.width}×${iconSize.height}`}`,
        ]),
    ...(component === undefined
      ? []
      : [
          `component ${component}${variant === undefined ? "" : `, variant ${variant}`}${size === undefined ? "" : `, size ${size}`}`,
        ]),
    ...("selected" in control && control.selected ? ["selected"] : []),
  ].join(" · ");
}

function controlLines(reference: ShownReference): string[] {
  if (reference.controlsNote !== undefined)
    return [`  controls: ${reference.controlsNote}`];
  if (reference.controls.length === 0) return ["  controls: none found"];
  return [
    "  controls:",
    ...reference.controls.flatMap((control, index) => [
      `    ${index + 1}. ${controlFacts(control)}${control.options === undefined ? "" : `, ${control.options.length} ${control.options.length === 1 ? "option" : "options"}`}`,
      ...(control.options ?? []).map(
        (option) => `       - ${controlFacts(option)}`,
      ),
    ]),
    ...(reference.controlsOmitted === undefined
      ? []
      : [`    (${reference.controlsOmitted} more not listed)`]),
  ];
}

/** What `idiom design show` prints without `--json`. */
export function formatDesignShow(shown: ShownDesign): string {
  const { flow, state } = shown;
  if (shown.references.length === 0)
    return `no design attached to ${flow}/${state}\nAttach one: idiom design add ${state} <board> --flow ${flow}`;
  return [
    `Design for ${flow}/${state}`,
    ...shown.references.flatMap((reference) => {
      const { steps, viewport, entry } = reference;
      const view = /[?#].*$/.exec(reference.source)?.[0] ?? "";
      return [
        `${reference.name}: ${reference.source}${steps === undefined ? "" : ` (${steps} ${steps === 1 ? "step" : "steps"})`}`,
        ...(reference.renderRoot === null
          ? []
          : [`  renders from: ${reference.renderRoot}`]),
        ...(entry === undefined ? [] : [`  open: ${basename(entry)}${view}`]),
        `  viewport: ${viewport.name} ${viewport.width}x${viewport.height}, ${reference.colorScheme}`,
        `  image: ${reference.image} (${reference.rendered === "now" ? "rendered now" : "reused"})`,
        ...controlLines(reference),
      ];
    }),
    `Compare this state: idiom check ${flow} --states ${state}`,
  ].join("\n");
}

export async function showDesignCommand(options: {
  state: string;
  flow?: string | undefined;
  viewport?: string | undefined;
  /** Fail when the state has no design. */
  require?: boolean | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  dependencies?: ShowDesignDependencies | undefined;
}): Promise<{ result: ShownDesign; text: string }> {
  const result = await showDesign(options);
  if (options.require && result.references.length === 0)
    throw new RunFailure({
      stage: "preflight",
      cause: "no-design",
      headline: `no design attached to ${result.flow}/${result.state}`,
      hint: `idiom design add ${result.state} <board> --flow ${result.flow}`,
    });
  return { result, text: formatDesignShow(result) };
}
