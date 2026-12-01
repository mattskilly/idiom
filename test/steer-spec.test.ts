import { describe, expect, it } from "vitest";
import { parseSteerBlock, steerBlock } from "../src/steer/spec.js";

const plan = {
  verb: "quieter",
  flow: "site",
  target: "/pricing",
  run: "run-1",
} as const;

describe("idiom:steer blocks", () => {
  it("round-trips and is absent from finding-only specs", () => {
    expect(parseSteerBlock(`# Plan\n\n${steerBlock(plan)}\n`)).toEqual({
      version: 1,
      ...plan,
    });
    expect(parseSteerBlock("```idiom:finding\n{}\n```")).toBeUndefined();
  });

  it("rejects duplicate, malformed and widened blocks", () => {
    const block = steerBlock(plan);
    expect(() => parseSteerBlock(`${block}\n\n${block}`)).toThrow(
      /at most one/,
    );
    expect(() => parseSteerBlock("```idiom:steer\n{nope\n```")).toThrow(
      /malformed idiom:steer JSON/,
    );
    expect(() =>
      parseSteerBlock(
        `\`\`\`idiom:steer\n${JSON.stringify({ version: 1, ...plan, steps: [13] })}\n\`\`\``,
      ),
    ).toThrow(/invalid idiom:steer block/);
    expect(() =>
      parseSteerBlock(
        `\`\`\`idiom:steer\n${JSON.stringify({ version: 1, ...plan, run: "../x" })}\n\`\`\``,
      ),
    ).toThrow(/run must be a run ID/);
  });
});
