import type { GateReceiptOptions } from "../src/receipt/build.js";
import { verifyReceipt } from "../src/receipt/build.js";
export const receipt = () =>
  verifyReceipt({
    flow: "booking",
    noFindings: true,
    now: new Date("2026-11-29T12:00:00Z"),
  });
export const gateOptions = (): GateReceiptOptions => {
  const checked = [
    {
      flow: "booking",
      summary: {
        flow: "booking",
        runDirectory: "",
        reportPath: "",
        findings: [],
        blocking: 0,
      },
    },
  ];
  return {
    checked,
    gated: checked,
    gatedDecisions: [],
    decisionIds: new Set(),
    deferredPolicy: "fail",
    failOn: "major",
    base: "main",
    skippedWork: 0,
    digests: [],
  };
};
