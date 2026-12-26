/**
 * The facts about each control a design board draws, read from the live page:
 * selection state and visibility are not in the board's markup.
 */
import { z } from "zod";

const factFields = {
  role: z.string(),
  /** Accessible name; empty when the board gives the control none. */
  name: z.string(),
  text: z.string().optional(),
  tooltip: z.string().optional(),
  tooltipSource: z
    .enum(["title", "aria-description", "aria-describedby"])
    .optional(),
  icon: z.string().optional(),
  /** Rendered size of the one svg or img the control draws, in CSS px. */
  iconSize: z
    .object({ width: z.number(), height: z.number() })
    .strict()
    .optional(),
  component: z.string().optional(),
  variant: z.string().optional(),
  size: z.string().optional(),
};
const designControlOptionSchema = z
  .object({ ...factFields, selected: z.boolean() })
  .strict();
export const designControlSchema = z
  .object({
    ...factFields,
    /** Present on groups: the options in document order. */
    options: z.array(designControlOptionSchema).optional(),
    /** The group was inferred from same-role siblings, not declared. */
    inferred: z.literal(true).optional(),
  })
  .strict();
export type DesignControlOption = z.infer<typeof designControlOptionSchema>;
export type DesignControl = z.infer<typeof designControlSchema>;
export type DesignControls = {
  controls: DesignControl[];
  /** Top-level controls past the cap. */
  omitted: number;
};

/** One control's facts, with its graphic read even beside visible text. */
export type ControlElementFacts = DesignControl & {
  /**
   * How many svg or img graphics it draws. Absent for groups, whose options
   * draw them, and for native fields, which draw their own.
   */
  graphics?: number;
  /** The one graphic's name, whether or not the control also shows text. */
  iconName?: string;
};

/**
 * Lists the page's controls, or with `selectors` reads each named element
 * instead: its facts when it is a visible control or group, else null.
 * Runs in the page, so it must not reference anything outside itself.
 */
export function collectDesignControls(
  selectors?: string[],
): DesignControls & { elements?: Array<ControlElementFacts | null> } {
  const LIMIT = 200;
  const controlRoles = new Set([
    "button",
    "link",
    "radio",
    "checkbox",
    "switch",
    "tab",
    "option",
    "menuitem",
    "menuitemradio",
    "menuitemcheckbox",
    "combobox",
    "textbox",
    "searchbox",
    "slider",
    "spinbutton",
  ]);
  // The option role each explicit group holds; a toolbar holds any control.
  const groupRoles = new Map<string, string | undefined>([
    ["radiogroup", "radio"],
    ["tablist", "tab"],
    ["listbox", "option"],
    ["toolbar", undefined],
  ]);
  const inputRoles: Record<string, string> = {
    button: "button",
    submit: "button",
    reset: "button",
    image: "button",
    checkbox: "checkbox",
    radio: "radio",
    range: "slider",
    number: "spinbutton",
    search: "searchbox",
  };
  const clean = (value: string | null | undefined) =>
    (value ?? "").replace(/\s+/g, " ").trim();
  const attribute = (element: Element, name: string) =>
    clean(element.getAttribute(name));
  const textOfIds = (ids: string) =>
    clean(
      ids
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" "),
    );

  /** The element's `role` when it is a control's or a group's. */
  const declaredRole = (element: Element): string | undefined => {
    const role = attribute(element, "role").split(" ")[0]?.toLowerCase() ?? "";
    return controlRoles.has(role) || groupRoles.has(role) ? role : undefined;
  };
  const roleOf = (element: Element): string => {
    const declared = declaredRole(element);
    if (declared !== undefined) return declared;
    if (element instanceof HTMLInputElement)
      return inputRoles[element.type] ?? "textbox";
    if (element instanceof HTMLSelectElement)
      return element.multiple || element.size > 1 ? "listbox" : "combobox";
    if (element instanceof HTMLOptionElement) return "option";
    if (element instanceof HTMLTextAreaElement) return "textbox";
    return element.tagName.toLowerCase() === "a" ? "link" : "button";
  };
  const visible = (element: Element): boolean => {
    if (element.closest('[aria-hidden="true"]')) return false;
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      getComputedStyle(element).visibility === "visible"
    );
  };
  /** Whether any text is painted; visually hidden labels are clipped to 1px. */
  const paintsText = (element: Element): boolean => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || clean(node.textContent) === "") continue;
      const rect = parent.getBoundingClientRect();
      if (
        rect.width > 1 &&
        rect.height > 1 &&
        getComputedStyle(parent).visibility === "visible"
      )
        return true;
    }
    return false;
  };
  const visibleText = (element: Element): string => {
    if (element instanceof HTMLInputElement)
      return ["button", "submit", "reset"].includes(element.type)
        ? clean(element.value)
        : "";
    if (element instanceof HTMLSelectElement) return "";
    // A closed select's options have no box but are what the board offers.
    if (element instanceof HTMLOptionElement) return clean(element.label);
    return paintsText(element) ? clean((element as HTMLElement).innerText) : "";
  };
  const graphicsOf = (element: Element): Element[] =>
    [...element.querySelectorAll("svg, img")].filter(
      (graphic) => !graphic.parentElement?.closest("svg"),
    );
  /** The graphics a reader sees; a hidden spinner is not the control's icon. */
  const drawnGraphicsOf = (element: Element): Element[] =>
    graphicsOf(element).filter((graphic) => {
      const { width, height } = graphic.getBoundingClientRect();
      return (
        width > 0 &&
        height > 0 &&
        getComputedStyle(graphic).visibility === "visible"
      );
    });
  const only = (graphics: Element[]): Element | undefined =>
    graphics.length === 1 ? graphics[0] : undefined;
  const graphicName = (graphic: Element): string =>
    attribute(graphic, "aria-label") ||
    clean(graphic.querySelector("title")?.textContent) ||
    attribute(graphic, "alt");
  const iconNameOf = (element: Element, graphic: Element): string =>
    attribute(element, "data-icon") ||
    attribute(graphic, "data-icon") ||
    graphicName(graphic);
  const labelText = (element: Element): string => {
    const labels = (element as HTMLInputElement).labels;
    return clean(
      [...(labels ?? [])]
        .map((label) => {
          const copy = label.cloneNode(true) as Element;
          for (const field of copy.querySelectorAll("select, textarea"))
            field.remove();
          return copy.textContent ?? "";
        })
        .join(" "),
    );
  };
  /** Names an element gives itself or gets from a label, never its content. */
  const givenName = (element: Element): string =>
    textOfIds(attribute(element, "aria-labelledby")) ||
    attribute(element, "aria-label");

  /** The component marker `findComponentMarkers` tagged the element with. */
  const markerOf = (
    element: Element,
  ): { component?: string; variant?: string; size?: string } => {
    try {
      const tag = JSON.parse(
        element.getAttribute("data-idiom-component") ?? "null",
      );
      const text = (value: unknown) =>
        typeof value === "string" ? clean(value) : "";
      return {
        component: text(tag?.name),
        variant: text(tag?.variant),
        size: text(tag?.size),
      };
    } catch {
      // Not a tag Idiom wrote.
      return {};
    }
  };

  const round = (value: number) => Math.round(value * 100) / 100;
  const factsOf = (element: Element, group: boolean): DesignControl => {
    const text = group ? "" : visibleText(element);
    const graphic =
      group || text !== "" ? undefined : only(graphicsOf(element));
    const drawn = group ? undefined : only(drawnGraphicsOf(element));
    const box = drawn?.getBoundingClientRect();
    const name =
      givenName(element) ||
      labelText(element) ||
      (group
        ? clean(element.querySelector(":scope > legend")?.textContent)
        : (graphic ? graphicName(graphic) : "") ||
          text ||
          (element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement
            ? ""
            : clean(element.textContent))) ||
      attribute(element, "title") ||
      attribute(element, "placeholder");
    const title = attribute(element, "title");
    const description = attribute(element, "aria-description");
    const tooltip =
      title || description || textOfIds(attribute(element, "aria-describedby"));
    const icon = graphic ? iconNameOf(element, graphic) : "";
    // The control's own marker only: a panel's marker is not its controls'.
    const { component, variant, size } = markerOf(element);
    return {
      role: roleOf(element),
      name,
      ...(text ? { text } : {}),
      ...(tooltip
        ? {
            tooltip,
            tooltipSource: title
              ? ("title" as const)
              : description
                ? ("aria-description" as const)
                : ("aria-describedby" as const),
          }
        : {}),
      ...(icon ? { icon } : {}),
      ...(box
        ? { iconSize: { width: round(box.width), height: round(box.height) } }
        : {}),
      ...(component
        ? {
            component,
            ...(variant ? { variant } : {}),
            ...(size ? { size } : {}),
          }
        : {}),
    };
  };
  const selected = (element: Element): boolean =>
    ["aria-checked", "aria-selected", "aria-pressed"].some(
      (name) => element.getAttribute(name) === "true",
    ) ||
    !["", "false"].includes(attribute(element, "aria-current")) ||
    (element instanceof HTMLInputElement && element.checked) ||
    (element instanceof HTMLOptionElement && element.selected);
  /** Whether the control says if it is selected, either way. */
  const marked = (element: Element): boolean =>
    ["aria-checked", "aria-selected", "aria-pressed", "aria-current"].some(
      (name) => element.hasAttribute(name),
    ) ||
    (element instanceof HTMLInputElement && element.checked);
  const optionOf = (element: Element): DesignControlOption => ({
    ...factsOf(element, false),
    selected: selected(element),
  });

  const isGroup = (element: Element) =>
    element instanceof HTMLSelectElement || groupRoles.has(roleOf(element));
  const native =
    'button, a[href], input:not([type="hidden"]), select, textarea, summary';
  const elements = [...document.querySelectorAll(`${native}, [role]`)].filter(
    (element) =>
      (element.matches(native) || declaredRole(element) !== undefined) &&
      visible(element),
  );
  if (selectors) {
    const known = new Set(elements);
    return {
      controls: [],
      omitted: 0,
      elements: selectors.map((selector) => {
        let element: Element | null = null;
        try {
          element = document.querySelector(selector);
        } catch {
          // Not a selector this document can resolve.
        }
        if (!element || !known.has(element)) return null;
        const group = isGroup(element);
        const facts = factsOf(element, group);
        if (group || element.matches("input, textarea")) return facts;
        const graphics = drawnGraphicsOf(element);
        const graphic = only(graphics);
        const iconName = graphic ? iconNameOf(element, graphic) : "";
        return {
          ...facts,
          graphics: graphics.length,
          ...(iconName ? { iconName } : {}),
        };
      }),
    };
  }
  const groups = elements.filter(isGroup);
  const controls = elements.filter((element) => !isGroup(element));

  const optionsOf = new Map<Element, Element[]>();
  const claimed = new Set<Element>();
  for (const group of groups) {
    if (group instanceof HTMLSelectElement) {
      optionsOf.set(group, [...group.options]);
      continue;
    }
    // A nested group is its own entry, so it keeps its name.
    const owned = controls.filter(
      (control) =>
        groups.filter((candidate) => candidate.contains(control)).at(-1) ===
        group,
    );
    const wanted = groupRoles.get(roleOf(group));
    const matching = owned.filter((control) => roleOf(control) === wanted);
    const options = matching.length > 0 ? matching : owned;
    optionsOf.set(group, options);
    for (const option of options) claimed.add(option);
  }

  // Same-role siblings are a set of options when one says it is selected; an
  // ordinary row of actions never does.
  const inferred = new Map<Element, Element[]>();
  for (const control of controls) {
    if (claimed.has(control)) continue;
    const siblings = controls.filter(
      (other) =>
        !claimed.has(other) &&
        other.parentElement === control.parentElement &&
        roleOf(other) === roleOf(control),
    );
    const marks = siblings.filter(marked);
    // When several carry a mark, an unmarked sibling is another action.
    const options = marks.length > 1 ? marks : siblings;
    if (marks.length === 0 || options.length < 2 || options[0] !== control)
      continue;
    inferred.set(control, options);
    for (const option of options) claimed.add(option);
  }

  const entries: DesignControl[] = [];
  for (const element of elements) {
    const siblings = inferred.get(element);
    const options = optionsOf.get(element);
    if (siblings) {
      const parent = element.parentElement;
      entries.push({
        role: "group",
        name: parent ? givenName(parent) : "",
        inferred: true,
        options: siblings.map(optionOf),
      });
    } else if (options) {
      // A toolbar that only wraps other groups has nothing of its own to say.
      if (options.length > 0 || roleOf(element) !== "toolbar")
        entries.push({
          ...factsOf(element, true),
          options: options.map(optionOf),
        });
    } else if (!claimed.has(element)) entries.push(factsOf(element, false));
  }
  return {
    controls: entries.slice(0, LIMIT),
    omitted: Math.max(0, entries.length - LIMIT),
  };
}
