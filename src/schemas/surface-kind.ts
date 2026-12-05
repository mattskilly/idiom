import { z } from "zod";

/**
 * What a surface is for, which changes how it is judged: `persuade`
 * (marketing, pricing, landing), `operate` (app screens, forms, dashboards,
 * editors) or `read` (docs, articles, help).
 */
export const surfaceKinds = ["persuade", "operate", "read"] as const;
export const surfaceKindSchema = z.enum(surfaceKinds, {
  error: (issue) =>
    `must be one of "persuade", "operate" or "read" (got ${JSON.stringify(issue.input)})`,
});
export type SurfaceKind = z.infer<typeof surfaceKindSchema>;
