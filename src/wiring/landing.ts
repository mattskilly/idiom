import { parse } from "smol-toml";
import { autobuildKeySchema, noAutobuild2Form } from "../autobuild/schema.js";
import type { AutobuildFeatures } from "../autobuild/version.js";
import { isValidAutobuildPath, structuralMask } from "../autobuild/wiring.js";
import { markedBlock, markers, newlineOf, sectionSpan } from "./sections.js";
import { sameToml } from "./toml.js";
import type { Writer } from "./types.js";

export const LANDING_REASON =
  "Tickets labelled design-review wait for a person before merging.";
export const DEPRECATED_LANDING_REASON =
  "Your other rules use the deprecated `[[landing]]` spelling; run `ab upgrade` to rename them.";

/** Autobuild 1.1 renamed `[[landing]]` to `[[merge]]`; the old key is an alias. */
export type MergeRuleKey = "merge" | "landing";
export type LandingOptions = {
  /** From the installed Autobuild; absent means unknown (legacy output). */
  features?: AutobuildFeatures | undefined;
  /** The project's UI globs, for `paths` on Autobuild 1.8+. */
  uiGlobs?: readonly string[] | undefined;
};

const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Date);

/** The rules declared under one key, or a thrown reason for unsupported shapes. */
function rulesOf(document: Record<string, unknown>, key: MergeRuleKey) {
  const rules = document[key];
  if (rules !== undefined && !Array.isArray(rules))
    throw new Error(
      `Unsupported ${key} syntax; add a [[${key}]] design-review consent rule manually before other rules`,
    );
  return (rules ?? []) as unknown[];
}

/** An effective design-review consent rule (any `paths`/`within` scope). */
export function isDesignReviewRule(value: unknown): boolean {
  return (
    isTable(value) &&
    value.label === "design-review" &&
    value.mode === "consent" &&
    value.from === undefined &&
    value.into === undefined
  );
}

export function landingWriter(
  source: string,
  options: LandingOptions = {},
): Writer {
  if (autobuildKeySchema(source) === "2.x")
    throw new Error(noAutobuild2Form("autobuild-landing"));
  const features = options.features;
  const original = parse(source);
  const owned = sectionSpan(source, markers("autobuild-landing"));
  const clean = owned
    ? source.slice(0, owned.start) +
      source.slice(owned.end).replace(/^\r?\n/, "")
    : source;
  const document = parse(clean);
  const merge = rulesOf(document, "merge");
  const landing = rulesOf(document, "landing");
  if (document.merge !== undefined && document.landing !== undefined)
    throw new Error(
      "Both [[merge]] and [[landing]] rules are declared, which Autobuild rejects; run ab upgrade, then rerun idiom init --wire",
    );
  // Hand-written rules are never renamed: Idiom follows the key the file uses.
  const key: MergeRuleKey =
    document.merge !== undefined
      ? "merge"
      : document.landing !== undefined
        ? "landing"
        : features?.mergeRules
          ? "merge"
          : "landing";
  const rules = key === "merge" ? merge : landing;
  const other: MergeRuleKey = key === "merge" ? "landing" : "merge";
  const mask = structuralMask(clean);
  const headers = [
    ...mask.matchAll(
      new RegExp(`^[\\t ]*\\[\\[${key}\\]\\][\\t ]*\\r?$`, "gm"),
    ),
  ];
  if (rules.length !== headers.length)
    throw new Error(
      `Inline/quoted ${key} arrays require a manual [[${key}]] addition before other rules`,
    );
  const notes: string[] = [];
  if (features?.mergeRules && key === "landing" && landing.length)
    notes.push(DEPRECATED_LANDING_REASON);
  // An unowned equivalent is effective only before any rule that could match its label.
  for (const value of rules) {
    if (!isTable(value)) break;
    if (isDesignReviewRule(value))
      return {
        candidate: owned ? clean : source,
        reason: [
          `${LANDING_REASON} Existing effective rule retained without adopting it.`,
          ...notes,
        ].join(" "),
      };
    if (value.label === undefined || value.label === "design-review") break;
  }
  const globs = options.uiGlobs ?? [];
  let paths: readonly string[] | undefined;
  if (globs.length) {
    if (key === "landing" && features?.mergePaths)
      notes.push(
        "UI paths need the [[merge]] spelling, so the rule covers every path.",
      );
    else if (key === "merge" && features?.mergePaths) {
      if (globs.every(isValidAutobuildPath)) paths = globs;
      else
        notes.push(
          "The UI globs are not valid Autobuild paths, so the rule covers every path.",
        );
    } else if (features?.known)
      notes.push(
        "Autobuild before 1.8 has no merge-rule paths, so the rule covers every path.",
      );
  }
  if (paths)
    notes.unshift(
      "Scoped to the project's UI globs: a design-review ticket that touches none of them falls through to the next rule.",
    );
  const newline = newlineOf(source);
  const position = headers[0]?.index ?? clean.length;
  const prefix = clean.slice(0, position);
  const block = markedBlock(
    "autobuild-landing",
    [
      `[[${key}]]`,
      'label = "design-review"',
      'mode = "consent"',
      ...(paths
        ? [`paths = [${paths.map((path) => JSON.stringify(path)).join(", ")}]`]
        : []),
    ].join("\n"),
    newline,
  );
  // Appended after other tables, the block is set off by a blank line.
  const separator = !prefix.length
    ? ""
    : !prefix.endsWith("\n")
      ? newline + newline
      : position === clean.length && !/\r?\n\r?\n$/.test(prefix)
        ? newline
        : "";
  const candidate =
    prefix + separator + block + newline + clean.slice(position);
  const result = parse(candidate);
  const { [key]: _old, ...rest } = document;
  const { [key]: resultRules, ...resultRest } = result;
  const expected = {
    label: "design-review",
    mode: "consent",
    ...(paths ? { paths: [...paths] } : {}),
  };
  if (
    !sameToml(rest, resultRest) ||
    result[other] !== undefined ||
    !Array.isArray(resultRules) ||
    !sameToml(resultRules[0], expected) ||
    !sameToml(resultRules.slice(1), rules)
  )
    throw new Error(
      "Merge-rule edit would change unrelated configuration; add the rule manually",
    );
  const reason = [LANDING_REASON, ...notes].join(" ");
  if (owned && sameToml(original, result) && source === candidate)
    return { candidate: source, reason };
  return { candidate, reason };
}
