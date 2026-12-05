import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { baseFixture, cli, page } from "./support/base-gate-fixture.js";

const detail = '<h1>Detail</h1><p id="a">A</p><p id="b">B</p>';

test("check --gate compares each state's accessibility tree with the recorded baseline", async () => {
  const f = await baseFixture();
  try {
    await f.write(
      "app/r1/page.tsx",
      page(`${detail}<button type="button">Save</button>`),
    );
    await f.commit("save button at base");
    const recorded = await cli(f.directory, ["baseline", "record", "site"]);
    expect(recorded.status, recorded.err).toBe(0);
    expect(
      await readFile(join(f.directory, ".idiom/baselines/site.json"), "utf8"),
    ).toContain('"a11yTree"');
    await f.commit("record baseline");
    await f.git("checkout", "--quiet", "-b", "feature");
    await f.write(
      "app/r1/page.tsx",
      page(
        `${detail}<button type="button"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 2h12v12H2z"/></svg></button>`,
      ),
    );
    await f.commit("icon-only save");

    const gated = await cli(f.directory, ["check", "--gate", "--json"]);
    // The interaction contract also reads the nameless button as a removed
    // "Save" (unjudged, exit 3); either way the gate does not pass.
    expect(gated.status, gated.err + gated.out).not.toBe(0);
    const found = JSON.parse(gated.out)
      .checks.flatMap(
        (entry: { summary?: { findings?: unknown[] } }) =>
          entry.summary?.findings ?? [],
      )
      .filter(
        (finding: { rule?: string }) =>
          finding.rule === "idiom:a11y-tree-change",
      );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "major" });
    expect(JSON.stringify(found[0])).toContain(
      'button \\"Save\\" → button \\"\\"',
    );
  } finally {
    await f.cleanup();
  }
}, 240_000);
