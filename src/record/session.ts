import { SAFE_ID, suggestSafeId } from "../flows/state-ids.js";
import type { WebStep } from "../schemas/flow.js";
import type { PickedSelectors, RecorderEvent } from "./inject.js";

/** A navigation this soon after an action is that action's result. */
export const ACTION_NAVIGATION_MS = 3_000;
const CONCRETE_PATH = /^\/[^\s?#]*$/;

type ActionEvent = Extract<
  RecorderEvent,
  { kind: "click" | "fill" | "select" | "press" }
>;
type MarkEvent = Extract<RecorderEvent, { kind: "mark" }>;

/** One recorded step, with the other selectors that matched its element. */
export type RecordedStep = { step: WebStep; alternates: string[] };

export type RecordedState = {
  id: string;
  description: string;
  url?: string;
  from?: string;
  steps: WebStep[];
  expect: { path?: string; selectorPresent?: string[] };
};

type Segment = {
  base: { url: string } | { from: string };
  steps: RecordedStep[];
};

export type RecordingResult = {
  states: RecordedState[];
  /** Each state's per-step alternates, parallel to its `steps`. */
  alternates: Map<string, string[][]>;
  /** Env names a secret fill needs; the values never leave the session. */
  secrets: string[];
  /** Steps recorded after the last marked state, or before a new page load. */
  droppedSteps: number;
};

export function stepLabel(step: WebStep): string {
  switch (step.action) {
    case "fill":
      return `fill ${step.selector}`;
    case "press":
      return `press ${step.key} on ${step.selector}`;
    case "expectUrl":
      return `wait for ${step.path ?? step.pattern}`;
    default:
      return "selector" in step
        ? `${step.action} ${step.selector}`
        : step.action;
  }
}

/**
 * The pure state of one recording: recorder events in, flow states out.
 * Secret fill values stay in `secretValues` (memory only); the steps carry
 * `{ env }` references instead.
 */
export class RecordingSession {
  readonly secretValues = new Map<string, string>();
  private readonly states: RecordedState[] = [];
  private readonly alternates = new Map<string, string[][]>();
  private readonly taken: Set<string>;
  private readonly envBySelector = new Map<string, string>();
  private segment: Segment;
  private location: string;
  private lastActionAt: number | undefined;
  private lastPathname: string;
  private dropped = 0;

  constructor(options: { startPath: string; takenStateIds: Set<string> }) {
    this.taken = new Set(options.takenStateIds);
    this.segment = { base: { url: options.startPath }, steps: [] };
    this.location = options.startPath;
    this.lastPathname = options.startPath.split("?")[0] ?? options.startPath;
  }

  /** Steps recorded since the last marked state. */
  get pendingSteps(): number {
    return this.segment.steps.length;
  }

  action(event: ActionEvent): string {
    const { selector } = event.selectors;
    let step: WebStep;
    if (event.kind === "click") step = { action: "click", selector };
    else if (event.kind === "press")
      step = { action: "press", selector, key: event.key };
    else if (event.kind === "select")
      step =
        event.label.trim() !== ""
          ? { action: "select", selector, label: event.label }
          : { action: "select", selector, value: event.value };
    else if (event.secret) {
      const env = this.envName(selector, event.envHint);
      this.secretValues.set(env, event.value);
      step = { action: "fill", selector, value: { env } };
    } else step = { action: "fill", selector, value: event.value };
    const previous = this.segment.steps.at(-1);
    if (
      step.action === "fill" &&
      previous?.step.action === "fill" &&
      previous.step.selector === selector
    )
      this.segment.steps.pop();
    this.segment.steps.push({
      step,
      alternates: alternateList(event.selectors),
    });
    this.lastActionAt = event.at;
    return stepLabel(step);
  }

  navigation(event: { pathname: string; search: string; at: number }): void {
    const here = event.pathname + event.search;
    if (here === this.location) return;
    this.location = here;
    const pathChanged = event.pathname !== this.lastPathname;
    this.lastPathname = event.pathname;
    if (
      this.lastActionAt !== undefined &&
      event.at - this.lastActionAt <= ACTION_NAVIGATION_MS
    ) {
      if (pathChanged && CONCRETE_PATH.test(event.pathname))
        this.segment.steps.push({
          step: { action: "expectUrl", path: event.pathname },
          alternates: [],
        });
      return;
    }
    // An address-bar or programmatic load starts over from this URL.
    this.dropped += this.segment.steps.length;
    this.segment = { base: { url: here }, steps: [] };
  }

  mark(
    event: Omit<MarkEvent, "kind">,
  ): { ok: true; id: string; steps: number } | { ok: false; error: string } {
    const name = event.name.trim();
    const slug = suggestSafeId(name.toLowerCase(), new Set());
    if (name === "" || !SAFE_ID.test(slug))
      return { ok: false, error: "Give the state a name." };
    if (this.taken.has(slug))
      return {
        ok: false,
        error: `A state named ${slug} already exists in this flow; pick another name.`,
      };
    const id = slug;
    this.taken.add(id);
    const state: RecordedState = {
      id,
      description: `${name} (recorded)`,
      ...("url" in this.segment.base
        ? { url: this.segment.base.url }
        : { from: this.segment.base.from }),
      steps: this.segment.steps.map((entry) => entry.step),
      expect: {
        ...(CONCRETE_PATH.test(event.path) ? { path: event.path } : {}),
        ...(event.landmark === undefined
          ? {}
          : { selectorPresent: [event.landmark] }),
      },
    };
    this.states.push(state);
    this.alternates.set(
      id,
      this.segment.steps.map((entry) => entry.alternates),
    );
    const steps = this.segment.steps.length;
    this.segment = { base: { from: id }, steps: [] };
    this.lastActionAt = undefined;
    return { ok: true, id, steps };
  }

  undo(): string {
    const removed = this.segment.steps.pop();
    return removed === undefined
      ? "nothing to undo"
      : `undid ${stepLabel(removed.step)}`;
  }

  finish(): RecordingResult {
    return {
      states: this.states.map((state) => structuredClone(state)),
      alternates: new Map(this.alternates),
      secrets: [...this.secretValues.keys()],
      droppedSteps: this.dropped + this.segment.steps.length,
    };
  }

  private envName(selector: string, hint: string): string {
    const known = this.envBySelector.get(selector);
    if (known !== undefined) return known;
    const base = `IDIOM_${
      hint
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "") || "SECRET"
    }`;
    const used = new Set(this.envBySelector.values());
    let name = base;
    for (let suffix = 2; used.has(name); suffix += 1)
      name = `${base}_${suffix}`;
    this.envBySelector.set(selector, name);
    return name;
  }
}

function alternateList(selectors: PickedSelectors): string[] {
  return selectors.alternates.filter(
    (alternate) => alternate !== selectors.selector,
  );
}
