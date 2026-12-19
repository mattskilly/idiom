import childProcess, { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Server } from "node:net";
import { join, relative } from "node:path";
import { afterAll, expect } from "vitest";

const directory = process.env.IDIOM_TEST_PROFILE_DIR;
if (directory) {
  const file = relative(process.cwd(), expect.getState().testPath ?? "unknown");
  const counts = { file, browser: 0, cli: 0, process: 0, server: 0 };
  const count = (file: string, args: readonly string[] = []) => {
    if (/chrome|chromium|headless[-_]shell|electron/i.test(file))
      counts.browser++;
    else if (args.some((arg) => /(?:^|\/)build\/(?:cli|main)\.js$/.test(arg)))
      counts.cli++;
    else counts.process++;
  };
  // Node exposes this shared entry point at runtime but omits it from its
  // public types. All asynchronous child-process APIs pass through it.
  const prototype = ChildProcess.prototype as ChildProcess & {
    spawn(options: { file: string; args: string[] }): ChildProcess;
  };
  const spawn = prototype.spawn;
  prototype.spawn = function (options) {
    count(options.file, options.args);
    return spawn.call(this, options);
  };
  const spawnSync = childProcess.spawnSync;
  const execSync = childProcess.execSync;
  const execFileSync = childProcess.execFileSync;
  childProcess.spawnSync = ((...args: Parameters<typeof spawnSync>) => {
    count(args[0], Array.isArray(args[1]) ? args[1] : []);
    return Reflect.apply(spawnSync, childProcess, args);
  }) as typeof spawnSync;
  childProcess.execSync = ((...args: Parameters<typeof execSync>) => {
    count(args[0]);
    return Reflect.apply(execSync, childProcess, args);
  }) as typeof execSync;
  childProcess.execFileSync = ((...args: Parameters<typeof execFileSync>) => {
    count(args[0], Array.isArray(args[1]) ? args[1] : []);
    return Reflect.apply(execFileSync, childProcess, args);
  }) as typeof execFileSync;
  syncBuiltinESMExports();
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (
    this: Server,
    ...args: Parameters<typeof listen>
  ) {
    counts.server++;
    return Reflect.apply(listen, this, args);
  } as typeof listen;
  afterAll(() => {
    mkdirSync(directory, { recursive: true });
    const key = createHash("sha1").update(file).digest("hex");
    writeFileSync(join(directory, `${key}.json`), JSON.stringify(counts));
    prototype.spawn = spawn;
    childProcess.spawnSync = spawnSync;
    childProcess.execSync = execSync;
    childProcess.execFileSync = execFileSync;
    Server.prototype.listen = listen;
    syncBuiltinESMExports();
  });
}
