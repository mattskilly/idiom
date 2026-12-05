import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { createRateHint } from "../src/rate/hint.js";
import { personAtTerminal } from "../src/rate/person.js";
import { rateKey, rateRun, terminalKeyReader } from "../src/rate/run.js";
import {
  ratingsPath,
  ratingTotals,
  readRatings,
  recordRating,
} from "../src/rate/store.js";
import type { Rating } from "../src/schemas/rating.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function temporary(): Promise<string> {
  // Outside any checkout: agent detection walks up looking for `.ab/`.
  const root = await mkdtemp(join(tmpdir(), "idiom-rate-"));
  roots.push(root);
  return root;
}

const PERSON = { stdinIsTTY: true, env: {} };

function finding(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    fingerprint: `fp-${id}`,
    createdAt: "2026-11-30T10:00:00.000Z",
    commit: "abc123",
    flow: "booking",
    state: "confirm",
    viewport: "mobile",
    layer: "deterministic",
    category: "contrast",
    severity: "major",
    confidence: 1,
    rule: "idiom:contrast",
    evidence: {
      screenshots: [
        "confirm/mobile/light/screenshot.png",
        "confirm/mobile/light/crops/abc.png",
      ],
    },
    explanation: `Low   contrast on ${id}.`,
    acceptance: ["Contrast meets 4.5:1."],
    verification: { kind: "deterministic-check", check: "contrast" },
    status: "open",
    ...overrides,
  };
}

async function storeRun(
  directory: string,
  findings: unknown[],
  startedAt = "2026-11-30T10:00:00.000Z",
) {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "findings.json"), JSON.stringify(findings));
  await writeFile(join(directory, "run.json"), JSON.stringify({ startedAt }));
}

async function project() {
  const root = await temporary();
  await mkdir(join(root, ".idiom"), { recursive: true });
  await writeFile(join(root, ".idiom", "project.json"), "{}");
  const reports = join(root, ".idiom", "reports");
  await storeRun(join(reports, "2026-11-29T10-00-00-000Z"), [finding("old")]);
  await storeRun(join(reports, "2026-11-30T10-00-00-000Z"), [
    finding("a"),
    finding("b", { rule: undefined, layer: "model", category: "hierarchy" }),
    finding("c", {
      severity: "minor",
      basis: "measured",
      basisDetails: {
        kind: "measured",
        rule: "idiom:contrast",
        summary: "Low contrast on c.",
      },
    }),
  ]);
  // A later flow of the same check found nothing: the default skips it.
  await storeRun(join(reports, "2026-11-30T10-00-05-000Z"), []);
  return root;
}

function rating(fingerprint: string, answer: Rating["answer"]): Rating {
  return {
    version: 1,
    finding: { id: `id-${fingerprint}`, fingerprint },
    rule: "idiom:contrast",
    runId: "run-1",
    answer,
    at: "2026-11-30T10:00:00.000Z",
    rater: "person",
  };
}

test("the store replaces a re-rated finding, keeps unreadable lines and totals per rule", async () => {
  const home = await temporary();
  await recordRating(home, rating("fp-1", "real"));
  await writeFile(
    ratingsPath(home),
    `${await readFile(ratingsPath(home), "utf8")}not json\n`,
  );
  await recordRating(home, rating("fp-2", "unsure"));
  await recordRating(home, rating("fp-1", "wrong"));
  // An empty fingerprint falls back to the id.
  await recordRating(home, {
    ...rating("", "real"),
    finding: { id: "x", fingerprint: "" },
  });
  await recordRating(home, {
    ...rating("", "unsure"),
    finding: { id: "y", fingerprint: "" },
    rule: undefined,
  });
  const raw = (await readFile(ratingsPath(home), "utf8")).trim().split("\n");
  expect(raw).toHaveLength(5);
  expect(raw).toContain("not json");
  const { ratings, skipped } = await readRatings(home);
  expect(skipped).toBe(1);
  expect(
    ratings.map((entry) => [
      entry.finding.fingerprint || entry.finding.id,
      entry.answer,
    ]),
  ).toEqual([
    ["fp-2", "unsure"],
    ["fp-1", "wrong"],
    ["x", "real"],
    ["y", "unsure"],
  ]);
  expect(ratingTotals(ratings)).toEqual([
    { rule: "critique", real: 0, wrong: 0, unsure: 1 },
    { rule: "idiom:contrast", real: 1, wrong: 1, unsure: 1 },
  ]);
});

test("only a person at a terminal passes: no TTY, CI and agents are refused", async () => {
  const cwd = await temporary();
  const check = (stdinIsTTY: boolean, env: NodeJS.ProcessEnv) =>
    personAtTerminal({ stdinIsTTY, env, cwd });
  expect(await check(true, {})).toEqual({ person: true });
  expect(await check(true, { CI: "0" })).toEqual({ person: true });
  expect(await check(false, {})).toMatchObject({ reason: "no-terminal" });
  expect(await check(true, { CI: "true" })).toMatchObject({ reason: "ci" });
  for (const env of [
    { CLAUDECODE: "1" },
    { AB_BUILD: "some-build" },
    { CODEX_THREAD_ID: "t" },
  ])
    expect(await check(true, env)).toMatchObject({ reason: "agent" });
});

test("keys map to answers; Ctrl-C, Ctrl-D and end of input quit; others are ignored", () => {
  expect(
    ["y", "N", "u", "s", "Q", "\u0003", "\u0004", "", "x", "\r"].map(rateKey),
  ).toEqual([
    "real",
    "wrong",
    "unsure",
    "skip",
    "quit",
    "quit",
    "quit",
    "quit",
    undefined,
    undefined,
  ]);
});

test("keys that arrive together are read one at a time; an escape sequence is one key", async () => {
  const stream = new PassThrough();
  const read = terminalKeyReader(stream as unknown as NodeJS.ReadStream);
  const first = read();
  stream.write("yn\u001b[A");
  expect(await first).toBe("y");
  expect(await read()).toBe("n");
  expect(await read()).toBe("\u001b[A");
});

test("rate walks the newest run, saves each answer before the next key, and quitting keeps them", async () => {
  const root = await project();
  const keys = ["x", "y", "s", "n"];
  const onDisk: string[] = [];
  let output = "";
  const summary = await rateRun({
    cwd: root,
    dependencies: {
      ...PERSON,
      write: (text) => {
        output += text;
      },
      readKey: async () => {
        onDisk.push(
          (await readRatings(root)).ratings.map((r) => r.answer).join(","),
        );
        return keys.shift() ?? "";
      },
    },
  });
  // The ignored key re-reads; each answer is on disk before the next read.
  expect(onDisk).toEqual(["", "", "real", "real"]);
  expect(summary).toMatchObject({
    runId: "2026-11-30T10-00-00-000Z",
    rated: { real: 1, wrong: 1, unsure: 0 },
    skipped: 1,
    notReached: 0,
  });
  const { ratings } = await readRatings(root);
  expect(ratings).toEqual([
    expect.objectContaining({
      finding: { id: "a", fingerprint: "fp-a" },
      rule: "idiom:contrast",
      runId: "2026-11-30T10-00-00-000Z",
      answer: "real",
      rater: "person",
    }),
    expect.objectContaining({
      finding: { id: "c", fingerprint: "fp-c" },
      answer: "wrong",
    }),
  ]);
  expect(output).toContain(
    "[1/3] MAJOR  idiom:contrast  — booking/confirm/mobile\n  What: Low contrast on a.\n  Why:  measured: idiom:contrast — Measurement details were not recorded in this historical finding.\n  Evidence: .idiom/reports/2026-11-30T10-00-00-000Z/confirm/mobile/light/crops/abc.png",
  );
  expect(output).toContain("[2/3] MAJOR  hierarchy");
  // A measured summary that repeats What is not shown twice.
  expect(output).toContain(
    "  What: Low contrast on c.\n  Why:  measured: idiom:contrast\n",
  );
  expect(output).toContain(
    "Rated 2 (1 real, 1 wrong, 0 unsure), skipped 1, 0 not reached — .idiom/ratings.jsonl (commit it).",
  );

  // Re-rating shows the earlier answer and replaces it; q keeps what was rated.
  output = "";
  const again = await rateRun({
    cwd: root,
    runId: "2026-11-30T10-00-00-000Z",
    dependencies: {
      ...PERSON,
      write: (text) => {
        output += text;
      },
      readKey: async () => (output.includes("[2/3]") ? "q" : "n"),
    },
  });
  expect(output).toContain("Previously rated: real");
  expect(again).toMatchObject({ rated: { wrong: 1 }, notReached: 2 });
  expect(
    (await readRatings(root)).ratings.map((r) => [r.finding.id, r.answer]),
  ).toEqual([
    ["c", "wrong"],
    ["a", "wrong"],
  ]);
});

test("a named run, a run directory and a quick run outside a project all resolve", async () => {
  const root = await project();
  const answer = { ...PERSON, write: () => {}, readKey: async () => "u" };
  expect(
    (
      await rateRun({
        cwd: root,
        runId: "2026-11-29T10-00-00-000Z",
        dependencies: answer,
      })
    ).rated.unsure,
  ).toBe(1);

  const loose = await temporary();
  await storeRun(
    join(loose, "idiom-quick-reports", "2026-11-30T09-00-00-000Z"),
    [finding("q1")],
  );
  await storeRun(join(loose, "out"), [finding("q2")]);
  await rateRun({ cwd: loose, dependencies: answer });
  await rateRun({ cwd: loose, runId: "out", dependencies: answer });
  expect(
    (await readRatings(loose)).ratings.map((r) => [r.finding.id, r.runId]),
  ).toEqual([
    ["q1", "2026-11-30T09-00-00-000Z"],
    ["q2", "out"],
  ]);
  await expect(
    rateRun({ cwd: loose, runId: "missing", dependencies: answer }),
  ).rejects.toThrow('no run "missing"');
});

test("rate refuses without a person before reading anything, even with a key reader", async () => {
  const root = await project();
  for (const [stdinIsTTY, env, message] of [
    [false, {}, "stdin is not a TTY"],
    [true, { CI: "1" }, "CI is set"],
    [true, { CLAUDECODE: "1" }, "an agent session was detected (claude-code)"],
  ] as const) {
    let reads = 0;
    await expect(
      rateRun({
        cwd: root,
        dependencies: {
          stdinIsTTY,
          env,
          write: () => {},
          readKey: async () => {
            reads += 1;
            return "y";
          },
        },
      }),
    ).rejects.toThrow(`idiom rate needs a person at a terminal: ${message}.`);
    expect(reads).toBe(0);
  }
  await expect(readFile(ratingsPath(root), "utf8")).rejects.toThrow();

  let stderr = "";
  const code = await run(["node", "idiom", "rate", "--project", root], {
    cwd: root,
    stdout: () => {},
    stderr: (message) => {
      stderr += message;
    },
    rate: { stdinIsTTY: false, env: {} },
    maintainerReport: { env: { IDIOM_NO_REPORT: "1" } },
    updateCheck: { env: { IDIOM_NO_UPDATE_CHECK: "1" } },
  });
  expect(code).toBe(1);
  expect(stderr).toContain(
    "Error: idiom rate needs a person at a terminal: stdin is not a TTY.",
  );
});

test("the hint names idiom rate once after a run with new findings, for a person only", async () => {
  const root = await project();
  const hintLines = async (
    command: string,
    options: { json?: boolean; out?: string } = {},
    deps: Record<string, unknown> = {},
    cwd = root,
  ) => {
    const lines: string[] = [];
    const hint = createRateHint({
      cwd,
      stdinIsTTY: true,
      stderrIsTTY: true,
      env: {},
      now: () => Date.parse("2026-11-30T09:00:00.000Z"),
      ...deps,
    });
    hint.start(command, { json: options.json === true, out: options.out });
    await hint.finish((line) => lines.push(line));
    return lines;
  };
  expect(await hintLines("check")).toEqual([
    "Were these right? Rate them in seconds: idiom rate",
  ]);
  expect(await hintLines("check", { json: true })).toEqual([]);
  expect(await hintLines("decide")).toEqual([]);
  expect(await hintLines("review", {}, { stdinIsTTY: false })).toEqual([]);
  expect(await hintLines("review", {}, { stderrIsTTY: false })).toEqual([]);
  expect(await hintLines("review", {}, { env: { CI: "true" } })).toEqual([]);
  expect(await hintLines("review", {}, { env: { CLAUDECODE: "1" } })).toEqual(
    [],
  );
  // Runs stored before this command started are not this command's.
  expect(
    await hintLines(
      "check",
      {},
      { now: () => Date.parse("2026-12-01T00:00:00.000Z") },
    ),
  ).toEqual([]);

  const loose = await temporary();
  await storeRun(join(loose, "report"), [finding("q")]);
  await storeRun(join(loose, "empty"), []);
  expect(await hintLines("quick", { out: "report" }, {}, loose)).toEqual([
    "Were these right? Rate them in seconds: idiom rate report",
  ]);
  expect(await hintLines("quick", { out: "empty" }, {}, loose)).toEqual([]);
});

test("CLI: the hint follows a check on stderr, never under --json", async () => {
  const root = await project();
  // Stored "after" this process started: the check itself fails before capture.
  await storeRun(
    join(root, ".idiom", "reports", "2099-01-01T00-00-00-000Z"),
    [finding("new")],
    "2099-01-01T00:00:00.000Z",
  );
  const stderrOf = async (args: string[]) => {
    let stderr = "";
    await run(["node", "idiom", ...args, "--project", root], {
      cwd: root,
      stdout: () => {},
      stderr: (message) => {
        stderr += message;
      },
      rate: { stdinIsTTY: true, stderrIsTTY: true, env: {} },
      maintainerReport: { env: { IDIOM_NO_REPORT: "1" } },
      updateCheck: { env: { IDIOM_NO_UPDATE_CHECK: "1" } },
    });
    return stderr;
  };
  const plain = await stderrOf(["check", "missing-flow"]);
  expect(plain.match(/idiom rate/g)).toHaveLength(1);
  expect(await stderrOf(["check", "missing-flow", "--json"])).not.toContain(
    "idiom rate",
  );
});
