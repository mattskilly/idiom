/**
 * The placeholder a private setup-derived route segment is redacted to in
 * stored evidence. Kept free of capture dependencies so fix and review code
 * can recognize redacted selectors.
 */
export function setupStdoutPlaceholder(stateId: string): string {
  return `{setup-stdout:${stateId}}`;
}

/**
 * Whether a stored selector had a private route segment redacted out of it.
 * Such a selector will not match the live page or source as written.
 */
export function isRedactedSelector(selector: string): boolean {
  return /\{setup-stdout:[^}]*\}/.test(selector);
}
