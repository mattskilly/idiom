import { IdiomError } from "../errors.js";
import {
  contractRoleSchema,
  type InteractionEntry,
  normalizeContractText,
} from "./schema.js";

export function parseContractRemoval(
  value: string,
): Pick<InteractionEntry, "role" | "name"> {
  const match = value.trim().match(/^(\S+)\s+(.+)$/s);
  const role = contractRoleSchema.safeParse(match?.[1]?.toLowerCase());
  const name = match?.[2]?.replace(/\s+/gu, " ").trim();
  if (!role.success || !name)
    throw new IdiomError(
      '--contract-removal needs "<supported role> <accessible name>"',
    );
  return { role: role.data, name };
}

/** Only normative prose can name a removal; finding payloads never authorize it. */
export function authorizationSections(markdown: string): string {
  const output: string[] = [];
  let active: number | undefined;
  let fence: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = line.match(/^\s*(?:>\s*)*(`{3,}|~{3,})/);
    if (marker) {
      const token = marker[1] ?? "";
      if (!fence) fence = token;
      else if (
        token[0] === fence[0] &&
        token.length >= fence.length &&
        line.slice(line.indexOf(token) + token.length).trim() === ""
      )
        fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const depth = heading[1]?.length ?? 0;
      if (active !== undefined && depth <= active) active = undefined;
      const name = normalizeContractText(heading[2] ?? "").replace(/[:.]$/, "");
      if (/^(acceptance criteria|out of scope|out-of-scope)$/.test(name))
        active = depth;
      continue;
    }
    if (active !== undefined) output.push(line);
  }
  return normalizeContractText(output.join("\n"));
}
export function specNamesRemoval(prose: string, name: string): boolean {
  const text = normalizeContractText(prose);
  const target = normalizeContractText(name);
  let from = 0;
  while (target && from <= text.length) {
    const at = text.indexOf(target, from);
    if (at < 0) return false;
    const before = text[at - 1] ?? "";
    const after = text[at + target.length] ?? "";
    if (!/[\p{L}\p{N}_]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after))
      return true;
    from = at + target.length;
  }
  return false;
}
