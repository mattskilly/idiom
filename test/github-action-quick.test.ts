import { execFile } from "node:child_process";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { parse } from "yaml";
// @ts-expect-error Dependency-free Action helpers execute directly in Node.
import * as commentHelpers from "../scripts/github-action/comment.mjs";
// @ts-expect-error Dependency-free Action helpers execute directly in Node.
import * as commonHelpers from "../scripts/github-action/common.mjs";
// @ts-expect-error Dependency-free Action helpers execute directly in Node.
import * as quickHelpers from "../scripts/github-action/quick.mjs";
// @ts-expect-error Dependency-free Action helpers execute directly in Node.
import * as runHelpers from "../scripts/github-action/run.mjs";
// @ts-expect-error Dependency-free Action helpers execute directly in Node.
import * as serverHelpers from "../scripts/github-action/server.mjs";

const { deploymentPullRequest, marker, publishResult, renderComment } =
  commentHelpers;
const { gate, validateInputs } = commonHelpers;
const {
  normalizeFindings,
  quickPolicy,
  quickTarget,
  readQuickResult,
  runQuickReview,
} = quickHelpers;
const { environmentInputs, runAction } = runHelpers;
const { serving, startServer } = serverHelpers;

import { commit, git } from "./baseline-support.js";
import {
  fixtureCommand,
  fixtureEvalCommand,
  fixtureSpawnSpec,
  spawnFixtureServer,
} from "./support/fixture-server.js";

const exec = promisify(execFile);
const paths: string[] = [];
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  for (const path of paths.splice(0))
    await rm(path, { recursive: true, force: true });
});
async function scratch() {
  const path = await mkdtemp(join(tmpdir(), "idiom-action-quick-"));
  paths.push(path);
  return path;
}
async function port() {
  const server = createServer();
  await new Promise<void>((accept) => server.listen(0, "127.0.0.1", accept));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await new Promise<void>((accept) => server.close(() => accept()));
  return address.port;
}
const raw = {
  severity: "major",
  rule: "contrast",
  category: "contrast",
  layer: "deterministic",
  basis: "measured",
  explanation: "Text is too faint.\nReaders cannot see it.",
  evidence: { screenshots: ["desktop/screenshot.png"] },
  basisDetails: { summary: "2:1 against 4.5:1" },
};
const quick = (threshold = "") => ({
  reviewMode: "quick",
  mode: "pull_request",
  ...quickPolicy(threshold),
  target: "https://example.com/",
  findings: normalizeFindings([raw]),
  operationalErrors: [],
  notices: [],
  flows: [],
});
const inputs = {
  project: ".",
  version: "latest",
  setup: "exit 89",
  failOn: "",
};
const cli = [process.execPath, resolve("build/cli.js")];
const fixture = resolve("test/fixtures/github-action");
async function repository(projectName = ".") {
  const directory = await scratch();
  const app = join(directory, projectName);
  await mkdir(app, { recursive: true });
  await copyFile(join(fixture, "after.html"), join(app, "index.html"));
  await copyFile(join(fixture, "server.mjs"), join(app, "server.mjs"));
  await git(directory, "init", "-q", "-b", "main");
  const head = await commit(directory, "unconfigured initial commit");
  return { directory, app, head };
}
const eventFor = (head: string) => ({
  pull_request: {
    number: 42,
    base: { sha: "b".repeat(40), repo: { full_name: "owner/repo" } },
    head: { sha: head, repo: { full_name: "owner/repo" } },
  },
});
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

test("quick thresholds preserve omission, explicit policy and initialized operational failures", () => {
  expect(environmentInputs({}).failOn).toBe("");
  for (const threshold of ["", " ", undefined]) {
    expect(quickPolicy(threshold)).toEqual({ advisory: true, failOn: "never" });
    expect(() =>
      gate({ ...quick(), operationalErrors: ["capture failed"] }),
    ).not.toThrow();
  }
  for (const threshold of ["blocker", "major", "minor", "never"]) {
    validateInputs({ ...inputs, failOn: threshold });
    expect(quickPolicy(threshold).advisory).toBe(false);
    const check = () => gate(quick(threshold));
    if (["major", "minor"].includes(threshold))
      expect(check).toThrow("finding(s)");
    else expect(check).not.toThrow();
    expect(() =>
      gate({ ...quick(threshold), operationalErrors: ["capture failed"] }),
    ).toThrow("capture failed");
  }
  expect(() =>
    gate({ failOn: "never", operationalErrors: ["old failure"] }),
  ).toThrow("old failure");
  expect(() =>
    gate({
      ...quick("minor"),
      findings: normalizeFindings([
        { ...raw, layer: "model", basis: "judged" },
      ]),
    }),
  ).not.toThrow();
  expect(() => validateInputs({ ...inputs, failOn: "all" })).toThrow();
  expect(() => gate({ ...quick(), failOn: "all" })).toThrow();
});

test("quick URL combinations reject credentials, shell protocols and ambiguity", () => {
  for (const value of [
    {},
    { url: "file:///etc/passwd" },
    { url: "https://user:secret@example.com" },
    { url: "https://example.com/a\nb" },
    { start: "npm start" },
    { readyUrl: "http://localhost:1" },
    { url: "https://example.com", start: "npm start" },
    { url: "https://example.com", readyUrl: "http://localhost:1" },
  ])
    expect(() => quickTarget(value)).toThrow();
  expect(quickTarget({ url: "https://example.com/?q=$(echo)" })).toContain(
    "$(echo)",
  );
  expect(
    quickTarget({ start: "npm start", readyUrl: "http://localhost:1/" }),
  ).toBe("http://localhost:1/");
});

test("quick raw findings, missing artifacts and hostile text are reported honestly and bounded", async () => {
  expect(normalizeFindings([{ ...raw, rule: undefined }])[0].rule).toBe(
    "contrast",
  );
  for (const value of [
    {},
    [null],
    [{ ...raw, severity: "critical" }],
    [{ ...raw, evidence: { screenshots: ["../private.png"] } }],
    [{ ...raw, layer: "model" }],
  ])
    expect(() => normalizeFindings(value)).toThrow();
  const result = quick();
  result.findings = normalizeFindings(
    Array.from({ length: 7 }, () => ({
      ...raw,
      explanation: "<script> `\n**bad** ".repeat(3000),
    })),
  );
  const body = renderComment(
    {
      ...result,
      report: "quick/report.html",
      coverage: ["2 captures failed; probe unavailable"],
    },
    "https://github.com/artifact/1",
  );
  expect(body).toContain(marker);
  expect(body).toContain("major");
  expect(body).toContain("contrast");
  expect(body).toContain("2 more findings");
  expect(body).toContain("quick/report.html");
  expect(body).toContain("probe unavailable");
  expect(body).not.toContain("<script>");
  expect(body).not.toContain("## Idiom regression");
  expect(Buffer.byteLength(body)).toBeLessThan(55000);
  expect(body).toContain("npx @mattskilly/idiom quick");
  expect(body).toContain("idiom init");
  expect(
    renderComment({ ...quick(), findings: [] }, "javascript:bad"),
  ).toContain("No top findings");
  const directory = await scratch();
  await expect(readQuickResult(directory, quick())).rejects.toThrow();
  await writeFile(join(directory, "findings.json"), "{}");
  await expect(readQuickResult(directory, quick())).rejects.toThrow(
    "invalid quick",
  );
});

test("partial quick output retains findings and surfaces capture and probe limits", async () => {
  const directory = await scratch();
  await mkdir(join(directory, "desktop"));
  await writeFile(join(directory, "desktop/screenshot.png"), "image");
  await writeFile(join(directory, "findings.json"), JSON.stringify([raw]));
  await writeFile(join(directory, "report.html"), "<html>partial</html>");
  await writeFile(
    join(directory, "report.md"),
    "## Coverage and limits\n\n- Successful tuples: 1 of 2 selected\n- One capture failed\n### Interaction\nProbe timed out; 3 controls not reached\n\n## Findings\n- finding-9 (minor) — Report-only: details\n",
  );
  const result = quick();
  await readQuickResult(directory, result);
  const body = renderComment(result, "https://github.com/artifact/1");
  expect(body).toContain("One capture failed");
  expect(body).toContain("3 controls not reached");
  expect(body).toContain("1 additional report-only findings");
  expect(result.findings).toHaveLength(1);
});

test("composite advisory suppression and executable final gate preserve raw publication failures", async () => {
  const metadata = parse(await readFile("action.yml", "utf8"));
  expect(metadata.inputs["fail-on"].default).toBe("");
  for (const name of ["url", "start-command", "ready-url"])
    expect(metadata.inputs[name].default).toBe("");
  for (const step of metadata.runs.steps.filter((step: { id: string }) =>
    ["upload", "comment"].includes(step.id),
  )) {
    expect(step["continue-on-error"]).toContain(
      "steps.run.outputs.advisory == 'true'",
    );
  }
  const file = join(await scratch(), "result.json");
  for (const threshold of ["", "never", "major"]) {
    await writeFile(file, JSON.stringify(quick(threshold)));
    const promise = exec(
      process.execPath,
      [resolve("scripts/github-action/run.mjs"), "gate"],
      {
        env: {
          ...process.env,
          IDIOM_ACTION_RESULT: file,
          IDIOM_ACTION_UPLOAD_OUTCOME: "failure",
          IDIOM_ACTION_COMMENT_OUTCOME: "failure",
        },
      },
    );
    if (!threshold) expect((await promise).stderr).toContain("::warning::");
    else await expect(promise).rejects.toThrow();
    const persisted = JSON.parse(await readFile(file, "utf8"));
    expect(persisted.operationalErrors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("UPLOAD"),
        expect.stringContaining("COMMENT"),
      ]),
    );
  }
});

test("quick publication creates then updates the same managed comment and schedules make no PR calls", async () => {
  const directory = await scratch(),
    file = join(directory, "result.json");
  let managed: { id: number; body: string; user: { type: string } } | undefined;
  const methods: string[] = [];
  const fetch = async (_url: string, init: RequestInit) => {
    methods.push(init.method ?? "GET");
    if (init.method === "GET") return response(managed ? [managed] : []);
    managed = {
      id: 12,
      body: JSON.parse(String(init.body)).body,
      user: { type: "Bot" },
    };
    return response(managed, init.method === "POST" ? 201 : 200);
  };
  for (let round = 0; round < 2; round++) {
    await writeFile(file, JSON.stringify(quick()));
    await publishResult({
      resultFile: file,
      artifactUrl: "https://github.com/artifact/1",
      uploadOutcome: "success",
      repository: "owner/repo",
      token: "comment-only",
      event: eventFor("a".repeat(40)),
      fetch,
    });
  }
  expect(methods).toEqual(["GET", "POST", "GET", "PATCH"]);
  await writeFile(file, JSON.stringify({ ...quick(), mode: "schedule" }));
  await publishResult({
    resultFile: file,
    artifactUrl: "https://github.com/artifact/1",
    uploadOutcome: "success",
    event: {},
    fetch: () => {
      throw new Error("unexpected API call");
    },
  });
  expect(managed?.body).toContain("Advisory");
});

const head = "a".repeat(40);
const pr = (number: number, sha = head, repo = "owner/repo", fork = false) => ({
  number,
  state: "open",
  head: { sha, repo: { full_name: fork ? "fork/repo" : repo } },
  base: { repo: { full_name: repo } },
});
test("deployment association paginates, filters exact open heads, and refuses uncertainty", async () => {
  const pages: string[] = [];
  const args = { repository: "owner/repo", head, token: "publication-token" };
  const match = await deploymentPullRequest({
    ...args,
    fetch: async (url: string) => {
      pages.push(url);
      return response(
        pages.length === 1
          ? Array.from({ length: 100 }, (_, i) => pr(i + 1, "c".repeat(40)))
          : [pr(101, head, "other/repo"), pr(102)],
      );
    },
  });
  expect(match.number).toBe(102);
  expect(pages[1]).toContain("page=2");
  for (const data of [[], [pr(1), pr(2)], [{ ...pr(1), state: "closed" }]])
    expect(
      await deploymentPullRequest({
        ...args,
        fetch: async () => response(data),
      }),
    ).toBeUndefined();
  for (const data of [{}, [{ number: 1 }]])
    await expect(
      deploymentPullRequest({ ...args, fetch: async () => response(data) }),
    ).rejects.toThrow("malformed");
  await expect(
    deploymentPullRequest({ ...args, fetch: async () => response({}, 403) }),
  ).rejects.toThrow("403");
  const directory = await scratch(),
    file = join(directory, "result.json"),
    summary = join(directory, "summary.md");
  const calls: string[] = [];
  await writeFile(
    file,
    JSON.stringify({ ...quick(), mode: "deployment_status", head }),
  );
  const published = await publishResult({
    resultFile: file,
    artifactUrl: "https://github.com/artifact/1",
    uploadOutcome: "success",
    ...args,
    summaryPath: summary,
    fetch: async (url: string) => {
      calls.push(url);
      return url.includes("/pulls?")
        ? response([pr(4, head, "owner/repo", true)])
        : response({}, 403);
    },
  });
  expect(calls[1]).toContain("/issues/4/comments");
  expect(published.operationalErrors).toEqual([]);
  expect(await readFile(summary, "utf8")).toContain("Idiom quick review");
});

test("owned server cleans descendants and leaves an independent listener alive on success, timeout and exit", async () => {
  const directory = await scratch();
  await copyFile(join(fixture, "server.mjs"), join(directory, "server.mjs"));
  await writeFile(join(directory, "index.html"), "hello");
  const sentinelPort = await port(),
    sentinelUrl = `http://127.0.0.1:${sentinelPort}/`;
  const sentinel = await spawnFixtureServer(join(directory, "server.mjs"), {
    cwd: directory,
    env: { PORT: String(sentinelPort) },
    readyUrl: sentinelUrl,
  });
  stops.push(sentinel.stop);
  const opts = {
    cwd: directory,
    env: process.env,
    log: join(directory, "log.txt"),
    timeoutMs: 500,
    pollMs: 10,
  };
  await expect(
    startServer({ ...opts, command: "exit 1", url: sentinelUrl }),
  ).rejects.toThrow("already serving");
  const ownPort = await port(),
    ownUrl = `http://127.0.0.1:${ownPort}/`;
  // The grandchild server carries the lifeline too, so it dies with this test.
  const grandchild = JSON.stringify(fixtureSpawnSpec("server.mjs").args);
  const script = `const {spawn}=require('node:child_process'); const c=spawn(process.execPath,${grandchild},{env:process.env,stdio:'inherit'}); require('node:fs').writeFileSync('child.pid',String(c.pid)); setInterval(()=>{},1000);`;
  const server = await startServer({
    ...opts,
    timeoutMs: 3000,
    command: fixtureEvalCommand(script),
    env: { ...process.env, PORT: String(ownPort) },
    url: ownUrl,
  });
  stops.push(server.stop);
  const childPid = Number(await readFile(join(directory, "child.pid"), "utf8"));
  expect(await serving(ownUrl)).toBe(true);
  await server.stop();
  stops.pop();
  expect(await serving(ownUrl)).toBe(false);
  expect(() => process.kill(childPid, 0)).toThrow();
  await expect(
    startServer({ ...opts, command: "exit 12", url: ownUrl }),
  ).rejects.toThrow("exited");
  await expect(
    startServer({
      ...opts,
      command: fixtureEvalCommand("setInterval(()=>{},1000)"),
      url: ownUrl,
    }),
  ).rejects.toThrow("timed out");
  expect(await serving(sentinelUrl)).toBe(true);
});

test("quick server cleans on CLI failure, setup errors and abort without forwarding credentials", async () => {
  const directory = await scratch(),
    readyPort = await port(),
    url = `http://127.0.0.1:${readyPort}/`;
  const command = fixtureEvalCommand(
    `if(Object.keys(process.env).some(k=>/^(IDIOM_ACTION_|GITHUB_TOKEN$|GH_TOKEN$|GITHUB_OUTPUT$)/.test(k)))process.exit(22); require('node:http').createServer((q,r)=>r.end('ok')).listen(${readyPort},'127.0.0.1')`,
  );
  const options = {
    inputs: { start: command, readyUrl: url, setup: "true" },
    result: quick(),
    evidence: directory,
    project: directory,
    tree: directory,
    env: {
      ...process.env,
      IDIOM_ACTION_TOKEN: "private",
      GITHUB_TOKEN: "private",
      GITHUB_OUTPUT: "private",
    },
    installBrowsers: async () => {},
    log: join(directory, "log"),
    run: async () => {},
  };
  await expect(
    runQuickReview({
      ...options,
      idiom: async () => {
        throw new Error("quick failed");
      },
    }),
  ).rejects.toThrow("quick failed");
  expect(await serving(url)).toBe(false);
  await expect(
    runQuickReview({
      ...options,
      run: async () => {
        throw new Error("setup failed");
      },
      idiom: async () => {},
    }),
  ).rejects.toThrow("setup failed");
  const controller = new AbortController();
  const pending = startServer({
    command: fixtureEvalCommand("setInterval(()=>{},1000)"),
    url,
    cwd: directory,
    env: process.env,
    signal: controller.signal,
    pollMs: 10,
  });
  setTimeout(() => controller.abort(new Error("interrupted")), 100);
  await expect(pending).rejects.toThrow("interrupted");
});

test("head revision selects quick before history; malformed configuration and escaped projects remain strict", async () => {
  const repo = await repository();
  const temp = await scratch();
  await mkdir(join(repo.directory, ".idiom"));
  await writeFile(join(repo.directory, ".idiom/invalid"), "invalid");
  const configured = await commit(repo.directory, "incomplete config");
  const env = { ...process.env, GITHUB_EVENT_NAME: "push" };
  const selected = await runAction({
    inputs,
    event: { after: repo.head },
    cwd: repo.directory,
    temporary: temp,
    cli,
    env,
  });
  expect(selected.result.reviewMode).toBe("quick");
  expect(selected.result.advisory).toBe(true);
  expect(selected.result.operationalErrors[0]).toContain("requires url");
  const invalid = await runAction({
    inputs,
    event: { after: configured },
    cwd: repo.directory,
    temporary: temp,
    cli,
    env,
  });
  expect(invalid.result.reviewMode).toBeUndefined();
  expect(invalid.result.failOn).toBe("major");
  expect(invalid.result.operationalErrors.length).toBeGreaterThan(0);
  for (const project of ["absent", "../escape", "outside"]) {
    if (project === "outside") {
      await symlink(temp, join(repo.directory, "outside"));
      await commit(repo.directory, "symlink");
    }
    const head = await git(repo.directory, "rev-parse", "HEAD");
    const result = await runAction({
      inputs: { ...inputs, project },
      event: { after: head },
      cwd: repo.directory,
      temporary: temp,
      cli,
      env,
    });
    expect(result.result.reviewMode).toBeUndefined();
    expect(result.result.operationalErrors.length).toBeGreaterThan(0);
  }
});

test("initialized default remains major and quick inputs cannot bypass regression planning", async () => {
  const repo = await repository(),
    temp = await scratch();
  await mkdir(join(repo.directory, ".idiom"));
  await writeFile(join(repo.directory, ".idiom/project.json"), "{}");
  const configured = await commit(repo.directory, "configured project");
  const stub = join(temp, "cli.mjs");
  await writeFile(
    stub,
    `if(!process.argv.includes('--plan-only') || process.argv[2] !== 'check') process.exit(90); console.log(JSON.stringify({gate:{skipped:true,line:'no UI changes; skipped'}}));`,
  );
  const result = await runAction({
    inputs: { ...inputs, url: "https://example.com/" },
    event: {
      pull_request: {
        ...eventFor(configured).pull_request,
        base: { sha: repo.head },
      },
    },
    cwd: repo.directory,
    temporary: temp,
    cli: [process.execPath, stub],
    installBrowsers: () => {
      throw new Error("must not install");
    },
    env: process.env,
  });
  expect(result.result.reviewMode).toBeUndefined();
  expect(result.result.failOn).toBe("major");
  expect(result.result.skipped.line).toContain("no UI changes");
  expect(result.result.operationalErrors).toEqual([]);
  expect(() => gate(result.result)).not.toThrow();
  if (process.env.IDIOM_ACTION_EVIDENCE)
    await writeFile(
      join(process.env.IDIOM_ACTION_EVIDENCE, "initialized-result.json"),
      JSON.stringify(result.result, null, 2),
    );
});

test("quick deployments skip non-success before setup and validate deployed SHA", async () => {
  const repo = await repository();
  const run = (event: unknown) =>
    runAction({
      inputs: { ...inputs, url: "https://preview.example.com/" },
      event,
      cwd: repo.directory,
      temporary: tmpdir(),
      cli,
      installBrowsers: () => {
        throw new Error("must not install");
      },
      env: { ...process.env, GITHUB_EVENT_NAME: "deployment_status" },
    });
  const skipped = await run({
    deployment: { sha: repo.head },
    deployment_status: { state: "pending" },
  });
  paths.push(resolve(skipped.evidence, ".."));
  expect(skipped.result.skipped.line).toContain("not successful");
  expect(skipped.result.operationalErrors).toEqual([]);
  const invalid = await run({
    deployment: { sha: "short" },
    deployment_status: { state: "success" },
  });
  paths.push(resolve(invalid.evidence, ".."));
  expect(invalid.result.operationalErrors[0]).toContain("full commit");
});

test("scheduled quick invokes an argv-only CLI with credentials and workflow files removed", async () => {
  const repo = await repository(),
    temp = await scratch(),
    stub = join(temp, "quick-cli.mjs");
  await writeFile(
    stub,
    `import {mkdir,writeFile} from 'node:fs/promises';import {join} from 'node:path';if(Object.keys(process.env).some(k=>/^(IDIOM_ACTION_|GITHUB_TOKEN$|GH_TOKEN$|GITHUB_OUTPUT$|GITHUB_ENV$|GITHUB_PATH$|GITHUB_STEP_SUMMARY$|INPUT_TOKEN$)/.test(k)))process.exit(32);const args=process.argv.slice(2);if(args[0]!=='quick'||args[2]!=='--out'||args.length!==4)process.exit(33);await mkdir(args[3]);await writeFile(join(args[3],'findings.json'),'[]');await writeFile(join(args[3],'report.html'),'<html>clean</html>');await writeFile(join(args[3],'report.md'),'## Coverage and limits\\n- Successful tuples: 4 of 4 selected\\n');`,
  );
  const url = "https://example.com/?q=$(never-execute)";
  const output = join(temp, "outputs");
  const result = await runAction({
    inputs: { ...inputs, url, setup: "" },
    event: {},
    cwd: repo.directory,
    temporary: temp,
    cli: [process.execPath, stub],
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_SHA: repo.head,
      IDIOM_ACTION_TOKEN: "private",
      GITHUB_TOKEN: "private",
      GH_TOKEN: "private",
      GITHUB_OUTPUT: output,
      GITHUB_ENV: "private",
      GITHUB_PATH: "private",
      GITHUB_STEP_SUMMARY: "private",
      INPUT_TOKEN: "private",
    },
  });
  expect(result.result.operationalErrors).toEqual([]);
  expect(result.result.target).toBe(url);
  expect(result.result.mode).toBe("schedule");
  expect(result.result.baseline).toBeUndefined();
  expect(await readFile(output, "utf8")).toContain("outcome=checked");
});

// Two real captures are the evidence seam: URL mode in a shallow initial-commit
// checkout and an owned server in a nested project. Other policy uses cheap seams.
test.each(["url", "server"])(
  "actual quick Action %s fixture preserves checkout and produces report evidence",
  async (mode) => {
    const nested = mode === "server" ? "apps/web" : ".";
    const repo = await repository(nested),
      temp = await scratch(),
      chosenPort = await port();
    let cwd = repo.directory;
    if (mode === "url") {
      cwd = join(temp, "shallow");
      await git(temp, "clone", "--depth", "1", `file://${repo.directory}`, cwd);
      expect(await git(cwd, "rev-parse", "--is-shallow-repository")).toBe(
        "true",
      );
    }
    const url = `http://127.0.0.1:${chosenPort}/`;
    if (mode === "url") {
      const server = await spawnFixtureServer(join(repo.app, "server.mjs"), {
        cwd: repo.app,
        env: { PORT: String(chosenPort) },
        readyUrl: url,
      });
      stops.push(server.stop);
    }
    const status = await git(cwd, "status", "--porcelain"),
      output = join(temp, "outputs");
    const selected =
      mode === "url"
        ? { url }
        : {
            project: nested,
            start: fixtureCommand("server.mjs"),
            readyUrl: url,
            setup:
              "node -e 'if(process.env.IDIOM_ACTION_TOKEN || process.env.GITHUB_OUTPUT || process.env.GITHUB_TOKEN) process.exit(31)'",
          };
    const checked = await runAction({
      inputs: { ...inputs, ...selected },
      event:
        mode === "url"
          ? eventFor(repo.head)
          : {
              deployment: { sha: repo.head },
              deployment_status: { state: "success", environment_url: url },
            },
      cwd,
      temporary: temp,
      cli,
      env: {
        ...process.env,
        PORT: String(chosenPort),
        GITHUB_EVENT_NAME:
          mode === "url" ? "pull_request" : "deployment_status",
        GITHUB_OUTPUT: output,
        GITHUB_TOKEN: "private-token",
        IDIOM_ACTION_TOKEN: "private-token",
        GH_TOKEN: "private-token",
      },
    });
    expect(checked.result.operationalErrors).toEqual([]);
    expect(checked.result.reviewMode).toBe("quick");
    expect(checked.result.target).toBe(url);
    expect(checked.result.findings.length).toBeGreaterThan(0);
    expect(checked.result.baseline).toBeUndefined();
    expect(await git(cwd, "status", "--porcelain")).toBe(status);
    expect(
      (await git(cwd, "worktree", "list", "--porcelain")).match(/^worktree /gm),
    ).toHaveLength(1);
    await expect(access(join(cwd, nested, ".idiom"))).rejects.toThrow();
    expect(
      await readFile(join(checked.evidence, "quick/report.html"), "utf8"),
    ).toContain("data:image/png");
    expect(await readFile(output, "utf8")).toContain("advisory=true");
    const log = await readFile(
      join(checked.evidence, "diagnostics.log"),
      "utf8",
    );
    expect(log).not.toContain("private-token");
    expect(log).not.toContain("--plan-only");
    expect(log).not.toContain("baseline record");
    if (mode === "server") expect(await serving(url)).toBe(false);
    // Retained only when explicitly requested for this implementation session.
    if (process.env.IDIOM_ACTION_EVIDENCE) {
      const { cp } = await import("node:fs/promises");
      const destination = join(process.env.IDIOM_ACTION_EVIDENCE, mode);
      await cp(checked.evidence, destination, { recursive: true });
      await writeFile(
        join(destination, "comment.md"),
        renderComment(
          checked.result,
          "https://github.com/owner/repo/actions/artifacts/123",
        ),
      );
    }
  },
  120000,
);
