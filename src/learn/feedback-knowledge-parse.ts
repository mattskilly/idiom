// No imports: tsup.config.ts loads this module at build time to embed what
// `learn --feedback` knows about rules and released fixes in the bundle.

/** One rule from docs/rules.md: its id and the prose that says what it catches. */
export type RuleDoc = { id: string; catches: string; why: string };

/** One released fix of a false report, from CHANGELOG.md. */
export type FixEntry = { version: string; title: string; text: string };

export type FeedbackKnowledge = { rules: RuleDoc[]; fixes: FixEntry[] };

/** Every `### \`id\`` section with its Catches and Why it matters bullets. */
export function parseRuleDocs(rulesMarkdown: string): RuleDoc[] {
  const rules: RuleDoc[] = [];
  for (const match of rulesMarkdown.matchAll(
    /^### `([^`]+)`\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/gm,
  )) {
    const id = match[1] ?? "";
    const body = match[2] ?? "";
    if (!/^[a-z0-9-]+$/.test(id)) continue;
    const bullets = new Map(
      [...body.matchAll(/^- \*\*([^*]+):\*\* *(.*)$/gm)].map((bullet) => [
        bullet[1] ?? "",
        bullet[2] ?? "",
      ]),
    );
    rules.push({
      id,
      catches: bullets.get("Catches") ?? "",
      why: bullets.get("Why it matters") ?? "",
    });
  }
  return rules;
}

/**
 * Words a changelog title uses when a rule stopped reporting something it
 * should not have. Read on the title only: a new rule's body often says its
 * sweep "found no false positives", which is no fix.
 */
const FIX_WORDING =
  /\bno longer (?:reports?|flags?|counts?|treats?|warns?|fires?|blocks?|blames?)\b|(?<!\bno )\bfalse (?:positives?|alarms?|reports?)\b|\bused to (?:report|flag|warn|block)\b|\bwrongly\b|\bmisread/i;

/** A bullet's title: its bold lead, else its first sentence. */
function fixTitle(bullet: string): string {
  const bold = /^\*\*(.+?)\*\*/.exec(bullet);
  const lead = bold?.[1] ?? bullet.split(/(?<=[.!?])\s/)[0] ?? bullet;
  return lead.replace(/\s+/g, " ").trim().replace(/[.:]$/, "");
}

/**
 * The bullets of released sections (never `[Unreleased]`) that read as a
 * fixed false report, with the version that shipped each.
 */
export function parseChangelogFixes(changelogMarkdown: string): FixEntry[] {
  const fixes: FixEntry[] = [];
  for (const section of changelogMarkdown.matchAll(
    /^## \[([^\]]+)\][^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/gm,
  )) {
    const version = section[1] ?? "";
    if (version.toLowerCase() === "unreleased") continue;
    for (const bullet of `\n${section[2] ?? ""}`.split(/\n(?=- )/).slice(1)) {
      const text = bullet
        .replace(/^- /, "")
        .split(/\n(?=#|\S)/)[0]
        ?.replace(/\s+/g, " ")
        .trim();
      if (text === undefined || text === "") continue;
      const title = fixTitle(text);
      if (!FIX_WORDING.test(title)) continue;
      fixes.push({ version, title, text });
    }
  }
  return fixes;
}
