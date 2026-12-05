import type { Page } from "playwright";
import { a11yTreeSchema } from "../checks/artifact-schema.js";
import type { A11yTreeObservation } from "../checks/types.js";

/** Nodes recorded per tuple; the walk stops and marks the tree truncated. */
export const A11Y_TREE_CAP = 2000;

/**
 * One in-page walk that records a compact accessibility tree: landmarks,
 * dialogs, headings and interactive controls (plus generics that look
 * clickable), each with its accessible name, states and landmark path.
 * Generic containers are descended into but not recorded. The name and role
 * rules are a simplification of accname/html-aam; both sides of a
 * comparison use the same walk, so its simplifications cancel out.
 */
export async function captureA11yTree(
  page: Page,
  ignore: readonly string[],
): Promise<A11yTreeObservation> {
  const raw = await page.evaluate(
    ({ ignore, cap }: { ignore: string[]; cap: number }) => {
      // Copied verbatim from observe's selectorFor so a11y-tree selectors
      // join observation selectors.
      const generatedClass = (value: string): boolean =>
        /__[A-Za-z0-9_-]{5,}$/.test(value) ||
        /^(?:css|jsx|sc|emotion|styled)[-_][A-Za-z0-9_-]{5,}$/i.test(value) ||
        /^[a-f0-9]{8,}$/i.test(value);
      const stableAttributes = [
        "data-testid",
        "data-test",
        "data-id",
        "name",
        "aria-label",
        "role",
      ];
      const selectorFor = (element: Element): string => {
        if (element === document.documentElement) return "html";
        if (element === document.body) return "body";
        // Framework-generated ids (React useId, Radix, Headless UI) change
        // between renders and builds, so they never anchor a selector.
        const generatedId =
          /(?:^|[-_])(?::r[0-9a-z]+:|«r[0-9a-z]+»|_r_[0-9a-z]+_)|^radix-|^headlessui-/.test(
            element.id,
          );
        if (element.id && !generatedId) {
          const candidate = `#${CSS.escape(element.id)}`;
          if (document.querySelectorAll(candidate).length === 1)
            return candidate;
        }
        for (const name of stableAttributes) {
          const value = element.getAttribute(name);
          if (value) {
            const candidate = `${element.tagName.toLowerCase()}[${name}=${JSON.stringify(value)}]`;
            if (document.querySelectorAll(candidate).length === 1)
              return candidate;
          }
        }
        const classes = [...element.classList]
          .filter((value) => !generatedClass(value))
          .sort()
          .slice(0, 3);
        if (classes.length > 0) {
          const candidate = `${element.tagName.toLowerCase()}${classes.map((value) => `.${CSS.escape(value)}`).join("")}`;
          if (document.querySelectorAll(candidate).length === 1)
            return candidate;
        }
        const parts: string[] = [];
        let current: Element | null = element;
        while (current !== null && current !== document.body) {
          const tag = current.tagName.toLowerCase();
          const siblings = current.parentElement
            ? [...current.parentElement.children].filter(
                (candidate) => candidate.tagName === current?.tagName,
              )
            : [];
          parts.unshift(
            siblings.length > 1
              ? `${tag}:nth-of-type(${siblings.indexOf(current) + 1})`
              : tag,
          );
          current = current.parentElement;
        }
        return `body > ${parts.join(" > ")}`;
      };

      const landmarkRoles = new Set([
        "banner",
        "main",
        "navigation",
        "contentinfo",
        "complementary",
        "region",
        "form",
        "search",
      ]);
      const dialogRoles = new Set(["dialog", "alertdialog"]);
      const interactiveRoles = new Set([
        "button",
        "link",
        "checkbox",
        "radio",
        "switch",
        "textbox",
        "searchbox",
        "combobox",
        "listbox",
        "option",
        "slider",
        "spinbutton",
        "tab",
        "menuitem",
        "menuitemcheckbox",
        "menuitemradio",
        "treeitem",
      ]);
      const fieldRoles = new Set([
        "textbox",
        "searchbox",
        "combobox",
        "listbox",
        "checkbox",
        "radio",
        "switch",
        "slider",
        "spinbutton",
      ]);
      const contentNamed = new Set([
        "button",
        "link",
        "heading",
        "tab",
        "menuitem",
        "menuitemcheckbox",
        "menuitemradio",
        "option",
        "treeitem",
        "switch",
        "checkbox",
        "radio",
        "generic",
      ]);
      const recorded = (role: string) =>
        landmarkRoles.has(role) ||
        dialogRoles.has(role) ||
        role === "heading" ||
        interactiveRoles.has(role);
      const collapse = (text: string) =>
        text.replace(/\s+/g, " ").trim().slice(0, 120);

      const implicitRole = (element: Element): string | undefined => {
        const tag = element.tagName.toLowerCase();
        switch (tag) {
          case "a":
          case "area":
            return element.hasAttribute("href") ? "link" : undefined;
          case "button":
          case "summary":
            return "button";
          case "input": {
            const type = (element.getAttribute("type") ?? "text").toLowerCase();
            if (["button", "submit", "reset", "image"].includes(type))
              return "button";
            if (type === "checkbox") return "checkbox";
            if (type === "radio") return "radio";
            if (type === "range") return "slider";
            if (type === "number") return "spinbutton";
            if (type === "hidden") return undefined;
            if (element.hasAttribute("list")) return "combobox";
            if (type === "search") return "searchbox";
            if (["email", "tel", "url", "text", "password"].includes(type))
              return "textbox";
            return undefined;
          }
          case "select": {
            const select = element as HTMLSelectElement;
            return select.multiple || select.size > 1 ? "listbox" : "combobox";
          }
          case "textarea":
            return "textbox";
          case "option":
            return "option";
          case "h1":
          case "h2":
          case "h3":
          case "h4":
          case "h5":
          case "h6":
            return "heading";
          case "nav":
            return "navigation";
          case "main":
            return "main";
          case "aside":
            return "complementary";
          case "search":
            return "search";
          case "dialog":
            return "dialog";
          case "header":
          case "footer":
            return element.parentElement?.closest(
              "article, aside, main, nav, section",
            )
              ? undefined
              : tag === "header"
                ? "banner"
                : "contentinfo";
          case "section":
          case "form":
            return element.hasAttribute("aria-label") ||
              element.hasAttribute("aria-labelledby") ||
              element.hasAttribute("title")
              ? tag === "section"
                ? "region"
                : "form"
              : undefined;
          default:
            return undefined;
        }
      };
      const roleOf = (element: Element): string | undefined => {
        const explicit = element
          .getAttribute("role")
          ?.trim()
          .split(/\s+/)[0]
          ?.toLowerCase();
        if (explicit === "presentation" || explicit === "none")
          return undefined;
        if (explicit) return explicit;
        return implicitRole(element);
      };

      const textOf = (element: Element): string =>
        element instanceof HTMLElement
          ? element.innerText
          : (element.textContent ?? "");
      const labelledByText = (element: Element): string => {
        const ids = element.getAttribute("aria-labelledby");
        if (!ids) return "";
        return ids
          .split(/\s+/)
          .map((id) => {
            const target = id ? document.getElementById(id) : null;
            return target ? textOf(target) : "";
          })
          .join(" ");
      };
      const fieldLabel = (element: Element): string => {
        const labels = (element as HTMLInputElement).labels;
        if (labels && labels.length > 0)
          return [...labels].map((label) => textOf(label)).join(" ");
        return "";
      };
      const descendantName = (element: Element): string => {
        const nested = element.querySelector(
          "img[alt], svg title, [aria-label]",
        );
        if (!nested) return "";
        if (nested.tagName.toLowerCase() === "img")
          return nested.getAttribute("alt") ?? "";
        if (nested.tagName.toLowerCase() === "title")
          return nested.textContent ?? "";
        return nested.getAttribute("aria-label") ?? "";
      };
      // Only the stack's first family is the author's choice of face: system
      // stacks (Tailwind, Bootstrap) list "Segoe UI Symbol" and emoji fonts
      // as fallbacks, which never make ordinary text an icon.
      const iconFamily = /icon|symbol|material|awesome/i;
      const systemFallback = /segoe ui symbol|emoji/i;
      const primaryIconFont = (stack: string): boolean => {
        const first = (stack.split(",")[0] ?? "")
          .trim()
          .replace(/^["']|["']$/g, "");
        return iconFamily.test(first) && !systemFallback.test(first);
      };
      const textIconFont = (element: Element): boolean => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (
          let node = walker.nextNode();
          node !== null;
          node = walker.nextNode()
        ) {
          if (!node.textContent?.trim()) continue;
          const parent = node.parentElement;
          if (parent && primaryIconFont(getComputedStyle(parent).fontFamily))
            return true;
          return false;
        }
        return false;
      };

      type Named = { name: string; step: number; fromText: boolean };
      const nameOf = (element: Element, role: string): Named => {
        const structural = landmarkRoles.has(role) || dialogRoles.has(role);
        const field = fieldRoles.has(role);
        const tag = element.tagName.toLowerCase();
        const result = (value: string, step: number, fromText = false) => {
          const name = collapse(value);
          return name ? { name, step, fromText } : undefined;
        };
        const byLabelledBy = result(labelledByText(element), 1);
        if (byLabelledBy) return byLabelledBy;
        const byLabel = result(element.getAttribute("aria-label") ?? "", 2);
        if (byLabel) return byLabel;
        if (!structural) {
          if (field) {
            const byFor = result(fieldLabel(element), 3);
            if (byFor) return byFor;
          }
          if (
            tag === "img" ||
            (tag === "input" &&
              element.getAttribute("type")?.toLowerCase() === "image")
          ) {
            const byAlt = result(element.getAttribute("alt") ?? "", 4);
            if (byAlt) return byAlt;
          }
          if (
            tag === "input" &&
            ["button", "submit", "reset"].includes(
              element.getAttribute("type")?.toLowerCase() ?? "",
            )
          ) {
            const byValue = result((element as HTMLInputElement).value, 5);
            if (byValue) return byValue;
          }
          if (contentNamed.has(role)) {
            const byText = result(textOf(element), 6, true);
            if (byText) return byText;
            const byNested = result(descendantName(element), 6);
            if (byNested) return byNested;
          }
        }
        const byTitle = result(element.getAttribute("title") ?? "", 7);
        if (byTitle) return byTitle;
        if (field) {
          const byPlaceholder = result(
            element.getAttribute("placeholder") ?? "",
            8,
          );
          if (byPlaceholder) return byPlaceholder;
        }
        return { name: "", step: 0, fromText: false };
      };

      type Node = {
        role: string;
        name: string;
        level?: number;
        checked?: "true" | "false" | "mixed";
        expanded?: boolean;
        selected?: boolean;
        disabled?: boolean;
        landmark: string;
        selector: string;
        labelled?: boolean;
        iconOnly?: boolean;
        clickable?: boolean;
      };
      const nodes: Node[] = [];
      let truncated = false;
      const landmarks: string[] = [];

      const skipped = (element: Element): boolean => {
        if (element.getAttribute("aria-hidden") === "true") return true;
        if (element.hasAttribute("inert") || element.hasAttribute("hidden"))
          return true;
        for (const selector of ignore) {
          try {
            if (element.matches(selector)) return true;
          } catch {
            // An invalid selector ignores nothing.
          }
        }
        return false;
      };
      const looksClickable = (element: Element): boolean => {
        if (element.hasAttribute("onclick")) return true;
        const tabindex = element.getAttribute("tabindex");
        if (tabindex !== null && Number(tabindex) >= 0) return true;
        const cursor = getComputedStyle(element).cursor;
        const parent = element.parentElement;
        return (
          cursor === "pointer" &&
          (parent === null || getComputedStyle(parent).cursor !== "pointer")
        );
      };

      const record = (
        element: Element,
        role: string,
        clickable: boolean,
      ): void => {
        const named = nameOf(element, role);
        const node: Node = {
          role,
          name: named.name,
          landmark: landmarks.join(" > ").slice(0, 400),
          selector: selectorFor(element),
        };
        if (role === "heading") {
          const ariaLevel = Number(element.getAttribute("aria-level"));
          const tagLevel = /^h([1-6])$/i.exec(element.tagName)?.[1];
          const level =
            Number.isInteger(ariaLevel) && ariaLevel >= 1 && ariaLevel <= 6
              ? ariaLevel
              : tagLevel
                ? Number(tagLevel)
                : 2;
          node.level = level;
        }
        const ariaChecked = element.getAttribute("aria-checked");
        if (ariaChecked === "true" || ariaChecked === "false")
          node.checked = ariaChecked;
        else if (ariaChecked === "mixed") node.checked = "mixed";
        else if (
          element instanceof HTMLInputElement &&
          (element.type === "checkbox" || element.type === "radio")
        )
          node.checked = element.indeterminate
            ? "mixed"
            : element.checked
              ? "true"
              : "false";
        const ariaExpanded = element.getAttribute("aria-expanded");
        if (ariaExpanded === "true" || ariaExpanded === "false")
          node.expanded = ariaExpanded === "true";
        const ariaSelected = element.getAttribute("aria-selected");
        if (ariaSelected === "true" || ariaSelected === "false")
          node.selected = ariaSelected === "true";
        else if (element instanceof HTMLOptionElement)
          node.selected = element.selected;
        if (
          element.getAttribute("aria-disabled") === "true" ||
          element.matches(":disabled")
        )
          node.disabled = true;
        if (fieldRoles.has(role))
          node.labelled = [1, 2, 3, 7].includes(named.step);
        if (named.name) {
          const iconOnly =
            !/[\p{L}\p{N}]/u.test(named.name) ||
            (named.fromText && textIconFont(element));
          if (iconOnly) node.iconOnly = true;
        }
        if (clickable) node.clickable = true;
        nodes.push(node);
      };

      const walk = (parent: Element | ShadowRoot, interactive: boolean) => {
        for (const element of [...parent.children]) {
          if (truncated) return;
          const tag = element.tagName.toLowerCase();
          if (
            tag === "script" ||
            tag === "style" ||
            tag === "template" ||
            tag === "iframe"
          )
            continue;
          if (skipped(element)) continue;
          const style = getComputedStyle(element);
          if (style.display === "none") continue;
          const shown = style.visibility === "visible";
          let role = roleOf(element);
          let clickable = false;
          if (role !== undefined && !recorded(role)) role = undefined;
          if (
            role === undefined &&
            shown &&
            !interactive &&
            style.display !== "contents" &&
            looksClickable(element)
          ) {
            role = "generic";
            clickable = true;
          }
          let pushed = false;
          if (role !== undefined && shown) {
            if (nodes.length >= cap) {
              truncated = true;
              return;
            }
            record(element, role, clickable);
            if (landmarkRoles.has(role) || dialogRoles.has(role)) {
              const last = nodes[nodes.length - 1];
              landmarks.push(
                last?.name ? `${role} ${JSON.stringify(last.name)}` : role,
              );
              pushed = true;
            }
          }
          const inside =
            interactive ||
            (role !== undefined &&
              (interactiveRoles.has(role) || role === "generic"));
          if (element.shadowRoot) walk(element.shadowRoot, inside);
          walk(element, inside);
          if (pushed) landmarks.pop();
        }
      };
      if (document.body) walk(document.body, false);
      return { version: 1 as const, nodes, truncated };
    },
    { ignore: [...ignore], cap: A11Y_TREE_CAP },
  );
  return a11yTreeSchema.parse(raw);
}
