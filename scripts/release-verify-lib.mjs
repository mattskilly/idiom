// Pure helpers for `bun run release:verify` (scripts/release-verify.mjs): the
// docs/releases.md "Done when" surfaces as rows. Network and processes come in
// through injected `http(url)` -> { status, body: Buffer } and
// `exec(cmd, args, options)` -> { status, stdout }, so tests stub both.

import { createHash } from "node:crypto";

export const PACKAGE = "@mattskilly/idiom";
export const WORKSHOP_REPO = "mattskilly/idiom-dev";
export const PUBLIC_REPO = "mattskilly/idiom";
export const SITE = "https://idiom.build";
export const RAW = `https://raw.githubusercontent.com/${PUBLIC_REPO}/main`;
export const MANIFESTS = [
  ".claude-plugin/marketplace.json",
  "plugins/claude/.claude-plugin/plugin.json",
  "plugin.json",
  "server.json",
  "package.json",
];
export const SITE_PAGES = [
  "/",
  "/docs/getting-started",
  "/docs/design-qa-for-claude-code",
  "/docs/testing-loading-empty-error-states",
  "/llms.txt",
];
export const MODEL_KEYS = [
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CODEX_API_KEY",
  "OPENAI_API_KEY",
];

export const assetName = (version) => `mattskilly-idiom-${version}.tgz`;
export const assetUrl = (version) =>
  `https://github.com/${PUBLIC_REPO}/releases/download/v${version}/${assetName(version)}`;

export function integrityOf(buffer) {
  return `sha512-${createHash("sha512").update(buffer).digest("base64")}`;
}

const reason = (error) =>
  error instanceof Error ? error.message : String(error);

/**
 * Checks every release surface for `version` and, unless `records` is false,
 * runs the three record commands. Never throws: a failed request or command
 * fails its row with the reason. Returns `{ rows, exitCode }`.
 */
export async function verifyRelease({
  version: X,
  http,
  exec,
  records = true,
  env = {},
  npmCache,
}) {
  const rows = [];
  const row = async (surface, expected, check) => {
    try {
      const { ok, actual } = await check();
      rows.push({ surface, expected, actual, ok });
    } catch (error) {
      rows.push({ surface, expected, actual: reason(error), ok: false });
    }
  };
  const run = async (cmd, args, options = {}) => {
    const result = await exec(cmd, args, options);
    if (result?.status !== 0)
      throw new Error(
        `${[cmd, ...args].join(" ")} exited ${result?.status ?? "?"}`,
      );
    return String(result.stdout ?? "").trim();
  };
  const get = async (url) => {
    const response = await http(url);
    if (response.status !== 200)
      throw new Error(`${url}: HTTP ${response.status}`);
    return response.body;
  };
  const text = async (url) => (await get(url)).toString("utf8");

  await row("Workshop GitHub", `release v${X}`, async () => {
    const tag = await run("gh", [
      "release",
      "view",
      `v${X}`,
      "--repo",
      WORKSHOP_REPO,
      "--json",
      "tagName",
      "--jq",
      ".tagName",
    ]);
    return { ok: tag === `v${X}`, actual: tag || "(none)" };
  });

  await row("Public GitHub", `v${X} Latest with ${assetName(X)}`, async () => {
    const [latest] = JSON.parse(
      await run("gh", [
        "release",
        "list",
        "--repo",
        PUBLIC_REPO,
        "--limit",
        "1",
        "--json",
        "tagName,isLatest",
      ]),
    );
    const assets = JSON.parse(
      await run("gh", [
        "release",
        "view",
        `v${X}`,
        "--repo",
        PUBLIC_REPO,
        "--json",
        "assets",
      ]),
    ).assets.map((asset) => asset.name);
    const isLatest = latest?.tagName === `v${X}` && latest?.isLatest === true;
    const hasAsset = assets.includes(assetName(X));
    return {
      ok: isLatest && hasAsset,
      actual: `latest ${latest?.tagName ?? "(none)"}${latest?.isLatest ? "" : " (not Latest)"}; ${hasAsset ? "asset attached" : "asset missing"}`,
    };
  });

  await row("Public README", `names ${X}`, async () => {
    const ok = (await text(`${RAW}/README.md`)).includes(X);
    return { ok, actual: ok ? `names ${X}` : `does not name ${X}` };
  });

  await row("Plugin and registry manifests", `all name ${X}`, async () => {
    const missing = [];
    for (const file of MANIFESTS) {
      try {
        if (!(await text(`${RAW}/${file}`)).includes(X)) missing.push(file);
      } catch (error) {
        missing.push(`${file} (${reason(error)})`);
      }
    }
    return {
      ok: missing.length === 0,
      actual:
        missing.length === 0
          ? `all name ${X}`
          : `missing: ${missing.join(", ")}`,
    };
  });

  await row("npm latest", X, async () => {
    const tags = JSON.parse(
      await run("npm", ["view", PACKAGE, "dist-tags", "--json"]),
    );
    return { ok: tags.latest === X, actual: tags.latest ?? "(none)" };
  });

  await row("npm integrity", "equals the public release asset", async () => {
    const published = await run("npm", [
      "view",
      `${PACKAGE}@${X}`,
      "dist.integrity",
    ]);
    const asset = integrityOf(await get(assetUrl(X)));
    return {
      ok: published === asset,
      actual: published === asset ? "matches" : `${published} ≠ ${asset}`,
    };
  });

  await row("npx", `prints ${X}`, async () => {
    const printed = await run(
      "npx",
      ["-y", `${PACKAGE}@latest`, "--version"],
      npmCache ? { env: { ...env, npm_config_cache: npmCache } } : {},
    );
    const ok = printed === X || printed.startsWith(`${X} `);
    return { ok, actual: printed || "(nothing)" };
  });

  await row("idiom.build production commit", `v${X}^{commit}`, async () => {
    const tagCommit = await run("git", ["rev-parse", `v${X}^{commit}`]);
    let releaseCommit;
    try {
      releaseCommit = await run("git", ["rev-parse", "origin/release"]);
    } catch {}
    const deployed = (await text(`${SITE}/version.txt`)).trim();
    const meta =
      /<meta name="idiom-source" content="([^"]*)"/.exec(
        await text(`${SITE}/`),
      )?.[1] ?? "(no meta)";
    const accepted = [tagCommit, releaseCommit].filter(Boolean);
    const ok = accepted.includes(deployed) && meta === deployed;
    return {
      ok,
      actual: ok
        ? deployed.slice(0, 12)
        : `version.txt ${deployed.slice(0, 12)}, meta ${meta.slice(0, 12)}, tag ${tagCommit.slice(0, 12)}`,
    };
  });

  await row("idiom.build pages", `all name v${X}`, async () => {
    const missing = [];
    for (const page of SITE_PAGES) {
      try {
        if (!(await text(`${SITE}${page}`)).includes(`v${X}`))
          missing.push(page);
      } catch (error) {
        missing.push(`${page} (${reason(error)})`);
      }
    }
    return {
      ok: missing.length === 0,
      actual:
        missing.length === 0
          ? `all name v${X}`
          : `missing: ${missing.join(", ")}`,
    };
  });

  if (records) {
    const modelKeys = MODEL_KEYS.some((key) => env[key]);
    for (const [surface, script, extra] of [
      ["First-run record", "measure:first-run", []],
      [
        "Build-setup record",
        "check:pipelines",
        modelKeys ? ["--model-key-env"] : [],
      ],
      ["Partner-kit record", "check:partner-kit", []],
    ])
      await row(surface, "exit 0", async () => {
        const result = await exec(
          "bun",
          ["run", script, "--version", X, ...extra],
          { inherit: true },
        );
        return {
          ok: result?.status === 0,
          actual: `exit ${result?.status ?? "?"}`,
        };
      });
  }

  return { rows, exitCode: rows.every((entry) => entry.ok) ? 0 : 1 };
}

/** One aligned plain-text table: surface | result | expected | actual. */
export function formatTable(rows) {
  const header = ["surface", "result", "expected", "actual"];
  const body = rows.map((entry) => [
    entry.surface,
    entry.ok ? "pass" : "FAIL",
    entry.expected,
    entry.actual,
  ]);
  const widths = header.map((_, column) =>
    Math.max(...[header, ...body].map((cells) => cells[column].length)),
  );
  return [header, ...body]
    .map((cells) =>
      cells
        .map((cell, column) =>
          column === cells.length - 1 ? cell : cell.padEnd(widths[column]),
        )
        .join("  "),
    )
    .join("\n");
}
