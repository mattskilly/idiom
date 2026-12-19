import type { CDPSession, Page } from "playwright";
import type {
  InitiatedRequest,
  InitiatorVerdict,
  ObservedRequest,
} from "./probe-network.js";

/**
 * Prefix of the `console.createTask` name the recorder runs a probe click's
 * listeners in. Each click gets a fresh token after it, so a chain an earlier
 * click started is not this click's.
 */
export const CLICK_TASK_PREFIX = "idiom-click:";

/**
 * Task name the recorder runs a callback in when it cannot say what
 * scheduled it (an image whose source it never saw set, another element's
 * load, an observer's repeat delivery): its requests fall back to the timing
 * window.
 */
export const UNTRACED_TASK = "idiom-untraced";

/** Async parents kept per initiator chain; a chain this deep may be cut. */
export const ASYNC_STACK_DEPTH = 32;

/** The parts of a CDP `Runtime.StackTrace` the verdict reads. */
export type StackTraceLike = {
  description?: string | undefined;
  callFrames: ReadonlyArray<{ functionName: string }>;
  parent?: StackTraceLike | undefined;
  parentId?: { id: string; debuggerId?: string } | undefined;
};

/**
 * Inline `on<input>="…"` attributes compile to functions named after the
 * handler and run without passing through anything the recorder patched, so
 * a chain rooted in one may be the click's even though it carries no tag.
 */
const INLINE_INPUT_HANDLER =
  /(?:^|\.)on(?:pointerdown|mousedown|pointerup|mouseup|click|dblclick|auxclick|submit|change|input|beforeinput|focus|blur|focusin|focusout|toggle)$/;

/**
 * Async-parent descriptions V8 gives a promise reaction. The parent is where
 * the reaction was registered (`then`, `await`), not where the promise was
 * resolved, so past one the chain no longer says what caused the request:
 * the click may have resolved a promise the page set up at load.
 */
const PROMISE_BOUNDARY = /^(?:await|async function|Promise\.[A-Za-z]+)$/;

/**
 * Whether the request's initiator chain leads back to the click tagged `tag`.
 * Only a chain that names the click, or a complete one that provably does
 * not, decides; anything ambiguous reads `unknown` and the timing window
 * decides. So this evidence can withhold credit from a click but never make
 * a working control look dead.
 */
export function classifyInitiator(
  stack: StackTraceLike | undefined,
  tag: string,
  depth = ASYNC_STACK_DEPTH,
): InitiatorVerdict {
  if (stack === undefined) return "unknown";
  let segments = 0;
  let crossesPromise = false;
  let root = stack;
  for (
    let segment: StackTraceLike | undefined = stack;
    segment !== undefined;
    segment = segment.parent
  ) {
    if (segment.description === tag) return "click";
    if (segment.description === UNTRACED_TASK) return "unknown";
    if (PROMISE_BOUNDARY.test(segment.description ?? "")) crossesPromise = true;
    segments += 1;
    root = segment;
  }
  if (root.parentId !== undefined || segments >= depth) return "unknown";
  if (crossesPromise) return "unknown";
  const bottom = root.callFrames.at(-1)?.functionName ?? "";
  return INLINE_INPUT_HANDLER.test(bottom) ? "unknown" : "background";
}

type RequestWillBeSent = {
  requestId: string;
  type?: string;
  request: { method: string; url: string };
  initiator: { stack?: StackTraceLike };
};

const VIA: Record<string, InitiatedRequest["via"]> = {
  Fetch: "fetch",
  XHR: "xhr",
  Ping: "beacon",
};

/**
 * The initiator chain of each request a probe click sees, over a CDP session
 * with the debugger's async stacks on. Chromium only: anywhere a session or
 * the debugger is unavailable, `attach` returns undefined and the click falls
 * back to the in-page timing window.
 */
export class ClickInitiators {
  private session: CDPSession | undefined;
  private tag: string | undefined;
  private seen = new Set<string>();
  private pending: Array<Promise<ObservedRequest | undefined>> = [];

  private constructor() {}

  static async attach(page: Page): Promise<ClickInitiators | undefined> {
    const initiators = new ClickInitiators();
    let session: CDPSession | undefined;
    try {
      session = await page.context().newCDPSession(page);
      const own = session;
      own.on("Network.requestWillBeSent", (event: RequestWillBeSent) =>
        initiators.observe(own, event),
      );
      // A page's `debugger;` statement must never hold the click.
      own.on("Debugger.paused", () => {
        own.send("Debugger.resume").catch(() => undefined);
      });
      await own.send("Network.enable");
      await own.send("Debugger.enable");
      await own.send("Debugger.setSkipAllPauses", { skip: true });
      await own.send("Debugger.setAsyncCallStackDepth", {
        maxDepth: ASYNC_STACK_DEPTH,
      });
      initiators.session = own;
      return initiators;
    } catch {
      await session?.detach().catch(() => undefined);
      return undefined;
    }
  }

  /** Collects the requests sent from now on as the click tagged `tag`'s. */
  begin(tag: string): void {
    this.tag = tag;
    this.seen.clear();
    this.pending = [];
  }

  /** Stops collecting; the requests seen since `begin`, with their verdicts. */
  async end(): Promise<ObservedRequest[]> {
    this.tag = undefined;
    const pending = this.pending;
    this.pending = [];
    return (await Promise.all(pending)).filter(
      (request): request is ObservedRequest => request !== undefined,
    );
  }

  /** Stops collecting without waiting for verdicts (a click that failed). */
  cancel(): void {
    this.tag = undefined;
    this.pending = [];
  }

  async detach(): Promise<void> {
    const session = this.session;
    this.session = undefined;
    this.tag = undefined;
    this.pending = [];
    await session?.detach().catch(() => undefined);
  }

  private observe(session: CDPSession, event: RequestWillBeSent): void {
    const tag = this.tag;
    if (tag === undefined) return;
    // A redirect reuses the id; the first hop is the one the page started.
    if (this.seen.has(event.requestId)) return;
    this.seen.add(event.requestId);
    const via = VIA[event.type ?? ""];
    if (via === undefined) return;
    const { method, url } = event.request;
    this.pending.push(
      resolveChain(session, event.initiator.stack).then((stack) => ({
        method: method.toUpperCase(),
        url,
        via,
        verdict: classifyInitiator(stack, tag),
      })),
    );
  }
}

/**
 * Follows parents CDP reported only by id (a message posted across tasks)
 * through `Debugger.getStackTrace`. A failed lookup leaves the id in place,
 * so the chain reads as unresolved.
 */
async function resolveChain(
  session: CDPSession,
  stack: StackTraceLike | undefined,
): Promise<StackTraceLike | undefined> {
  if (stack === undefined) return undefined;
  const copy = (segment: StackTraceLike): StackTraceLike => ({
    ...segment,
    parent: segment.parent === undefined ? undefined : copy(segment.parent),
  });
  const head = copy(stack);
  let tail = head;
  for (let hops = 0; hops < ASYNC_STACK_DEPTH; hops += 1) {
    while (tail.parent !== undefined) tail = tail.parent;
    const parentId = tail.parentId;
    if (parentId === undefined) break;
    try {
      const { stackTrace } = (await session.send("Debugger.getStackTrace", {
        stackTraceId: parentId,
      })) as { stackTrace: StackTraceLike };
      tail.parentId = undefined;
      tail.parent = copy(stackTrace);
    } catch {
      break;
    }
  }
  return head;
}
