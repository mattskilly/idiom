import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { baseFixture, cli, page } from "./support/base-gate-fixture.js";

// A 1×1 grey PNG, stretched into a 60px-tall preview.
const preview =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==";
const cards = (image: boolean) =>
  `<ul aria-label="Sections" style="list-style:none;margin:0;padding:0;width:240px">${Array.from(
    { length: 6 },
    (_, i) =>
      `<li style="display:block;width:240px;margin:0 0 8px;padding:8px;border:1px solid #888;color:#111;background:#fff">${image ? `<img alt="" src="${preview}" style="display:block;width:100%;height:60px;object-fit:cover">` : ""}<span>Section ${i + 1}</span></li>`,
  ).join("")}</ul>`;

test("a preview added to every card asks once; keeping it stops the question", async () => {
  const f = await baseFixture();
  try {
    const detail = '<h1>Detail</h1><p id="a">A</p><p id="b">B</p>';
    await f.write("app/r1/page.tsx", page(detail + cards(false)));
    await f.commit("cards at base");
    const recorded = await cli(f.directory, ["baseline", "record", "site"]);
    expect(recorded.status, recorded.err).toBe(0);
    expect(
      await readFile(join(f.directory, ".idiom/baselines/site.json"), "utf8"),
    ).toContain('"repeatedContainers"');
    await f.commit("retain base");
    await f.git("checkout", "--quiet", "-b", "feature");
    await f.write("app/r1/page.tsx", page(detail + cards(true)));
    await f.commit("previews in every card");

    const asked = await cli(f.directory, ["check", "--gate", "--json"]);
    expect(asked.status, asked.err + asked.out).toBe(4);
    const questions = JSON.parse(asked.out).checks.flatMap(
      (entry: { summary?: { decisionNeeded?: unknown[] } }) =>
        entry.summary?.decisionNeeded ?? [],
    );
    expect(questions).toHaveLength(1);
    const [question] = questions;
    expect(question).toMatchObject({ kind: "repeated-change" });
    for (const text of ["Sections", "ul", "6 of 6", "image"])
      expect(question.question).toContain(text);
    expect(question.evidence.length).toBeGreaterThan(0);
    for (const path of question.evidence) await access(path);

    const kept = await cli(f.directory, [
      "decide",
      "--repeated-change",
      question.id,
      "--keep",
      "--reason",
      "Previews in section cards are the new direction",
    ]);
    expect(kept.status, kept.err).toBe(0);
    const again = await cli(f.directory, ["check", "--gate", "--json"]);
    expect(again.status, again.err + again.out).toBe(0);
  } finally {
    await f.cleanup();
  }
}, 240_000);
