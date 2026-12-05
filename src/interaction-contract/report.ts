import { escapeHtml } from "../report/html.js";
import type { InteractionContract, InteractionEntry } from "./schema.js";

const label = (entry: InteractionEntry) =>
  `${entry.role} ${JSON.stringify(entry.name)}`;
export function interactionContractLines(
  contract: InteractionContract | undefined,
): string[] {
  if (!contract) return [];
  const lines: string[] = [];
  for (const comparison of contract.comparisons) {
    const where = `${comparison.flow}/${comparison.state}`;
    const coordinate = `${comparison.viewport}/${comparison.colorScheme}`;
    if (comparison.status === "unavailable")
      lines.push(
        `contract: unjudged ${where} (${coordinate}): ${comparison.reason}`,
      );
    for (const removal of comparison.removed)
      lines.push(
        `contract: removed ${label(removal.entry)} from ${where} (${coordinate}) — ${removal.authorized ? `authorized by ${removal.authorization?.kind}: ${removal.authorization?.source}${removal.authorization?.reason ? ` — ${removal.authorization.reason}` : ""}` : "unjudged; name the removal in acceptance criteria or out of scope, or record idiom decide --contract-removal with a reason"}`,
      );
    for (const rename of comparison.renamed)
      lines.push(
        `contract: renamed ${label(rename.before)} to ${JSON.stringify(rename.after.name)} in ${where} (${coordinate}; x=${Math.round(rename.before.rect.x)}, y=${Math.round(rename.before.rect.y)})`,
      );
    for (const entry of comparison.added)
      lines.push(`contract: added ${label(entry)} to ${where} (${coordinate})`);
  }
  return lines.length
    ? lines
    : ["contract: preserved at every compared coordinate"];
}
export function interactionContractMarkdown(
  contract: InteractionContract | undefined,
): string {
  if (!contract) return "";
  return `## Interaction contract\n\n${interactionContractLines(contract)
    .map(
      (line) =>
        `- ${line.replace(/[<>]/g, (value) => (value === "<" ? "&lt;" : "&gt;")).replace(/\n/g, " ")}`,
    )
    .join("\n")}\n`;
}
export function interactionContractHtml(
  contract: InteractionContract | undefined,
): string {
  if (!contract) return "";
  return `<section><h2>Interaction contract</h2><ul>${interactionContractLines(
    contract,
  )
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("")}</ul></section>`;
}
