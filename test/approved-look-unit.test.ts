import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  approvedLookDefaults,
  compareCopy,
  compareLooks,
  formatChange,
  styleProjection,
} from "../src/approved/compare.js";
import { groupApprovableControls } from "../src/approved/discover.js";
import { classifyPreviousAll } from "../src/approved/replace.js";
import type {
  ApprovedControl,
  ApprovedFile,
  ApprovedLookDiscovery,
  ApprovedLookFingerprint,
  ApprovedLookObservation,
} from "../src/approved/schema.js";
import {
  approvedCropPath,
  approvedDirectory,
  approvedTargetsFor,
  commitApproval,
  commitApprovals,
  listApprovals,
  readApprovedLooks,
  removeApproval,
  removeStateApprovals,
} from "../src/approved/store.js";
import { approvedLookCheck } from "../src/checks/approved-look.js";
import { checksConfigFrom } from "../src/checks/registry.js";
import type { ChecksConfig, CheckTuple } from "../src/checks/types.js";
import { IdiomError } from "../src/errors.js";
import { checksConfigSchema } from "../src/schemas/project.js";
import { invariantObservations, invariantTuple } from "./invariant-support.js";

/** A tile: a 64px preview above a normal-weight label, no frame. */
const tile = (
  overrides: Partial<ApprovedLookFingerprint> = {},
  weight = 400,
): ApprovedLookFingerprint => ({
  version: 1,
  box: { width: 96, height: 100 },
  radius: [0, 0, 0, 0],
  border: { width: [0, 0, 0, 0], style: "none", color: "none" },
  fill: "transparent",
  padding: [0, 0, 0, 0],
  parts: [
    { kind: "image", rect: { x: 16, y: 0, width: 64, height: 64 } },
    {
      kind: "text",
      text: "Two rows",
      font: { family: "inter", weight, size: 14 },
      rect: { x: 18, y: 72, width: 60, height: 18 },
    },
  ],
  gaps: [8],
  ...overrides,
});

test("label frame: v2 approvals compare it; v1 approvals ignore it", () => {
  const frame = {
    rect: { x: 10, y: 68, width: 76, height: 26 },
    radius: [8, 8, 8, 8] as [number, number, number, number],
    border: {
      width: [1, 1, 1, 1] as [number, number, number, number],
      style: "solid",
      color: "rgb(204, 204, 204)",
    },
    fill: "rgb(242, 244, 247)",
    padding: [4, 8, 4, 8] as [number, number, number, number],
  };
  const labelled = (
    version: 1 | 2,
    labelFrame?: typeof frame,
  ): ApprovedLookFingerprint => {
    const look = tile({ version });
    const label = look.parts[1];
    if (label && labelFrame) label.frame = labelFrame;
    return look;
  };
  const changes = (
    approved: ApprovedLookFingerprint,
    now = labelled(2, frame),
  ) => compareLooks(approved, now).map(formatChange);
  expect(changes(labelled(2))).toEqual([
    'label "Two rows" border-radius 0px → 8px',
    'label "Two rows" border-width 0px → 1px',
    'label "Two rows" background transparent → rgb(242, 244, 247)',
    'label "Two rows" padding 0px → 4px 8px 4px 8px',
  ]);
  // Approved before label frames were recorded: no false drift.
  expect(changes(labelled(1))).toEqual([]);
  expect(changes(labelled(2, frame))).toEqual([]);
  expect(
    changes(
      labelled(2, {
        ...frame,
        border: { ...frame.border, color: "rgb(0, 0, 0)" },
      }),
    ),
  ).toEqual([
    'label "Two rows" border-color rgb(0, 0, 0) → rgb(204, 204, 204)',
  ]);
  // A transparent, padding-only frame is no background change.
  expect(
    changes(
      labelled(2),
      labelled(2, {
        ...frame,
        radius: [0, 0, 0, 0],
        border: { width: [0, 0, 0, 0], style: "none", color: "none" },
        fill: "transparent",
      }),
    ),
  ).toEqual(['label "Two rows" padding 0px → 4px 8px 4px 8px']);
});

test("compareLooks: tolerances, exact weight and family, and part order paired by text", () => {
  expect(compareLooks(tile(), tile())).toEqual([]);
  expect(
    compareLooks(tile(), tile({ box: { width: 97, height: 100 } })),
  ).toEqual([]);
  expect(
    compareLooks(tile(), tile({ box: { width: 98, height: 100 } })).map(
      formatChange,
    ),
  ).toEqual(["width 96px → 98px"]);
  expect(compareLooks(tile(), tile({}, 500)).map(formatChange)).toEqual([
    'label "Two rows" font-weight 400 → 500',
  ]);
  const serif = tile();
  const label = serif.parts[1];
  if (label?.font) label.font.family = "georgia";
  expect(compareLooks(tile(), serif).map(formatChange)).toEqual([
    'label "Two rows" font-family inter → georgia',
  ]);
  // The label moves inside a new card frame and turns bold.
  const carded = tile(
    {
      parts: [
        {
          kind: "frame",
          rect: { x: 0, y: 0, width: 96, height: 100 },
          radius: [12, 12, 12, 12],
          border: { width: [1, 1, 1, 1], style: "solid", color: "#ccc" },
          fill: "transparent",
        },
        { kind: "image", rect: { x: 16, y: 0, width: 64, height: 64 } },
        {
          kind: "text",
          text: "Two rows",
          font: { family: "inter", weight: 700, size: 14 },
          rect: { x: 18, y: 72, width: 60, height: 18 },
        },
      ],
      gaps: [0, 8],
    },
    700,
  );
  const changes = compareLooks(tile(), carded).map(formatChange);
  expect(changes).toContain("parts image, text → frame, image, text");
  expect(changes).toContain('label "Two rows" font-weight 400 → 700');
  // Wider tolerances suppress a 3px change.
  expect(
    compareLooks(tile(), tile({ box: { width: 99, height: 100 } }), {
      ...approvedLookDefaults,
      size: 4,
    }),
  ).toEqual([]);
});

const control = (
  look: ApprovedLookFingerprint = tile(),
  viewport = "desktop",
): ApprovedControl => ({
  id: "editor--two-rows-abc123",
  state: "editor",
  target: "Two rows",
  match: "name",
  selector: "button#two",
  name: "Two rows",
  approvedAt: "2026-12-10T00:00:00.000Z",
  commit: "abc",
  runId: "run-1",
  looks: [
    {
      viewport,
      colorScheme: "dark",
      fingerprint: look,
      crop: "studio/editor--two-rows-abc123--desktop--dark.png",
    },
  ],
});
const file = (controls: ApprovedControl[]): ApprovedFile => ({
  version: 1,
  flow: "studio",
  controls,
});
const found = (look: ApprovedLookFingerprint): ApprovedLookObservation => ({
  target: "Two rows",
  status: "found",
  match: "name",
  selector: "button#two",
  name: "Two rows",
  rect: { x: 10, y: 20, width: 96, height: 100 },
  fingerprint: look,
});
const run = (
  observed: ApprovedLookObservation[] | undefined,
  config: ChecksConfig,
  tuple: Partial<CheckTuple> = {},
) =>
  approvedLookCheck.run({
    tuple: {
      ...invariantTuple({
        ...invariantObservations(),
        ...(observed === undefined ? {} : { approvedLooks: observed }),
      }),
      ...tuple,
    },
    narrowViewport: false,
    config,
  });
const approved = (
  controls: ApprovedControl[] = [control()],
  settings: unknown = {},
): ChecksConfig => ({
  ...checksConfigFrom(checksConfigSchema.parse(settings)),
  approvedLooks: [file(controls)],
});

test("approved-look: skips, unavailable, missing and drift findings", () => {
  expect(run([], checksConfigFrom()).coverage).toMatchObject({
    status: "skipped",
    reason: "no approved controls in this state",
  });
  expect(
    run([], approved(undefined, { approvedLook: { enabled: false } })).coverage,
  ).toMatchObject({ status: "skipped", reason: "approved look disabled" });
  expect(
    run([found(tile({}, 700))], approved(), {
      designs: [{} as never],
    }).coverage.status,
  ).toBe("skipped");
  const asset = {
    ...approved(),
    briefs: [
      {
        slug: "tiles",
        title: "Tiles",
        decision: "Cards",
        eligible: true as const,
        source: { kind: "design-asset" as const, name: "tiles" },
        criteria: [
          {
            index: 0,
            statement: "cards",
            assertions: [
              {
                flow: "studio",
                state: "editor",
                selector: "button#two",
                tolerance: 1,
                width: 96,
              } as never,
            ],
          },
        ],
      },
    ],
  };
  expect(run([found(tile({}, 700))], asset).coverage.reason).toBe(
    "state links a design; approved looks give way to it",
  );
  expect(run(undefined, approved()).coverage.status).toBe("unavailable");

  const missing = run(
    [
      {
        target: "Two rows",
        status: "missing",
        reason: "no element matches it as a selector or accessible name",
      },
    ],
    approved(),
  );
  expect(missing.candidates).toHaveLength(1);
  expect(missing.candidates[0]).toMatchObject({
    severity: "major",
    rule: "idiom:approved-look",
    approvedLook: { status: "missing" },
  });
  expect(missing.candidates[0]?.explanation).toContain(
    "Approved control `Two rows` was not found in editor",
  );

  const bolder = run([found(tile({}, 700))], approved());
  const boldest = run(
    [found(tile({ box: { width: 120, height: 100 } }, 800))],
    approved(),
  );
  expect(bolder.coverage.status).toBe("ran");
  expect(bolder.candidates).toHaveLength(1);
  expect(bolder.candidates[0]?.explanation).toBe(
    'Approved look of `Two rows` changed: label "Two rows" font-weight 400 → 700.',
  );
  expect(bolder.candidates[0]?.fix).toContain(
    'idiom approve studio editor "Two rows" --reason',
  );
  expect(bolder.candidates[0]?.fix).toContain(
    'idiom_approve {"flow":"studio","state":"editor","target":"Two rows","reason":',
  );
  expect(boldest.candidates[0]?.fingerprintHint).toBe(
    bolder.candidates[0]?.fingerprintHint,
  );
  expect(run([found(tile())], approved()).candidates).toEqual([]);

  // No approved look at this viewport: a coverage note, no finding.
  const elsewhere = run(
    [found(tile({}, 700))],
    approved([control(tile(), "mobile")]),
  );
  expect(elsewhere.candidates).toEqual([]);
  expect(elsewhere.coverage.reason).toContain(
    "no approved look at desktop/dark",
  );
});

test("approved-look: per-look and legacy groups, sampled copies, and the measurement cap", () => {
  const group = { selector: "a.tile", attributes: {}, copies: 3 };
  const restyled = {
    selector: "a.tile:nth-of-type(2)",
    rect: { x: 0, y: 0, width: 96, height: 100 },
    fingerprint: tile({ radius: [8, 8, 8, 8] }),
  };
  const withCopies = (copiesSeen?: number) =>
    ({
      ...found(tile()),
      copies: [restyled],
      ...(copiesSeen === undefined ? {} : { copiesSeen }),
    }) as ApprovedLookObservation;
  // Grouped at desktop, alone on mobile: copies are compared only where grouped.
  const perLook = control();
  const [desktop] = perLook.looks;
  if (!desktop) throw new Error("no look");
  perLook.looks = [
    { ...desktop, group },
    { ...desktop, viewport: "mobile", crop: "studio/mobile.png" },
  ];
  expect(
    run([withCopies()], approved([perLook])).candidates[0]?.explanation,
  ).toContain("1 of 1 copies");
  expect(
    run([withCopies()], approved([perLook]), { viewport: "mobile" }).candidates,
  ).toEqual([]);
  // Capture measures each tuple's own group.
  const targetsAt = (viewport: string) =>
    approvedTargetsFor([file([perLook])], "studio", "editor", {
      viewport,
      colorScheme: "dark",
    });
  expect(targetsAt("desktop")).toEqual([
    { target: "Two rows", group: { selector: "a.tile", attributes: {} } },
  ]);
  expect(targetsAt("mobile")).toEqual([{ target: "Two rows" }]);
  // A store written before groups moved onto looks still compares copies,
  // and a grouped finding names the --all re-approve, command and tool call.
  const legacy = run([withCopies()], approved([{ ...control(), group }]));
  expect(legacy.candidates).toHaveLength(1);
  expect(legacy.candidates[0]?.fix).toContain(
    "idiom approve studio editor --all --reason",
  );
  expect(legacy.candidates[0]?.fix).toContain('"all":true');
  // A sampled group says so in coverage.
  expect(
    run([withCopies(249)], approved([{ ...control(), group }])).coverage.reason,
  ).toContain("`Two rows`: compared 1 of 249 copies, sampled evenly");

  // Past the per-state measurement cap: not measured, never missing.
  const many = Array.from({ length: 201 }, (_, i) => ({
    ...control(),
    id: `editor--c${String(i).padStart(3, "0")}-abc123`,
    target: `c${String(i).padStart(3, "0")}`,
  }));
  const measured = many
    .slice(0, 200)
    .map((entry) => ({ ...found(tile()), target: entry.target }));
  const capped = run(measured, approved(many));
  expect(capped.candidates).toEqual([]);
  expect(
    capped.coverage.reason?.split(
      "1 approved control(s) not measured (cap 200)",
    ),
  ).toHaveLength(2);
});

let directory: string | undefined;
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

/** Every file under `root`, by relative path, with its bytes. */
async function snapshot(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files.set(path.slice(root.length), await readFile(path, "base64"));
    }
  return files;
}

test("store: commit, list, failed re-approve rolls back, re-approve replaces stale crops, remove; bad input refused", async () => {
  directory = await mkdtemp(join(tmpdir(), "idiom-approved-"));
  const root = directory;
  const store = approvedDirectory(root);
  const crop = (viewport: string) =>
    approvedCropPath("studio", "editor--two-rows-abc123", viewport, "dark");
  const stage = async (name: string, paths: string[], bytes: string) => {
    const staged = join(store, `.staging-${name}`);
    for (const path of paths) {
      await mkdir(join(staged, "studio"), { recursive: true });
      await writeFile(join(staged, path), bytes);
    }
    return staged;
  };
  const both = control();
  const [desktop] = both.looks;
  if (!desktop) throw new Error("no look");
  both.looks.push({ ...desktop, viewport: "mobile", crop: crop("mobile") });
  expect(
    await commitApproval(
      root,
      "studio",
      both,
      await stage("a", [crop("desktop"), crop("mobile")], "png-a"),
    ),
  ).toMatchObject({ replaced: false });
  expect(await listApprovals(root)).toHaveLength(1);
  await rm(join(store, ".staging-a"), { recursive: true });

  // A re-approve that fails after placing one crop changes nothing.
  const before = await snapshot(store);
  const changed = { ...both, approvedAt: "2026-12-11T00:00:00.000Z" };
  const staged = await stage("b", [crop("desktop"), crop("mobile")], "png-b");
  await expect(
    commitApproval(root, "studio", changed, staged, {
      afterCrop: (index) => {
        if (index === 1) throw new Error("disk full");
      },
    }),
  ).rejects.toThrow("disk full");
  await rm(staged, { recursive: true });
  expect(await snapshot(store)).toEqual(before);

  // Re-approve at one viewport: the mobile crop no longer belongs to it.
  expect(
    await commitApproval(
      root,
      "studio",
      control(),
      await stage("c", [crop("desktop")], "png-c"),
    ),
  ).toMatchObject({ replaced: true });
  await rm(join(store, ".staging-c"), { recursive: true });
  expect(await readFile(join(store, crop("desktop")), "utf8")).toBe("png-c");
  await expect(readFile(join(store, crop("mobile")))).rejects.toThrow();
  expect(
    (await readApprovedLooks(directory))[0]?.controls[0]?.looks,
  ).toHaveLength(1);
  expect(
    await removeApproval(directory, "studio", "editor", "Two rows"),
  ).toMatchObject({ removed: true });
  await expect(readFile(join(store, crop("desktop")))).rejects.toThrow();
  expect(await readApprovedLooks(directory)).toEqual([]);

  expect(() => approvedCropPath("../x", "id", "desktop", "dark")).toThrow(
    IdiomError,
  );
  expect(() => approvedCropPath("studio", "id", "../desktop", "dark")).toThrow(
    IdiomError,
  );
  await mkdir(store, { recursive: true });
  await writeFile(join(store, "studio.json"), "{not json");
  await expect(readApprovedLooks(directory)).rejects.toThrow(IdiomError);
});

test("copies compare on style only: content, size and position differences are not changes", () => {
  const other = tile({
    box: { width: 120, height: 104 },
    parts: [
      { kind: "image", rect: { x: 28, y: 0, width: 64, height: 64 } },
      {
        kind: "text",
        text: "Three rows, wider",
        font: { family: "inter", weight: 400, size: 14 },
        rect: { x: 4, y: 72, width: 112, height: 18 },
      },
    ],
  });
  expect(styleProjection(other)).toBe(styleProjection(tile()));
  expect(compareCopy(tile(), other)).toEqual([]);
  const restyled = tile({ radius: [0, 0, 0, 0], fill: "rgb(255, 238, 238)" });
  const rounded = tile({ radius: [8, 8, 8, 8] });
  expect(styleProjection(rounded)).not.toBe(styleProjection(restyled));
  expect(compareCopy(rounded, restyled).map(formatChange)).toEqual([
    "border-radius 8px → 0px",
    "background transparent → rgb(255, 238, 238)",
  ]);
  expect(compareCopy(tile(), tile({}, 700)).map(formatChange)).toEqual([
    "label 1 font-weight 400 → 700",
  ]);
  expect(styleProjection(tile({}, 700))).not.toBe(styleProjection(tile()));
});

test("groupApprovableControls: clean repeated groups collapse to one; dirty ones, state splits and the cap fall back", () => {
  type Control = ApprovedLookDiscovery["controls"][number];
  const rect = { x: 0, y: 0, width: 96, height: 100 };
  const tileAt = (index: number, extra: Partial<Control> = {}): Control => ({
    target: `Tile ${index}`,
    match: "name",
    selector: `body > div > a:nth-of-type(${index})`,
    name: `Tile ${index}`,
    rect,
    fingerprint: tile(),
    groupSelector: "a.tile",
    attributes: {},
    groupMatches: 12,
    ...extra,
  });
  const discovery = (controls: Control[]): ApprovedLookDiscovery => ({
    controls,
    truncated: false,
  });
  const at = (controls: Control[], viewport = "desktop") => ({
    viewport,
    colorScheme: "light" as const,
    discovery: discovery(controls),
  });
  const grid = Array.from({ length: 12 }, (_, i) => tileAt(i + 1));

  const clean = groupApprovableControls([at(grid)]);
  expect(clean.controls).toHaveLength(1);
  expect(clean.controls[0]).toMatchObject({
    target: "Tile 1",
    looks: [{ group: { selector: "a.tile", attributes: {}, copies: 12 } }],
  });
  expect(clean.groups).toEqual([
    {
      viewport: "desktop",
      colorScheme: "light",
      target: "Tile 1",
      selector: "a.tile",
      members: grid.map((control) => control.selector),
    },
  ]);

  // Groups are per tuple: Tile 1 is restyled on mobile, so there every tile
  // stands alone and the desktop group does not apply.
  const responsive = groupApprovableControls([
    at(grid),
    at(
      grid.map((control, i) =>
        i === 0 ? { ...control, fingerprint: tile({ fill: "blue" }) } : control,
      ),
      "mobile",
    ),
  ]);
  expect(
    responsive.controls.map((control) => [
      control.target,
      control.looks.map((look) => [look.viewport, look.group?.copies]),
    ]),
  ).toEqual([
    [
      "Tile 1",
      [
        ["desktop", 12],
        ["mobile", undefined],
      ],
    ],
    ...grid
      .slice(1)
      .map((control) => [control.target, [["mobile", undefined]]]),
  ]);

  // A group needs three members and a signature.
  const sized = (count: number, groupSelector = "a.tile") =>
    groupApprovableControls([
      at(
        grid.slice(0, count).map((control) => ({
          ...control,
          groupSelector,
          groupMatches: count,
        })),
      ),
    ]).controls.map((control) => control.looks[0]?.group?.copies);
  expect(sized(2)).toEqual([undefined, undefined]);
  expect(sized(3)).toEqual([3]);
  expect(sized(3, "")).toEqual([undefined, undefined, undefined]);

  // A selected tile stands apart from the rest of the grid.
  const selected = groupApprovableControls([
    at([
      ...grid.slice(0, 11).map((control) => ({ ...control, groupMatches: 11 })),
      tileAt(12, { attributes: { "aria-selected": "true" }, groupMatches: 1 }),
    ]),
  ]);
  expect(
    selected.controls.map((control) => [
      control.target,
      control.looks[0]?.group?.copies,
    ]),
  ).toEqual([
    ["Tile 1", 11],
    ["Tile 12", undefined],
  ]);

  // Mixed styles, or more page matches than members: every tile on its own.
  const mixed = grid.map((control, i) =>
    i === 6 ? { ...control, fingerprint: tile({ fill: "red" }) } : control,
  );
  expect(groupApprovableControls([at(mixed)]).controls).toHaveLength(12);
  expect(
    groupApprovableControls([
      at(grid.map((control) => ({ ...control, groupMatches: 13 }))),
    ]).controls.every((control) => control.looks[0]?.group === undefined),
  ).toBe(true);

  // A control absent at one tuple is approved with looks only where found.
  const button = tileAt(0, {
    target: "Save",
    selector: "#save",
    name: "Save",
    groupSelector: "button.save",
    groupMatches: 1,
  });
  const union = groupApprovableControls([
    at([button, ...grid]),
    at(grid, "mobile"),
  ]);
  expect(
    union.controls.map((control) => [
      control.target,
      control.looks.map((look) => look.viewport),
    ]),
  ).toEqual([
    ["Save", ["desktop"]],
    ["Tile 1", ["desktop", "mobile"]],
  ]);

  // Untargetable controls are skipped with their reason; the cap skips the rest.
  const many = Array.from({ length: 205 }, (_, i) =>
    tileAt(i + 1, { groupSelector: `#c${i}`, groupMatches: 1 }),
  );
  const capped = groupApprovableControls([
    at([
      ...many,
      {
        selector: "body > div > div",
        name: "",
        rect,
        groupSelector: "body > div > div",
        attributes: {},
        groupMatches: 1,
        skipped: "no unique selector or accessible name under 400 characters",
      },
    ]),
  ]);
  expect(capped.controls).toHaveLength(200);
  expect(capped.skipped.map((entry) => entry.reason)).toEqual([
    "no unique selector or accessible name under 400 characters",
    ...Array(5).fill("over the 200-control cap"),
  ]);
  expect(capped.skipped.map((entry) => entry.target)).toEqual([
    undefined,
    ...many.slice(200).map((control) => control.target),
  ]);
});

test("store: a batch commit that fails on its last crop changes nothing; removing a state keeps the others", async () => {
  directory = await mkdtemp(join(tmpdir(), "idiom-approved-"));
  const root = directory;
  const store = approvedDirectory(root);
  const make = (state: string, target: string): ApprovedControl => ({
    ...control(),
    id: `${state}--${target.toLowerCase()}-abc123`,
    state,
    target,
    looks: [
      {
        viewport: "desktop",
        colorScheme: "dark",
        fingerprint: tile(),
        crop: approvedCropPath(
          "studio",
          `${state}--${target.toLowerCase()}-abc123`,
          "desktop",
          "dark",
        ),
      },
    ],
  });
  const stage = async (name: string, controls: ApprovedControl[]) => {
    const staged = join(store, `.staging-${name}`);
    await mkdir(join(staged, "studio"), { recursive: true });
    for (const entry of controls)
      for (const look of entry.looks)
        await writeFile(join(staged, look.crop), name);
    return staged;
  };
  const first = [make("editor", "Save"), make("settings", "Theme")];
  expect(
    await commitApprovals(root, "studio", first, await stage("a", first)),
  ).toMatchObject({ replaced: 0 });
  await rm(join(store, ".staging-a"), { recursive: true });

  const before = await snapshot(store);
  const batch = [
    make("editor", "Save"),
    make("editor", "Cancel"),
    make("editor", "Help"),
  ];
  const staged = await stage("b", batch);
  await expect(
    commitApprovals(root, "studio", batch, staged, {
      afterCrop: (index) => {
        if (index === 2) throw new Error("disk full");
      },
    }),
  ).rejects.toThrow("disk full");
  await rm(staged, { recursive: true });
  expect(await snapshot(store)).toEqual(before);

  // A new --all set removes only the earlier --all approvals in its state
  // that the caller names; single approvals stay, even when named or when
  // the set re-approves them.
  const all = (state: string, target: string): ApprovedControl => ({
    ...make(state, target),
    source: "all",
  });
  const sets = [
    all("editor", "Bold"),
    all("editor", "Italic"),
    all("editor", "Underline"),
    make("editor", "Cut"),
  ];
  await commitApprovals(root, "studio", sets, await stage("c", sets));
  const otherState = [all("settings", "Font")];
  await commitApprovals(
    root,
    "studio",
    otherState,
    await stage("d", otherState),
  );
  const again = [all("editor", "Save"), all("editor", "Bold")];
  // Failing on its last crop, it removes nothing either.
  const kept = await snapshot(store);
  const failing = await stage("f", again);
  await expect(
    commitApprovals(
      root,
      "studio",
      again,
      failing,
      {
        afterCrop: (index) => {
          if (index === 1) throw new Error("disk full");
        },
      },
      { removeAll: { state: "editor", targets: ["Italic"] } },
    ),
  ).rejects.toThrow("disk full");
  await rm(failing, { recursive: true });
  expect(await snapshot(store)).toEqual(kept);
  const replacing = await commitApprovals(
    root,
    "studio",
    again,
    await stage("e", again),
    {},
    { removeAll: { state: "editor", targets: ["Italic", "Cut", "Font"] } },
  );
  expect(replacing.removed.map((entry) => entry.target)).toEqual(["Italic"]);
  await expect(
    readFile(join(store, sets[1]?.looks[0]?.crop ?? "")),
  ).rejects.toThrow();
  expect(
    await readFile(join(store, sets[2]?.looks[0]?.crop ?? ""), "utf8"),
  ).toBe("c");
  expect(
    (await listApprovals(root)).map(({ control: entry }) => [
      entry.state,
      entry.target,
      entry.source,
    ]),
  ).toEqual([
    ["editor", "Bold", "all"],
    ["editor", "Cut", undefined],
    ["editor", "Save", undefined],
    ["editor", "Underline", "all"],
    ["settings", "Font", "all"],
    ["settings", "Theme", undefined],
  ]);
  for (const name of ["c", "d", "e"])
    await rm(join(store, `.staging-${name}`), { recursive: true });

  expect(await removeStateApprovals(root, "studio", "editor")).toMatchObject({
    removed: 4,
  });
  expect(
    (await listApprovals(root)).map((entry) => entry.control.state),
  ).toEqual(["settings", "settings"]);
  await expect(
    readFile(join(store, first[0]?.looks[0]?.crop ?? "")),
  ).rejects.toThrow();
  expect(await removeStateApprovals(root, "studio", "editor")).toMatchObject({
    removed: 0,
  });
});

test("classifyPreviousAll: removed only when found nowhere; skipped, ambiguous, unmeasured and uncovered kept; covered grouped or retargeted", () => {
  const desktop = { viewport: "desktop", colorScheme: "light" as const };
  const mobile = { viewport: "mobile", colorScheme: "light" as const };
  const found = (
    target: string,
    selector: string,
  ): ApprovedLookObservation => ({
    target,
    status: "found",
    match: "name",
    selector,
    name: target,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    fingerprint: tile(),
  });
  const not = (
    target: string,
    status: "missing" | "ambiguous",
    reason = "no element matches",
  ): ApprovedLookObservation => ({ target, status, reason });
  const previous = (target: string): ApprovedControl => ({
    ...control(),
    target,
    source: "all",
  });
  const run = (
    target: string,
    looks: {
      desktop?: ApprovedLookObservation | undefined;
      mobile?: ApprovedLookObservation | undefined | null;
    },
    extra: Partial<Parameters<typeof classifyPreviousAll>[0]> = {},
    truncated = false,
  ) =>
    classifyPreviousAll({
      previous: [previous(target)],
      tuples: [
        {
          ...desktop,
          approvedLooks: looks.desktop ? [looks.desktop] : [],
          truncated,
        },
        {
          ...mobile,
          // null: the tuple recorded no approved-look observations at all.
          approvedLooks:
            looks.mobile === null
              ? undefined
              : looks.mobile
                ? [looks.mobile]
                : [],
          truncated: false,
        },
      ],
      committed: [
        {
          target: "Bold",
          looks: [
            {
              ...desktop,
              selector: "#bold",
              group: { selector: "button.tool" },
            },
            { ...mobile, selector: "#bold" },
          ],
        },
        { target: "#save", looks: [{ ...desktop, selector: "#save" }] },
      ],
      groups: [
        {
          ...desktop,
          target: "Bold",
          selector: "button.tool",
          members: ["#bold", "#italic"],
        },
        {
          ...mobile,
          target: "Bold",
          selector: "button.tool",
          members: ["#bold", "#italic"],
        },
      ],
      skipped: [],
      ...extra,
    })[0]?.outcome;

  const gone = { desktop: not("X", "missing"), mobile: not("X", "missing") };
  expect(run("X", gone)).toEqual({ kind: "removed" });
  // A skip by target wins, even when found.
  expect(
    run(
      "X",
      { desktop: found("X", "#x") },
      {
        skipped: [
          {
            selector: "#x",
            name: "X",
            reason: "could not crop at desktop/light",
            target: "X",
          },
        ],
      },
    ),
  ).toEqual({ kind: "kept", reason: "could not crop at desktop/light" });
  expect(
    run("X", gone, {
      skipped: [
        {
          selector: "#x",
          name: "X",
          reason: "over the 200-control cap",
          target: "X",
        },
      ],
    }),
  ).toEqual({ kind: "kept", reason: "over the 200-control cap" });
  expect(
    run("X", {
      desktop: not("X", "ambiguous", "2 elements match"),
      mobile: not("X", "missing"),
    }),
  ).toEqual({ kind: "kept", reason: "ambiguous target: 2 elements match" });
  expect(run("X", { desktop: not("X", "missing"), mobile: null })).toEqual({
    kind: "kept",
    reason: "not measured (cap 200)",
  });
  expect(run("X", { desktop: not("X", "missing") })).toEqual({
    kind: "kept",
    reason: "not measured (cap 200)",
  });

  // Covered at every found tuple: by a committed group, else by a control.
  expect(
    run("Italic", {
      desktop: found("Italic", "#italic"),
      mobile: not("Italic", "missing"),
    }),
  ).toEqual({
    kind: "grouped",
    group: { selector: "button.tool", target: "Bold" },
  });
  // At mobile the representative is committed without a group look.
  expect(
    run("Italic", {
      desktop: found("Italic", "#italic"),
      mobile: found("Italic", "#italic"),
    }),
  ).toEqual({
    kind: "kept",
    reason: "still on the page, not offered by --all",
  });
  expect(
    run("Save", {
      desktop: found("Save", "#save"),
      mobile: not("Save", "missing"),
    }),
  ).toEqual({ kind: "retargeted", approvedAs: "#save" });
  // Found at two tuples, covered at one only.
  expect(
    run("Save", {
      desktop: found("Save", "#save"),
      mobile: found("Save", "#save"),
    }),
  ).toEqual({
    kind: "kept",
    reason: "still on the page, not offered by --all",
  });

  // Uncovered: discovery's own skip by selector, then the discovery cap.
  expect(
    run(
      "X",
      { desktop: found("X", "#x") },
      {
        skipped: [
          { selector: "#x", name: "X", reason: "outside the captured page" },
        ],
      },
    ),
  ).toEqual({ kind: "kept", reason: "outside the captured page" });
  expect(run("X", { desktop: found("X", "#x") }, {}, true)).toEqual({
    kind: "kept",
    reason: "past the 600 controls one pass discovers",
  });
});

test("approve --all past the cap: approvals beyond it are kept with their crops", async () => {
  directory = await mkdtemp(join(tmpdir(), "idiom-approved-"));
  const root = directory;
  const store = approvedDirectory(root);
  const rect = { x: 0, y: 0, width: 96, height: 100 };
  const controls = Array.from({ length: 202 }, (_, i) => ({
    target: `Control ${i}`,
    match: "name" as const,
    selector: `#c${i}`,
    name: `Control ${i}`,
    rect,
    fingerprint: tile(),
    groupSelector: "",
    attributes: {},
    groupMatches: 1,
  }));
  const tuple = { viewport: "desktop", colorScheme: "dark" as const };
  const grouped = groupApprovableControls([
    { ...tuple, discovery: { controls, truncated: false } },
  ]);
  const approval = (target: string): ApprovedControl => {
    const id = `editor--${target.replace(" ", "-").toLowerCase()}-abc123`;
    return {
      ...control(),
      id,
      state: "editor",
      target,
      source: "all",
      looks: [
        {
          ...tuple,
          fingerprint: tile(),
          crop: approvedCropPath("studio", id, "desktop", "dark"),
        },
      ],
    };
  };
  const stage = async (name: string, entries: ApprovedControl[]) => {
    const staged = join(store, `.staging-${name}`);
    await mkdir(join(staged, "studio"), { recursive: true });
    for (const entry of entries)
      for (const look of entry.looks)
        await writeFile(join(staged, look.crop), name);
    return staged;
  };
  const pastCap = ["Control 200", "Control 201"].map(approval);
  await commitApprovals(root, "studio", pastCap, await stage("a", pastCap));

  const outcomes = classifyPreviousAll({
    previous: pastCap,
    tuples: [
      {
        ...tuple,
        approvedLooks: pastCap.map((entry, i) => ({
          target: entry.target,
          status: "found" as const,
          match: "name" as const,
          selector: `#c${200 + i}`,
          name: entry.target,
          rect,
          fingerprint: tile(),
        })),
        truncated: grouped.truncated,
      },
    ],
    committed: grouped.controls,
    groups: grouped.groups,
    skipped: grouped.skipped,
  });
  expect(outcomes.map(({ outcome }) => outcome)).toEqual([
    { kind: "kept", reason: "over the 200-control cap" },
    { kind: "kept", reason: "over the 200-control cap" },
  ]);
  const batch = grouped.controls
    .slice(0, 1)
    .map((entry) => approval(entry.target));
  const stored = await commitApprovals(
    root,
    "studio",
    batch,
    await stage("b", batch),
    {},
    {
      removeAll: {
        state: "editor",
        targets: outcomes
          .filter(({ outcome }) => outcome.kind !== "kept")
          .map(({ control: entry }) => entry.target),
      },
    },
  );
  expect(stored.removed).toEqual([]);
  for (const entry of pastCap)
    expect(
      await readFile(join(store, entry.looks[0]?.crop ?? ""), "utf8"),
    ).toBe("a");
  expect(
    (await listApprovals(root)).map(({ control: entry }) => entry.target),
  ).toEqual(["Control 0", "Control 200", "Control 201"]);
});
