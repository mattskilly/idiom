import type { Page } from "playwright";
import type {
  FocusFrameNotJudged,
  FocusObscuredObservation,
  FocusVisibleObservation,
  GeometryScan,
  KeyboardTrapObservation,
} from "../checks/types.js";
import { parkPointer } from "./touch.js";

export type FocusSweepOptions = {
  /** Most Tab stops to take; the scan is partial when reached. */
  maxStops: number;
  /** Selectors whose controls (and descendants) are not judged. */
  ignore: string[];
  /** Wall-clock budget for the sweep; the scan is partial when exceeded. */
  budgetMs?: number | undefined;
  monotonicNow?: (() => number) | undefined;
  /** Tests a Tab cycle that never reaches the end of the page (WCAG 2.1.2). */
  keyboardTrap?: RuleSweepOptions | undefined;
  /** Hit-tests each focus stop for full cover by other content (WCAG 2.4.11). */
  focusObscured?: RuleSweepOptions | undefined;
};

export type RuleSweepOptions = {
  enabled: boolean;
  /** Selectors whose controls (and descendants) are not judged. */
  ignore: string[];
};

export type FocusSweepResult = {
  focusVisible: GeometryScan<FocusVisibleObservation>;
  /** Absent when the rule is disabled. */
  keyboardTrap?: GeometryScan<KeyboardTrapObservation>;
  /** Absent when the rule is disabled. */
  focusObscured?: GeometryScan<FocusObscuredObservation>;
  /** Visible cross-origin iframes the sweep cannot enter; absent when none. */
  focusFramesNotJudged?: FocusFrameNotJudged[];
  /** The Escape test changed the page; the state must be reached again. */
  pageChanged: boolean;
};

type Stop =
  | { kind: "end" }
  | { kind: "skip" }
  | { kind: "stuck"; at: string }
  | {
      kind: "cycle";
      members: number;
      /** Selector of the cycle's first member. */
      at: string;
      /** Set when the cycle is not judged: what it runs through. */
      unjudged?: string;
    }
  | {
      kind: "record";
      record?: FocusVisibleObservation;
      obscured?: Omit<FocusObscuredObservation, "elapsedMs">;
    };

type Sweep = {
  step: (pressed: boolean, at: number) => Stop;
  inside: () => boolean;
  releasedByContext: () => { outside: number; closer: boolean };
  watch: () => void;
  afterEscape: () => {
    gone: boolean;
    outside: boolean;
    same: boolean;
    mutated: boolean;
  };
  trap: (
    presses: number,
    outcome: KeyboardTrapObservation["escape"],
  ) => Omit<KeyboardTrapObservation, "elapsedMs">;
  settle: () => void;
  reach: (scoped: boolean) => { reached: number; total: number };
  notJudged: () => FocusFrameNotJudged[];
};

const call = <K extends keyof Sweep>(
  page: Page,
  key: K,
  args: unknown[] = [],
) =>
  page.evaluate(
    ({ key, args }) =>
      (
        (window as unknown as { __idiomFocusSweep: Record<string, unknown> })
          .__idiomFocusSweep[key] as (...a: unknown[]) => unknown
      )(...args),
    { key, args },
  ) as Promise<ReturnType<Sweep[K]>>;

/**
 * Tabs through the page and records, for each keyboard focus stop, which
 * painted properties changed against the resting state. Runs after saved
 * evidence (focus rings never reach the screenshot) and restores the page.
 * The same walk hit-tests each stop for full cover (focus-obscured) and, when
 * focus comes back round without reaching the end of the page, tests that
 * cycle as a keyboard trap. A cycle that lets focus go does not end the walk:
 * it carries on from where focus landed. Focus is followed into same-origin
 * iframes; visible cross-origin iframes are listed as not judged. When the
 * walk stops before the end, the scans are partial and the reason says how
 * many focusable controls it reached and why it stopped. An open modal that
 * holds focus, with every control in it reached, is not partial: the
 * controls behind it are not counted as unreached.
 */
export async function sweepFocusVisible(
  page: Page,
  options: FocusSweepOptions,
): Promise<FocusSweepResult> {
  const now = options.monotonicNow ?? (() => performance.now());
  const started = now();
  const trapOn = options.keyboardTrap?.enabled === true;
  const obscuredOn = options.focusObscured?.enabled === true;
  await parkPointer(page);
  await page.evaluate(
    ({
      ignore,
      trapIgnore,
      obscuredIgnore,
      trapOn,
      obscuredOn,
    }: {
      ignore: string[];
      trapIgnore: string[];
      obscuredIgnore: string[];
      trapOn: boolean;
      obscuredOn: boolean;
    }) => {
      const properties = [
        "outlineStyle",
        "outlineWidth",
        "outlineColor",
        "boxShadow",
        "borderTopColor",
        "borderRightColor",
        "borderBottomColor",
        "borderLeftColor",
        "borderTopWidth",
        "borderRightWidth",
        "borderBottomWidth",
        "borderLeftWidth",
        "backgroundColor",
        "color",
        "textDecorationLine",
        "opacity",
        "transform",
        "clip",
        "clipPath",
      ] as const;
      // Controls in same-origin frames are measured with their own window.
      const viewOf = (element: Element): Window =>
        element.ownerDocument.defaultView ?? window;
      const cs = (element: Element, pseudo?: string | null) =>
        viewOf(element).getComputedStyle(element, pseudo ?? null);
      const readable = (frame: Element): Document | null => {
        try {
          return (frame as HTMLIFrameElement).contentDocument;
        } catch {
          return null;
        }
      };
      const isFrame = (element: Element) =>
        element.tagName === "IFRAME" || element.tagName === "FRAME";
      // The frame elements holding an element, innermost first.
      const frameChain = (element: Element) => {
        const chain: Element[] = [];
        let view: Window | null = element.ownerDocument.defaultView;
        while (view !== null && view !== window) {
          const frame: Element | null = view.frameElement;
          if (frame === null) break;
          chain.push(frame);
          view = frame.ownerDocument.defaultView;
        }
        return chain;
      };
      // Where a frame's content box starts, in its parent's viewport.
      const frameOffset = (frame: Element) => {
        const rect = frame.getBoundingClientRect();
        const style = cs(frame);
        return {
          x:
            rect.left + frame.clientLeft + Number.parseFloat(style.paddingLeft),
          y: rect.top + frame.clientTop + Number.parseFloat(style.paddingTop),
        };
      };
      // A box in top-level viewport coordinates.
      const topRect = (element: Element) => {
        const r = element.getBoundingClientRect();
        let x = r.x;
        let y = r.y;
        for (const frame of frameChain(element)) {
          const offset = frameOffset(frame);
          x += offset.x;
          y += offset.y;
        }
        return { x, y, width: r.width, height: r.height };
      };
      const read = (style: CSSStyleDeclaration, pseudo: boolean) => {
        const values: Record<string, string> = {};
        for (const property of properties) values[property] = style[property];
        // An outline only paints when it has a style and a width.
        if (
          values.outlineStyle === "none" ||
          Number.parseFloat(values.outlineWidth ?? "0") <= 0
        ) {
          values.outlineStyle = "none";
          values.outlineWidth = "0px";
          values.outlineColor = "";
        }
        if (pseudo) values.content = style.content;
        return values;
      };
      const pathFor = (element: Element): string => {
        const parts: string[] = [];
        let current: Element | null = element;
        while (
          current !== null &&
          current !== element.ownerDocument.documentElement
        ) {
          const parent: Element | null = current.parentElement;
          const tag = current.tagName.toLowerCase();
          if (parent === null) {
            parts.unshift(tag);
            break;
          }
          const index =
            [...parent.children]
              .filter((child) => child.tagName === current?.tagName)
              .indexOf(current) + 1;
          parts.unshift(`${tag}:nth-of-type(${index})`);
          current = parent;
        }
        return parts.length === 0 ? "html" : `html > ${parts.join(" > ")}`;
      };
      const localSelector = (element: Element) =>
        element.id ? `#${CSS.escape(element.id)}` : pathFor(element);
      // A control in a frame reads `<frame> >> <control>`, outermost first.
      const selectorFor = (element: Element) =>
        [...frameChain(element).reverse(), element]
          .map(localSelector)
          .join(" >> ");
      const nameOf = (element: Element) =>
        (
          element.getAttribute("aria-label") ??
          ((element as HTMLElement).innerText ||
            element.getAttribute("title") ||
            (element as HTMLInputElement).placeholder ||
            "")
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 80);
      // Through shadow roots and readable frames. A frame with nothing
      // focused inside (or that cannot be read) is itself the landing.
      const deepActive = () => {
        let active: Element | null = document.activeElement;
        for (;;) {
          if (active?.shadowRoot?.activeElement) {
            active = active.shadowRoot.activeElement;
            continue;
          }
          if (active !== null && isFrame(active)) {
            const inner = readable(active)?.activeElement ?? null;
            if (
              inner !== null &&
              inner !== inner.ownerDocument.body &&
              inner !== inner.ownerDocument.documentElement
            ) {
              active = inner;
              continue;
            }
          }
          return active;
        }
      };
      (deepActive() as HTMLElement | null)?.blur?.();
      (document.activeElement as HTMLElement | null)?.blur?.();
      const rest = { x: scrollX, y: scrollY };
      const styles: HTMLStyleElement[] = [];
      const frameScrolls: Array<{ frame: Element; x: number; y: number }> = [];
      const crossOrigin: Array<{
        selector: string;
        name: string;
        origin: string;
      }> = [];
      const focusable: Element[] = [];
      const collect = (doc: Document) => {
        const style = doc.createElement("style");
        style.textContent =
          "*,*::before,*::after{transition:none!important;animation:none!important}";
        (doc.head ?? doc.documentElement).append(style);
        styles.push(style);
        focusable.push(
          ...doc.querySelectorAll(
            'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex], [contenteditable=""], [contenteditable="true"]',
          ),
        );
        for (const frame of doc.querySelectorAll("iframe, frame")) {
          const inner = readable(frame);
          if (inner !== null) {
            const view = inner.defaultView;
            if (view !== null)
              frameScrolls.push({ frame, x: view.scrollX, y: view.scrollY });
            collect(inner);
            continue;
          }
          const rect = frame.getBoundingClientRect();
          const computed = cs(frame);
          if (
            crossOrigin.length >= 10 ||
            rect.width <= 0 ||
            rect.height <= 0 ||
            computed.display === "none" ||
            computed.visibility === "hidden"
          )
            continue;
          let origin = "opaque";
          try {
            const parsed = new URL(
              (frame as HTMLIFrameElement).src,
              location.href,
            ).origin;
            if (parsed !== "null") origin = parsed;
          } catch {}
          crossOrigin.push({
            selector: selectorFor(frame),
            name: (
              frame.getAttribute("title")?.trim() ||
              frame.getAttribute("name")?.trim() ||
              frame.id ||
              ""
            ).slice(0, 80),
            origin,
          });
        }
      };
      collect(document);
      type Related = { key: string; element: Element; pseudo?: string };
      const related = (element: Element): Related[] => {
        const nodes: Related[] = [
          { key: "self", element },
          { key: "self::before", element, pseudo: "::before" },
          { key: "self::after", element, pseudo: "::after" },
        ];
        let parent = element.parentElement;
        for (let depth = 1; depth <= 3 && parent; depth++) {
          nodes.push({ key: `parent${depth}`, element: parent });
          parent = parent.parentElement;
        }
        if (element.nextElementSibling)
          nodes.push({ key: "sibling", element: element.nextElementSibling });
        const labels = (element as HTMLInputElement).labels;
        for (const [index, label] of [...(labels ?? [])].entries())
          nodes.push({ key: `label${index + 1}`, element: label });
        return nodes;
      };
      // Movement alone is not an indicator: Tab scrolls the page and scroll
      // containers, which moves fixed and scrolled controls without any
      // visible change. Only a control parked out of reach at rest (a skip
      // link above or left of the document, or collapsed to a pixel) counts
      // as revealed when focus brings it on screen.
      const outOfReach = (r: DOMRect, view: Window) =>
        r.width <= 1 ||
        r.height <= 1 ||
        r.right + view.scrollX <= 0 ||
        r.bottom + view.scrollY <= 0;
      const onScreen = (r: DOMRect, view: Window) =>
        !outOfReach(r, view) &&
        r.right > 0 &&
        r.bottom > 0 &&
        r.left < view.innerWidth &&
        r.top < view.innerHeight;
      const snapshot = (element: Element) => ({
        parked: outOfReach(element.getBoundingClientRect(), viewOf(element)),
        entries: related(element).map(({ key, element: node, pseudo }) => ({
          key,
          node,
          pseudo,
          values: read(cs(node, pseudo ?? null), pseudo !== undefined),
        })),
      });
      const snapshots = new WeakMap<Element, ReturnType<typeof snapshot>>();
      for (const element of focusable) {
        const rect = element.getBoundingClientRect();
        const computed = cs(element);
        if (
          computed.display === "none" ||
          computed.visibility === "hidden" ||
          (rect.width <= 0 && rect.height <= 0 && !element.matches("input"))
        )
          continue;
        snapshots.set(element, snapshot(element));
      }
      const matcher = (selectors: string[]) => (element: Element) =>
        selectors.some((selector) => {
          try {
            return element.closest(selector) !== null;
          } catch {
            return false;
          }
        });
      const ignored = matcher(ignore);
      const trapIgnored = matcher(trapIgnore);
      const obscuredIgnored = matcher(obscuredIgnore);

      // focus-obscured: a 3×3 grid of inset points across the focused box,
      // each covered when painted content from a positioned layer that does
      // not hold the control sits above it. Only full cover counts.
      const alpha = (color: string) => {
        if (color === "transparent") return 0;
        const match = color.match(/rgba?\(([^)]+)\)/);
        if (match === null) return 1;
        const parts = (match[1] ?? "").split(/[\s,/]+/).filter(Boolean);
        return parts.length >= 4 ? Number.parseFloat(parts[3] ?? "1") : 1;
      };
      const opacityOf = (element: Element) => {
        let value = 1;
        for (
          let node: Element | null = element;
          node !== null;
          node = node.parentElement
        )
          value *= Number.parseFloat(cs(node).opacity || "1");
        return value;
      };
      const painted = (element: Element) => {
        if (/^(IMG|SVG|VIDEO|CANVAS|PICTURE|svg)$/.test(element.tagName))
          return opacityOf(element) >= 0.1;
        const computed = cs(element);
        const borders = (["Top", "Right", "Bottom", "Left"] as const).some(
          (side) =>
            Number.parseFloat(computed[`border${side}Width`]) > 0 &&
            computed[`border${side}Style`] !== "none" &&
            alpha(computed[`border${side}Color`]) > 0,
        );
        const fill =
          alpha(computed.backgroundColor) > 0 ||
          computed.backgroundImage !== "none" ||
          borders;
        return fill && opacityOf(element) >= 0.1;
      };
      const layerOf = (element: Element, active: Element) => {
        let absolute: Element | undefined;
        for (
          let node: Element | null = element;
          node !== null && node !== element.ownerDocument.body;
          node = node.parentElement
        ) {
          if (node.contains(active)) break;
          const position = cs(node).position;
          if (position === "fixed" || position === "sticky")
            return { node, position: position as "fixed" | "sticky" };
          if (position === "absolute" && absolute === undefined)
            absolute = node;
        }
        return absolute === undefined
          ? undefined
          : { node: absolute, position: "absolute" as const };
      };
      // One point in `target`'s own document: the covering layer, "clear"
      // when nothing covers it, or null when the target is not in the stack.
      const coverAt = (
        target: Element,
        x: number,
        y: number,
        labels: Element[],
      ) => {
        const stack = target.ownerDocument.elementsFromPoint(x, y);
        const own = stack.findIndex(
          (node) => node === target || target.contains(node),
        );
        if (own < 0) return null;
        for (const node of stack.slice(0, own)) {
          if (node.contains(target)) continue;
          if (labels.some((label) => label.contains(node))) continue;
          if (!painted(node)) continue;
          const cover = layerOf(node, target);
          if (cover !== undefined) return cover;
        }
        return "clear" as const;
      };
      const obscured = (active: Element) => {
        const r = active.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return undefined;
        const computed = cs(active);
        if (
          computed.visibility === "hidden" ||
          (computed.clip !== "auto" && computed.clip !== "") ||
          computed.clipPath !== "none" ||
          opacityOf(active) < 0.1
        )
          return undefined;
        const view = viewOf(active);
        const labels = [...((active as HTMLInputElement).labels ?? [])];
        const points: Array<[number, number]> = [];
        for (const fx of [1 / 6, 1 / 2, 5 / 6])
          for (const fy of [1 / 6, 1 / 2, 5 / 6]) {
            const x = r.left + r.width * fx;
            const y = r.top + r.height * fy;
            if (x >= 0 && y >= 0 && x < view.innerWidth && y < view.innerHeight)
              points.push([x, y]);
          }
        if (points.length === 0) return undefined;
        const counts = new Map<
          Element,
          { count: number; position: "fixed" | "sticky" | "absolute" }
        >();
        for (const point of points) {
          // Clear in its own document, a point can still sit under content
          // that covers the frame holding it: test each level outwards.
          let [x, y] = point;
          let target = active;
          let targetLabels: Element[] = labels;
          let cover: ReturnType<typeof layerOf>;
          for (;;) {
            const found = coverAt(target, x, y, targetLabels);
            if (found === null) return undefined;
            if (found !== "clear") {
              cover = found;
              break;
            }
            const frame: Element | null =
              target.ownerDocument.defaultView === window
                ? null
                : (target.ownerDocument.defaultView?.frameElement ?? null);
            if (frame === null) return undefined;
            const offset = frameOffset(frame);
            x += offset.x;
            y += offset.y;
            target = frame;
            targetLabels = [];
          }
          const entry = counts.get(cover.node) ?? {
            count: 0,
            position: cover.position,
          };
          entry.count += 1;
          counts.set(cover.node, entry);
        }
        const [node, entry] = [...counts.entries()].sort(
          (a, b) => b[1].count - a[1].count,
        )[0] as [Element, { position: "fixed" | "sticky" | "absolute" }];
        return {
          selector: selectorFor(active),
          name: nameOf(active),
          rect: topRect(active),
          tabs,
          scroll: { x: scrollX, y: scrollY },
          coveredBy: {
            selector: selectorFor(node),
            name: nameOf(node),
            position: entry.position,
          },
          samples: points.length,
        };
      };

      // keyboard-trap: the landings in order. A natural walk ends on the
      // body; coming back to an earlier landing first is a cycle.
      let first: Element | undefined;
      const visited = new Set<Element>();
      let tabs = 0;
      const order: Array<{ element: Element; tabs: number }> = [];
      let cycle: Element[] = [];
      let entryTabs = 0;
      // After a cycle lets focus go, its members are settled (never tested
      // again) and landings on known controls are skipped until a new one.
      const settled = new Set<Element>();
      let resuming = false;
      let idle = 0;
      let lastCycle: Element[] = [];
      const shown = (element: Element) => {
        if (!element.isConnected) return false;
        const r = element.getBoundingClientRect();
        const computed = cs(element);
        return (
          r.width > 0 &&
          r.height > 0 &&
          computed.visibility !== "hidden" &&
          computed.display !== "none"
        );
      };
      const inView = (element: Element) => {
        if (!shown(element)) return false;
        const r = element.getBoundingClientRect();
        const view = viewOf(element);
        return (
          r.right > 0 &&
          r.bottom > 0 &&
          r.left < view.innerWidth &&
          r.top < view.innerHeight
        );
      };
      // A control Tab is expected to reach.
      const eligible = (element: Element) =>
        snapshots.has(element) &&
        (element as HTMLElement).tabIndex >= 0 &&
        !(element as HTMLButtonElement).disabled &&
        element.closest("[inert]") === null &&
        frameChain(element).every(
          (frame) => frame.closest("[inert]") === null,
        ) &&
        (element.closest("details:not([open])") === null ||
          (element.tagName === "SUMMARY" &&
            element.parentElement?.closest("details:not([open])") === null));
      // The innermost open modal holding an element, looked up in each
      // document of its frame chain: an aria-modal dialog that is shown, or
      // a <dialog> opened with showModal().
      const openModal = (element: Element): Element | null => {
        for (const node of [element, ...frameChain(element)]) {
          let current: Element | null = node;
          while (current !== null) {
            const role = current.getAttribute("role");
            const aria =
              (role === "dialog" || role === "alertdialog") &&
              current.getAttribute("aria-modal")?.toLowerCase() === "true" &&
              shown(current);
            let native = false;
            if (!aria && current.tagName === "DIALOG")
              try {
                native = current.matches(":modal");
              } catch {
                native = false;
              }
            if (aria || native) return current;
            current = current.parentElement;
          }
        }
        return null;
      };
      const insideOf = (modal: Element, element: Element) =>
        modal.contains(element) ||
        frameChain(element).some((frame) => modal.contains(frame));
      const closeName =
        /^(close|dismiss|cancel|done|exit|back|skip|got it|no thanks|×|✕|✖|x)(?![\p{L}\p{N}])/iu;
      const accessibleName = (element: Element) => {
        const labelled = element.getAttribute("aria-labelledby");
        const byId =
          labelled === null
            ? ""
            : labelled
                .split(/\s+/)
                .map(
                  (id) =>
                    element.ownerDocument.getElementById(id)?.textContent ?? "",
                )
                .join(" ");
        return (
          element.getAttribute("aria-label") ||
          byId ||
          (element as HTMLElement).innerText ||
          element.getAttribute("title") ||
          (element as HTMLInputElement).value ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim();
      };
      const notable = (record: MutationRecord) =>
        record.type === "childList" ||
        (record.attributeName !== null &&
          /^(open|hidden|inert|aria-hidden|aria-expanded)$/.test(
            record.attributeName,
          ));
      let mutated = false;
      let observers: MutationObserver[] = [];
      let escaped: Element | null = null;
      const isEnd = (active: Element | null) =>
        active === null ||
        active === document.body ||
        active === document.documentElement;

      (window as unknown as { __idiomFocusSweep: unknown }).__idiomFocusSweep =
        {
          step: (pressed: boolean, at: number) => {
            // Position in the sweep's key log; the Node side turns it into
            // the key presses that reproduce this landing.
            tabs = at;
            const active = deepActive();
            // Escape can drop focus to the body; the next Tab carries on.
            if (isEnd(active)) return { kind: pressed ? "end" : "skip" };
            if (active === null) return { kind: "end" };
            if (first === undefined) first = active;
            else if (active === first && !trapOn) return { kind: "end" };
            if (isFrame(active)) {
              order.push({ element: active, tabs });
              return { kind: "skip" };
            }
            if (visited.has(active) || settled.has(active)) {
              if (resuming) {
                order.push({ element: active, tabs });
                idle += 1;
                if (idle > visited.size + lastCycle.length + 2)
                  return {
                    kind: "stuck",
                    at: selectorFor(lastCycle[0] ?? active),
                  };
                return { kind: "skip" };
              }
              if (settled.has(active) || !trapOn) return { kind: "skip" };
              let start = order.length - 1;
              while (start > 0 && order[start]?.element !== active) start -= 1;
              const members = [
                ...new Set(order.slice(start).map((entry) => entry.element)),
              ];
              cycle = members;
              entryTabs =
                order.find((entry) => members.includes(entry.element))?.tabs ??
                tabs;
              const at = selectorFor(members[0] ?? active);
              const frames = members.filter(isFrame);
              if (frames.length > 0)
                return {
                  kind: "cycle",
                  members: members.length,
                  at,
                  // Cross-origin is the stronger reason when both are there.
                  unjudged: frames.some((frame) => readable(frame) === null)
                    ? "a cross-origin iframe"
                    : "a same-origin iframe with nothing focusable",
                };
              if (members.some(trapIgnored))
                return {
                  kind: "cycle",
                  members: members.length,
                  at,
                  unjudged: "an ignored control",
                };
              return { kind: "cycle", members: members.length, at };
            }
            resuming = false;
            idle = 0;
            visited.add(active);
            order.push({ element: active, tabs });
            const cover =
              obscuredOn && !obscuredIgnored(active)
                ? obscured(active)
                : undefined;
            const extra = cover === undefined ? {} : { obscured: cover };
            const before = snapshots.get(active);
            if (before === undefined || ignored(active))
              return { kind: "record", ...extra };
            const changed: string[] = [];
            for (const entry of before.entries) {
              if (!entry.node.isConnected) continue;
              const current = read(
                cs(entry.node, entry.pseudo ?? null),
                entry.pseudo !== undefined,
              );
              for (const [property, value] of Object.entries(entry.values))
                if (current[property] !== value)
                  changed.push(`${entry.key}.${property}`);
            }
            const r = active.getBoundingClientRect();
            if (before.parked && onScreen(r, viewOf(active)))
              changed.push("self.rect");
            let proxy: string | undefined;
            if (r.width < 2 || r.height < 2) {
              const stand = before.entries.find(
                (entry) =>
                  entry.pseudo === undefined &&
                  (entry.key === "sibling" || entry.key.startsWith("label")) &&
                  entry.node.getBoundingClientRect().width >= 2,
              );
              if (stand) proxy = selectorFor(stand.node);
            }
            return {
              kind: "record",
              ...extra,
              record: {
                selector: selectorFor(active),
                name: nameOf(active),
                rect: topRect(active),
                changed,
                ...(proxy === undefined ? {} : { proxy }),
              },
            };
          },
          inside: () => {
            const active = deepActive();
            return active !== null && cycle.includes(active);
          },
          releasedByContext: () => {
            // Tabbable elements the cycle never reaches. An inert background
            // or a page with nothing else to reach is not a trap.
            const outside = focusable.filter(
              (element) =>
                !cycle.includes(element) &&
                eligible(element) &&
                !trapIgnored(element),
            ).length;
            const closer = cycle.some(
              (element) =>
                inView(element) &&
                ((element.tagName === "BUTTON" &&
                  element.closest('form[method="dialog" i]') !== null) ||
                  closeName.test(accessibleName(element))),
            );
            return { outside, closer };
          },
          watch: () => {
            escaped = deepActive();
            const docs = new Set<Document>([document]);
            for (const element of cycle) docs.add(element.ownerDocument);
            observers = [...docs].map((doc) => {
              const observer = new MutationObserver((records) => {
                if (records.some(notable)) mutated = true;
              });
              observer.observe(doc.documentElement, {
                subtree: true,
                childList: true,
                attributes: true,
              });
              return observer;
            });
          },
          afterEscape: () => {
            for (const observer of observers) {
              if (observer.takeRecords().some(notable)) mutated = true;
              observer.disconnect();
            }
            observers = [];
            const active = deepActive();
            const gone = cycle.every((element) => !shown(element));
            return {
              gone,
              outside:
                !isEnd(active) && active !== null && !cycle.includes(active),
              same: active === escaped,
              mutated: mutated || gone,
            };
          },
          trap: (presses: number, outcome: "no-effect" | "stays-inside") => {
            // Members in different documents meet in the outermost one.
            const depth = (element: Element) => frameChain(element).length;
            const outer = cycle.reduce((a, b) =>
              depth(b) < depth(a) ? b : a,
            ).ownerDocument;
            const lifted = cycle.map(
              (element) =>
                [element, ...frameChain(element)].find(
                  (node) => node.ownerDocument === outer,
                ) ?? element,
            );
            let container = lifted[0] as Element;
            while (
              container.parentElement !== null &&
              !lifted.every((element) => container.contains(element))
            )
              container = container.parentElement;
            const labelled =
              container.hasAttribute("aria-label") ||
              container.hasAttribute("aria-labelledby");
            const label =
              (labelled ? accessibleName(container) : "") ||
              (container.getAttribute("role") ??
                container.tagName.toLowerCase());
            return {
              container: selectorFor(container),
              name: label.slice(0, 80),
              rect: topRect(container),
              members: cycle.slice(0, 10).map((element) => ({
                selector: selectorFor(element),
                name: nameOf(element),
              })),
              size: cycle.length,
              outside: 0,
              entryTabs,
              presses,
              escape: outcome,
            };
          },
          settle: () => {
            for (const element of cycle) settled.add(element);
            lastCycle = cycle;
            resuming = true;
            idle = 0;
          },
          reach: (scoped: boolean) => {
            const counted = focusable.filter(eligible);
            // An open modal holding focus keeps Tab inside it by design, so
            // the controls behind it are not unreached. Only when the sweep
            // reached every control in the modal; otherwise count as before.
            if (scoped) {
              const holders = (
                cycle.length > 0 ? cycle : [deepActive()]
              ).filter((element): element is Element => element !== null);
              const modal = holders[0] ? openModal(holders[0]) : null;
              if (
                modal !== null &&
                holders.every((element) => insideOf(modal, element))
              ) {
                const inner = counted.filter((element) =>
                  insideOf(modal, element),
                );
                if (
                  inner.length > 0 &&
                  inner.every((element) => visited.has(element))
                )
                  return { reached: inner.length, total: inner.length };
              }
            }
            return {
              reached: counted.filter((element) => visited.has(element)).length,
              total: counted.length,
            };
          },
          notJudged: () => crossOrigin,
          cleanup: () => {
            for (const style of styles) style.remove();
            (deepActive() as HTMLElement | null)?.blur?.();
            (document.activeElement as HTMLElement | null)?.blur?.();
            for (const { frame, x, y } of frameScrolls)
              (frame as HTMLIFrameElement).contentWindow?.scrollTo(x, y);
            scrollTo(rest.x, rest.y);
          },
        };
    },
    {
      ignore: options.ignore,
      trapIgnore: options.keyboardTrap?.ignore ?? [],
      obscuredIgnore: options.focusObscured?.ignore ?? [],
      trapOn,
      obscuredOn,
    },
  );
  const records: FocusVisibleObservation[] = [];
  const covered: FocusObscuredObservation[] = [];
  const seenCovered = new Set<string>();
  let reason: string | undefined;
  let trap: GeometryScan<KeyboardTrapObservation> | undefined = trapOn
    ? { status: "ran", records: [] }
    : undefined;
  let pageChanged = false;
  let notJudged: FocusFrameNotJudged[] = [];
  const overBudget = () =>
    options.budgetMs !== undefined && now() - started > options.budgetMs;
  // Every key the sweep presses, so a judgement past a released cycle can
  // name the presses (Escape and Shift+Tab included) that reproduce it.
  const keys: string[] = [];
  const press = async (key: string) => {
    keys.push(key);
    await page.keyboard.press(key);
  };
  const reproduce = <C extends string, K extends string>(
    at: number,
    count: C,
    path: K,
  ) => {
    const taken = keys.slice(0, at);
    const tabs = taken.filter((key) => key === "Tab").length;
    return {
      [count]: tabs,
      ...(taken.length === tabs ? {} : { [path]: keySequence(taken) }),
    } as Record<C, number> & Partial<Record<K, string>>;
  };
  // Every early stop names how far the walk got.
  const stopped = async (why: string, always = true) => {
    const { reached, total } = await call(page, "reach", [!always]);
    return always || reached < total
      ? `focus sweep reached ${reached} of ${total} focusable controls: ${why}`
      : undefined;
  };
  try {
    let resume = false;
    for (let stop = 0; ; stop++) {
      if (stop >= options.maxStops) {
        reason = await stopped(`stopped after ${options.maxStops} stops`);
        break;
      }
      if (overBudget()) {
        reason = await stopped("time budget exhausted");
        break;
      }
      const trialStarted = now();
      // After a released cycle, judge where focus landed before pressing on.
      const pressed = !resume;
      resume = false;
      if (pressed) await press("Tab");
      const result = (await call(page, "step", [pressed, keys.length])) as Stop;
      if (result.kind === "end") break;
      if (result.kind === "stuck") {
        reason = await stopped(
          `focus did not move past the cycle at ${result.at} after it was released`,
          false,
        );
        break;
      }
      if (result.kind === "cycle") {
        const outcome = await confirmTrap(page, result, overBudget, press);
        pageChanged ||= outcome.pageChanged;
        if (outcome.kind === "trap") {
          trap = {
            status: "ran",
            records: [
              {
                ...outcome.record,
                ...reproduce(
                  outcome.record.entryTabs,
                  "entryTabs",
                  "entryKeys",
                ),
                elapsedMs: now() - trialStarted,
              },
            ],
          };
          reason = await stopped(
            `keyboard trap at ${outcome.record.container} stopped the sweep`,
          );
          break;
        }
        if (outcome.kind === "exhausted") {
          trap = { status: "partial", reason: outcome.reason, records: [] };
          reason = await stopped(
            "time budget exhausted during the keyboard trap test",
          );
          break;
        }
        if (outcome.kind === "held") {
          reason = await stopped(outcome.why, false);
          break;
        }
        await call(page, "settle");
        resume = true;
        continue;
      }
      if (result.kind !== "record") continue;
      const elapsedMs = now() - trialStarted;
      if (result.record !== undefined)
        records.push({ ...result.record, elapsedMs });
      if (
        result.obscured !== undefined &&
        !seenCovered.has(result.obscured.selector)
      ) {
        seenCovered.add(result.obscured.selector);
        covered.push({
          ...result.obscured,
          ...reproduce(result.obscured.tabs, "tabs", "keys"),
          elapsedMs,
        });
      }
    }
    notJudged = await call(page, "notJudged");
  } finally {
    await page
      .evaluate(() => {
        const holder = window as unknown as {
          __idiomFocusSweep?: { cleanup: () => void };
        };
        holder.__idiomFocusSweep?.cleanup();
        delete holder.__idiomFocusSweep;
      })
      .catch(() => undefined);
  }
  const scan = <T>(list: T[]): GeometryScan<T> =>
    reason === undefined
      ? { status: "ran", records: list }
      : { status: "partial", reason, records: list };
  return {
    focusVisible: scan(records),
    ...(trap === undefined ? {} : { keyboardTrap: trap }),
    ...(obscuredOn ? { focusObscured: scan(covered) } : {}),
    ...(notJudged.length === 0 ? {} : { focusFramesNotJudged: notJudged }),
    pageChanged,
  };
}

/** Run-length key presses: "Tab ×3, Escape, Tab". */
export function keySequence(keys: string[]): string {
  const runs: Array<{ key: string; count: number }> = [];
  for (const key of keys) {
    const last = runs.at(-1);
    if (last?.key === key) last.count += 1;
    else runs.push({ key, count: 1 });
  }
  return runs
    .map(({ key, count }) => (count === 1 ? key : `${key} ×${count}`))
    .join(", ");
}

type TrapOutcome =
  | {
      kind: "trap";
      record: Omit<KeyboardTrapObservation, "elapsedMs">;
      pageChanged: boolean;
    }
  /** Focus left the cycle; the sweep carries on from where it landed. */
  | { kind: "released"; pageChanged: boolean }
  /** Not judged a trap, and focus is still inside: the sweep stops. */
  | { kind: "held"; why: string; pageChanged: false }
  | { kind: "exhausted"; reason: string; pageChanged: boolean };

/**
 * Confirms a Tab cycle as a keyboard trap: it holds for a bound of presses
 * each way, the page has tabbable content outside it, no visible close
 * control sits in it, and neither Escape nor Escape-then-Tab leaves it.
 * Nothing is clicked.
 */
async function confirmTrap(
  page: Page,
  found: Extract<Stop, { kind: "cycle" }>,
  overBudget: () => boolean,
  pressKey: (key: string) => Promise<void>,
): Promise<TrapOutcome> {
  if (found.unjudged !== undefined)
    return {
      kind: "held",
      why: `a focus cycle through ${found.unjudged} at ${found.at} was not judged`,
      pageChanged: false,
    };
  const context = await call(page, "releasedByContext");
  if (context.outside === 0)
    return {
      kind: "held",
      why: "every reachable control is in the focus cycle",
      pageChanged: false,
    };
  if (context.closer)
    return {
      kind: "held",
      why: `a focus cycle at ${found.at} with a close control holds focus`,
      pageChanged: false,
    };
  const size = found.members;
  const presses = Math.max(10, 2 * size);
  const exhausted = (pageChanged: boolean): TrapOutcome => ({
    kind: "exhausted",
    reason: "focus sweep time budget exhausted during the keyboard trap test",
    pageChanged,
  });
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let press = 0; press < presses; press++) {
      if (overBudget()) return exhausted(false);
      await pressKey(key);
      if (!(await call(page, "inside")))
        return { kind: "released", pageChanged: false };
    }
  }
  if (overBudget()) return exhausted(false);
  await call(page, "watch");
  await pressKey("Escape");
  const released = await call(page, "afterEscape");
  const pageChanged = released.mutated;
  if (released.gone || released.outside)
    return { kind: "released", pageChanged };
  // A released widget tabs in document order again: within one lap of the
  // cycle, one direction or the other leaves it.
  for (const key of ["Tab", "Shift+Tab"])
    for (let press = 0; press <= size; press++) {
      if (overBudget()) return exhausted(pageChanged);
      await pressKey(key);
      if (!(await call(page, "inside")))
        return { kind: "released", pageChanged };
    }
  const record = await call(page, "trap", [
    presses,
    released.same ? "no-effect" : "stays-inside",
  ]);
  return {
    kind: "trap",
    record: { ...record, outside: context.outside },
    pageChanged,
  };
}
