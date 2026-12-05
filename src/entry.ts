#!/usr/bin/env node
// Loads before anything else so an old Node gets a clear message, not a module or syntax error.
import { nodeVersionProblem } from "./node-version.js";

if (process.argv[2] === "hook") {
  // An agent hook runs on every edit: it loads only the hook library, never
  // the program, and on any problem (old Node included) prints nothing and
  // exits 0, which a hook host never treats as blocking.
  try {
    if (
      nodeVersionProblem(process.versions.node) === undefined &&
      process.argv[3] === "post-tool-use" &&
      process.argv.length === 4
    ) {
      const hooks = (await import(
        new URL("../plugins/claude/hooks/lib.mjs", import.meta.url).href
      )) as {
        runPostToolUse: (options: {
          cli: string[];
          standDownForPlugin: boolean;
        }) => Promise<void>;
      };
      await hooks.runPostToolUse({
        cli: [process.execPath, process.argv[1] ?? ""],
        standDownForPlugin: true,
      });
    }
  } catch {
    /* Silent: a hook fails open. */
  }
  process.exitCode = 0;
} else {
  const problem = nodeVersionProblem(process.versions.node);
  if (problem !== undefined) {
    // stderr only: stdout belongs to the MCP protocol under `idiom mcp`.
    // exitCode, not process.exit: stderr to a pipe is asynchronous and could drop the message.
    process.stderr.write(`${problem}\n`);
    process.exitCode = 2;
  } else {
    // A computed specifier keeps esbuild from bundling the program into the launcher.
    const main = (await import(new URL("./main.js", import.meta.url).href)) as {
      run: () => Promise<number>;
    };
    process.exitCode = await main.run();
  }
}
