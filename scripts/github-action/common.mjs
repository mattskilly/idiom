import { spawn } from "node:child_process";
import { appendFile, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const severities = { blocker: 0, major: 1, minor: 2 };
export const html = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const markdown = (value) =>
  html(value)
    .replace(/[\\`*_{}[\]()#+.!|~-]/g, "\\$&")
    .replace(/[\r\n]+/g, " ");
export async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}
export function childEnvironment(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !/^(IDIOM_ACTION_|INPUT_TOKEN$|GH_TOKEN$|GITHUB_TOKEN$|NODE_AUTH_TOKEN$|ACTIONS_RUNTIME_TOKEN$|GITHUB_OUTPUT$|GITHUB_ENV$|GITHUB_PATH$|GITHUB_STEP_SUMMARY$)/i.test(
          key,
        ),
    ),
  );
}
export async function execute(file, args, { cwd, env, log, signal } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(file, args, {
      cwd,
      signal,
      env: childEnvironment(env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", async (code) => {
      try {
        if (log)
          await appendFile(
            log,
            `$ ${file} ${args.join(" ")}\n${stdout}\n${stderr}\n`,
          );
        if (code !== 0)
          throw Object.assign(
            new Error(
              `${file} exited ${code}: ${stderr.slice(-4000) || stdout.slice(-4000)}`,
            ),
            { code, stdout, stderr },
          );
        resolvePromise(stdout.trim());
      } catch (error) {
        reject(error);
      }
    });
  });
}
export function beneath(root, path) {
  const target = resolve(root, path);
  const local = relative(root, target);
  if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local))
    throw new Error(`path escapes its root: ${path}`);
  return target;
}
export async function evidencePath(root, path) {
  const base = await realpath(root);
  const target = await realpath(beneath(root, path));
  return beneath(base, target);
}
export const fullSha = (value) =>
  /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value ?? "");
export function validateInputs(inputs, { quick = false } = {}) {
  // An empty flow lets the gate's plan choose the flows.
  if (inputs.flow && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(inputs.flow))
    throw new Error("flow must be a flow manifest id");
  if (
    inputs.failOn?.trim() &&
    !Object.hasOwn(severities, inputs.failOn) &&
    inputs.failOn !== "never"
  )
    throw new Error("fail-on must be blocker, major, minor, or never");
  if (!/^[A-Za-z0-9][A-Za-z0-9.+-]*$/.test(inputs.version))
    throw new Error("version must be an npm version or tag");
  if (!(quick && inputs.url?.trim()) && !inputs.setup?.trim())
    throw new Error("setup-command must be a non-empty shell script");
  if (isAbsolute(inputs.project) || inputs.project.includes("\\"))
    throw new Error("project must be relative to the repository");
  beneath(resolve("/repository"), inputs.project);
}
export function validateEvent(event) {
  const pr = event.pull_request;
  if (!Number.isSafeInteger(pr?.number) || pr.number < 1)
    throw new Error(
      "this action requires a pull_request event with a valid PR number",
    );
  for (const sha of [pr.base?.sha, pr.head?.sha])
    if (!fullSha(sha))
      throw new Error("pull_request base/head must contain full commit hashes");
  return pr;
}
/**
 * pull_request compares the PR's merge base, push the previous commit on the
 * branch (`base` undefined: the runner falls back to head^), and schedule the
 * newest recorded baseline.
 */
export function resolveEvent(eventName, event, env = {}) {
  if (eventName === undefined || eventName === "pull_request") {
    const pr = validateEvent(event);
    return { mode: "pull_request", head: pr.head.sha, base: pr.base.sha, pr };
  }
  if (eventName === "push") {
    const head = event.after ?? env.GITHUB_SHA;
    if (!fullSha(head))
      throw new Error("push after must contain a full commit hash");
    const before =
      fullSha(event.before) && !/^0+$/.test(event.before)
        ? event.before
        : undefined;
    return { mode: "push", head, base: before };
  }
  if (eventName === "schedule") {
    if (!fullSha(env.GITHUB_SHA))
      throw new Error("schedule requires GITHUB_SHA to be a full commit hash");
    return { mode: "schedule", head: env.GITHUB_SHA };
  }
  throw new Error(
    "this action supports pull_request, push and schedule events",
  );
}
/** `baseline` undefined: the newest recorded baseline (schedule) supplied it. */
export function validateSummary(summary, flow, baseline) {
  if (
    summary?.flow !== flow ||
    (baseline === undefined
      ? !fullSha(summary.baseline?.commit)
      : summary.baseline?.commit !== baseline) ||
    summary.baselineRecorded !== undefined ||
    !Array.isArray(summary.findings) ||
    !Array.isArray(summary.fixed) ||
    !Array.isArray(summary.preExistingFindings)
  )
    throw new Error("invalid check JSON or incorrect merge-base provenance");
  for (const finding of summary.findings) {
    if (
      !Object.hasOwn(severities, finding?.severity) ||
      typeof finding.problem !== "string" ||
      typeof finding.where !== "string" ||
      !Array.isArray(finding.fix) ||
      !finding.fix.every((line) => typeof line === "string")
    )
      throw new Error("invalid check finding JSON");
  }
  return summary;
}
/** Per-flow entries; a single-flow result from an older Action is its own entry. */
export function flowsOf(result) {
  if (Array.isArray(result.flows)) return result.flows;
  return result.summary !== undefined || result.flow !== undefined
    ? [result]
    : [];
}
export function gate(result) {
  if (!Array.isArray(result.operationalErrors))
    throw new Error("invalid Action result");
  if (result.reviewMode === "quick") {
    if (!Object.hasOwn(severities, result.failOn) && result.failOn !== "never")
      throw new Error("invalid fail threshold");
    if (
      typeof result.advisory !== "boolean" ||
      (result.advisory && result.failOn !== "never") ||
      !Array.isArray(result.findings)
    )
      throw new Error("invalid quick Action result");
    if (
      result.findings.some(
        (f) =>
          !Object.hasOwn(severities, f?.severity) ||
          !["deterministic", "model"].includes(f.layer) ||
          !["measured", "observed", "judged"].includes(f.basis) ||
          typeof f.rule !== "string" ||
          typeof f.explanation !== "string",
      )
    )
      throw new Error("invalid quick finding result");
    if (result.advisory) return { deferred: [], skipped: result.skipped };
    if (result.operationalErrors.length)
      throw new Error(result.operationalErrors.join("\n"));
    const failing = result.findings.filter(
      (f) =>
        f.layer === "deterministic" &&
        f.basis !== "judged" &&
        result.failOn !== "never" &&
        severities[f.severity] <= severities[result.failOn],
    ).length;
    if (failing)
      throw new Error(`${failing} finding(s) at or above ${result.failOn}`);
    return { deferred: [], skipped: result.skipped };
  }
  if (result.operationalErrors.length)
    throw new Error(result.operationalErrors.join("\n"));
  if (!Object.hasOwn(severities, result.failOn) && result.failOn !== "never")
    throw new Error("invalid fail threshold");
  if (result.skipped) return { skipped: result.skipped, deferred: [] };
  const flows = flowsOf(result);
  if (!flows.length) throw new Error("invalid Action result: no flow checked");
  const deferred = [];
  let failing = 0;
  for (const entry of flows) {
    // A busy host is neutral; the other flows' findings still gate.
    if (entry.deferred) {
      deferred.push({ flow: entry.flow, reason: entry.deferred.reason });
      continue;
    }
    const summary = validateSummary(
      entry.summary,
      entry.flow,
      result.mode === "schedule" ? undefined : result.baseline,
    );
    failing += summary.findings.filter(
      (finding) =>
        result.failOn !== "never" &&
        severities[finding.severity] <= severities[result.failOn],
    ).length;
  }
  if (failing)
    throw new Error(`${failing} new finding(s) at or above ${result.failOn}`);
  return { deferred };
}
