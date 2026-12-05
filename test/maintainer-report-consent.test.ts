import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import type { InitConfirmationRequest } from "../src/confirmation.js";
import {
  offerReportConsent,
  REPORT_CONSENT_QUESTION,
  readConsent,
} from "../src/maintainer-report/consent.js";
import { projectSchema } from "../src/schemas/project.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function temporary(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "idiom-report-consent-"));
  roots.push(root);
  return root;
}
async function project(): Promise<string> {
  const root = await temporary();
  await initProject({ project: root, yes: true, write: () => {} });
  return root;
}
const projectJson = (root: string) =>
  readFile(join(root, ".idiom", "project.json"), "utf8");
const allowed = {};
const unusableAgentProbe = async () => {
  throw Object.assign(new Error("not installed"), { code: "ENOENT" });
};

test("the question is the spec's exact text", () => {
  expect(REPORT_CONSENT_QUESTION).toBe(
    "Send anonymous usage reports to the Idiom maintainers to help improve it? Reports carry versions, commands, exit codes, timings, rule ids with counts, crash stacks with paths removed, and the text of misses you record — never source, screenshots, URLs or page content. [y/N]",
  );
});

test("a yes is asked once and stores report: true with a UUID id", async () => {
  const root = await project();
  const confirm = vi.fn(async (_request: InitConfirmationRequest) => true);
  const first = await offerReportConsent({
    projectDirectory: root,
    interactive: true,
    confirm,
    env: allowed,
  });
  expect(first).toBe("asked-yes");
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm.mock.calls[0]?.[0]).toMatchObject({
    kind: "offer-report-consent",
    prompt: `${REPORT_CONSENT_QUESTION} `,
  });
  const stored = JSON.parse(await projectJson(root));
  expect(stored.report).toBe(true);
  expect(stored.reportId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  // The project schema accepts the new keys.
  expect(projectSchema.safeParse(stored).success).toBe(true);
  const second = await offerReportConsent({
    projectDirectory: root,
    interactive: true,
    confirm,
    env: allowed,
  });
  expect(second).toBe("already");
  expect(confirm).toHaveBeenCalledTimes(1);
});

test("a no stores report: false", async () => {
  const root = await project();
  await offerReportConsent({
    projectDirectory: root,
    interactive: true,
    confirm: async () => false,
    env: allowed,
  });
  expect(JSON.parse(await projectJson(root)).report).toBe(false);
  expect((await readConsent(root)).state).toBe("off");
});

test("non-interactive and IDIOM_NO_REPORT never ask and leave the file alone", async () => {
  const root = await project();
  const before = await projectJson(root);
  const confirm = vi.fn(async (_request: InitConfirmationRequest) => true);
  expect(
    await offerReportConsent({
      projectDirectory: root,
      interactive: false,
      confirm,
      env: allowed,
    }),
  ).toBe("skipped");
  expect(
    await offerReportConsent({
      projectDirectory: root,
      interactive: true,
      confirm,
      env: { IDIOM_NO_REPORT: "1" },
    }),
  ).toBe("skipped");
  expect(confirm).not.toHaveBeenCalled();
  expect(await projectJson(root)).toBe(before);
});

test("interactive init asks the question and stores the answer", async () => {
  const root = await temporary();
  const asked: InitConfirmationRequest["kind"][] = [];
  const stdout: string[] = [];
  const code = await run(["node", "idiom", "init", "--project", root], {
    stdout: (message) => stdout.push(message),
    stderr: () => {},
    setupAgent: { probe: unusableAgentProbe },
    maintainerReport: { env: allowed, fetch: vi.fn() },
    confirm: async (request) => {
      asked.push(request.kind);
      return request.kind === "offer-report-consent";
    },
  });
  expect(code).toBe(0);
  expect(asked.filter((kind) => kind === "offer-report-consent")).toHaveLength(
    1,
  );
  expect(JSON.parse(await projectJson(root)).report).toBe(true);
  expect(stdout.join("")).toContain(
    "Reports to the maintainers: on (idiom report --show to see one, --off to stop).",
  );
});

test("init --yes never answers the consent question", async () => {
  const root = await temporary();
  const confirm = vi.fn(async (_request: InitConfirmationRequest) => true);
  const code = await run(
    ["node", "idiom", "init", "--project", root, "--yes", "--no-agent"],
    {
      stdout: () => {},
      stderr: () => {},
      maintainerReport: { env: allowed, fetch: vi.fn() },
      confirm,
    },
  );
  expect(code).toBe(0);
  expect(
    confirm.mock.calls.some(
      ([request]) => request.kind === "offer-report-consent",
    ),
  ).toBe(false);
  expect(JSON.parse(await projectJson(root)).report).toBeUndefined();
});

async function upgrade(
  root: string,
  flags: string[],
  confirm: (request: InitConfirmationRequest) => Promise<boolean>,
) {
  let stdout = "";
  const code = await run(
    [
      "node",
      "idiom",
      "upgrade",
      "--project",
      root,
      "--no-self-update",
      "--no-agent",
      ...flags,
    ],
    {
      stdout: (message) => {
        stdout += message;
      },
      stderr: () => {},
      maintainerReport: { env: allowed, fetch: vi.fn() },
      confirm,
    },
  );
  return { code, stdout };
}

test("interactive upgrade asks once; a decline is stored and not asked again", async () => {
  const root = await project();
  const asked: string[] = [];
  const confirm = async (request: InitConfirmationRequest) => {
    asked.push(request.kind);
    return false;
  };
  const first = await upgrade(root, [], confirm);
  expect(first.code).toBe(0);
  expect(first.stdout).toContain("Reports to the maintainers: off.");
  expect(JSON.parse(await projectJson(root)).report).toBe(false);
  const second = await upgrade(root, [], confirm);
  expect(second.code).toBe(0);
  expect(asked.filter((kind) => kind === "offer-report-consent")).toHaveLength(
    1,
  );
});

test("upgrade --yes and --json never ask", async () => {
  const root = await project();
  const confirm = vi.fn(async (_request: InitConfirmationRequest) => true);
  await upgrade(root, ["--yes"], confirm);
  await upgrade(root, ["--json"], confirm);
  expect(
    confirm.mock.calls.some(
      ([request]) => request.kind === "offer-report-consent",
    ),
  ).toBe(false);
  expect(JSON.parse(await projectJson(root)).report).toBeUndefined();
});

test("the project schema rejects a reportId that is not a UUID", async () => {
  const root = await project();
  const stored = JSON.parse(await projectJson(root));
  expect(projectSchema.safeParse({ ...stored, report: true }).success).toBe(
    true,
  );
  expect(
    projectSchema.safeParse({ ...stored, reportId: "my-project" }).success,
  ).toBe(false);
});
