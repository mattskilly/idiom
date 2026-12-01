import type { SurfaceKind } from "../schemas/surface-kind.js";

/** First path segments that propose `read`. */
export const readSegments = [
  "docs",
  "help",
  "guide",
  "guides",
  "blog",
  "articles",
  "changelog",
  "faq",
  "legal",
  "terms",
  "privacy",
  "support",
  "learn",
] as const;

/** First path segments that propose `operate`. */
export const operateSegments = [
  "app",
  "dashboard",
  "settings",
  "account",
  "admin",
  "login",
  "signin",
  "sign-in",
  "signup",
  "sign-up",
  "onboarding",
  "checkout",
  "editor",
  "projects",
  "inbox",
  "billing",
] as const;

/** First path segments (besides `/`) that propose `persuade`. */
export const persuadeSegments = [
  "pricing",
  "features",
  "product",
  "about",
  "customers",
  "solutions",
  "contact",
  "enterprise",
  "compare",
  "demo",
] as const;

export type SurfaceKindProposal = { kind: SurfaceKind; reason: string };

/** The reason given when no rule matched. */
export const DEFAULT_PROPOSAL_REASON = "default";

/**
 * A proposed surface kind for a discovered route. Pure and deterministic;
 * the first matching rule wins. Only ever a proposal: a human confirms it.
 */
export function proposeSurfaceKind(route: {
  path: string;
  setup?: string | undefined;
}): SurfaceKindProposal {
  if (route.setup !== undefined && route.setup !== "")
    return { kind: "operate", reason: "behind sign-in" };
  const pathname = route.path.split(/[?#]/u)[0] ?? "";
  const segment = (
    pathname.split("/").find((part) => part !== "") ?? ""
  ).toLowerCase();
  if ((readSegments as readonly string[]).includes(segment))
    return { kind: "read", reason: "docs or help route" };
  if ((operateSegments as readonly string[]).includes(segment))
    return { kind: "operate", reason: "app route" };
  if (
    segment === "" ||
    (persuadeSegments as readonly string[]).includes(segment)
  )
    return { kind: "persuade", reason: "public marketing route" };
  return { kind: "operate", reason: DEFAULT_PROPOSAL_REASON };
}
