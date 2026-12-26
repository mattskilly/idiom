import type { AutobuildClassification } from "../autobuild/schema.js";
import type { GitRead } from "../changed/git.js";
import type { Confirmation } from "../confirmation.js";
import type { ApplyDependencies, Entry, Write } from "../skills/paths.js";

export const WIRING_SURFACES = [
  "agents",
  "claude",
  "claude-hook",
  "cursor",
  "github",
  "husky",
  "lefthook",
  "autobuild-landing",
  "autobuild-gate",
  "autobuild-fix",
  "autobuild-baseline",
  "autobuild-verifier",
  "autobuild-plan",
  "autobuild-implement",
  "autobuild-code-review",
  "autobuild-planner",
  "autobuild-coder",
  "autobuild-tester",
  "autobuild-code-reviewer",
] as const;
export type WiringSurface = (typeof WIRING_SURFACES)[number];
export type WiringOptions = {
  wire?: boolean | undefined;
  dryRun?: boolean | undefined;
  skipWiring?: string[] | undefined;
  gitHook?: boolean | undefined;
  nightly?: boolean | undefined;
  /** Add the GitHub job that advances the committed baseline on each merge. */
  advanceBaseline?: boolean | undefined;
  designReview?: boolean | undefined;
  /** A person will see the plan at a prompt: the existing gate is offered. */
  offerGate?: boolean | undefined;
  /** Offer installed phase skill customizations at an interactive prompt. */
  offerAutobuildSkills?: boolean | undefined;
};
export type Signal = { detected: boolean; entry?: Entry; reason?: string };
export type WiringDetection = {
  signals: Record<string, Signal>;
  agents: { claude: boolean; codex: boolean };
  defaultBranch?: string;
  branchReason: string;
  setup?: {
    manager: "bun" | "pnpm" | "yarn" | "npm";
    version?: string;
    command: string;
  };
  setupReason?: string;
  /** The installed Autobuild, when an Autobuild config exists and it is found. */
  autobuild?: {
    version: string;
    source: "node_modules" | "package.json" | "ab";
  };
  /** Which Autobuild schema applies; set when either Autobuild config exists. */
  autobuildSchema?: AutobuildClassification;
};
export type DetectionDependencies = {
  git?: GitRead;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  executable?: (path: string) => Promise<boolean>;
  /** Test seam: replaces Autobuild version detection. */
  autobuildVersion?: (
    root: string,
  ) => Promise<WiringDetection["autobuild"] | undefined>;
};
export type Disposition =
  | "create"
  | "update"
  | "unchanged"
  | "skipped"
  | "unavailable"
  | "protected";
export type Proposal = {
  surface: WiringSurface;
  selected: boolean;
  path: string;
  disposition: Disposition;
  reason: string;
  /**
   * Unavailable for a reported reason: listed in the plan and summary, unlike
   * a surface whose signal is absent.
   */
  blocked?: "autobuild-2" | "autobuild-conflict" | "autobuild-personal";
  preview?: string;
};
export type Writer = {
  candidate: string;
  reason?: string;
  /** Changes beyond the text diff, such as created skill files and links. */
  extra?: string;
};
/** How to run `idiom nightly` on this machine instead of in CI; never written. */
export type NightlyScheduleOffer = { cron: string; launchd: string };
export type WiringPlan = {
  detection: WiringDetection;
  schedule?: NightlyScheduleOffer;
  proposals: Proposal[];
  writes: Write[];
  snapshots: Map<string, string>;
  /** Integration-owned directory/link transactions surround the regular-file batch. */
  apply?: (writes: Write[], dependencies?: ApplyDependencies) => Promise<void>;
};
export type WiringReport = {
  mode: "applied" | "declined" | "preview" | "available";
  detection: WiringDetection;
  proposals: Proposal[];
  schedule?: NightlyScheduleOffer | undefined;
};
export type WiringSelection = {
  selected: WiringSurface[];
  nightly: boolean;
  /** The GitHub baseline job (default off). */
  advanceBaseline?: boolean | undefined;
};
export type SelectWiring = (request: {
  proposals: Proposal[];
  defaults: WiringSelection;
}) => Promise<WiringSelection>;
export type WiringDependencies = DetectionDependencies & {
  select?: SelectWiring;
  confirm?: Confirmation;
  interactive?: boolean;
  apply?: ApplyDependencies;
};
