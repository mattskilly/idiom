import type { Project } from "../../schemas/project.js";
import type { DesignToken, TokenKind } from "./schema.js";

/** One `design.sources` entry: where learned tokens came from. */
export type DesignSourceRecord = NonNullable<
  Project["design"]["sources"]
>[number];

export type { DesignToken, TokenKind } from "./schema.js";
export type Source = {
  path: string;
  kind: "tailwind" | "css" | "dtcg" | "figma" | "design-md" | "claude-design";
};
export type ExtractedToken = DesignToken & {
  cascade?: string | undefined;
  context?: string | undefined;
  formatType?: string | undefined;
  resolved?: string | undefined;
  reason?: string | undefined;
  notes?: string[] | undefined;
  default?: boolean | undefined;
  base?: boolean | undefined;
  environment?: Record<string, string> | undefined;
  /** A scale candidate inferred from computed styles, not an authored token. */
  inferred?: boolean | undefined;
};
export type Extraction = {
  sources: Source[];
  tokens: ExtractedToken[];
  diagnostics: string[];
};
export type NormalizedValue = {
  value?: string | undefined;
  px?: number | undefined;
  reason?: string | undefined;
};
export type NormalizationInput = {
  value: string;
  kind: TokenKind;
  environment?: Record<string, string> | undefined;
  rootFontSize?: number | undefined;
  scheme?: "light" | "dark" | undefined;
};
