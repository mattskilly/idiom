import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml } from "yaml";
// @ts-expect-error The build-setup helpers are plain Node ESM without declarations.
import { parseWorkflowJob } from "../scripts/check-pipelines-lib.mjs";
// @ts-expect-error The Action's scripts are plain Node ESM without declarations.
import { renderQuickComment } from "../scripts/github-action/quick.mjs";
// @ts-expect-error The partner-kit helpers are plain Node ESM without declarations.
import * as lib from "../scripts/partner-kit-lib.mjs";
import { run } from "../src/cli.js";
import { initProject } from "../src/commands/init.js";
import { enqueue } from "../src/maintainer-report/queue.js";

const {
  appendRun,
  blockedBy,
  commentNamesPlanted,
  docPathForLink,
  evaluateStep,
  expectedRatings,
  findLeaks,
  forbiddenStrings,
  formatTable,
  githubWorkflowFor,
  overallVerdict,
  PAGE_TEXT_FLOOR,
  packageArgv,
  parseGithubStart,
  parseTesterKit,
  ptyArgv,
  quickFixed,
  STEP_IDS,
  selectSteps,
  stepCommand,
  stepEnvironment,
  TERMINAL_STEP_IDS,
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
  TERMINAL_STEP_IDS.filter((id: string) => steps[id]?.drift !== undefined);

describe("reading the tester kit", () => {
  test("the real kit parses clean, each step pointing at its own line", () => {
    const parsed = parseTesterKit(kit);
    expect(drifted(parsed.steps)).toEqual([]);
    for (const id of TERMINAL_STEP_IDS) {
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
    for (const id of TERMINAL_STEP_IDS) {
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

const PAGE = "site/docs/github-no-terminal.md";
const page = readFileSync(join(repositoryRoot, PAGE), "utf8");
const pageLines = page.split("\n");
const actionInputs = Object.keys(
  parseYaml(readFileSync(join(repositoryRoot, "action.yml"), "utf8")).inputs,
);
const regression = JSON.parse(
  readFileSync(
    join(repositoryRoot, "scripts/fixtures/pipelines/regression.json"),
    "utf8",
  ),
);
const githubStart = (
  kitText: string = kit,
  pageText: string | undefined = page,
) =>
  parseGithubStart({
    kit: kitText,
    readDoc: (path: string) => (path === PAGE ? pageText : undefined),
    actionInputs,
  });
const lineOf = (lines: string[], needle: string) =>
  lines.findIndex((line) => line.includes(needle)) + 1;

describe("reading the GitHub-synced start", () => {
  test("the real kit and page parse clean, pointing at their own lines", () => {
    const parsed = githubStart();
    expect(parsed.drift).toBeUndefined();
    expect(parsed.doc).toBe("docs/tester-kit.md");
    expect(kitLines[parsed.line - 1]).toContain(parsed.docLine);
    expect(parsed.docLine).toContain("idiom.build/docs/github-no-terminal");
    expect(parsed.linkedDoc).toBe(PAGE);
    expect(parsed.workflowPath).toBe(".github/workflows/idiom.yml");
    expect(pageLines[parsed.workflow.line - 1]).toBe(
      parsed.workflow.text.split("\n")[0],
    );
    expect(parsed.workflow.port).toBe(4173);
    expect(parsed.workflow.ref).toBe("main");
  });

  test.each([
    ["start-command:", "start-cmd:"],
    ["ready-url:", "ready_url:"],
  ])("renaming the %s input is drift at that page line", (from, to) => {
    const line = lineOf(pageLines, `          ${from}`);
    const parsed = githubStart(
      kit,
      page.replace(`          ${from}`, `          ${to}`),
    );
    expect(parsed.drift).toMatchObject({ doc: PAGE, line });
    expect(parsed.drift.found).toContain(to);
  });

  test.each([
    [
      "the kit section heading removed",
      () =>
        githubStart(kit.replace("### GitHub-synced, no terminal", "### Other")),
      "docs/tester-kit.md",
      lineOf(kitLines, "## Choose your start"),
    ],
    [
      "the link pointing elsewhere",
      () =>
        githubStart(
          kit.replace(
            "https://idiom.build/docs/github-no-terminal",
            "https://example.com/x",
          ),
        ),
      "docs/tester-kit.md",
      lineOf(kitLines, "### GitHub-synced, no terminal"),
    ],
    [
      "the linked page missing",
      () => parseGithubStart({ kit, readDoc: () => undefined, actionInputs }),
      "docs/tester-kit.md",
      lineOf(kitLines, "idiom.build/docs/github-no-terminal"),
    ],
    [
      "the workflow file name dropped",
      () => githubStart(kit, page.replace("and name it", "and call it")),
      PAGE,
      lineOf(pageLines, "# Use Idiom from GitHub"),
    ],
    [
      "the variant heading renamed",
      () =>
        githubStart(
          kit,
          page.replace("## Start a static or dev server", "## Start a server"),
        ),
      PAGE,
      lineOf(pageLines, "# Use Idiom from GitHub"),
    ],
    [
      "the trigger changed to push",
      () =>
        githubStart(
          kit,
          page.replace(
            "name: Idiom app review\non: pull_request",
            "name: Idiom app review\non: push",
          ),
        ),
      PAGE,
      lineOf(pageLines, "name: Idiom app review") + 1,
    ],
    [
      "another action in place of Idiom's",
      () =>
        githubStart(
          kit,
          page.replace(
            /(Start a static or dev server[\s\S]*?)mattskilly\/idiom@main/,
            "$1someone/else@main",
          ),
        ),
      PAGE,
      pageLines.findIndex(
        (line, index) =>
          index > lineOf(pageLines, "## Start a static") && /steps:/.test(line),
      ) + 1,
    ],
  ])("%s is drift at its own line", (_name, parse, doc, line) => {
    expect(parse().drift).toMatchObject({ doc, line });
  });

  test("docPathForLink maps idiom.build and site/docs links only", () => {
    for (const href of [
      "https://idiom.build/docs/github-no-terminal",
      "https://idiom.build/docs/github-no-terminal/",
      "https://idiom.build/docs/github-no-terminal#start",
      "../site/docs/github-no-terminal.md",
    ])
      expect(docPathForLink(href)).toBe(PAGE);
    expect(docPathForLink("https://example.com/docs/x")).toBeUndefined();
    expect(docPathForLink("mcp.md")).toBeUndefined();
  });

  test("githubWorkflowFor swaps the port on start-command and ready-url only", () => {
    const parsed = githubStart();
    const { text, substitutions } = githubWorkflowFor(parsed, { port: 51234 });
    const before = parsed.workflow.text.split("\n");
    const after = text.split("\n");
    const changed = after.flatMap((line: string, index: number) =>
      line === before[index] ? [] : [line.trim()],
    );
    expect(changed).toEqual([
      "start-command: npm run dev -- --host 127.0.0.1 --port 51234 # EDIT",
      "ready-url: http://127.0.0.1:51234/ # EDIT port and page path",
    ]);
    expect(parseWorkflowJob(text, parsed.workflow.jobId).ok).toBe(true);
    expect(substitutions).toEqual([
      "a free port for the example port 4173 (start-command, ready-url)",
    ]);
  });

  test("the rendered quick comment names the planted finding, then not", () => {
    const planted = {
      severity: "major",
      rule: "axe:color-contrast",
      explanation: "Text contrast is too low",
      layer: "deterministic",
      basis: "measured",
      detail: "",
      evidence: [],
    };
    const other = {
      ...planted,
      rule: "heading-order",
      explanation: "contrast",
    };
    const render = (findings: unknown[], operationalErrors: string[] = []) =>
      renderQuickComment(
        {
          target: "http://127.0.0.1:1/",
          advisory: true,
          operationalErrors,
          findings,
        },
        undefined,
      );
    expect(commentNamesPlanted(render([planted]), regression)).toBe(true);
    const clean = render([other]);
    expect(commentNamesPlanted(clean, regression)).toBe(false);
    const pass = { operationalErrors: [], comment: clean, findings: [other] };
    expect(quickFixed(pass, regression)).toEqual({ ok: true });
    expect(
      quickFixed({ ...pass, comment: render([planted]) }, regression).note,
    ).toBe("the fix comment still names contrast");
    expect(
      quickFixed(
        { ...pass, operationalErrors: ["boom"], comment: render([], ["boom"]) },
        regression,
      ).note,
    ).toBe("the fix review was incomplete: boom");
    expect(
      quickFixed(
        { ...pass, comment: render([], ["boom"]), operationalErrors: [] },
        regression,
      ).ok,
    ).toBe(false);
  });

  test("--only selects steps in order and refuses unknown ids", () => {
    expect(selectSteps(undefined)).toEqual(STEP_IDS);
    expect(selectSteps(["github"])).toEqual(["github"]);
    expect(selectSteps(["github", "quick"])).toEqual(["quick", "github"]);
    expect(() => selectSteps(["nope"])).toThrow(/unknown step nope; one of/);
    const github = { id: "github", result: "passed", ms: 0, line: 48 };
    expect(overallVerdict([github], ["github"])).toEqual({
      passed: true,
      failure: null,
    });
    expect(overallVerdict([github]).failure).toMatch(
      /^missing step\(s\): quick/,
    );
  });

  test("the table shows a github drift row at the page line", () => {
    const table = formatTable({
      idiomVersion: "9.9.9",
      source: { kind: "tarball" },
      steps: [
        {
          id: "github",
          result: "docs-drift",
          doc: PAGE,
          line: 94,
          docLine: "start-cmd: npm run dev",
          expected: "an input",
          found: "start-cmd: npm run dev",
        },
      ],
      passed: false,
      failure: "docs drift: github",
    });
    expect(table).toContain(`${PAGE}:94`);
  });
});
