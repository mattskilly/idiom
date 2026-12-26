// Shared by the standalone Node hooks and the bundled CLI. Node built-ins only.
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_UI_GLOBS = [
  ...[
    "jsx",
    "tsx",
    "vue",
    "svelte",
    "astro",
    "css",
    "scss",
    "sass",
    "less",
    "html",
    "mdx",
    "hbs",
    "handlebars",
    "ejs",
    "liquid",
    "pug",
  ].map((ext) => `**/*.${ext}`),
  ...["js", "ts"].flatMap((ext) => [
    `**/components/**/*.${ext}`,
    `**/pages/**/*.${ext}`,
    `**/app/**/page.${ext}`,
    `**/app/**/layout.${ext}`,
  ]),
];
const EXCLUDED = new Set([
  "node_modules",
  ".git",
  ".idiom",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".output",
  "coverage",
  ".svelte-kit",
  ".astro",
  ".turbo",
  "vendor",
]);
const MAX_PATHS = 20000;
const MAX_PENDING = 64;
const STATE_VERSION = 1;
const compiledGlobs = new WeakMap();
const hash = (value) => createHash("sha256").update(value).digest("hex");
const slash = (value) => value.replaceAll("\\", "/");
const contained = (root, path) => {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

// Test seams, like IDIOM_TURN_END_HOOK_TIMEOUT_MS: a saturated host can spend
// the budget on process start and git alone. Unset, the shipped limits apply.
const budgetFrom = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
export const hookBudgetMs = () => budgetFrom("IDIOM_HOOK_BUDGET_MS", 140);

export function createBudget(ms = hookBudgetMs()) {
  const controller = new AbortController();
  const end = performance.now() + ms;
  const timer = setTimeout(() => controller.abort(), ms);
  timer.unref();
  return {
    signal: controller.signal,
    remaining: () => Math.max(0, end - performance.now()),
    check() {
      if (performance.now() >= end) controller.abort();
      controller.signal.throwIfAborted();
    },
    close: () => {
      clearTimeout(timer);
      controller.abort();
    },
  };
}

export function validGlob(pattern) {
  return (
    typeof pattern === "string" &&
    pattern.trim().length > 0 &&
    pattern.length <= 512 &&
    !isAbsolute(slash(pattern)) &&
    !/^[A-Za-z]:/.test(pattern) &&
    !slash(pattern).split("/").includes("..") &&
    !/[{}!]/.test(pattern) &&
    !/[@+?*]\(/.test(pattern)
  );
}

export function globRegex(pattern) {
  if (!validGlob(pattern)) throw new Error("unsupported UI glob");
  const source = slash(pattern).replace(/^\.\//, "");
  let expression = "^";
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === "*" && source[i + 1] === "*") {
      // Globstar is a whole path segment; **/ also matches zero directories.
      if (
        (i === 0 || source[i - 1] === "/") &&
        (source[i + 2] === "/" || i + 2 === source.length)
      ) {
        expression += source[i + 2] === "/" ? "(?:[^/]+/)*" : ".*";
        i += source[i + 2] === "/" ? 2 : 1;
      } else {
        expression += "[^/]*";
        i++;
      }
    } else if (char === "*") expression += "[^/]*";
    else if (char === "?") expression += "[^/]";
    else expression += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${expression}$`);
}

export function matchesUI(path, globs = DEFAULT_UI_GLOBS) {
  let patterns = compiledGlobs.get(globs);
  if (!patterns) {
    patterns = globs.map(globRegex);
    compiledGlobs.set(globs, patterns);
  }
  const normalized = slash(path).replace(/^\.\//, "");
  return (
    normalized.length > 0 &&
    !normalized
      .split("/")
      .some((part) => part === ".." || EXCLUDED.has(part)) &&
    patterns.some((pattern) => pattern.test(normalized))
  );
}

async function readSmall(path, budget, max = 262144) {
  budget.check();
  const stat = await fs.stat(path);
  if (!stat.isFile() || stat.size > max)
    throw new Error("hook metadata too large");
  return fs.readFile(path, { encoding: "utf8", signal: budget.signal });
}

async function exists(path) {
  try {
    await fs.lstat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}

/**
 * Whether an `.idiom/project.json` exists at or above `cwd`, up to the Git
 * root: separates "no Idiom project" from a project that opted out or is
 * misconfigured, which stay silent.
 */
export async function hasProject(cwd, budget) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) return true;
  let current = await fs.realpath(cwd);
  while (true) {
    budget.check();
    if (await exists(join(current, ".idiom/project.json"))) return true;
    if (await exists(join(current, ".git"))) return false;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

export async function resolveContext(cwd, budget) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) return undefined;
  let current = await fs.realpath(cwd);
  let root;
  let tree;
  while (true) {
    budget.check();
    if (!root && (await exists(join(current, ".idiom/project.json"))))
      root = current;
    if (await exists(join(current, ".git"))) {
      tree = current;
      break;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (!root) return undefined;
  // State/config symlinks must not escape into another worktree.
  for (const path of [
    join(root, ".idiom"),
    join(root, ".idiom/project.json"),
  ]) {
    if (!contained(root, await fs.realpath(path))) return undefined;
  }
  const project = JSON.parse(
    await readSmall(join(root, ".idiom/project.json"), budget),
  );
  if (
    !project ||
    typeof project !== "object" ||
    Array.isArray(project) ||
    project.version !== 1
  )
    return undefined;
  const agent = project.agent;
  if (
    agent !== undefined &&
    (!agent ||
      typeof agent !== "object" ||
      Array.isArray(agent) ||
      Object.keys(agent).some((key) => !["hooks", "uiGlobs"].includes(key)) ||
      (agent.hooks !== undefined && typeof agent.hooks !== "boolean") ||
      (agent.uiGlobs !== undefined &&
        (!Array.isArray(agent.uiGlobs) || !agent.uiGlobs.every(validGlob))))
  )
    return undefined;
  if (agent?.hooks === false) return undefined;
  const globs = agent?.uiGlobs ?? DEFAULT_UI_GLOBS;
  return {
    root,
    tree: tree ?? root,
    git: tree !== undefined,
    globs,
    identity: hash(JSON.stringify([root, tree ?? root, globs])),
    directory: join(root, ".idiom/agent-hooks"),
    // Read leniently: the CLI validates the block; only `false` turns it off.
    turnEnd: { enabled: project.checks?.turnEnd?.enabled !== false },
  };
}

/**
 * A project whose turn-end loop is switched off (`agent.hooks: false` or
 * `checks.turnEnd.enabled: false`): its root, and a digest of its config
 * bytes so the Stop hook asks the CLI once per session per config content
 * whether this change is what switched it off. Undefined otherwise.
 */
export async function loopSwitchedOff(cwd, budget) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) return undefined;
  let current = await fs.realpath(cwd);
  let root;
  while (true) {
    budget.check();
    if (await exists(join(current, ".idiom/project.json"))) {
      root = current;
      break;
    }
    if (await exists(join(current, ".git"))) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (!root) return undefined;
  for (const path of [join(root, ".idiom"), join(root, ".idiom/project.json")])
    if (!contained(root, await fs.realpath(path))) return undefined;
  const text = await readSmall(join(root, ".idiom/project.json"), budget);
  const project = JSON.parse(text);
  if (
    !project ||
    typeof project !== "object" ||
    Array.isArray(project) ||
    project.version !== 1
  )
    return undefined;
  if (
    project.agent?.hooks !== false &&
    project.checks?.turnEnd?.enabled !== false
  )
    return undefined;
  // No flow manifest: the CLI has nothing to say, so nothing is launched.
  try {
    budget.check();
    const flows = await fs.readdir(join(root, ".idiom/flows"));
    if (!flows.some((name) => name.endsWith(".json"))) return undefined;
  } catch {
    return undefined;
  }
  let rules = "";
  try {
    rules = await readSmall(join(root, ".idiom/rules.json"), budget);
  } catch {
    /* No rules file. */
  }
  return { root, digest: hash(`${text}\0${rules}`) };
}

/**
 * The Git tree above `cwd` when no Idiom project lies on the way: the
 * turn-end hook's no-project path. Any `.idiom/project.json` (valid,
 * invalid or with hooks off) returns undefined.
 */
export async function bareTree(cwd, budget) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) return undefined;
  let current = await fs.realpath(cwd);
  while (true) {
    budget.check();
    if (await exists(join(current, ".idiom/project.json"))) return undefined;
    if (await exists(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/** A read-only context for `snapshot`/`initialChanges` with no project. Never mutate state with it. */
export function bareContext(tree) {
  return {
    root: tree,
    tree,
    git: true,
    globs: DEFAULT_UI_GLOBS,
    identity: hash(JSON.stringify([tree, tree, DEFAULT_UI_GLOBS])),
    directory: undefined,
    turnEnd: { enabled: true },
  };
}

/**
 * The localhost ports tried when there is no project to name a readyUrl: the
 * template default (3000) and the defaults of the common dev servers (Vite,
 * Astro, generic 8080/8000, Angular).
 */
export const DEV_PORTS = [3000, 5173, 4321, 8080, 8000, 4200];

/** The first answering `http://localhost:<port>/` in list order, under one shared budget. */
export async function probeDevServer(budgetMs = 300, ports = DEV_PORTS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  const origins = ports.map((port) => `http://localhost:${port}`);
  const answered = origins.map(() => false);
  try {
    await Promise.all(
      origins.map(async (origin, index) => {
        try {
          const response = await fetch(`${origin}/`, {
            signal: controller.signal,
            redirect: "manual",
          });
          answered[index] = true;
          await response.body?.cancel().catch(() => {});
        } catch {
          /* Refused, aborted or unreachable: not answering. */
        }
      }),
    );
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  const index = answered.indexOf(true);
  return index === -1 ? undefined : origins[index];
}

/** A supplied `IDIOM_TURN_END_ORIGIN` when it is a bare `http(s)://host[:port]` origin. */
export function suppliedOrigin(env = process.env) {
  const value = env?.IDIOM_TURN_END_ORIGIN;
  return typeof value === "string" && /^https?:\/\/[^/\s]+$/.test(value)
    ? value
    : undefined;
}

/**
 * True once `GET <origin>/` receives any response. A refused connection is
 * retried every ~100ms and a slow response is awaited, all under one deadline.
 */
export async function waitForOrigin(origin, budgetMs = 2000) {
  const controller = new AbortController();
  const end = performance.now() + budgetMs;
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    while (!controller.signal.aborted) {
      try {
        const response = await fetch(`${origin}/`, {
          signal: controller.signal,
          redirect: "manual",
        });
        await response.body?.cancel().catch(() => {});
        return true;
      } catch {
        /* Refused or aborted: retry until the deadline. */
      }
      const wait = Math.min(100, end - performance.now());
      if (wait <= 0) break;
      await new Promise((done) => setTimeout(done, wait));
    }
    return false;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export async function normalizePath(context, path, budget) {
  budget.check();
  if (typeof path !== "string" || path.length > 4096) return undefined;
  const absolute = resolve(context.root, slash(path));
  // Resolve the nearest existing ancestor too, for deleted files and new paths.
  let ancestor = absolute;
  while (true) {
    budget.check();
    try {
      const canonical = resolve(
        await fs.realpath(ancestor),
        relative(ancestor, absolute),
      );
      if (!contained(context.root, canonical)) return undefined;
      // Preserve in-project symlink names; accept OS aliases such as /var
      // for /private/var when the provider supplies an absolute filename.
      return slash(
        relative(
          context.root,
          contained(context.root, absolute) ? absolute : canonical,
        ),
      );
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      if (dirname(ancestor) === ancestor) return undefined;
      ancestor = dirname(ancestor);
    }
  }
}

async function git(context, args, budget) {
  budget.check();
  return new Promise((accept, reject) => {
    execFile(
      "git",
      ["-C", context.root, ...args],
      {
        signal: budget.signal,
        timeout: Math.max(1, Math.floor(budget.remaining())),
        killSignal: "SIGKILL",
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout, stderr) =>
        error ? reject(Object.assign(error, { stderr })) : accept(stdout),
    );
  });
}

async function walk(context, budget) {
  const files = [];
  let visited = 0;
  async function visit(directory) {
    budget.check();
    for await (const entry of await fs.opendir(directory)) {
      budget.check();
      if (++visited > MAX_PATHS) throw new Error("hook tree too large");
      if (EXCLUDED.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else files.push(slash(relative(context.root, path)));
    }
  }
  await visit(context.root);
  return files;
}

export async function snapshot(
  context,
  budget,
  extra = [],
  scanIgnored = false,
) {
  budget.check();
  let candidates;
  const untracked = new Set();
  if (context.git) {
    const output = await git(
      context,
      [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "--stage",
        "-z",
        "--",
        ".",
      ],
      budget,
    );
    candidates = output
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        budget.check();
        const tracked = /^\d{6} [a-f0-9]+ [0-3]\t/.exec(line);
        const path = tracked ? line.slice(tracked[0].length) : line;
        if (!tracked) untracked.add(path);
        return path;
      });
  } else candidates = await walk(context, budget);
  const enumerated = new Set(candidates);
  if (context.git && scanIgnored)
    candidates.push(...(await walk(context, budget)));
  candidates = [...new Set([...candidates, ...extra])]
    .filter((path) => {
      budget.check();
      return matchesUI(path, context.globs);
    })
    .sort();
  if (candidates.length > MAX_PATHS) throw new Error("hook tree too large");
  const entries = new Array(candidates.length);
  let next = 0;
  async function worker() {
    while (next < candidates.length) {
      budget.check();
      const index = next++;
      const path = candidates[index];
      const normalized = await normalizePath(context, path, budget);
      if (normalized === undefined) continue;
      const absolute = join(context.root, normalized);
      let stat;
      try {
        stat = await fs.lstat(absolute);
      } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
        throw error;
      }
      if (!stat.isFile() && !stat.isSymbolicLink()) continue;
      const digest = createHash("sha256");
      if (stat.isSymbolicLink()) digest.update(await fs.readlink(absolute));
      if (stat.size <= 65536) {
        digest.update(await fs.readFile(absolute, { signal: budget.signal }));
      } else {
        // Stream large files instead of blocking the event loop or holding sources.
        for await (const chunk of createReadStream(absolute, {
          signal: budget.signal,
        })) {
          budget.check();
          digest.update(chunk);
        }
      }
      entries[index] = [
        normalized,
        stat.isSymbolicLink() ? "symlink" : "file",
        digest.digest("hex"),
      ];
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(8, candidates.length) }, worker),
  );
  budget.check();
  return {
    digest: hash(JSON.stringify(entries.filter(Boolean))),
    untracked: candidates.some(
      (path, index) => entries[index] && untracked.has(path),
    ),
    ignored: context.git
      ? candidates.filter(
          (path, index) => entries[index] && !enumerated.has(path),
        )
      : [],
  };
}

const freshState = (context) => ({
  version: STATE_VERSION,
  identity: context.identity,
  pending: [],
  sessions: {},
});
export async function readState(context, budget) {
  try {
    if (!contained(context.root, await fs.realpath(context.directory)))
      return freshState(context);
    const state = JSON.parse(
      await readSmall(join(context.directory, "state.json"), budget, 65536),
    );
    if (
      state.version !== STATE_VERSION ||
      state.identity !== context.identity ||
      !Array.isArray(state.pending) ||
      state.pending.length > MAX_PENDING ||
      !state.pending.every(
        (entry) =>
          typeof entry.path === "string" && typeof entry.at === "number",
      ) ||
      !state.sessions ||
      typeof state.sessions !== "object" ||
      Array.isArray(state.sessions) ||
      Object.keys(state.sessions).length > 64 ||
      (state.check !== undefined &&
        (typeof state.check.digest !== "string" ||
          typeof state.check.startedAt !== "number" ||
          typeof state.check.completedAt !== "number" ||
          typeof state.check.id !== "string"))
    )
      return freshState(context);
    return state;
  } catch {
    return freshState(context);
  }
}

// Well above the hook's 140ms work budget. A check's recording budget is longer,
// but the lock is still held only for mutateState's own file work (snapshots
// happen before it, and waiters sleep outside it), so 5s stays right.
const STALE_LOCK_MS = 5000;
const sameFile = (left, right) =>
  left.dev === right.dev && left.ino === right.ino;

// The holder can release the lock (or another writer clear it as stale) between
// our failed open and any later call on the lock path. Gone means "released;
// retry": undefined sends a waiter back to its retry loop. Other errors throw.
const unlessGone = (error) => {
  if (error?.code !== "ENOENT") throw error;
  return undefined;
};

async function acquireLock(path, budget, signal) {
  try {
    return await fs.open(path, "wx");
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const stale = await fs.lstat(path).catch(unlessGone);
  if (!stale?.isFile() || Date.now() - stale.mtimeMs < STALE_LOCK_MS)
    return undefined;
  budget.check();
  signal?.throwIfAborted();
  const current = await fs.lstat(path).catch(unlessGone);
  if (
    !current ||
    !sameFile(stale, current) ||
    stale.mtimeMs !== current.mtimeMs
  )
    return undefined;
  try {
    await fs.unlink(path);
  } catch (error) {
    return unlessGone(error);
  }
  budget.check();
  signal?.throwIfAborted();
  // Retry only once. Another writer winning the retry is contention: report busy
  // (undefined) so a waiter retries from the top. Other errors throw.
  try {
    return await fs.open(path, "wx");
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    return undefined;
  }
}

const pause = (ms, signals) =>
  new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      for (const each of signals) each?.removeEventListener("abort", done);
      resolve();
    }
    for (const each of signals) each?.addEventListener("abort", done);
  });

// A .idiom/ path Git tracks: a check must leave it as it is. Any Git failure
// reads as untracked.
async function trackedPath(context, path, budget) {
  if (!context.git) return false;
  return git(context, ["ls-files", "--error-unmatch", "--", path], budget).then(
    () => true,
    () => false,
  );
}

const IGNORE_FILE = ".idiom/.gitignore";
const STATE_FILE = ".idiom/agent-hooks/state.json";

// Exclusive mutation. Snapshot work always happens before this lock. Hooks never
// wait for it; a completed check opts in with `waitForLock`, retrying a busy lock
// until its budget or signal ends.
export async function mutateState(
  context,
  budget,
  update,
  signal,
  options = {},
) {
  let lock;
  let temporary;
  const lockPath = join(context.directory, "lock");
  try {
    budget.check();
    signal?.throwIfAborted();
    await fs.mkdir(context.directory, { recursive: true });
    if (!contained(context.root, await fs.realpath(context.directory)))
      return false;
    if (
      options.leaveTracked === true &&
      (await trackedPath(context, STATE_FILE, budget))
    ) {
      options.onHint?.(
        `${STATE_FILE} is tracked, so this check was not recorded in it; run git rm --cached ${STATE_FILE} and commit`,
      );
      return false;
    }
    lock = await acquireLock(lockPath, budget, signal);
    while (!lock && options.waitForLock === true && budget.remaining() > 0) {
      await pause(Math.min(25, budget.remaining()), [budget.signal, signal]);
      budget.check();
      signal?.throwIfAborted();
      lock = await acquireLock(lockPath, budget, signal);
    }
    if (!lock) return false;
    const ignorePath = join(context.root, IGNORE_FILE);
    if (
      (await exists(ignorePath)) &&
      !contained(context.root, await fs.realpath(ignorePath))
    )
      return false;
    let ignore = "";
    try {
      ignore = await readSmall(ignorePath, budget);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!ignore.split(/\r?\n/).includes("/agent-hooks/")) {
      if (await trackedPath(context, IGNORE_FILE, budget)) {
        const ignored = await git(
          context,
          ["check-ignore", "-q", "--", STATE_FILE],
          budget,
        ).then(
          () => true,
          () => false,
        );
        if (!ignored)
          options.onHint?.(
            `${IGNORE_FILE} is tracked and does not ignore /agent-hooks/; add that line and commit it`,
          );
      } else
        await fs.appendFile(
          ignorePath,
          `${ignore && !ignore.endsWith("\n") ? "\n" : ""}/agent-hooks/\n`,
        );
    }
    const state = await readState(context, budget);
    if (!update(state)) return false;
    state.sessions = Object.fromEntries(
      Object.entries(state.sessions)
        .reverse()
        .filter(
          ([, session]) =>
            session &&
            typeof session.at === "number" &&
            session.at > Date.now() - 7 * 86400000,
        )
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, 64),
    );
    budget.check();
    signal?.throwIfAborted();
    const serialized = `${JSON.stringify(state)}\n`;
    if (Buffer.byteLength(serialized) > 65536) return false;
    temporary = join(context.directory, `${randomUUID()}.tmp`);
    await fs.writeFile(temporary, serialized, {
      signal: budget.signal,
    });
    if (!sameFile(await lock.stat(), await fs.lstat(lockPath))) return false;
    budget.check();
    signal?.throwIfAborted();
    await fs.rename(temporary, join(context.directory, "state.json"));
    return true;
  } catch {
    return false;
  } finally {
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
    if (lock) {
      try {
        // A resumed old owner must not remove a successor's replacement lock.
        if (sameFile(await lock.stat(), await fs.lstat(lockPath)))
          await fs.unlink(lockPath);
      } catch {
        /* Lock already gone or unavailable; close our own handle. */
      }
      await lock.close().catch(() => {});
    }
  }
}

export async function recordEdit(context, path, budget) {
  const at = Date.now();
  return mutateState(context, budget, (state) => {
    state.editId = randomUUID();
    const pending = state.pending.filter((entry) => entry.path !== path);
    // Overflow switches future snapshots to a bounded filesystem walk.
    if (pending.length >= MAX_PENDING || path.length > 512)
      state.overflow = true;
    state.pending =
      path.length > 512
        ? pending
        : [...pending, { path, at }].slice(-MAX_PENDING);
    return true;
  });
}

export function stopDecision(state, digest, initialChanges, session) {
  const epoch = state.check?.id ?? "initial";
  const unchecked = state.check
    ? state.check.digest !== digest
    : initialChanges || state.pending.length > 0 || state.overflow === true;
  return unchecked && state.sessions[session]?.epoch !== epoch;
}

/**
 * Whether the Stop hook owes a turn-end check: never for a tree that already
 * got a settled non-blocking outcome; otherwise when the tree is unchecked
 * by the reminder's rule, or a finding is still open (an acknowledgement
 * changes no UI file).
 */
export function turnEndDue(state, digest, initialChanges, session) {
  const turnEnd = Object.hasOwn(state.sessions, session)
    ? state.sessions[session]?.turnEnd
    : undefined;
  if (turnEnd?.settled === true && turnEnd.digest === digest) return false;
  const unchecked = state.check
    ? state.check.digest !== digest
    : initialChanges || state.pending.length > 0 || state.overflow === true;
  return (
    unchecked ||
    (typeof state.check?.open === "number" && state.check.open > 0) ||
    (typeof turnEnd?.open === "number" && turnEnd.open > 0)
  );
}

/** Replace a session's turn-end record; `update` returning undefined removes it. */
export async function recordTurnEnd(context, session, update, budget) {
  if (
    typeof session !== "string" ||
    session.length === 0 ||
    session.length > 256
  )
    return false;
  return mutateState(context, budget, (state) => {
    const previous = Object.hasOwn(state.sessions, session)
      ? state.sessions[session]
      : undefined;
    const turnEnd = update(previous?.turnEnd);
    const entry = {
      epoch: previous?.epoch ?? state.check?.id ?? "initial",
      at: Date.now(),
      ...(turnEnd === undefined ? {} : { turnEnd }),
    };
    Object.defineProperty(state.sessions, session, {
      value: entry,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    return true;
  });
}

export async function claimStop(
  context,
  current,
  initialChanges,
  session,
  budget,
) {
  if (
    typeof session !== "string" ||
    session.length === 0 ||
    session.length > 256
  )
    return false;
  return mutateState(context, budget, (state) => {
    if (!stopDecision(state, current.digest, initialChanges, session))
      return false;
    Object.defineProperty(state.sessions, session, {
      value: {
        epoch: state.check?.id ?? "initial",
        at: Date.now(),
        ...(state.sessions[session]?.turnEnd === undefined
          ? {}
          : { turnEnd: state.sessions[session].turnEnd }),
      },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    return true;
  });
}

export async function initialChanges(context, current, budget) {
  if (!context.git) return false;
  if (current.untracked) return true;
  try {
    const output = await git(
      context,
      [
        "diff",
        "HEAD",
        "--relative",
        "--no-renames",
        "--name-only",
        "-z",
        "--",
        ".",
      ],
      budget,
    );
    for (const path of output.split("\0")) {
      budget.check();
      if (
        matchesUI(path, context.globs) &&
        (await normalizePath(context, path, budget)) !== undefined
      )
        return true;
    }
    return false;
  } catch (error) {
    budget.check();
    // Unborn HEAD: tracked files have not been checked either. Other errors fail open.
    if (String(error.stderr).includes("HEAD")) return true;
    throw error;
  }
}

export async function publishCheck(
  context,
  start,
  end,
  metadata,
  budget,
  signal,
  options = {},
) {
  if (start.digest !== end.digest) return false;
  return mutateState(
    context,
    budget,
    (state) => {
      if (
        signal?.aborted ||
        state.check?.startedAt > metadata.startedAt ||
        state.editId !== metadata.editId
      )
        return false;
      state.check = {
        ...metadata,
        digest: end.digest,
        completedAt: Date.now(),
        id: randomUUID(),
      };
      // Ordinary paths need no inventory: Git will enumerate them next time.
      // Retain only ignored UI paths that otherwise disappear from later digests.
      const observed = new Map(
        state.pending.map((entry) => [entry.path, entry.at]),
      );
      state.pending = end.ignored
        .filter((path) => path.length <= 512)
        .slice(-MAX_PENDING)
        .map((path) => ({
          path,
          at: observed.get(path) ?? metadata.startedAt,
        }));
      state.overflow =
        end.ignored.length > MAX_PENDING ||
        end.ignored.some((path) => path.length > 512);
      // A passing check starts a new epoch. A complete check that still has
      // blocking findings keeps each session's turn-end rounds, so failing
      // checks can never reset the round budget.
      state.sessions =
        typeof metadata.open === "number" && metadata.open > 0
          ? Object.fromEntries(
              Object.entries(state.sessions)
                .filter(
                  ([, entry]) =>
                    entry?.turnEnd !== undefined &&
                    typeof entry.turnEnd === "object",
                )
                .map(([id, entry]) => [
                  id,
                  { epoch: entry.epoch, at: entry.at, turnEnd: entry.turnEnd },
                ]),
            )
          : {};
      return true;
    },
    signal,
    options,
  );
}

export async function flowReminder(context, budget) {
  let files;
  try {
    files = (await fs.readdir(join(context.root, ".idiom/flows")))
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    files = [];
  }
  if (!files.length)
    return "Use idiom_flows or idiom init to configure a flow, then run idiom_check.";
  const flows = [];
  for (const file of files.slice(0, 8)) {
    const path = join(context.root, ".idiom/flows", file);
    if (!contained(context.root, await fs.realpath(path)))
      throw new Error("outside flow");
    const flow = JSON.parse(await readSmall(path, budget));
    if (typeof flow.id !== "string" || !flow.id.trim())
      throw new Error("invalid flow");
    flows.push(`${flow.id.replace(/[\r\n\t]/g, " ").slice(0, 80)}`);
  }
  return `Run idiom check --changed (or idiom_check with changed: true) for configured flows: ${flows.join(", ")}${files.length > flows.length ? ", and remaining configured flows" : ""}.`;
}

export async function readInput(budget) {
  let source = "";
  process.stdin.setEncoding("utf8");
  const abort = () => process.stdin.destroy();
  budget.signal.addEventListener("abort", abort, { once: true });
  try {
    for await (const chunk of process.stdin) {
      budget.check();
      source += chunk;
      if (source.length > 262144) throw new Error("hook input too large");
    }
    budget.check();
    const input = JSON.parse(source);
    return input && typeof input === "object" && !Array.isArray(input)
      ? input
      : undefined;
  } finally {
    budget.signal.removeEventListener("abort", abort);
  }
}

// Write-time delivery: once per session per flow, the project's own brief (or
// the bundled floor) rides along with the first UI edit's reminder.
export const BRIEF_BUDGET_MS = 2500;
export const HOOK_OUTPUT_MAX_BYTES = 8192;
const BRIEF_MIN_BYTES = 6000;
const BRIEF_MAX_BYTES = 12000;
const MAX_FILE_CLAIMS = 8;
const FLOW_ID = /^[A-Za-z0-9._-]{1,80}$/;

export function validSession(session) {
  return (
    typeof session === "string" && session.length > 0 && session.length <= 256
  );
}

const userKey = () => {
  const uid = process.getuid?.();
  return uid === undefined ? hash(userInfo().username).slice(0, 16) : `${uid}`;
};

async function privateDirectory(path) {
  try {
    await fs.mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const stat = await fs.lstat(path);
  const uid = process.getuid?.();
  if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid))
    throw new Error("hook marker directory is not private");
}

/**
 * Atomically claim `key` for this session and scope. True once; false for
 * every later or concurrent claim. Markers live in a per-user temp directory,
 * so nothing is written into the user's tree.
 */
export async function claimOnce(session, scope, key, options = {}) {
  if (!validSession(session)) return false;
  const base = join(tmpdir(), `idiom-agent-hooks-${userKey()}`);
  await privateDirectory(base);
  const directory = join(base, hash(`${session}\0${scope}`));
  await privateDirectory(directory);
  const name = `${key.startsWith("file:") ? "f" : "k"}-${hash(key)}`;
  if (key.startsWith("file:") && options.maxFiles !== undefined) {
    const files = (await fs.readdir(directory)).filter((entry) =>
      entry.startsWith("f-"),
    );
    if (files.length >= options.maxFiles) return false;
  }
  try {
    await (await fs.open(join(directory, name), "wx")).close();
    return true;
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
}

export async function readFloor(budget) {
  return readSmall(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../skills/idiom/references/floor.md",
    ),
    budget,
    16384,
  );
}

async function executable(path) {
  try {
    const stat = await fs.stat(path);
    if (!stat.isFile()) return false;
    if (process.platform !== "win32") await fs.access(path, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The project's own CLI, then one on PATH. Never npx: no network, no wait. */
export async function resolveCli(context, budget) {
  const name = process.platform === "win32" ? "idiom.cmd" : "idiom";
  const candidates = [
    join(context.root, "node_modules/.bin", name),
    join(context.tree, "node_modules/.bin", name),
    ...(process.env.PATH ?? "")
      .split(delimiter)
      .filter((entry) => entry && isAbsolute(entry))
      .map((entry) => join(entry, name)),
  ];
  for (const candidate of candidates) {
    budget.check();
    if (await executable(candidate)) return candidate;
  }
  return undefined;
}

/** Run `idiom context …` under the budget; kills only the child it started. */
export function runBrief(cli, context, args, budget) {
  budget.check();
  // A string is a resolved bin (a shim on Windows); an array is a command
  // and its leading arguments, such as the CLI that is running this hook.
  const shim = typeof cli === "string";
  const windows = shim && process.platform === "win32";
  if (windows && !args.every((arg) => /^[\w./@=-]+$/.test(arg)))
    return Promise.reject(new Error("unsafe argument for the Windows shim"));
  const [command, ...leading] = shim ? [cli] : cli;
  return new Promise((accept, reject) => {
    const child = spawn(command, [...leading, "context", ...args], {
      cwd: context.root,
      shell: windows,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    let stdout = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      budget.signal.removeEventListener("abort", abort);
      if (error) {
        child.kill("SIGKILL");
        child.stdout?.destroy();
        reject(error);
      } else accept(value);
    };
    const abort = () => finish(new Error("brief deadline"));
    const timer = setTimeout(abort, Math.max(1, budget.remaining()));
    budget.signal.addEventListener("abort", abort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 65536) finish(new Error("brief too large"));
    });
    child.on("error", (error) => finish(error));
    child.on("close", (code) =>
      code === 0 && stdout.trim()
        ? finish(undefined, stdout)
        : finish(new Error(`idiom context exited ${code}`)),
    );
  });
}

/** Up to 32 configured flow ids that are safe to pass as arguments. */
export async function flowIds(context, budget) {
  let files;
  try {
    files = (await fs.readdir(join(context.root, ".idiom/flows")))
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    files = [];
  }
  const ids = [];
  for (const file of files.slice(0, 32)) {
    budget.check();
    const path = join(context.root, ".idiom/flows", file);
    if (!contained(context.root, await fs.realpath(path))) continue;
    try {
      const flow = JSON.parse(await readSmall(path, budget));
      if (typeof flow?.id === "string" && FLOW_ID.test(flow.id))
        ids.push(flow.id);
    } catch {
      /* An unreadable manifest is counted but never passed as an argument. */
    }
  }
  return { ids, count: files.length };
}

const envelope = (text) =>
  `${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: text,
    },
  })}\n`;

const compose = (reminder, extra) =>
  [reminder, extra].filter((part) => part !== undefined).join("\n\n");
const fitsOutput = (text) =>
  Buffer.byteLength(envelope(text), "utf8") <= HOOK_OUTPUT_MAX_BYTES;

/**
 * The stdout the hook prints, at most 8 KB: the reminder plus the brief, or
 * the reminder alone when that would not fit; undefined when there is nothing.
 */
export function hookOutput(reminder, extra) {
  for (const candidate of [extra, undefined]) {
    if (reminder === undefined && candidate === undefined) return undefined;
    const text = compose(reminder, candidate);
    if (fitsOutput(text)) return envelope(text);
  }
  return undefined;
}

/**
 * The write-time brief to append for this edit, or undefined. Never throws
 * past the caller's try; every failure degrades to the floor (once per
 * session) or to nothing.
 */
export async function writeTimeBrief({
  context,
  cwd,
  session,
  path,
  reminder,
  budget,
  cli: running,
}) {
  if (process.env.IDIOM_HOOK_BRIEF === "off" || !validSession(session))
    return undefined;
  const fits = (text) => fitsOutput(compose(reminder, text));
  // Read the floor before anything can spend the budget: when the CLI runs
  // out of time, the floor is still in hand to send.
  let floorText;
  try {
    floorText = await readFloor(budget);
  } catch {
    floorText = undefined;
  }
  const floor = async (scope) => {
    if (floorText === undefined || !fits(floorText)) return undefined;
    if (!(await claimOnce(session, scope, "floor"))) return undefined;
    return floorText;
  };
  if (!context) return floor(cwd);
  const scope = context.root;
  const { ids, count } = await flowIds(context, budget);
  // Leave 7% for JSON escaping of the brief's newlines and quotes.
  const room =
    HOOK_OUTPUT_MAX_BYTES -
    Buffer.byteLength(envelope(compose(reminder, "")), "utf8");
  const maxBytes = Math.min(
    BRIEF_MAX_BYTES,
    Math.max(BRIEF_MIN_BYTES, Math.floor(room * 0.93)),
  );
  let args;
  let flow;
  if (count <= 1) {
    flow = count === 1 && ids.length === 1 ? ids[0] : "project";
    if (!(await claimOnce(session, scope, `flow:${flow}`))) return undefined;
    args = [...(flow === "project" ? [] : [flow]), `--max-bytes=${maxBytes}`];
  } else {
    if (
      !(await claimOnce(session, scope, `file:${path}`, {
        maxFiles: MAX_FILE_CLAIMS,
      }))
    )
      return undefined;
    args = [`--file=${path}`, `--max-bytes=${maxBytes}`];
  }
  let brief;
  try {
    const cli = running ?? (await resolveCli(context, budget));
    if (cli) brief = await runBrief(cli, context, args, budget);
  } catch {
    brief = undefined;
  }
  if (brief !== undefined && !brief.startsWith("# Design brief"))
    brief = undefined;
  if (brief !== undefined && flow === undefined) {
    flow = /^Scope: flow (.+)$/m.exec(brief)?.[1] ?? "project";
    if (!(await claimOnce(session, scope, `flow:${flow}`))) return undefined;
  }
  if (brief !== undefined && fits(brief.trimEnd())) {
    // The brief already ends with the floor; never send it a second time.
    await claimOnce(session, scope, "floor");
    return brief.trimEnd();
  }
  return floor(scope);
}

const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function readJsonQuietly(path) {
  try {
    const stat = await fs.lstat(path);
    if (!stat.isFile() || stat.size > 1048576) return undefined;
    return JSON.parse(await fs.readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

async function samePath(left, right) {
  const real = async (path) => {
    try {
      return await fs.realpath(path);
    } catch {
      return resolve(path);
    }
  };
  return (await real(left)) === (await real(right));
}

/**
 * Whether Claude Code has the Idiom plugin installed and enabled for `root`:
 * the project hook stands down so an older plugin (with no per-edit claim)
 * and the project hook never both deliver. Unknown shapes read as false.
 * Mirrors `installedPlugin`/`pluginEnabled` in src/doctor/surfaces.ts.
 */
export async function pluginActive(
  root,
  environment = process.env,
  home = homedir(),
) {
  try {
    if (typeof root !== "string" || !isAbsolute(root)) return false;
    const config =
      environment.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
    const installed = await readJsonQuietly(
      join(config, "plugins", "installed_plugins.json"),
    );
    if (!isObject(installed) || !isObject(installed.plugins)) return false;
    let key;
    for (const [name, installs] of Object.entries(installed.plugins)) {
      if (name.split("@")[0] !== "idiom" || !Array.isArray(installs)) continue;
      for (const install of installs) {
        if (!isObject(install) || typeof install.scope !== "string") continue;
        if (
          install.scope === "user" ||
          (typeof install.projectPath === "string" &&
            (await samePath(install.projectPath, root)))
        ) {
          key = name;
          break;
        }
      }
      if (key !== undefined) break;
    }
    if (key === undefined) return false;
    let enabled = true;
    for (const path of [
      join(config, "settings.json"),
      join(root, ".claude", "settings.json"),
      join(root, ".claude", "settings.local.json"),
    ]) {
      const settings = await readJsonQuietly(path);
      const value = isObject(settings?.enabledPlugins)
        ? settings.enabledPlugins[key]
        : undefined;
      if (typeof value === "boolean") enabled = value;
    }
    return enabled;
  } catch {
    return false;
  }
}

const validToolUse = (id) =>
  typeof id === "string" && id.length > 0 && id.length <= 256;

/**
 * The PostToolUse hook: on a UI edit, a one-line reminder plus (once per
 * session) the project's brief or the bundled floor, written to stdout as
 * the hook envelope. Shared by the plugin script and `idiom hook
 * post-tool-use`; each edit is claimed once, so when both run for the same
 * edit only one prints. Never throws.
 *
 * @param {{ cli?: string[], standDownForPlugin?: boolean }} [options]
 */
export async function runPostToolUse(options = {}) {
  let input;
  let context;
  let path;
  let reminder;
  let floorOnly = false;
  // True once this hook owns the edit (or no claim is possible).
  const claimEdit = async (scope) => {
    if (
      options.standDownForPlugin === true &&
      !process.env.CLAUDE_PLUGIN_ROOT &&
      (await pluginActive(scope))
    )
      return false;
    if (!validSession(input.session_id) || !validToolUse(input.tool_use_id))
      return true;
    try {
      return await claimOnce(
        input.session_id,
        scope,
        `edit:${input.tool_use_id}`,
      );
    } catch {
      return true;
    }
  };
  const budget = createBudget();
  try {
    input = await readInput(budget);
    if (input && ["Edit", "Write", "MultiEdit"].includes(input.tool_name)) {
      const file = input.tool_input?.file_path;
      const absolute =
        typeof file === "string"
          ? resolve(input.cwd, file.replaceAll("\\", "/"))
          : undefined;
      context = await resolveContext(input.cwd, budget);
      if (context) {
        path = await normalizePath(context, absolute, budget);
        if (
          path &&
          matchesUI(path, context.globs) &&
          (await claimEdit(context.root))
        ) {
          await recordEdit(context, path, budget);
          reminder = `UI changed: ${path.replace(/[\r\n\t]/g, " ").slice(0, 240)}. ${await flowReminder(context, budget)}`;
          budget.check();
        }
      } else if (absolute && !(await hasProject(input.cwd, budget))) {
        // No Idiom project at all: the bundled floor alone, no reminder.
        const local = relative(input.cwd, absolute);
        floorOnly =
          !local.startsWith(`..${sep}`) &&
          local !== ".." &&
          matchesUI(local, DEFAULT_UI_GLOBS) &&
          (await claimEdit(input.cwd));
      }
    }
  } catch {
    /* Hooks fail open, including malformed input and deadline expiry. */
    reminder = undefined;
    floorOnly = false;
  } finally {
    budget.close();
  }

  if (reminder === undefined && !floorOnly) return;
  // A separate, longer budget: the reminder never waits on the brief, and a
  // brief failure never loses the reminder.
  let extra;
  const brief = createBudget(
    budgetFrom("IDIOM_HOOK_BRIEF_BUDGET_MS", BRIEF_BUDGET_MS),
  );
  try {
    extra = await writeTimeBrief({
      context: floorOnly ? undefined : context,
      cwd: input.cwd,
      session: input.session_id,
      path,
      reminder,
      budget: brief,
      ...(options.cli ? { cli: options.cli } : {}),
    });
  } catch {
    extra = undefined;
  } finally {
    brief.close();
  }
  const output = hookOutput(reminder, extra);
  if (output !== undefined) process.stdout.write(output);
}
