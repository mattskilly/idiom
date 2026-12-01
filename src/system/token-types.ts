/** The design tokens a project declares, as `collectSystemTokens` reads them. */
export type TokenResolution =
  | { status: "available" }
  | { status: "unavailable"; reason: string };

export type SystemToken = {
  base?: boolean | undefined;
  kind?: import("./learn/schema.js").TokenKind | undefined;
  source?: import("./learn/schema.js").DesignToken["source"] | undefined;
  theme?: string | undefined;
  resolved?: string | undefined;
  environment?: Record<string, string> | undefined;
  name: string;
  value: string;
  resolution: TokenResolution;
};

export type SystemTokens =
  | { status: "not-configured" }
  | {
      status: "configured";
      source: string;
      tokens: SystemToken[];
      declarations?: import("./learn/types.js").ExtractedToken[] | undefined;
      environment: Record<string, string>;
    };
