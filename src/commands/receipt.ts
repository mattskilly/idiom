import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PNG } from "pngjs";
import { IdiomError } from "../errors.js";
import { findProjectDirectory, resolveProjectArgument } from "../project.js";
import { latestReceiptRecord } from "../receipt/record.js";
import { renderReceiptHtml, renderReceiptMarkdown } from "../receipt/render.js";
import { pngDataUri } from "../report/html.js";

export async function receiptCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  out?: string | undefined;
}) {
  const projectDirectory = await findProjectDirectory(
    resolveProjectArgument(options.project, options.cwd),
  );
  const latest = await latestReceiptRecord(
    join(projectDirectory, ".idiom", "reports"),
  );
  if (!latest)
    throw new IdiomError(
      "no verify or gate run to make a receipt from; run `idiom verify <flow> --spec <path>` or `idiom check --gate` first",
    );
  const { record, directory } = latest;
  const images = new Map<string, string>();
  record.thumbnails = (
    await Promise.all(
      record.thumbnails.map(async (t) => {
        try {
          for (const name of [t.before, t.after]) {
            const bytes = await readFile(join(directory, name));
            PNG.sync.read(bytes);
            images.set(name, pngDataUri(bytes));
          }
          return t;
        } catch {
          record.notes.push(
            `Before/after evidence unavailable for ${t.finding} in ${t.state}/${t.viewport}`,
          );
          return undefined;
        }
      }),
    )
  ).filter((t) => t !== undefined);
  const output = resolve(projectDirectory, options.out ?? ".idiom/receipt");
  await mkdir(output, { recursive: true });
  const markdownPath = join(output, "receipt.md"),
    htmlPath = join(output, "receipt.html");
  for (const [path, content] of [
    [markdownPath, renderReceiptMarkdown(record)],
    [htmlPath, renderReceiptHtml(record, images)],
  ]) {
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, content!);
      await rename(temp, path!);
    } finally {
      await rm(temp, { force: true });
    }
  }
  return {
    flows: record.flows.map((f) => f.flow),
    kind: record.kind,
    outcome: record.outcome,
    createdAt: record.createdAt,
    markdownPath,
    htmlPath,
  };
}
