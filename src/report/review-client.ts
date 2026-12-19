import { MIN_ACCEPT_REASON } from "../decisions/reason.js";
import { IdiomError } from "../errors.js";

/**
 * The review page's policy, sent as a header. It is the stored report's own
 * policy with three changes: scripts run only with this response's nonce, the
 * page may call its own server, and evidence files may load from it.
 */
export function reviewContentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'none'",
    "img-src data: 'self'",
    "style-src 'unsafe-inline'",
    `script-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "font-src 'none'",
    "media-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export const REVIEW_STYLES = `
.review-summary { position: sticky; top: 0; z-index: 10; margin: 0 0 16px; padding: 10px 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); font-weight: 600; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.review-summary .review-notice { flex: 1 1 12em; font-weight: 400; color: var(--muted); }
.review-summary button, dialog.review-keys button { font: inherit; font-weight: 400; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--panel); color: inherit; cursor: pointer; }
.review-summary button:hover, dialog.review-keys button:hover { border-color: var(--accent); }
.review-summary button:focus-visible, dialog.review-keys button:focus-visible, dialog.review-keys input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
article.finding { scroll-margin-top: 7rem; }
article.finding[data-review-focus], article.finding:focus { outline: 2px solid var(--accent); outline-offset: 2px; }
.review-evidence { display: flex; gap: 12px; overflow-x: auto; margin: 0 0 12px; }
.review-evidence a { flex: 0 0 auto; max-width: 100%; }
.review-evidence img { display: block; height: 28vh; max-width: 100%; object-fit: contain; object-position: left; }
.review-evidence a:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
dialog.review-keys { max-width: min(32rem, calc(100% - 32px)); padding: 16px 20px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); color: inherit; }
dialog.review-keys h2 { margin: 0 0 12px; font-size: 1.1em; }
dialog.review-keys dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0 0 16px; }
dialog.review-keys dt, dialog.review-keys dd { margin: 0; }
dialog.review-keys kbd { font: 13px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace; padding: 1px 6px; border: 1px solid var(--line); border-radius: 4px; }
dialog.review-keys .review-toggle { display: block; margin-bottom: 8px; cursor: pointer; }
dialog.review-keys .review-hint { margin: 0 0 12px; color: var(--muted); }
.review-controls { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); display: grid; gap: 8px; }
.review-controls .review-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.review-controls button { font: inherit; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--panel); color: inherit; cursor: pointer; }
.review-controls button:hover { border-color: var(--accent); }
.review-controls button:focus-visible, .review-controls textarea:focus-visible, .review-controls input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.review-controls button[data-primary] { background: var(--accent); border-color: var(--accent); color: var(--panel); }
.review-controls button:disabled { opacity: 0.6; cursor: progress; }
.review-controls label { font-weight: 600; display: block; }
.review-controls textarea, .review-controls input[type="text"] { font: inherit; width: 100%; box-sizing: border-box; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); color: inherit; }
.review-controls textarea { min-height: 4.5em; }
.review-controls .review-form { display: grid; gap: 6px; }
.review-controls .review-hint, .review-controls .review-by { margin: 0; color: var(--muted); }
.review-controls .review-error { margin: 0; color: var(--danger); }
.review-controls .review-recorded { margin: 0; font-weight: 600; }
.review-controls .review-status:empty { display: none; }
.review-controls .review-status { margin: 0; color: var(--muted); }
@media print { .review-summary, .review-controls, .review-keys, .review-evidence { display: none !important; } }
`;

/**
 * The page's client: reads state from its server, mounts controls by finding
 * id, posts decisions. `shortcuts` is the saved per-user choice, set before
 * any key handler exists; only the literal true or false is interpolated.
 */
export function reviewClientScript(options: { shortcuts: boolean }): string {
  return `
(() => {
  const MIN_REASON = ${MIN_ACCEPT_REASON};
  const ENDED = 'The review session has ended. Run idiom report --review again.';
  const api = (name) => new URL('api/' + name, location.href).href;
  const main = document.querySelector('main');
  if (!main) return;
  let state = null;
  let sequence = 0;
  let started = false;
  let shortcuts = ${options.shortcuts === false ? "false" : "true"};

  const make = (tag, properties, children) => {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(properties || {})) {
      if (key === 'text') element.textContent = value;
      else if (key.startsWith('aria-') || key.startsWith('data-') || key === 'role') element.setAttribute(key, value);
      else element[key] = value;
    }
    for (const child of children || []) if (child) element.append(child);
    return element;
  };
  // action tags the button for the keys a, r and x.
  const button = (label, onClick, primary, action) => {
    const element = make('button', { type: 'button', text: label });
    if (primary) element.setAttribute('data-primary', '');
    if (action) element.setAttribute('data-review-action', action);
    element.addEventListener('click', onClick);
    return element;
  };

  const progress = make('span', { className: 'review-progress', role: 'status', text: 'Review mode: loading decisions…' });
  const noticeText = make('span', { className: 'review-notice', role: 'status' });
  const KEYS = [
    ['j', 'Down arrow', 'Next finding'],
    ['k', 'Up arrow', 'Previous finding'],
    ['n', '', 'Next undecided finding'],
    ['a', '', 'Accept the finding in focus'],
    ['r', '', 'Reject the finding in focus'],
    ['x', '', 'Acknowledge the finding in focus'],
    ['Enter', '', 'Record (Shift+Enter adds a line to a reason)'],
    ['Esc', '', 'Cancel'],
    ['?', '', 'Show or hide this list'],
  ];
  const keyList = make('dl', {}, KEYS.flatMap(([key, other, what]) => [
    make('dt', {}, [make('kbd', { text: key }), other ? document.createTextNode(' or ') : null, other ? make('kbd', { text: other }) : null]),
    make('dd', { text: what }),
  ]));
  const shortcutsInput = make('input', { type: 'checkbox', checked: shortcuts });
  const shortcutsStatus = make('p', { className: 'review-hint', role: 'status' });
  const OFF_TEXT = 'Single-key shortcuts are off. Arrow keys, Enter and Esc still work.';
  const syncShortcuts = () => {
    shortcutsInput.checked = shortcuts;
    shortcutsStatus.textContent = shortcuts ? '' : OFF_TEXT;
  };
  // Saved by the review server for this user, so it holds in every later session.
  const setShortcuts = (on) => {
    shortcuts = on;
    syncShortcuts();
    post('preferences', { shortcuts: on }).catch(() => {
      if (shortcuts !== on) return;
      shortcutsStatus.textContent = (on ? '' : OFF_TEXT + ' ') + "Idiom couldn't save this setting, so it lasts until this page is closed.";
    });
  };
  shortcutsInput.addEventListener('change', () => setShortcuts(shortcutsInput.checked));
  syncShortcuts();
  const closeKeys = button('Close', () => dialog.close());
  closeKeys.autofocus = true;
  const dialog = make('dialog', { className: 'review-keys', 'aria-labelledby': 'idiom-review-keys-title' }, [
    make('h2', { id: 'idiom-review-keys-title', text: 'Keyboard shortcuts' }),
    keyList,
    make('label', { className: 'review-toggle' }, [
      shortcutsInput,
      document.createTextNode(' Single-key shortcuts (j, k, n, a, r, x, ?)'),
    ]),
    shortcutsStatus,
    closeKeys,
  ]);
  const summary = make('div', { className: 'review-summary' }, [
    progress,
    noticeText,
    button('Keyboard shortcuts', () => dialog.showModal()),
  ]);
  main.prepend(summary);
  main.append(dialog);
  const notice = (text) => { noticeText.textContent = text || ''; };

  async function post(name, body) {
    let response;
    try {
      response = await fetch(api(name), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      throw new Error(ENDED);
    }
    if (response.status === 403) throw new Error(ENDED);
    let payload = null;
    try { payload = await response.json(); } catch {}
    if (!response.ok) {
      if (payload && typeof payload.error === 'string' && response.status === 400) throw new Error(payload.error);
      throw new Error(response.status >= 500 ? 'Idiom could not record that; the terminal running idiom report --review shows why.' : ENDED);
    }
    return payload;
  }

  const idOf = (heading) => {
    const text = (heading && heading.textContent || '').trim();
    const colon = text.indexOf(':');
    return (colon < 0 ? text : text.slice(0, colon)).trim();
  };
  const hostFor = (article) => {
    let host = article.querySelector(':scope > .review-controls');
    if (!host) {
      host = make('div', { className: 'review-controls' });
      article.append(host);
    }
    return host;
  };
  const byLine = (decision) => {
    const who = decision.agent || (decision.actor === 'human' ? 'a person' : decision.actor);
    const when = new Date(decision.at);
    return 'by ' + who + ' on ' + (Number.isNaN(when.getTime()) ? decision.at : when.toLocaleString());
  };

  function form(host, options) {
    sequence += 1;
    const fieldId = 'idiom-review-field-' + sequence;
    const field = options.kind === 'reason'
      ? make('textarea', { id: fieldId, rows: 3 })
      : make('input', { id: fieldId, type: 'text', autocomplete: 'off' });
    const hint = make('p', { id: 'idiom-review-hint-' + sequence, className: 'review-hint', text: options.hint });
    const error = make('p', { id: 'idiom-review-error-' + sequence, className: 'review-error', hidden: true });
    field.setAttribute('aria-describedby', hint.id + ' ' + error.id);
    const fail = (message) => {
      error.textContent = message;
      error.hidden = false;
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    };
    const submit = button(options.submit, async () => {
      const value = field.value;
      const problem = options.validate(value);
      if (problem) return fail(problem);
      submit.disabled = true;
      try {
        await options.send(value);
      } catch (failure) {
        submit.disabled = false;
        fail(failure instanceof Error ? failure.message : String(failure));
      }
    }, true);
    const cancel = button('Cancel', () => {
      const controls = host.closest('.review-controls');
      const article = host.closest('article');
      render(controls);
      if (article && isStop(article)) focusArticle(article);
      else if (controls) {
        const first = controls.querySelector('button');
        if (first) first.focus();
      }
    });
    field.addEventListener('keydown', (event) => {
      // keyCode 229: Safari's Enter that confirms an IME composition arrives
      // after compositionend, with isComposing already false.
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!submit.disabled) submit.click();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancel.click();
      }
    });
    const wrapper = make('div', { className: 'review-form' }, [
      make('label', { htmlFor: fieldId, text: options.label }),
      hint,
      field,
      error,
      make('div', { className: 'review-actions' }, [submit, cancel]),
    ]);
    host.replaceChildren(wrapper);
    field.focus();
  }

  const reasonProblem = (value) => {
    const length = value.trim().length;
    return length >= MIN_REASON ? '' : 'Give a reason of at least ' + MIN_REASON + ' characters (' + length + ' so far).';
  };
  const referenceProblem = (value) => {
    const reference = value.trim();
    if (reference === '') return 'Give a ticket id or URL.';
    if (/[\\r\\n]/.test(reference)) return 'The reference must be a single line.';
    if (reference.length > 500) return 'The reference must be at most 500 characters.';
    return '';
  };
  // The card that acted is always redrawn; another card keeps a form being
  // filled in unless its own state changed.
  // A decision on a finding moves focus to the next undecided one; Undo keeps
  // focus on its card. Group decisions leave the finding in focus alone.
  const act = async (body, from) => {
    const controls = from.closest('.review-controls');
    const article = from.closest('article.finding');
    state = await post('decide', body);
    render(controls);
    if (!article || !isStop(article)) return;
    if (body.action === 'unacknowledge') return focusArticle(article);
    const next = nextUndecided(article);
    if (next) setFocus(next, true);
    else setFocus(article, true);
  };
  const drawn = new WeakMap();
  const keepsForm = (host, signature, force) =>
    host !== force && drawn.get(host) === signature && host.querySelector('.review-form') !== null;
  const reasonForm = (slot, target, action, label) => form(slot, {
    kind: 'reason',
    label,
    hint: (action === 'accept' ? 'Why this needs a repair, at least ' + MIN_REASON + ' characters.' : 'Why this is not a problem here, at least ' + MIN_REASON + ' characters.') + ' Enter records it; Shift+Enter adds a line.',
    submit: action === 'accept' ? 'Record accept' : 'Record reject',
    validate: reasonProblem,
    send: (reason) => act({ target, action, reason: reason.trim() }, slot),
  });

  function renderFinding(article, item, force) {
    const host = hostFor(article);
    const signature = JSON.stringify(item);
    if (keepsForm(host, signature, force)) return;
    drawn.set(host, signature);
    const status = make('p', { className: 'review-status', role: 'status' });
    const slot = make('div');
    const parts = [];
    const target = { finding: item.id };
    const acknowledged = item.acknowledgement && item.acknowledgement.state === 'active';
    if (item.decision) {
      const verb = item.decision.decision === 'accept' ? 'Accepted' : 'Rejected';
      parts.push(make('p', { className: 'review-recorded', text: item.decision.scope === 'rule' ? verb + ' for the whole rule' : verb }));
      if (item.decision.reason) parts.push(make('p', { text: item.decision.reason }));
      parts.push(make('p', { className: 'review-by', text: byLine(item.decision) }));
      if (item.decision.scope === 'rule') {
        parts.push(make('p', { className: 'review-hint', text: 'Rule-scope decisions are changed with idiom decide.' }));
      } else {
        const opposite = item.decision.decision === 'accept' ? 'reject' : 'accept';
        parts.push(make('div', { className: 'review-actions' }, [
          button('Change to ' + opposite, () => reasonForm(slot, target, opposite, 'Reason to change to ' + opposite), false, opposite),
        ]));
      }
    }
    if (acknowledged) {
      parts.push(make('p', { className: 'review-recorded', text: 'Acknowledged (' + item.acknowledgement.reference + ')' }));
      if (item.acknowledgement.until) parts.push(make('p', { className: 'review-by', text: 'Holds until ' + item.acknowledgement.until }));
      const undo = button('Undo', async () => {
        undo.disabled = true;
        try { await act({ target, action: 'unacknowledge' }, undo); }
        catch (failure) { undo.disabled = false; status.textContent = failure.message; }
      });
      parts.push(make('div', { className: 'review-actions' }, [undo]));
    }
    if (!item.decision && !acknowledged) {
      if (item.acknowledgement && item.acknowledgement.state === 'lapsed')
        parts.push(make('p', { className: 'review-hint', text: 'Acknowledgement ' + item.acknowledgement.reference + ' lapsed: ' + (item.acknowledgement.lapse || 'no longer in force') }));
      parts.push(make('div', { className: 'review-actions' }, [
        button('Accept', () => reasonForm(slot, target, 'accept', 'Reason to accept'), false, 'accept'),
        button('Reject', () => reasonForm(slot, target, 'reject', 'Reason to reject'), false, 'reject'),
        button('Acknowledge', () => form(slot, {
          kind: 'reference',
          label: 'Ticket id or URL',
          hint: 'Where this finding is tracked. Acknowledging records no judgment. Enter records it.',
          submit: 'Record acknowledgement',
          validate: referenceProblem,
          send: (reference) => act({ target, action: 'acknowledge', reference: reference.trim() }, slot),
        }), false, 'acknowledge'),
      ]));
    }
    host.replaceChildren(...parts, slot, status);
  }

  function renderGroup(article, group, force) {
    const host = hostFor(article);
    const signature = JSON.stringify(group);
    if (keepsForm(host, signature, force)) return;
    drawn.set(host, signature);
    const slot = make('div');
    const target = { group: group.id };
    const count = group.members.length;
    const all = (choice) => group[choice === 'accept' ? 'accepted' : 'rejected'] === count;
    const uniform = all('accept') ? 'accept' : all('reject') ? 'reject' : undefined;
    let heading;
    let tally;
    let actions;
    if (uniform) {
      const opposite = uniform === 'accept' ? 'reject' : 'accept';
      heading = (uniform === 'accept' ? 'Accepted' : 'Rejected') + ' for the whole group (' + count + ' finding' + (count === 1 ? '' : 's') + ')';
      tally = 'Every member is ' + (uniform === 'accept' ? 'accepted.' : 'rejected.');
      actions = [button('Change all to ' + opposite, () => reasonForm(slot, target, opposite, 'Reason to ' + opposite + ' every member'))];
    } else {
      heading = 'Decide the whole group (' + count + ' finding' + (count === 1 ? '' : 's') + ')';
      tally = group.undecided + ' undecided, ' + group.accepted + ' accepted, ' + group.rejected + ' rejected.';
      actions = [
        button('Accept all', () => reasonForm(slot, target, 'accept', 'Reason to accept every member')),
        button('Reject all', () => reasonForm(slot, target, 'reject', 'Reason to reject every member')),
      ];
    }
    host.replaceChildren(
      make('p', { className: 'review-recorded', text: heading }),
      make('p', { className: 'review-by', text: tally }),
      make('div', { className: 'review-actions' }, actions),
      slot,
    );
  }

  function render(force) {
    if (!state) return;
    for (const article of document.querySelectorAll('article.finding')) {
      const heading = article.querySelector('h3, h4');
      const item = state.findings[idOf(heading)];
      if (!item) continue;
      if (!heading.id) {
        sequence += 1;
        heading.id = 'idiom-review-finding-' + sequence;
      }
      article.setAttribute('aria-labelledby', heading.id);
      renderFinding(article, item, force);
    }
    const groups = new Map(state.groups.map((group) => [group.id, group]));
    for (const heading of document.querySelectorAll('article.panel > h3')) {
      const group = groups.get(idOf(heading));
      if (group) renderGroup(heading.parentElement, group, force);
    }
    const lineages = new Map();
    for (const item of Object.values(state.findings)) lineages.set(item.id, item);
    const total = lineages.size;
    const decided = [...lineages.values()].filter(isDecided).length;
    progress.textContent = total === 0
      ? 'No findings in this report can be decided here.'
      : 'Review mode: ' + decided + ' of ' + total + ' decided.';
    if (!started) {
      started = true;
      const all = stops();
      const first = all.find((article) => !isDecided(itemOf(article))) || all[0];
      if (first) setFocus(first, false);
    }
  }

  // The keyboard loop. A stop is a finding card with controls; the one in
  // focus carries data-review-focus and aria-current.
  const itemOf = (article) => state && state.findings[idOf(article.querySelector('h3, h4'))];
  const isDecided = (item) => Boolean(item && (item.decision || (item.acknowledgement && item.acknowledgement.state === 'active')));
  const isStop = (article) => Boolean(itemOf(article));
  const stops = () => [...document.querySelectorAll('article.finding')].filter(isStop);
  const current = () => stops().find((article) => article.hasAttribute('data-review-focus'));
  const focusArticle = (article) => {
    article.setAttribute('tabindex', '-1');
    article.focus({ preventScroll: true });
  };
  let pointerPending = false;
  let pointerRelease;
  function showEvidence(article) {
    if (article.querySelector(':scope > .review-evidence')) return;
    const paths = JSON.parse(article.getAttribute('data-review-evidence') || '[]');
    // Reports saved before per-finding paths were included still have their
    // shared tuple screenshot. Do not pick another finding's evidence.
    const images = paths.length ? paths.map((src) => ({ src, alt: 'Screenshot evidence' }))
      : [...article.parentElement.querySelectorAll(':scope > img.screenshot, :scope > .comparison-pair img')];
    if (!images.length) return;
    const preview = make('div', { className: 'review-evidence', role: 'group', 'aria-label': 'Visual evidence' }, images.map((source) =>
      make('a', { href: source.src, target: '_blank', rel: 'noopener', 'aria-label': 'Open ' + (source.alt || 'screenshot evidence') }, [
        make('img', { src: source.src, alt: source.alt || 'Screenshot evidence' }),
      ])
    ));
    article.querySelector('h3, h4').after(preview);
  }
  function syncEvidence(article) {
    for (const preview of document.querySelectorAll('article.finding > .review-evidence')) {
      if (preview.parentElement !== article) preview.remove();
    }
    showEvidence(article);
  }
  function setFocus(article, move) {
    for (const other of document.querySelectorAll('article.finding[data-review-focus]')) {
      if (other === article) continue;
      other.removeAttribute('data-review-focus');
      other.removeAttribute('aria-current');
    }
    article.setAttribute('data-review-focus', '');
    article.setAttribute('aria-current', 'true');
    // Pointer focus arrives before click. Moving the previews now would move
    // the pressed control out from under the pointer and swallow activation.
    if (!pointerPending || move) syncEvidence(article);
    if (move) {
      article.style.scrollMarginTop = (summary.getBoundingClientRect().height + 16) + 'px';
      focusArticle(article);
      article.scrollIntoView({ block: 'start' });
    }
  }
  function nextUndecided(from) {
    const all = stops();
    const start = all.indexOf(from);
    for (let step = 1; step <= all.length; step += 1) {
      const candidate = all[(start + step + all.length) % all.length];
      if (candidate !== from && !isDecided(itemOf(candidate))) return candidate;
    }
    return undefined;
  }
  const UNAVAILABLE = { accept: 'accepted', reject: 'rejected', acknowledge: 'acknowledged' };
  const typing = (target) => target instanceof Element && (target.matches('input:not([type="checkbox"]), textarea, select') || target.isContentEditable);

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.keyCode === 229) return;
    if (typing(event.target)) return;
    const single = event.key.length === 1;
    if (single && !shortcuts) return;
    if (dialog.open) {
      if (event.key === '?') { event.preventDefault(); dialog.close(); }
      return;
    }
    if (event.key === '?') { event.preventDefault(); notice(''); dialog.showModal(); return; }
    if (!state) return;
    const all = stops();
    if (all.length === 0) return;
    const here = current() || all[0];
    const index = all.indexOf(here);
    const action = { a: 'accept', r: 'reject', x: 'acknowledge' }[event.key];
    if (event.key === 'j' || event.key === 'ArrowDown') {
      event.preventDefault(); notice('');
      setFocus(all[Math.min(index + 1, all.length - 1)], true);
    } else if (event.key === 'k' || event.key === 'ArrowUp') {
      event.preventDefault(); notice('');
      setFocus(all[Math.max(index - 1, 0)], true);
    } else if (event.key === 'n') {
      event.preventDefault(); notice('');
      const next = nextUndecided(here);
      if (next) setFocus(next, true);
      else if (!isDecided(itemOf(here))) notice(idOf(here.querySelector('h3, h4')) + ' is the last undecided finding.');
      else notice('Every finding is decided.');
    } else if (action) {
      const open = here.querySelector(':scope > .review-controls .review-form');
      if (open) {
        event.preventDefault();
        const field = open.querySelector('textarea, input');
        if (field) field.focus();
        return;
      }
      event.preventDefault(); notice('');
      const target = here.querySelector(':scope > .review-controls button[data-review-action="' + action + '"]');
      if (target) {
        if (!here.hasAttribute('data-review-focus')) setFocus(here, false);
        target.click();
      } else {
        notice(idOf(here.querySelector('h3, h4')) + " can't be " + UNAVAILABLE[action] + ' here: it is already decided.');
      }
    }
  });
  const follow = (event) => {
    const article = event.target instanceof Element && event.target.closest('article.finding');
    if (article && isStop(article) && !article.hasAttribute('data-review-focus')) setFocus(article, false);
  };
  main.addEventListener('focusin', follow);
  main.addEventListener('pointerdown', (event) => {
    clearTimeout(pointerRelease);
    pointerPending = true;
    follow(event);
  });
  const finishPointer = () => {
    clearTimeout(pointerRelease);
    pointerPending = false;
    const article = current();
    if (article) syncEvidence(article);
  };
  // Run after the target's click handler, including any field.focus() it does.
  main.addEventListener('click', finishPointer);
  // Release outside main, drags and cancelled pointers may produce no click.
  document.addEventListener('pointerup', () => {
    pointerRelease = setTimeout(finishPointer, 0);
  });
  document.addEventListener('pointercancel', finishPointer);

  post('state').then((loaded) => {
    state = loaded;
    render();
  }, (failure) => {
    progress.textContent = failure.message;
  });
})();
`;
}

const CSP_META =
  /<meta http-equiv="Content-Security-Policy" content="[^"]*">\n?/;

/**
 * The stored report as the review page: its meta policy removed (the header
 * replaces it), its own trailing script given the nonce, and the review
 * client added. The file on disk is never changed.
 */
export function reviewPage(
  html: string,
  options: { nonce: string; runId: string; shortcuts: boolean },
): string {
  const close = html.lastIndexOf("</body>");
  if (close < 0)
    throw new IdiomError(
      `report.html for run ${options.runId} is not a report this Idiom can open for review`,
    );
  let page = html.replace(CSP_META, "");
  const end = page.lastIndexOf("</main>");
  if (end >= 0) {
    const after = end + "</main>".length;
    if (page.startsWith("\n<script>", after))
      page = `${page.slice(0, after)}\n<script nonce="${options.nonce}">${page.slice(after + "\n<script>".length)}`;
  }
  const insertAt = page.lastIndexOf("</body>");
  return `${page.slice(0, insertAt)}<style>${REVIEW_STYLES}</style>\n<script nonce="${options.nonce}">${reviewClientScript({ shortcuts: options.shortcuts })}</script>\n${page.slice(insertAt)}`;
}
