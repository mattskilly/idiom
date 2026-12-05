import { z } from "zod";

/** `idiom check --stress` profiles, in report order. */
export const stressProfiles = [
  "long-text",
  "empty",
  "huge-numbers",
  "rtl",
  "zoom-200",
  "narrow",
] as const;
/** The profiles that change content, which a fixture hook can produce. */
export const contentStressProfiles = [
  "long-text",
  "empty",
  "huge-numbers",
  "rtl",
] as const;
export const stressProfileSchema = z.enum(stressProfiles);
export const contentStressProfileSchema = z.enum(contentStressProfiles);
export type StressProfile = z.infer<typeof stressProfileSchema>;
export type ContentStressProfile = z.infer<typeof contentStressProfileSchema>;

/** What a finding on a stress tuple records about its profile. */
export const findingStressSchema = z
  .object({
    profile: stressProfileSchema,
    injection: z.enum(["data", "dom", "viewport"]),
  })
  .strict();
