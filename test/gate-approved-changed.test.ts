import { expect, test } from "vitest";
import { approvedChangedCount } from "../src/gate/approved-changed.js";
import { approvedLooks } from "./support/approved-looks.js";

test("approvedChangedCount: approvals in a state a changed route or import file owns", () => {
  const looks = [
    approvedLooks("shop", [
      ["cart", "Pay"],
      ["cart", "Edit"],
      ["checkout", "Buy"],
    ]),
  ];
  const owns = (kind: "route" | "import" | "global", state: string) => ({
    kind,
    states: [{ flow: "shop", state }],
  });
  // Approved controls whose source changed.
  expect(
    approvedChangedCount(looks, [owns("route", "cart")], "shop", "cart"),
  ).toBe(2);
  expect(
    approvedChangedCount(looks, [owns("import", "cart")], "shop", "cart"),
  ).toBe(2);
  // Approved controls whose source didn't change (only a global file, or none).
  expect(
    approvedChangedCount(
      looks,
      [owns("global", "checkout")],
      "shop",
      "checkout",
    ),
  ).toBe(0);
  expect(approvedChangedCount(looks, [], "shop", "checkout")).toBe(0);
  // No approvals.
  expect(
    approvedChangedCount(looks, [owns("route", "empty")], "shop", "empty"),
  ).toBe(0);
});
