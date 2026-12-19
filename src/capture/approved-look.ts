import type { Page } from "playwright";
import {
  APPROVED_LOOK_CAP,
  type ApprovedLookDiscovery,
  type ApprovedLookObservation,
  type ApprovedLookTarget,
  approvedLookDiscoverySchema,
  approvedLookObservationSchema,
  COPIES_CAP,
} from "../approved/schema.js";

export { APPROVED_LOOK_CAP, COPIES_CAP };
/** Controls `idiom approve --all` approves in one state. */
export const APPROVE_ALL_CAP = 200;
/** Candidates `idiom approve --all`'s discovery fingerprints per tuple. */
export const DISCOVERY_CAP = 600;

/**
 * Roles that contain controls rather than being one. `approve --all` never
 * offers them: an approved toolbar or dialog would swallow its buttons, since
 * nested matches collapse to the outermost.
 */
export const CONTAINER_ROLES = [
  "presentation",
  "none",
  "main",
  "navigation",
  "region",
  "banner",
  "contentinfo",
  "complementary",
  "form",
  "search",
  "list",
  "listbox",
  "grid",
  "treegrid",
  "table",
  "rowgroup",
  "toolbar",
  "group",
  "tablist",
  "menu",
  "menubar",
  "radiogroup",
  "tree",
  "dialog",
  "alertdialog",
  "document",
  "application",
  "feed",
  "log",
  "status",
  "tabpanel",
] as const;

/**
 * Form fields are approved one by one: each answers to its own label, size
 * and place, so they never form a repeated group.
 */
const FORM_FIELD_TAGS = ["input", "select", "textarea", "label"];
const FORM_FIELD_ROLES = [
  "textbox",
  "searchbox",
  "combobox",
  "spinbutton",
  "slider",
];

/** State attributes that split a repeated group (a selected tile stands apart). */
const GROUP_STATE_ATTRIBUTES = [
  "aria-selected",
  "aria-current",
  "aria-pressed",
  "aria-checked",
  "aria-expanded",
  "aria-disabled",
  "disabled",
];

type WalkInput =
  | {
      mode: "targets";
      targets: ApprovedLookTarget[];
      copiesCap: number;
      stateAttributes: string[];
    }
  | {
      mode: "discover";
      cap: number;
      containerRoles: string[];
      formFieldTags: string[];
      formFieldRoles: string[];
      stateAttributes: string[];
    };

/**
 * Resolve each approved-control target in the page and record its look: the
 * control's box, radius, border, fill and padding, plus the order, kind,
 * font and placement of its visible parts. A text element that draws its
 * own border, fill, shadow, radius or padding records that frame with its
 * text. A target is a CSS selector that
 * matches exactly one element, or else an accessible name that matches
 * exactly one interactive or role-bearing element. A grouped target also
 * records every other visible element matching its group as `copies`: all
 * of them up to `COPIES_CAP`, an evenly spaced sample across the whole group
 * above it, with `copiesSeen` counting them all.
 */
export async function captureApprovedLooks(
  page: Page,
  targets: readonly (string | ApprovedLookTarget)[],
): Promise<ApprovedLookObservation[]> {
  const raw = (await page.evaluate<unknown, WalkInput>(walk, {
    mode: "targets",
    targets: targets
      .slice(0, APPROVED_LOOK_CAP)
      .map((entry) => (typeof entry === "string" ? { target: entry } : entry)),
    copiesCap: COPIES_CAP,
    stateAttributes: GROUP_STATE_ATTRIBUTES,
  })) as unknown[];
  return raw.map((entry) => approvedLookObservationSchema.parse(entry));
}

/**
 * Every visible interactive or role-bearing control (the elements a single
 * approve resolves names against, less container roles and
 * `tabindex="-1"`-only elements), with a target that resolves back to
 * exactly it through the same rule, its look, and the key that groups
 * repeated copies: its stable classes, else its test id, else its explicit
 * role. Form fields and controls with none of these have an empty key and
 * never group. A control with no such target carries `skipped`.
 */
export async function discoverApprovableControls(
  page: Page,
): Promise<ApprovedLookDiscovery> {
  return approvedLookDiscoverySchema.parse(
    await page.evaluate<unknown, WalkInput>(walk, {
      mode: "discover",
      cap: DISCOVERY_CAP,
      containerRoles: [...CONTAINER_ROLES],
      formFieldTags: FORM_FIELD_TAGS,
      formFieldRoles: FORM_FIELD_ROLES,
      stateAttributes: GROUP_STATE_ATTRIBUTES,
    }),
  );
}

// Runs in the page: keep it self-contained.
function walk(input: WalkInput): unknown {
  // Copied verbatim from observe's selectorFor so approved-look selectors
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
      if (document.querySelectorAll(candidate).length === 1) return candidate;
    }
    for (const name of stableAttributes) {
      const value = element.getAttribute(name);
      if (value) {
        const candidate = `${element.tagName.toLowerCase()}[${name}=${JSON.stringify(value)}]`;
        if (document.querySelectorAll(candidate).length === 1) return candidate;
      }
    }
    const classes = [...element.classList]
      .filter((value) => !generatedClass(value))
      .sort()
      .slice(0, 3);
    if (classes.length > 0) {
      const candidate = `${element.tagName.toLowerCase()}${classes.map((value) => `.${CSS.escape(value)}`).join("")}`;
      if (document.querySelectorAll(candidate).length === 1) return candidate;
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

  const collapse = (text: string) => text.replace(/\s+/g, " ").trim();
  const textOf = (element: Element): string =>
    element instanceof HTMLElement
      ? element.innerText
      : (element.textContent ?? "");
  // Simplified accname, as the a11y-tree walk: aria-labelledby,
  // aria-label, alt, title, then the visible text.
  const nameOf = (element: Element): string => {
    const ids = element.getAttribute("aria-labelledby");
    if (ids) {
      const text = collapse(
        ids
          .split(/\s+/)
          .map((id) => {
            const target = id ? document.getElementById(id) : null;
            return target ? textOf(target) : "";
          })
          .join(" "),
      );
      if (text) return text;
    }
    for (const attribute of ["aria-label", "alt", "title"]) {
      const value = collapse(element.getAttribute(attribute) ?? "");
      if (value) return value;
    }
    const labels = (element as HTMLInputElement).labels;
    if (labels && labels.length > 0) {
      const text = collapse(
        [...labels].map((label) => textOf(label)).join(" "),
      );
      if (text) return text;
    }
    return collapse(textOf(element));
  };
  const candidateSelector =
    "a[href], button, input, select, textarea, summary, label, [role], [tabindex]";

  const visible = (element: Element): boolean => {
    if (element.closest("[aria-hidden='true'], [hidden], [inert]"))
      return false;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility !== "visible")
      return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const transparent = (color: string) =>
    color === "transparent" || /^rgba\(.*,\s*0\)$/.test(color);
  const px = (value: string) => {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const half = (value: number) => Math.round(value * 2) / 2;
  const radiusOf = (style: CSSStyleDeclaration, width: number) =>
    [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomRightRadius,
      style.borderBottomLeftRadius,
    ].map((value) => {
      const first = value.split(" ")[0] ?? "0";
      return half(first.endsWith("%") ? (px(first) / 100) * width : px(first));
    }) as [number, number, number, number];
  const borderOf = (style: CSSStyleDeclaration) => {
    const sides = ["Top", "Right", "Bottom", "Left"] as const;
    const widths = sides.map((side) =>
      style.getPropertyValue(`border-${side.toLowerCase()}-style`) === "none"
        ? 0
        : half(
            px(style.getPropertyValue(`border-${side.toLowerCase()}-width`)),
          ),
    ) as [number, number, number, number];
    let widest = 0;
    widths.forEach((width, index) => {
      if (width > (widths[widest] ?? 0)) widest = index;
    });
    const side = (sides[widest] ?? "Top").toLowerCase();
    const drawn = widths.some((width) => width > 0);
    return {
      width: widths,
      style: drawn ? style.getPropertyValue(`border-${side}-style`) : "none",
      color: drawn ? style.getPropertyValue(`border-${side}-color`) : "none",
    };
  };
  const fillOf = (style: CSSStyleDeclaration) => {
    const color = transparent(style.backgroundColor)
      ? "transparent"
      : style.backgroundColor;
    return style.backgroundImage && style.backgroundImage !== "none"
      ? `${color}+image`
      : color;
  };
  const paddingOf = (style: CSSStyleDeclaration) =>
    [
      style.paddingTop,
      style.paddingRight,
      style.paddingBottom,
      style.paddingLeft,
    ].map((value) => half(px(value))) as [number, number, number, number];
  const effectiveBackground = (element: Element | null): string => {
    for (let current = element; current; current = current.parentElement) {
      const color = getComputedStyle(current).backgroundColor;
      if (!transparent(color)) return color;
    }
    return "rgb(255, 255, 255)";
  };
  const directText = (element: Element): Text[] =>
    [...element.childNodes].filter(
      (node): node is Text =>
        node.nodeType === Node.TEXT_NODE && !!node.textContent?.trim(),
    );

  type Rect = { x: number; y: number; width: number; height: number };
  type Part = {
    kind: "text" | "image" | "icon" | "control" | "frame";
    text?: string;
    font?: { family: string; weight: number; size: number };
    rect: Rect;
    radius?: [number, number, number, number];
    border?: ReturnType<typeof borderOf>;
    fill?: string;
    frame?: {
      rect: Rect;
      radius: [number, number, number, number];
      border: ReturnType<typeof borderOf>;
      fill: string;
      padding: [number, number, number, number];
    };
  };

  const fingerprint = (control: Element) => {
    const box = control.getBoundingClientRect();
    const style = getComputedStyle(control);
    const relative = (rect: DOMRect | Rect): Rect => ({
      x: half(rect.x - box.x),
      y: half(rect.y - box.y),
      width: half(rect.width),
      height: half(rect.height),
    });
    const parts: Part[] = [];
    // A child text element's own frame: a label turned into a pill or
    // card. The control's own text is the control box, never a frame.
    const textFrame = (element: Element): Part["frame"] => {
      const own = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const border = borderOf(own);
      const radius = radiusOf(own, rect.width);
      const padding = paddingOf(own);
      const bordered =
        border.width.some((width) => width > 0) && !transparent(border.color);
      const filled =
        (!transparent(own.backgroundColor) &&
          own.backgroundColor !== effectiveBackground(element.parentElement)) ||
        (!!own.backgroundImage && own.backgroundImage !== "none");
      const shadowed = own.boxShadow !== "none" && own.boxShadow !== "";
      const rounded = radius.some((value) => value > 0);
      const padded = padding.some((value) => value > 0);
      if (!(bordered || filled || shadowed || rounded || padded))
        return undefined;
      return {
        rect: relative(rect),
        radius,
        border,
        fill: fillOf(own),
        padding,
      };
    };
    const textPart = (element: Element, nodes: Text[], framed = false) => {
      const range = document.createRange();
      let left = Number.POSITIVE_INFINITY;
      let top = Number.POSITIVE_INFINITY;
      let right = Number.NEGATIVE_INFINITY;
      let bottom = Number.NEGATIVE_INFINITY;
      for (const node of nodes) {
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        left = Math.min(left, rect.left);
        top = Math.min(top, rect.top);
        right = Math.max(right, rect.right);
        bottom = Math.max(bottom, rect.bottom);
      }
      if (!Number.isFinite(left)) return;
      const own = getComputedStyle(element);
      const frame = framed ? textFrame(element) : undefined;
      parts.push({
        kind: "text",
        text: collapse(
          nodes.map((node) => node.textContent ?? "").join(" "),
        ).slice(0, 60),
        font: {
          family: (own.fontFamily.split(",")[0] ?? "")
            .trim()
            .replace(/^["']|["']$/g, "")
            .toLowerCase(),
          weight: Number.parseInt(own.fontWeight, 10) || 400,
          size: half(px(own.fontSize)),
        },
        rect: relative({
          x: left,
          y: top,
          width: right - left,
          height: bottom - top,
        }),
        ...(frame ? { frame } : {}),
      });
    };
    // The control's own text is its label part; the control itself is
    // never a part.
    const ownText = directText(control);
    if (ownText.length) textPart(control, ownText);
    const walk = (parent: Element) => {
      for (const element of [...parent.children]) {
        if (element.getAttribute("aria-hidden") === "true") continue;
        const tag = element.tagName.toLowerCase();
        if (tag === "script" || tag === "style" || tag === "template") continue;
        const own = getComputedStyle(element);
        if (own.display === "none") continue;
        const rect = element.getBoundingClientRect();
        const sized = rect.width > 0 && rect.height > 0;
        const shown = own.visibility === "visible" && sized;
        if (["input", "select", "textarea", "button"].includes(tag) && shown) {
          parts.push({ kind: "control", rect: relative(rect) });
          continue;
        }
        if (tag === "svg") {
          if (shown) parts.push({ kind: "icon", rect: relative(rect) });
          continue;
        }
        if (["img", "picture", "video", "canvas"].includes(tag)) {
          if (shown)
            parts.push({
              kind: Math.min(rect.width, rect.height) < 24 ? "icon" : "image",
              rect: relative(rect),
            });
          continue;
        }
        const text = directText(element);
        if (shown && text.length) textPart(element, text, true);
        else if (shown && /url\(/.test(own.backgroundImage)) {
          parts.push({
            kind: Math.min(rect.width, rect.height) < 24 ? "icon" : "image",
            rect: relative(rect),
          });
        } else if (shown) {
          const border = borderOf(own);
          const bordered =
            border.width.some((width) => width > 0) &&
            !transparent(border.color);
          const shadowed = own.boxShadow !== "none" && own.boxShadow !== "";
          const filled =
            !transparent(own.backgroundColor) &&
            own.backgroundColor !== effectiveBackground(element.parentElement);
          if (bordered || shadowed || filled)
            parts.push({
              kind: "frame",
              rect: relative(rect),
              radius: radiusOf(own, rect.width),
              border,
              fill: fillOf(own),
            });
        }
        if (element.shadowRoot) walk(element.shadowRoot as unknown as Element);
        walk(element);
      }
    };
    if (control.shadowRoot) walk(control.shadowRoot as unknown as Element);
    walk(control);

    const rtl = style.direction === "rtl";
    parts.sort((a, b) => a.rect.y - b.rect.y);
    const rows: Part[][] = [];
    for (const part of parts) {
      const row = rows[rows.length - 1];
      const top = row?.[0]?.rect.y;
      if (row && top !== undefined && part.rect.y - top <= 4) row.push(part);
      else rows.push([part]);
    }
    const ordered = rows
      .flatMap((row) =>
        row.sort((a, b) =>
          rtl
            ? b.rect.x + b.rect.width - (a.rect.x + a.rect.width)
            : a.rect.x - b.rect.x,
        ),
      )
      .slice(0, 16);
    const gaps: number[] = [];
    for (let index = 1; index < ordered.length; index++) {
      const a = ordered[index - 1] as Part;
      const b = ordered[index] as Part;
      const overlapY =
        Math.min(a.rect.y + a.rect.height, b.rect.y + b.rect.height) -
        Math.max(a.rect.y, b.rect.y);
      gaps.push(
        half(
          overlapY > 0
            ? Math.max(
                0,
                b.rect.x - (a.rect.x + a.rect.width),
                a.rect.x - (b.rect.x + b.rect.width),
              )
            : Math.max(0, b.rect.y - (a.rect.y + a.rect.height)),
        ),
      );
    }
    return {
      version: 2 as const,
      box: { width: half(box.width), height: half(box.height) },
      radius: radiusOf(style, box.width),
      border: borderOf(style),
      fill: fillOf(style),
      padding: paddingOf(style),
      parts: ordered,
      gaps,
    };
  };

  // Nested matches (a label around its input) collapse to the outermost.
  const outermost = (elements: Element[]) =>
    elements.filter(
      (element) =>
        !elements.some((other) => other !== element && other.contains(element)),
    );
  const resolve = (target: string) => {
    let bySelector: Element[] | undefined;
    try {
      bySelector = [...document.querySelectorAll(target)];
    } catch {
      bySelector = undefined;
    }
    if (bySelector?.length === 1)
      return {
        match: "selector" as const,
        element: bySelector[0] as Element,
      };
    const wanted = collapse(target).toLowerCase();
    const byName = outermost(
      [...document.querySelectorAll(candidateSelector)].filter(
        (element) =>
          visible(element) && nameOf(element).toLowerCase() === wanted,
      ),
    );
    if (byName.length === 1)
      return { match: "name" as const, element: byName[0] as Element };
    const many =
      byName.length > 1
        ? byName
        : bySelector && bySelector.length > 1
          ? bySelector
          : [];
    return many.length
      ? {
          status: "ambiguous" as const,
          reason: `${many.length} elements match`,
          candidates: many.slice(0, 5).map(selectorFor),
        }
      : {
          status: "missing" as const,
          reason: "no element matches it as a selector or accessible name",
        };
  };

  const stateAttributesOf = (
    element: Element,
    names: readonly string[],
  ): Record<string, string> => {
    const attributes: Record<string, string> = {};
    for (const name of names) {
      const value = element.getAttribute(name);
      if (value !== null) attributes[name] = value;
    }
    return attributes;
  };
  const sameAttributes = (
    left: Record<string, string>,
    right: Record<string, string>,
  ) => {
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every((key) => left[key] === right[key])
    );
  };
  const documentRect = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return {
      x: rect.x + scrollX,
      y: rect.y + scrollY,
      width: rect.width,
      height: rect.height,
    };
  };
  const matchesOf = (selector: string): Element[] => {
    try {
      return [...document.querySelectorAll(selector)];
    } catch {
      return [];
    }
  };

  if (input.mode === "discover") {
    const containers = new Set(input.containerRoles);
    const native = "a[href], button, input, select, textarea, summary, label";
    const offered = (element: Element) => {
      const role = element.getAttribute("role")?.trim().toLowerCase();
      if (role && containers.has(role)) return false;
      if (role || element.matches(native)) return true;
      return element.getAttribute("tabindex")?.trim() !== "-1";
    };
    const all = outermost(
      [...document.querySelectorAll(candidateSelector)].filter(
        (element) => visible(element) && offered(element),
      ),
    );
    const listed = all.slice(0, input.cap);
    const pageWidth = Math.max(
      document.documentElement.scrollWidth,
      document.body?.scrollWidth ?? 0,
    );
    const pageHeight = Math.max(
      document.documentElement.scrollHeight,
      document.body?.scrollHeight ?? 0,
    );
    const groupCounts = new Map<string, Element[]>();
    const visibleMatches = (selector: string) => {
      let found = groupCounts.get(selector);
      if (!found) {
        found = matchesOf(selector).filter(visible);
        groupCounts.set(selector, found);
      }
      return found;
    };
    const stableClasses = (element: Element) =>
      [...element.classList].filter((value) => !generatedClass(value)).sort();
    const formTags = new Set(input.formFieldTags);
    const formRoles = new Set(input.formFieldRoles);
    // Only a shared signature groups: same-style siblings alone do not.
    const groupSelectorOf = (element: Element) => {
      const tag = element.tagName.toLowerCase();
      const role = element.getAttribute("role")?.trim().toLowerCase();
      if (formTags.has(tag) || (role && formRoles.has(role))) return "";
      const classes = stableClasses(element);
      if (classes.length)
        return `${tag}${classes.map((value) => `.${CSS.escape(value)}`).join("")}`;
      for (const name of ["data-testid", "data-test"]) {
        const value = element.getAttribute(name);
        if (value) return `${tag}[${name}=${JSON.stringify(value)}]`;
      }
      const explicit = element.getAttribute("role");
      if (explicit) return `${tag}[role=${JSON.stringify(explicit)}]`;
      return "";
    };
    const accepts = (target: string, element: Element) =>
      target.length >= 1 &&
      target.length <= 400 &&
      (() => {
        const resolved = resolve(target);
        return "element" in resolved && resolved.element === element
          ? resolved.match
          : undefined;
      })();
    const controls = listed.map((element) => {
      const selector = selectorFor(element);
      const name = nameOf(element).slice(0, 120);
      const rect = documentRect(element);
      const groupSelector = groupSelectorOf(element);
      const attributes = stateAttributesOf(element, input.stateAttributes);
      const groupMatches = groupSelector
        ? visibleMatches(groupSelector).filter((match) =>
            sameAttributes(
              stateAttributesOf(match, input.stateAttributes),
              attributes,
            ),
          ).length
        : 0;
      const base = {
        selector,
        name,
        rect,
        groupSelector,
        attributes,
        groupMatches,
      };
      if (
        rect.width > pageWidth + 1 ||
        rect.height > pageHeight + 1 ||
        rect.x + rect.width <= 0 ||
        rect.y + rect.height <= 0 ||
        rect.x >= pageWidth ||
        rect.y >= pageHeight
      )
        return { ...base, skipped: "outside the captured page" };
      const look = { ...base, fingerprint: fingerprint(element) };
      const structural = selector.startsWith("body > ");
      const fullName = nameOf(element);
      for (const target of [
        ...(structural ? [] : [selector]),
        fullName,
        ...(structural ? [selector] : []),
      ]) {
        const match = accepts(target, element);
        if (match) return { ...look, target, match };
      }
      return {
        ...look,
        skipped:
          structural && selector.length > 400
            ? "no unique selector or accessible name under 400 characters"
            : "the name and selector both resolve to another element",
      };
    });
    return { controls, truncated: all.length > listed.length };
  }

  return input.targets.map(({ target, group }) => {
    const resolved = resolve(target);
    if (!("element" in resolved)) return { target, ...resolved };
    const element = resolved.element;
    if (!visible(element))
      return {
        target,
        status: "missing" as const,
        reason: "it matched an element that is hidden or has no size",
        candidates: [selectorFor(element)],
      };
    const seen = group
      ? matchesOf(group.selector).filter(
          (candidate) =>
            candidate !== element &&
            visible(candidate) &&
            sameAttributes(
              stateAttributesOf(candidate, input.stateAttributes),
              group.attributes,
            ),
        )
      : undefined;
    // Every copy up to the bound; above it, evenly spaced across the group.
    const cap = input.copiesCap;
    const sampled =
      seen && seen.length > cap
        ? Array.from(
            { length: cap },
            (_, index) =>
              seen[Math.floor((index * seen.length) / cap)] as Element,
          )
        : seen;
    const copies = sampled?.map((copy) => ({
      selector: selectorFor(copy),
      rect: documentRect(copy),
      fingerprint: fingerprint(copy),
    }));
    return {
      target,
      status: "found" as const,
      match: resolved.match,
      selector: selectorFor(element),
      name: nameOf(element).slice(0, 120),
      rect: documentRect(element),
      fingerprint: fingerprint(element),
      ...(copies && seen ? { copies, copiesSeen: seen.length } : {}),
    };
  });
}
