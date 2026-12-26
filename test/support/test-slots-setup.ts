import { availableParallelism } from "node:os";
import { afterAll, expect, inject } from "vitest";
import {
  compareStartTokens,
  processAlive,
  processStartToken,
} from "../../src/process-identity.js";
import {
  acquireSlot,
  claimWaitNotice,
  slotBudget,
  slotDirectory,
  waitingLine,
} from "./test-slots.js";

// Heavy project only: this fork takes one host-wide slot before its test file
// is imported and gives it back when the file finishes (test/support/test-slots.ts).
// A setup file has no test or hook timeout, and its time is not counted in the
// file's duration budget, so queueing behind another suite fails nothing.
const budget = slotBudget(process.env, availableParallelism());

if (budget > 0) {
  const dir = slotDirectory(process.env);
  const run = inject("signalGuard")?.mainPid ?? process.ppid;
  const slot = await acquireSlot({
    dir,
    budget,
    holder: {
      pid: process.pid,
      run,
      startToken: await processStartToken(process.pid),
      file: expect.getState().testPath,
    },
    probe: {
      isAlive: processAlive,
      startToken: processStartToken,
      sameStart: compareStartTokens,
    },
    onWait: (summary) => {
      if (claimWaitNotice(dir, run))
        process.stderr.write(`${waitingLine(summary)}\n`);
    },
  });
  afterAll(() => slot.release());
  process.once("exit", () => slot.release());
}
