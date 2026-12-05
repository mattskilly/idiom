export type FloorBullet = { text: string; ids: string[] };

export type ParsedFloor = {
  /** The floor without its title and intro, headings demoted one level. */
  lines: string[];
  bullets: FloorBullet[];
};

/**
 * Parse `templates/idiom/floor.md`: an H1, one intro paragraph, then `## `
 * groups of one-line bullets ending in backticked rule ids.
 */
export function parseFloor(source: string): ParsedFloor {
  const all = source.replace(/\r\n?/g, "\n").split("\n");
  while (all.at(-1) === "") all.pop();
  const firstGroup = all.findIndex((line) => line.startsWith("## "));
  const body = firstGroup < 0 ? [] : all.slice(firstGroup);
  const lines = body.map((line) =>
    line.startsWith("## ") ? `#${line}` : line,
  );
  const bullets = body
    .filter((line) => line.startsWith("- "))
    .map((line) => ({
      text: line,
      ids: bulletIds(line),
    }));
  return { lines, bullets };
}

/** The backticked rule ids a floor bullet cites. */
export function bulletIds(line: string): string[] {
  return [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1] as string);
}
