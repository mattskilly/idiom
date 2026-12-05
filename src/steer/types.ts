import { z } from "zod";
import type { ScalesConfig } from "../checks/types.js";

/** The five steering verbs, in the order docs and help list them. */
export const steerVerbs = [
  "bolder",
  "quieter",
  "denser",
  "airier",
  "polish",
] as const;
export type SteerVerb = (typeof steerVerbs)[number];

export function isSteerVerb(value: string): value is SteerVerb {
  return (steerVerbs as readonly string[]).includes(value);
}

/**
 * Where a steer applies. A route names the flow states whose URL path or
 * expected path equals it; a component is one simple selector matched as a
 * whole token against stored element and ancestor selectors.
 */
export type SteerTarget =
  | { kind: "route"; path: string; states: string[] }
  | { kind: "component"; selector: string };

export type SteerDimension =
  | "spacing"
  | "fontSize"
  | "fontWeight"
  | "textColor";

/** One dimension of the project's own system. */
export type DimensionSystem<T extends number | string> = {
  /** Values the project declares (config scale, design tokens). */
  declared: T[];
  /** Values the snapshot already uses. */
  inUse: T[];
  /** What a plan may move to: declared when at least two are declared, else in use. */
  steps: T[];
  /** What verify tolerates: declared ∪ in use in the before run. */
  allowed: T[];
  source: "declared" | "in-use";
};

export type SteerSystem = {
  spacing: DimensionSystem<number>;
  fontSizes: DimensionSystem<number>;
  fontWeights: DimensionSystem<number>;
  /** Canonical `rgb()`/`rgba()` strings. */
  textColors: DimensionSystem<string>;
  /** The configured spacing scale, for `{multipleOf}` entries. */
  spacingScale: ScalesConfig["spacing"];
};

export type SteerChange = {
  dimension: SteerDimension;
  role: "heading" | "spacing" | "text";
  from: number | string;
  to: number | string;
  count: number;
  /** Up to five example selectors. */
  selectors: string[];
  /** Spacing longhands that carry the value. */
  properties?: string[] | undefined;
  /** `state/viewport/colorScheme` coordinates where the value occurs. */
  coordinates: string[];
};

export type SteerExhausted = { dimension: SteerDimension; reason: string };

export type SteerPlan = {
  verb: SteerVerb;
  flow: string;
  /** The target as given (`/route` or a simple selector). */
  target?: string | undefined;
  run: string;
  changes: SteerChange[];
  exhausted: SteerExhausted[];
};

/** The fenced `idiom:steer` block a plan file carries. */
export const steerBlockSchema = z.strictObject({
  version: z.literal(1),
  verb: z.enum(steerVerbs),
  flow: z.string().min(1),
  target: z.string().min(1).optional(),
  run: z
    .string()
    .min(1)
    .refine(
      (value) =>
        !value.includes("/") &&
        !value.includes("\\") &&
        value !== "." &&
        value !== "..",
      "run must be a run ID",
    ),
});
export type SteerBlock = z.infer<typeof steerBlockSchema>;

export type SteerMetric = { name: string; before: number; after: number };

export type SteerOffSystem = {
  dimension: SteerDimension;
  value: number | string;
  selector: string;
  coordinate: string;
  /** Why it was not accepted as derived, when a changed ancestor exists. */
  reason?: string | undefined;
};

export type SteerDerived = {
  dimension: SteerDimension;
  value: number;
  selector: string;
  anchor: string;
  ratio: number;
};

export type SteerVerification = {
  verb: SteerVerb;
  passed: boolean;
  direction: { met: boolean; metrics: SteerMetric[] };
  offSystem: SteerOffSystem[];
  derived: SteerDerived[];
  causes: string[];
};
