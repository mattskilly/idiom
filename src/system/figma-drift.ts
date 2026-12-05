import { canonicalColor } from "../checks/shared.js";
import { fetchFigmaVariables } from "../design/figma/cache.js";
import { type FigmaDependencies, figmaGet } from "../design/figma/client.js";
import { figmaFileSchema } from "../design/figma/types.js";
import { parseFigmaUrl } from "../design/figma/url.js";
import type { Project } from "../schemas/project.js";
import { latestDriftFacts, type SystemDependencies } from "./collect.js";
import type { DriftFact } from "./drift.js";
import {
  type FigmaSourceRecord,
  figmaTokenDigest,
  figmaVariablesPrefix,
  figmaVariableTokens,
} from "./learn/figma.js";
import type { DesignToken, TokenKind } from "./learn/schema.js";

export type FigmaTokenChange = {
  change: "changed" | "added" | "removed";
  name: string;
  key: string;
  theme?: string | undefined;
  kind: TokenKind;
  old?: string | undefined;
  new?: string | undefined;
  /** Rendered uses of the old value in the latest complete capture; absent when not measurable. */
  uses?: number | undefined;
};
export type FigmaDriftCheck =
  | { status: "skipped"; fileKey: string; source: string; note: string }
  | { status: "current"; fileKey: string; source: string; version: string }
  | {
      status: "drifted";
      fileKey: string;
      source: string;
      learnedVersion: string;
      version: string;
      changes: FigmaTokenChange[];
      runId?: string | undefined;
      question: string;
      command: string;
    };

const QUESTION_ITEMS = 6;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const label = (c: FigmaTokenChange) =>
  `${c.name}${c.theme ? ` (${c.theme})` : ""}`;

/** The design-system question for one drifted Figma file. */
export function figmaDriftQuestion(changes: FigmaTokenChange[]): string {
  const items = changes.map((c) =>
    c.change === "added"
      ? `new: ${label(c)} = ${c.new}`
      : c.change === "removed"
        ? `removed: ${label(c)}`
        : `${label(c)}: ${c.old} → ${c.new}${
            c.uses === undefined
              ? ""
              : `, ${plural(c.uses, "rendered use")} of the old value`
          }`,
  );
  const shown = items.slice(0, QUESTION_ITEMS);
  if (items.length > QUESTION_ITEMS)
    shown.push(`…and ${items.length - QUESTION_ITEMS} more`);
  return `Figma changed ${plural(changes.length, "token")} since you learned them (${shown.join("; ")})`;
}

const px = (value: string) =>
  /^-?\d+(?:\.\d+)?px$/.test(value.trim())
    ? Number.parseFloat(value)
    : undefined;

/** Rendered uses of a token's old value; undefined for kinds that are not measured. */
export function countOldValueUses(
  change: Pick<FigmaTokenChange, "kind" | "old" | "theme">,
  facts: DriftFact[],
): number | undefined {
  if (change.old === undefined || change.kind === "other") return undefined;
  const old = change.old;
  const inScope = (fact: DriftFact) =>
    change.theme === undefined ||
    fact.theme === change.theme ||
    (fact.theme === undefined &&
      change.theme === "dark" &&
      fact.scheme === "dark");
  let matches: (fact: DriftFact) => boolean;
  if (change.kind === "color") {
    const target = canonicalColor(old);
    if (target === undefined) return undefined;
    matches = (fact) => canonicalColor(fact.value) === target;
  } else {
    const target = px(old);
    if (target === undefined) return undefined;
    matches = (fact) => px(fact.value) === target;
  }
  return facts
    .filter((f) => f.kind === change.kind && inScope(f) && matches(f))
    .reduce((sum, f) => sum + f.count, 0);
}

function diffTokens(
  learned: DesignToken[],
  current: DesignToken[],
): FigmaTokenChange[] {
  const slot = (t: DesignToken) =>
    JSON.stringify([t.source.key, t.theme ?? null]);
  const before = new Map(learned.map((t) => [slot(t), t]));
  const after = new Map(current.map((t) => [slot(t), t]));
  const base = (t: DesignToken) => ({
    name: t.name,
    key: t.source.key,
    ...(t.theme === undefined ? {} : { theme: t.theme }),
    kind: t.kind,
  });
  const changes: FigmaTokenChange[] = [];
  for (const [id, token] of after) {
    const prior = before.get(id);
    if (!prior)
      changes.push({ change: "added", ...base(token), new: token.value });
    else if (prior.value !== token.value || prior.kind !== token.kind)
      changes.push({
        change: "changed",
        ...base(token),
        old: prior.value,
        new: token.value,
      });
  }
  for (const [id, token] of before)
    if (!after.has(id))
      changes.push({ change: "removed", ...base(token), old: token.value });
  return changes;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Compares each Figma file recorded in `design.sources` against its current
 * variables. Never throws: no token, no network or any API failure becomes a
 * `skipped` entry with a note.
 */
export async function checkFigmaDrift(
  projectDirectory: string,
  project: Project,
  options: {
    figma?: FigmaDependencies | undefined;
    system?: SystemDependencies | undefined;
  } = {},
): Promise<FigmaDriftCheck[]> {
  const sources = (project.design.sources ?? []).filter(
    (s): s is FigmaSourceRecord => s.kind === "figma",
  );
  const deps = options.figma ?? {};
  const checks: FigmaDriftCheck[] = [];
  for (const source of sources) {
    const where = { fileKey: source.fileKey, source: source.source };
    const skip = (why: string): FigmaDriftCheck => ({
      status: "skipped",
      ...where,
      note: `Figma drift not checked for ${source.source}: ${why}`,
    });
    if (!(deps.env ?? process.env).FIGMA_TOKEN?.trim()) {
      checks.push(skip("FIGMA_TOKEN is not set"));
      continue;
    }
    try {
      const key = encodeURIComponent(source.fileKey);
      const { version } = figmaFileSchema.parse(
        await figmaGet(`/v1/files/${key}?depth=1`, deps),
      );
      if (version === source.version) {
        checks.push({ status: "current", ...where, version });
        continue;
      }
      const ref = parseFigmaUrl(source.source) ?? {
        fileKey: source.fileKey,
        url: source.source,
      };
      const fetched = await fetchFigmaVariables(
        { ...ref, fileKey: source.fileKey, version },
        { projectDirectory, deps },
      );
      const { tokens } = figmaVariableTokens(fetched.variables, "figma");
      const prefix = figmaVariablesPrefix(source.fileKey);
      const changes =
        figmaTokenDigest(tokens) === source.digest
          ? []
          : diffTokens(
              (project.design.tokens ?? []).filter((t) =>
                t.source.path.startsWith(prefix),
              ),
              tokens,
            );
      if (!changes.length) {
        checks.push({ status: "current", ...where, version });
        continue;
      }
      checks.push({
        status: "drifted",
        ...where,
        learnedVersion: source.version,
        version,
        changes,
        question: "",
        command: `idiom system --learn ${source.source} --refresh-design`,
      });
    } catch (error) {
      checks.push(skip(message(error)));
    }
  }
  const drifted = checks.filter(
    (c): c is Extract<FigmaDriftCheck, { status: "drifted" }> =>
      c.status === "drifted",
  );
  if (drifted.length) {
    let evidence: Awaited<ReturnType<typeof latestDriftFacts>>;
    try {
      evidence = await latestDriftFacts({
        project: projectDirectory,
        dependencies: options.system,
      });
    } catch {}
    for (const check of drifted) {
      if (evidence) {
        check.runId = evidence.runId;
        for (const change of check.changes) {
          if (change.change !== "changed") continue;
          const uses = countOldValueUses(change, evidence.facts);
          if (uses !== undefined) change.uses = uses;
        }
      }
      check.question = figmaDriftQuestion(check.changes);
    }
  }
  return checks;
}

/** Advisory lines shared by nightly and doctor. */
export function renderFigmaDrift(
  checks: FigmaDriftCheck[] | undefined,
  options: { includeCurrent?: boolean } = {},
): string[] {
  const lines: string[] = [];
  for (const check of checks ?? [])
    if (check.status === "skipped") lines.push(`note: ${check.note}`);
    else if (check.status === "current") {
      if (options.includeCurrent)
        lines.push(
          `Figma ${check.fileKey}: current (version ${check.version})`,
        );
    } else {
      lines.push(
        `design system question: ${check.question}`,
        `  update: ${check.command} (previews the diff and asks before applying)`,
      );
      if (check.runId && check.changes.some((c) => c.uses !== undefined))
        lines.push(`  rendered uses counted in run ${check.runId}`);
    }
  return lines;
}
