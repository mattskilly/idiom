import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const observedStyles = {
  color: "rgb(20, 30, 40)",
  backgroundColor: "rgb(10, 120, 80)",
  borderTopColor: "rgb(0, 0, 0)",
  borderRightColor: "rgb(0, 0, 0)",
  borderBottomColor: "rgb(0, 0, 0)",
  borderLeftColor: "rgb(0, 0, 0)",
  borderTopWidth: "0px",
  borderRightWidth: "0px",
  borderBottomWidth: "0px",
  borderLeftWidth: "0px",
  outlineColor: "rgb(0, 0, 0)",
  outlineWidth: "0px",
  outlineStyle: "none",
  textOverflow: "clip",
  fill: "rgb(9, 9, 9)",
  stroke: "none",
  borderTopLeftRadius: "0px",
  borderTopRightRadius: "0px",
  borderBottomRightRadius: "0px",
  borderBottomLeftRadius: "0px",
  overflowX: "visible",
  overflowY: "visible",
  position: "static",
  display: "block",
  visibility: "visible",
  opacity: "1",
  fontFamily: "Inter, sans-serif",
  fontSize: "18px",
  fontWeight: "600",
  lineHeight: "24px",
  letterSpacing: "normal",
  textAlign: "start",
  textDecorationLine: "none",
  textTransform: "none",
  whiteSpace: "normal",
  wordBreak: "normal",
  paddingTop: "0px",
  paddingRight: "0px",
  paddingBottom: "0px",
  paddingLeft: "0px",
  marginTop: "0px",
  marginRight: "0px",
  marginBottom: "0px",
  marginLeft: "0px",
  gap: "normal",
  flexDirection: "row",
  justifyContent: "normal",
  alignItems: "normal",
  gridTemplateColumns: "none",
  boxShadow: "none",
  transform: "none",
  zIndex: "auto",
};

/** One complete stored tuple with a single visible `p.copy` element. */
export async function storedTuple(options: {
  project: string;
  runId: string;
  viewport: { name: string; width: number; height: number };
  startedAt: string;
  flow?: string | undefined;
  /** Computed-style overrides for the element. */
  styles?: Record<string, string> | undefined;
}): Promise<void> {
  const directory = join(
    options.project,
    ".idiom",
    "reports",
    options.runId,
    "ready",
    options.viewport.name,
  );
  await mkdir(directory, { recursive: true });
  const metadata = {
    source: { commit: "abc123", dirty: false },
    flow: { id: options.flow ?? "home", title: "Home" },
    state: { id: "ready", description: "Ready" },
    viewport: options.viewport,
    timestamps: { startedAt: options.startedAt, endedAt: options.startedAt },
    status: 200,
    expectations: { passed: true, mismatches: [] },
    failure: null,
  };
  const observations = {
    version: 2,
    viewport: {
      width: options.viewport.width,
      height: options.viewport.height,
    },
    document: {
      scrollWidth: options.viewport.width,
      scrollHeight: options.viewport.height,
      clientWidth: options.viewport.width,
      clientHeight: options.viewport.height,
    },
    elements: [
      {
        selector: "p.copy",
        tag: "p",
        text: "Visible copy",
        visible: true,
        interactive: false,
        enabled: true,
        rect: { x: 0, y: 0, width: 100, height: 24 },
        scrollWidth: 100,
        scrollHeight: 24,
        clientWidth: 100,
        clientHeight: 24,
        outOfFlow: false,
        inlineTextTarget: true,
        ancestorSelectors: ["body"],
        authoredProperties: ["color", "background-color"],
        styles: { ...observedStyles, ...options.styles },
        hitTestWith: [],
        structuralPath: "body/p[1]",
        directText: "Visible copy",
        attributes: {},
        temporal: false,
        stableIslandPath: "body",
        relativeRect: { x: 0, y: 0, width: 100, height: 24 },
      },
    ],
    headings: [],
    tokens: { status: "not-configured" },
    maskMembership: [],
  };
  await Promise.all([
    writeFile(join(directory, "metadata.json"), JSON.stringify(metadata)),
    writeFile(join(directory, "screenshot.png"), "png"),
    writeFile(join(directory, "dom.html"), "<p>Visible copy</p>"),
    writeFile(join(directory, "console.jsonl"), ""),
    writeFile(join(directory, "axe.json"), '{"violations":[]}'),
    writeFile(
      join(directory, "observations.json"),
      JSON.stringify(observations),
    ),
  ]);
}
