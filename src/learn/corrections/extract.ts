import postcss from "postcss";
import type ts from "typescript";
import { classifyByPath } from "../../changed/non-ui.js";
import type { CorrectionCategory } from "./schema.js";

/**
 * Design values in committed UI source: CSS declarations and literal JSX
 * class tokens, text and accessible copy. Each value has a subject key that
 * survives reordering and reformatting, so a later commit's change to it is
 * one substitution. Nothing dynamic is read.
 */
export type ExtractedValue = {
  subject: string;
  category: CorrectionCategory;
  value: string;
};

export type Extraction =
  | { values: ExtractedValue[] }
  | { skipped: string; values?: undefined };

const cssExtension = /\.(?:css|scss|pcss)$/i;
const jsxExtension = /\.(?:jsx|tsx)$/i;
const excluded = [
  /(?:^|\/)(?:fixtures?|__fixtures__|__mocks__|stories|node_modules)\//,
  /(?:^|\/)(?:dist|build|out|coverage|\.next|\.output|\.svelte-kit)\//,
  /(?:^|\/)\.idiom\//,
  /\.stories\.[^/]+$/,
];

/** Whether a project-relative path is source correction learning reads. */
export function eligiblePath(path: string, nonUi: string[] = []): boolean {
  const normalized = path.replaceAll("\\", "/");
  if (!cssExtension.test(normalized) && !jsxExtension.test(normalized))
    return false;
  if (excluded.some((pattern) => pattern.test(normalized))) return false;
  return classifyByPath([{ path: normalized }], nonUi, [])[0]?.ui === true;
}

export async function extractValues(
  path: string,
  text: string,
): Promise<Extraction> {
  if (cssExtension.test(path)) return extractCss(path, text);
  if (jsxExtension.test(path)) return extractJsx(path, text);
  return { skipped: "unsupported file type" };
}

/** Drop every subject that keyed more than once: ambiguous, never guessed. */
function unique(values: ExtractedValue[]): ExtractedValue[] {
  const counts = new Map<string, number>();
  for (const value of values)
    counts.set(value.subject, (counts.get(value.subject) ?? 0) + 1);
  return values.filter((value) => counts.get(value.subject) === 1);
}

const spacingProperty =
  /^(?:margin|padding)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?$|^(?:gap|row-gap|column-gap)$/;
const colorProperty = /^(?:color|background-color|border-color|fill|stroke)$/;
const typeProperty =
  /^(?:font-family|font-size|font-weight|line-height|letter-spacing)$/;

function cssCategory(property: string): CorrectionCategory | undefined {
  const name = property.toLowerCase();
  if (spacingProperty.test(name)) return "spacing";
  if (colorProperty.test(name)) return "color";
  if (typeProperty.test(name)) return "type";
  return undefined;
}

function extractCss(path: string, text: string): Extraction {
  let root: postcss.Root;
  try {
    root = postcss.parse(text, { from: path });
  } catch {
    return { skipped: "cannot parse stylesheet" };
  }
  const values: ExtractedValue[] = [];
  const seen = new Map<string, number>();
  root.walkDecls((declaration) => {
    const category = cssCategory(declaration.prop);
    if (category === undefined) return;
    const context: string[] = [];
    for (
      let parent = declaration.parent;
      parent !== undefined && parent.type !== "root";
      parent = parent.parent
    ) {
      if (parent.type === "rule")
        context.unshift((parent as postcss.Rule).selector.replace(/\s+/g, " "));
      else if (parent.type === "atrule") {
        const rule = parent as postcss.AtRule;
        context.unshift(`@${rule.name} ${rule.params}`.trim());
      }
    }
    const key = [...context, declaration.prop.toLowerCase()].join(" > ");
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    values.push({
      subject: index === 0 ? key : `${key} #${index + 1}`,
      category,
      value: `${declaration.value.trim()}${declaration.important ? " !important" : ""}`,
    });
  });
  return { values: unique(values) };
}

const copyAttributes = new Set(["aria-label", "title", "placeholder", "alt"]);

/** The utility family a Tailwind-style class token belongs to. */
export function utilityFamily(
  token: string,
): { family: string; category: CorrectionCategory } | undefined {
  const variants = token.match(/^((?:[^:[\]]+|\[[^\]]*\])*:)?(.*)$/);
  const utility = (variants?.[2] ?? token).replace(/^!/, "").replace(/^-/, "");
  const prefix = variants?.[1] ?? "";
  const named = (family: string, category: CorrectionCategory) => ({
    family: `${prefix}${family}`,
    category,
  });
  const spacing = utility.match(
    /^(m[xytrblse]?|p[xytrblse]?|gap(?:-[xy])?|space-[xy])-(.+)$/,
  );
  if (spacing?.[1]) return named(spacing[1], "spacing");
  const text = utility.match(/^text-(.+)$/);
  if (text?.[1])
    return /^(?:xs|sm|base|lg|[2-9]?xl|\[\d[^\]]*\])$/.test(text[1])
      ? named("text-size", "type")
      : /^(?:left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)$/.test(
            text[1],
          )
        ? undefined
        : named("text-color", "color");
  const font = utility.match(/^font-(.+)$/);
  if (font?.[1])
    return /^(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\d+)$/.test(
      font[1],
    )
      ? named("font-weight", "type")
      : named("font-family", "type");
  if (/^leading-.+$/.test(utility)) return named("leading", "type");
  if (/^tracking-.+$/.test(utility)) return named("tracking", "type");
  const background = utility.match(/^bg-(.+)$/);
  if (
    background?.[1] &&
    !/^(?:cover|contain|auto|center|top|bottom|left|right|left-.+|right-.+|repeat.*|no-repeat|fixed|local|scroll|clip-.+|origin-.+|none|gradient-.+|blend-.+)$/.test(
      background[1],
    )
  )
    return named("bg", "color");
  const border = utility.match(/^border-(.+)$/);
  if (
    border?.[1] &&
    !/^(?:[xytrblse](?:-.+)?|\d+|solid|dashed|dotted|double|hidden|none|collapse|separate|spacing.*)$/.test(
      border[1],
    )
  )
    return named("border-color", "color");
  const paint = utility.match(/^(fill|stroke)-(.+)$/);
  if (paint?.[1] && paint[2] && !/^\d+$/.test(paint[2]))
    return named(paint[1], "color");
  return undefined;
}

type Ts = typeof ts;

async function extractJsx(path: string, text: string): Promise<Extraction> {
  // Keep the external package import dynamic even in the single-file bundle.
  const typescript: Ts = (await import("typescript")).default;
  const source = typescript.createSourceFile(
    path,
    text,
    typescript.ScriptTarget.Latest,
    true,
    /\.tsx$/i.test(path)
      ? typescript.ScriptKind.TSX
      : typescript.ScriptKind.JSX,
  );
  if (
    (source as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics
      ?.length
  )
    return { skipped: "cannot parse component source" };
  const values: ExtractedValue[] = [];
  const rootCounters = new Map<string, number>();
  const elementKeys = new Map<ts.Node, string>();

  const componentName = (node: ts.Node): string => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (
        (typescript.isFunctionDeclaration(parent) ||
          typescript.isClassDeclaration(parent)) &&
        parent.name
      )
        return parent.name.text;
      if (
        typescript.isVariableDeclaration(parent) &&
        typescript.isIdentifier(parent.name)
      )
        return parent.name.text;
      if (
        (typescript.isMethodDeclaration(parent) ||
          typescript.isPropertyAssignment(parent)) &&
        typescript.isIdentifier(parent.name)
      )
        return parent.name.text;
    }
    return "(module)";
  };

  const literal = (
    initializer: ts.JsxAttributeValue | undefined,
  ): string | undefined => {
    if (initializer === undefined) return undefined;
    if (typescript.isStringLiteral(initializer)) return initializer.text;
    if (
      typescript.isJsxExpression(initializer) &&
      initializer.expression &&
      (typescript.isStringLiteral(initializer.expression) ||
        typescript.isNoSubstitutionTemplateLiteral(initializer.expression))
    )
      return initializer.expression.text;
    return undefined;
  };

  const opening = (
    node: ts.JsxElement | ts.JsxSelfClosingElement,
  ): ts.JsxOpeningLikeElement =>
    typescript.isJsxElement(node) ? node.openingElement : node;

  const attributes = (node: ts.JsxOpeningLikeElement) => {
    const found = new Map<string, ts.JsxAttributeValue | undefined>();
    for (const property of node.attributes.properties)
      if (typescript.isJsxAttribute(property))
        found.set(property.name.getText(source), property.initializer);
    return found;
  };

  const isElement = (
    node: ts.Node,
  ): node is ts.JsxElement | ts.JsxSelfClosingElement =>
    typescript.isJsxElement(node) || typescript.isJsxSelfClosingElement(node);

  /** Component, then `#id` when literal, else the tag path with sibling indexes. */
  const elementKey = (
    node: ts.JsxElement | ts.JsxSelfClosingElement,
  ): string => {
    const cached = elementKeys.get(node);
    if (cached !== undefined) return cached;
    const open = opening(node);
    const tag = open.tagName.getText(source);
    const attrs = attributes(open);
    const id = literal(attrs.get("id")) ?? literal(attrs.get("data-testid"));
    const component = componentName(node);
    let key: string;
    if (id !== undefined) key = `${component} ${tag}#${id}`;
    else {
      let container: ts.Node | undefined = node.parent;
      while (
        container !== undefined &&
        !isElement(container) &&
        !typescript.isJsxFragment(container) &&
        (typescript.isParenthesizedExpression(container) ||
          typescript.isJsxExpression(container) ||
          typescript.isConditionalExpression(container) ||
          typescript.isBinaryExpression(container))
      )
        container = container.parent;
      if (
        container !== undefined &&
        (isElement(container) || typescript.isJsxFragment(container))
      ) {
        const siblings = (
          typescript.isJsxSelfClosingElement(container)
            ? []
            : [...container.children]
        ).filter(isElement);
        const index = Math.max(0, siblings.indexOf(node as never));
        const parentKey = isElement(container)
          ? elementKey(container)
          : `${component} <>`;
        key = `${parentKey} > ${tag}[${index}]`;
      } else {
        const index = rootCounters.get(component) ?? 0;
        rootCounters.set(component, index + 1);
        key = `${component} ${tag}[${index}]`;
      }
    }
    elementKeys.set(node, key);
    return key;
  };

  const visit = (node: ts.Node): void => {
    if (isElement(node)) {
      const key = elementKey(node);
      const attrs = attributes(opening(node));
      for (const name of ["className", "class"]) {
        const classes = literal(attrs.get(name));
        if (classes === undefined) continue;
        for (const token of classes.split(/\s+/).filter(Boolean)) {
          const family = utilityFamily(token);
          if (family === undefined) continue;
          values.push({
            subject: `${key} class:${family.family}`,
            category: family.category,
            value: token,
          });
        }
      }
      for (const [name, initializer] of attrs) {
        if (!copyAttributes.has(name)) continue;
        const value = literal(initializer);
        if (value === undefined || value.trim() === "") continue;
        values.push({
          subject: `${key} @${name}`,
          category: "copy",
          value: value.replace(/\s+/g, " ").trim(),
        });
      }
      if (typescript.isJsxElement(node)) {
        let index = 0;
        for (const child of node.children) {
          if (!typescript.isJsxText(child)) continue;
          const words = child.text.replace(/\s+/g, " ").trim();
          if (words === "") continue;
          values.push({
            subject: `${key} text[${index}]`,
            category: "copy",
            value: words,
          });
          index++;
        }
      }
    }
    typescript.forEachChild(node, visit);
  };
  visit(source);
  return { values: unique(values) };
}
