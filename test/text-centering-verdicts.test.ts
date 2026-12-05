import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  measureTextCentering,
  textCenteringCheck,
} from "../src/checks/text-centering.js";
import type { ChecksConfig, CheckTuple } from "../src/checks/types.js";
import { reviewStates } from "./benchmark-support.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser.close();
});

const html = () =>
  readFile(
    join(import.meta.dirname, "fixtures/text-centering/verdicts.html"),
    "utf8",
  );

async function measured(checks?: unknown) {
  const { tuples, config } = await reviewStates(
    browser,
    [{ state: "editor", html: await html() }],
    {
      ...(checks === undefined ? {} : { checks }),
      // Older captures carry no label geometry; #bare stands in for one.
      onObservations: (observations) => {
        for (const element of observations.elements) {
          if (element.selector !== "#bare" || !("signals" in element)) continue;
          const signals = element.signals;
          if (signals === undefined) continue;
          delete signals.labelInk;
          delete signals.inkCenterY;
          delete signals.textRect;
        }
      },
    },
  );
  const tuple = tuples[0] as CheckTuple;
  return { tuple, config, ...measureTextCentering(tuple, config) };
}

test("every skip condition text-centering applies is named per element", async () => {
  const { verdicts } = await measured();
  const skipped = (selector: string) => {
    const verdict = verdicts.get(selector);
    return verdict?.kind === "skipped" ? verdict.condition : verdict?.kind;
  };
  expect({
    hidden: skipped("#hidden"),
    unbounded: skipped("#unbounded"),
    field: skipped("#field"),
    inline: skipped("#inline"),
    icon: skipped("#icon"),
    wrap: skipped("#wrap"),
    bare: skipped("#bare"),
    long: skipped("#long"),
    short: skipped("#short"),
    tall: skipped("#tall"),
    loose: skipped("#loose"),
    card: skipped("#card"),
    ruled: skipped("#ruled"),
  }).toEqual({
    hidden: "hidden",
    unbounded: "unbounded",
    field: "excluded-tag",
    inline: "inline",
    icon: "no-label",
    wrap: "multi-line",
    bare: "no-geometry",
    long: "long-label",
    short: "short-box",
    tall: "tall-box",
    loose: "loose-box",
    card: "inner-owner",
    ruled: "empty-content-box",
  });
  const detail = (selector: string) => {
    const verdict = verdicts.get(selector);
    return verdict !== undefined && "detail" in verdict ? verdict.detail : "";
  };
  expect(detail("#wrap")).toMatch(/^the label wraps to \d lines/);
  expect(detail("#card")).toBe(
    "an inner box (#chip) owns the label and is measured instead",
  );
  expect(detail("#field")).toBe("<input> elements are not measured");
  expect(detail("#inline")).toBe(
    "display: inline; inline text has no box of its own",
  );
});

test("unpainted, within tolerance and reported verdicts carry what the check measured", async () => {
  const { verdicts, result } = await measured();
  expect(verdicts.get("#clipped")).toEqual({
    kind: "unpainted",
    detail: "not painted: clipped-by #clipper (inside #clipper)",
  });
  expect(verdicts.get("#centred")).toMatchObject({
    kind: "within",
    tolerance: 1.5,
    source: "the default (1.5px)",
  });
  expect(verdicts.get("#nudged")).toMatchObject({
    kind: "reported",
    candidateSelector: "#nudged",
  });
  // Grouped elements point at the candidate their group reports.
  expect(verdicts.get("#off")).toMatchObject({
    kind: "reported",
    candidateSelector: "#off",
  });
  expect(verdicts.get("#off-twin")).toMatchObject({
    kind: "reported",
    candidateSelector: "#off",
  });
  expect(result.candidates.map((c) => c.selectorHint).sort()).toEqual([
    "#nudged",
    "#off",
  ]);
});

test("a configured tolerance names checks.centeringTolerance as its source", async () => {
  const { verdicts } = await measured({ centeringTolerance: 4 });
  const nudged = verdicts.get("#nudged");
  expect(nudged).toMatchObject({
    kind: "within",
    tolerance: 4,
    source: "checks.centeringTolerance (4px)",
  });
  expect(nudged !== undefined && "detail" in nudged && nudged.detail).toMatch(
    /below the vertical centre of its 32px box, within the 4px tolerance from checks\.centeringTolerance \(4px\)$/,
  );
});

test("the check's result is exactly measureTextCentering's", async () => {
  for (const checks of [undefined, { centeringTolerance: 4 }]) {
    const { tuple, config, result } = await measured(checks);
    expect(
      textCenteringCheck.run({
        tuple,
        config: config as ChecksConfig,
        narrowViewport: false,
        tuples: [tuple],
      }),
    ).toEqual(result);
  }
});
