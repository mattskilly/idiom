import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { composeBaseRecord } from "../src/baseline/base.js";
import {
  baseCachePath,
  commonStateDirectory,
  readBaseCache,
  writeBaseCacheRecord,
} from "../src/baseline/base-cache.js";
import { buildBaselineRecord, recordBaseline } from "../src/baseline/record.js";
import { baselineRecordSchema } from "../src/baseline/schema.js";
import {
  readBaselineFile,
  writeBaselineRecord,
} from "../src/baseline/store.js";
import { checkWithReview } from "../src/commands/check.js";
import { receiptCommand } from "../src/commands/receipt.js";
import {
  baselineEvidenceSchema,
  readBaselineEvidence,
  retainTupleEvidence,
  writeBaselineEvidence,
} from "../src/receipt/baseline-evidence.js";
import { recordGateReceipt } from "../src/receipt/build.js";
import { latestReceiptRecord } from "../src/receipt/record.js";
import { validateProject } from "../src/validation.js";
import {
  baselineProject,
  commit,
  storedBaselineRun,
} from "./baseline-support.js";
import { gateOptions } from "./receipt-support.js";
import { artifactV2, png, v2Element } from "./verify-support.js";

const directories: string[] = [];
afterEach(async () => {
  for (const d of directories.splice(0))
    await rm(d, { recursive: true, force: true });
});

test("immutable evidence validates its hash and PNG, and concurrent identical writers agree", async () => {
  const p = await baselineProject();
  directories.push(p.project);
  const evidence = baselineEvidenceSchema.parse({
    version: 1,
    flow: "studio",
    coordinate: "editor/desktop",
    commit: p.commit,
    configHash: `sha256:${"a".repeat(64)}`,
    engine: "test",
    entries: [
      {
        fingerprint: "abc",
        aliases: [],
        png: png(10, 10).toString("base64"),
        overview: true,
        width: 800,
        height: 600,
        padding: 24,
        maxWidth: 360,
        maxHeight: 270,
      },
    ],
  });
  const hashes = await Promise.all(
    Array.from({ length: 4 }, () => writeBaselineEvidence(p.project, evidence)),
  );
  expect(new Set(hashes).size).toBe(1);
  expect(await readBaselineEvidence(p.project, hashes[0]!)).toEqual(evidence);
  const path = join(
    await commonStateDirectory(p.project, "receipt-evidence"),
    `${hashes[0]}.json`,
  );
  const bytes = await readFile(path, "utf8");
  expect(bytes).not.toContain(p.project);
  expect(bytes).not.toContain("/Users/");
  await writeFile(path, bytes.replace("editor/desktop", "other/desktop"));
  expect(await readBaselineEvidence(p.project, hashes[0]!)).toBeUndefined();
  await expect(
    writeBaselineEvidence(p.project, {
      ...evidence,
      entries: [{ ...evidence.entries[0]!, png: "invalid" }],
    }),
  ).rejects.toThrow();
});

test("real baseline fixes keep their paired pixels after source deletion and preserve tuple references through composition/cache/store", async () => {
  const p = await baselineProject({ states: ["editor", "other"] });
  directories.push(p.project);
  const before = await storedBaselineRun(p.project, "historical", p.commit, [
    {
      state: "editor",
      mismatches: [{ kind: "selector-present", expected: "#gone" }],
    },
    {
      state: "other",
      mismatches: [{ kind: "selector-present", expected: "#other-gone" }],
    },
  ]);
  const validated = await validateProject({
    project: p.project,
    flow: "studio",
  });
  const flow = validated.flows[0]!.flow;
  const built = await buildBaselineRecord({
    validated,
    flow,
    runDirectory: before,
  });
  expect(
    built.record.tuples.every((t) =>
      /^[a-f0-9]{64}$/.test(t.receiptEvidence ?? ""),
    ),
  ).toBe(true);
  expect(new Set(built.record.tuples.map((t) => t.receiptEvidence)).size).toBe(
    2,
  );
  expect(
    baselineRecordSchema.parse({
      ...built.record,
      tuples: built.record.tuples.map(({ receiptEvidence: _ref, ...t }) => t),
    }).tuples[0]?.receiptEvidence,
  ).toBeUndefined();
  const mixed = composeBaseRecord(p.commit, [
    { ...built.record, tuples: [built.record.tuples[0]!] },
    { ...built.record, tuples: [built.record.tuples[1]!] },
  ]);
  expect(mixed.tuples.map((t) => t.receiptEvidence)).toEqual(
    built.record.tuples.map((t) => t.receiptEvidence),
  );
  const path = await baseCachePath(p.project, "studio");
  await writeBaseCacheRecord(path, "studio", {
    ...mixed,
    tuples: [mixed.tuples[0]!],
  });
  await writeBaseCacheRecord(path, "studio", {
    ...mixed,
    tuples: [mixed.tuples[1]!],
  });
  expect(
    (await readBaseCache(path, "studio"))[0]?.tuples.map(
      (t) => t.receiptEvidence,
    ),
  ).toEqual(mixed.tuples.map((t) => t.receiptEvidence));
  const stored = await recordBaseline({
    validated,
    flow,
    runDirectory: before,
  });
  expect(
    (await readBaselineFile(stored.path))?.records[0]?.tuples.map(
      (t) => t.receiptEvidence,
    ),
  ).toEqual(mixed.tuples.map((t) => t.receiptEvidence));
  const head = await commit(p.project, "record baseline");
  const after = await storedBaselineRun(p.project, "current", head, [
    { state: "editor" },
    { state: "other" },
  ]);
  const checked = await checkWithReview({
    project: p.project,
    flow: "studio",
    from: "current",
    sinceBaseline: true,
  });
  expect(checked.summary.fixed).toHaveLength(2);
  const original = checked.review.receiptBaseline!;
  const options = {
    ...gateOptions(),
    checked: [{ flow: "studio", ...checked }],
    gated: [{ flow: "studio", ...checked }],
    projectDirectory: p.project,
  };
  const reportRoot = join(p.project, ".idiom/reports");
  const fixed = checked.summary.fixed!;
  checked.summary.fixed = [{ ...fixed[0]!, fingerprint: "unrelated" }];
  await recordGateReceipt(options);
  expect((await latestReceiptRecord(reportRoot))?.record).toMatchObject({
    thumbnails: [],
    notes: expect.arrayContaining([
      expect.stringContaining("Before evidence unavailable"),
    ]),
  });
  checked.summary.fixed = fixed;
  // Composition/re-anchoring changes the enclosing record, never the crop's provenance.
  checked.review.receiptBaseline = {
    ...original,
    commit: "b".repeat(40),
    configHash: `sha256:${"b".repeat(64)}`,
  };
  await recordGateReceipt(options);
  expect(
    (await latestReceiptRecord(reportRoot))?.record.thumbnails,
  ).toHaveLength(2);
  checked.review.receiptBaseline = {
    ...original,
    tuples: original.tuples.map(({ receiptEvidence: _ref, ...t }) => t),
  };
  await recordGateReceipt(options);
  expect(
    (await latestReceiptRecord(reportRoot))?.record.thumbnails,
  ).toHaveLength(2);
  await rm(before, { recursive: true });
  await recordGateReceipt(options);
  expect((await latestReceiptRecord(reportRoot))?.record).toMatchObject({
    thumbnails: [],
    notes: expect.arrayContaining([
      expect.stringContaining("Before evidence unavailable"),
    ]),
  });
  checked.review.receiptBaseline = original;
  await recordGateReceipt(options);
  const latest = await latestReceiptRecord(join(p.project, ".idiom/reports"));
  expect(latest?.record.thumbnails).toHaveLength(2);
  await rm(after, { recursive: true });
  await rm(stored.path);
  await rm(await commonStateDirectory(p.project, "receipt-evidence"), {
    recursive: true,
  });
  const result = await receiptCommand({ project: p.project });
  const html = await readFile(result.htmlPath, "utf8");
  expect(html.match(/src="data:image\/png;base64,/g)).toHaveLength(4);
});

test("evidence retention failure never prevents the normal baseline", async () => {
  const p = await baselineProject();
  directories.push(p.project);
  const source = await storedBaselineRun(p.project, "before", p.commit, [
    { mismatches: [{ kind: "selector-present", expected: "#gone" }] },
  ]);
  const root = await commonStateDirectory(p.project, "receipt-evidence");
  await mkdir(join(root, ".."), { recursive: true });
  await writeFile(root, "unwritable cache");
  const validated = await validateProject({
    project: p.project,
    flow: "studio",
  });
  const result = await buildBaselineRecord({
    validated,
    flow: validated.flows[0]!.flow,
    runDirectory: source,
  });
  expect(result.record.tuples[0]?.findings).toHaveLength(1);
  expect(result.record.tuples[0]?.receiptEvidence).toBeUndefined();
});

test("a crop below the saved screenshot does not discard other historical finding images", async () => {
  const p = await baselineProject();
  directories.push(p.project);
  const source = await mkdtemp(join(tmpdir(), "idiom-cropped-source-"));
  directories.push(source);
  await writeFile(join(source, "screenshot.png"), png(800, 600));
  const fingerprint = {
    fingerprint: "abc",
    aliases: [],
    category: "contrast" as const,
    severity: "major" as const,
    rule: "idiom:contrast",
    selector: "main",
  };
  const hash = await retainTupleEvidence({
    projectDirectory: p.project,
    flow: "studio",
    runDirectory: source,
    record: { commit: p.commit, configHash: `sha256:${"a".repeat(64)}` },
    baseline: {
      state: "editor",
      viewport: "desktop",
      findings: [
        fingerprint,
        { ...fingerprint, fingerprint: "def", selector: "#below" },
      ],
    },
    tuple: {
      flow: "studio",
      state: "editor",
      viewport: "desktop",
      width: 800,
      height: 600,
      metadataPath: "metadata.json",
      screenshotPath: "screenshot.png",
      artifactPaths: [],
      commit: p.commit,
      createdAt: new Date().toISOString(),
      console: [],
      mismatches: [],
      observations: artifactV2("visible", [
        v2Element({
          selector: "#below",
          tag: "p",
          path: "html[0]/body[0]/p[0]",
          y: 50000,
        }),
      ]),
    },
  });
  expect(hash).toBeDefined();
  expect(
    (await readBaselineEvidence(p.project, hash!))?.entries.map(
      (e) => e.fingerprint,
    ),
  ).toEqual(["abc"]);
});
