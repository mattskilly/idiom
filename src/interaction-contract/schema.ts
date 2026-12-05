import { z } from "zod";

export const contractRoles = [
  "link",
  "button",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "slider",
  "spinbutton",
  "switch",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "tab",
  "navigation",
  "main",
  "banner",
  "contentinfo",
  "complementary",
  "search",
  "form",
  "region",
] as const;
export const contractRoleSchema = z.enum(contractRoles);
export const interactionEntrySchema = z
  .object({
    role: contractRoleSchema,
    name: z.string().trim().min(1),
    selector: z.string(),
    position: z.string(),
    rect: z
      .object({
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().finite(),
        height: z.number().finite(),
      })
      .strict(),
  })
  .strict();
export const interactionInventorySchema = z.discriminatedUnion("status", [
  z
    .object({
      version: z.literal(1),
      status: z.literal("ran"),
      entries: z.array(interactionEntrySchema),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      status: z.literal("unavailable"),
      reason: z.string().min(1),
    })
    .strict(),
]);
export const contractAuthorizationSchema = z
  .object({
    kind: z.enum(["spec", "decision"]),
    source: z.string(),
    reason: z.string().optional(),
  })
  .strict();
export const interactionCoordinateSchema = z
  .object({
    flow: z.string(),
    state: z.string(),
    viewport: z.string(),
    colorScheme: z.string(),
  })
  .strict();
export const interactionComparisonSchema = interactionCoordinateSchema
  .extend({
    status: z.enum(["ran", "unavailable"]),
    reason: z.string().optional(),
    preserved: z.array(interactionEntrySchema),
    removed: z.array(
      z
        .object({
          entry: interactionEntrySchema,
          authorized: z.boolean(),
          authorization: contractAuthorizationSchema.optional(),
        })
        .strict(),
    ),
    renamed: z.array(
      z
        .object({
          before: interactionEntrySchema,
          after: interactionEntrySchema,
        })
        .strict(),
    ),
    added: z.array(interactionEntrySchema),
  })
  .strict();
export const interactionContractSchema = z
  .object({
    version: z.literal(1),
    comparisons: z.array(interactionComparisonSchema),
    unjudgedStates: z.array(
      z.object({ flow: z.string(), state: z.string() }).strict(),
    ),
  })
  .strict();
export type InteractionEntry = z.infer<typeof interactionEntrySchema>;
export type InteractionInventory = z.infer<typeof interactionInventorySchema>;
export type ContractAuthorization = z.infer<typeof contractAuthorizationSchema>;
export type InteractionComparison = z.infer<typeof interactionComparisonSchema>;
export type InteractionContract = z.infer<typeof interactionContractSchema>;
export const normalizeContractText = (text: string): string =>
  text.replace(/\s+/gu, " ").trim().toLowerCase();
export const interactionKey = (
  entry: Pick<InteractionEntry, "role" | "name">,
): string => `${entry.role}\0${normalizeContractText(entry.name)}`;
