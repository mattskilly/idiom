export type Budget = {
  signal: AbortSignal;
  remaining(): number;
  check(): void;
  close(): void;
};
export type HookContext = {
  root: string;
  tree: string;
  git: boolean;
  globs: string[];
  identity: string;
  directory: string;
  turnEnd: { enabled: boolean };
};
/** A read-only context with no project: `snapshot` and `initialChanges` only. */
export type BareHookContext = Omit<HookContext, "directory"> & {
  directory: undefined;
};
export type TurnEndRecord = {
  rounds: number;
  open: number;
  digest: string;
  settled: boolean;
};
export type UISnapshot = {
  digest: string;
  untracked: boolean;
  ignored: string[];
};
export type CheckMetadata = {
  startedAt: number;
  editId?: string | undefined;
  flow: string;
  scope?: unknown;
  /** Blocking findings at the turn-end threshold; undefined counts as 0. */
  open?: number | undefined;
};
export type HookState = {
  version: number;
  identity: string;
  editId?: string | undefined;
  pending: Array<{ path: string; at: number }>;
  overflow?: boolean;
  sessions: Record<
    string,
    { epoch: string; at: number; turnEnd?: TurnEndRecord | undefined }
  >;
  check?: CheckMetadata & { digest: string; completedAt: number; id: string };
};
export const DEFAULT_UI_GLOBS: string[];
/** The hook work budget: 140 ms unless the IDIOM_HOOK_BUDGET_MS test seam is set. */
export function hookBudgetMs(): number;
export function createBudget(ms?: number): Budget;
export function validGlob(pattern: unknown): boolean;
export function globRegex(pattern: string): RegExp;
export function matchesUI(path: string, globs?: string[]): boolean;
export function loopSwitchedOff(
  cwd: string,
  budget: Budget,
): Promise<{ root: string; digest: string } | undefined>;
export function resolveContext(
  cwd: string,
  budget: Budget,
): Promise<HookContext | undefined>;
export function normalizePath(
  context: HookContext | BareHookContext,
  path: unknown,
  budget: Budget,
): Promise<string | undefined>;
export function snapshot(
  context: HookContext | BareHookContext,
  budget: Budget,
  extra?: string[],
  scanIgnored?: boolean,
): Promise<UISnapshot>;
export function readState(
  context: HookContext,
  budget: Budget,
): Promise<HookState>;
/** Checks only; the hooks pass none of these. */
export type MutateOptions = {
  /** Retry a busy lock until the budget or signal ends. */
  waitForLock?: boolean;
  /** Write nothing when Git tracks the state file. */
  leaveTracked?: boolean;
  /** Told, in one line, what to commit when a tracked file was left alone. */
  onHint?: (line: string) => void;
};
export function mutateState(
  context: HookContext,
  budget: Budget,
  update: (state: HookState) => boolean,
  signal?: AbortSignal,
  options?: MutateOptions,
): Promise<boolean>;
export function recordEdit(
  context: HookContext,
  path: string,
  budget: Budget,
): Promise<boolean>;
export function stopDecision(
  state: HookState,
  digest: string,
  initialChanges: boolean,
  session: string,
): boolean;
export function claimStop(
  context: HookContext,
  current: UISnapshot,
  initialChanges: boolean,
  session: string,
  budget: Budget,
): Promise<boolean>;
export function initialChanges(
  context: HookContext | BareHookContext,
  current: UISnapshot,
  budget: Budget,
): Promise<boolean>;
export function publishCheck(
  context: HookContext,
  start: UISnapshot,
  end: UISnapshot,
  metadata: CheckMetadata,
  budget: Budget,
  signal?: AbortSignal,
  options?: MutateOptions,
): Promise<boolean>;
export function flowReminder(
  context: HookContext,
  budget: Budget,
): Promise<string>;
export function readInput(
  budget: Budget,
): Promise<Record<string, unknown> | undefined>;
export function hasProject(cwd: unknown, budget: Budget): Promise<boolean>;
export const BRIEF_BUDGET_MS: number;
export const HOOK_OUTPUT_MAX_BYTES: number;
export function validSession(session: unknown): session is string;
export function claimOnce(
  session: unknown,
  scope: string,
  key: string,
  options?: { maxFiles?: number },
): Promise<boolean>;
export function readFloor(budget: Budget): Promise<string>;
export function resolveCli(
  context: HookContext,
  budget: Budget,
): Promise<string | undefined>;
export function runBrief(
  cli: string | string[],
  context: HookContext,
  args: string[],
  budget: Budget,
): Promise<string>;
export function flowIds(
  context: HookContext,
  budget: Budget,
): Promise<{ ids: string[]; count: number }>;
export function hookOutput(
  reminder: string | undefined,
  extra: string | undefined,
): string | undefined;
export function writeTimeBrief(options: {
  context: HookContext | undefined;
  cwd: string;
  session: unknown;
  path: string | undefined;
  reminder: string | undefined;
  budget: Budget;
  /** The command (and leading arguments) to run `context` with; resolved when absent. */
  cli?: string[];
}): Promise<string | undefined>;
export function pluginActive(
  root: string,
  environment?: NodeJS.ProcessEnv,
  home?: string,
): Promise<boolean>;
export function runPostToolUse(options?: {
  cli?: string[];
  standDownForPlugin?: boolean;
}): Promise<void>;
export function turnEndDue(
  state: HookState,
  digest: string,
  initialChanges: boolean,
  session: string,
): boolean;
export function recordTurnEnd(
  context: HookContext,
  session: string,
  update: (previous: TurnEndRecord | undefined) => TurnEndRecord | undefined,
  budget: Budget,
): Promise<boolean>;
export function bareTree(
  cwd: string,
  budget: Budget,
): Promise<string | undefined>;
export function bareContext(tree: string): BareHookContext;
export const DEV_PORTS: number[];
export function probeDevServer(
  budgetMs?: number,
  ports?: number[],
): Promise<string | undefined>;
export function suppliedOrigin(
  env?: Record<string, string | undefined>,
): string | undefined;
export function waitForOrigin(
  origin: string,
  budgetMs?: number,
): Promise<boolean>;
