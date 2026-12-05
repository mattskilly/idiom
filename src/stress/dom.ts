/**
 * DOM substitution for content stress profiles when the project has no
 * fixture hook: the reached state's text and lists are rewritten to a worst
 * case before evidence is collected. The page function is self-contained
 * (no closure over module scope) because Playwright serializes it.
 */
import type { Page } from "playwright";

export type SubstitutionProfile = "long-text" | "empty" | "huge-numbers";

export const isSubstitutionProfile = (
  profile: string,
): profile is SubstitutionProfile =>
  profile === "long-text" || profile === "empty" || profile === "huge-numbers";

/** Rewrite the page in place; returns how many nodes changed. */
export async function applyStressSubstitution(
  page: Page,
  profile: SubstitutionProfile,
  masks: readonly string[],
): Promise<{ changed: number }> {
  const result = await page.evaluate(substitute, {
    profile,
    masks: [...masks],
  });
  // Two frames and a beat: the rewritten layout settles before evidence.
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(done, 100)),
        ),
      ),
  );
  return result;
}

/** The self-contained in-page rewrite. */
function substitute(input: { profile: SubstitutionProfile; masks: string[] }): {
  changed: number;
} {
  const SKIP =
    "script,style,noscript,template,pre,code,kbd,samp,svg,[contenteditable]";
  const masked = (element: Element) =>
    input.masks.some((selector) => {
      try {
        return element.closest(selector) !== null;
      } catch {
        return false;
      }
    });
  const visible = (element: Element) => {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  };
  const eligible = (element: Element | null) =>
    element !== null &&
    element.closest(SKIP) === null &&
    element.closest("[contenteditable]") === null &&
    !masked(element) &&
    visible(element);
  let changed = 0;

  if (input.profile === "empty") {
    const LISTS =
      "ul,ol,dl,tbody,[role=list],[role=listbox],[role=feed],[role=rowgroup],[role=grid]";
    const KEEP =
      "nav,header,footer,[role=navigation],[role=menu],[role=menubar],[role=tablist],[role=toolbar]";
    for (const list of Array.from(document.querySelectorAll(LISTS))) {
      if (list.closest(KEEP) !== null || !eligible(list)) continue;
      const children = Array.from(list.children);
      if (children.length === 0) continue;
      for (const child of children) child.remove();
      changed += 1;
    }
    for (const field of Array.from(
      document.querySelectorAll("input,textarea"),
    )) {
      const control = field as HTMLInputElement | HTMLTextAreaElement;
      if (control.required || control.value === "") continue;
      if (
        control instanceof HTMLInputElement &&
        [
          "checkbox",
          "radio",
          "hidden",
          "button",
          "submit",
          "reset",
          "image",
          "file",
          "range",
          "color",
        ].includes(control.type)
      )
        continue;
      if (!eligible(control)) continue;
      control.value = "";
      changed += 1;
    }
    return { changed };
  }

  const walker = document.createTreeWalker(
    document.body ?? document.documentElement,
    NodeFilter.SHOW_TEXT,
  );
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
    nodes.push(node as Text);
  for (const node of nodes) {
    const text = node.data;
    if (
      text.trim() === "" ||
      !eligible(node.parentElement) ||
      node.parentElement?.closest("textarea") !== null
    )
      continue;
    let next = text;
    if (input.profile === "long-text") {
      if ((text.match(/[A-Za-z]/g) ?? []).length < 3) continue;
      const lead = text.match(/^\s*/)?.[0] ?? "";
      const trail = text.match(/\s*$/)?.[0] ?? "";
      const body = text.trim();
      const first = body.split(/\s+/)[0] ?? "";
      const rest = body.slice(first.length);
      const unbroken = first.repeat(3).slice(0, 48);
      next = `${lead}${unbroken}${rest} ${body} ${body}${trail}`;
    } else {
      // huge-numbers: standalone integer runs, keeping sign, currency, a
      // decimal part and %; dates, times, versions and phone numbers stay.
      // A written date ("Nov 30, 2026", "30 November") or an international
      // phone number keeps its digits.
      if (
        /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d|\d\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/i.test(
          text,
        ) ||
        /\+\d[\d\s().-]{6,}\d/.test(text)
      )
        continue;
      next = text.replace(
        /(?<![\d.,:/A-Za-z])(?<!\d-)(?<![A-Za-z]-)(?:\d{1,3}(?:,\d{3})+|\d+)(?!\d)(?!,\d)(\.\d+)?(?!\.?\d)(?![-/:]\d)/g,
        (_match, decimal: string | undefined) => `987,654,321${decimal ?? ""}`,
      );
    }
    if (next !== text) {
      node.data = next;
      changed += 1;
    }
  }
  return { changed };
}
