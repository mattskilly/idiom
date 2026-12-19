import { execFileSync, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, cpus, loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  buildProfile,
  otherSuites,
  renderProfileTable,
} from "./test-profile-lib.mjs";

const separator = process.argv.indexOf("--");
const { values } = parseArgs({
  args: process.argv.slice(2, separator < 0 ? undefined : separator),
  options: {
    label: { type: "string", default: "profile" },
    output: { type: "string", default: "test-profile.json" },
  },
});
const forwarded = separator < 0 ? [] : process.argv.slice(separator + 1);
const root = process.cwd();
// Artifacts stay in phase scratch. TMPDIR stays outside the repository for
// tests that discover configuration through parent directories.
const scratch = resolve(process.env.AB_CONTEXT_DIR ?? ".ab/test-profile");
mkdirSync(scratch, { recursive: true });
const directory = mkdtempSync(join(scratch, "profile-"));
const cores = availableParallelism();
const before = cpus();
await new Promise((done) => setTimeout(done, 300));
const after = cpus();
let idle = 0;
let total = 0;
for (let i = 0; i < before.length; i++) {
  if (!after[i]) continue;
  idle += after[i].times.idle - before[i].times.idle;
  total += Object.keys(before[i].times).reduce(
    (sum, key) => sum + after[i].times[key] - before[i].times[key],
    0,
  );
}
const freeCores =
  total > 0 ? Math.round(((cores * idle) / total) * 10) / 10 : cores;
const sample = (ownPids) => {
  try {
    return otherSuites(
      execFileSync("ps", ["-Ao", "pid=,ppid=,command="], { encoding: "utf8" }),
      ownPids,
    );
  } catch {
    return null;
  }
};
const host = {
  cores,
  freeCores,
  loadStart: loadavg(),
  otherSuitesStart: sample([process.pid]),
};
const started = performance.now();
try {
  const child = spawn(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--config",
      "vitest.profile.config.ts",
      ...forwarded,
    ],
    {
      stdio: "inherit",
      env: { ...process.env, IDIOM_TEST_PROFILE_DIR: directory },
    },
  );
  const code = await new Promise((done, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => done(signal ? 1 : (code ?? 1)));
  });
  const wallSeconds = (performance.now() - started) / 1000;
  Object.assign(host, {
    loadEnd: loadavg(),
    otherSuitesEnd: sample([process.pid, child.pid]),
  });
  const read = (name) =>
    JSON.parse(readFileSync(join(directory, name), "utf8"));
  Object.assign(host, read("run.json"));
  const profile = buildProfile({
    json: read("report.json"),
    durations: read("durations.json"),
    records: readdirSync(directory)
      .filter((file) => /^[a-f0-9]{40}\.json$/.test(file))
      .map(read),
    wallSeconds,
    host,
    label: values.label,
    root,
  });
  const output = resolve(values.output);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(profile, null, 2)}\n`);
  console.log(renderProfileTable(profile));
  if (
    host.otherSuitesStart ||
    host.otherSuitesEnd ||
    host.otherSuitesStart === null ||
    host.otherSuitesEnd === null
  )
    console.warn(
      "Profile host was shared or could not be inspected; compare runs under like load.",
    );
  process.exitCode = code;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
