import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { afterEach, describe, expect, test, vi } from "vitest";
import { observePage } from "../src/checks/observe.js";
import { run as runCli } from "../src/cli.js";
import { checkCommand } from "../src/commands/check.js";
import { initProject } from "../src/commands/init.js";
import { digestRecordSchema } from "../src/digest/record.js";
import { planStateIdRenames } from "../src/migrations/state-ids.js";
import { validateProject } from "../src/validation.js";
import { fixture } from "./benchmark-support.js";

// History under an unsafe id came from before capture refused it. The capture
// path reads SAFE_ID through this mock, so a test can stand in for that.
const legacy = vi.hoisted(() => ({ allowUnsafe: false }));
vi.mock("../src/flows/state-ids.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/flows/state-ids.js")>();
  return {
    ...original,
    SAFE_ID: {
      test: (value: string) =>
        legacy.allowUnsafe || original.SAFE_ID.test(value),
    },
  };
});

const git = promisify(execFile);
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const OLD = "editor+more";
const NEW = "editor-more";

async function commitAll(project: string, message: string): Promise<string> {
  await git("git", ["add", "-A"], { cwd: project });
  await git(
    "git",
    [
      "-c",
      "user.email=t@example.com",
      "-c",
      "user.name=t",
      "commit",
      "-qm",
      message,
    ],
    { cwd: project },
  );
  const { stdout } = await git("git", ["rev-parse", "HEAD"], { cwd: project });
  return stdout.trim();
}

async function project(
  states: Array<Record<string, unknown>> = [
    {
      id: OLD,
      description: "Editor",
      url: "/lab/editor",
      expect: { status: 200 },
    },
  ],
): Promise<{ project: string; commit: string }> {
  const root = await mkdtemp(join(tmpdir(), "idiom-state-ids-"));
  directories.push(root);
  await initProject({ project: root, yes: true });
  const projectPath = join(root, ".idiom", "project.json");
  const settings = JSON.parse(await readFile(projectPath, "utf8"));
  await writeFile(
    projectPath,
    JSON.stringify({
      ...settings,
      checks: { ...settings.checks, explanation: "visible" },
    }),
  );
  await writeFile(
    join(root, ".idiom", "flows", "studio-lab.json"),
    `${JSON.stringify(
      {
        id: "studio-lab",
        title: "Studio",
        intent: ["Editor chrome"],
        setup: [],
        viewports: ["desktop"],
        states,
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(join(root, ".gitignore"), ".idiom/reports/\n");
  await git("git", ["init", "-q"], { cwd: root });
  const commit = await commitAll(root, "init");
  return { project: root, commit };
}

async function storedRun(
  root: string,
  runId: string,
  commit: string,
  state: { id: string; formerIds?: string[] },
) {
  const tuple = join(root, ".idiom", "reports", runId, state.id, "desktop");
  await mkdir(tuple, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    await page.setContent(await fixture("before.html"));
    const observations = await observePage(page, { status: "not-configured" });
    await Promise.all([
      writeFile(join(tuple, "observations.json"), JSON.stringify(observations)),
      writeFile(join(tuple, "screenshot.png"), await page.screenshot()),
      writeFile(join(tuple, "dom.html"), await page.content()),
      writeFile(join(tuple, "console.jsonl"), ""),
      writeFile(join(tuple, "axe.json"), JSON.stringify({ violations: [] })),
      writeFile(
        join(tuple, "metadata.json"),
        JSON.stringify({
          source: { commit, dirty: false },
          flow: { id: "studio-lab", title: "Studio" },
          state: { ...state, description: "Editor" },
          viewport: {
            name: "desktop",
            width: 1440,
            height: 900,
            deviceScaleFactor: 2,
          },
          url: {
            kind: "literal",
            origin: "http://127.0.0.1:3100",
            url: "http://127.0.0.1:3100/lab/editor",
          },
          timestamps: {
            startedAt: "2026-10-22T12:00:00.000Z",
            endedAt: "2026-10-22T12:00:01.000Z",
          },
          status: 200,
          expectations: { passed: true, mismatches: [] },
          failure: null,
        }),
      ),
      writeFile(
        join(root, ".idiom", "reports", runId, "baseline.md"),
        "# Capture\n\nFlow `studio-lab`: 1 passed, 0 failed, 1 total.\n",
      ),
    ]);
  } finally {
    await browser.close();
  }
}

async function cli(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runCli(["node", "idiom", ...args], {
    stdout: (value) => {
      stdout += `${value}\n`;
    },
    stderr: (value) => {
      stderr += `${value}\n`;
    },
  });
  return { code, stdout, stderr };
}

const upgradeFlags = ["--no-self-update", "--no-agent"];

async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const walk = async (directory: string, prefix: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "reports") continue;
      const path = join(directory, entry.name);
      const key = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await walk(path, `${key}/`);
      else if (entry.isFile()) files[key] = await readFile(path, "utf8");
    }
  };
  await walk(root, "");
  return files;
}

describe("path-unsafe state ids", () => {
  test("idiom validate names the id, the rule and a safe suggestion", async () => {
    const { project: root } = await project();
    const result = await cli(["validate", "--project", root]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(`"${OLD}"`);
    expect(result.stderr).toContain(
      "use letters, numbers, dot, underscore, or dash",
    );
    expect(result.stderr).toContain(`Suggested: "${NEW}"`);
    expect(result.stderr).toContain(
      `Fix: idiom upgrade (renames ${OLD} to ${NEW})`,
    );
  }, 60_000);

  test("a suggestion that would collide with an existing id stays unique", async () => {
    const { project: root } = await project([
      { id: "a+b", description: "A", url: "/a", expect: { status: 200 } },
      { id: "a-b", description: "B", url: "/b", expect: { status: 200 } },
    ]);
    const result = await cli(["validate", "--project", root]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('Suggested: "a-b-2"');
  }, 60_000);

  test("doctor fails its config step with idiom upgrade as the fix", async () => {
    const { project: root } = await project();
    const result = await cli(["doctor", "--json", "--project", root]);
    expect(result.stdout).toContain("idiom upgrade (renames");
  }, 60_000);

  test("check refuses at preflight before any capture", async () => {
    const { project: root } = await project();
    const result = await cli(["check", "studio-lab", "--project", root]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(
      `Fix: idiom upgrade (renames ${OLD} to ${NEW})`,
    );
  }, 60_000);

  test("upgrade --dry-run shows the rename and writes nothing", async () => {
    const { project: root } = await project();
    const before = await snapshot(root);
    const result = await cli([
      "upgrade",
      "--dry-run",
      "--project",
      root,
      ...upgradeFlags,
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`${OLD} → ${NEW}`);
    expect(result.stdout).toContain(`+      "id": "${NEW}",`);
    expect(await snapshot(root)).toEqual(before);
  }, 60_000);

  test("upgrade --yes renames the state everywhere it is keyed and history stays attached", async () => {
    const { project: root, commit } = await project();
    const first = "2026-10-22T12-00-00-000Z";
    await storedRun(root, first, commit, { id: OLD });
    // The old id can no longer pass preflight; check the stored run through
    // the validated seam, as a version without the id rule did.
    legacy.allowUnsafe = true;
    const before = await checkCommand({
      project: root,
      flow: "studio-lab",
      from: first,
      all: true,
      executionContext: {
        validated: await validateProject({
          project: root,
          flow: "studio-lab",
        }),
      } as Parameters<typeof checkCommand>[0]["executionContext"],
    });
    legacy.allowUnsafe = false;
    const [rejected, acknowledged] = before.findings;
    if (rejected === undefined || acknowledged === undefined)
      throw new Error("fixture has two findings");
    expect(
      (
        await cli([
          "decide",
          rejected.id,
          "--reject",
          "--scope",
          "rule",
          "--reason",
          "intended by the design",
          "--project",
          root,
        ])
      ).code,
    ).toBe(0);
    expect(
      (
        await cli([
          "decide",
          acknowledged.id,
          "--ack",
          "ABC-1",
          "--project",
          root,
        ])
      ).code,
    ).toBe(0);
    const decisionsBefore = await readFile(
      join(root, ".idiom", "decisions.jsonl"),
      "utf8",
    );
    await mkdir(join(root, ".idiom", "baselines"), { recursive: true });
    await writeFile(
      join(root, ".idiom", "baselines", "studio-lab.json"),
      `${JSON.stringify(
        {
          version: 1,
          flow: "studio-lab",
          records: [
            {
              commit,
              recordedAt: "2026-10-22T12:00:00.000Z",
              idiomVersion: "0.24.1",
              configHash: `sha256:${"0".repeat(64)}`,
              tuples: [
                {
                  state: OLD,
                  viewport: "desktop",
                  findings: [
                    {
                      fingerprint: rejected.fingerprint,
                      aliases: [],
                      category: rejected.category,
                      rule: rejected.rule,
                      severity: rejected.severity,
                      selector: "#chip-button",
                    },
                  ],
                },
              ],
            },
          ],
        },
        null,
        2,
      )}\n`,
    );
    const learned = {
      version: 1,
      id: "learned-1",
      recordedAt: "2026-10-22T12:00:00.000Z",
      flow: "studio-lab",
      state: OLD,
      observation: "The chip crowds the toolbar",
      kind: "observation",
      target: { file: ".idiom/flows/studio-lab.json" },
      entry: {},
    };
    const unrelated =
      '{"version":1,"id":"learned-2","flow":"other","state":"x+y","extra":  true}';
    await writeFile(
      join(root, ".idiom", "learned.jsonl"),
      `${JSON.stringify(learned)}\n${unrelated}\n`,
    );
    await commitAll(root, "history under the old id");

    const upgraded = await cli([
      "upgrade",
      "--yes",
      "--project",
      root,
      ...upgradeFlags,
    ]);
    expect(upgraded.code).toBe(0);
    expect(upgraded.stdout).toContain("State ids: applied");

    const manifest = JSON.parse(
      await readFile(join(root, ".idiom", "flows", "studio-lab.json"), "utf8"),
    );
    expect(manifest.states[0].id).toBe(NEW);
    expect(manifest.states[0].formerIds).toEqual([OLD]);
    const baseline = JSON.parse(
      await readFile(
        join(root, ".idiom", "baselines", "studio-lab.json"),
        "utf8",
      ),
    );
    expect(baseline.records[0].tuples[0].state).toBe(NEW);
    const learnedAfter = (
      await readFile(join(root, ".idiom", "learned.jsonl"), "utf8")
    ).split("\n");
    expect(JSON.parse(learnedAfter[0] ?? "").state).toBe(NEW);
    expect(learnedAfter[1]).toBe(unrelated);
    expect(
      await readFile(join(root, ".idiom", "decisions.jsonl"), "utf8"),
    ).toBe(decisionsBefore);
    expect((await cli(["validate", "--project", root])).code).toBe(0);
    const renamedCommit = await commitAll(root, "rename state");

    const second = "2026-10-22T13-00-00-000Z";
    await storedRun(root, second, renamedCommit, {
      id: NEW,
      formerIds: [OLD],
    });
    const after = await checkCommand({
      project: root,
      flow: "studio-lab",
      from: second,
      all: true,
    });
    expect(after.findings.map((finding) => finding.id)).not.toContain(
      acknowledged.id,
    );
    const record = digestRecordSchema.parse(
      JSON.parse(
        await readFile(
          join(root, ".idiom", "reports", second, "digest.json"),
          "utf8",
        ),
      ),
    );
    // Occurrences carry the finding's name, which the former id's fingerprint
    // alias kept; the primary fingerprint is now the new id's hash, so the old
    // fingerprint alone would not match.
    const dispositionsOf = (name: string) =>
      record.occurrences
        .filter((occurrence) => occurrence.id === name)
        .map((occurrence) => occurrence.disposition);
    const rejectedDispositions = dispositionsOf(rejected.id);
    expect(rejectedDispositions.length).toBeGreaterThan(0);
    expect(new Set(rejectedDispositions)).toEqual(new Set(["rejected"]));
    expect(new Set(dispositionsOf(acknowledged.id))).toEqual(
      new Set(["acknowledged"]),
    );
    expect(
      record.occurrences.every((occurrence) => occurrence.state === NEW),
    ).toBe(true);
    // The decision log still holds both decisions under the old fingerprints.
    const log = await readFile(join(root, ".idiom", "decisions.jsonl"), "utf8");
    expect(log).toContain(rejected.fingerprint);
    expect(log).toContain(acknowledged.fingerprint);
  }, 180_000);
});

describe("planStateIdRenames", () => {
  test("keeps unrelated JSONL lines byte-for-byte and renames pixel baselines", async () => {
    const { project: root } = await project();
    const pixels = join(root, ".idiom", "baselines", "studio-lab.pixels");
    await mkdir(pixels, { recursive: true });
    await writeFile(join(pixels, `${OLD}--desktop.png`), "png");
    const odd = '{"at":"x","unknown":{"nested":  1}}';
    const choice = {
      at: "2026-10-22T12:00:00.000Z",
      commit: "0".repeat(40),
      findingId: "F-1",
      fingerprint: "abc",
      decision: "accept",
      designChoice: {
        flow: "studio-lab",
        state: OLD,
        decisionKey: "k",
        reference: "r",
      },
    };
    await writeFile(
      join(root, ".idiom", "decisions.jsonl"),
      `${odd}\n${JSON.stringify(choice)}\n`,
    );
    const plan = await planStateIdRenames(root);
    if (plan === undefined) throw new Error("expected a plan");
    expect(plan.renames).toEqual([
      {
        flow: "studio-lab",
        file: ".idiom/flows/studio-lab.json",
        from: OLD,
        to: NEW,
      },
    ]);
    const decisions = plan.edits.find((edit) =>
      edit.path.endsWith("decisions.jsonl"),
    );
    const lines = decisions?.candidate.split("\n") ?? [];
    expect(lines[0]).toBe(odd);
    expect(JSON.parse(lines[1] ?? "").designChoice.state).toBe(NEW);
    expect(lines[2]).toBe("");
    expect(plan.pixels).toEqual([
      {
        from: join(pixels, `${OLD}--desktop.png`),
        to: join(pixels, `${NEW}--desktop.png`),
      },
    ]);
  }, 60_000);
});
