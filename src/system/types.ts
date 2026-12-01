import type { StandingProhibition } from "../decisions/prohibitions.js";
import type { ReportCoverage } from "../report/coverage.js";
import type { RulingResolution } from "../schemas/ruling.js";
import type { SystemTokens } from "./token-types.js";

// Token types live apart so verify's source graph can use them without the
// report and decision modules this file also describes.
export type {
  SystemToken,
  SystemTokens,
  TokenResolution,
} from "./token-types.js";

export type EvidenceCoordinate = {
  flow: string;
  state: string;
  viewport: string;
  colorScheme: "light" | "dark";
};

export type ObservedValue = {
  value: string;
  coordinates: EvidenceCoordinate[];
};

export type SystemObserved =
  | { status: "unavailable"; reason: string }
  | {
      status: "available";
      runId: string;
      capturedAt: string;
      colors: ObservedValue[];
      fontFamilies: ObservedValue[];
      fontSizes: ObservedValue[];
      fontWeights: ObservedValue[];
      typographyAvailable: boolean;
    };

export type SystemProhibition = StandingProhibition & {
  images?: Array<{ path: string; dataUri: string }>;
};

export type SystemCoverage =
  | { status: "unavailable"; reason: string }
  | {
      status: "available";
      runId: string;
      reviewedAt: string;
      value: ReportCoverage;
    };

export type SystemPageModel = {
  drift?: import("./drift.js").DriftInput | undefined;
  projectName: string;
  generatedAt: string;
  tokens: SystemTokens;
  observed: SystemObserved;
  designLaw: string;
  rulings: RulingResolution[];
  decisionsAvailable: boolean;
  prohibitions: SystemProhibition[];
  coverage: SystemCoverage;
};
