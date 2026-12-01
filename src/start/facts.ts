import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import loadConfig from "tailwindcss-v3/loadConfig.js";
import { parseProductComparables } from "../brief/comparables.js";
import { discoverRouteEntries } from "../coverage/routes.js";
import { readIntentDecisions } from "../decisions/log.js";
import { proposeSurfaceKind } from "../flows/surface-kind.js";
import type { IntentDecision } from "../schemas/decision.js";
import type { SurfaceKind } from "../schemas/surface-kind.js";
import { collectSetupFacts } from "../setup/facts.js";
import { extractSources } from "../system/learn/extract.js";
import type { ExtractedToken, Source } from "../system/learn/types.js";
import { readTemplate } from "../templates.js";
import {
  type LearnedFact,
  type QuestionId,
  questionCatalog,
} from "./questions.js";
import { type DocumentState, documentState } from "./render.js";

export type StartDocument = {
  path: string;
  state: DocumentState;
  content?: string;
};
export type StartLearned = {
  facts: LearnedFact[];
  docs: Record<"product" | "design", StartDocument>;
  answeredBy: Partial<Record<QuestionId, LearnedFact>>;
  recorded: Map<QuestionId, IntentDecision>;
  signals: {
    name: string;
    description: string;
    readmeExcerpt: string;
    readmeSource: string;
    tokens: ExtractedToken[];
    tokenSources: string[];
    surfaceKind?: SurfaceKind;
    routeSource: string;
    brand: string;
  };
};
const clip = (text: string, n = 300) =>
  text.length > n ? `${text.slice(0, n - 1)}…` : text;
const entries = async (path: string) =>
  (await readdir(path, { withFileTypes: true }).catch(() => [])).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
async function read(root: string, path: string): Promise<string | undefined> {
  const file = join(root, path);
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile() || info.size > 512 * 1024) return undefined;
  return readFile(file, "utf8").catch(() => undefined);
}
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
async function json(root: string, path: string) {
  try {
    return object(JSON.parse((await read(root, path)) ?? "{}"));
  } catch {
    return {};
  }
}
/** A sorted, depth-limited scan that never follows directory symlinks. */
async function files(
  root: string,
  directory: string,
  limit: number,
  accept: RegExp,
  depth = 0,
): Promise<string[]> {
  if (depth > 8) return [];
  const found: string[] = [];
  for (const entry of await entries(join(root, directory))) {
    if (found.length >= limit) break;
    const path = `${directory}/${entry.name}`;
    if (entry.isFile() && accept.test(entry.name)) found.push(path);
    else if (
      entry.isDirectory() &&
      !entry.name.startsWith(".") &&
      entry.name !== "node_modules"
    )
      found.push(
        ...(await files(root, path, limit - found.length, accept, depth + 1)),
      );
  }
  return found;
}

export async function learnStartFacts(
  projectDirectory: string,
): Promise<StartLearned> {
  const facts: LearnedFact[] = [];
  const answeredBy: StartLearned["answeredBy"] = {};
  const add = (
    id: string,
    label: string,
    value: string,
    source: string,
  ): LearnedFact => {
    const fact = { id, label, value, source };
    facts.push(fact);
    return fact;
  };
  const document = async (
    path: "PRODUCT.md" | "DESIGN.md",
  ): Promise<StartDocument> => {
    const content = await readFile(join(projectDirectory, path), "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    return {
      path,
      state: documentState(content, await readTemplate(path)),
      ...(content === undefined ? {} : { content }),
    };
  };
  const docs = {
    product: await document("PRODUCT.md"),
    design: await document("DESIGN.md"),
  };
  const manifest = await json(projectDirectory, "package.json");
  const name =
    typeof manifest.name === "string" ? manifest.name : "This product";
  const description =
    typeof manifest.description === "string" ? clip(manifest.description) : "";
  try {
    const setup = await collectSetupFacts(projectDirectory);
    if (setup.frameworks.length)
      add(
        "framework",
        "Framework",
        setup.frameworks.join(", "),
        "package.json",
      );
    if (setup.packageManager)
      add(
        "package-manager",
        "Package manager",
        setup.packageManager,
        "lockfile",
      );
  } catch {
    add(
      "setup-unreadable",
      "Setup",
      "Some setup facts could not be read",
      "package.json",
    );
  }
  const dependencies = Object.keys({
    ...object(manifest.dependencies),
    ...object(manifest.devDependencies),
  }).sort();
  const styling = dependencies.filter((p) =>
    /^(tailwindcss|sass|styled-components|@emotion\/react)$/.test(p),
  );
  if (styling.length)
    add("styling", "Styling", styling.join(", "), "package.json");
  const libraries = dependencies.filter((p) =>
    /^(?:@radix-ui\/|@mui\/material$|@chakra-ui\/react$|antd$|@headlessui\/)/.test(
      p,
    ),
  );
  if ((await read(projectDirectory, "components.json")) !== undefined)
    libraries.push("shadcn (components.json)");
  if (libraries.length)
    add(
      "component-library",
      "Component library",
      libraries.join(", "),
      "package.json, components.json",
    );

  let tokens: ExtractedToken[] = [];
  let sources: Source[] = [];
  try {
    const extraction = await extractSources(projectDirectory);
    // DESIGN.md is the document start writes (and reads as a document), so
    // its tokens are not repository facts: reading them back would feed
    // start's own output into its next run.
    const designMd = new Set(
      extraction.sources
        .filter((s) => s.kind === "design-md")
        .map((s) => s.path),
    );
    tokens = extraction.tokens.filter(
      (t) => !t.default && !designMd.has(t.source.path),
    );
    sources = extraction.sources.filter((s) => !designMd.has(s.path));
    // The shared extractor covers measurable tokens. Include authored font
    // families for the interview too, without changing its measurement schema.
    for (const source of sources.filter((s) => s.kind === "tailwind")) {
      const config = object(loadConfig(join(projectDirectory, source.path)));
      const theme = object(config.theme);
      const families = {
        ...object(theme.fontFamily),
        ...object(object(theme.extend).fontFamily),
      };
      for (const [key, raw] of Object.entries(families)) {
        // Tailwind also accepts [families, { fontFeatureSettings, ... }].
        // Keep the settings as separate tokens, never as font-family text.
        const tuple =
          Array.isArray(raw) &&
          raw.length === 2 &&
          raw[1] !== null &&
          typeof raw[1] === "object" &&
          !Array.isArray(raw[1]);
        const family = tuple ? raw[0] : raw;
        const settings = tuple ? object(raw[1]) : {};
        const value =
          Array.isArray(family) &&
          family.every((name) => typeof name === "string")
            ? family.join(", ")
            : typeof family === "string"
              ? family
              : undefined;
        if (value)
          tokens.push({
            name: `fontFamily.${key}`,
            value,
            kind: "other",
            source: { path: source.path, key: `theme.fontFamily.${key}` },
          });
        for (const setting of [
          "fontFeatureSettings",
          "fontVariationSettings",
        ]) {
          if (typeof settings[setting] === "string")
            tokens.push({
              name: `${setting}.${key}`,
              value: settings[setting],
              kind: "other",
              source: {
                path: source.path,
                key: `theme.fontFamily.${key}[1].${setting}`,
              },
            });
        }
      }
    }
    tokens.sort(
      (a, b) =>
        a.source.path.localeCompare(b.source.path) ||
        a.kind.localeCompare(b.kind) ||
        a.name.localeCompare(b.name) ||
        (a.theme ?? "").localeCompare(b.theme ?? ""),
    );
    for (const source of sources) {
      const authored = tokens.filter((t) => t.source.path === source.path);
      const kinds = [...new Set(authored.map((t) => t.kind))].sort();
      add(
        `tokens:${source.path}`,
        "Design tokens",
        `${authored.length} tokens (${kinds.map((kind) => `${authored.filter((t) => t.kind === kind).length} ${kind}`).join(", ") || "none authored"})`,
        source.path,
      );
    }
    for (const diagnostic of extraction.diagnostics
      .filter((d) => ![...designMd].some((path) => d.startsWith(`${path}:`)))
      .slice(0, 10))
      add(
        `token-warning:${facts.length}`,
        "Token limitation",
        clip(diagnostic),
        "token sources",
      );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    add(
      "tokens-unreadable",
      "Design tokens",
      `Token sources found but unreadable: ${clip(message.replaceAll(projectDirectory, "."))}`,
      "token sources",
    );
  }
  const tokenSources = [...new Set(tokens.map((t) => t.source.path))];
  for (const directory of [
    "src/components",
    "components",
    "app/components",
    "src/ui",
    "src/lib/components",
  ]) {
    if (
      !(
        await stat(join(projectDirectory, directory)).catch(() => undefined)
      )?.isDirectory()
    )
      continue;
    const components = await files(
      projectDirectory,
      directory,
      500,
      /\.(?:tsx|jsx|vue|svelte)$/,
    );
    add(
      "components",
      "Components",
      `${components.length}${components.length === 500 ? "+" : ""} components: ${
        components
          .slice(0, 12)
          .map((p) => p.slice(directory.length + 1))
          .join(", ") || "none yet"
      }`,
      directory,
    );
    break;
  }
  add("product-name", "Product name", name, "package.json");
  if (description)
    add("description", "Product description", description, "package.json");
  const readmes = (await entries(projectDirectory))
    .filter((e) => e.isFile() && /^readme(?:\.[\w-]+)?$/i.test(e.name))
    .map((e) => e.name);
  let readmeExcerpt = "";
  let readmeSource = "README.md";
  for (const path of readmes) {
    const text = (await read(projectDirectory, path)) ?? "";
    const heading = /^#\s+(.+)$/m.exec(text)?.[1];
    const paragraph = text
      .split(/\r?\n\s*\r?\n/)
      .find((p) => p.trim() && !/^\s*(?:#|<!--|```|\[!)/.test(p));
    if (heading) add(`heading:${path}`, "README heading", clip(heading), path);
    if (paragraph && !readmeExcerpt) {
      readmeExcerpt = clip(paragraph.replace(/\s+/g, " ").trim());
      readmeSource = path;
      add("readme-copy", "README copy", readmeExcerpt, path);
    }
  }
  for (const path of ["index.html", "public/index.html"]) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(
      (await read(projectDirectory, path)) ?? "",
    )?.[1];
    if (title) add(`title:${path}`, "Page title", clip(title.trim()), path);
  }
  let surfaceKind: SurfaceKind | undefined;
  let routeSource = "routes";
  try {
    const routes = [
      ...new Map(
        (await discoverRouteEntries(projectDirectory)).map((r) => [r.route, r]),
      ).values(),
    ]
      .sort((a, b) => a.route.localeCompare(b.route))
      .slice(0, 30);
    if (routes.length) {
      routeSource = [...new Set(routes.map((r) => r.source))].join(", ");
      add(
        "routes",
        "Routes",
        routes.map((r) => r.route).join(", "),
        routeSource,
      );
      const counts = new Map<SurfaceKind, number>();
      for (const route of routes) {
        const { kind } = proposeSurfaceKind({ path: route.route });
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
      }
      surfaceKind = [...counts].sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
      )[0]?.[0];
    }
  } catch {
    add("routes-unreadable", "Routes", "Routes could not be read", "routes");
  }
  let darkSource = tokens.find((t) => /dark/i.test(t.theme ?? ""))?.source.path;
  for (const source of sources) {
    const text = (await read(projectDirectory, source.path)) ?? "";
    if (
      (source.kind === "tailwind" &&
        /\bdarkMode\s*:\s*(?:["'](?:class|media|selector)["']|\[)/.test(
          text,
        )) ||
      /prefers-color-scheme\s*:\s*dark/.test(text)
    )
      darkSource ??= source.path;
  }
  if (darkSource)
    answeredBy.themes = add("themes", "Themes", "Light and dark", darkSource);
  for (const path of [
    ...readmes,
    ...(await files(
      projectDirectory,
      "docs",
      50 - Math.min(readmes.length, 50),
      /\.md$/,
    )),
  ].slice(0, 50)) {
    const match =
      /\bWCAG\s+(2\.[012])\s+(?:(?:level|conformance(?:\s+level)?)\s+)?(AAA|AA|A)\b/i.exec(
        (await read(projectDirectory, path)) ?? "",
      );
    if (match) {
      answeredBy.accessibility = add(
        "accessibility",
        "Accessibility target",
        `WCAG ${match[1]} ${match[2]?.toUpperCase()}`,
        path,
      );
      break;
    }
  }
  if (docs.product.state === "edited") {
    const { references } = parseProductComparables(docs.product.content ?? "");
    if (references.length)
      answeredBy.references = add(
        "comparables",
        "Comparable products",
        references
          .map((r) => `${r.name}${r.url ? ` | ${r.url}` : ""} | ${r.note}`)
          .join("\n"),
        "PRODUCT.md",
      );
  }
  const recorded = new Map<QuestionId, IntentDecision>();
  for (const entry of await readIntentDecisions(projectDirectory)) {
    const id = questionCatalog.find((q) => q.id === entry.subject.question)?.id;
    if (id) recorded.set(id, entry);
  }
  for (const doc of Object.values(docs))
    add(`document:${doc.path}`, doc.path, doc.state, doc.path);
  const brand = tokens
    .filter((t) => t.kind === "color" || /font/i.test(t.name))
    .slice(0, 8)
    .map((t) => `Keep ${t.name}: ${t.value} (${t.source.path})`)
    .join("; ");
  return {
    facts,
    docs,
    answeredBy,
    recorded,
    signals: {
      name,
      description,
      readmeExcerpt,
      readmeSource,
      tokens,
      tokenSources,
      ...(surfaceKind ? { surfaceKind } : {}),
      routeSource,
      brand,
    },
  };
}
