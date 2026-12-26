import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterAll, beforeAll, expect, test } from "vitest";
import { run } from "../src/cli.js";
import { formatDesignShow, showDesignCommand } from "../src/commands/design.js";
import { initProject } from "../src/commands/init.js";
import { designRenderKey } from "../src/design/show.js";

const fixture = join(import.meta.dirname, "fixtures/design-show/board.html");
let directory: string;
let boards: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "idiom-design-show-"));
  await initProject({ project: directory, yes: true });
  const file = join(directory, ".idiom", "project.json");
  const project = JSON.parse(await readFile(file, "utf8"));
  project.viewports = [
    { name: "desktop", width: 900, height: 600 },
    { name: "mobile", width: 390, height: 700 },
  ];
  await writeFile(file, JSON.stringify(project));
  boards = join(directory, "designs");
  await mkdir(boards);
  await copyFile(fixture, join(boards, "board.html"));
  await writeFile(
    join(boards, "broken.html"),
    '<!doctype html><p>Template</p><script>throw new Error("boot failed")</script>',
  );
  await writeFile(
    join(boards, "unscripted.html"),
    '<!doctype html><p>Template</p><script src="./missing.js"></script>',
  );
  const state = (id: string, design?: string) => ({
    id,
    description: id,
    url: "/",
    expect: {},
    ...(design === undefined ? {} : { design }),
  });
  await writeFile(
    join(directory, ".idiom", "flows", "studio.json"),
    JSON.stringify({
      id: "studio",
      title: "Studio",
      intent: [],
      setup: [],
      states: [
        state("styles", "designs/board.html"),
        state("bare"),
        state("broken", "designs/broken.html"),
        state("unscripted", "designs/unscripted.html"),
      ],
      viewports: ["desktop", "mobile"],
    }),
  );
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

const show = (
  state: string,
  options: Partial<Parameters<typeof showDesignCommand>[0]> = {},
) =>
  showDesignCommand({ state, flow: "studio", project: directory, ...options });
const noBrowser = {
  browserLauncher: () => Promise.reject(new Error("browser launched")),
};
const rendered = (...parts: string[]) =>
  join(directory, ".idiom", "designs", "rendered", ...parts);

test("renders the board and reads its control facts without running a check", async () => {
  const { result, text } = await show("styles");
  const [reference] = result.references;
  if (!reference) throw new Error("no reference");
  const { controls, ...board } = reference;
  expect(board).toEqual({
    name: "design",
    source: "designs/board.html",
    kind: "file",
    renderRoot: boards,
    entry: join(boards, "board.html"),
    viewport: { name: "desktop", width: 900, height: 600 },
    colorScheme: "light",
    image: rendered("studio", "styles", "design", "desktop", "board.png"),
    rendered: "now",
  });
  // Captures are taken at twice the CSS size.
  expect(PNG.sync.read(await readFile(board.image)).width).toBe(1800);
  expect(await readFile(rendered(".gitignore"), "utf8")).toBe("*\n");
  const runs = await access(join(directory, ".idiom", "reports", "studio"))
    .then(() => true)
    .catch(() => false);
  expect(runs).toBe(false);

  const radio = (name: string, tooltip: string, icon: string) => ({
    role: "radio",
    name,
    tooltip,
    tooltipSource: "title",
    icon,
    iconSize: { width: 16, height: 16 },
    selected: name === "Filled",
  });
  expect(controls).toEqual([
    {
      role: "radiogroup",
      name: "Icon style",
      options: [
        radio("Outline", "Outline icons", "outline"),
        radio("Filled", "Filled icons", "filled"),
        radio("Duotone", "Duotone icons", "Duotone"),
        radio("None", "No icons", "none"),
      ],
    },
    {
      role: "group",
      name: "Layout",
      inferred: true,
      options: [
        { role: "button", name: "Grid", text: "Grid", selected: false },
        { role: "button", name: "List", text: "List", selected: true },
      ],
    },
    { role: "button", name: "Reset", text: "Reset" },
    {
      role: "combobox",
      name: "Size",
      options: [
        { role: "option", name: "Small", text: "Small", selected: false },
        { role: "option", name: "Large", text: "Large", selected: true },
      ],
    },
    {
      role: "button",
      name: "Apply",
      text: "Apply",
      tooltip: "Applies to every page",
      tooltipSource: "aria-describedby",
      component: "Button",
      variant: "primary",
      size: "md",
    },
    { role: "button", name: "Cancel", text: "Cancel" },
    { role: "button", name: "Save", text: "Save" },
  ]);
  expect(text).toContain('1. radiogroup "Icon style", 4 options');
});

test("a fresh render is reused without a browser until the board changes", async () => {
  await show("styles", { viewport: "mobile" });
  const again = await show("styles", {
    viewport: "mobile",
    dependencies: noBrowser,
  });
  expect(again.result.references[0]).toMatchObject({
    rendered: "reused",
    viewport: { name: "mobile", width: 390, height: 700 },
    image: rendered("studio", "styles", "design", "mobile", "board.png"),
  });
  expect(again.result.references[0]?.controls).toHaveLength(7);
  // Any file beside the board may be one it loads.
  await writeFile(join(boards, "tokens.css"), ":root{}");
  await expect(
    show("styles", { viewport: "mobile", dependencies: noBrowser }),
  ).rejects.toThrow("browser launched");
  await expect(show("styles", { viewport: "tablet" })).rejects.toThrow(
    'Unknown project viewport "tablet"',
  );
});

test("a board that does not render exits 2 with the cause and keeps nothing", async () => {
  const errors: string[] = [];
  const code = await run(
    ["node", "idiom", "design", "show", "broken", "--project", directory],
    { stdout: () => {}, stderr: (line) => errors.push(line) },
  );
  expect(code).toBe(2);
  expect(errors.join("")).toContain(
    "studio/broken reference design did not render: uncaught error: boot failed",
  );
  await expect(show("unscripted")).rejects.toThrow("script 404 ./missing.js");
  await expect(access(rendered("studio", "broken"))).rejects.toThrow();
});

test("a state with no design says so and exits 0, or 2 with --require", async () => {
  const cli = async (...args: string[]) => {
    const out: string[] = [];
    const code = await run(
      [
        "node",
        "idiom",
        "design",
        "show",
        "bare",
        "--project",
        directory,
      ].concat(args),
      { stdout: (line) => out.push(line), stderr: () => {} },
    );
    return { code, out: out.join("") };
  };
  expect(await cli()).toEqual({
    code: 0,
    out: "no design attached to studio/bare\nAttach one: idiom design add bare <board> --flow studio\n",
  });
  expect(JSON.parse((await cli("--json")).out)).toMatchObject({
    state: "bare",
    flow: "studio",
    references: [],
  });
  expect((await cli("--require")).code).toBe(2);
});

test("the text form lists how to open the board and each control", () => {
  expect(
    formatDesignShow({
      state: "styles",
      flow: "studio",
      references: [
        {
          name: "design",
          source: "designs/board.html?view=panel",
          kind: "file",
          renderRoot: "/app/designs",
          entry: "/app/designs/board.html",
          steps: 1,
          viewport: { name: "desktop", width: 900, height: 600 },
          colorScheme: "light",
          image: "/app/board.png",
          rendered: "reused",
          controls: [
            {
              role: "radiogroup",
              name: "Icon style",
              options: [
                {
                  role: "radio",
                  name: "Filled",
                  tooltip: "Filled icons",
                  icon: "filled",
                  iconSize: { width: 16, height: 16 },
                  selected: true,
                },
              ],
            },
            {
              role: "button",
              name: "Save page",
              text: "Save",
              component: "Button",
              variant: "primary",
              size: "md",
            },
          ],
        },
      ],
    }),
  ).toBe(`Design for studio/styles
design: designs/board.html?view=panel (1 step)
  renders from: /app/designs
  open: board.html?view=panel
  viewport: desktop 900x600, light
  image: /app/board.png (reused)
  controls:
    1. radiogroup "Icon style", 1 option
       - radio "Filled" · tooltip "Filled icons" · icon filled 16×16 · selected
    2. button "Save page" · text "Save" · component Button, variant primary, size md
Compare this state: idiom check studio --states styles`);
});

test("a render's key covers the version, view, steps and viewport", () => {
  const base: Parameters<typeof designRenderKey>[0] = {
    idiomVersion: "1.0.0",
    reference: { source: "board.html" },
    viewport: { name: "desktop", width: 900, height: 600 },
    colorScheme: "light",
    capture: { fullPage: true },
    allowConsole: [],
    fingerprint: "a",
  };
  const keys = [
    base,
    { ...base, idiomVersion: "1.0.1" },
    { ...base, reference: { source: "board.html", query: "view=panel" } },
    {
      ...base,
      reference: {
        source: "board.html",
        steps: [{ action: "click" as const, selector: ".tab" }],
      },
    },
    { ...base, viewport: { ...base.viewport, width: 901 } },
    { ...base, componentMarkers: { tags: ["ds-*"] } },
  ].map(designRenderKey);
  expect(new Set(keys).size).toBe(keys.length);
  expect(designRenderKey({ ...base })).toBe(keys[0]);
});
