import { parse } from "smol-toml";
import { expect, test } from "vitest";
import { autobuildFeatures } from "../src/autobuild/version.js";
import {
  DEPRECATED_LANDING_REASON,
  LANDING_REASON,
  landingWriter,
} from "../src/wiring/landing.js";
import { markers, sectionSpan } from "../src/wiring/sections.js";
import { AUTOBUILD_2_CONFIG } from "./support/autobuild-2-config.js";

const rule = { label: "design-review", mode: "consent" };

test("the owned rule goes before a broad leaf auto rule", () => {
  const original =
    '[project]\nname = "x" # keep\n\n[[landing]]\nfrom = "leaf"\nmode = "auto"\n';
  const result = landingWriter(original);
  expect(result.reason).toBe(LANDING_REASON);
  const parsed = parse(result.candidate);
  expect(parsed.landing).toEqual([rule, { from: "leaf", mode: "auto" }]);
  expect(parsed.project).toEqual({ name: "x" });
  expect(result.candidate).toContain('name = "x" # keep');
  expect(landingWriter(result.candidate).candidate).toBe(result.candidate);
  // Manual reversal: delete the marked block.
  const span = sectionSpan(result.candidate, markers("autobuild-landing"));
  expect(span).toBeDefined();
  if (span)
    expect(
      result.candidate.slice(0, span.start) +
        result.candidate.slice(span.end).replace(/^\n/, ""),
    ).toBe(original);
});

test("without landing rules the block is appended", () => {
  const candidate = landingWriter('[verify]\nsteps = ["test"]\n').candidate;
  expect(parse(candidate)).toEqual({
    verify: { steps: ["test"] },
    landing: [rule],
  });
});

test("a moved or edited owned block is restored before other rules", () => {
  const owned = landingWriter('[[landing]]\nmode = "auto"\n').candidate;
  const edited = owned.replace('mode = "consent"', 'mode = "auto"');
  expect(parse(landingWriter(edited).candidate).landing).toEqual([
    rule,
    { mode: "auto" },
  ]);
});

test("an effective unmarked equivalent is retained without adoption", () => {
  const original = '[[landing]]\nlabel = "design-review"\nmode = "consent"\n';
  const result = landingWriter(original);
  expect(result.candidate).toBe(original);
  expect(result.reason).toContain("Existing effective rule retained");
});

test("a shadowed equivalent still gets the owned rule first", () => {
  const original =
    '[[landing]]\nmode = "auto"\n\n[[landing]]\nlabel = "design-review"\nmode = "consent"\n';
  const parsed = parse(landingWriter(original).candidate);
  expect((parsed.landing as unknown[])[0]).toEqual(rule);
  expect(parsed.landing).toHaveLength(3);
});

test("inline landing arrays need a manual addition", () => {
  expect(() => landingWriter('landing = [{ mode = "auto" }]\n')).toThrow(
    /manual/,
  );
});

const v10 = autobuildFeatures("1.0.1");
const v17 = autobuildFeatures("1.7.0");
const v111 = autobuildFeatures("1.11.1");
const uiGlobs = ["src/ui/**", "app/**/*.tsx"];

test("Autobuild 1.1+ gets [[merge]]; paths only from 1.8", () => {
  const source = '[verify]\nsteps = ["test"]\n';
  expect(
    parse(landingWriter(source, { features: v10, uiGlobs }).candidate),
  ).toMatchObject({ landing: [rule] });
  const at17 = landingWriter(source, { features: v17, uiGlobs });
  expect(parse(at17.candidate)).toEqual({
    verify: { steps: ["test"] },
    merge: [rule],
  });
  expect(at17.reason).toContain("before 1.8 has no merge-rule paths");
  const at111 = landingWriter(source, { features: v111, uiGlobs });
  expect(parse(at111.candidate)).toEqual({
    verify: { steps: ["test"] },
    merge: [{ ...rule, paths: uiGlobs }],
  });
  expect(at111.reason).toContain("falls through to the next rule");
  expect(
    landingWriter(at111.candidate, { features: v111, uiGlobs }).candidate,
  ).toBe(at111.candidate);
  // Unknown version: legacy spelling, valid on every release.
  expect(parse(landingWriter(source, { uiGlobs }).candidate)).toMatchObject({
    landing: [rule],
  });
});

test("an invalid UI glob drops paths with a reason", () => {
  const result = landingWriter("", {
    features: v111,
    uiGlobs: ["src/**", "**/*.{tsx,jsx}"],
  });
  expect(parse(result.candidate)).toEqual({ merge: [rule] });
  expect(result.reason).toContain("not valid Autobuild paths");
});

test("hand-written [[landing]] on 1.11 keeps its key and says to run ab upgrade", () => {
  const source = '[[landing]]\nfrom = "leaf"\nmode = "auto"\n';
  const result = landingWriter(source, { features: v111, uiGlobs });
  const parsed = parse(result.candidate);
  expect(parsed.merge).toBeUndefined();
  expect(parsed.landing).toEqual([rule, { from: "leaf", mode: "auto" }]);
  expect(result.reason).toContain(DEPRECATED_LANDING_REASON);
  expect(result.reason).toContain("need the [[merge]] spelling");
});

test("hand-written [[merge]] rules are followed, even on an unknown version", () => {
  const source = '[[merge]]\nfrom = "leaf"\nmode = "auto"\n';
  const parsed = parse(landingWriter(source).candidate);
  expect(parsed.landing).toBeUndefined();
  expect(parsed.merge).toEqual([rule, { from: "leaf", mode: "auto" }]);
  const retained =
    '[[merge]]\nlabel = "design-review"\nmode = "consent"\npaths = ["ui/**"]\n';
  const kept = landingWriter(retained, { features: v111 });
  expect(kept.candidate).toBe(retained);
  expect(kept.reason).toContain("Existing effective rule retained");
});

test("both keys declared is left for a manual fix", () => {
  expect(() =>
    landingWriter('[[merge]]\nmode = "auto"\n\n[[landing]]\nmode = "auto"\n', {
      features: v111,
    }),
  ).toThrow(/Both \[\[merge\]\] and \[\[landing\]\]/);
});

test("an owned [[landing]] block becomes [[merge]]; other text is byte-identical", () => {
  const handWritten =
    '[project]\nname = "x" # keep this comment\n\n[verify.lint]\nkind = "check" # lint\ncommand = "lint"\n';
  const legacy = landingWriter(handWritten, { features: v10 }).candidate;
  expect(legacy).toContain("[[landing]]");
  const moved = landingWriter(legacy, { features: v111, uiGlobs }).candidate;
  expect(moved).toContain("[[merge]]");
  expect(moved).not.toContain("[[landing]]");
  expect(moved.startsWith(handWritten)).toBe(true);
  const span = sectionSpan(moved, markers("autobuild-landing"));
  expect(span).toBeDefined();
  expect(parse(moved).merge).toEqual([{ ...rule, paths: uiGlobs }]);
});

test("an Autobuild 2 config is refused", () => {
  expect(() => landingWriter(AUTOBUILD_2_CONFIG)).toThrow(
    "The design-review merge rule has no Autobuild 2 form",
  );
});
