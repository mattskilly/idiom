import type { CDPSession, Page, Request } from "playwright";

/**
 * An answered request whose body has delivered bytes and then gone quiet for
 * this long no longer blocks a drain or an effect window: the page is not
 * reading it (a `no-store` response the page never consumes never finishes in
 * Chromium).
 */
export const RESPONDED_BODY_IDLE_MS = 1000;

/**
 * Body bytes per request over CDP. Both the step-health drain and the probe
 * effect window settle a responded request on the same signal: its body has
 * delivered bytes and none for {@link RESPONDED_BODY_IDLE_MS}.
 */
export class BodyWatch {
  /** CDP request id → its final URL, method and the time of its last body bytes. */
  private bodies = new Map<
    string,
    { url: string; method: string; lastData: number | undefined }
  >();
  private session: CDPSession | undefined;

  private constructor() {}

  /**
   * Undefined without a CDP session (a mock page, a failed attach, or a
   * caller disposed during the attach): callers then behave exactly as if no
   * body were ever idle.
   */
  static async attach(
    page: Page,
    options: {
      onData?(url: string): void;
      isDisposed?(): boolean;
    } = {},
  ): Promise<BodyWatch | undefined> {
    const watch = new BodyWatch();
    let session: CDPSession | undefined;
    try {
      session = await page.context().newCDPSession(page);
      session.on("Network.requestWillBeSent", (event) => {
        // A redirect reuses the id; the body belongs to the final hop.
        watch.bodies.set(event.requestId, {
          url: event.request.url,
          method: event.request.method,
          lastData: undefined,
        });
      });
      session.on("Network.dataReceived", (event) => {
        const body = watch.bodies.get(event.requestId);
        if (body === undefined || event.dataLength <= 0) return;
        body.lastData = performance.now();
        options.onData?.(body.url);
      });
      const forget = (event: { requestId: string }) => {
        watch.bodies.delete(event.requestId);
      };
      session.on("Network.loadingFinished", forget);
      session.on("Network.loadingFailed", forget);
      await session.send("Network.enable");
      if (options.isDisposed?.()) throw new Error("disposed");
      watch.session = session;
      return watch;
    } catch {
      await session?.detach().catch(() => undefined);
      watch.bodies.clear();
      return undefined;
    }
  }

  /**
   * Answered (`responded`, the caller's knowledge of a Playwright response),
   * has delivered body bytes, and none for the idle window: the page is not
   * reading the body. Every CDP entry for the same URL and method must agree,
   * so concurrent requests to one URL stay conservative.
   */
  stalled(request: Request, responded: boolean, now: number): boolean {
    if (this.session === undefined || !responded) return false;
    const url = request.url();
    const method = request.method();
    let matched = false;
    for (const body of this.bodies.values()) {
      if (body.url !== url || body.method !== method) continue;
      matched = true;
      if (
        body.lastData === undefined ||
        now - body.lastData < RESPONDED_BODY_IDLE_MS
      )
        return false;
    }
    return matched;
  }

  async detach(): Promise<void> {
    const session = this.session;
    this.session = undefined;
    this.bodies.clear();
    await session?.detach().catch(() => undefined);
  }
}
