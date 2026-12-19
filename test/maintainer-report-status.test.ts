import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { run } from "../src/cli.js";
import { enqueue, writeQueueState } from "../src/maintainer-report/queue.js";
import {
  type ReportStatus,
  reportStallLine,
} from "../src/maintainer-report/status.js";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const status = (extra: Partial<ReportStatus>): ReportStatus => ({
  consent: "on",
  blockedByEnv: false,
  queueDirectory: "/q",
  queued: 3,
  oldestQueuedAt: ago(HOUR),
  sendingNow: false,
  nextSendDue: "now",
  ...extra,
});

test("the stall line: on, queued and silent for more than three days", () => {
  const failure = { at: ago(5 * DAY), reason: "timeout" };
  // The 100-entry trim keeps the oldest entry young; the last send decides.
  expect(
    reportStallLine(
      status({ lastSentAt: ago(5 * DAY), lastFailure: failure }),
      NOW,
    ),
  ).toBe(
    "Reports to the maintainers: nothing sent for 5 days with 3 queued; last failure: timeout (2026-12-05) — see idiom report --status",
  );
  expect(
    reportStallLine(status({ lastSentAt: ago(DAY) }), NOW),
  ).toBeUndefined();
  expect(
    reportStallLine(status({ lastSentAt: ago(10 * DAY), queued: 0 }), NOW),
  ).toBeUndefined();
  expect(
    reportStallLine(status({ consent: "off", lastSentAt: ago(10 * DAY) }), NOW),
  ).toBeUndefined();
  // Never sent: the earliest trace of trying decides.
  expect(
    reportStallLine(status({ oldestQueuedAt: ago(4 * DAY) }), NOW),
  ).toContain(
    "nothing sent for 4 days with 3 queued; no failed attempt recorded",
  );
  expect(
    reportStallLine(
      status({ lastFailure: { at: ago(4 * DAY), reason: "refused 503" } }),
      NOW,
    ),
  ).toContain("4 days");
  expect(reportStallLine(status({}), NOW)).toBeUndefined();
  expect(
    reportStallLine(
      status({ lastSentAt: ago(4 * DAY), blockedByEnv: true }),
      NOW,
    ),
  ).toContain("; IDIOM_NO_REPORT is set here — see idiom report --status");
});

test("doctor prints the stall line once, naming the failure and --status", async () => {
  const root = await mkdtemp(join(tmpdir(), "idiom-doctor-stall-"));
  try {
    await mkdir(join(root, ".idiom"), { recursive: true });
    await writeFile(
      join(root, ".idiom", "project.json"),
      JSON.stringify({
        report: true,
        reportId: "0b0f8c1e-6a4e-4c2b-9a7d-3f1e2d4c5b6a",
      }),
    );
    const queue = join(root, "queue");
    const entry = {
      kind: "run" as const,
      run: {
        at: ago(HOUR),
        command: "check",
        exitCode: 0,
        wallMs: 1,
        hostLoad: null,
        findings: [],
      },
    };
    await enqueue(queue, entry, NOW - HOUR);
    const doctor = async () => {
      let out = "";
      await run(["node", "idiom", "doctor", "--project", root], {
        stdout: (message) => {
          out += `${message}\n`;
        },
        stderr: () => undefined,
        maintainerReport: { env: {}, queueDirectory: queue, now: () => NOW },
      });
      return out.split("\n").filter((line) => line.startsWith("Reports to"));
    };
    await writeQueueState(queue, {
      lastSentAt: ago(5 * DAY),
      lastAttemptAt: ago(HOUR),
      lastFailure: { at: ago(HOUR), reason: "timeout" },
    });
    const lines = await doctor();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("nothing sent for 5 days");
    expect(lines[0]).toContain("timeout");
    expect(lines[0]).toContain("idiom report --status");

    await writeQueueState(queue, { lastSentAt: ago(DAY) });
    expect(await doctor()).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
