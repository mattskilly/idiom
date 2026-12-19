import { readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { displayPath } from "../baseline/summary.js";
import { IdiomError } from "../errors.js";
import { basisDescription } from "../findings/presentation.js";
import { runNamesNewestFirst } from "../maintainer-report/collect.js";
import {
  findOptionalProjectDirectory,
  resolveProjectArgument,
} from "../project.js";
import { resolveRun } from "../report/stored-run.js";
import { isSimpleRunId } from "../review/artifacts.js";
import { type Finding, findingSchema } from "../schemas/finding.js";
import type { RatingAnswer } from "../schemas/rating.js";
import { notPersonMessage, personAtTerminal } from "./person.js";
import { ratingKey, ratingsPath, readRatings, recordRating } from "./store.js";

export type RateKey = RatingAnswer | "skip" | "quit";

/** One key press to an action; undefined = ignore it and wait again. */
export function rateKey(key: string): RateKey | undefined {
  // Ctrl-C, Ctrl-D and end of input quit; what was rated stays rated.
  if (key === "" || key === "\u0003" || key === "\u0004") return "quit";
  switch (key.toLowerCase()) {
    case "y":
      return "real";
    case "n":
      return "wrong";
    case "u":
      return "unsure";
    case "s":
      return "skip";
    case "q":
      return "quit";
    default:
      return undefined;
  }
}

export type RateRun = {
  /** Where ratings are stored: the project, else the invoking directory. */
  home: string;
  runId: string;
  runDirectory: string;
  findings: Finding[];
};

async function readFindings(
  runDirectory: string,
): Promise<Finding[] | undefined> {
  let items: unknown;
  try {
    items = JSON.parse(
      await readFile(join(runDirectory, "findings.json"), "utf8"),
    );
  } catch {
    return undefined;
  }
  if (!Array.isArray(items)) return undefined;
  return items.flatMap((item) => {
    const parsed = findingSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (value) => value.isDirectory(),
    () => false,
  );
}

/**
 * The run to rate: the named one, or the newest with a readable
 * `findings.json`. Inside a project that is `.idiom/reports`; elsewhere it is
 * `idiom-quick-reports`, so a quick run can be rated too.
 */
export async function resolveRateRun(options: {
  project?: string | undefined;
  cwd: string;
  runId?: string | undefined;
}): Promise<RateRun> {
  const start = resolveProjectArgument(options.project, options.cwd);
  const project = await findOptionalProjectDirectory(start);
  const home = project ?? start;
  const root =
    project === undefined
      ? join(home, "idiom-quick-reports")
      : join(home, ".idiom", "reports");
  if (options.runId !== undefined) {
    const simple = isSimpleRunId(options.runId);
    // A run kept from a build worktree comes after this checkout's own.
    const stored =
      simple && project !== undefined
        ? await resolveRun(project, options.runId)
        : undefined;
    const candidates = [
      ...(simple ? [join(root, options.runId)] : []),
      ...(stored?.kept === undefined ? [] : [stored.kept.runDirectory]),
      resolve(options.cwd, options.runId),
    ];
    for (const runDirectory of candidates) {
      if (!(await isDirectory(runDirectory))) continue;
      const findings = await readFindings(runDirectory);
      if (findings === undefined) continue;
      return { home, runId: basename(runDirectory), runDirectory, findings };
    }
    throw new IdiomError(
      `no run ${JSON.stringify(options.runId)} with a readable findings.json under ${displayPath(options.cwd, root)} or at that path`,
    );
  }
  for (const name of await runNamesNewestFirst(root)) {
    const runDirectory = join(root, name);
    const findings = await readFindings(runDirectory);
    // The default skips empty runs: a multi-flow check stores one per flow.
    if (findings !== undefined && findings.length > 0)
      return { home, runId: name, runDirectory, findings };
  }
  throw new IdiomError(
    "no run with findings to rate; run idiom check, review or quick first",
  );
}

const clip = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
};

function evidencePath(finding: Finding, run: RateRun, cwd: string): string {
  const screenshot =
    finding.evidence.screenshots.find((path) => path.includes("/crops/")) ??
    finding.evidence.screenshots[0];
  return displayPath(
    cwd,
    resolve(run.runDirectory, screenshot ?? "report.html"),
  );
}

/**
 * Why Idiom reported it: the finding's basis, without its summary when that
 * only repeats the explanation already shown as What.
 */
export function whyText(finding: Finding): string {
  const description = basisDescription(finding);
  const details = finding.basisDetails;
  if (
    details === undefined ||
    clip(details.summary) !== clip(finding.explanation)
  )
    return description;
  if (details.kind === "judged")
    return `judged: model critique${details.confidence === undefined ? "" : ` (stated confidence ${details.confidence})`}`;
  return description.replace(` — ${details.summary}`, "");
}

/** The block shown for one finding, before its prompt. */
export function findingBlock(options: {
  finding: Finding;
  index: number;
  total: number;
  run: RateRun;
  cwd: string;
  previous?: RatingAnswer | undefined;
}): string[] {
  const { finding } = options;
  return [
    `[${options.index + 1}/${options.total}] ${finding.severity.toUpperCase()}  ${finding.rule ?? finding.category}  — ${finding.flow}/${finding.state}/${finding.viewport}`,
    `  What: ${clip(finding.explanation)}`,
    `  Why:  ${clip(whyText(finding))}`,
    `  Evidence: ${evidencePath(finding, options.run, options.cwd)}`,
    ...(options.previous === undefined
      ? []
      : [`  Previously rated: ${options.previous}`]),
  ];
}

export const RATE_PROMPT =
  "  Real problem? [y] real  [n] wrong  [u] unsure  [s] skip  [q] quit ";

export type RateDependencies = {
  stdinIsTTY?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /** Resolves one key press; "" means end of input. */
  readKey?: (() => Promise<string>) | undefined;
  /** Raw output: the prompt and its answer share a line. */
  write?: ((text: string) => void) | undefined;
  now?: (() => Date) | undefined;
};

/** One key press per entry: escape sequences (arrows, function keys) stay whole. */
export function splitKeys(chunk: string): string[] {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC starts a key sequence.
  return chunk.match(/\u001b(?:\[[0-9;]*[A-Za-z~]|O[A-Za-z])?|[\s\S]/gu) ?? [];
}

/**
 * A reader of single keys in raw mode that always restores the terminal.
 * Keys arriving together (typed ahead or pasted) are queued, never dropped.
 */
export function terminalKeyReader(
  stdin: NodeJS.ReadStream = process.stdin,
): () => Promise<string> {
  const queued: string[] = [];
  return () => {
    const next = queued.shift();
    if (next !== undefined) return Promise.resolve(next);
    return new Promise((done) => {
      const wasRaw = stdin.isRaw === true;
      const finish = (keys: string[]) => {
        stdin.off("data", onData);
        stdin.off("end", onEnd);
        try {
          stdin.setRawMode?.(wasRaw);
        } catch {}
        stdin.pause();
        const [first = "", ...rest] = keys;
        queued.push(...rest);
        done(first);
      };
      const onData = (chunk: Buffer | string) =>
        finish(
          splitKeys(typeof chunk === "string" ? chunk : chunk.toString("utf8")),
        );
      const onEnd = () => finish([""]);
      try {
        stdin.setRawMode?.(true);
      } catch {}
      stdin.on("data", onData);
      stdin.once("end", onEnd);
      stdin.resume();
    });
  };
}

export type RateSummary = {
  runId: string;
  rated: { real: number; wrong: number; unsure: number };
  skipped: number;
  notReached: number;
  path: string;
};

/**
 * `idiom rate`: walks a run's findings, one key each, recording every answer
 * before the next finding is shown. Refuses unless a person is at a terminal.
 */
export async function rateRun(options: {
  project?: string | undefined;
  cwd: string;
  runId?: string | undefined;
  dependencies?: RateDependencies | undefined;
}): Promise<RateSummary> {
  const deps = options.dependencies ?? {};
  // First, before any file is read, and whatever reader is supplied.
  const check = await personAtTerminal({
    stdinIsTTY: deps.stdinIsTTY ?? process.stdin.isTTY === true,
    env: deps.env ?? process.env,
    cwd: options.cwd,
    projectDirectory: options.project,
  });
  if (!check.person) throw new IdiomError(notPersonMessage(check));
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const readKey = deps.readKey ?? terminalKeyReader();
  const now = deps.now ?? (() => new Date());
  const run = await resolveRateRun(options);
  const path = displayPath(options.cwd, ratingsPath(run.home));
  const summary: RateSummary = {
    runId: run.runId,
    rated: { real: 0, wrong: 0, unsure: 0 },
    skipped: 0,
    notReached: 0,
    path,
  };
  if (run.findings.length === 0) {
    write(`Run ${run.runId} has no findings to rate.\n`);
    return summary;
  }
  const { ratings, skipped } = await readRatings(run.home);
  if (skipped > 0)
    write(
      `note: ${skipped} unreadable line${skipped === 1 ? "" : "s"} in ${path} kept as is\n`,
    );
  const previous = new Map(
    ratings.map((rating) => [ratingKey(rating.finding), rating.answer]),
  );
  write(`Rating ${run.findings.length} finding(s) from run ${run.runId}\n`);
  for (const [index, finding] of run.findings.entries()) {
    const key = ratingKey(finding);
    write(
      `\n${findingBlock({
        finding,
        index,
        total: run.findings.length,
        run,
        cwd: options.cwd,
        previous: previous.get(key),
      }).join("\n")}\n${RATE_PROMPT}`,
    );
    let action: RateKey | undefined;
    while (action === undefined) action = rateKey(await readKey());
    write(`${action}\n`);
    if (action === "quit") {
      summary.notReached = run.findings.length - index;
      break;
    }
    if (action === "skip") {
      summary.skipped += 1;
      continue;
    }
    await recordRating(run.home, {
      version: 1,
      finding: { id: finding.id, fingerprint: finding.fingerprint },
      ...(finding.rule === undefined ? {} : { rule: finding.rule }),
      runId: run.runId,
      answer: action,
      at: now().toISOString(),
      rater: "person",
    });
    previous.set(key, action);
    summary.rated[action] += 1;
  }
  const { real, wrong, unsure } = summary.rated;
  const count = real + wrong + unsure;
  write(
    `\nRated ${count} (${real} real, ${wrong} wrong, ${unsure} unsure), skipped ${summary.skipped}, ${summary.notReached} not reached${count === 0 ? "" : ` — ${path} (commit it)`}.\n`,
  );
  return summary;
}
