import { expect, test } from "vitest";
import type { CheckTuple, ObservationArtifactV2 } from "../src/checks/types.js";
import {
  ASSUMED_SHOWN,
  computeAssumedContent,
} from "../src/coverage/assumed-content.js";
import { checkSummaryContract } from "../src/interface/surfaces.js";
import {
  type ReportCoverage,
  renderCoverageHtml,
  renderCoverageMarkdown,
} from "../src/report/coverage.js";
import { observation } from "./revealed-support.js";

const tuple = (
  state: string,
  assumedContent: ObservationArtifactV2["assumedContent"],
): Pick<CheckTuple, "state" | "observations"> => ({
  state,
  observations: observation(
    [],
    assumedContent === undefined ? {} : { assumedContent },
  ),
});

test("assumed content dedupes across viewports and schemes, in flow order", () => {
  const quote = { selector: "#quote", text: "Jane Doe, CEO" };
  expect(
    computeAssumedContent(
      [
        tuple("pricing", [{ selector: "#plan", text: "$49" }]),
        tuple("home", [quote, { selector: "#stats", text: "10k users" }]),
        tuple("home", [{ ...quote, text: "Jane Doe, CEO (mobile)" }]),
      ],
      { home: "Home", pricing: "Pricing" },
    ),
  ).toEqual([
    { selector: "#quote", text: "Jane Doe, CEO", state: "Home" },
    { selector: "#stats", text: "10k users", state: "Home" },
    { selector: "#plan", text: "$49", state: "Pricing" },
  ]);
});

test("older captures give undefined; scanned with none gives []", () => {
  expect(computeAssumedContent([tuple("home", undefined)])).toBeUndefined();
  expect(computeAssumedContent([])).toBeUndefined();
  expect(computeAssumedContent([tuple("home", [])])).toEqual([]);
});

const base: ReportCoverage = {
  flow: "brand",
  purpose: "Declared review coverage",
  declaredStateCount: 1,
  states: ["a"],
  viewports: [{ name: "desktop", width: 1440, height: 900 }],
  colorSchemes: ["light"],
  selectedTuples: 1,
  successfulTuples: 1,
  commits: [],
  limitations: [],
};

test("the report lists assumed content only when there is some, escaped", () => {
  const withList: ReportCoverage = {
    ...base,
    assumedContent: [
      { selector: "#quote", text: "<b>Jane</b> & co", state: "Home" },
    ],
  };
  const markdown = renderCoverageMarkdown(withList);
  expect(markdown).toContain("### Assumed content");
  expect(markdown).toContain("these still need real data before shipping");
  expect(markdown).toContain(
    '- Home: \\#quote: "&lt;b&gt;Jane&lt;/b&gt; &amp; co"',
  );
  const html = renderCoverageHtml(withList);
  expect(html).toContain("<h3>Assumed content</h3>");
  expect(html).toContain(
    '<li>Home: #quote: "&lt;b&gt;Jane&lt;/b&gt; &amp; co"</li>',
  );
  expect(renderCoverageMarkdown(base)).not.toContain("Assumed content");
  expect(renderCoverageHtml(base)).not.toContain("Assumed content");
});

test("a long list stops after the cap with a count", () => {
  const many = Array.from({ length: ASSUMED_SHOWN + 3 }, (_, index) => ({
    selector: `#item-${index}`,
    text: "TBD",
    state: "Home",
  }));
  const html = renderCoverageHtml({ ...base, assumedContent: many });
  expect(html).toContain("<li>and 3 more</li>");
  expect(html).not.toContain(`#item-${ASSUMED_SHOWN}:`);
});

test("the check summary contract accepts assumedContent", () => {
  const summary = {
    flow: "brand",
    runDirectory: "/tmp/run",
    reportPath: "/tmp/run/report.html",
    blocking: 0,
    findings: [],
    assumedContent: [{ selector: "#quote", text: "Jane", state: "Home" }],
  };
  expect(checkSummaryContract.safeParse(summary).success).toBe(true);
  expect(
    checkSummaryContract.safeParse({
      ...summary,
      assumedContent: [{ selector: "#quote" }],
    }).success,
  ).toBe(false);
});
