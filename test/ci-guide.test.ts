import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { CI_PROVIDERS, ciWriter } from "../src/ci/recipes.js";
import { createProgram } from "../src/cli.js";

const root = join(import.meta.dirname, "..");
const guide = await readFile(
  join(root, "site/docs/run-idiom-in-any-ci.md"),
  "utf8",
);
const fences = [
  ...guide.matchAll(/^```(\S*)(?: (\S+))?\n([\s\S]*?)^```$/gm),
].map((match) => ({
  language: match[1],
  tag: match[2],
  text: match[3] as string,
}));

test("each provider block is exactly the file idiom init --ci writes", () => {
  for (const provider of CI_PROVIDERS) {
    const block = fences.find((fence) => fence.tag === provider);
    expect(block, provider).toBeDefined();
    const text = block?.text ?? "";
    // Pins move with each release; the rest of the recipe must not drift.
    const pin = (name: string) =>
      new RegExp(`${name}(?::|=) ?"?(?:\\$\\{${name}:-)?([0-9][^"}\\s]*)`).exec(
        text,
      )?.[1] ?? "";
    expect(text).toBe(
      ciWriter(provider, "", {
        idiomVersion: pin("IDIOM_VERSION"),
        playwrightVersion: pin("IDIOM_PLAYWRIGHT_VERSION"),
        defaultBranch: "main",
        setup: { manager: "npm", command: "npm ci" },
        projectPath: ".",
      }).candidate,
    );
  }
});

test("the guide's commands and options exist, and it names every provider", () => {
  const program = createProgram();
  const lines = fences
    .filter((fence) => fence.language === "sh")
    .flatMap((fence) => fence.text.split("\n"))
    .filter((line) => /^idiom /.test(line));
  expect(lines.length).toBeGreaterThan(5);
  for (const line of lines) {
    const name = /^idiom (?:--project \S+ )?([a-z-]+)/.exec(line)?.[1];
    const command = program.commands.find((entry) => entry.name() === name);
    expect(command, line).toBeDefined();
    const known = new Set(command?.options.map((option) => option.long));
    for (const [flag] of line.matchAll(/--[a-z][a-z-]*/g))
      if (flag !== "--project")
        expect(known, `${line}: ${flag}`).toContain(flag);
  }
  const named = new Set(
    lines.flatMap((line) => /--ci ([a-z]+)/.exec(line)?.[1] ?? []),
  );
  expect([...named].sort()).toEqual([...CI_PROVIDERS].sort());
});

test("the exit-code table lists 0 to 4, the codes the command reference documents", async () => {
  const codes = (text: string) =>
    [...text.matchAll(/^\| `(\d)` \|/gm)].map((match) => match[1]);
  const commands = await readFile(join(root, "docs/commands.md"), "utf8");
  const reference = commands
    .split("## Exit codes and setup failures\n")[1]
    ?.split("\n## ")[0];
  expect(codes(guide)).toEqual(["0", "1", "2", "3", "4"]);
  expect(codes(reference ?? "")).toEqual(codes(guide));
  expect(guide).toContain("](/docs/commands#exit-codes-and-setup-failures)");
});
