import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  bareContext,
  bareTree,
  claimOnce,
  claimStop,
  createBudget,
  flowReminder,
  hookBudgetMs,
  initialChanges,
  loopSwitchedOff,
  probeDevServer,
  readInput,
  readState,
  resolveContext,
  snapshot,
  suppliedOrigin,
  turnEndDue,
  waitForOrigin,
} from "./lib.mjs";

const MAX_OUTPUT = 262144;
/** One JSON line on stdout, flushed before the hook exits. */
const emit = (value) =>
  new Promise((done) =>
    process.stdout.write(`${JSON.stringify(value)}\n`, done),
  );
const off = (value) => value !== undefined && value !== "" && value !== "0";

/** How the CLI is launched: IDIOM_BIN, else the plugin's own pinned MCP launch spec. */
async function launchSpec(args) {
  const bin = process.env.IDIOM_BIN;
  if (bin) {
    return /\.[cm]?js$/.test(bin)
      ? { command: process.execPath, args: [bin, ...args] }
      : { command: bin, args };
  }
  const root = process.env.CLAUDE_PLUGIN_ROOT;
  if (!root) return undefined;
  const manifest = JSON.parse(
    await readFile(join(root, ".claude-plugin/plugin.json"), "utf8"),
  );
  const server = manifest?.mcpServers?.idiom;
  if (
    typeof server?.command !== "string" ||
    !Array.isArray(server.args) ||
    server.args.at(-1) !== "mcp"
  )
    return undefined;
  return {
    command: server.command,
    args: [...server.args.slice(0, -1), ...args],
  };
}

/** Run `idiom turn-end`; resolves to its parsed JSON, or undefined on any failure. */
async function runTurnEnd(cwd, session, extraEnv) {
  const spec = await launchSpec(["turn-end", "--session", session, "--json"]);
  if (!spec) return undefined;
  const deadline = Number(process.env.IDIOM_TURN_END_HOOK_TIMEOUT_MS) || 112000;
  return new Promise((done) => {
    let output = "";
    let finished = false;
    let killer;
    let timedOut;
    const child = spawn(spec.command, spec.args, {
      cwd,
      env: { ...process.env, ...extraEnv },
      stdio: ["ignore", "pipe", "ignore"],
      shell: process.platform === "win32",
    });
    const finish = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(killer);
      done(value);
    };
    // Last resort before the provider's 120s: signal only this child's PID,
    // wait up to 2s for it to exit, then SIGKILL it before reporting.
    const timer = setTimeout(() => {
      timedOut = {
        timeout: true,
        line: `idiom: SKIPPED: timeout after ${Math.round(deadline / 1000)}s; UI changes not checked`,
      };
      child.kill("SIGTERM");
      killer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        finish(timedOut);
      }, 2000);
    }, deadline);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (output.length < MAX_OUTPUT) output += chunk;
    });
    child.on("error", () => finish(timedOut));
    child.on("close", (code) => {
      if (timedOut) return finish(timedOut);
      if (code !== 0) return finish(undefined);
      try {
        const result = JSON.parse(output);
        finish(
          result &&
            typeof result === "object" &&
            typeof result.line === "string"
            ? result
            : undefined,
        );
      } catch {
        finish(undefined);
      }
    });
  });
}

async function flowsConfigured(context) {
  try {
    return (await readdir(join(context.root, ".idiom/flows"))).some((name) =>
      name.endsWith(".json"),
    );
  } catch {
    return false;
  }
}

const budget = createBudget();
let pending;
try {
  const input = await readInput(budget);
  if (
    input &&
    (input.stop_hook_active === undefined ||
      typeof input.stop_hook_active === "boolean")
  ) {
    const session = input.session_id;
    const context = await resolveContext(input.cwd, budget);
    if (context?.globs.length && typeof session === "string") {
      const state = await readState(context, budget);
      const evidence = async (work) => {
        const current = await snapshot(
          context,
          work,
          state.pending.map((entry) => entry.path),
          state.overflow === true,
        );
        const initial =
          state.check || state.pending.length
            ? false
            : await initialChanges(context, current, work);
        return { current, initial };
      };
      // Reminder continuations stay silent; only the automated loop can repeat.
      const remind = async (work, known) => {
        if (input.stop_hook_active === true) return;
        // Acknowledgments survive every subsequent edit in the same epoch.
        if (state.sessions[session]?.epoch === (state.check?.id ?? "initial"))
          return;
        const { current, initial } = known ?? (await evidence(work));
        if (await claimStop(context, current, initial, session, work))
          await emit({
            decision: "block",
            reason: `UI changed since the last successful Idiom check. ${await flowReminder(context, work)} If checking is impractical, explain why. This reminder blocks once per session until a successful check starts a new epoch.`,
          });
      };
      // The loop switched off: ask the CLI once per session per config
      // content whether this change is what switched it off.
      const switchedOff =
        !off(process.env.IDIOM_NO_TURN_END) &&
        context.turnEnd.enabled === false &&
        (await flowsConfigured(context))
          ? await loopSwitchedOff(input.cwd, budget)
          : undefined;
      if (
        switchedOff &&
        (await claimOnce(session, "integrity", switchedOff.digest))
      )
        pending = {
          cwd: input.cwd,
          session,
          extraEnv: {},
          integrity: true,
          remind: (work) => remind(work),
        };
      else if (
        off(process.env.IDIOM_NO_TURN_END) ||
        context.turnEnd.enabled === false ||
        !(await flowsConfigured(context))
      )
        await remind(budget);
      else {
        const known = await evidence(budget);
        if (turnEndDue(state, known.current.digest, known.initial, session))
          pending = {
            cwd: input.cwd,
            session,
            remind: (work) => remind(work, known),
            extraEnv: {},
          };
      }
    } else if (
      !context &&
      typeof session === "string" &&
      session.length > 0 &&
      session.length <= 256 &&
      !off(process.env.IDIOM_NO_TURN_END) &&
      (await (async () => {
        // agent.hooks: false hides the project from resolveContext.
        const switchedOff = await loopSwitchedOff(input.cwd, budget);
        if (switchedOff === undefined) return true;
        if (await claimOnce(session, "integrity", switchedOff.digest))
          pending = { cwd: input.cwd, session, extraEnv: {}, integrity: true };
        return false;
      })())
    ) {
      const tree = await bareTree(input.cwd, budget);
      if (tree) {
        const bare = bareContext(tree);
        const changed = await initialChanges(
          bare,
          await snapshot(bare, budget),
          budget,
        );
        if (changed) {
          // A supplied origin is resolved after the pre-filter, never in it.
          const supplied = suppliedOrigin(process.env);
          if (supplied)
            pending = {
              cwd: input.cwd,
              session,
              extraEnv: {},
              origin: supplied,
            };
          else {
            const origin = await probeDevServer(
              Math.min(300, Math.max(1, budget.remaining())),
            );
            if (origin)
              pending = {
                cwd: input.cwd,
                session,
                extraEnv: { IDIOM_TURN_END_ORIGIN: origin },
              };
          }
        }
      }
    }
  }
} catch {
  /* An unavailable snapshot or persistence must never trap the agent. */
} finally {
  budget.close();
}

// A supplied IDIOM_TURN_END_ORIGIN gets its own bounded wait (a dev server
// may be compiling the page); unanswered, the common dev ports are probed.
if (pending?.origin) {
  try {
    const wait = Number(process.env.IDIOM_TURN_END_ORIGIN_WAIT_MS) || 2000;
    if (await waitForOrigin(pending.origin, wait))
      pending.extraEnv.IDIOM_TURN_END_ORIGIN = pending.origin;
    else {
      const origin = await probeDevServer(300);
      if (origin) pending.extraEnv.IDIOM_TURN_END_ORIGIN = origin;
      else pending = undefined;
    }
  } catch {
    pending = undefined;
  }
}

// Only a due check (after the supplied-origin wait above) outlives the 140ms
// pre-filter.
if (pending) {
  try {
    const result = await runTurnEnd(
      pending.cwd,
      pending.session,
      pending.extraEnv,
    );
    if (pending.integrity) {
      // The loop is off: never a block. A loop this change switched off is
      // stated in place of the reminder; otherwise today's reminder.
      if (
        Array.isArray(result?.loosened) &&
        result.loosened.length > 0 &&
        typeof result.line === "string" &&
        result.line
      )
        await emit({ systemMessage: result.line });
      else if (pending.remind) {
        const reminderBudget = createBudget(Math.max(2000, hookBudgetMs()));
        try {
          await pending.remind(reminderBudget);
        } finally {
          reminderBudget.close();
        }
      }
    } else if (result?.timeout) {
      await emit({ systemMessage: result.line });
    } else if (
      result?.block === true &&
      typeof result.reason === "string" &&
      result.reason.length > 0
    ) {
      await emit({ decision: "block", reason: result.reason });
    } else if (result?.status === "reminder" || !result) {
      if (pending.remind) {
        const reminderBudget = createBudget(Math.max(2000, hookBudgetMs()));
        try {
          await pending.remind(reminderBudget);
        } finally {
          reminderBudget.close();
        }
      }
    } else if (result.status !== "idle" && result.line) {
      await emit({ systemMessage: result.line });
    }
  } catch {
    /* Never a block from a failure. */
  }
  // The child may still be exiting after a timeout; this hook is done.
  process.exit(0);
}
