import { expect, test } from "vitest";
import type { ConsoleRecord } from "../src/capture/types.js";
import {
  designRenderProblems,
  unexemptedRenderProblem,
} from "../src/design/render.js";

const origin = "http://127.0.0.1:55353";
const notFound =
  "Failed to load resource: the server responded with a status of 404 (Not Found)";

/** A failed-load console record as Chromium writes it, with its joined request. */
const failed = (
  url: string,
  resourceType: string | undefined,
  status?: number,
  text = status === undefined
    ? "Failed to load resource: net::ERR_CONNECTION_REFUSED"
    : notFound.replace("404", String(status)),
): ConsoleRecord => ({
  type: "error",
  text,
  location: { url, lineNumber: 0, columnNumber: 0 },
  ...(resourceType === undefined
    ? {}
    : { request: { resourceType, mainFrame: true, url, status } }),
});
const causes = (records: ConsoleRecord[], kind: "file" | "url" = "file") =>
  designRenderProblems(records, kind).map(({ cause }) => cause);

test("failed scripts, stylesheets and uncaught errors are render problems", () => {
  expect(
    causes([
      failed(`${origin}/support.js`, "script", 404),
      failed(`${origin}/support.js`, "script", 404),
      failed("https://cdn.test/x.css", "stylesheet"),
      failed(`${origin}/broken.css?v=1`, "stylesheet", 500),
      { type: "pageerror", text: `no ${origin}/data.json\n  at boot` },
      // Without request provenance the extension decides.
      failed(`${origin}/late.mjs`, undefined, 404),
      failed(`${origin}/late.png`, undefined, 404),
    ]),
  ).toEqual([
    "script 404 ./support.js",
    "stylesheet failed https://cdn.test/x.css (net::ERR_CONNECTION_REFUSED)",
    "stylesheet 500 ./broken.css?v=1",
    "uncaught error: no ./data.json",
    "script 404 ./late.mjs",
  ]);
  expect(
    causes([failed("https://a.test/support.js", "script", 404)], "url"),
  ).toEqual(["script 404 https://a.test/support.js"]);
});

test("other failures and console errors leave the reference rendered", () => {
  expect(
    causes([
      failed(`${origin}/hero.png`, "image", 404),
      failed(`${origin}/a.woff2`, "font", 404),
      failed(`${origin}/api.js`, "fetch", 500),
      { type: "error", text: "plain console.error" },
      { type: "warning", text: "Failed to load resource" },
    ]),
  ).toEqual([]);
});

test("a failed design step leads and is never exempted", () => {
  const text = "step 2 (click .tab) failed: Timeout 10000ms exceeded.";
  const design = {
    renderProblems: designRenderProblems(
      [
        { type: "pageerror", text: "boot" },
        { type: "design-step", text },
      ],
      "file",
    ),
  };
  for (const allowed of [undefined, ["boot", "step 2"]])
    expect(unexemptedRenderProblem(design, allowed)).toEqual({
      kind: "step",
      cause: text,
      text,
    });
});

test("allowConsole exempts by text or URL, and the next problem leads", () => {
  const design = {
    renderProblems: designRenderProblems(
      [
        failed("https://cdn.test/analytics.js", "script", 404),
        { type: "pageerror", text: "ResizeObserver loop limit exceeded" },
      ],
      "url",
    ),
  };
  expect(unexemptedRenderProblem(design, undefined)?.kind).toBe("script");
  expect(unexemptedRenderProblem(design, ["cdn.test"])?.kind).toBe("pageerror");
  expect(
    unexemptedRenderProblem(design, ["cdn.test", "ResizeObserver"]),
  ).toBeUndefined();
});
