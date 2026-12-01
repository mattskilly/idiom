import { describe, expect, test } from "vitest";
import {
  CLAUDE_HOOK_COMMAND,
  CLAUDE_HOOK_MATCHER,
  CLAUDE_HOOK_TIMEOUT,
  claudeHookRemover,
  claudeHookState,
  claudeHookWriter,
} from "../src/wiring/claude-hook.js";

const ours = {
  type: "command",
  command: CLAUDE_HOOK_COMMAND,
  timeout: CLAUDE_HOOK_TIMEOUT,
};
const group = { matcher: CLAUDE_HOOK_MATCHER, hooks: [ours] };
const userHook = { type: "command", command: "prettier --write" };
const json = (value: unknown, indent: string | number = 2) =>
  `${JSON.stringify(value, null, indent)}\n`;

describe("claudeHookWriter", () => {
  test("creates the canonical file, and a second pass changes nothing", () => {
    const created = claudeHookWriter("").candidate;
    expect(created).toBe(json({ hooks: { PostToolUse: [group] } }));
    expect(claudeHookWriter(created).candidate).toBe(created);
  });

  test("merges without clobbering permissions, other events or other PostToolUse groups", () => {
    const settings = {
      permissions: { allow: ["Bash(ls)"] },
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [userHook] }],
        PostToolUse: [{ matcher: "Write", hooks: [userHook] }],
      },
    };
    const source = json(settings);
    const candidate = claudeHookWriter(source).candidate;
    expect(JSON.parse(candidate)).toEqual({
      ...settings,
      hooks: {
        ...settings.hooks,
        PostToolUse: [...settings.hooks.PostToolUse, group],
      },
    });
    // Canonical input: every original line survives in order.
    const added = candidate.split("\n");
    for (const line of source.split("\n")) expect(added).toContain(line);
  });

  test("keeps the file's indent and missing trailing newline", () => {
    for (const indent of ["    ", "\t"]) {
      const source = JSON.stringify({ model: "x" }, null, indent);
      const candidate = claudeHookWriter(source).candidate;
      expect(candidate).toBe(
        JSON.stringify(
          { model: "x", hooks: { PostToolUse: [group] } },
          null,
          indent,
        ),
      );
    }
  });

  test("replaces a stale Idiom handler in place and keeps a user's handler in its group", () => {
    const stale = {
      type: "command",
      command: "idiom hook post-tool-use",
      timeout: 4,
    };
    const source = json({
      hooks: {
        PostToolUse: [
          { matcher: "Edit|Write", hooks: [userHook, stale] },
          { matcher: "Write", hooks: [{ ...stale }] },
        ],
      },
    });
    expect(claudeHookState(source)).toBe("stale");
    const candidate = claudeHookWriter(source).candidate;
    expect(JSON.parse(candidate).hooks.PostToolUse).toEqual([
      { matcher: "Edit|Write", hooks: [userHook, ours] },
    ]);
    expect(claudeHookState(candidate)).toBe("wired");
  });

  test.each([
    ["invalid JSON", "{ nope"],
    ["comments", '// note\n{"hooks": {}}\n'],
    ["an array root", "[]\n"],
    ["hooks not an object", '{"hooks": []}\n'],
    ["PostToolUse not an array", '{"hooks": {"PostToolUse": {}}}\n'],
  ])("refuses %s", (_label, source) => {
    expect(() => claudeHookWriter(source)).toThrow();
  });
});

describe("claudeHookRemover", () => {
  test("takes out only Idiom's handler and the containers that emptied", () => {
    const shared = json({
      model: "x",
      hooks: {
        PostToolUse: [
          { matcher: "Write", hooks: [userHook] },
          { matcher: "Edit", hooks: [userHook, ours] },
        ],
      },
    });
    expect(JSON.parse(claudeHookRemover(shared).candidate)).toEqual({
      model: "x",
      hooks: {
        PostToolUse: [
          { matcher: "Write", hooks: [userHook] },
          { matcher: "Edit", hooks: [userHook] },
        ],
      },
    });
    const alone = claudeHookWriter(json({ model: "x" })).candidate;
    expect(claudeHookRemover(alone).candidate).toBe(json({ model: "x" }));
  });

  test("leaves a file without Idiom's handler byte-identical and never creates one", () => {
    const source = '{"model":"x"}';
    expect(claudeHookRemover(source).candidate).toBe(source);
    expect(claudeHookRemover("").candidate).toBe("");
  });
});

test("claudeHookState ignores whitespace", () => {
  expect(claudeHookState('{"model": "x"}')).toBe("missing");
  const wired = JSON.parse(claudeHookWriter("").candidate);
  expect(claudeHookState(JSON.stringify(wired))).toBe("wired");
});
