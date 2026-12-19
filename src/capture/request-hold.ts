import type { Page, Request, Route } from "playwright";

/** Registrable domain, approximately: the last two labels; IPs exactly. */
export function site(host: string): string {
  if (/^\d+(?:\.\d+){3}$/.test(host) || host.startsWith("[")) return host;
  if (!host.includes(".")) return host;
  return host.split(".").slice(-2).join(".");
}

/** True when both URLs parse and share a registrable domain. */
export function sameSite(pageUrl: string, requestUrl: string): boolean {
  try {
    return (
      site(new URL(pageUrl).hostname) === site(new URL(requestUrl).hostname)
    );
  } catch {
    return false;
  }
}

export type RequestHold = {
  /** How many requests are held unanswered right now. */
  held(): number;
  /** The requests held unanswered right now. */
  heldRequests(): ReadonlySet<Request>;
  /** Whether this request is held unanswered right now. */
  isHeld(request: Request): boolean;
  /** Answer every request held so far; later matches are still held. */
  respond(): Promise<void>;
  /** Stop holding, answer everything held and remove the route. Idempotent. */
  dispose(): Promise<void>;
};

/**
 * Keeps matching requests unanswered until `respond()` or `dispose()`, so a
 * page can be observed while its request is pending, however fast the server
 * is. Anything else, and anything past `max`, goes on with `route.fallback()`.
 *
 * Routing disables the browser's HTTP cache while the route is installed, so
 * dispose as soon as the held phase has been observed.
 */
export async function holdRequests(
  page: Page,
  shouldHold: (request: Request) => boolean,
  { max = 60 }: { max?: number } = {},
): Promise<RequestHold> {
  const held = new Map<Request, Route>();
  let total = 0;
  let disposed = false;
  const answer = (routes: Route[]) =>
    Promise.all(
      routes.map((route) => route.fallback().catch(() => undefined)),
    ).then(() => undefined);
  const handler = async (route: Route) => {
    const request = route.request();
    let hold = false;
    if (!disposed && total < max) {
      try {
        hold = shouldHold(request);
      } catch {
        hold = false;
      }
    }
    if (!hold) return route.fallback().catch(() => undefined);
    total += 1;
    held.set(request, route);
  };
  await page.route("**/*", handler);
  const take = () => {
    const routes = [...held.values()];
    held.clear();
    return routes;
  };
  return {
    held: () => held.size,
    heldRequests: () => new Set(held.keys()),
    isHeld: (request) => held.has(request),
    respond: () => answer(take()),
    async dispose() {
      if (disposed) return;
      disposed = true;
      await answer(take());
      await page.unroute("**/*", handler).catch(() => undefined);
    },
  };
}
