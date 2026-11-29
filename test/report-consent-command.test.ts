import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { enqueue, queuedFiles } from "../src/maintainer-report/queue.js";
import { projectSchema } from "../src/schemas/project.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "idiom-report-command-"));
  roots.push(root);
  await initProject({ project: root, yes: true, write: () => {} });
  return { root, queue: join(root, "queue") };
}

async function report(root: string, queue: string, flags: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(
    ["node", "idiom", "report", ...flags, "--project", root],
    {
      stdout: (message) => {
        stdout += message;
      },
      stderr: (message) => {
        stderr += message;
      },
      maintainerReport: { env: {}, queueDirectory: queue },
    },
  );
  return { code, stdout, stderr };
}

const projectFile = (root: string) =>
  readFile(join(root, ".idiom", "project.json"), "utf8");

test("--on and --off edit only the consent keys; --off keeps the id and clears the queue", async () => {
  const { root, queue } = await fixture();
  const before = JSON.parse(await projectFile(root));
  const on = await report(root, queue, ["--on"]);
  expect(on.code).toBe(0);
  const afterOn = JSON.parse(await projectFile(root));
  expect(afterOn.report).toBe(true);
  expect(on.stdout).toContain(
    `Reports to the maintainers: on. Anonymous id ${afterOn.reportId}. See one: idiom report --show`,
  );
  const { report: _report, reportId: _id, ...rest } = afterOn;
  expect(rest).toEqual(before);
  expect(projectSchema.safeParse(afterOn).success).toBe(true);

  await enqueue(queue, {
    kind: "run",
    run: {
      at: "2026-11-28T10:00:00.000Z",
      command: "check",
      exitCode: 0,
      wallMs: 1,
      hostLoad: null,
      findings: [],
    },
  });
  expect(await queuedFiles(queue)).toHaveLength(1);
  const off = await report(root, queue, ["--off"]);
  expect(off.code).toBe(0);
  expect(off.stdout).toContain(
    "Reports to the maintainers: off. Queue cleared.",
  );
  expect(await queuedFiles(queue)).toHaveLength(0);
  const afterOff = JSON.parse(await projectFile(root));
  expect(afterOff.report).toBe(false);
  expect(afterOff.reportId).toBe(afterOn.reportId);

  await report(root, queue, ["--on"]);
  expect(JSON.parse(await projectFile(root)).reportId).toBe(afterOn.reportId);
});

test("--show, --on and --off are exclusive and take no run id or --json", async () => {
  const { root, queue } = await fixture();
  const both = await report(root, queue, ["--on", "--off"]);
  expect(both.code).toBe(1);
  expect(both.stderr).toContain("mutually exclusive");
  const json = await report(root, queue, ["--show", "--json"]);
  expect(json.code).toBe(1);
  expect(json.stderr).toContain("cannot be combined");
  const runId = await report(root, queue, ["some-run", "--off"]);
  expect(runId.code).toBe(1);
  expect(JSON.parse(await projectFile(root)).report).toBeUndefined();
});
