import { expect, test } from "vitest";
import {
  appendJsonArrayItem,
  firstMissingPath,
  type JsonPath,
  jsonTextAt,
  removeJsonArrayItem,
  removeJsonMember,
  replaceJsonText,
  setJsonValue,
} from "../src/learn/json-edit.js";

const list: JsonPath = ["checks", "gap", "scopes"];
const item = { name: "Toolbar", min: 4 };

test.each([
  ["no checks", '{\n  "version": 1\n}\n', 0],
  ["an empty document", "{}\n", 0],
  ["an inline document", '{"version": 1, "checks": {"a": 1}}', 0],
  ["an explicit empty section", '{\n  "checks": {\n    "gap": {}\n  }\n}\n', 0],
  ["an explicit empty list", '{ "checks": { "gap": { "scopes": [] } } }\n', 0],
  ["an inline list", '{"checks": {"gap": {"scopes": [1, 2]}}}', 2],
  [
    "a multi-line list",
    '{\n  "checks": {\n    "gap": {\n      "scopes": [\n        1\n      ],\n      "min": 2\n    }\n  }\n}\n',
    1,
  ],
])("removing an appended item restores %s", (_name, source, index) => {
  const created = firstMissingPath(source, list);
  const appended = appendJsonArrayItem(source, list, item) ?? "";
  expect(appended).not.toBe(source);
  expect(removeJsonArrayItem(appended, list, index, created)).toBe(source);
});

test("removing an older item keeps the newer one, and an emptied list stays unless pruned", () => {
  const source = '{\n  "checks": {}\n}\n';
  const one = appendJsonArrayItem(source, list, item) ?? "";
  const two = appendJsonArrayItem(one, list, { min: 8 }) ?? "";
  const newer = removeJsonArrayItem(two, list, 0, ["checks", "gap"]) ?? "";
  expect(newer).toBe(appendJsonArrayItem(source, list, { min: 8 }));
  expect(JSON.parse(removeJsonArrayItem(newer, list, 0) ?? "")).toEqual({
    checks: { gap: { scopes: [] } },
  });
  expect(removeJsonArrayItem(newer, list, 4)).toBeUndefined();
});

test("undoing a set restores the replaced text, or removes what it created", () => {
  const path = ["checks", "gap"];
  const held = '{ "checks": { "gap": { "min":  2 }, "z": 1 } }\n';
  const previous = jsonTextAt(held, path) ?? "";
  const set = setJsonValue(held, path, { min: 4, scope: "all" }) ?? "";
  expect(replaceJsonText(set, path, previous)).toBe(held);

  const bare = '{\n  "version": 1\n}\n';
  const created = firstMissingPath(bare, path);
  expect(created).toEqual(["checks"]);
  const nested = setJsonValue(bare, path, { min: 4 }) ?? "";
  expect(removeJsonMember(nested, path, created)).toBe(bare);
});
