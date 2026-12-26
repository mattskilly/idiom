import type { Page } from "playwright";
import type { AppComponents } from "../schemas/design.js";
import type { AppComponentMark, ObservationArtifactV2 } from "./types.js";

/**
 * Record which `design.appComponents` entries each element is marked as. The
 * mark can sit on the element, on an ancestor, or on the only child of each
 * wrapper below it, since a board and an app rarely wrap a control alike.
 */
export async function markAppComponents(
  page: Page,
  artifact: ObservationArtifactV2,
  components: AppComponents,
): Promise<void> {
  const result = await page.evaluate(
    ({ selectors, entries }) => {
      const invalid: string[] = [];
      const signatures = entries.flatMap(([name, signature]) => {
        const { attribute, classPrefix, selector } = signature;
        let marked: Element[];
        if (classPrefix !== undefined)
          marked = [...document.querySelectorAll("[class]")].filter((element) =>
            [...element.classList].some((token) =>
              token.startsWith(classPrefix),
            ),
          );
        else {
          const [key = "", ...value] = (attribute ?? "").split("=");
          try {
            marked = [
              ...document.querySelectorAll(
                selector ??
                  (value.length === 0
                    ? `[${key}]`
                    : `[${key}="${CSS.escape(value.join("="))}"]`),
              ),
            ];
          } catch {
            invalid.push(name);
            return [];
          }
        }
        return [{ name, signature, marked: new Set(marked) }];
      });
      const find = (element: Element, marked: Set<Element>) => {
        for (let at: Element | null = element; at; at = at.parentElement)
          if (marked.has(at)) return at;
        let at = element;
        while (at.children.length === 1 && at.firstElementChild) {
          at = at.firstElementChild;
          if (marked.has(at)) return at;
        }
        return undefined;
      };
      const marks = selectors.map((selector) => {
        const element = document.querySelector(selector);
        if (!element) return [];
        return signatures.flatMap(({ name, signature, marked }) => {
          const match = find(element, marked);
          if (!match) return [];
          const read = (key: string | undefined) =>
            (key === undefined ? null : match.getAttribute(key))?.trim();
          const variant = read(signature.variant);
          const size = read(signature.size);
          return [
            {
              name,
              ...(variant ? { variant } : {}),
              ...(size ? { size } : {}),
            },
          ];
        });
      });
      return { invalid, marks };
    },
    {
      selectors: artifact.elements.map((element) => element.selector),
      entries: Object.entries(components),
    },
  );
  if (result.invalid.length > 0)
    throw new Error(
      `Invalid CSS selector in ${result.invalid.map((name) => `design.appComponents.${name}.selector`).join(", ")}`,
    );
  artifact.componentSignatures = Object.keys(components);
  artifact.elements.forEach((element, index) => {
    const marks: AppComponentMark[] = result.marks[index] ?? [];
    if (marks.length > 0) element.components = marks;
  });
}
