import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { commonStateDirectory } from "../src/baseline/base-cache.js";
import { latestReceiptRecord } from "../src/receipt/record.js";
import { baseFixture, cli, page } from "./support/base-gate-fixture.js";

for (const producer of ["base-capture", "advance"] as const)
  test(`${producer} supplies historical before pixels to fresh and warm-cache gate receipts`, async () => {
    const f = await baseFixture();
    try {
      expect(
        (await cli(f.directory, ["baseline", "record", "site"])).status,
      ).toBe(0);
      await f.commit("record clean baseline");
      const body = (tracking: string) =>
        page(
          `<h1>Home</h1><button style="font-size:13px;letter-spacing:${tracking}">Save</button>`,
        );
      await f.write("app/r0/page.tsx", body("-1px"));
      await f.commit("main has compressed interface text");
      if (producer === "advance") {
        const advanced = await cli(f.directory, [
          "baseline",
          "advance",
          "site",
          "--target",
          "HEAD",
        ]);
        expect(advanced.status, advanced.err).toBe(0);
      }
      await f.git("checkout", "--quiet", "-b", "repair");
      await f.write("app/r0/page.tsx", body("normal"));
      await f.commit("repair tracking");
      let beforeImage: string | undefined;
      for (let n = 0; n < 2; n++) {
        const gated = await cli(f.directory, ["check", "--gate", "--json"]);
        expect(gated.status, gated.err).toBe(0);
        const json = JSON.parse(gated.out);
        expect(json.gate.comparisons.site.mode).toBe(
          producer === "base-capture" && n === 0
            ? "base-capture"
            : "base-cache",
        );
        expect(json.checks[0].summary.fixed).toContainEqual(
          expect.objectContaining({ rule: "idiom:negative-spacing" }),
        );
        const latest = await latestReceiptRecord(
          join(f.directory, ".idiom/reports"),
        );
        const pair = latest?.record.thumbnails.find(
          (t) => t.finding === "idiom:negative-spacing",
        );
        expect(pair).toBeDefined();
        const before = await readFile(join(latest!.directory, pair!.before)),
          after = await readFile(join(latest!.directory, pair!.after));
        expect(before.equals(after)).toBe(false);
        if (n === 0) beforeImage = before.toString("base64");
        else expect(before.toString("base64")).toBe(beforeImage);
      }
      // Only the receipt owns these final crops now; base worktrees are already gone.
      await rm(join(f.directory, ".idiom/baselines"), {
        recursive: true,
        force: true,
      });
      await rm(await commonStateDirectory(f.directory, "receipt-evidence"), {
        recursive: true,
      });
      const rendered = await cli(f.directory, ["receipt", "--json"]);
      expect(rendered.status, rendered.err).toBe(0);
      const html = await readFile(JSON.parse(rendered.out).htmlPath, "utf8");
      expect(html).toContain(beforeImage);
      expect(
        html.match(/src="data:image\/png;base64,/g)?.length,
      ).toBeGreaterThanOrEqual(2);
    } finally {
      await f.cleanup();
    }
  }, 180_000);
