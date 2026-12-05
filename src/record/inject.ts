/** The page binding the recorder posts every event through. */
export const RECORDER_BINDING = "__idiomRecord";

/** A recorded element's best selector, plus every other one that matched it alone. */
export type PickedSelectors = { selector: string; alternates: string[] };

/** What the in-page recorder posts to Node, in the order it happened. */
export type RecorderEvent =
  | { kind: "click"; selectors: PickedSelectors; label: string; at: number }
  | {
      kind: "fill";
      selectors: PickedSelectors;
      value: string;
      secret: boolean;
      envHint: string;
      at: number;
    }
  | {
      kind: "select";
      selectors: PickedSelectors;
      label: string;
      value: string;
      at: number;
    }
  | {
      kind: "press";
      selectors: PickedSelectors;
      key: "Enter" | "Escape";
      at: number;
    }
  | { kind: "navigation"; pathname: string; search: string; at: number }
  | {
      kind: "mark";
      name: string;
      path: string;
      landmark?: string | undefined;
      dialog: boolean;
    }
  | { kind: "undo" }
  | { kind: "finish" };

/** The binding's reply: a toolbar status line, or an error to show. */
export type RecorderReply = { ok: boolean; error?: string; status?: string };

/**
 * Installed into every document of the recording context. Self-contained
 * because Playwright serializes it: it picks selectors, spots secret fields,
 * draws the toolbar in an open shadow root, and posts `RecorderEvent`s.
 * Toolbar interaction is stopped at the window before the page sees it.
 */
export function installRecorder(binding: string): void {
  const flag = "__idiomRecorder";
  const globals = window as unknown as Record<string, unknown>;
  if (globals[flag] === true || window.top !== window) return;
  globals[flag] = true;

  type Picked = { selector: string; alternates: string[] };
  type Reply = { ok: boolean; error?: string; status?: string };

  const post = (event: Record<string, unknown>, attempt = 0): void => {
    const send = globals[binding];
    if (typeof send !== "function") {
      if (attempt < 100) setTimeout(() => post(event, attempt + 1), 20);
      return;
    }
    void Promise.resolve(
      (send as (event: unknown) => Promise<Reply>)(event),
    ).then(
      (reply) => {
        if (reply?.status !== undefined) setStatus(reply.status);
        if (reply?.ok === false && reply.error !== undefined)
          setStatus(reply.error, true);
      },
      () => undefined,
    );
  };

  // ---------- Selectors ----------
  const collapse = (text: string | null | undefined): string =>
    (text ?? "").replace(/\s+/g, " ").trim();
  const quote = (text: string): string => JSON.stringify(text);
  const visible = (element: Element): boolean => {
    if (element.getClientRects().length === 0) return false;
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none";
  };
  const textEntryTypes = [
    "",
    "text",
    "email",
    "password",
    "search",
    "tel",
    "url",
    "number",
    "date",
    "datetime-local",
    "month",
    "time",
    "week",
  ];
  const isTextEntry = (element: Element | null): element is HTMLElement => {
    if (element instanceof HTMLTextAreaElement) return true;
    if (element instanceof HTMLInputElement)
      return textEntryTypes.includes(element.type.toLowerCase());
    return element instanceof HTMLElement && element.isContentEditable;
  };
  const roleOf = (element: Element): string | undefined => {
    const explicit = element.getAttribute("role")?.trim().split(/\s+/)[0];
    if (explicit) return explicit;
    const tag = element.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a" && element.hasAttribute("href")) return "link";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "textarea") return "textbox";
    if (tag === "main") return "main";
    if (tag === "nav") return "navigation";
    if (tag === "dialog") return "dialog";
    if (tag === "select")
      return (element as HTMLSelectElement).multiple ||
        (element as HTMLSelectElement).size > 1
        ? "listbox"
        : "combobox";
    if (tag === "input") {
      const type = (element as HTMLInputElement).type.toLowerCase();
      if (["", "text", "email", "tel", "url"].includes(type)) return "textbox";
      if (type === "search") return "searchbox";
      if (type === "checkbox" || type === "radio") return type;
      if (type === "number") return "spinbutton";
      if (["submit", "button", "reset"].includes(type)) return "button";
    }
    return undefined;
  };
  const labelText = (element: Element): string => {
    const labels = (element as HTMLInputElement).labels;
    if (labels && labels.length > 0) {
      const label = labels[0] as HTMLLabelElement;
      // A wrapping label's text without the field's own value.
      const clone = label.cloneNode(true) as HTMLElement;
      for (const field of clone.querySelectorAll("input, select, textarea"))
        field.remove();
      return collapse(clone.textContent);
    }
    return "";
  };
  const nameOf = (element: Element): string => {
    const aria = collapse(element.getAttribute("aria-label"));
    if (aria) return aria;
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = collapse(
        labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" "),
      );
      if (text) return text;
    }
    const tag = element.tagName.toLowerCase();
    if (tag === "input" || tag === "select" || tag === "textarea") {
      const input = element as HTMLInputElement;
      if (["submit", "button", "reset"].includes(input.type))
        return collapse(input.value);
      return labelText(element);
    }
    const role = roleOf(element);
    if (role === "dialog" || role === "main" || role === "navigation")
      return "";
    const text = collapse(element.textContent);
    return text.length <= 80 ? text : "";
  };
  const generatedId = (id: string): boolean =>
    /\d{3,}|[:_-](?=[a-z]*\d)[a-z0-9]{6,}$|^(?:radix|headlessui|mui|react-aria|ember|:r)\b|:/i.test(
      id,
    ) || /[0-9a-f]{8,}|[0-9a-f]{4,}-[0-9a-f]{4,}/i.test(id);
  const count = (selector: string): number => {
    try {
      return document.querySelectorAll(selector).length;
    } catch {
      return 0;
    }
  };
  const all = (): Element[] =>
    [...document.querySelectorAll("*")].filter(
      (element) => element.closest("[data-idiom-recorder]") === null,
    );
  const cssPath = (element: Element): string => {
    const parts: string[] = [];
    let current: Element | null = element;
    while (current !== null && parts.length < 4) {
      const tag = current.tagName.toLowerCase();
      if (tag === "html" || tag === "body") {
        parts.unshift(tag);
        break;
      }
      const testId =
        current.getAttribute("data-testid") ??
        current.getAttribute("data-test");
      if (current !== element && testId) {
        const attribute = current.hasAttribute("data-testid")
          ? "data-testid"
          : "data-test";
        parts.unshift(`[${attribute}=${quote(testId)}]`);
        break;
      }
      if (current !== element && current.id && !generatedId(current.id)) {
        parts.unshift(`#${CSS.escape(current.id)}`);
        break;
      }
      const parent: Element | null = current.parentElement;
      const tagName = current.tagName;
      const index =
        parent === null
          ? 1
          : [...parent.children]
              .filter((child) => child.tagName === tagName)
              .indexOf(current) + 1;
      parts.unshift(`${tag}:nth-of-type(${index})`);
      current = parent;
    }
    return parts.join(" > ");
  };
  const pickSelectors = (element: Element): Picked => {
    const found: string[] = [];
    for (const attribute of ["data-testid", "data-test"]) {
      const value = element.getAttribute(attribute);
      if (value) {
        const selector = `[${attribute}=${quote(value)}]`;
        if (count(selector) === 1) found.push(selector);
      }
    }
    const role = roleOf(element);
    const name = nameOf(element);
    if (role !== undefined && name !== "") {
      const same = all().filter(
        (other) => visible(other) && roleOf(other) === role,
      );
      if (same.filter((other) => nameOf(other) === name).length === 1)
        found.push(`role=${role}[name=${quote(name)}]`);
    }
    const tag = element.tagName.toLowerCase();
    if (tag === "input" || tag === "select" || tag === "textarea") {
      const label = labelText(element);
      if (
        label !== "" &&
        all().filter((other) => labelText(other) === label).length === 1
      )
        found.push(`internal:label=${quote(label)}s`);
    }
    if (element.id && !generatedId(element.id)) {
      const selector = `#${CSS.escape(element.id)}`;
      if (count(selector) === 1) found.push(selector);
    }
    const path = cssPath(element);
    if (!found.includes(path)) found.push(path);
    const [selector, ...alternates] = found;
    return { selector: selector as string, alternates };
  };

  // ---------- Secrets ----------
  const secretPattern =
    /pass(word|code)?|secret|token|api[-_ ]?key|otp|\bpin\b|cvc|cvv|card.?number|ssn/i;
  const secretAutocomplete = [
    "current-password",
    "new-password",
    "one-time-code",
    "cc-number",
    "cc-csc",
  ];
  const isSecret = (element: HTMLElement): boolean => {
    if (element instanceof HTMLInputElement && element.type === "password")
      return true;
    const autocomplete = (element.getAttribute("autocomplete") ?? "")
      .toLowerCase()
      .split(/\s+/);
    if (autocomplete.some((token) => secretAutocomplete.includes(token)))
      return true;
    return [
      element.getAttribute("name"),
      element.id,
      labelText(element),
      element.getAttribute("placeholder"),
      element.getAttribute("aria-label"),
    ].some((text) => text !== null && secretPattern.test(text));
  };
  const envHint = (element: HTMLElement): string =>
    element.getAttribute("name") ||
    element.id ||
    labelText(element) ||
    "secret";

  // ---------- Toolbar ----------
  let host: HTMLElement | undefined;
  let root: ShadowRoot | undefined;
  let pendingMark: { path: string; landmark?: string; dialog: boolean } | null =
    null;
  const setStatus = (text: string, error = false): void => {
    const line = root?.querySelector("[data-idiom-status]");
    if (line instanceof HTMLElement) {
      line.textContent = text;
      line.dataset.error = error ? "true" : "false";
    }
  };
  const inToolbar = (event: Event): boolean =>
    host !== undefined && event.composedPath().includes(host);
  const mount = (): void => {
    if (host === undefined) {
      host = document.createElement("idiom-recorder");
      host.setAttribute("data-idiom-recorder", "");
      root = host.attachShadow({ mode: "open" });
      root.innerHTML = `<style>
:host{all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;font:13px/1.4 system-ui,sans-serif}
.bar{background:#111;color:#fff;border-radius:10px;padding:10px;box-shadow:0 4px 18px rgba(0,0,0,.35);display:flex;flex-direction:column;gap:8px;max-width:360px}
.row{display:flex;gap:6px;flex-wrap:wrap}
button{font:inherit;border:0;border-radius:6px;padding:6px 10px;background:#333;color:#fff;cursor:pointer}
button:hover{background:#444}
button[data-idiom-action=finish]{background:#2f6f3e}
input{font:inherit;border-radius:6px;border:1px solid #555;background:#222;color:#fff;padding:5px 8px;flex:1;min-width:0}
[data-idiom-status]{color:#ccc}
[data-idiom-status][data-error=true]{color:#ff9b9b}
[hidden]{display:none!important}
</style><div class="bar" role="toolbar" aria-label="Idiom recorder">
<div class="row"><button type="button" data-idiom-action="mark">Mark state</button><button type="button" data-idiom-action="mark-dialog">Mark with dialog open</button><button type="button" data-idiom-action="undo">Undo last step</button><button type="button" data-idiom-action="finish">Finish</button></div>
<div class="row" data-idiom-naming hidden><input data-idiom-field="name" aria-label="State name" autocomplete="off"><button type="button" data-idiom-action="save-mark">Save</button><button type="button" data-idiom-action="cancel-mark">Cancel</button></div>
<div data-idiom-status>Recording. Mark: Alt+Shift+S, with dialog: Alt+Shift+D, undo: Alt+Shift+Z.</div>
</div>`;
    }
    if (!host.isConnected) document.documentElement.appendChild(host);
  };
  const slug = (text: string): string =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
  const dialogSelector =
    'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const startMark = (dialog: boolean): void => {
    let landmark: Element | undefined;
    let suggestion = "";
    if (dialog) {
      landmark = all().find(
        (element) => element.matches(dialogSelector) && visible(element),
      );
      if (landmark === undefined) {
        setStatus("no open dialog", true);
        return;
      }
      suggestion = slug(nameOf(landmark));
    } else {
      for (const selector of [
        "h1",
        'main, [role="main"]',
        "h2",
        '[role="heading"]',
      ]) {
        landmark = all().find(
          (element) => element.matches(selector) && visible(element),
        );
        if (landmark !== undefined) break;
      }
      const heading = all().find(
        (element) => element.matches("h1") && visible(element),
      );
      suggestion = slug(heading?.textContent ?? "");
    }
    pendingMark = {
      path: location.pathname,
      dialog,
      ...(landmark === undefined
        ? {}
        : { landmark: pickSelectors(landmark).selector }),
    };
    const naming = root?.querySelector("[data-idiom-naming]");
    const field = root?.querySelector("[data-idiom-field=name]");
    if (
      document.querySelector("dialog:modal") !== null ||
      !(field instanceof HTMLInputElement) ||
      !(naming instanceof HTMLElement)
    ) {
      // A native modal dialog makes the toolbar inert; ask outside the page.
      const name = window.prompt("Name this state", suggestion);
      if (name === null) pendingMark = null;
      else saveMark(name);
      return;
    }
    naming.hidden = false;
    field.value = suggestion;
    field.focus();
    field.select();
    setStatus(
      dialog ? "Name the state with this dialog open." : "Name this state.",
    );
  };
  const closeNaming = (): void => {
    const naming = root?.querySelector("[data-idiom-naming]");
    if (naming instanceof HTMLElement) naming.hidden = true;
  };
  const saveMark = (name: string): void => {
    const mark = pendingMark;
    if (mark === null) return;
    if (name.trim() === "") {
      setStatus("Give the state a name.", true);
      return;
    }
    const send = globals[binding];
    if (typeof send !== "function") return;
    void Promise.resolve(
      (send as (event: unknown) => Promise<Reply>)({
        kind: "mark",
        name: name.trim(),
        ...mark,
      }),
    ).then((reply) => {
      if (reply?.ok === false) {
        setStatus(reply.error ?? "could not mark this state", true);
        return;
      }
      pendingMark = null;
      closeNaming();
      setStatus(reply?.status ?? `Marked ${name.trim()}.`);
    });
  };
  const runAction = (action: string): void => {
    if (action === "mark") startMark(false);
    else if (action === "mark-dialog") startMark(true);
    else if (action === "undo") post({ kind: "undo" });
    else if (action === "finish") {
      post({ kind: "finish" });
      setStatus("Finished. Return to the terminal.");
    } else if (action === "save-mark") {
      const field = root?.querySelector("[data-idiom-field=name]");
      if (field instanceof HTMLInputElement) saveMark(field.value);
    } else if (action === "cancel-mark") {
      pendingMark = null;
      closeNaming();
      setStatus("Mark cancelled.");
    }
  };

  // ---------- Page events ----------
  let lastRecordedAt = 0;
  const record = (event: Record<string, unknown>): void => {
    lastRecordedAt = Date.now();
    post({ ...event, at: lastRecordedAt });
  };
  const clickable =
    'button, a[href], [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], input[type="checkbox"], input[type="radio"], input[type="submit"], input[type="button"], summary, label';
  const shielded = [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
    "focusin",
    "focusout",
    "keydown",
    "keyup",
    "keypress",
    "input",
    "change",
    "beforeinput",
  ];
  const listen = (type: string, handler: (event: Event) => void): void =>
    window.addEventListener(type, handler, true);

  for (const type of shielded)
    listen(type, (event) => {
      const fromToolbar = inToolbar(event);
      const towardToolbar =
        (type === "focusout" || type === "focusin") &&
        host !== undefined &&
        (event as FocusEvent).relatedTarget === host;
      if (!fromToolbar && !towardToolbar) return;
      event.stopImmediatePropagation();
      if (!fromToolbar) return;
      if (type === "click") {
        const action = event
          .composedPath()
          .find(
            (node): node is HTMLElement =>
              node instanceof HTMLElement &&
              node.dataset.idiomAction !== undefined,
          )?.dataset.idiomAction;
        if (action !== undefined) runAction(action);
      }
      if (type === "keydown") {
        const key = (event as KeyboardEvent).key;
        const field = event.composedPath()[0];
        if (
          field instanceof HTMLInputElement &&
          field.dataset.idiomField === "name"
        ) {
          if (key === "Enter") {
            event.preventDefault();
            runAction("save-mark");
          } else if (key === "Escape") runAction("cancel-mark");
        }
      }
    });

  listen("keydown", (event) => {
    const keyboard = event as KeyboardEvent;
    if (keyboard.altKey && keyboard.shiftKey) {
      const shortcut = { KeyS: "mark", KeyD: "mark-dialog", KeyZ: "undo" }[
        keyboard.code
      ];
      if (shortcut !== undefined) {
        event.preventDefault();
        event.stopImmediatePropagation();
        runAction(shortcut);
        return;
      }
    }
    if (keyboard.repeat || keyboard.ctrlKey || keyboard.metaKey) return;
    if (keyboard.altKey) return;
    if (keyboard.key !== "Enter" && keyboard.key !== "Escape") return;
    const active = document.activeElement;
    if (
      keyboard.key === "Enter" &&
      (active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable))
    )
      return;
    record({
      kind: "press",
      key: keyboard.key,
      selectors:
        active === null || active === document.body
          ? { selector: "body", alternates: [] }
          : pickSelectors(active),
    });
  });

  listen("click", (event) => {
    const mouse = event as MouseEvent;
    // Clicks a key or a label click dispatched follow the recorded gesture.
    if (mouse.detail === 0 && Date.now() - lastRecordedAt < 500) return;
    const origin = event.composedPath()[0];
    if (!(origin instanceof Element)) return;
    if (
      isTextEntry(origin) ||
      origin instanceof HTMLSelectElement ||
      origin instanceof HTMLOptionElement
    )
      return;
    const target = origin.closest(clickable) ?? origin;
    if (target === document.body || target === document.documentElement) return;
    const label = collapse(target.textContent).slice(0, 40);
    record({
      kind: "click",
      selectors: pickSelectors(target),
      label,
    });
  });

  listen("input", (event) => {
    const field = event.composedPath()[0];
    if (!(field instanceof Element) || !isTextEntry(field)) return;
    const value =
      field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
        ? field.value
        : (field.textContent ?? "");
    record({
      kind: "fill",
      selectors: pickSelectors(field),
      value,
      secret: isSecret(field),
      envHint: envHint(field),
    });
  });

  listen("change", (event) => {
    const field = event.composedPath()[0];
    if (!(field instanceof HTMLSelectElement)) return;
    const option = field.selectedOptions[0];
    record({
      kind: "select",
      selectors: pickSelectors(field),
      label: collapse(option?.textContent),
      value: field.value,
    });
  });

  // ---------- Navigation ----------
  let lastLocation = "";
  const navigated = (): void => {
    const here = location.pathname + location.search;
    if (here === lastLocation) return;
    lastLocation = here;
    post({
      kind: "navigation",
      pathname: location.pathname,
      search: location.search,
      at: Date.now(),
    });
  };
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    history[method] = function (this: History, ...args) {
      const result = original.apply(this, args);
      navigated();
      return result;
    } as History[typeof method];
  }
  window.addEventListener("popstate", navigated);
  navigated();

  const start = (): void => {
    mount();
    new MutationObserver(() => {
      if (host !== undefined && !host.isConnected) mount();
    }).observe(document.documentElement, { childList: true });
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}
