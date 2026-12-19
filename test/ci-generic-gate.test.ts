import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vitest";
import { run } from "../src/cli.js";
import { baseFixture, cli, page } from "./support/base-gate-fixture.js";

const built = resolve(import.meta.dirname, "../build/cli.js");
const body = (color: string) =>
  page(`<h1>Home</h1><p style="color:${color}">Opening hours</p>`);

/** Runs the committed script as a CI would, with Idiom already on PATH. */
function script(directory: string, bin: string) {
  return new Promise<{ status: number; out: string; err: string }>(
    (resolveRun) => {
      execFile(
        "sh",
        ["scripts/idiom-ci.sh"],
        {
          cwd: directory,
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            IDIOM_CI_SKIP_INSTALL: "1",
          },
          maxBuffer: 16 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          const status =
            error === null ? 0 : ((error as { code?: number }).code ?? -1);
          resolveRun({ status, out: stdout, err: stderr });
        },
      );
    },
  );
}

test("the generic script fails on a planted regression, passes after the fix, and summarizes each run", async () => {
  const f = await baseFixture();
  const bin = await mkdtemp(join(tmpdir(), "idiom-ci-bin-"));
  const restore = () =>
    f.git("checkout", "--", ".idiom/finding-names.json").catch(() => undefined);
  try {
    await writeFile(
      join(bin, "idiom"),
      `#!/bin/sh\nexec "${process.execPath}" "${built}" "$@"\n`,
      { mode: 0o755 },
    );
    const written = await cli(f.directory, [
      "init",
      "--ci",
      "generic",
      "--yes",
    ]);
    expect(written.status, written.err).toBe(0);
    await f.write("app/r0/page.tsx", body("#222"));
    await f.commit("ci recipe and readable copy");
    const recorded = await cli(f.directory, ["baseline", "record", "site"]);
    expect(recorded.status, recorded.err).toBe(0);
    await f.commit("record the baseline");
    await f.git("checkout", "--quiet", "-b", "feature");
    await f.write("app/r0/page.tsx", body("#ccc"));
    await f.commit("lighten the copy");

    const summaryPath = join(f.directory, ".idiom/reports/summary.md");
    const failed = await script(f.directory, bin);
    await restore();
    expect(failed.status, failed.err).toBe(1);
    const summary = await readFile(summaryPath, "utf8");
    expect(summary).toContain("## Idiom design check: Failed");
    expect(failed.out).toContain("## Idiom design check: Failed");
    expect(summary).toContain("`contrast`");
    const crop = /\]\(([^)]+\.png)\)/.exec(summary)?.[1];
    expect(crop).toBeDefined();
    await access(join(dirname(summaryPath), decodeURI(crop as string)));

    // In process, from the repository root as a CI job runs it.
    const err: string[] = [];
    const linked = {
      status: await run(
        [
          "node",
          "idiom",
          "check",
          "--gate",
          "--summary-md",
          "out/s.md",
          "--artifact-url",
          "https://ci.example/artifacts/file",
        ],
        {
          cwd: f.directory,
          stdout: () => undefined,
          stderr: (value) => err.push(value),
        },
      ),
      err: err.join(""),
    };
    await restore();
    expect(linked.status, linked.err).toBe(1);
    expect(await readFile(join(f.directory, "out/s.md"), "utf8")).toMatch(
      /\]\(https:\/\/ci\.example\/artifacts\/file\/\.idiom\/reports\/[^)]+\.png\)/,
    );
    await rm(join(f.directory, "out"), { recursive: true });

    await f.write("app/r0/page.tsx", body("#222"));
    await f.commit("restore the contrast");
    const passed = await script(f.directory, bin);
    await restore();
    expect(passed.status, passed.err).toBe(0);
    expect(await readFile(summaryPath, "utf8")).toContain(
      "## Idiom design check: Passed",
    );

    await f.write("README.md", "Docs only.\n");
    await f.commit("docs only");
    const skipped = await script(f.directory, bin);
    await restore();
    expect(skipped.status, skipped.err).toBe(0);
    const skipSummary = await readFile(summaryPath, "utf8");
    expect(skipSummary).toContain("## Idiom design check: Passed");
    expect(skipSummary).toContain("Nothing was captured.");
  } finally {
    await rm(bin, { recursive: true, force: true });
    await f.cleanup();
  }
}, 240_000);
