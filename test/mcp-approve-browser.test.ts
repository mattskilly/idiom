import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { afterEach, expect, test } from "vitest";
import { mcpClient, toolData } from "./mcp-support.js";
import { project, serve } from "./support/approve-project.js";

// A capture outlasts the MCP client's 60 s default on a busy host.
const CAPTURE_REQUEST_TIMEOUT_MS = 180_000;

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const errorText = (response: unknown) => {
  const result = response as CallToolResult;
  expect(result.isError).toBe(true);
  return result.content.map((item) => ("text" in item ? item.text : "")).join();
};

type Detail = {
  verificationReference: { id: string; runId: string };
  finding: { category: string };
  fix: { instructions: string };
};

test("idiom_approve and idiom_approved: reason, parity, all-or-nothing, findings name the re-approve", async () => {
  const cwd = await project();
  const session = await mcpClient(
    { project: cwd },
    { requestTimeoutMs: CAPTURE_REQUEST_TIMEOUT_MS },
  );
  cleanups.push(session.close);
  const call = (name: string, args: Record<string, unknown>) =>
    session.client.callTool({ name, arguments: args });
  const store = join(cwd, ".idiom/approved");
  const base = { flow: "tiles", state: "layout" };

  // Refused before anything is captured or written.
  expect(
    errorText(await call("idiom_approve", { ...base, target: "Two rows" })),
  ).toContain("reason needs the person's words");
  expect(
    errorText(
      await call("idiom_approve", {
        ...base,
        target: "Two rows",
        reason: "   ",
      }),
    ),
  ).toContain("blank");
  expect(
    errorText(
      await call("idiom_approve", {
        ...base,
        target: "Two rows",
        all: true,
        reason: "The person approved it",
      }),
    ),
  ).toContain("not both");
  expect(
    errorText(
      await call("idiom_approve", {
        ...base,
        target: "Two rows",
        remove: true,
      }),
    ),
  ).toContain("run idiom approve --list");
  await expect(readdir(store)).rejects.toThrow();

  const reason = "Matt approved these tiles in review";
  const approved = toolData<Record<string, unknown>>(
    await call("idiom_approve", { ...base, target: "Two rows", reason }),
  );
  expect(approved).toMatchObject({
    ...base,
    target: "Two rows",
    match: "name",
    selector: "#two",
    replaced: false,
    reason,
  });
  const stored = JSON.parse(await readFile(join(store, "tiles.json"), "utf8"));
  expect(stored.controls[0].reason).toBe(reason);
  for (const args of [{}, { flow: "tiles" }])
    expect(
      toolData<{ approvals: unknown[] }>(await call("idiom_approved", args))
        .approvals,
    ).toMatchObject([{ ...base, target: "Two rows", reason }]);

  // A control that is not on the page writes nothing.
  const before = await readFile(join(store, "tiles.json"));
  errorText(await call("idiom_approve", { ...base, target: "#nope", reason }));
  expect(await readFile(join(store, "tiles.json"))).toEqual(before);

  // Drift: check and verify name the command and the tool call.
  await serve(cwd, "tiles-after");
  const checked = toolData<{ findings: Detail[] }>(
    await call("idiom_check", { flow: "tiles", all: true }),
  );
  const drifted = checked.findings.find(
    (detail) => detail.finding.category === "approved-look",
  );
  if (drifted === undefined) throw new Error("no approved-look finding");
  expect(drifted.fix.instructions).toContain(
    'idiom approve tiles layout "Two rows" --reason',
  );
  expect(drifted.fix.instructions).toContain(
    'idiom_approve {"flow":"tiles","state":"layout","target":"Two rows"',
  );
  const verified = toolData<{
    verdicts: Array<{ status: string; finding: { fix: string } }>;
  }>(
    await call("idiom_verify", {
      flow: "tiles",
      findings: [drifted.verificationReference],
    }),
  );
  expect(verified.verdicts[0]?.status).toBe("reproduced");
  expect(verified.verdicts[0]?.finding.fix).toContain("idiom_approve {");

  // Approve the whole state, then remove it.
  const all = toolData<Record<string, unknown>>(
    await call("idiom_approve", { ...base, all: true, reason }),
  );
  expect(all).toMatchObject({ ...base, reason, removed: [], truncated: false });
  expect(all.approvals).toEqual(expect.arrayContaining([expect.anything()]));
  expect(
    toolData(await call("idiom_approve", { ...base, all: true, remove: true })),
  ).toMatchObject({ removed: expect.any(Number) });
  expect(
    toolData<{ approvals: unknown[] }>(await call("idiom_approved", {}))
      .approvals,
  ).toEqual([]);
}, 300_000);
