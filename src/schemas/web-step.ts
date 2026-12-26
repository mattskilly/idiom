import { z } from "zod";

/** Shared by flow states and design references; imports neither schema. */
export const nonblank = z.string().trim().min(1);
export const regexpSchema = nonblank.superRefine((source, context) => {
  try {
    new RegExp(source);
  } catch {
    context.addIssue({
      code: "custom",
      message: "must be a valid JavaScript regular expression",
    });
  }
});

/** Playwright's modifier names; a flow step's `modifiers` lists these. */
export const modifierNames = [
  "Alt",
  "Control",
  "ControlOrMeta",
  "Meta",
  "Shift",
] as const;
const modifiersSchema = z
  .array(z.string())
  .superRefine((modifiers, context) => {
    if (modifiers.length === 0) {
      context.addIssue({
        code: "custom",
        message: "must list at least one modifier",
      });
      return;
    }
    const seen = new Set<string>();
    for (const [index, modifier] of modifiers.entries()) {
      if (/^(?:cmd|command)$/i.test(modifier))
        context.addIssue({
          code: "custom",
          path: [index],
          message: 'use "Meta" for Cmd',
        });
      else if (!modifierNames.some((name) => name === modifier))
        context.addIssue({
          code: "custom",
          path: [index],
          message: `must be one of ${modifierNames.join(", ")}`,
        });
      else if (seen.has(modifier))
        context.addIssue({
          code: "custom",
          path: [index],
          message: `duplicate modifier ${JSON.stringify(modifier)}`,
        });
      seen.add(modifier);
    }
  })
  .transform((modifiers) => modifiers as Array<(typeof modifierNames)[number]>);

/** The first unbalanced bracket, parenthesis or quote in a selector. */
export function selectorImbalance(selector: string): string | undefined {
  const closers: Record<string, string> = { "[": "]", "(": ")" };
  const open: string[] = [];
  let quote: string | undefined;
  for (let index = 0; index < selector.length; index += 1) {
    const character = selector[index] as string;
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (character in closers) open.push(character);
    else if (character === "]" || character === ")") {
      const last = open.pop();
      if (last === undefined || closers[last] !== character) return character;
    }
  }
  return quote ?? open.at(-1);
}
const selectorSchema = z
  .string()
  .trim()
  .min(1, "must be a nonblank selector")
  .superRefine((selector, context) => {
    const character = selectorImbalance(selector);
    if (character !== undefined)
      context.addIssue({
        code: "custom",
        message: `is not a valid selector: unclosed or unmatched ${JSON.stringify(character)}`,
      });
  });
const offsetAxis = z
  .number("must be a number of pixels")
  .finite("must be a finite number of pixels")
  .min(-10_000, "must be within 10000 pixels")
  .max(10_000, "must be within 10000 pixels");
const offsetSchema = z
  .object({ x: offsetAxis, y: offsetAxis })
  .strict()
  .refine(
    (offset) => offset.x !== 0 || offset.y !== 0,
    "must move: x and y cannot both be 0",
  );
/** A counted press repeats at most this many times. */
export const maxPressCount = 200;
export const envNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be an environment variable name");
/** A web fill value: literal text, or `{ "env": "NAME" }` read at run time. */
export const fillValueSchema = z.union([
  z.string(),
  z.object({ env: envNameSchema }).strict(),
]);
export type FillValue = z.infer<typeof fillValueSchema>;
const countMessage = `must be a whole number from 1 to ${maxPressCount}`;

const actionWebStepSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("click"),
      selector: nonblank,
      modifiers: modifiersSchema.optional(),
      longRunning: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("fill"),
      selector: nonblank,
      value: fillValueSchema,
      longRunning: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("press"),
      selector: nonblank,
      key: nonblank,
      count: z
        .number(countMessage)
        .int(countMessage)
        .min(1, countMessage)
        .max(maxPressCount, countMessage)
        .optional(),
      modifiers: modifiersSchema.optional(),
      longRunning: z.boolean().optional(),
    })
    .strict()
    .superRefine((step, context) => {
      if (step.modifiers === undefined) return;
      const parts = step.key.split("+").slice(0, -1);
      if (parts.some((part) => modifierNames.some((name) => name === part)))
        context.addIssue({
          code: "custom",
          path: ["modifiers"],
          message: "put modifiers in either key or modifiers, not both",
        });
    }),
  z.object({ action: z.literal("hover"), selector: selectorSchema }).strict(),
  z
    .object({
      action: z.literal("dblclick"),
      selector: selectorSchema,
      modifiers: modifiersSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("drag"),
      selector: selectorSchema,
      target: selectorSchema.optional(),
      offset: offsetSchema.optional(),
      hold: z.boolean().optional(),
    })
    .strict()
    .refine(
      (step) => (step.target === undefined) !== (step.offset === undefined),
      "must provide exactly one of target and offset",
    ),
  z
    .object({
      action: z.literal("select"),
      selector: nonblank,
      value: z.string().optional(),
      label: nonblank.optional(),
      longRunning: z.boolean().optional(),
    })
    .strict()
    .refine(
      (step) => (step.value === undefined) !== (step.label === undefined),
      "must provide exactly one of value and label",
    ),
  z
    .object({
      action: z.literal("waitFor"),
      selector: nonblank,
      state: z.enum(["visible", "hidden"]).default("visible"),
    })
    .strict(),
  z
    .object({
      action: z.literal("expectUrl"),
      path: nonblank
        .regex(/^\/[^\s?#]*$/, "must be a concrete pathname starting with /")
        .optional(),
      pattern: regexpSchema.optional(),
    })
    .strict()
    .refine(
      (step) => (step.path === undefined) !== (step.pattern === undefined),
      "must provide exactly one of path and pattern",
    ),
  z.object({ action: z.literal("expectText"), text: nonblank }).strict(),
  z.object({ action: z.literal("focus"), selector: nonblank }).strict(),
  z
    .object({
      action: z.literal("expectVisible"),
      selector: nonblank,
      within: nonblank.optional(),
    })
    .strict(),
]);
export const webStepSchema = z.union([
  actionWebStepSchema,
  z
    .object({
      expectVisible: z
        .object({ selector: nonblank, within: nonblank.optional() })
        .strict(),
    })
    .strict()
    .transform(({ expectVisible }) => ({
      action: "expectVisible" as const,
      ...expectVisible,
    })),
]);
export type WebStep = z.infer<typeof webStepSchema>;

/** Steps that only wait or assert, and so may run while a drag is held. */
export const readinessActions = [
  "waitFor",
  "expectUrl",
  "expectText",
  "expectVisible",
] as const;
export function isReadinessStep(step: WebStep): boolean {
  return readinessActions.some((action) => action === step.action);
}
/** A drag step that keeps the pointer down through the state's capture. */
export function holdsPointer(step: WebStep): boolean {
  return step.action === "drag" && step.hold === true;
}
