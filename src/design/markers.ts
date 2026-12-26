/**
 * Component markers in an HTML board's source. A board exported from a design
 * tool names the component behind each control in its markup, and rendering
 * removes that tag. Each marker is tagged in the served HTML, the tag follows
 * the marker to the element it renders, and observation reads it back.
 */
import type { ObservationArtifactV2 } from "../checks/types.js";
import type { ComponentMarkersConfig } from "../schemas/design.js";

export const COMPONENT_ATTRIBUTE = "data-idiom-component";

export type BoardComponent = {
  /** The marker's position in the source, from 0. */
  i: number;
  name: string;
  scope?: string | undefined;
  variant?: string | undefined;
  size?: string | undefined;
};
export type BoardMarker = BoardComponent & { line: number };

/** Elements whose content the browser reads as text, not markup. */
const rawText = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "noscript",
  "iframe",
  "xmp",
  "noembed",
  "noframes",
]);
const entities: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
};
const decode = (value: string) =>
  value.replace(
    /&(?:lt|gt|amp|quot|#39);/g,
    (entity) => entities[entity] ?? "",
  );

type StartTag = {
  name: string;
  /** Offset just after the tag name. */
  nameEnd: number;
  /** Offset just after the closing `>`. */
  end: number;
  attributes: Map<string, string>;
};

/** The start tag at `start`, or undefined when the source ends inside it. */
function readStartTag(html: string, start: number): StartTag | undefined {
  const until = (from: number, stop: RegExp) => {
    let at = from;
    while (at < html.length && !stop.test(html[at] as string)) at++;
    return at;
  };
  const nameEnd = until(start + 1, /[\s/>]/);
  const attributes = new Map<string, string>();
  let at = nameEnd;
  while (true) {
    at = until(at, /[^\s/]/);
    if (at >= html.length) return undefined;
    if (html[at] === ">")
      return {
        name: html.slice(start + 1, nameEnd).toLowerCase(),
        nameEnd,
        end: at + 1,
        attributes,
      };
    const keyEnd = until(at + 1, /[\s/>=]/);
    const key = html.slice(at, keyEnd).toLowerCase();
    let value = "";
    at = until(keyEnd, /\S/);
    if (html[at] === "=") {
      at = until(at + 1, /\S/);
      const quote = html[at];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, at + 1);
        if (close === -1) return undefined;
        value = html.slice(at + 1, close);
        at = close + 1;
      } else {
        const close = until(at, /[\s>]/);
        value = html.slice(at, close);
        at = close;
      }
    }
    // As in the browser, the first of two equal attributes wins.
    if (!attributes.has(key)) attributes.set(key, decode(value));
  }
}

function markerReader(config: ComponentMarkersConfig | undefined) {
  const attributes = (
    config?.attributes ?? ["component-from-global-scope"]
  ).map((name) => name.toLowerCase());
  const tags = (config?.tags ?? []).map((pattern) => {
    const [before = "", after = ""] = pattern.toLowerCase().split("*");
    return new RegExp(`^${before}(.+)${after}$`);
  });
  const variantKey = (config?.variant ?? "variant").toLowerCase();
  const sizeKey = (config?.size ?? "size").toLowerCase();
  return (tag: StartTag): Omit<BoardComponent, "i"> | undefined => {
    const value =
      attributes
        .map((name) => tag.attributes.get(name)?.trim())
        .find((name) => name) ??
      tags.map((pattern) => pattern.exec(tag.name)?.[1]).find((name) => name);
    if (!value) return undefined;
    const dot = value.lastIndexOf(".");
    const scoped = dot > 0 && dot < value.length - 1;
    const variant = tag.attributes.get(variantKey)?.trim();
    const size = tag.attributes.get(sizeKey)?.trim();
    return {
      name: scoped ? value.slice(dot + 1) : value,
      ...(scoped ? { scope: value.slice(0, dot) } : {}),
      ...(variant ? { variant } : {}),
      ...(size ? { size } : {}),
    };
  };
}

/** Tag every component marker in a board's source; other markup is untouched. */
export function findComponentMarkers(
  html: string,
  config?: ComponentMarkersConfig,
): { html: string; markers: BoardMarker[] } {
  const read = markerReader(config);
  const markers: BoardMarker[] = [];
  let output = "",
    copied = 0,
    at = 0,
    line = 1,
    counted = 0;
  while (true) {
    at = html.indexOf("<", at);
    if (at === -1) break;
    if (html.startsWith("<!--", at)) {
      const close = html.indexOf("-->", at + 2);
      if (close === -1) break;
      at = close + 3;
      continue;
    }
    if (!/[a-z]/i.test(html[at + 1] ?? "")) {
      at++;
      continue;
    }
    const tag = readStartTag(html, at);
    if (!tag) break;
    const component = tag.attributes.has(COMPONENT_ATTRIBUTE)
      ? undefined
      : read(tag);
    if (component) {
      for (; counted < at; counted++) if (html[counted] === "\n") line++;
      const tagged: BoardComponent = { i: markers.length, ...component };
      markers.push({ ...tagged, line });
      const value = JSON.stringify(tagged)
        .replaceAll("&", "&amp;")
        .replaceAll("'", "&#39;");
      output += `${html.slice(copied, tag.nameEnd)} ${COMPONENT_ATTRIBUTE}='${value}'`;
      copied = tag.nameEnd;
    }
    at = tag.end;
    if (rawText.has(tag.name)) {
      const close = new RegExp(`</${tag.name}(?=[\\s/>])`, "gi");
      close.lastIndex = at;
      const found = close.exec(html);
      if (!found) break;
      at = found.index;
    }
  }
  return { html: output + html.slice(copied), markers };
}

/** The component a board element renders, from its observed attributes. */
export function boardComponent(element: {
  attributes: Record<string, string>;
}): BoardComponent | undefined {
  const raw = element.attributes[COMPONENT_ATTRIBUTE];
  if (raw === undefined) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<Record<string, unknown>> | null;
    if (typeof value?.i !== "number" || typeof value.name !== "string")
      return undefined;
    const text = (key: "scope" | "variant" | "size") =>
      typeof value[key] === "string" ? { [key]: value[key] } : {};
    return {
      i: value.i,
      name: value.name,
      ...text("scope"),
      ...text("variant"),
      ...text("size"),
    };
  } catch {
    return undefined;
  }
}

/** `Button neutral icon-sm`: the name, then the variant and size it has. */
export function componentLabel(
  component: Pick<BoardComponent, "name" | "variant" | "size">,
): string {
  return [component.name, component.variant, component.size]
    .filter(Boolean)
    .join(" ");
}

/** One note per marker that no observed element carries. */
export function untiedMarkerNotes(
  markers: readonly BoardMarker[],
  observations: Pick<ObservationArtifactV2, "elements">,
): string[] {
  const tied = new Set(
    observations.elements.map((element) => boardComponent(element)?.i),
  );
  return markers
    .filter((marker) => !tied.has(marker.i))
    .map(
      (marker) =>
        `component marker ${componentLabel(marker)} (line ${marker.line}) was not found on a rendered element`,
    );
}

/**
 * Page init script: when a script swaps one tagged element for one other, the
 * new element takes the tag. Anything less certain leaves the marker untied.
 * Serialized into the page, so it can use nothing from this module.
 */
export function carryComponentMarkers(): void {
  const attribute = "data-idiom-component";
  const elements = (nodes: NodeList) =>
    [...nodes].filter((node): node is Element => node.nodeType === 1);
  new MutationObserver((records) => {
    for (const record of records) {
      const [from, ...others] = elements(record.removedNodes);
      const [to, ...more] = elements(record.addedNodes);
      if (!from || !to || others.length > 0 || more.length > 0) continue;
      const value = from.getAttribute(attribute);
      // Still connected: it was moved, for example into its replacement.
      if (value === null || from.isConnected || to.hasAttribute(attribute))
        continue;
      to.setAttribute(attribute, value);
    }
  }).observe(document, { childList: true, subtree: true });
}

/**
 * Run once the board has settled: a tag on a bare wrapper (a custom tag, or a
 * `div`/`span` that has no role or text and paints nothing) moves to the
 * wrapper's only child. Not done while the board is still rendering, because
 * its scripts may yet replace the marker itself. Serialized into the page.
 */
export function unwrapComponentMarkers(): void {
  const attribute = "data-idiom-component";
  const bare = (element: Element) => {
    const tag = element.localName;
    if (
      !(tag.includes("-") || tag === "div" || tag === "span") ||
      element.shadowRoot ||
      element.hasAttribute("role") ||
      element.children.length !== 1 ||
      [...element.childNodes].some(
        (node) => node.nodeType === 3 && node.textContent?.trim(),
      )
    )
      return false;
    const style = getComputedStyle(element);
    return (
      ["transparent", "rgba(0, 0, 0, 0)"].includes(style.backgroundColor) &&
      style.backgroundImage === "none" &&
      style.boxShadow === "none" &&
      [
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ].every((width) => Number.parseFloat(width) === 0)
    );
  };
  for (const tagged of document.querySelectorAll(`[${attribute}]`)) {
    let element = tagged;
    while (bare(element)) {
      const child = element.firstElementChild;
      const value = element.getAttribute(attribute);
      if (!child || value === null) break;
      const held = child.getAttribute(attribute);
      // Another component's tag stays; the same tag twice is one component.
      if (held !== null && held !== value) break;
      element.removeAttribute(attribute);
      child.setAttribute(attribute, value);
      element = child;
    }
  }
}
