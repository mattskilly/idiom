import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error The partner-kit helpers are plain Node ESM without declarations.
import * as lib from "../scripts/partner-kit-lib.mjs";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { enqueue } from "../src/maintainer-report/queue.js";

const {
  appendRun,
  blockedBy,
  evaluateStep,
  expectedRatings,
  findLeaks,
  forbiddenStrings,
  formatTable,
  overallVerdict,
  PAGE_TEXT_FLOOR,
  packageArgv,
  parseTesterKit,
  ptyArgv,
  STEP_IDS,
  stepCommand,
  stepEnvironment,
} = lib;

const repositoryRoot = join(import.meta.dirname, "..");
const kitPath = join(repositoryRoot, "docs", "tester-kit.md");
const kit = readFileSync(kitPath, "utf8");
const kitLines = kit.split("\n");
const pageHtml = readFileSync(
  join(repositoryRoot, "scripts/fixtures/pipelines/app/public/index.html"),
  "utf8",
);

type Step = {
  line: number;
  docLine: string;
  placeholder?: string;
  drift?: { expected: string; found: string | null; line: number };
};
const parse = (text: string): Record<string, Step> =>
  parseTesterKit(text).steps;
const drifted = (steps: Record<string, Step>) =>
  STEP_IDS.filter((id: string) => steps[id]?.drift !== undefined);

describe("reading the tester kit", () => {
  test("the real kit parses clean, each step pointing at its own line", () => {
    const parsed = parseTesterKit(kit);
    expect(drifted(parsed.steps)).toEqual([]);
    for (const id of STEP_IDS) {
      const step = parsed.steps[id];
      expect(kitLines[step.line - 1]).toContain(step.docLine);
    }
    expect(parsed.ratingsPath).toBe(".idiom/ratings.jsonl");
    expect(parsed.steps.quick.placeholder).toBe("http://localhost:3000");
    expect(parsed.steps.rate.placeholder).toBe(parsed.savedDirExample);
  });

  test.each([
    [
      "rate renamed to score",
      (text: string) =>
        text.replace(
          "npx @mattskilly/idiom rate idiom",
          "npx @mattskilly/idiom score idiom",
        ),
      "rate",
      "npx @mattskilly/idiom score idiom-quick-reports/2026-12-01T10-00-00-000Z",
    ],
    [
      "--show removed",
      (text: string) =>
        text.replace("npx @mattskilly/idiom report --show\n", ""),
      "report-show",
      "npx @mattskilly/idiom report --on",
    ],
    [
      "the rerun sentence removed",
      (text: string) =>
        text.replace("for a quick review, rerun the same quick URLs. ", ""),
      "verify",
      null,
    ],
    [
      "the rate example no longer matching the saved directory",
      (text: string) =>
        text.replace(
          "rate idiom-quick-reports/2026-12-01T10-00-00-000Z",
          "rate idiom-quick-reports/2026-12-02T10-00-00-000Z",
        ),
      "rate",
      "npx @mattskilly/idiom rate idiom-quick-reports/2026-12-02T10-00-00-000Z",
    ],
    [
      "the Terminal subcommand changed",
      (text: string) =>
        text.replace(
          "npx @mattskilly/idiom quick http://localhost:3000",
          "npx @mattskilly/idiom review http://localhost:3000",
        ),
      "quick",
      "npx @mattskilly/idiom review http://localhost:3000",
    ],
  ])("%s: only that step drifts", (_name, edit, id, found) => {
    const steps = parse(edit(kit));
    // verify reruns quick's command, so a drifted quick drifts it too.
    expect(drifted(steps)).toEqual(id === "quick" ? ["quick", "verify"] : [id]);
    expect(steps[id]?.drift?.found).toBe(found);
    expect(steps[id]?.drift?.line).toBeGreaterThan(0);
  });
});

describe("commands", () => {
  const steps = parse(kit);
  test("only the package pin and the placeholder are substituted", () => {
    const tarball = "/tmp/mattskilly-idiom-9.9.9.tgz";
    const quick = stepCommand("quick", steps.quick, {
      sampleUrl: "http://127.0.0.1:4000/",
      tarball,
    });
    expect(quick.argv).toEqual([
      "npx",
      "-y",
      `--package=${tarball}`,
      "idiom",
      "quick",
      "http://127.0.0.1:4000/",
    ]);
    const verify = stepCommand("verify", steps.verify, {
      quick: steps.quick,
      sampleUrl: "http://127.0.0.1:4000/",
      version: "9.9.9",
    });
    expect(verify.argv).toEqual([
      "npx",
      "-y",
      "@mattskilly/idiom@9.9.9",
      "quick",
      "http://127.0.0.1:4000/",
    ]);
    const rate = stepCommand("rate", steps.rate, {
      savedDir: "/r/idiom-quick-reports/run",
      version: "9.9.9",
    });
    expect(rate.argv.slice(3)).toEqual(["rate", "/r/idiom-quick-reports/run"]);
    expect(rate.substitutions).toContain(
      "the printed run directory for the example directory",
    );
    const show = stepCommand("report-show", steps["report-show"], {
      version: "9.9.9",
    });
    expect(show.argv.slice(3)).toEqual(["report", "--show"]);
    expect(() =>
      packageArgv(["npx", "other-tool", "rate"], { version: "1.0.0" }),
    ).toThrow(/expected a "npx @mattskilly\/idiom …" line/);
  });

  test("the rate step runs on a pseudo-terminal through an anonymous pipe", () => {
    const argv = ["npx", "rate", "/a b/it's"];
    expect(ptyArgv("darwin", argv)).toEqual([
      "bash",
      "-c",
      'exec "$@" < <(exec cat)',
      "bash",
      "script",
      "-q",
      "/dev/null",
      ...argv,
    ]);
    expect(ptyArgv("linux", argv).slice(4)).toEqual([
      "script",
      "-q",
      "-e",
      "-c",
      "'npx' 'rate' '/a b/it'\\''s'",
      "/dev/null",
    ]);
    expect(() => ptyArgv("win32", argv)).toThrow(/macOS or Linux/);
    expect(expectedRatings(6)).toEqual([
      "real",
      "wrong",
      "unsure",
      "real",
      "wrong",
    ]);
  });
});

describe("privacy of report --show", () => {
  const sampleUrl = "http://127.0.0.1:4317/";
  const savedDir =
    "/tmp/x/work/app/idiom-quick-reports/2026-12-02T13-15-08-601Z";
  const forbidden = forbiddenStrings({
    sampleUrl,
    paths: ["/tmp/x/work/app", savedDir],
    findings: [{ rule: "axe:color-contrast", target: { selector: ".note" } }],
    pageHtml,
  });

  test("covers the sample's URL, paths, selectors and page text, nothing short", () => {
    expect(forbidden.url).toEqual(
      expect.arrayContaining([
        "http://127.0.0.1:4317",
        "127.0.0.1:4317",
        "127.0.0.1",
      ]),
    );
    expect(forbidden.path).toEqual(
      expect.arrayContaining([
        savedDir,
        "2026-12-02T13-15-08-601Z",
        "idiom-quick-reports",
      ]),
    );
    expect(forbidden.selector).toEqual([".note"]);
    expect(forbidden.text).toEqual(
      expect.arrayContaining([
        "Reserve a table",
        "Parties of nine or more, call us on 555 0134.",
      ]),
    );
    for (const text of forbidden.text)
      expect(text.length).toBeGreaterThanOrEqual(PAGE_TEXT_FLOOR);
  });

  test("flags each category and passes a clean report", () => {
    const leaky = JSON.stringify({
      url: "http://127.0.0.1:4317",
      dir: savedDir,
      selector: ".note",
      text: "Reserve a table",
    });
    const categories = findLeaks(leaky, forbidden).map(
      (leak: { category: string }) => leak.category,
    );
    expect(new Set(categories)).toEqual(
      new Set(["url", "path", "selector", "text"]),
    );
    expect(
      findLeaks(
        JSON.stringify({ rule: "axe:color-contrast", count: 1 }),
        forbidden,
      ),
    ).toEqual([]);
  });
});

describe("no report is sent", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
    );
  });

  test("every step but report --show runs with IDIOM_NO_REPORT=1", () => {
    for (const id of STEP_IDS) {
      const env = stepEnvironment(id, { IDIOM_NO_REPORT: "1", HOME: "/h" });
      expect(env.HOME).toBe("/h");
      if (id === "report-show")
        expect(env).not.toHaveProperty("IDIOM_NO_REPORT");
      else expect(env.IDIOM_NO_REPORT).toBe("1");
    }
  });

  test("the rehearsal's environments never reach the network, and show leaks nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "idiom-partner-kit-"));
    roots.push(root);
    await initProject({ project: root, yes: true, write: () => {} });
    const queueDirectory = join(root, "queue");
    await enqueue(queueDirectory, {
      kind: "run",
      run: {
        at: "2026-11-28T10:00:00.000Z",
        command: "check",
        exitCode: 0,
        wallMs: 1,
        hostLoad: null,
        findings: [],
      },
    });
    const fetch = vi.fn(async () => new Response("{}"));
    const idiom = async (id: string, argv: string[]) => {
      let stdout = "";
      const code = await run(["node", "idiom", ...argv, "--project", root], {
        stdout: (message) => {
          stdout += message;
        },
        stderr: () => {},
        maintainerReport: {
          env: stepEnvironment(id, {}),
          queueDirectory,
          fetch,
        },
      });
      return { code, stdout };
    };
    expect((await idiom("report-on", ["report", "--on"])).code).toBe(0);
    const show = await idiom("report-show", ["report", "--show"]);
    expect(show.code).toBe(0);
    expect(show.stdout.trim()).not.toBe("");
    expect(
      findLeaks(show.stdout, forbiddenStrings({ paths: [root], pageHtml })),
    ).toEqual([]);
    // A reported command with consent on, in the environment the other steps use.
    await idiom("init", ["scorecard"]);
    expect(fetch).not.toHaveBeenCalled();
    // Control: without IDIOM_NO_REPORT the same command does send, so the
    // seam above is live.
    await idiom("report-show", ["scorecard"]);
    expect(fetch).toHaveBeenCalled();
    expect((await idiom("report-off", ["report", "--off"])).code).toBe(0);
  });
});

describe("verdict, table and record", () => {
  const passed = (id: string) => ({
    ...evaluateStep({ id, ok: true }),
    line: 1,
    docLine: id,
    ms: 1000,
  });

  test("drift beats failure; a failed quick leaves verify and rate not run", () => {
    const results = {
      quick: evaluateStep({ id: "quick", ok: false, note: "exit 1" }),
    };
    expect(blockedBy("verify", { line: 1 }, results)).toEqual({
      result: "not-run",
      note: "needs quick, which failed",
    });
    expect(blockedBy("rate", { drift: { expected: "x" } }, results)).toEqual({
      result: "docs-drift",
      expected: "x",
    });
    expect(blockedBy("init", { line: 1 }, results)).toBeUndefined();

    const steps = STEP_IDS.map(passed);
    expect(overallVerdict(steps)).toEqual({ passed: true, failure: null });
    steps[1] = { ...steps[1], result: "failed", note: "boom" };
    steps[2] = { ...steps[2], result: "docs-drift", expected: "e", found: "f" };
    expect(overallVerdict(steps)).toEqual({
      passed: false,
      failure: "docs drift: rate",
    });
    const table = formatTable({
      idiomVersion: "9.9.9",
      source: { kind: "tarball" },
      steps,
      passed: false,
      failure: "docs drift: rate",
    });
    expect(table).toMatch(/quick\s+pass\s+1\.0s\s+docs\/tester-kit\.md:1/);
    expect(table).toMatch(/verify\s+FAIL/);
    expect(table).toMatch(/rate\s+DOCS DRIFT/);
    expect(table).toContain('rate: docs drift — expected e; found "f"');
    expect(table).toContain("partner-kit: FAILED — docs drift: rate");
  });

  test("appendRun creates, appends and refuses unknown versions", () => {
    const first = appendRun(undefined, { n: 1 });
    expect(JSON.parse(appendRun(first, { n: 2 }))).toEqual({
      version: 1,
      runs: [{ n: 1 }, { n: 2 }],
    });
    expect(() => appendRun('{"version":2,"runs":[]}', {})).toThrow(
      /unsupported partner-kit record version/,
    );
    const committed = JSON.parse(
      readFileSync(join(repositoryRoot, "docs", "partner-kit.json"), "utf8"),
    );
    expect(committed.version).toBe(1);
    expect(committed.runs.length).toBeGreaterThanOrEqual(1);
  });

  test("releases.md and package.json carry the check", () => {
    const releases = readFileSync(
      join(repositoryRoot, "docs", "releases.md"),
      "utf8",
    );
    expect(releases).toContain("bun run check:partner-kit");
    expect(releases).toMatch(
      /^\| Partner-kit record \| `docs\/partner-kit\.json` .* \| `bun run check:partner-kit` \|$/m,
    );
    const scripts = JSON.parse(
      readFileSync(join(repositoryRoot, "package.json"), "utf8"),
    ).scripts;
    expect(scripts["check:partner-kit"]).toBe("node scripts/partner-kit.mjs");
  });
});
