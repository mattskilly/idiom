const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** Line indexes outside fenced code blocks. */
export function unfenced(lines: string[]): number[] {
  const open: { char: string; length: number }[] = [];
  const kept: number[] = [];
  lines.forEach((line, index) => {
    const fence = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      const current = open[0];
      if (current === undefined)
        open.push({ char: fence[0] ?? "`", length: fence.length });
      else if (fence[0] === current.char && fence.length >= current.length)
        open.pop();
      return;
    }
    if (open.length === 0) kept.push(index);
  });
  return kept;
}
