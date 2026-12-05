import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { RunFailure } from "../errors.js";
import {
  DEFAULT_STORAGE_STATE_MAX_AGE_HOURS,
  type Flow,
  isWebFlow,
  stateStorageState,
} from "../schemas/flow.js";

/** The one fix for a missing or stale Playwright storage state. */
export const STORAGE_STATE_FIX =
  "run your Playwright auth setup (npx playwright test --project setup)";

/**
 * The absolute storage-state path for each selected state that uses one,
 * plus staleness warnings. Only `stat`s each file: its contents are
 * Playwright's to read, never Idiom's to log, copy or upload. A missing file
 * is a configuration error, refused before any server starts.
 */
export async function resolveStorageStates(options: {
  projectDirectory: string;
  flow: Flow;
  stateIds: readonly string[];
  now: Date;
}): Promise<{ byState: Map<string, string>; warnings: string[] }> {
  const byState = new Map<string, string>();
  const warnings: string[] = [];
  const { flow } = options;
  if (!isWebFlow(flow)) return { byState, warnings };
  const maxAgeHours =
    (flow.target.kind === "web"
      ? flow.target.storageStateMaxAgeHours
      : undefined) ?? DEFAULT_STORAGE_STATE_MAX_AGE_HOURS;
  const checked = new Set<string>();
  for (const id of options.stateIds) {
    const declared = stateStorageState(flow, { id });
    if (declared === undefined) continue;
    const absolute = resolve(options.projectDirectory, declared);
    byState.set(id, absolute);
    if (checked.has(absolute)) continue;
    checked.add(absolute);
    const own = flow.states.find((state) => state.id === id)?.storageState;
    const checkedFile = await checkStorageStateFile({
      projectDirectory: options.projectDirectory,
      flowId: flow.id,
      field:
        own === undefined
          ? "target.storageState"
          : `states[${id}].storageState`,
      declared,
      maxAgeHours,
      now: options.now,
    });
    if (checkedFile.warning !== undefined) warnings.push(checkedFile.warning);
  }
  return { byState, warnings };
}

/**
 * One declared storage-state file: its absolute path, refused when missing,
 * with a staleness warning past `maxAgeHours`. Only `stat`s the file.
 */
export async function checkStorageStateFile(options: {
  projectDirectory: string;
  flowId: string;
  field: string;
  declared: string;
  maxAgeHours: number;
  now: Date;
}): Promise<{ absolute: string; warning?: string }> {
  const absolute = resolve(options.projectDirectory, options.declared);
  const shown = displayPath(options.projectDirectory, absolute);
  const modified = await stat(absolute).then(
    (info) => (info.isFile() ? info.mtime : undefined),
    () => undefined,
  );
  if (modified === undefined)
    throw new RunFailure({
      stage: "preflight",
      cause: "invalid-config",
      headline: `config invalid: flow ${options.flowId}: ${options.field}: ${shown} not found`,
      hint: STORAGE_STATE_FIX,
      paths: [shown],
    });
  const ageHours = (options.now.getTime() - modified.getTime()) / 3_600_000;
  if (ageHours > options.maxAgeHours)
    return {
      absolute,
      warning: `Warning: storage state ${shown} is ${Math.floor(ageHours)} hours old (target.storageStateMaxAgeHours: ${options.maxAgeHours}); sessions may have expired — ${STORAGE_STATE_FIX}`,
    };
  return { absolute };
}

function displayPath(projectDirectory: string, absolute: string): string {
  const shown = relative(projectDirectory, absolute);
  return shown === "" || shown.startsWith("..") || isAbsolute(shown)
    ? absolute
    : shown.replaceAll("\\", "/");
}

/** A capture that settled on the flow's login page: unjudged, never a finding. */
export class SignedOutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignedOutError";
  }
}

const routePath = (path: string) => path.replace(/\/+$/, "") || "/";

/**
 * A check that throws SignedOutError when the page sits on `loginUrl`
 * (query and hash ignored). Undefined when no login URL is set, or when the
 * state navigates to the login page on purpose.
 */
export function signedOutCheck(options: {
  loginUrl: string | undefined;
  navigationUrl: string;
  currentUrl: () => string;
}): (() => void) | undefined {
  if (options.loginUrl === undefined) return undefined;
  let login: URL;
  let navigation: URL;
  try {
    navigation = new URL(options.navigationUrl);
    login = new URL(options.loginUrl, navigation);
  } catch {
    return undefined;
  }
  const loginPath = routePath(login.pathname);
  const onLogin = (url: URL) =>
    url.origin === login.origin && routePath(url.pathname) === loginPath;
  if (onLogin(navigation)) return undefined;
  return () => {
    let current: URL;
    try {
      current = new URL(options.currentUrl());
    } catch {
      return;
    }
    if (onLogin(current))
      throw new SignedOutError(
        `signed out: landed on ${login.origin}${loginPath} (target.loginUrl); refresh the storage state — ${STORAGE_STATE_FIX}`,
      );
  };
}
