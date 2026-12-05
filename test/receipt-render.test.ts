import { expect, test } from "vitest";
import {
  renderReceiptHtml,
  renderReceiptMarkdown,
} from "../src/receipt/render.js";
import { receipt } from "./receipt-support.js";

test("a receipt shows coverage, fixed findings, and honoured decisions", () => {
  const r = receipt();
  r.flows = [
    {
      flow: "booking",
      states: ["confirmation"],
      viewports: ["phone"],
      colorSchemes: ["dark"],
      tuples: { covered: 1, selected: 1 },
    },
  ];
  r.fixed = [
    {
      rule: "contrast",
      severity: "major",
      state: "confirmation",
      viewport: "phone",
      problem: "Readable labels",
    },
  ];
  r.decisions = { accepted: 1, rejected: 2, acknowledged: 3 };
  r.rules = ["contrast"];
  for (const output of [renderReceiptMarkdown(r), renderReceiptHtml(r)])
    for (const fact of [
      "confirmation",
      "phone",
      "dark",
      "Rules run",
      "Findings fixed",
      "Decisions honoured",
      "1 accepted, 2 rejected, 3 acknowledged",
    ])
      expect(output).toContain(fact);
});
test("worst-case markdown stays under sixty lines and hostile content remains text", () => {
  const r = receipt();
  r.flows = [
    {
      flow: "booking\nother",
      states: Array.from({ length: 60 }, (_, n) => `state${n}\nline`),
      viewports: ["phone"],
      colorSchemes: ["light"],
      tuples: { covered: 60, selected: 60 },
    },
  ];
  const f = {
    rule: "<img src=x onerror=alert(1)>",
    severity: "major",
    state: "s",
    viewport: "v",
    problem:
      "https://example.test/\n| /Users/someone/project/secret /repo/project/file",
  };
  r.fixed = Array(200).fill(f);
  r.open = Array(200).fill(f);
  r.notes = Array(20).fill("Long\nmultiline\nnotes");
  const markdown = renderReceiptMarkdown(r),
    html = renderReceiptHtml(r);
  expect(markdown.split("\n").length).toBeLessThan(60);
  expect(markdown).toContain("\\|");
  for (const output of [markdown, html]) {
    expect(output).not.toContain("/Users/");
    expect(output).not.toContain("/repo/project");
    expect(output).toContain("https://example.test/");
  }
  expect(html).not.toContain("<img src=x");
  expect(html).toContain('http-equiv="Content-Security-Policy"');
  expect(html.match(/<!doctype html>/g)).toHaveLength(1);
  expect(html).not.toMatch(/<(script|link|iframe|object|embed)\b/);
});
