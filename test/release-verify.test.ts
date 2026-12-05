import { describe, expect, test } from "vitest";
// @ts-expect-error The release helpers are plain Node ESM without declarations.
import * as lib from "../scripts/release-verify-lib.mjs";

const X = "9.9.9";
const SHA = "a".repeat(40);
const TARBALL = Buffer.from("the release tarball");

type Overrides = {
  latest?: string;
  integrity?: string;
  versionTxt?: string;
  readme?: string;
  recordStatus?: number;
  httpFails?: string;
};

function stubs(o: Overrides = {}) {
  const execs: string[][] = [];
  const http = async (url: string) => {
    if (o.httpFails && url.endsWith(o.httpFails)) throw new Error("offline");
    const body = (text: string) => ({ status: 200, body: Buffer.from(text) });
    if (url === lib.assetUrl(X)) return { status: 200, body: TARBALL };
    if (url.endsWith("/version.txt")) return body(`${o.versionTxt ?? SHA}\n`);
    if (url === `${lib.SITE}/`)
      return body(`<meta name="idiom-source" content="${SHA}"> v${X}`);
    if (url.startsWith(lib.SITE)) return body(`For Idiom v${X}`);
    if (url.endsWith("/README.md")) return body(o.readme ?? `idiom@${X}`);
    return body(`"version": "${X}"`);
  };
  const exec = async (cmd: string, args: string[]) => {
    execs.push([cmd, ...args]);
    const out = (stdout: string) => ({ status: 0, stdout });
    const line = [cmd, ...args].join(" ");
    if (line.includes("dist-tags"))
      return out(JSON.stringify({ latest: o.latest ?? X }));
    if (line.includes("dist.integrity"))
      return out(o.integrity ?? lib.integrityOf(TARBALL));
    if (cmd === "npx") return out(`${X} (abc1234) · interface 1\n`);
    if (line.includes("release list"))
      return out(JSON.stringify([{ tagName: `v${X}`, isLatest: true }]));
    if (line.includes(`--repo ${lib.PUBLIC_REPO} --json assets`))
      return out(JSON.stringify({ assets: [{ name: lib.assetName(X) }] }));
    if (line.includes("release view")) return out(`v${X}\n`);
    if (cmd === "git") return out(`${SHA}\n`);
    if (cmd === "bun") return { status: o.recordStatus ?? 0, stdout: "" };
    return { status: 1, stdout: "" };
  };
  return { http, exec, execs };
}

type Row = { surface: string; ok: boolean };
const failing = (rows: Row[]) =>
  rows.filter((row) => !row.ok).map((row) => row.surface);

describe("release:verify", () => {
  test("every surface and record passes", async () => {
    const { http, exec } = stubs();
    const { rows, exitCode } = await lib.verifyRelease({
      version: X,
      http,
      exec,
    });
    expect(failing(rows)).toEqual([]);
    expect(exitCode).toBe(0);
    const table = lib.formatTable(rows);
    for (const surface of [
      "Workshop GitHub",
      "Public GitHub",
      "Public README",
      "Plugin and registry manifests",
      "npm latest",
      "npm integrity",
      "npx",
      "idiom.build production commit",
      "idiom.build pages",
      "First-run record",
      "Build-setup record",
      "Partner-kit record",
    ])
      expect(table).toContain(surface);
  });

  test.each<[Overrides, string[]]>([
    [{ latest: "9.9.8" }, ["npm latest"]],
    [{ integrity: "sha512-other" }, ["npm integrity"]],
    [{ versionTxt: "b".repeat(40) }, ["idiom.build production commit"]],
    [{ readme: "idiom@9.9.8" }, ["Public README"]],
    [
      { recordStatus: 1 },
      ["First-run record", "Build-setup record", "Partner-kit record"],
    ],
    [{ httpFails: "/llms.txt" }, ["idiom.build pages"]],
  ])("a mismatch fails only its row: %o", async (overrides, surfaces) => {
    const { http, exec } = stubs(overrides);
    const { rows, exitCode } = await lib.verifyRelease({
      version: X,
      http,
      exec,
    });
    expect(failing(rows)).toEqual(surfaces);
    expect(exitCode).toBe(1);
  });

  test("records are skippable, and a model key reaches check:pipelines", async () => {
    const skipped = stubs();
    await lib.verifyRelease({ version: X, ...skipped, records: false });
    expect(skipped.execs.some(([cmd]) => cmd === "bun")).toBe(false);

    const keyed = stubs();
    await lib.verifyRelease({
      version: X,
      ...keyed,
      env: { CODEX_API_KEY: "k" },
    });
    expect(keyed.execs).toContainEqual([
      "bun",
      "run",
      "check:pipelines",
      "--version",
      X,
      "--model-key-env",
    ]);
  });
});
