import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";

const localPath = z
  .string()
  .min(1)
  .refine(
    (p) =>
      !isAbsolute(p) &&
      !/^[A-Za-z]:/.test(p) &&
      !p.includes("\\") &&
      !p.split("/").includes(".."),
  );
const finding = z
  .object({
    id: z.string().optional(),
    rule: z.string().optional(),
    severity: z.string(),
    state: z.string(),
    viewport: z.string(),
    colorScheme: z.string().optional(),
    problem: z.string(),
  })
  .strict();
export const receiptRecordSchema = z
  .object({
    version: z.literal(1),
    kind: z.enum(["verify", "gate"]),
    createdAt: z.iso.datetime(),
    idiomVersion: z.string(),
    app: z.string().optional(),
    commit: z.string().optional(),
    outcome: z.enum([
      "passed",
      "failed",
      "no-findings",
      "not-judged",
      "deferred",
      "decision-needed",
    ]),
    outcomeReason: z.string(),
    flows: z.array(
      z
        .object({
          flow: z.string(),
          states: z.array(z.string()),
          viewports: z.array(z.string()),
          colorSchemes: z.array(z.string()),
          tuples: z
            .object({
              covered: z.number().int().nonnegative(),
              selected: z.number().int().nonnegative(),
            })
            .strict(),
        })
        .strict(),
    ),
    rules: z.array(z.string()),
    fixed: z.array(finding),
    open: z.array(finding),
    notes: z.array(z.string()),
    decisions: z
      .object({
        accepted: z.number(),
        rejected: z.number(),
        acknowledged: z.number(),
      })
      .strict()
      .optional(),
    gate: z
      .object({
        base: z.string(),
        failOn: z.string(),
        skippedWork: z.number(),
        deferredPolicy: z.enum(["fail", "warn"]),
        exitCode: z.union([
          z.literal(0),
          z.literal(1),
          z.literal(3),
          z.literal(4),
        ]),
      })
      .strict()
      .optional(),
    thumbnails: z.array(
      z
        .object({
          finding: z.string(),
          state: z.string(),
          viewport: z.string(),
          colorScheme: z.string().optional(),
          overview: z.boolean().optional(),
          before: localPath,
          after: localPath,
        })
        .strict(),
    ),
  })
  .strict();
export type ReceiptRecord = z.infer<typeof receiptRecordSchema>;
const recordName =
  /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(verify|gate)-[a-f0-9-]+$/;
async function names(root: string) {
  try {
    return (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && recordName.test(e.name))
      .map((e) => e.name)
      .sort()
      .reverse();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
export async function writeReceiptRecord(
  reportsRoot: string,
  record: ReceiptRecord,
  thumbnails = new Map<string, Buffer>(),
  now = new Date(),
) {
  const parsed = receiptRecordSchema.parse(record);
  const root = join(reportsRoot, ".receipts");
  await mkdir(root, { recursive: true });
  const id = randomUUID();
  const staging = join(root, `.staging-${id}`);
  const target = join(
    root,
    `${now.toISOString().replaceAll(":", "-").replace(".", "-")}-${record.kind}-${id}`,
  );
  await mkdir(staging);
  try {
    for (const [path, bytes] of thumbnails) {
      localPath.parse(path);
      await mkdir(dirname(join(staging, path)), { recursive: true });
      await writeFile(join(staging, path), bytes);
    }
    await writeFile(
      join(staging, "record.json"),
      `${JSON.stringify(parsed, null, 2)}\n`,
    );
    await rename(staging, target);
    for (const name of (await names(root)).slice(20))
      await rm(join(root, name), { recursive: true, force: true });
    return target;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
export async function latestReceiptRecord(reportsRoot: string) {
  const root = join(reportsRoot, ".receipts");
  for (const name of await names(root)) {
    const directory = join(root, name);
    try {
      return {
        directory,
        record: receiptRecordSchema.parse(
          JSON.parse(await readFile(join(directory, "record.json"), "utf8")),
        ),
      };
    } catch {
      /* A damaged newest record must not hide an older usable one. */
    }
  }
  return undefined;
}
