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
import { PNG } from "pngjs";
import { afterEach, expect, test } from "vitest";
import { gateExit } from "../src/commands/gate-exit.js";
import { DecisionNeeded, DeferredCheck } from "../src/errors.js";
import { gateReceipt } from "../src/receipt/build.js";
import {
  latestReceiptRecord,
  receiptRecordSchema,
  writeReceiptRecord,
} from "../src/receipt/record.js";
import {
  renderReceiptHtml,
  renderReceiptMarkdown,
} from "../src/receipt/render.js";
import { receiptThumbnail } from "../src/receipt/thumbnails.js";
import { pendingDecisionSchema } from "../src/schemas/pending-decision.js";
import { gateOptions, receipt } from "./receipt-support.js";
import { png } from "./verify-support.js";

const directories: string[] = [];
afterEach(async () => {
  for (const d of directories.splice(0))
    await rm(d, { recursive: true, force: true });
});
test("records round-trip, skip corrupt newest, prune to twenty and reject escaping paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "idiom-receipt-"));
  directories.push(root);
  expect(await latestReceiptRecord(root)).toBeUndefined();
  for (let n = 0; n < 22; n++)
    await writeReceiptRecord(
      root,
      receipt(),
      new Map(),
      new Date(2026, 10, 29, 12, 0, n),
    );
  const entries = (await readdir(join(root, ".receipts"))).sort();
  expect(entries).toHaveLength(20);
  await writeFile(
    join(root, ".receipts", entries.at(-1)!, "record.json"),
    "corrupt",
  );
  const latest = await latestReceiptRecord(root);
  expect(latest?.directory).toContain(entries.at(-2)!);
  expect(
    receiptRecordSchema.parse(
      JSON.parse(
        await readFile(join(latest!.directory, "record.json"), "utf8"),
      ),
    ),
  ).toEqual(receipt());
  for (const path of [
    "../bad.png",
    "/bad.png",
    "C:\\bad.png",
    "nested/../../bad.png",
  ])
    expect(() =>
      receiptRecordSchema.parse({
        ...receipt(),
        thumbnails: [
          {
            finding: "f",
            state: "s",
            viewport: "v",
            before: path,
            after: "after.png",
          },
        ],
      }),
    ).toThrow();
});
test("thumbnail crops align at device scale, stay small, and reject offscreen geometry", () => {
  const source = new PNG({ width: 800, height: 800 });
  for (let y = 0; y < 800; y++)
    for (let x = 0; x < 800; x++) {
      const i = (y * 800 + x) * 4;
      source.data[i] = y < 400 ? 255 : 0;
      source.data[i + 2] = y >= 400 ? 255 : 0;
      source.data[i + 3] = 255;
    }
  const crop = PNG.sync.read(
    receiptThumbnail(
      PNG.sync.write(source),
      { x: 40, y: 240, width: 20, height: 20 },
      { width: 400, height: 400, scale: 2 },
    ),
  );
  expect(crop.width).toBeLessThanOrEqual(360);
  expect(crop.height).toBeLessThanOrEqual(270);
  expect(crop.data[2]).toBe(255);
  expect(crop.data[0]).toBe(0);
  expect(() =>
    receiptThumbnail(
      png(),
      { x: -500, y: -500, width: 1, height: 1 },
      { width: 2, height: 2 },
    ),
  ).toThrow();
  const overview = PNG.sync.read(
    receiptThumbnail(png(800, 1600), undefined, { width: 800, height: 600 }),
  );
  expect(overview.width).toBe(360);
  expect(overview.height).toBe(270);
});
const question = pendingDecisionSchema.parse({
  kind: "unruled",
  key: "q",
  fingerprint: "q",
  id: "q",
  flow: "booking",
  runDirectory: "",
  artifact: "",
  question: "Which?",
  coordinates: [],
  evidence: [],
  missingCropEvidence: true,
  citations: [],
  options: [],
});
for (const deferred of [false, true])
  for (const verdict of [false, true])
    for (const blocker of [false, true])
      for (const pending of [false, true])
        for (const policy of ["fail", "warn"] as const)
          test(`gate classifier matches CLI ladder: deferred=${deferred} verdict=${verdict} blocker=${blocker} pending=${pending} ${policy}`, () => {
            const o = gateOptions();
            o.deferredPolicy = policy;
            if (deferred) o.checked[0]!.summary.verdict = "deferred";
            if (verdict)
              o.verdict = {
                kind: "unjudged",
                reason: "No baseline",
                line: "The change was not judged",
                unjudgedFlows: [],
              };
            if (blocker)
              o.checked[0]!.summary.findings.push({
                id: "f",
                severity: "major",
                category: "contrast",
                basis: "measured",
                where: "s/v",
                problem: "Low contrast",
                fix: [],
              });
            if (pending) o.gatedDecisions = [question];
            const r = gateReceipt(o);
            let exit = 0;
            try {
              if (deferred && policy === "fail") throw new DeferredCheck();
              gateExit({
                ...o,
                verdict: o.verdict,
                deferred: policy,
                writeErr: () => {},
              });
            } catch (error) {
              exit =
                error instanceof DeferredCheck
                  ? 3
                  : error instanceof DecisionNeeded
                    ? 4
                    : 1;
            }
            expect(r.gate!.exitCode).toBe(exit);
            if (deferred || verdict) expect(r.outcome).not.toBe("passed");
            expect(renderReceiptMarkdown(r)).toContain("Reason:");
            expect(renderReceiptHtml(r)).toContain("Reason:");
          });
test("never and ungated questions cannot require decisions; honoured counts deduplicate digest sources", () => {
  const o = gateOptions();
  o.failOn = "never";
  o.gatedDecisions = [question];
  expect(gateReceipt(o)).toMatchObject({
    outcome: "passed",
    gate: { exitCode: 0 },
  });
  o.failOn = "major";
  o.gatedDecisions = [];
  o.checked[0]!.summary.decisionNeeded = [question];
  const decision = {
    source: { line: 1, sha256: "a".repeat(64) },
    decision: "reject" as const,
    actor: "human",
    occurrences: [],
  };
  o.digests = [
    { appliedDecisions: [decision] },
    { appliedDecisions: [decision] },
  ];
  expect(gateReceipt(o)).toMatchObject({
    gate: { exitCode: 0 },
    decisions: { rejected: 1, accepted: 0, acknowledged: 0 },
  });
});

test("pre-existing open findings remain visible without changing the gate outcome", () => {
  const o = gateOptions();
  o.checked[0]!.summary.preExistingFindings = [
    {
      id: "known",
      severity: "major",
      category: "contrast",
      basis: "measured",
      where: "editor/phone",
      problem: "Known contrast issue",
      fix: [],
    },
  ];
  const r = gateReceipt(o);
  expect(r).toMatchObject({
    outcome: "passed",
    gate: { exitCode: 0 },
    open: [{ id: "known", problem: "Pre-existing: Known contrast issue" }],
  });
  expect(renderReceiptMarkdown(r)).toContain("Pre-existing:");
});
