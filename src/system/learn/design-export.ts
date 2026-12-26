import { existsSync, statSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import postcss, { type ChildNode } from "postcss";
import { launchDefaultChromium } from "../../capture/launch.js";
import {
  type DesignSource,
  isFigmaHost,
  navigateDesign,
  resolveDesignSource,
} from "../../design/source.js";
import type { BrowserLaunch } from "../../learn/target.js";
import { imageDesignExtension } from "../../schemas/design.js";
import { cssKind } from "./css.js";
import type {
  DesignSourceRecord,
  ExtractedToken,
  Extraction,
  TokenKind,
} from "./types.js";

/** Fewer custom properties than this and scales are inferred from computed styles. */
const MIN_CUSTOM_PROPERTIES = 5;
/** A computed value must repeat on this many visible elements to be proposed. */
const MIN_INFERRED_USES = 3;

export type DesignPageUsage = {
  spacing: Record<string, number>;
  radius: Record<string, number>;
  fontSize: Record<string, number>;
};
export type DesignPage = {
  css: string;
  blocked: string[];
  usage: DesignPageUsage;
};

/**
 * The `--learn` argument as a design export location (a Claude Design or
 * artifact share URL, or a local HTML file or directory), or undefined when
 * it is something else. Figma URLs and images carry no tokens here.
 */
export function designLearnLocation(
  arg: string,
  cwd: string,
): string | undefined {
  if (/^https?:\/\//i.test(arg)) return isFigmaHost(arg) ? undefined : arg;
  if (imageDesignExtension(arg) !== undefined) return undefined;
  const path = resolve(cwd, arg);
  if (!existsSync(path)) return undefined;
  if (statSync(path).isDirectory()) return arg;
  return /\.html?$/i.test(path) ? arg : undefined;
}

/** A project-relative-looking identity for tokens learned from this source. */
export function designExportLabel(
  projectDirectory: string,
  requested: string,
  entry: string | undefined,
): string {
  if (/^https?:/i.test(requested) || !entry) {
    try {
      return new URL(requested).href;
    } catch {
      return requested;
    }
  }
  const path = relative(projectDirectory, entry);
  if (
    path &&
    path !== ".." &&
    !path.startsWith(`..${sep}`) &&
    !isAbsolute(path)
  )
    return path.split(sep).join("/");
  return `${basename(dirname(entry))}/${basename(entry)}`;
}

const scheme = /^\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)$/i;
const rootSelector = /^(?::root|html)$/i;
const themeSelector =
  /^(?::root|html)?\[data-theme\s*=\s*(?:"([^"]+)"|'([^']+)'|([-\w]+))\s*\]$/i;

/** Custom properties on `:root`, `[data-theme]` and colour-scheme blocks. */
export function customPropertyTokens(
  css: string,
  label: string,
): { tokens: ExtractedToken[]; diagnostics: string[] } {
  const found = new Map<string, ExtractedToken>();
  const skipped = new Set<string>();
  const walk = (nodes: ChildNode[], mediaTheme: string | undefined) => {
    for (const node of nodes) {
      if (node.type === "atrule") {
        const name = node.name.toLowerCase();
        if (name === "layer") walk(node.nodes ?? [], mediaTheme);
        else if (name === "media" && scheme.test(node.params.trim())) {
          const which = scheme.exec(node.params.trim())?.[1]?.toLowerCase();
          walk(node.nodes ?? [], which === "dark" ? "dark" : mediaTheme);
        } else if (
          node.nodes?.some(
            (child) =>
              child.type === "rule" &&
              child.nodes.some(
                (d) => d.type === "decl" && d.prop.startsWith("--"),
              ),
          )
        )
          skipped.add(`@${name} ${node.params}`.trim());
        continue;
      }
      if (node.type !== "rule") continue;
      for (const selector of node.selectors.map((s) => s.trim())) {
        const match = themeSelector.exec(selector);
        const base = rootSelector.test(selector);
        if (!match && !base) continue;
        const theme = match
          ? (match[1] ?? match[2] ?? match[3])
          : (mediaTheme ?? undefined);
        const context =
          mediaTheme && !match
            ? "@media (prefers-color-scheme: dark)"
            : match
              ? `[data-theme=${theme}]`
              : selector;
        for (const decl of node.nodes) {
          if (decl.type !== "decl" || !decl.prop.startsWith("--")) continue;
          const value = decl.value.trim();
          if (!value) continue;
          const key = JSON.stringify([decl.prop, theme ?? null]);
          found.delete(key);
          found.set(key, {
            name: decl.prop,
            value,
            resolved: value,
            kind: cssKind(decl.prop, value),
            source: { path: label, key: decl.prop },
            ...(theme === undefined ? {} : { theme }),
            context,
          });
        }
      }
    }
  };
  walk(postcss.parse(css).nodes, undefined);
  return {
    tokens: [...found.values()],
    diagnostics: [...skipped].map(
      (block) =>
        `Custom properties inside ${block} were skipped (only :root, [data-theme] and prefers-color-scheme blocks are learned).`,
    ),
  };
}

const px = (value: string) => Number(value.replace(/px$/, ""));
const sortedUses = (counts: Record<string, number>) =>
  Object.entries(counts)
    .filter(([value, uses]) => uses >= MIN_INFERRED_USES && px(value) > 0)
    .sort(([a], [b]) => px(a) - px(b));

/** Repeated computed spacing and radii as inferred scale candidates. */
export function inferredScaleTokens(
  usage: DesignPageUsage,
  label: string,
): { tokens: ExtractedToken[]; fontSizes: string[] } {
  const tokens: ExtractedToken[] = [];
  for (const kind of ["spacing", "radius"] as const satisfies TokenKind[])
    for (const [value, uses] of sortedUses(usage[kind]))
      tokens.push({
        name: `inferred ${kind} ${value}`,
        value,
        kind,
        inferred: true,
        source: { path: label, key: `inferred:${kind}:${value}` },
        notes: [`inferred from ${uses} elements`],
      });
  return {
    tokens,
    fontSizes: sortedUses(usage.fontSize).map(
      ([value, uses]) =>
        `font size ${value}: inferred from ${uses} elements (no type-size scale; shown for reference)`,
    ),
  };
}

/** Runs in the page: every readable stylesheet's text and computed-style usage. */
export function collectDesignPage(): DesignPage {
  const blocked: string[] = [];
  const css: string[] = [];
  for (const sheet of [...document.styleSheets]) {
    try {
      css.push([...sheet.cssRules].map((rule) => rule.cssText).join("\n"));
    } catch {
      blocked.push(sheet.href ?? "inline stylesheet");
    }
  }
  const usage = { spacing: {}, radius: {}, fontSize: {} } as Record<
    "spacing" | "radius" | "fontSize",
    Record<string, number>
  >;
  const count = (category: keyof typeof usage, values: string[]) => {
    const seen = new Set<string>();
    for (const raw of values) {
      const n = Number.parseFloat(raw);
      if (!Number.isFinite(n) || n <= 0) continue;
      seen.add(`${Math.round(n * 100) / 100}px`);
    }
    for (const value of seen)
      usage[category][value] = (usage[category][value] ?? 0) + 1;
  };
  for (const element of document.querySelectorAll("body, body *")) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      style.display === "none" ||
      style.visibility === "hidden"
    )
      continue;
    count(
      "spacing",
      ["padding", "margin"]
        .flatMap((box) =>
          ["top", "right", "bottom", "left"].map((side) =>
            style.getPropertyValue(`${box}-${side}`),
          ),
        )
        .concat(style.rowGap, style.columnGap),
    );
    count("radius", [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomRightRadius,
      style.borderBottomLeftRadius,
    ]);
    // Font size is inherited; count only elements that set text themselves.
    if (
      [...element.childNodes].some(
        (node) => node.nodeType === 3 && node.textContent?.trim(),
      )
    )
      count("fontSize", [style.fontSize]);
  }
  return { css: css.join("\n"), blocked, usage };
}

const fontSizeName = /font-?size|(?:^|-)text-(?:xs|sm|base|md|lg|\d*xl)$/i;
const fontFamilyName =
  /font-?family|^--font(?:-(?:sans|serif|mono|body|heading|display|ui))?$/i;
function describe(token: ExtractedToken): string {
  const label = fontSizeName.test(token.name)
    ? "font size; "
    : fontFamilyName.test(token.name)
      ? "font family; "
      : "";
  return `${token.name}${token.theme ? ` (${token.theme})` : ""}: ${token.value} — ${label}custom property ${token.name} on ${token.context}`;
}

/** Load a Claude Design export or share exactly as design comparison does, then extract tokens. */
export async function extractDesignExport(
  projectDirectory: string,
  location: string,
  options: {
    launch?: BrowserLaunch | undefined;
    cwd?: string | undefined;
  } = {},
): Promise<
  Extraction & {
    summary: string[];
    record: Extract<DesignSourceRecord, { kind: "claude-design" }>;
  }
> {
  const source: DesignSource = await resolveDesignSource(
    location,
    options.cwd ?? projectDirectory,
    undefined,
    undefined,
    // Tokens are learned from the export as written.
    { attributes: [], tags: [] },
  );
  let collected: DesignPage;
  try {
    const browser = await (options.launch ?? (() => launchDefaultChromium()))();
    try {
      const page = await browser.newPage();
      await navigateDesign(page, source);
      collected = await page.evaluate(collectDesignPage);
    } finally {
      await browser.close();
    }
  } finally {
    await source.close();
  }
  const label = designExportLabel(
    projectDirectory,
    source.provenance.requested,
    source.provenance.entry,
  );
  const declared = customPropertyTokens(collected.css, label);
  const inferred =
    declared.tokens.length < MIN_CUSTOM_PROPERTIES
      ? inferredScaleTokens(collected.usage, label)
      : undefined;
  const diagnostics = [
    ...declared.diagnostics,
    ...collected.blocked.map(
      (href) => `Stylesheet ${href} could not be read (cross-origin).`,
    ),
  ];
  const summary = [
    `Claude Design export from ${label} (${source.provenance.kind}${source.provenance.kind === "file" ? "" : `, preview ${source.provenance.final}`})`,
    ...declared.tokens.map(describe),
    ...(inferred
      ? [
          `inferred: fewer than ${MIN_CUSTOM_PROPERTIES} custom properties, proposing scales from computed styles`,
          ...inferred.tokens.map(
            (t) => `${t.name}: ${t.notes?.join("; ") ?? ""}`,
          ),
          ...inferred.fontSizes,
        ]
      : []),
    ...diagnostics,
  ];
  return {
    sources: [{ path: label, kind: "claude-design" }],
    tokens: [
      ...declared.tokens,
      ...(inferred?.tokens ?? []).map((t) => ({ ...t, notes: undefined })),
    ],
    diagnostics,
    summary,
    record: { kind: "claude-design", source: label },
  };
}
