import { defaultChecksSettings } from "../schemas/project.js";
import type { FindingSeverity } from "../schemas/severity.js";
import {
  claimCore,
  claimTokens,
  copyElements,
  isYear,
  normalizeClaim,
  placeholderPatterns,
  placeholderTexts,
  populationWords,
} from "./page-content.js";
import { isVisuallyHidden, skipped, unavailable, verify } from "./shared.js";
import type {
  ChecksConfig,
  DeterministicCheck,
  FindingCandidate,
  ObservedElementV2,
} from "./types.js";

const RULE = "idiom:invented-content";

export const inventedContentKinds = [
  "stock-person",
  "stock-company",
  "stock-address",
  "stock-phone",
  "example-email",
  "social-proof",
  "star-rating",
  "round-metrics",
  "repeated-metrics",
  "leftover-marker",
] as const;

export type InventedContentKind = (typeof inventedContentKinds)[number];

export type InventedContentPattern = {
  kind: InventedContentKind;
  matched: string;
};

export type InventedContentMatch = {
  element: ObservedElementV2;
  patterns: InventedContentPattern[];
};

/** Letters and digits on neither side: a whole-word match in any script. */
const word = (body: string, flags = "u") =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, flags);

/** Stock names from templates and textbooks, matched case-sensitively. */
export const stockPeople = [
  "John Doe",
  "Jane Doe",
  "John Smith",
  "Jane Smith",
  "Joe Bloggs",
  "John Appleseed",
  "Max Mustermann",
  "Erika Mustermann",
  "Foo Bar",
  "Firstname Lastname",
  "First Last",
];

/** Fictional and template companies, matched case-sensitively. */
export const stockCompanies = [
  "Acme(?:\\s+(?:Inc|Corp|Corporation|Co)\\b\\.?)?",
  "Globex",
  "Initech",
  "Hooli",
  "Contoso",
  "Fabrikam",
  "Northwind",
  "Umbrella Corp(?:oration)?",
  "Pied Piper",
  "Dunder Mifflin",
  "Vandelay Industries",
  "Stark Industries",
  "Wayne Enterprises",
  "Example (?:Company|Corp|Inc)",
  "Your Company",
];

/** Domains reserved for examples or used as template filler. */
export const exampleEmailDomains = [
  "example\\.(?:com|org|net)",
  "test\\.com",
  "domain\\.com",
  "email\\.com",
  "yourcompany\\.com",
  "company\\.com",
];

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const personPattern = word(stockPeople.map(escapeRegExp).join("|"));
const companyPattern = word(stockCompanies.join("|"));
const addressPatterns = [
  word(
    "(?:123|1234)\\s+(?:Main|Elm|Fake|Any|Example|Sample)\\s+(?:St|Street|Ave|Avenue|Rd|Road)\\.?",
    "iu",
  ),
  word("Anytown", "iu"),
];
const sep = "[\\s.\\-]?";
const phonePatterns = [
  // Any North American shape whose exchange is the fictional 555.
  new RegExp(
    `(?<![\\d])(?:\\+?1${sep})?(?:\\(\\d{3}\\)|\\d{3})${sep}555${sep}\\d{4}(?![\\d])`,
  ),
  new RegExp(`(?<![\\d])(?:\\(123\\)|123)${sep}456${sep}7890(?![\\d])`),
  new RegExp(`(?<![\\d])(?:\\(000\\)|000)${sep}000${sep}0000(?![\\d])`),
];
const emailPattern = new RegExp(
  `[\\w.+-]+@(?:${exampleEmailDomains.join("|")})(?![\\w.-]*\\w)`,
  "i",
);

const headcount = "\\d[\\d,.]*\\s?(?:\\+|k\\b\\+?|m\\b\\+?|million|thousand)";
const thousands = "\\d{1,3}(?:,\\d{3})+";
const socialProofPatterns = [
  new RegExp(
    `\\b(?:trusted|loved|used) by\\s+(?:over\\s+|more than\\s+)?(?:${headcount}|${thousands})`,
    "i",
  ),
  new RegExp(
    `\\bjoin\\s+(?:over\\s+|more than\\s+)?(?:${headcount}|${thousands})`,
    "i",
  ),
  new RegExp(
    `(?<![\\d.,])(?:\\d{1,3}(?:,000)+\\+|\\d+(?:\\.\\d+)?\\s?[km]\\+)\\s+(?:happy\\s+|satisfied\\s+|active\\s+)?(?:${populationWords})\\b`,
    "i",
  ),
];

const ratingContext = /\b(?:stars?|rating|rated|reviews?)\b|[★⭐]/i;
const starRatingPatterns: Array<{ pattern: RegExp; needsContext: boolean }> = [
  {
    pattern: /(?<![\d.])[0-5]\.\d{1,2}\s?(?:\/|out of)\s?5\b/i,
    needsContext: false,
  },
  { pattern: /(?<![\d.])[0-5]\s?(?:\/|out of)\s?5\b/i, needsContext: true },
  { pattern: /(?<![\d.])[0-5](?:\.\d{1,2})?\s?stars?\b/i, needsContext: false },
  { pattern: /[★⭐]{4,}/u, needsContext: false },
];

/** Phrase kinds read the element's whole text, but only on short elements. */
const MAX_PHRASE_TEXT = 200;
const MAX_STRIP_ITEM_TEXT = 40;
const MAX_MATCHED = 80;

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

const clip = (text: string) =>
  text.length <= MAX_MATCHED ? text : `${text.slice(0, MAX_MATCHED - 1)}…`;

const within = (path: string, ancestor: string) =>
  path === ancestor || path.startsWith(`${ancestor}/`);

const parentOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));

const pathHas = (path: string, tags: string[]) =>
  path
    .split("/")
    .some((segment) => tags.some((tag) => segment.startsWith(`${tag}[`)));

/**
 * Blank out project terms (proper nouns and glossary terms) so a declared
 * name never matches: "Acme" declared exempts "Acme Inc".
 */
export function maskProjectTerms(text: string, terms: string[]): string {
  let masked = text;
  for (const term of terms) {
    if (term.trim() === "") continue;
    masked = masked.replace(
      new RegExp(
        `(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`,
        "giu",
      ),
      (match) => " ".repeat(match.length),
    );
  }
  return masked;
}

function firstMatch(patterns: RegExp[], text: string): string | undefined {
  for (const pattern of patterns) {
    const found = pattern.exec(text)?.[0];
    if (found !== undefined && found.trim() !== "") return found.trim();
  }
  return undefined;
}

function leftoverMarker(text: string): string | undefined {
  if (placeholderTexts.has(text.toLowerCase())) return text;
  return firstMatch(placeholderPatterns, text);
}

function starRating(text: string): string | undefined {
  for (const { pattern, needsContext } of starRatingPatterns) {
    const found = pattern.exec(text)?.[0];
    if (found === undefined) continue;
    if (needsContext && !ratingContext.test(text.replace(found, " "))) continue;
    return found.trim();
  }
  return undefined;
}

/** Numbers at least 100 with at most two significant digits, or 100%. */
export function isRoundMetric(token: string): boolean {
  const normalized = claimCore(normalizeClaim(token))
    .replace(/^[$€£]/, "")
    .replace(/\+$/, "");
  if (normalized.endsWith("%")) return normalized === "100%";
  const unit = /(k|m|bn)$/.exec(normalized)?.[1];
  const digits =
    unit === undefined ? normalized : normalized.slice(0, -unit.length);
  if (!/^\d+(?:\.\d+)?$/.test(digits)) return false;
  const scale =
    unit === "k" ? 1e3 : unit === "m" ? 1e6 : unit === "bn" ? 1e9 : 1;
  const value = Math.round(Number(digits) * scale);
  if (!Number.isFinite(value) || value < 100) return false;
  const significant = String(value).replace(/0+$/, "");
  return significant.length <= 2;
}

export type InventedContentOptions = {
  /** Proper nouns and glossary terms that are never flagged. */
  exempt: string[];
  /** Kinds another rule already reports on this run. */
  skip: ReadonlySet<InventedContentKind>;
};

/** The first figure in a matched phrase, without separators. */
const figureOf = (matched: string) =>
  /\d[\d,.]*/.exec(matched)?.[0].replace(/[,.]/g, "");

/** Link text that asks the reader to act rather than pointing at a source. */
const callToAction =
  /^(?:start|get|try|sign|log|buy|book|join|download|install|subscribe|contact|request|schedule|create|claim|upgrade|order|shop|register|talk|see pricing|view pricing)\b/i;

/** Whether a link or citation can be the source of a claim it sits beside. */
function citesClaim(source: ObservedElementV2): boolean {
  if (source.tag === "cite") return true;
  const text = collapse(source.text);
  return text !== "" && !callToAction.test(text);
}

/**
 * The element's own text without mentions. A short quoted run inside a
 * longer unquoted sentence ("names such as \u201cJane Doe\u201d") is a mention,
 * not a claim. A wholly quoted element, or one inside a blockquote or q (a
 * testimonial), is judged as written.
 */
function mentionFree(element: ObservedElementV2): string {
  const segments = element.copyTextSegments;
  if (segments === undefined) return element.directText;
  if (pathHas(element.structuralPath, ["blockquote", "q"]))
    return element.directText;
  const unquoted = segments.filter((segment) => !segment.quoted);
  const speaks = unquoted.some((segment) => /[\p{L}\p{N}]/u.test(segment.text));
  if (!speaks || element.tag === "q" || element.tag === "blockquote")
    return element.directText;
  return unquoted.map((segment) => segment.text).join(" ");
}

const sourced = (element: ObservedElementV2) =>
  element.tag === "cite" ||
  (element.tag === "a" && (element.signals?.href ?? "") !== "");

/**
 * Invented specifics in rendered copy, one match per element. Pure over the
 * observed elements so it can be tested on synthetic captures.
 */
export function inventedContentMatches(
  elements: ObservedElementV2[],
  options: InventedContentOptions,
): InventedContentMatch[] {
  const visible = elements.filter(
    (element) => element.visible && !isVisuallyHidden(element),
  );
  const assumedRoots = elements
    .filter((element) => element.attributes["data-assumed"] !== undefined)
    .map((element) => element.structuralPath);
  const isAssumed = (path: string) =>
    assumedRoots.some((root) => within(path, root));
  const holdsAssumed = (path: string) =>
    assumedRoots.some((root) => within(root, path));
  const sourceElements = elements.filter(sourced);
  const isSourced = (element: ObservedElementV2, siblings: boolean) => {
    const path = element.structuralPath;
    const parent = parentOf(path);
    return sourceElements.some((source) => {
      const at = source.structuralPath;
      // The claim sits inside a link or citation.
      if (within(path, at)) return true;
      // A citation or link inside the claim sources it; a call to action
      // after the claim ("Start free") does not.
      if (within(at, path) && at !== path) return citesClaim(source);
      // A rating's source can sit beside it, as a direct sibling only.
      return (
        siblings &&
        parent !== "" &&
        parentOf(at) === parent &&
        citesClaim(source)
      );
    });
  };
  const skip = options.skip;
  const mask = (text: string) => maskProjectTerms(text, options.exempt);

  const byPath = new Map<string, InventedContentMatch>();
  const add = (element: ObservedElementV2, pattern: InventedContentPattern) => {
    const entry = byPath.get(element.structuralPath) ?? {
      element,
      patterns: [],
    };
    if (
      !entry.patterns.some(
        (other) =>
          other.kind === pattern.kind && other.matched === pattern.matched,
      )
    )
      entry.patterns.push({
        kind: pattern.kind,
        matched: clip(pattern.matched),
      });
    byPath.set(element.structuralPath, entry);
  };

  // Deepest first, so a phrase split across inline children reports once,
  // at the innermost element that holds it whole.
  const copy = copyElements(elements)
    .filter((element) => !isAssumed(element.structuralPath))
    .sort(
      (a, b) =>
        b.structuralPath.split("/").length - a.structuralPath.split("/").length,
    );
  const phraseHits: Array<{
    path: string;
    kind: InventedContentKind;
    matched: string;
  }> = [];
  for (const element of copy) {
    const full = mask(collapse(element.directText));
    const direct = mask(collapse(mentionFree(element)));
    const directKinds: Array<[InventedContentKind, string | undefined]> = [
      ["stock-person", personPattern.exec(direct)?.[0]],
      ["stock-company", companyPattern.exec(direct)?.[0]],
      ["stock-address", firstMatch(addressPatterns, direct)],
      ["stock-phone", firstMatch(phonePatterns, direct)],
      ["example-email", emailPattern.exec(direct)?.[0]],
      // A leftover marker is never a mention: quoted lorem is still lorem.
      ["leftover-marker", leftoverMarker(full)],
    ];
    for (const [kind, matched] of directKinds)
      if (matched !== undefined && !skip.has(kind))
        add(element, { kind, matched: matched.trim() });

    const whole = collapse(element.text);
    if (whole.length > MAX_PHRASE_TEXT || holdsAssumed(element.structuralPath))
      continue;
    const text = mask(whole);
    const phraseKinds: Array<[InventedContentKind, string | undefined]> = [
      ["social-proof", firstMatch(socialProofPatterns, text)],
      ["star-rating", starRating(text)],
    ];
    for (const [kind, matched] of phraseKinds) {
      if (matched === undefined || skip.has(kind)) continue;
      const path = element.structuralPath;
      if (
        phraseHits.some(
          (hit) =>
            hit.kind === kind &&
            within(hit.path, path) &&
            // The same phrase, or another pattern over the same figure
            // ("Trusted by 10,000+" around "10,000+ teams").
            (hit.matched === matched ||
              (figureOf(hit.matched) !== undefined &&
                figureOf(hit.matched) === figureOf(matched))),
        )
      )
        continue;
      phraseHits.push({ path, kind, matched });
      if (isSourced(element, kind === "star-rating")) continue;
      add(element, { kind, matched });
    }
  }

  if (!skip.has("round-metrics") || !skip.has("repeated-metrics"))
    for (const strip of statStrips(visible))
      if (
        !isAssumed(strip.parent.structuralPath) &&
        !strip.items.some((item) => holdsAssumed(item.element.structuralPath))
      ) {
        const values = strip.items.map((item) => item.token);
        const keys = strip.items.map((item) => repeatKey(item.token));
        const repeated = keys.some(
          (key, index) => key !== undefined && keys.indexOf(key) !== index,
        );
        // Real prices are round: a strip of plain amounts is a price list.
        const round =
          !values.some(plainCurrency) && values.every(isRoundMetric);
        const matched = values.join(", ");
        if (repeated && !skip.has("repeated-metrics"))
          add(strip.parent, { kind: "repeated-metrics", matched });
        else if (round && !skip.has("round-metrics"))
          add(strip.parent, { kind: "round-metrics", matched });
      }

  const order = new Map(
    elements.map((element, index) => [element.structuralPath, index]),
  );
  return [...byPath.values()].sort(
    (a, b) =>
      (order.get(a.element.structuralPath) ?? 0) -
      (order.get(b.element.structuralPath) ?? 0),
  );
}

type StatStrip = {
  parent: ObservedElementV2;
  items: Array<{ element: ObservedElementV2; token: string; bare: boolean }>;
};

/** Labels that make a figure a measure or a status, not a statistic. */
const measureWords =
  /^(?:ms|s|sec|secs|seconds?|min|mins|minutes?|hours?|h|px|em|rem|pt|kb|mb|gb|tb|ok|bad|server|not|found|error|weight|regular|medium|bold|light|thin|black|semibold)\b/i;

/**
 * The value a copied placeholder stat repeats, with its noun so "12 users"
 * and "12 members" differ; undefined for values real dashboards share:
 * zero, 0% and 100%, money, and small counts.
 */
function repeatKey(token: string): string | undefined {
  if (plainCurrency(token) || /^[$€£]/.test(token)) return undefined;
  const core = claimCore(normalizeClaim(token));
  const noun = collapse(token.toLowerCase().replace(/^[^\p{L}]*/u, ""));
  if (core.endsWith("%")) {
    const percent = Number(core.slice(0, -1));
    if (!Number.isFinite(percent) || percent <= 0 || percent >= 100)
      return undefined;
    return `${core}|${noun}`;
  }
  const unit = /(k|m|bn)\+?$/.exec(core)?.[1];
  const digits = core.replace(/(k|m|bn)?\+?$/, "");
  const scale =
    unit === "k" ? 1e3 : unit === "m" ? 1e6 : unit === "bn" ? 1e9 : 1;
  const value = Number(digits) * scale;
  if (!Number.isFinite(value) || value < 100) return undefined;
  return `${core}|${noun}`;
}

/** A plain amount of money ("$100"), the shape of a price, not a metric. */
const plainCurrency = (token: string) => /^[$€£]\s?\d[\d,.]*$/.test(token);

const stripExcluded = ["table", "form", "nav", "a", "button", "select"];

/**
 * Three or more sibling elements of one tag, each a short text holding
 * exactly one statistic: the "10k users · 500 teams · 99% uptime" strip.
 */
function statStrips(visible: ObservedElementV2[]): StatStrip[] {
  const byPath = new Map(
    visible.map((element) => [element.structuralPath, element]),
  );
  const children = new Map<string, ObservedElementV2[]>();
  for (const element of visible) {
    const parent = parentOf(element.structuralPath);
    children.set(parent, [...(children.get(parent) ?? []), element]);
  }
  /**
   * A bare figure counts as a stat only in a stat's shape: the item's whole
   * text ("500"), or a lone emphasised child beside a word label ("500"
   * over "Integrations"). Not a figure inside a label ("Regular 400"), a
   * status ("200 OK") or a measure ("100 ms").
   */
  const bareFigure = (
    element: ObservedElementV2,
    text: string,
  ): string | undefined => {
    const figures = [
      ...text.matchAll(/(?<![\p{L}\p{N}.,])\d[\d,.]*\+?(?![\p{L}\p{N}])/gu),
    ].map((match) => match[0].replace(/[.,]+$/, ""));
    if (figures.length !== 1) return undefined;
    const figure = figures[0] as string;
    if (text === figure) return figure;
    const label = collapse(text.replace(figure, " "));
    if (!/^\p{L}{3,}/u.test(label) || measureWords.test(label))
      return undefined;
    const own = (children.get(element.structuralPath) ?? []).filter(
      (child) => collapse(child.text) === figure,
    );
    return own.length === 1 && text.startsWith(figure) ? figure : undefined;
  };
  const groups = new Map<
    string,
    Array<{ element: ObservedElementV2; token: string; bare: boolean }>
  >();
  for (const element of visible) {
    const path = element.structuralPath;
    if (element.interactive || pathHas(path, stripExcluded)) continue;
    if (/(?:^|\/)(?:pre|code|kbd|samp|textarea)\[/.test(path)) continue;
    const text = collapse(element.text);
    if (text === "" || text.length > MAX_STRIP_ITEM_TEXT) continue;
    const claims = claimTokens(text);
    const bare = claims.length > 0 ? undefined : bareFigure(element, text);
    const tokens =
      claims.length > 0 ? claims : bare === undefined ? [] : [bare];
    if (tokens.length !== 1) continue;
    const token = tokens[0] as string;
    // A written year is four bare digits; "2,000" or "2k users" is a stat.
    if (/^\d{4}\+?$/.test(token) && isYear(claimCore(normalizeClaim(token))))
      continue;
    const key = `${parentOf(path)}\0${element.tag}`;
    const group = groups.get(key) ?? [];
    group.push({ element, token, bare: bare !== undefined });
    groups.set(key, group);
  }
  const strips: StatStrip[] = [];
  for (const [key, items] of groups) {
    if (items.length < 3) continue;
    // Small bare figures in a row are a scale or a list, not a stat strip.
    if (
      items.every(
        (item) => item.bare && Number(item.token.replace(/[,+]/g, "")) < 1000,
      )
    )
      continue;
    const parent = byPath.get(key.split("\0")[0] as string);
    if (parent === undefined) continue;
    strips.push({ parent, items });
  }
  return strips;
}

const reasons: Record<InventedContentKind, string> = {
  "stock-person": "a stock placeholder name",
  "stock-company": "a stock placeholder company",
  "stock-address": "a stock placeholder address",
  "stock-phone": "a placeholder phone number",
  "example-email": "a placeholder email address",
  "social-proof": "an unsourced social-proof claim",
  "star-rating": "a rating with no source",
  "round-metrics": "metrics that are all suspiciously round",
  "repeated-metrics": "the same metric repeated in one strip",
  "leftover-marker": "leftover placeholder text",
};

/**
 * Minor for every kind today. When surfaces gain kinds, a leftover marker on
 * a persuade surface becomes major here.
 */
export function severityFor(_kinds: InventedContentKind[]): FindingSeverity {
  return "minor";
}

/** The kinds another rule reports on this run, so the two never duplicate. */
export function pageReviewSkips(
  config: ChecksConfig,
): Set<InventedContentKind> {
  const skip = new Set<InventedContentKind>();
  if (config.page === undefined) return skip;
  skip.add("leftover-marker");
  if (config.page.brief !== undefined)
    for (const kind of [
      "social-proof",
      "star-rating",
      "round-metrics",
      "repeated-metrics",
    ] as const)
      skip.add(kind);
  return skip;
}

/**
 * Invented specifics: stock names, companies, addresses, phone numbers and
 * emails; unsourced social proof and ratings; round or repeated stat strips;
 * leftover template markers. Elements marked data-assumed are listed in the
 * report as assumed content instead.
 */
export const inventedContentCheck: DeterministicCheck = {
  id: "invented-content",
  run({ tuple, config }) {
    const settings =
      config.inventedContent ?? defaultChecksSettings.inventedContent;
    if (!settings.enabled) return skipped(this.id, "inventedContent");
    const observation = tuple.observations;
    if (observation === undefined)
      return unavailable(this.id, "observations.json is unavailable");
    if (observation.version !== 2)
      return unavailable(
        this.id,
        "observations predate selector marks (recapture)",
      );
    if (observation.assumedContent === undefined)
      return unavailable(
        this.id,
        "observations predate assumed-content marks (recapture)",
      );
    const exempt = [
      ...(config.copy.properNouns ?? []),
      ...config.copy.glossary.flatMap((entry) =>
        entry.preferred === undefined
          ? [entry.term]
          : [entry.term, entry.preferred],
      ),
    ];
    const skip = pageReviewSkips(config);
    const candidates: FindingCandidate[] = inventedContentMatches(
      observation.elements,
      { exempt, skip },
    ).map(({ element, patterns }) => {
      const kinds = patterns.map((pattern) => pattern.kind);
      const selector = element.selector;
      const shown = patterns
        .map((pattern) => `"${pattern.matched}" (${reasons[pattern.kind]})`)
        .join(", ");
      return {
        category: this.id,
        severity: severityFor(kinds),
        rule: RULE,
        selectorHint: selector,
        fingerprintHint: `invented-content:${kinds.join("+")}:${patterns[0]?.matched ?? ""}`,
        explanation: `${selector} shows ${shown}. A reader cannot tell it from a real claim.`,
        acceptance: [
          `${selector} shows real content, or is marked data-assumed until the real content is supplied.`,
        ],
        verification: verify(this.id, { selector, patterns }),
      };
    });
    const notes: string[] = [];
    if (skip.has("leftover-marker"))
      notes.push("page review: leftover markers are reported by page-content");
    if (skip.has("social-proof"))
      notes.push(
        "page review with a brief: claims and ratings are reported by page-content",
      );
    return {
      coverage: {
        check: this.id,
        status: "ran",
        ...(notes.length === 0 ? {} : { reason: notes.join("; ") }),
      },
      candidates,
    };
  },
};
