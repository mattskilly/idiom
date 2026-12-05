import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium } from "playwright";
import { afterEach, expect, test } from "vitest";
import { initProject } from "../src/commands/init.js";
import {
  customPropertyTokens,
  designLearnLocation,
} from "../src/system/learn/design-export.js";
import { runSystemLearning } from "../src/system/learn/run.js";

const fixtures = join(import.meta.dirname, "fixtures/design-export");
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function project() {
  const root = await mkdtemp(join(tmpdir(), "idiom-learn-design-"));
  roots.push(root);
  await initProject({ project: root, yes: true, write: () => {} });
  return root;
}
type Token = {
  name: string;
  value: string;
  theme?: string;
  source: { path: string };
};
const after = (draft: { after: string }) =>
  JSON.parse(draft.after) as {
    design: { tokens?: Token[]; sources?: unknown[] };
    checks: {
      scales: { spacing?: unknown[]; radius?: Record<string, unknown[]> };
    };
  };

test("custom properties on :root, [data-theme] and prefers-color-scheme become tokens and a dark theme", async () => {
  const root = await project();
  const output: string[] = [];
  const result = await runSystemLearning(root, {
    dependencies: { isTTY: false, write: (s) => output.push(s) },
    source: { design: join(fixtures, "themed") },
  });
  expect(result.outcome).toBe("preview");
  const config = after(result.draft);
  const token = (name: string, theme?: string) =>
    config.design.tokens?.find((t) => t.name === name && t.theme === theme);
  expect(token("--brand")).toMatchObject({ value: "#1f6feb", kind: "color" });
  expect(token("--brand", "dark")).toMatchObject({ value: "#58a6ff" });
  expect(token("--space-md")).toMatchObject({ value: "16px", kind: "spacing" });
  expect(token("--radius-card")).toMatchObject({ kind: "radius" });
  expect(token("--surface-muted", "dark")?.value).toBe("#161b22");
  // Other @media blocks are not learned.
  expect(token("--space-wide")).toBeUndefined();
  expect(token("--brand")?.source.path).toBe("themed/index.html");
  expect(config.checks.scales.spacing).toEqual(expect.arrayContaining([8, 16]));
  expect(config.checks.scales.radius?.card).toContain(12);
  expect(config.design.sources).toEqual([
    { kind: "claude-design", source: "themed/index.html" },
  ]);
  expect(result.draft.diff).toContain('"theme": "dark"');
  const text = output.join("");
  expect(text).toContain("custom property --brand on :root");
  expect(text).toContain("custom property --brand on [data-theme=dark]");
  expect(text).toContain("font family; custom property --font-family-sans");
  expect(text).toContain("@media (min-width: 900px)");
}, 60000);

test("a page without custom properties proposes inferred scales, not tokens", async () => {
  const root = await project();
  const output: string[] = [];
  const result = await runSystemLearning(root, {
    dependencies: { isTTY: false, write: (s) => output.push(s) },
    source: { design: join(fixtures, "plain") },
  });
  const config = after(result.draft);
  expect(config.design.tokens ?? []).toEqual([]);
  expect(config.checks.scales.spacing).toEqual(expect.arrayContaining([8, 16]));
  for (const role of ["control", "card", "panel", "chip"])
    expect(config.checks.scales.radius?.[role]).toContain(6);
  const text = output.join("");
  expect(text).toContain("fewer than 5 custom properties");
  expect(text).toMatch(/inferred spacing 16px: inferred from \d+ elements/);
  expect(text).toMatch(/font size 14px: inferred from \d+ elements/);
}, 60000);

test("a share URL is learned from its preview, never the share shell", async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, {
      "content-type": request.url === "/preview.css" ? "text/css" : "text/html",
    });
    response.end(
      request.url === "/preview.css"
        ? ":root{--brand:#e5484d;--space-md:16px}"
        : '<!doctype html><link rel="stylesheet" href="/preview.css"><main>Preview</main>',
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("address");
  const share = "https://claude.ai/design/p/test";
  let shell = `<title>Share</title><style>:root{--shell-a:#123456;--shell-b:#123457;--shell-c:#123458;--shell-d:#123459;--shell-e:#12345a}</style><iframe src="http://127.0.0.1:${address.port}/preview"></iframe>`;
  const launchBrowser = async (): Promise<Browser> => {
    const browser = await chromium.launch();
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (options) => {
      const page = await newPage(options);
      await page.route(share, (route) =>
        route.fulfill({ contentType: "text/html", body: shell }),
      );
      return page;
    };
    return browser;
  };
  try {
    const root = await project();
    const result = await runSystemLearning(root, {
      dependencies: { isTTY: false, write: () => {}, launchBrowser },
      source: { design: share },
    });
    const tokens = after(result.draft).design.tokens ?? [];
    expect(tokens.find((t) => t.name === "--brand")?.source.path).toBe(share);
    expect(tokens.some((t) => t.name.startsWith("--shell"))).toBe(false);
    shell = "<h1>Sign in</h1>";
    await expect(
      runSystemLearning(root, {
        dependencies: { isTTY: false, write: () => {}, launchBrowser },
        source: { design: share },
      }),
    ).rejects.toThrow("export standalone HTML");
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
}, 60000);

test("nothing is written without confirmation; existing tokens are kept by name, never deleted", async () => {
  const root = await project();
  const path = join(root, ".idiom", "project.json");
  const seeded = JSON.parse(await readFile(path, "utf8"));
  seeded.design.tokens = [
    {
      name: "--brand",
      value: "#000000",
      kind: "color",
      source: { path: "src/theme.css", key: "--brand" },
    },
    {
      name: "--legacy",
      value: "4px",
      kind: "radius",
      source: { path: "src/theme.css", key: "--legacy" },
    },
  ];
  await writeFile(path, `${JSON.stringify(seeded, null, 2)}\n`);
  const before = await readFile(path, "utf8");
  const source = { design: join(fixtures, "themed") };
  const declined = await runSystemLearning(root, {
    dependencies: { write: () => {}, confirm: async () => false },
    source,
  });
  expect(declined.outcome).toBe("declined");
  expect(await readFile(path, "utf8")).toBe(before);
  const output: string[] = [];
  const applied = await runSystemLearning(root, {
    yes: true,
    dependencies: { write: (s) => output.push(s) },
    source,
  });
  expect(applied.outcome).toBe("applied");
  expect(output.join("")).toContain(
    "Preserved existing token --brand: #000000",
  );
  const config = JSON.parse(await readFile(path, "utf8"));
  const tokens = config.design.tokens as Token[];
  expect(tokens.filter((t) => t.name === "--brand" && !t.theme)).toEqual([
    expect.objectContaining({ value: "#000000" }),
  ]);
  expect(tokens.some((t) => t.name === "--legacy")).toBe(true);
  expect(config.design.sources).toEqual([
    { kind: "claude-design", source: "themed/index.html" },
  ]);
  const again = await runSystemLearning(root, {
    yes: true,
    dependencies: { write: () => {} },
    source,
  });
  expect(again.outcome).toBe("no-changes");
}, 90000);

test("custom property parsing and --learn source detection", () => {
  const { tokens, diagnostics } = customPropertyTokens(
    `html { --gap: 4px; --gap: 6px }
     :root[data-theme='dark'] { --surface: #000 }
     .card { --card-only: 1px }
     @media (min-width: 600px) { :root { --wide: 1px } }`,
    "design/index.html",
  );
  expect(tokens.map((t) => [t.name, t.value, t.theme])).toEqual([
    ["--gap", "6px", undefined],
    ["--surface", "#000", "dark"],
  ]);
  expect(diagnostics).toEqual([
    expect.stringContaining("@media (min-width: 600px)"),
  ]);
  expect(
    designLearnLocation("https://www.figma.com/design/abc/x", "."),
  ).toBeUndefined();
  expect(designLearnLocation("https://claude.ai/design/p/x", ".")).toBe(
    "https://claude.ai/design/p/x",
  );
  expect(designLearnLocation("shot.png", fixtures)).toBeUndefined();
  expect(designLearnLocation("tokens.json", fixtures)).toBeUndefined();
  expect(designLearnLocation("themed", fixtures)).toBe("themed");
  expect(designLearnLocation("plain/index.html", fixtures)).toBe(
    "plain/index.html",
  );
});
